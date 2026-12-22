use serde::{Deserialize, Serialize};

use crate::biquad::{calculate_recommended_preamp, compute_composite_response};
use crate::error::{DacError, Result};
use crate::models::{BiquadBand, CurveDifference, FilterType, PeqPreset};
use crate::peq_fit::{fit_curve_lm, LmFitConfig};

pub const DEFAULT_FS: f64 = 48000.0;
pub const LOW_SHELF_FC_MIN: f64 = 40.0;
pub const LOW_SHELF_FC_MAX: f64 = 180.0;
pub const HIGH_SHELF_FC_MIN: f64 = 6000.0;
pub const HIGH_SHELF_FC_MAX: f64 = 14000.0;
const UPPER_TAPER_OCTAVES: f64 = 1.0 / 3.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FitOptions {
    pub upper_limit_hz: f64,
    pub max_boost_db: f64,
    pub smoothing_oct: f64,
    pub correction_amount: f64,
    pub anchor_shelves: bool,
    pub fs: f64,
    /// Progressively widen smoothing above 3.5 kHz (only active when `smoothing_oct > 0`).
    pub adaptive_treble_smoothing: bool,
    /// Bidirectional cap on positive correction slope (dB/oct) to avoid boosting narrow dips.
    /// Set `<= 0.0` to disable.
    pub max_boost_slope_db_per_oct: f64,
}

impl Default for FitOptions {
    fn default() -> Self {
        Self {
            upper_limit_hz: 10_000.0,
            max_boost_db: 6.0,
            smoothing_oct: 0.17,
            correction_amount: 1.0,
            anchor_shelves: true,
            fs: DEFAULT_FS,
            adaptive_treble_smoothing: true,
            max_boost_slope_db_per_oct: 36.0,
        }
    }
}

impl FitOptions {
    fn sanitized(&self) -> Self {
        let upper_limit_hz = if self.upper_limit_hz.is_finite() {
            self.upper_limit_hz.clamp(1_000.0, 20_000.0)
        } else {
            10_000.0
        };
        let max_boost_db = if self.max_boost_db.is_finite() {
            self.max_boost_db.clamp(0.0, 18.0)
        } else {
            6.0
        };
        let smoothing_oct = if self.smoothing_oct.is_finite() {
            self.smoothing_oct.clamp(0.0, 1.0)
        } else {
            0.17
        };
        let correction_amount = if self.correction_amount.is_finite() {
            self.correction_amount.clamp(-1.0, 1.0)
        } else {
            1.0
        };
        let fs = if self.fs.is_finite() && self.fs > 0.0 {
            self.fs
        } else {
            DEFAULT_FS
        };
        let max_boost_slope_db_per_oct = if self.max_boost_slope_db_per_oct.is_finite() {
            self.max_boost_slope_db_per_oct.clamp(0.0, 120.0)
        } else {
            36.0
        };

        Self {
            upper_limit_hz,
            max_boost_db,
            smoothing_oct,
            correction_amount,
            anchor_shelves: self.anchor_shelves,
            fs,
            adaptive_treble_smoothing: self.adaptive_treble_smoothing,
            max_boost_slope_db_per_oct,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FreqPoint {
    pub freq: f64,
    pub db: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StandardTarget {
    HarmanInEar2019,
    IefNeutral,
    DiffuseFieldTilted,
}

impl StandardTarget {
    pub fn get_curve(&self) -> Vec<FreqPoint> {
        match self {
            StandardTarget::HarmanInEar2019 => harman_ie_2019_target(),
            StandardTarget::IefNeutral => ief_neutral_target(),
            StandardTarget::DiffuseFieldTilted => diffuse_field_tilted_target(),
        }
    }
}

pub fn parse_fr_text(text: &str) -> Result<Vec<FreqPoint>> {
    let mut points = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with(';') {
            continue;
        }

        // Handle commas or whitespace
        let cleaned = trimmed.replace(',', " ");
        let parts: Vec<&str> = cleaned.split_whitespace().collect();
        if parts.len() < 2 {
            continue;
        }

        // Skip headers like "frequency,spl" or "freq dB"
        if let (Ok(f), Ok(db)) = (parts[0].parse::<f64>(), parts[1].parse::<f64>()) {
            if (10.0..=24000.0).contains(&f) {
                points.push(FreqPoint { freq: f, db });
            }
        }
    }

    if points.is_empty() {
        return Err(DacError::Parse(
            "Frequency response text contained no valid frequency/dB pairs".to_string(),
        ));
    }

    points.sort_by(|a, b| a.freq.partial_cmp(&b.freq).unwrap_or(std::cmp::Ordering::Equal));
    Ok(points)
}

/// Interpolates dB values at target frequencies from measured curve points.
pub fn interpolate_curve(raw: &[FreqPoint], target_freqs: &[f64]) -> Vec<f64> {
    if raw.is_empty() {
        return vec![0.0; target_freqs.len()];
    }
    if raw.len() == 1 {
        return vec![raw[0].db; target_freqs.len()];
    }

    let mut out = Vec::with_capacity(target_freqs.len());
    for &f in target_freqs {
        if f <= raw[0].freq {
            out.push(raw[0].db);
        } else if f >= raw[raw.len() - 1].freq {
            out.push(raw[raw.len() - 1].db);
        } else {
            // Find segment
            let idx = match raw.binary_search_by(|p| p.freq.partial_cmp(&f).unwrap()) {
                Ok(exact) => {
                    out.push(raw[exact].db);
                    continue;
                }
                Err(pos) => pos,
            };
            let p0 = &raw[idx - 1];
            let p1 = &raw[idx];
            let frac = (f.log10() - p0.freq.log10()) / (p1.freq.log10() - p0.freq.log10());
            out.push(p0.db + frac * (p1.db - p0.db));
        }
    }
    out
}

/// Generates standard AutoEq logarithmic frequency grid (20 Hz - 20 kHz, step 1.029, ~241 points).
pub fn generate_autoeq_grid() -> Vec<f64> {
    let step = 1.029f64;
    let mut freqs = Vec::new();
    let mut f = 20.0f64;
    while f <= 20000.0 {
        freqs.push((f * 10.0).round() / 10.0);
        f *= step;
    }
    freqs
}

/// Applies Gaussian log-octave smoothing (FWHM = `smoothing_oct`) to a curve sampled on `freqs`.
fn smooth_curve_log_octave(freqs: &[f64], values: &[f64], smoothing_oct: f64) -> Vec<f64> {
    if smoothing_oct <= 0.0 || freqs.len() != values.len() || values.len() <= 1 {
        return values.to_vec();
    }

    // Gaussian sigma from full-width at half-maximum: FWHM = 2 * sqrt(2 * ln(2)) * sigma ≈ 2.35482 * sigma
    let sigma = smoothing_oct / 2.354820045;
    let two_sigma_sq = 2.0 * sigma * sigma;
    let cutoff = 3.0 * sigma;
    let log2_freqs: Vec<f64> = freqs.iter().map(|&f| f.log2()).collect();

    let mut out = Vec::with_capacity(values.len());
    for i in 0..values.len() {
        let center = log2_freqs[i];
        let mut weighted_sum = 0.0;
        let mut weight_total = 0.0;
        for j in 0..values.len() {
            let delta = (log2_freqs[j] - center).abs();
            if delta > cutoff {
                continue;
            }
            let w = (-(delta * delta) / two_sigma_sq).exp();
            weighted_sum += values[j] * w;
            weight_total += w;
        }
        out.push(if weight_total > 0.0 {
            weighted_sum / weight_total
        } else {
            values[i]
        });
    }
    out
}

/// Frequency-adaptive Gaussian smoothing: widens smoothly from `base_smoothing_oct`
/// below 3.5 kHz toward `max(base_smoothing_oct, 0.4)` above 7.0 kHz where fit/pinna vary.
fn smooth_curve_adaptive_log_octave(
    freqs: &[f64],
    values: &[f64],
    base_smoothing_oct: f64,
) -> Vec<f64> {
    if base_smoothing_oct <= 0.0 || freqs.len() != values.len() || values.len() <= 1 {
        return values.to_vec();
    }
    let treble_fwhm = base_smoothing_oct.max(0.4);
    let log2_freqs: Vec<f64> = freqs.iter().map(|&f| f.log2()).collect();
    let mut out = Vec::with_capacity(values.len());
    for i in 0..values.len() {
        let t = ((freqs[i] / 3500.0).log2()).clamp(0.0, 1.0);
        let high = t * t * (3.0 - 2.0 * t);
        let fwhm = base_smoothing_oct + (treble_fwhm - base_smoothing_oct) * high;
        let sigma = fwhm / 2.354820045;
        let two_sigma_sq = 2.0 * sigma * sigma;
        let cutoff = 3.0 * sigma;
        let center = log2_freqs[i];
        let mut weighted_sum = 0.0;
        let mut weight_total = 0.0;
        for j in 0..values.len() {
            let delta = (log2_freqs[j] - center).abs();
            if delta > cutoff {
                continue;
            }
            let w = (-(delta * delta) / two_sigma_sq).exp();
            weighted_sum += values[j] * w;
            weight_total += w;
        }
        out.push(if weight_total > 0.0 {
            weighted_sum / weight_total
        } else {
            values[i]
        });
    }
    out
}

/// Bidirectional slope limiter on positive boosts (concept from EduardR02/unveil-eq `diamond.ts`, MIT).
/// Prevents filling narrow ear-canal/coupler dips with extreme boosts while leaving cuts
/// and broad bass deficits intact.
pub fn apply_bidirectional_boost_slope_limit(
    freqs: &[f64],
    delta: &mut [f64],
    max_slope_db_per_oct: f64,
) {
    if max_slope_db_per_oct <= 0.0 || freqs.len() != delta.len() || delta.len() < 2 {
        return;
    }
    for i in 1..delta.len() {
        if freqs[i] <= freqs[i - 1] || freqs[i - 1] <= 0.0 {
            continue;
        }
        let oct = (freqs[i] / freqs[i - 1]).log2();
        let cap = delta[i - 1].max(0.0) + max_slope_db_per_oct * oct;
        if delta[i] > cap {
            delta[i] = cap;
        }
    }
    for i in (0..delta.len() - 1).rev() {
        if freqs[i + 1] <= freqs[i] || freqs[i] <= 0.0 {
            continue;
        }
        let oct = (freqs[i + 1] / freqs[i]).log2();
        let cap = delta[i + 1].max(0.0) + max_slope_db_per_oct * oct;
        if delta[i] > cap {
            delta[i] = cap;
        }
    }
}

/// Smooth cosine taper from 1.0 at `upper_limit_hz` to 0.0 one-third octave above `upper_limit_hz`.
fn upper_limit_taper(freq: f64, upper_limit_hz: f64) -> f64 {
    if freq <= upper_limit_hz {
        return 1.0;
    }
    let oct_above = (freq / upper_limit_hz).log2();
    if oct_above >= UPPER_TAPER_OCTAVES {
        return 0.0;
    }
    let t = oct_above / UPPER_TAPER_OCTAVES;
    0.5 * (1.0 + (std::f64::consts::PI * t).cos())
}

/// Pad fitted bands up to `target_count`, sort `[LowShelf, Peaking..., HighShelf]`, and reindex.
fn finalize_fitted_bands(mut filters: Vec<BiquadBand>, target_count: usize, upper_limit_hz: f64) -> Vec<BiquadBand> {
    let pad_freqs: [f64; 10] = [105.0, 250.0, 500.0, 1000.0, 2000.0, 3500.0, 5000.0, 8000.0, 12500.0, 16000.0];
    while filters.len() < target_count {
        let mut chosen = 1000.0f64.min(upper_limit_hz);
        for &pf in &pad_freqs {
            if pf <= upper_limit_hz
                && !filters.iter().any(|b| (b.freq.max(20.0).log10() - pf.log10()).abs() < 0.08)
            {
                chosen = pf;
                break;
            }
        }
        filters.push(BiquadBand::new(FilterType::Peaking, chosen, 0.0, 1.414));
    }
    let filter_rank = |ft: FilterType| -> u8 {
        match ft {
            FilterType::LowShelf => 0,
            FilterType::Peaking | FilterType::Bypass => 1,
            FilterType::HighShelf => 2,
        }
    };
    filters.sort_by(|a, b| {
        filter_rank(a.filter_type)
            .cmp(&filter_rank(b.filter_type))
            .then_with(|| a.freq.partial_cmp(&b.freq).unwrap_or(std::cmp::Ordering::Equal))
    });
    for (i, b) in filters.iter_mut().enumerate() {
        b.index = Some(i + 1);
    }
    filters
}

/// Fit an arbitrary EQ target curve (e.g., GraphicEQ, stereo-averaged APO, or offline AutoEq bin)
/// directly into `target_bands` hardware biquads using joint Levenberg-Marquardt optimization.
pub fn fit_target_curve_with_options(
    freqs: &[f64],
    target_db: &[f64],
    target_bands: usize,
    options: &FitOptions,
) -> Result<(PeqPreset, CurveDifference)> {
    if freqs.len() < 2 || freqs.len() != target_db.len() {
        return Err(DacError::Parse(
            "Target curve requires matching frequency and dB slices with at least 2 points".to_string(),
        ));
    }
    let opts = options.sanitized();
    let target_count = target_bands.clamp(1, 32);
    let raw_points: Vec<FreqPoint> = freqs
        .iter()
        .zip(target_db.iter())
        .filter(|(&f, &d)| f.is_finite() && d.is_finite() && (10.0..=24000.0).contains(&f))
        .map(|(&freq, &db)| FreqPoint { freq, db })
        .collect();
    if raw_points.len() < 2 {
        return Err(DacError::Parse("Target curve contained fewer than 2 valid points".to_string()));
    }

    let grid = generate_autoeq_grid();
    let mut delta = interpolate_curve(&raw_points, &grid);
    for (i, &f) in grid.iter().enumerate() {
        let taper = upper_limit_taper(f, opts.upper_limit_hz);
        delta[i] *= opts.correction_amount * taper;
    }
    if opts.max_boost_slope_db_per_oct > 0.0 && opts.correction_amount >= 0.0 {
        apply_bidirectional_boost_slope_limit(&grid, &mut delta, opts.max_boost_slope_db_per_oct);
    }

    let lm_cfg = LmFitConfig {
        fs: opts.fs,
        max_filters: target_count,
        upper_limit_hz: opts.upper_limit_hz,
        min_gain_db: -12.0,
        max_boost_db: opts.max_boost_db,
        min_q: 0.4,
        max_q: 10.0,
        anchor_shelves: opts.anchor_shelves,
        tolerance_db: 0.15,
        overlap_weight: 0.001,
    };
    let result = fit_curve_lm(&grid, &delta, &lm_cfg);
    let bands = finalize_fitted_bands(result.bands, target_count, opts.upper_limit_hz);
    let preamp = calculate_recommended_preamp(&bands, 0.5, opts.fs);

    let fitted_curve = compute_composite_response(&bands, 0.0, &grid, opts.fs);
    let mut sum_sq = 0.0;
    let mut pinna_sum_sq = 0.0;
    let mut pinna_count = 0usize;
    let mut max_diff = 0.0_f64;
    let mut max_freq = 1000.0_f64;
    let mut count = 0usize;
    for (i, &f) in grid.iter().enumerate() {
        if f > opts.upper_limit_hz {
            continue;
        }
        let d = fitted_curve[i] - delta[i];
        sum_sq += d * d;
        count += 1;
        if d.abs() > max_diff.abs() {
            max_diff = d;
            max_freq = f;
        }
        if (2000.0..=4000.0).contains(&f) {
            pinna_sum_sq += d * d;
            pinna_count += 1;
        }
    }
    let diff = CurveDifference {
        rms_db: (((if count > 0 { (sum_sq / count as f64).sqrt() } else { 0.0 }) * 100.0).round()) / 100.0,
        max_diff_db: (max_diff * 100.0).round() / 100.0,
        max_diff_freq: (max_freq * 10.0).round() / 10.0,
        pinna_rms_db: (((if pinna_count > 0 { (pinna_sum_sq / pinna_count as f64).sqrt() } else { 0.0 }) * 100.0).round()) / 100.0,
    };

    Ok((
        PeqPreset {
            name: "Fitted Target Curve".to_string(),
            description: Some(format!("LM-fitted {target_count}-band profile (RMS {:.2} dB)", diff.rms_db)),
            preamp,
            slot_id: None,
            bands,
            full_bands: None,
        },
        diff,
    ))
}

/// Fits a parametric EQ preset to a measured frequency response to a target curve.
pub fn fit_measurement_to_target(
    measurement_text: &str,
    target: StandardTarget,
    target_bands: usize,
    anchor_shelves: bool,
    fs: f64,
) -> Result<PeqPreset> {
    let options = FitOptions {
        anchor_shelves,
        fs,
        ..FitOptions::default()
    };
    fit_measurement_with_options(measurement_text, target, target_bands, &options)
}

/// Fits a parametric EQ preset to a target curve using adaptive smoothing, bidirectional
/// boost-slope guarding, and joint Levenberg-Marquardt optimization.
pub fn fit_measurement_with_options(
    measurement_text: &str,
    target: StandardTarget,
    target_bands: usize,
    options: &FitOptions,
) -> Result<PeqPreset> {
    let opts = options.sanitized();
    let meas_raw = parse_fr_text(measurement_text)?;
    let target_raw = target.get_curve();

    let grid = generate_autoeq_grid();
    let meas_interp = interpolate_curve(&meas_raw, &grid);
    let mut meas_grid = if opts.adaptive_treble_smoothing && opts.smoothing_oct > 0.0 {
        smooth_curve_adaptive_log_octave(&grid, &meas_interp, opts.smoothing_oct)
    } else {
        smooth_curve_log_octave(&grid, &meas_interp, opts.smoothing_oct)
    };
    let target_grid = interpolate_curve(&target_raw, &grid);

    // Normalize at 1kHz region (800 Hz - 1200 Hz)
    let mut norm_sum = 0.0;
    let mut norm_count = 0;
    for (i, &f) in grid.iter().enumerate() {
        if (800.0..=1200.0).contains(&f) {
            norm_sum += target_grid[i] - meas_grid[i];
            norm_count += 1;
        }
    }
    let offset = if norm_count > 0 { norm_sum / norm_count as f64 } else { 0.0 };
    for v in &mut meas_grid {
        *v += offset;
    }

    // Build desired correction delta incorporating correction_amount and smooth upper_limit_hz taper.
    let mut desired_delta: Vec<f64> = grid
        .iter()
        .enumerate()
        .map(|(i, &f)| {
            let taper = upper_limit_taper(f, opts.upper_limit_hz);
            (target_grid[i] - meas_grid[i]) * opts.correction_amount * taper
        })
        .collect();
    if opts.max_boost_slope_db_per_oct > 0.0 && opts.correction_amount >= 0.0 {
        apply_bidirectional_boost_slope_limit(&grid, &mut desired_delta, opts.max_boost_slope_db_per_oct);
    }

    let target_count = target_bands.clamp(1, 15);
    let lm_cfg = LmFitConfig {
        fs: opts.fs,
        max_filters: target_count,
        upper_limit_hz: opts.upper_limit_hz,
        min_gain_db: -12.0,
        max_boost_db: opts.max_boost_db,
        min_q: 0.4,
        max_q: 10.0,
        anchor_shelves: opts.anchor_shelves,
        tolerance_db: 0.15,
        overlap_weight: 0.001,
    };
    let result = fit_curve_lm(&grid, &desired_delta, &lm_cfg);
    let bands = finalize_fitted_bands(result.bands, target_count, opts.upper_limit_hz);
    let preamp = calculate_recommended_preamp(&bands, 0.5, opts.fs);

    Ok(PeqPreset {
        name: "AutoEq Fitted Profile".to_string(),
        description: Some(format!("Client-side LM-fitted {target_bands}-band profile")),
        preamp,
        slot_id: None,
        bands,
        full_bands: None,
    })
}

// Built-in standard targets
fn harman_ie_2019_target() -> Vec<FreqPoint> {
    vec![
        FreqPoint { freq: 20.0, db: 8.8 },
        FreqPoint { freq: 30.0, db: 8.5 },
        FreqPoint { freq: 50.0, db: 7.7 },
        FreqPoint { freq: 100.0, db: 5.5 },
        FreqPoint { freq: 200.0, db: 2.2 },
        FreqPoint { freq: 500.0, db: 0.0 },
        FreqPoint { freq: 1000.0, db: 0.0 },
        FreqPoint { freq: 2000.0, db: 5.0 },
        FreqPoint { freq: 3000.0, db: 9.5 },
        FreqPoint { freq: 4000.0, db: 7.5 },
        FreqPoint { freq: 6000.0, db: 3.0 },
        FreqPoint { freq: 8000.0, db: 4.5 },
        FreqPoint { freq: 10000.0, db: 0.0 },
        FreqPoint { freq: 15000.0, db: -3.0 },
        FreqPoint { freq: 20000.0, db: -6.0 },
    ]
}

fn ief_neutral_target() -> Vec<FreqPoint> {
    vec![
        FreqPoint { freq: 20.0, db: 0.0 },
        FreqPoint { freq: 50.0, db: 0.0 },
        FreqPoint { freq: 100.0, db: 0.0 },
        FreqPoint { freq: 200.0, db: 0.0 },
        FreqPoint { freq: 1000.0, db: 0.0 },
        FreqPoint { freq: 2000.0, db: 4.5 },
        FreqPoint { freq: 3000.0, db: 8.0 },
        FreqPoint { freq: 4000.0, db: 6.0 },
        FreqPoint { freq: 6000.0, db: 2.0 },
        FreqPoint { freq: 8000.0, db: 2.5 },
        FreqPoint { freq: 10000.0, db: 0.0 },
        FreqPoint { freq: 20000.0, db: -5.0 },
    ]
}

fn diffuse_field_tilted_target() -> Vec<FreqPoint> {
    vec![
        FreqPoint { freq: 20.0, db: 4.0 },
        FreqPoint { freq: 100.0, db: 2.5 },
        FreqPoint { freq: 500.0, db: 0.5 },
        FreqPoint { freq: 1000.0, db: 0.0 },
        FreqPoint { freq: 3000.0, db: 7.0 },
        FreqPoint { freq: 6000.0, db: 1.0 },
        FreqPoint { freq: 10000.0, db: -1.0 },
        FreqPoint { freq: 20000.0, db: -7.0 },
    ]
}
