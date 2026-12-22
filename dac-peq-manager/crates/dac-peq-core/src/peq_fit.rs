//! Matching-pursuit + joint bounded Levenberg-Marquardt parametric EQ fitter.
//!
//! Algorithmic concepts adapted from EduardR02/unveil-eq `src/peq-fit.ts` (MIT License):
//! - Analytic warped-bilinear Jacobians (`WarpedBand::db_and_jacobian`)
//! - Matching-pursuit seeding from broad bases and residual half-height extrema
//! - Simultaneous Gauss-Newton / Levenberg-Marquardt refinement via Cholesky factorization
//! - Quantization-aware scoring with half-bin midpoint and above-limit spill checks

use std::f64::consts::PI;

use crate::biquad::{warp_freq, WarpedBand};
use crate::models::{BiquadBand, FilterType};

#[derive(Debug, Clone)]
pub struct LmFitConfig {
    pub fs: f64,
    pub max_filters: usize,
    pub upper_limit_hz: f64,
    pub min_gain_db: f64,
    pub max_boost_db: f64,
    pub min_q: f64,
    pub max_q: f64,
    pub anchor_shelves: bool,
    pub tolerance_db: f64,
    pub overlap_weight: f64,
}

impl Default for LmFitConfig {
    fn default() -> Self {
        Self {
            fs: 48000.0,
            max_filters: 10,
            upper_limit_hz: 10000.0,
            min_gain_db: -12.0,
            max_boost_db: 6.0,
            min_q: 0.4,
            max_q: 10.0,
            anchor_shelves: true,
            tolerance_db: 0.15,
            overlap_weight: 0.001,
        }
    }
}

#[derive(Debug, Clone)]
pub struct LmFitResult {
    pub bands: Vec<BiquadBand>,
    pub rms_db: f64,
    pub max_error_db: f64,
    pub max_error_freq: f64,
    pub spill_db: f64,
}

#[derive(Debug, Clone, Copy)]
struct ParamBand {
    filter_type: FilterType,
    gain: f64,
    ln_tan: f64,
    ln_q: f64,
}

impl ParamBand {
    fn from_band(b: &BiquadBand, fs: f64, cfg: &LmFitConfig) -> Self {
        let mut pb = Self {
            filter_type: b.filter_type,
            gain: b.gain,
            ln_tan: (PI * b.freq.clamp(20.0, fs * 0.49) / fs).tan().ln(),
            ln_q: b.q.max(0.05).ln(),
        };
        pb.clamp(cfg, fs);
        pb
    }

    fn freq(&self, fs: f64) -> f64 {
        let t = self.ln_tan.exp();
        (t.atan() * fs / PI).clamp(20.0, fs * 0.49)
    }

    fn q(&self) -> f64 {
        self.ln_q.exp()
    }

    fn to_warped(&self, fs: f64) -> WarpedBand {
        WarpedBand::new(self.filter_type, self.freq(fs), self.gain, self.q(), fs)
    }

    fn clamp(&mut self, cfg: &LmFitConfig, fs: f64) {
        let max_fc = cfg.upper_limit_hz.min(fs * 0.49).max(20.0);
        let (fc_lo, fc_hi) = match self.filter_type {
            FilterType::LowShelf => (30.0_f64.min(max_fc), 250.0_f64.min(max_fc)),
            FilterType::HighShelf => (4500.0_f64.min(max_fc), 16000.0_f64.min(max_fc)),
            _ => (20.0, max_fc),
        };
        let lo_tan = (PI * fc_lo / fs).tan().ln();
        let hi_tan = (PI * fc_hi / fs).tan().ln().max(lo_tan);
        self.ln_tan = self.ln_tan.clamp(lo_tan, hi_tan);
        self.gain = self.gain.clamp(cfg.min_gain_db, cfg.max_boost_db);
        let (q_lo, q_hi) = match self.filter_type {
            FilterType::LowShelf | FilterType::HighShelf => (0.45, 1.4),
            _ => (cfg.min_q.max(0.1), cfg.max_q.max(cfg.min_q.max(0.1))),
        };
        self.ln_q = self.ln_q.clamp(q_lo.ln(), q_hi.ln());
    }

    fn to_quantized_band(&self, fs: f64, cfg: &LmFitConfig) -> BiquadBand {
        let max_fc = cfg.upper_limit_hz.min(fs * 0.49).max(20.0);
        let f = ((self.freq(fs) * 10.0).round() / 10.0).clamp(20.0, max_fc);
        let g = ((self.gain * 10.0).round() / 10.0).clamp(cfg.min_gain_db, cfg.max_boost_db);
        let (q_lo, q_hi) = match self.filter_type {
            FilterType::LowShelf | FilterType::HighShelf => (0.45, 1.4),
            _ => (cfg.min_q.max(0.1), cfg.max_q.max(cfg.min_q.max(0.1))),
        };
        let q = ((self.q() * 100.0).round() / 100.0).clamp(q_lo, q_hi);
        BiquadBand::new(self.filter_type, f, g, q)
    }
}

fn eval_model(params: &[ParamBand], x: &[f64], fs: f64, out: &mut [f64]) {
    out.fill(0.0);
    for pb in params {
        if pb.gain == 0.0 || pb.filter_type == FilterType::Bypass {
            continue;
        }
        let wb = pb.to_warped(fs);
        for (i, &xi) in x.iter().enumerate() {
            out[i] += wb.db_at_warped(xi);
        }
    }
}

fn compute_weights(freqs: &[f64], end: usize, residual: &[f64]) -> Vec<f64> {
    let mut w = vec![1.0; freqs.len()];
    for i in 0..freqs.len() {
        let abs_e = residual[i].abs();
        if i < end {
            // Boost weight on larger deviations so narrow audible errors aren't ignored.
            let tail = if abs_e > 0.5 { 4.0 * (abs_e - 0.5).min(4.0) } else { 0.0 };
            w[i] = 1.0 + tail;
        } else {
            // Keep spill above upper_limit_hz bounded without overpowering in-band fit.
            w[i] = 2.0 + if abs_e > 0.25 { 6.0 * (abs_e - 0.25).min(2.0) } else { 0.0 };
        }
    }
    w
}

fn compute_loss(
    params: &[ParamBand],
    target: &[f64],
    x: &[f64],
    freqs: &[f64],
    end: usize,
    fs: f64,
    overlap_weight: f64,
    model_buf: &mut [f64],
    res_buf: &mut [f64],
) -> f64 {
    eval_model(params, x, fs, model_buf);
    let mut sum = 0.0;
    for i in 0..freqs.len() {
        let r = target[i] - model_buf[i];
        res_buf[i] = r;
        let abs_r = r.abs();
        let w = if i < end {
            1.0 + if abs_r > 0.5 { 4.0 * (abs_r - 0.5).min(4.0) } else { 0.0 }
        } else {
            2.0 + if abs_r > 0.25 { 6.0 * (abs_r - 0.25).min(2.0) } else { 0.0 }
        };
        sum += w * r * r;
    }
    if overlap_weight > 0.0 {
        for pb in params {
            sum += overlap_weight * pb.gain * pb.gain;
        }
    }
    sum
}

/// First-order matching pursuit seed from broad bases + residual half-height extrema.
fn pursuit_seed(
    freqs: &[f64],
    x: &[f64],
    end: usize,
    residual: &[f64],
    cfg: &LmFitConfig,
    allow_low_shelf: bool,
    allow_high_shelf: bool,
) -> Option<ParamBand> {
    if end == 0 {
        return None;
    }
    let weights = compute_weights(freqs, end, residual);
    let mut best_score = 1e-6;
    let mut best: Option<ParamBand> = None;

    let mut try_candidate = |ftype: FilterType, fc: f64, q: f64| {
        let unit = WarpedBand::new(ftype, fc, 1.0, q, cfg.fs);
        let mut rr = 0.0;
        let mut ry = 0.0;
        for i in 0..freqs.len() {
            let b = unit.db_at_warped(x[i]);
            let wb = weights[i] * b;
            rr += wb * b;
            ry += wb * residual[i];
        }
        if rr <= 1e-9 {
            return;
        }
        let g = (ry / rr).clamp(cfg.min_gain_db, cfg.max_boost_db);
        if g.abs() < 0.05 {
            return;
        }
        let improvement = g * (2.0 * ry - g * rr);
        if improvement > best_score {
            best_score = improvement;
            best = Some(ParamBand::from_band(&BiquadBand::new(ftype, fc, g, q), cfg.fs, cfg));
        }
    };

    // Sparse broad scan across log-spaced frequencies (every ~0.4 octave).
    let mut f = freqs[0].max(20.0);
    let f_cap = cfg.upper_limit_hz.min(cfg.fs * 0.49).max(20.0);
    while f <= f_cap {
        if allow_low_shelf && f <= 200.0 {
            try_candidate(FilterType::LowShelf, f, 0.707);
        }
        if allow_high_shelf && f >= 6000.0 {
            try_candidate(FilterType::HighShelf, f, 0.707);
        }
        try_candidate(FilterType::Peaking, f, 0.5);
        try_candidate(FilterType::Peaking, f, 1.2);
        f *= 2.0_f64.powf(0.4);
    }

    // Narrow extremum scan with half-height bandwidth Q estimates.
    for i in 0..end {
        let h = residual[i].abs();
        if h < 0.08 {
            continue;
        }
        let is_peak = (i == 0 || h >= residual[i - 1].abs())
            && (i + 1 == end || h >= residual[i + 1].abs())
            && ((i > 0 && residual[i] * residual[i - 1] >= 0.0)
                || (i + 1 < end && residual[i] * residual[i + 1] >= 0.0)
                || end <= 3);
        if !is_peak {
            continue;
        }
        let sign = residual[i].signum();
        let mut lo = i;
        let mut hi = i;
        while lo > 0 && residual[lo] * sign > 0.5 * h {
            lo -= 1;
        }
        while hi + 1 < end && residual[hi] * sign > 0.5 * h {
            hi += 1;
        }
        let ratio = (freqs[hi] / freqs[lo]).max(1.02);
        let width = ratio.sqrt();
        let q = (width / (ratio - 1.0)).clamp(cfg.min_q, cfg.max_q);
        try_candidate(FilterType::Peaking, freqs[i], q);
        if q * 1.7 <= cfg.max_q {
            try_candidate(FilterType::Peaking, freqs[i], (q * 1.7).min(cfg.max_q));
        }
    }

    best
}

/// In-place Cholesky factorization & solve for symmetric positive-definite `a * x = b`.
fn solve_cholesky_spd(a: &[f64], b: &[f64], n: usize) -> Option<Vec<f64>> {
    let mut l = vec![0.0; n * n];
    for i in 0..n {
        for j in 0..=i {
            let mut sum = a[i * n + j];
            for k in 0..j {
                sum -= l[i * n + k] * l[j * n + k];
            }
            if i == j {
                if !sum.is_finite() || sum <= 1e-12 {
                    return None;
                }
                l[i * n + j] = sum.sqrt();
            } else {
                l[i * n + j] = sum / l[j * n + j];
            }
        }
    }
    let mut y = vec![0.0; n];
    for i in 0..n {
        let mut sum = b[i];
        for k in 0..i {
            sum -= l[i * n + k] * y[k];
        }
        y[i] = sum / l[i * n + i];
    }
    let mut x = vec![0.0; n];
    for i in (0..n).rev() {
        let mut sum = y[i];
        for k in (i + 1)..n {
            sum -= l[k * n + i] * x[k];
        }
        let val = sum / l[i * n + i];
        if !val.is_finite() {
            return None;
        }
        x[i] = val;
    }
    Some(x)
}

/// Joint bounded Levenberg-Marquardt refinement over all `m` filters simultaneously.
fn refine_lm(
    start: &[ParamBand],
    freqs: &[f64],
    x: &[f64],
    target: &[f64],
    end: usize,
    cfg: &LmFitConfig,
    iterations: usize,
) -> (Vec<ParamBand>, f64) {
    let m = start.len();
    let mut params = start.to_vec();
    let n = freqs.len();
    let mut model = vec![0.0; n];
    let mut res = vec![0.0; n];
    let mut trial_model = vec![0.0; n];
    let mut trial_res = vec![0.0; n];
    let mut current_loss = compute_loss(
        &params,
        target,
        x,
        freqs,
        end,
        cfg.fs,
        cfg.overlap_weight,
        &mut model,
        &mut res,
    );
    if m == 0 {
        return (params, current_loss);
    }

    let p = 3 * m;
    let mut jmat = vec![0.0; p * n];
    let mut hmat = vec![0.0; p * p];
    let mut rhs = vec![0.0; p];
    let mut damped = vec![0.0; p * p];
    let mut lambda = 1e-3_f64;

    for _iter in 0..iterations {
        let weights = compute_weights(freqs, end, &res);

        // Assemble Jacobian columns (3 per filter).
        for (k, pb) in params.iter().enumerate() {
            let wb = pb.to_warped(cfg.fs);
            let c0 = (3 * k) * n;
            let c1 = (3 * k + 1) * n;
            let c2 = (3 * k + 2) * n;
            for i in 0..n {
                let (_db, j) = wb.db_and_jacobian(x[i]);
                jmat[c0 + i] = j[0];
                jmat[c1 + i] = j[1];
                jmat[c2 + i] = j[2];
            }
        }

        // Normal equations: H = J^T W J (+ overlap reg on gain diagonal), rhs = J^T W r.
        hmat.fill(0.0);
        rhs.fill(0.0);
        for row in 0..p {
            let jr = &jmat[row * n..(row + 1) * n];
            let mut g = 0.0;
            for i in 0..n {
                g += weights[i] * jr[i] * res[i];
            }
            if row % 3 == 0 && cfg.overlap_weight > 0.0 {
                g -= cfg.overlap_weight * params[row / 3].gain;
            }
            rhs[row] = g;
            for col in 0..=row {
                let jc = &jmat[col * n..(col + 1) * n];
                let mut sum = 0.0;
                for i in 0..n {
                    sum += weights[i] * jr[i] * jc[i];
                }
                if row == col && row % 3 == 0 && cfg.overlap_weight > 0.0 {
                    sum += cfg.overlap_weight;
                }
                hmat[row * p + col] = sum;
                hmat[col * p + row] = sum;
            }
        }

        let mut accepted = false;
        for _attempt in 0..6 {
            damped.copy_from_slice(&hmat);
            for d in 0..p {
                let diag = damped[d * p + d].max(1e-6);
                damped[d * p + d] += lambda * diag + 1e-9;
            }
            if let Some(step) = solve_cholesky_spd(&damped, &rhs, p) {
                let mut trial = params.clone();
                for (k, pb) in trial.iter_mut().enumerate() {
                    pb.gain += step[3 * k].clamp(-6.0, 6.0);
                    pb.ln_tan += step[3 * k + 1].clamp(-0.6, 0.6);
                    pb.ln_q += step[3 * k + 2].clamp(-0.6, 0.6);
                    pb.clamp(cfg, cfg.fs);
                }
                let trial_loss = compute_loss(
                    &trial,
                    target,
                    x,
                    freqs,
                    end,
                    cfg.fs,
                    cfg.overlap_weight,
                    &mut trial_model,
                    &mut trial_res,
                );
                if trial_loss.is_finite() && trial_loss < current_loss {
                    let rel = (current_loss - trial_loss) / current_loss.max(1e-9);
                    params = trial;
                    model.copy_from_slice(&trial_model);
                    res.copy_from_slice(&trial_res);
                    current_loss = trial_loss;
                    lambda = (lambda * 0.33).max(1e-9);
                    accepted = true;
                    if rel < 1e-6 {
                        return (params, current_loss);
                    }
                    break;
                }
            }
            lambda = (lambda * 4.0).min(1e9);
        }

        if !accepted && lambda >= 1e8 {
            break;
        }
    }

    (params, current_loss)
}

fn evaluate_quantized(
    params: &[ParamBand],
    freqs: &[f64],
    x: &[f64],
    target: &[f64],
    end: usize,
    cfg: &LmFitConfig,
) -> LmFitResult {
    let mut bands: Vec<BiquadBand> = params
        .iter()
        .map(|pb| pb.to_quantized_band(cfg.fs, cfg))
        .collect();
    bands.sort_by(|a, b| {
        let rank = |ft: FilterType| match ft {
            FilterType::LowShelf => 0u8,
            FilterType::Peaking | FilterType::Bypass => 1u8,
            FilterType::HighShelf => 2u8,
        };
        rank(a.filter_type)
            .cmp(&rank(b.filter_type))
            .then_with(|| a.freq.partial_cmp(&b.freq).unwrap_or(std::cmp::Ordering::Equal))
    });
    for (i, b) in bands.iter_mut().enumerate() {
        b.index = Some(i + 1);
    }

    let warped: Vec<WarpedBand> = bands
        .iter()
        .map(|b| WarpedBand::new(b.filter_type, b.freq, b.gain, b.q, cfg.fs))
        .collect();

    let eval_at = |xi: f64| -> f64 {
        let mut s = 0.0;
        for wb in &warped {
            s += wb.db_at_warped(xi);
        }
        s
    };

    let mut sse = 0.0;
    let mut count = 0usize;
    let mut max_err = 0.0_f64;
    let mut max_err_f = 1000.0_f64;
    let mut spill = 0.0_f64;
    let spill_start = cfg.upper_limit_hz * 2.0_f64.powf(1.0 / 3.0);

    for i in 0..freqs.len() {
        let err = target[i] - eval_at(x[i]);
        let abs_err = err.abs();
        if i < end {
            sse += err * err;
            count += 1;
            if abs_err > max_err {
                max_err = abs_err;
                max_err_f = freqs[i];
            }
            // Check half-bin midpoint error below upper_limit_hz.
            if i > 0 {
                let mid_f = (freqs[i - 1] * freqs[i]).sqrt();
                let mid_t = 0.5 * (target[i - 1] + target[i]);
                let mid_err = (mid_t - eval_at(warp_freq(mid_f, cfg.fs))).abs();
                if mid_err > max_err {
                    max_err = mid_err;
                    max_err_f = mid_f;
                }
            }
        } else if freqs[i] >= spill_start && abs_err > spill {
            spill = abs_err;
        }
    }

    let rms_db = if count > 0 { (sse / count as f64).sqrt() } else { 0.0 };
    LmFitResult {
        bands,
        rms_db,
        max_error_db: max_err,
        max_error_freq: max_err_f,
        spill_db: spill,
    }
}

/// Fit `target_db` on `freqs` using matching pursuit + joint Levenberg-Marquardt,
/// returning all prefix results (index `k - 1` holds best fit with up to `k` filters).
pub fn fit_curve_lm_prefixes(
    freqs: &[f64],
    target_db: &[f64],
    cfg: &LmFitConfig,
) -> Vec<LmFitResult> {
    if freqs.is_empty() || target_db.is_empty() || freqs.len() != target_db.len() || cfg.max_filters == 0 {
        return Vec::new();
    }
    let safe_fs = if cfg.fs.is_finite() && cfg.fs > 0.0 { cfg.fs } else { 48000.0 };
    let local_cfg = LmFitConfig { fs: safe_fs, ..cfg.clone() };
    let max_k = local_cfg.max_filters.clamp(1, 64);

    let x: Vec<f64> = freqs.iter().map(|&f| warp_freq(f, safe_fs)).collect();
    let end = freqs
        .iter()
        .position(|&f| f > local_cfg.upper_limit_hz)
        .unwrap_or(freqs.len())
        .max(1);

    let mut params: Vec<ParamBand> = Vec::with_capacity(max_k);
    let mut prefixes: Vec<LmFitResult> = Vec::with_capacity(max_k);
    let mut model = vec![0.0; freqs.len()];
    let mut res = target_db.to_vec();

    // Seed explicit LowShelf / HighShelf anchors when requested and budget allows.
    if local_cfg.anchor_shelves && max_k >= 3 {
        let low_seed = {
            let mut best_fc = 100.0_f64.min(local_cfg.upper_limit_hz);
            let mut best_g = 0.0_f64;
            let mut best_imp = 0.0_f64;
            for &fc in &[60.0, 90.0, 120.0, 160.0] {
                if fc > local_cfg.upper_limit_hz {
                    continue;
                }
                let unit = WarpedBand::new(FilterType::LowShelf, fc, 1.0, 0.707, safe_fs);
                let mut rr = 0.0;
                let mut ry = 0.0;
                for i in 0..freqs.len() {
                    let b = unit.db_at_warped(x[i]);
                    rr += b * b;
                    ry += b * res[i];
                }
                if rr > 1e-6 {
                    let g = (ry / rr).clamp(local_cfg.min_gain_db, local_cfg.max_boost_db);
                    let imp = g * (2.0 * ry - g * rr);
                    if imp > best_imp {
                        best_imp = imp;
                        best_fc = fc;
                        best_g = g;
                    }
                }
            }
            if best_g.abs() >= 0.3 {
                Some(ParamBand::from_band(
                    &BiquadBand::new(FilterType::LowShelf, best_fc, best_g, 0.707),
                    safe_fs,
                    &local_cfg,
                ))
            } else {
                None
            }
        };
        if let Some(ls) = low_seed {
            params.push(ls);
            let (refined, _) = refine_lm(&params, freqs, &x, target_db, end, &local_cfg, 14);
            params = refined;
            eval_model(&params, &x, safe_fs, &mut model);
            for i in 0..freqs.len() {
                res[i] = target_db[i] - model[i];
            }
            prefixes.push(evaluate_quantized(&params, freqs, &x, target_db, end, &local_cfg));
        }

        if local_cfg.upper_limit_hz >= 6000.0 && params.len() < max_k {
            let mut best_fc = 8500.0_f64.min(local_cfg.upper_limit_hz);
            let mut best_g = 0.0_f64;
            let mut best_imp = 0.0_f64;
            for &fc in &[6000.0, 7500.0, 9000.0, 11000.0] {
                if fc > local_cfg.upper_limit_hz {
                    continue;
                }
                let unit = WarpedBand::new(FilterType::HighShelf, fc, 1.0, 0.707, safe_fs);
                let mut rr = 0.0;
                let mut ry = 0.0;
                for i in 0..freqs.len() {
                    let b = unit.db_at_warped(x[i]);
                    rr += b * b;
                    ry += b * res[i];
                }
                if rr > 1e-6 {
                    let g = (ry / rr).clamp(local_cfg.min_gain_db, local_cfg.max_boost_db);
                    let imp = g * (2.0 * ry - g * rr);
                    if imp > best_imp {
                        best_imp = imp;
                        best_fc = fc;
                        best_g = g;
                    }
                }
            }
            if best_g.abs() >= 0.3 {
                params.push(ParamBand::from_band(
                    &BiquadBand::new(FilterType::HighShelf, best_fc, best_g, 0.707),
                    safe_fs,
                    &local_cfg,
                ));
                let (refined, _) = refine_lm(&params, freqs, &x, target_db, end, &local_cfg, 14);
                params = refined;
                eval_model(&params, &x, safe_fs, &mut model);
                for i in 0..freqs.len() {
                    res[i] = target_db[i] - model[i];
                }
                prefixes.push(evaluate_quantized(&params, freqs, &x, target_db, end, &local_cfg));
            }
        }
    }

    while params.len() < max_k {
        eval_model(&params, &x, safe_fs, &mut model);
        for i in 0..freqs.len() {
            res[i] = target_db[i] - model[i];
        }
        let has_ls = params.iter().any(|p| p.filter_type == FilterType::LowShelf);
        let has_hs = params.iter().any(|p| p.filter_type == FilterType::HighShelf);
        let seed = pursuit_seed(
            freqs,
            &x,
            end,
            &res,
            &local_cfg,
            !has_ls,
            !has_hs && local_cfg.upper_limit_hz >= 6000.0,
        );
        let Some(next_seed) = seed else {
            break;
        };
        let mut trial = params.clone();
        trial.push(next_seed);
        let (refined, _) = refine_lm(&trial, freqs, &x, target_db, end, &local_cfg, 18);
        params = refined;
        let eval = evaluate_quantized(&params, freqs, &x, target_db, end, &local_cfg);
        let done = eval.rms_db <= local_cfg.tolerance_db * 0.5
            && eval.max_error_db <= local_cfg.tolerance_db
            && eval.spill_db <= 0.1;
        prefixes.push(eval);
        if done {
            break;
        }
    }

    prefixes
}

/// Fit `target_db` on `freqs` returning the best quantized result within `cfg.max_filters`.
pub fn fit_curve_lm(freqs: &[f64], target_db: &[f64], cfg: &LmFitConfig) -> LmFitResult {
    let prefixes = fit_curve_lm_prefixes(freqs, target_db, cfg);
    prefixes
        .into_iter()
        .min_by(|a, b| a.rms_db.partial_cmp(&b.rms_db).unwrap_or(std::cmp::Ordering::Equal))
        .unwrap_or(LmFitResult {
            bands: Vec::new(),
            rms_db: 0.0,
            max_error_db: 0.0,
            max_error_freq: 1000.0,
            spill_db: 0.0,
        })
}
