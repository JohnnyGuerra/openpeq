use crate::biquad::{compute_composite_response, generate_log_frequencies};
use crate::models::{BiquadBand, CurveDifference, FilterType};
use crate::peq_fit::{fit_curve_lm, LmFitConfig};

pub fn score_band(b: &BiquadBand) -> f64 {
    if !b.enabled {
        return 0.0;
    }
    let g = b.gain.abs();
    let f = b.freq;
    let q = b.q;

    // Core anchor shelves receive top priority
    if b.filter_type == FilterType::LowShelf && f <= 150.0 {
        return 100.0 + g * 3.0;
    }
    if b.filter_type == FilterType::HighShelf && f >= 7000.0 {
        return 90.0 + g * 3.0;
    }

    // Penalize narrow IEC 60318-4 coupler insertion artifacts
    if (7000.0..=8500.0).contains(&f) && q >= 2.5 {
        return g * 0.35;
    }

    // Weighted by human ear sensitivity landmarks
    if (2000.0..=4000.0).contains(&f) {
        return g * 2.5;
    }
    if (150.0..=600.0).contains(&f) {
        return g * 1.8;
    }
    if (4000.0..=7000.0).contains(&f) {
        return g * 1.5;
    }

    g
}

pub fn refit_decimated_gains(
    original_bands: &[BiquadBand],
    decimated_bands: &[BiquadBand],
    fs: f64,
) -> Vec<BiquadBand> {
    if decimated_bands.is_empty() || original_bands.len() <= decimated_bands.len() {
        return decimated_bands.to_vec();
    }

    let freqs = generate_log_frequencies(20.0, 20000.0, 64);
    let target_curve = compute_composite_response(original_bands, 0.0, &freqs, fs);
    let mut current_bands = decimated_bands.to_vec();

    let get_sse = |bands: &[BiquadBand]| -> f64 {
        let curve = compute_composite_response(bands, 0.0, &freqs, fs);
        curve
            .iter()
            .zip(target_curve.iter())
            .map(|(c, t)| {
                let diff = c - t;
                diff * diff
            })
            .sum()
    };

    let mut current_sse = get_sse(&current_bands);
    let deltas = [-1.5, -1.0, -0.5, -0.2, 0.2, 0.5, 1.0, 1.5];

    for _ in 0..2 {
        for i in 0..current_bands.len() {
            let mut best_gain = current_bands[i].gain;
            let mut best_sse = current_sse;
            let orig_gain = best_gain;

            for &d in &deltas {
                let cand = ((orig_gain + d) * 100.0).round() / 100.0;
                if !(-18.0..=18.0).contains(&cand) {
                    continue;
                }
                current_bands[i].gain = cand;
                let cand_sse = get_sse(&current_bands);
                if cand_sse < best_sse - 1e-6 {
                    best_sse = cand_sse;
                    best_gain = cand;
                }
            }
            current_bands[i].gain = best_gain;
            current_sse = best_sse;
        }
    }

    current_bands
}

pub fn decimate_bands(
    bands: &[BiquadBand],
    target_bands: usize,
    refit_gains: bool,
    fs: f64,
) -> Vec<BiquadBand> {
    if bands.is_empty() {
        return Vec::new();
    }

    let target_count = target_bands.max(1);

    let active_bands: Vec<BiquadBand> = bands.iter().filter(|b| b.enabled).cloned().collect();
    let working_bands = if active_bands.is_empty() {
        bands.to_vec()
    } else {
        active_bands
    };

    if working_bands.len() <= target_count {
        let mut out = working_bands;
        let has_high_shelf = out.iter().any(|b| b.filter_type == FilterType::HighShelf);
        let max_existing_f = out.iter().map(|b| b.freq).fold(1000.0_f64, f64::max);
        if !has_high_shelf && out.len() < target_count && max_existing_f >= 6000.0 {
            let air_f = if max_existing_f < 11000.0 {
                12500.0
            } else {
                (max_existing_f * 1.25).round().min(18000.0)
            };
            out.push(BiquadBand::new(FilterType::HighShelf, air_f, 0.0, 0.71));
        }

        let pad_freqs: [f64; 10] = [
            120.0, 350.0, 750.0, 1500.0, 3000.0, 6000.0, 8000.0, 12500.0, 15000.0, 17500.0,
        ];
        while out.len() < target_count {
            let mut chosen_f = 1000.0;
            for &pf in &pad_freqs {
                let collides = out
                    .iter()
                    .any(|eb| (eb.freq.max(20.0).log10() - pf.log10()).abs() < 0.08);
                if !collides {
                    chosen_f = pf;
                    break;
                }
            }
            out.push(BiquadBand::new(FilterType::Peaking, chosen_f, 0.0, 1.0));
        }

        out.sort_by(|a, b| {
            a.freq
                .partial_cmp(&b.freq)
                .unwrap_or(std::cmp::Ordering::Equal)
        });

        for (i, b) in out.iter_mut().enumerate() {
            b.index = Some(i + 1);
        }

        return out;
    }

    // Build logarithmic frequency bins across 20 Hz - 20000 Hz
    let f_min = 20.0f64;
    let f_max = 20000.0f64;
    let l_min = f_min.log10();
    let l_max = f_max.log10();

    let mut bins = Vec::new();
    for i in 0..target_count {
        let b_lo = 10.0f64.powf(l_min + i as f64 * (l_max - l_min) / target_count as f64);
        let b_hi = 10.0f64.powf(l_min + (i + 1) as f64 * (l_max - l_min) / target_count as f64);
        bins.push((b_lo, b_hi));
    }

    let mut selected: Vec<BiquadBand> = Vec::new();
    let mut used_indices = std::collections::HashSet::new();

    for (b_lo, b_hi) in bins {
        let candidates: Vec<(usize, &BiquadBand)> = working_bands
            .iter()
            .enumerate()
            .filter(|(idx, b)| !used_indices.contains(idx) && (b_lo..b_hi).contains(&b.freq))
            .collect();

        if let Some((best_idx, best_b)) = candidates.into_iter().max_by(|a, b| {
            score_band(a.1)
                .partial_cmp(&score_band(b.1))
                .unwrap_or(std::cmp::Ordering::Equal)
        }) {
            selected.push(best_b.clone());
            used_indices.insert(best_idx);
        }
    }

    // Fill remaining unfilled bins from highest-scoring global candidates
    if selected.len() < target_count {
        let mut remaining: Vec<(usize, &BiquadBand)> = working_bands
            .iter()
            .enumerate()
            .filter(|(idx, _)| !used_indices.contains(idx))
            .collect();

        remaining.sort_by(|a, b| {
            score_band(b.1)
                .partial_cmp(&score_band(a.1))
                .unwrap_or(std::cmp::Ordering::Equal)
        });

        for (idx, b) in remaining.into_iter().take(target_count - selected.len()) {
            selected.push(b.clone());
            used_indices.insert(idx);
        }
    }

    let mut result = selected;

    if result.len() < target_count {
        let max_existing_f = result.iter().map(|b| b.freq).fold(0.0_f64, f64::max);
        let has_high_shelf = result.iter().any(|b| b.filter_type == FilterType::HighShelf);
        if !has_high_shelf && max_existing_f >= 6000.0 {
            let test_freqs = [10000.0, 12000.0, 14000.0, 16000.0];
            let orig_curve = compute_composite_response(&working_bands, 0.0, &test_freqs, 48000.0);
            let dec_curve = compute_composite_response(&result, 0.0, &test_freqs, 48000.0);
            let orig_high_avg: f64 = orig_curve.iter().sum::<f64>() / test_freqs.len() as f64;
            let dec_high_avg: f64 = dec_curve.iter().sum::<f64>() / test_freqs.len() as f64;
            let diff = ((orig_high_avg - dec_high_avg) * 10.0).round() / 10.0;
            let clamped_diff = diff.clamp(-12.0, 12.0);
            result.push(BiquadBand::new(
                FilterType::HighShelf,
                12000.0,
                clamped_diff,
                0.707,
            ));
        }

        let pad_freqs = [120.0, 350.0, 750.0, 1500.0, 3000.0, 6000.0, 10000.0, 14000.0];
        while result.len() < target_count {
            let mut chosen_f = 1000.0;
            for &pf in &pad_freqs {
                if !result.iter().any(|b| (b.freq - pf).abs() / pf < 0.25) {
                    chosen_f = pf;
                    break;
                }
            }
            result.push(BiquadBand::new(
                FilterType::Peaking,
                chosen_f,
                0.0,
                1.414,
            ));
        }

        result.sort_by(|a, b| {
            a.freq
                .partial_cmp(&b.freq)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
    }

    if refit_gains {
        result = refit_decimated_gains(&working_bands, &result, fs);
        let (lm_bands, lm_diff) = optimize_bands_lm_internal(&working_bands, target_count, fs);
        let heuristic_diff = calculate_curve_difference(&working_bands, 0.0, &result, 0.0, fs, 241);
        if !lm_bands.is_empty() && lm_diff.rms_db < heuristic_diff.rms_db {
            return lm_bands;
        }
    }

    result.sort_by(|a, b| {
        a.freq
            .partial_cmp(&b.freq)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    for (i, b) in result.iter_mut().enumerate() {
        b.index = Some(i + 1);
    }

    result
}

fn optimize_bands_lm_internal(
    working_bands: &[BiquadBand],
    target_count: usize,
    fs: f64,
) -> (Vec<BiquadBand>, CurveDifference) {
    let freqs = generate_log_frequencies(20.0, 20000.0, 241);
    let target_curve = compute_composite_response(working_bands, 0.0, &freqs, fs);
    let cfg = LmFitConfig {
        fs,
        max_filters: target_count,
        upper_limit_hz: 18000.0,
        min_gain_db: -18.0,
        max_boost_db: 18.0,
        min_q: 0.4,
        max_q: 10.0,
        anchor_shelves: true,
        tolerance_db: 0.08,
        overlap_weight: 0.0005,
    };
    let mut lm = fit_curve_lm(&freqs, &target_curve, &cfg);
    lm.bands.sort_by(|a, b| a.freq.partial_cmp(&b.freq).unwrap_or(std::cmp::Ordering::Equal));
    for (i, b) in lm.bands.iter_mut().enumerate() {
        b.index = Some(i + 1);
    }
    let diff = calculate_curve_difference(working_bands, 0.0, &lm.bands, 0.0, fs, 241);
    (lm.bands, diff)
}

/// Optimize `bands` down to `target_bands` using joint Levenberg-Marquardt fitting,
/// choosing whichever of LM or heuristic decimation achieves lower RMS error.
pub fn optimize_bands_lm(
    bands: &[BiquadBand],
    target_bands: usize,
    fs: f64,
) -> (Vec<BiquadBand>, CurveDifference) {
    let target_count = target_bands.max(1);
    let active_bands: Vec<BiquadBand> = bands.iter().filter(|b| b.enabled).cloned().collect();
    let working_bands = if active_bands.is_empty() {
        bands.to_vec()
    } else {
        active_bands
    };

    if working_bands.is_empty() {
        return (
            Vec::new(),
            CurveDifference {
                rms_db: 0.0,
                max_diff_db: 0.0,
                max_diff_freq: 1000.0,
                pinna_rms_db: 0.0,
            },
        );
    }

    if working_bands.len() <= target_count {
        let out = decimate_bands(bands, target_count, false, fs);
        let diff = calculate_curve_difference(&working_bands, 0.0, &out, 0.0, fs, 241);
        return (out, diff);
    }

    let heuristic = decimate_bands(bands, target_count, false, fs);
    let heuristic_refit = refit_decimated_gains(&working_bands, &heuristic, fs);
    let heuristic_diff = calculate_curve_difference(&working_bands, 0.0, &heuristic_refit, 0.0, fs, 241);
    let (lm_bands, lm_diff) = optimize_bands_lm_internal(&working_bands, target_count, fs);

    if !lm_bands.is_empty() && lm_diff.rms_db <= heuristic_diff.rms_db {
        (lm_bands, lm_diff)
    } else {
        (heuristic_refit, heuristic_diff)
    }
}

pub fn calculate_curve_difference(
    bands_a: &[BiquadBand],
    preamp_a: f64,
    bands_b: &[BiquadBand],
    preamp_b: f64,
    fs: f64,
    points: usize,
) -> CurveDifference {
    let freqs = generate_log_frequencies(20.0, 20000.0, points);
    let curve_a = compute_composite_response(bands_a, preamp_a, &freqs, fs);
    let curve_b = compute_composite_response(bands_b, preamp_b, &freqs, fs);

    let mut sum_sq: f64 = 0.0;
    let mut pinna_sum_sq: f64 = 0.0;
    let mut pinna_count: usize = 0;
    let mut max_diff: f64 = 0.0;
    let mut max_freq: f64 = 1000.0;

    for (i, (&a, &b)) in curve_a.iter().zip(curve_b.iter()).enumerate() {
        let diff = a - b;
        sum_sq += diff * diff;
        if diff.abs() > max_diff.abs() {
            max_diff = diff;
            max_freq = freqs[i];
        }
        if (2000.0..=4000.0).contains(&freqs[i]) {
            pinna_sum_sq += diff * diff;
            pinna_count += 1;
        }
    }

    let rms = if !freqs.is_empty() {
        (sum_sq / freqs.len() as f64).sqrt()
    } else {
        0.0
    };

    let pinna_rms = if pinna_count > 0 {
        (pinna_sum_sq / pinna_count as f64).sqrt()
    } else {
        0.0
    };

    CurveDifference {
        rms_db: (rms * 100.0).round() / 100.0,
        max_diff_db: (max_diff * 100.0).round() / 100.0,
        max_diff_freq: (max_freq * 10.0).round() / 10.0,
        pinna_rms_db: (pinna_rms * 100.0).round() / 100.0,
    }
}
