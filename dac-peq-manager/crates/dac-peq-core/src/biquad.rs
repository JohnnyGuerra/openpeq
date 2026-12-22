use std::f64::consts::{LN_10, PI};

use crate::models::{BiquadBand, FilterType};

/// Conversion factor from natural log of power ratio (or magnitude squared) to dB: 10 / ln(10).
pub const DB_PER_LN: f64 = 10.0 / LN_10;

/// Squared bilinear frequency warp: x = tan^2(pi * f / fs).
/// Evaluates biquad magnitudes without catastrophic low-bass cancellation at 192/384 kHz.
pub fn warp_freq(f: f64, fs: f64) -> f64 {
    if f <= 0.0 || fs <= 0.0 {
        0.0
    } else if f >= fs * 0.5 {
        f64::INFINITY
    } else {
        (PI * f / fs).tan().powi(2)
    }
}

/// Precomputed warped-bilinear biquad parameters for stable magnitude, Jacobian,
/// and exact turning-point evaluation (concept adapted from EduardR02/unveil-eq, MIT).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WarpedBand {
    pub center: f64,
    pub inv_center: f64,
    pub a: f64,
    pub v: f64,
    pub va: f64,
    pub via: f64,
    pub b: f64,
    pub shelf_q: f64,
    /// 0 = Peaking, 1 = LowShelf, -1 = HighShelf, 2 = Bypass
    pub direction: i8,
    pub gain: f64,
    pub half_gain: f64,
}

impl WarpedBand {
    pub fn new(filter_type: FilterType, freq: f64, gain_db: f64, q: f64, fs: f64) -> Self {
        let safe_fs = if fs.is_finite() && fs > 0.0 { fs } else { 48000.0 };
        let freq_clamped = freq.clamp(10.0, safe_fs * 0.499);
        let q_clamped = q.max(0.01);
        let center = warp_freq(freq_clamped, safe_fs);
        let inv_center = if center > 0.0 && center.is_finite() {
            1.0 / center
        } else {
            0.0
        };
        let direction = match filter_type {
            FilterType::Peaking => 0,
            FilterType::LowShelf => 1,
            FilterType::HighShelf => -1,
            FilterType::Bypass => 2,
        };
        let a = 10.0f64.powf(gain_db / 20.0);
        let v = 1.0 / (q_clamped * q_clamped);
        let va = v * a;
        let via = v / a;
        let root = a.sqrt();
        let b = (v - 2.0) * root;
        let shelf_q = (direction as f64) * 2.0 * DB_PER_LN * v * root;

        Self {
            center,
            inv_center,
            a,
            v,
            va,
            via,
            b,
            shelf_q,
            direction,
            gain: gain_db,
            half_gain: gain_db * 0.5,
        }
    }

    /// Evaluate exact magnitude response in dB at squared warped frequency x.
    pub fn db_at_warped(&self, x: f64) -> f64 {
        if self.direction == 2 || self.gain == 0.0 {
            return 0.0;
        }
        if x <= 0.0 {
            return if self.direction == 1 { self.gain } else { 0.0 };
        }
        if x.is_infinite() {
            return if self.direction == -1 { self.gain } else { 0.0 };
        }
        let y = x * self.inv_center;
        if self.direction == 0 {
            let d1 = 1.0 - y;
            let c = d1 * d1;
            let n = c + self.va * y;
            let m = c + self.via * y;
            if m <= 0.0 || n <= 0.0 {
                return 0.0;
            }
            DB_PER_LN * (n / m).ln()
        } else {
            let y2 = y * y;
            let t = self.b * y;
            let n = y2 + t + self.a;
            let m = self.a * y2 + t + 1.0;
            if m <= 0.0 || n <= 0.0 {
                return 0.0;
            }
            self.half_gain + (self.direction as f64) * DB_PER_LN * (n / m).ln()
        }
    }

    /// Evaluate exact dB magnitude and analytic Jacobian `[d_db/d_gain, d_db/d_ln_tan, d_db/d_ln_q]`,
    /// where `ln_tan = ln(tan(pi * fc / fs)) = 0.5 * ln(center)`.
    pub fn db_and_jacobian(&self, x: f64) -> (f64, [f64; 3]) {
        if self.direction == 2 || x <= 0.0 || x.is_infinite() {
            return (self.db_at_warped(x), [0.0, 0.0, 0.0]);
        }
        let y = x * self.inv_center;
        if self.direction == 0 {
            let d1 = 1.0 - y;
            let c = d1 * d1;
            let n = c + self.va * y;
            let m = c + self.via * y;
            if m <= 0.0 || n <= 0.0 {
                return (0.0, [0.0, 0.0, 0.0]);
            }
            let inv_n = 1.0 / n;
            let inv_m = 1.0 / m;
            let u = self.va * y * inv_n;
            let w = self.via * y * inv_m;
            let j0 = 0.5 * (u + w);
            let j1 = 2.0 * DB_PER_LN * (1.0 - y * y) * (inv_n - inv_m);
            let j2 = 2.0 * DB_PER_LN * (w - u);
            (DB_PER_LN * (n / m).ln(), [j0, j1, j2])
        } else {
            let y2 = y * y;
            let t = self.b * y;
            let n = y2 + t + self.a;
            let m = self.a * y2 + t + 1.0;
            if m <= 0.0 || n <= 0.0 {
                return (0.0, [0.0, 0.0, 0.0]);
            }
            let inv_n = 1.0 / n;
            let inv_m = 1.0 / m;
            let u = (self.a + 0.5 * t) * inv_n;
            let w = (1.0 + 0.5 * t) * inv_m;
            let dir = self.direction as f64;
            let j0 = 0.5 + dir * (0.5 * (u + w) - 0.5);
            let j1 = dir * 2.0 * DB_PER_LN * (u - w);
            let j2 = self.shelf_q * y * (inv_m - inv_n);
            (self.half_gain + dir * DB_PER_LN * (n / m).ln(), [j0, j1, j2])
        }
    }

    /// Push all stationary points mapped to `u = x / (1 + x)` in `[0, 1]`.
    pub fn turning_points(&self, edges: &mut Vec<f64>) {
        if self.direction == 2 || self.gain == 0.0 {
            return;
        }
        let push_u = |x: f64, out: &mut Vec<f64>| {
            if x.is_finite() && x > 0.0 {
                out.push(x / (1.0 + x));
            }
        };
        if self.direction == 0 {
            push_u(self.center, edges);
        } else if self.b < 0.0 {
            let c = -(1.0 + self.a) / self.b;
            if c >= 1.0 {
                let r = c + (c * c - 1.0).sqrt();
                push_u(self.center / r, edges);
                push_u(self.center * r, edges);
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BiquadCoeffs {
    pub b0: f64,
    pub b1: f64,
    pub b2: f64,
    pub a1: f64,
    pub a2: f64,
    pub fs: f64,
    pub freq: f64,
    pub gain_db: f64,
    pub q: f64,
    pub filter_type: FilterType,
}

impl BiquadCoeffs {
    /// Compute magnitude response in dB at frequency f (Hz) via warped-bilinear form.
    pub fn response_at(&self, f: f64) -> f64 {
        let band = WarpedBand::new(self.filter_type, self.freq, self.gain_db, self.q, self.fs);
        band.db_at_warped(warp_freq(f, self.fs))
    }
}

/// Calculate RBJ Audio EQ Cookbook normalized biquad coefficients.
pub fn calculate_rbj_biquad(
    filter_type: FilterType,
    freq: f64,
    gain_db: f64,
    q: f64,
    fs: f64,
) -> BiquadCoeffs {
    let freq_clamped = freq.max(10.0).min(fs * 0.499);
    let q_clamped = q.max(0.01);

    let w0 = 2.0 * PI * freq_clamped / fs;
    let cos_w0 = w0.cos();
    let sin_w0 = w0.sin();
    let a_amp = 10.0f64.powf(gain_db / 40.0);
    let alpha = sin_w0 / (2.0 * q_clamped);

    let (b0, b1, b2, a0, a1, a2) = match filter_type {
        FilterType::Peaking => {
            let b0 = 1.0 + alpha * a_amp;
            let b1 = -2.0 * cos_w0;
            let b2 = 1.0 - alpha * a_amp;
            let a0 = 1.0 + alpha / a_amp;
            let a1 = -2.0 * cos_w0;
            let a2 = 1.0 - alpha / a_amp;
            (b0, b1, b2, a0, a1, a2)
        }
        FilterType::LowShelf => {
            let two_sqrt_a_alpha = 2.0 * a_amp.sqrt() * alpha;
            let a_plus_1 = a_amp + 1.0;
            let a_minus_1 = a_amp - 1.0;

            let b0 = a_amp * (a_plus_1 - a_minus_1 * cos_w0 + two_sqrt_a_alpha);
            let b1 = 2.0 * a_amp * (a_minus_1 - a_plus_1 * cos_w0);
            let b2 = a_amp * (a_plus_1 - a_minus_1 * cos_w0 - two_sqrt_a_alpha);
            let a0 = a_plus_1 + a_minus_1 * cos_w0 + two_sqrt_a_alpha;
            let a1 = -2.0 * (a_minus_1 + a_plus_1 * cos_w0);
            let a2 = a_plus_1 + a_minus_1 * cos_w0 - two_sqrt_a_alpha;
            (b0, b1, b2, a0, a1, a2)
        }
        FilterType::HighShelf => {
            let two_sqrt_a_alpha = 2.0 * a_amp.sqrt() * alpha;
            let a_plus_1 = a_amp + 1.0;
            let a_minus_1 = a_amp - 1.0;

            let b0 = a_amp * (a_plus_1 + a_minus_1 * cos_w0 + two_sqrt_a_alpha);
            let b1 = -2.0 * a_amp * (a_minus_1 + a_plus_1 * cos_w0);
            let b2 = a_amp * (a_plus_1 + a_minus_1 * cos_w0 - two_sqrt_a_alpha);
            let a0 = a_plus_1 - a_minus_1 * cos_w0 + two_sqrt_a_alpha;
            let a1 = 2.0 * (a_minus_1 - a_plus_1 * cos_w0);
            let a2 = a_plus_1 - a_minus_1 * cos_w0 - two_sqrt_a_alpha;
            (b0, b1, b2, a0, a1, a2)
        }
        FilterType::Bypass => (1.0, 0.0, 0.0, 1.0, 0.0, 0.0),
    };

    let norm_a0 = if a0.abs() < 1e-12 { 1.0 } else { a0 };

    BiquadCoeffs {
        b0: b0 / norm_a0,
        b1: b1 / norm_a0,
        b2: b2 / norm_a0,
        a1: a1 / norm_a0,
        a2: a2 / norm_a0,
        fs,
        freq: freq_clamped,
        gain_db,
        q: q_clamped,
        filter_type,
    }
}

/// Compute composite EQ curve (preamp + all band responses) at given frequencies.
pub fn compute_composite_response(
    bands: &[BiquadBand],
    preamp_db: f64,
    frequencies: &[f64],
    fs: f64,
) -> Vec<f64> {
    let filters: Vec<BiquadCoeffs> = bands
        .iter()
        .filter(|b| b.enabled)
        .map(|b| calculate_rbj_biquad(b.filter_type, b.freq, b.gain, b.q, fs))
        .collect();

    frequencies
        .iter()
        .map(|&f| {
            let mut val = preamp_db;
            for filt in &filters {
                val += filt.response_at(f);
            }
            val
        })
        .collect()
}

/// Generate logarithmically spaced frequencies between f_min and f_max.
pub fn generate_log_frequencies(f_min: f64, f_max: f64, points: usize) -> Vec<f64> {
    if points <= 1 {
        return vec![f_min];
    }
    let log_min = f_min.log10();
    let log_max = f_max.log10();
    let step = (log_max - log_min) / (points as f64 - 1.0);
    (0..points)
        .map(|i| 10.0f64.powf(log_min + i as f64 * step))
        .collect()
}

/// Compute the exact continuous maximum composite filter gain in dB across 20 Hz - 20 kHz
/// (without preamp) using interval branch-and-bound split at every band's turning points.
pub fn calculate_exact_peak_composite_gain(bands: &[BiquadBand], fs: f64) -> f64 {
    let warped: Vec<WarpedBand> = bands
        .iter()
        .filter(|b| b.enabled && b.filter_type != FilterType::Bypass && b.gain.abs() > 0.0)
        .map(|b| WarpedBand::new(b.filter_type, b.freq, b.gain, b.q, fs))
        .collect();
    if warped.is_empty() {
        return 0.0;
    }

    let safe_fs = if fs.is_finite() && fs > 0.0 { fs } else { 48000.0 };
    let to_u = |x: f64| if x.is_infinite() { 1.0 } else { x / (1.0 + x) };
    let u_lo = to_u(warp_freq(20.0, safe_fs));
    let u_hi = to_u(warp_freq(20000.0_f64.min(safe_fs * 0.499), safe_fs));

    let mut edges = vec![u_lo, u_hi];
    let mut tp = Vec::new();
    for band in &warped {
        tp.clear();
        band.turning_points(&mut tp);
        for &u in &tp {
            if u > u_lo && u < u_hi {
                edges.push(u);
            }
        }
    }
    edges.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    edges.dedup_by(|a, b| (*a - *b).abs() <= 1e-15);

    fn visit(warped: &[WarpedBand], lo: f64, hi: f64, depth: u32, best_peak: &mut f64) {
        let x_lo = if lo >= 1.0 { f64::INFINITY } else { lo / (1.0 - lo) };
        let x_hi = if hi >= 1.0 { f64::INFINITY } else { hi / (1.0 - hi) };
        let mut left_sum = 0.0;
        let mut right_sum = 0.0;
        let mut bound = 0.0;
        for band in warped {
            let a = band.db_at_warped(x_lo);
            let b = band.db_at_warped(x_hi);
            left_sum += a;
            right_sum += b;
            bound += a.max(b);
        }
        if left_sum > *best_peak {
            *best_peak = left_sum;
        }
        if right_sum > *best_peak {
            *best_peak = right_sum;
        }
        if bound <= *best_peak + 1e-4 || depth >= 40 || (hi - lo) <= 1e-13 {
            return;
        }
        let mid = 0.5 * (lo + hi);
        if mid == lo || mid == hi {
            return;
        }
        visit(warped, lo, mid, depth + 1, best_peak);
        visit(warped, mid, hi, depth + 1, best_peak);
    }

    let mut best_peak = f64::NEG_INFINITY;
    for pair in edges.windows(2) {
        visit(&warped, pair[0], pair[1], 0, &mut best_peak);
    }
    if best_peak.is_finite() {
        best_peak
    } else {
        0.0
    }
}

/// Compute the maximum composite filter gain in dB across 20 Hz - 20 kHz (without preamp).
/// Delegates to exact interval branch-and-bound (`_points` retained for API compatibility).
pub fn calculate_peak_composite_gain(bands: &[BiquadBand], fs: f64, _points: usize) -> f64 {
    calculate_exact_peak_composite_gain(bands, fs)
}

/// Calculate recommended negative preamp (dB) to prevent inter-sample DAC clipping.
pub fn calculate_recommended_preamp(bands: &[BiquadBand], headroom_db: f64, fs: f64) -> f64 {
    let peak = calculate_peak_composite_gain(bands, fs, 500);
    if peak <= 0.0 {
        return 0.0;
    }
    let rec = -(peak + headroom_db);
    (rec * 2.0).round() / 2.0
}

/// Inspect PEQ bands for acoustic pitfalls, coupler artifacts, and high-Q issues.
pub fn lint_acoustic_bands(bands: &[BiquadBand]) -> Vec<String> {
    let mut warnings = Vec::new();

    for (i, b) in bands.iter().enumerate() {
        if !b.enabled {
            continue;
        }
        let idx = i + 1;
        // 1. 711 coupler resonance spike check
        if (7400.0..=9600.0).contains(&b.freq) && b.q > 2.0 && b.gain <= -3.0 {
            warnings.push(format!(
                "Band {idx} ({:.0} Hz, {:+.1} dB, Q={:.2}) matches an IEC 60318-4 (711) coupler half-wave resonance artifact. Consider smoothing Q <= 1.4 or using a High-Shelf (HSQ).",
                b.freq, b.gain, b.q
            ));
        }

        // 2. Extreme boost check
        if b.gain > 6.0 {
            warnings.push(format!(
                "Band {idx} ({:.0} Hz, {:+.1} dB) exceeds +6.0 dB boost. Ensure adequate digital preamp attenuation to prevent delta-sigma modulator saturation.",
                b.freq, b.gain
            ));
        }

        // 3. High-Q ringing check
        if b.q > 5.0 && b.filter_type != FilterType::Bypass {
            warnings.push(format!(
                "Band {idx} ({:.0} Hz, Q={:.2}) has ultra-narrow Q > 5.0. Narrow IIR biquad filters produce significant phase shifts and group delay ringing.",
                b.freq, b.q
            ));
        }
    }

    warnings
}
