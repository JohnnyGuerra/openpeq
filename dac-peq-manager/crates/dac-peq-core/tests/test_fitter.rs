use dac_peq_core::biquad::compute_composite_response;
use dac_peq_core::fitter::{
    fit_measurement_to_target, fit_measurement_with_options, generate_autoeq_grid,
    interpolate_curve, parse_fr_text, FitOptions, StandardTarget,
};
use dac_peq_core::models::FilterType;

#[test]
fn test_parse_fr_text() {
    let raw = r#"
# Measured with IEC 60318-4 coupler
20.0, 75.0
50.0, 76.5
100.0, 77.0
1000.0, 80.0
3000.0, 88.0
10000.0, 78.0
20000.0, 70.0
"#;
    let points = parse_fr_text(raw).expect("Should parse FR text");
    assert_eq!(points.len(), 7);
    assert_eq!(points[0].freq, 20.0);
    assert_eq!(points[0].db, 75.0);
    assert_eq!(points[3].freq, 1000.0);
}

#[test]
fn test_fit_measurement_5_bands_allegro_mini() {
    // Simulated measurement of a bass-light, treble-peaky IEM
    let raw = r#"
20.0, 68.0
50.0, 70.0
100.0, 72.0
200.0, 75.0
500.0, 78.0
1000.0, 80.0
2000.0, 83.0
3000.0, 86.0
4000.0, 82.0
6000.0, 80.0
8000.0, 92.0
10000.0, 85.0
15000.0, 75.0
20000.0, 65.0
"#;
    let preset = fit_measurement_to_target(
        raw,
        StandardTarget::HarmanInEar2019,
        5,
        true, // anchor shelves
        48000.0,
    )
    .expect("Fitting should succeed");

    assert_eq!(preset.bands.len(), 5);
    // Band 1 should be LowShelf boosting the weak bass
    assert_eq!(preset.bands[0].filter_type, FilterType::LowShelf);
    assert!(preset.bands[0].gain > 0.0);

    // Band 5 should be HighShelf
    assert_eq!(preset.bands[4].filter_type, FilterType::HighShelf);

    // Preamp should be non-positive to prevent clipping
    assert!(preset.preamp <= 0.0);
}

#[test]
fn test_fit_measurement_10_bands() {
    let raw = r#"
20.0, 72.0
100.0, 74.0
500.0, 78.0
1000.0, 80.0
3000.0, 85.0
8000.0, 88.0
16000.0, 70.0
"#;
    let preset = fit_measurement_to_target(
        raw,
        StandardTarget::IefNeutral,
        10,
        true,
        48000.0,
    )
    .expect("Fitting should succeed");

    assert_eq!(preset.bands.len(), 10);
    for (i, b) in preset.bands.iter().enumerate() {
        assert_eq!(b.index, Some(i + 1));
        assert!(b.freq >= 20.0 && b.freq <= 20000.0);
    }
}

fn format_curve(points: &[(f64, f64)]) -> String {
    points
        .iter()
        .map(|(f, db)| format!("{f:.1}, {db:.2}"))
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn test_greedy_accumulation_reduces_rms_on_multi_peak_curve() {
    // Build a synthetic measurement equal to IEF Neutral + 3 distinct peaks at 250 Hz, 1800 Hz, 5500 Hz
    let grid = generate_autoeq_grid();
    let target_grid = interpolate_curve(&StandardTarget::IefNeutral.get_curve(), &grid);
    let mut raw_points = Vec::with_capacity(grid.len());
    let mut meas_vals = Vec::with_capacity(grid.len());

    for (i, &f) in grid.iter().enumerate() {
        let p1 = 8.0 * (-((f / 250.0).log2() / 0.25).powi(2)).exp();
        let p2 = -7.0 * (-((f / 1800.0).log2() / 0.22).powi(2)).exp();
        let p3 = 9.0 * (-((f / 5500.0).log2() / 0.20).powi(2)).exp();
        let val = 80.0 + target_grid[i] + p1 + p2 + p3;
        raw_points.push((f, val));
        meas_vals.push(target_grid[i] + p1 + p2 + p3);
    }

    let raw_text = format_curve(&raw_points);
    let opts = FitOptions {
        upper_limit_hz: 10_000.0,
        max_boost_db: 10.0,
        smoothing_oct: 0.0,
        correction_amount: 1.0,
        anchor_shelves: false,
        fs: 48_000.0,
        ..FitOptions::default()
    };

    let preset = fit_measurement_with_options(&raw_text, StandardTarget::IefNeutral, 5, &opts)
        .expect("Multi-peak fit should succeed");

    let eq_resp = compute_composite_response(&preset.bands, 0.0, &grid, 48_000.0);
    let mut before_sq = 0.0;
    let mut after_sq = 0.0;
    let mut count = 0;
    for (i, &f) in grid.iter().enumerate() {
        if f <= 10_000.0 {
            let err_before = target_grid[i] - meas_vals[i];
            let err_after = target_grid[i] - (meas_vals[i] + eq_resp[i]);
            before_sq += err_before * err_before;
            after_sq += err_after * err_after;
            count += 1;
        }
    }

    let rms_before = (before_sq / count as f64).sqrt();
    let rms_after = (after_sq / count as f64).sqrt();

    assert!(
        rms_after < rms_before * 0.4,
        "Expected greedy multi-peak fitting to cut RMS by >60% (before={rms_before:.2} dB, after={rms_after:.2} dB)"
    );
}

#[test]
fn test_upper_limit_hz_prevents_corrections_above_limit() {
    // Measurement matches IEF Neutral except for a massive +11 dB coupler spike at 8000 Hz
    let grid = generate_autoeq_grid();
    let target_grid = interpolate_curve(&StandardTarget::IefNeutral.get_curve(), &grid);
    let raw_points: Vec<(f64, f64)> = grid
        .iter()
        .enumerate()
        .map(|(i, &f)| {
            let spike_8k = 11.0 * (-((f / 8000.0).log2() / 0.15).powi(2)).exp();
            let bump_500 = 5.0 * (-((f / 500.0).log2() / 0.25).powi(2)).exp();
            (f, 80.0 + target_grid[i] + spike_8k + bump_500)
        })
        .collect();
    let raw_text = format_curve(&raw_points);

    let opts = FitOptions {
        upper_limit_hz: 4_000.0,
        max_boost_db: 6.0,
        smoothing_oct: 0.0,
        correction_amount: 1.0,
        anchor_shelves: true,
        fs: 48_000.0,
        ..FitOptions::default()
    };

    let preset = fit_measurement_with_options(&raw_text, StandardTarget::IefNeutral, 5, &opts)
        .expect("Upper-limit fit should succeed");

    for band in &preset.bands {
        assert!(
            band.freq <= 4_000.0,
            "Band {:?} placed above upper_limit_hz (4000 Hz)",
            band
        );
    }

    // Composite response at 8000 Hz should remain near 0 dB (not chasing the 8kHz spike)
    let resp_8k = compute_composite_response(&preset.bands, 0.0, &[8000.0], 48_000.0)[0];
    assert!(
        resp_8k.abs() < 1.5,
        "Expected near-zero correction at 8 kHz with 4 kHz upper limit, got {resp_8k:.2} dB"
    );
}

#[test]
fn test_max_boost_zero_cuts_only_mode() {
    // Measurement has both a deep -8 dB dip at 200 Hz and a strong +8 dB peak at 4000 Hz
    let grid = generate_autoeq_grid();
    let target_grid = interpolate_curve(&StandardTarget::IefNeutral.get_curve(), &grid);
    let raw_points: Vec<(f64, f64)> = grid
        .iter()
        .enumerate()
        .map(|(i, &f)| {
            let dip_200 = -8.0 * (-((f / 200.0).log2() / 0.30).powi(2)).exp();
            let peak_4k = 8.0 * (-((f / 4000.0).log2() / 0.25).powi(2)).exp();
            (f, 80.0 + target_grid[i] + dip_200 + peak_4k)
        })
        .collect();
    let raw_text = format_curve(&raw_points);

    let opts = FitOptions {
        upper_limit_hz: 10_000.0,
        max_boost_db: 0.0,
        smoothing_oct: 0.0,
        correction_amount: 1.0,
        anchor_shelves: true,
        fs: 48_000.0,
        ..FitOptions::default()
    };

    let preset = fit_measurement_with_options(&raw_text, StandardTarget::IefNeutral, 5, &opts)
        .expect("Cuts-only fit should succeed");

    for band in &preset.bands {
        assert!(
            band.gain <= 0.0,
            "Expected cuts-only mode (gain <= 0.0), got {:?}",
            band
        );
    }

    // Should still actively cut the +8 dB peak at 4 kHz
    let resp_4k = compute_composite_response(&preset.bands, 0.0, &[4000.0], 48_000.0)[0];
    assert!(
        resp_4k < -3.0,
        "Expected significant cut at 4 kHz in cuts-only mode, got {resp_4k:.2} dB"
    );
}

#[test]
fn test_smoothing_oct_attenuates_narrow_spike() {
    // Measurement matches IEF Neutral except for a very narrow +12 dB 1-bin spike at 3000 Hz
    let grid = generate_autoeq_grid();
    let target_grid = interpolate_curve(&StandardTarget::IefNeutral.get_curve(), &grid);
    let spike_idx = grid
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| (*a - 3000.0).abs().partial_cmp(&(*b - 3000.0).abs()).unwrap())
        .unwrap()
        .0;

    let raw_points: Vec<(f64, f64)> = grid
        .iter()
        .enumerate()
        .map(|(i, &f)| {
            let spike = if i == spike_idx { 12.0 } else { 0.0 };
            (f, 80.0 + target_grid[i] + spike)
        })
        .collect();
    let raw_text = format_curve(&raw_points);

    let unsmoothed_opts = FitOptions {
        upper_limit_hz: 10_000.0,
        max_boost_db: 6.0,
        smoothing_oct: 0.0,
        correction_amount: 1.0,
        anchor_shelves: false,
        fs: 48_000.0,
        ..FitOptions::default()
    };
    let smoothed_opts = FitOptions {
        smoothing_oct: 0.5,
        ..unsmoothed_opts.clone()
    };

    let unsmoothed =
        fit_measurement_with_options(&raw_text, StandardTarget::IefNeutral, 3, &unsmoothed_opts)
            .expect("Unsmoothed fit should succeed");
    let smoothed =
        fit_measurement_with_options(&raw_text, StandardTarget::IefNeutral, 3, &smoothed_opts)
            .expect("Smoothed fit should succeed");

    let spike_freq = grid[spike_idx];
    let resp_unsmoothed =
        compute_composite_response(&unsmoothed.bands, 0.0, &[spike_freq], 48_000.0)[0];
    let resp_smoothed =
        compute_composite_response(&smoothed.bands, 0.0, &[spike_freq], 48_000.0)[0];

    assert!(
        resp_smoothed.abs() < resp_unsmoothed.abs() * 0.5,
        "Expected smoothing to greatly attenuate narrow spike correction (unsmoothed={resp_unsmoothed:.2} dB, smoothed={resp_smoothed:.2} dB)"
    );
}

#[test]
fn test_negative_correction_amount_inverts_direction() {
    // Measurement has a +6 dB bump at 3000 Hz over IEF Neutral
    let grid = generate_autoeq_grid();
    let target_grid = interpolate_curve(&StandardTarget::IefNeutral.get_curve(), &grid);
    let raw_points: Vec<(f64, f64)> = grid
        .iter()
        .enumerate()
        .map(|(i, &f)| {
            let bump_3k = 6.0 * (-((f / 3000.0).log2() / 0.30).powi(2)).exp();
            (f, 80.0 + target_grid[i] + bump_3k)
        })
        .collect();
    let raw_text = format_curve(&raw_points);

    let pos_opts = FitOptions {
        upper_limit_hz: 10_000.0,
        max_boost_db: 12.0,
        smoothing_oct: 0.0,
        correction_amount: 1.0,
        anchor_shelves: false,
        fs: 48_000.0,
        ..FitOptions::default()
    };
    let neg_opts = FitOptions {
        correction_amount: -1.0,
        ..pos_opts.clone()
    };

    let pos_preset =
        fit_measurement_with_options(&raw_text, StandardTarget::IefNeutral, 3, &pos_opts)
            .expect("Positive correction fit should succeed");
    let neg_preset =
        fit_measurement_with_options(&raw_text, StandardTarget::IefNeutral, 3, &neg_opts)
            .expect("Negative correction fit should succeed");

    let pos_resp_3k = compute_composite_response(&pos_preset.bands, 0.0, &[3000.0], 48_000.0)[0];
    let neg_resp_3k = compute_composite_response(&neg_preset.bands, 0.0, &[3000.0], 48_000.0)[0];

    assert!(
        pos_resp_3k < -3.0,
        "Expected positive correction_amount to cut +6 dB bump at 3 kHz, got {pos_resp_3k:.2} dB"
    );
    assert!(
        neg_resp_3k > 3.0,
        "Expected negative correction_amount (-1.0) to boost +6 dB bump at 3 kHz, got {neg_resp_3k:.2} dB"
    );
}

#[test]
fn test_lm_optimizer_beats_heuristic_on_10_to_5_decimation() {
    // Realistic 10-band IEM preset: gentle bass shelf, mids, 3 kHz gain and treble shelf
    use dac_peq_core::models::BiquadBand;
    use dac_peq_core::optimizer::optimize_bands_lm;

    let bands = vec![
        BiquadBand::new(FilterType::LowShelf, 100.0, 3.5, 0.707),
        BiquadBand::new(FilterType::Peaking, 250.0, -1.5, 1.0),
        BiquadBand::new(FilterType::Peaking, 600.0, 1.5, 1.4),
        BiquadBand::new(FilterType::Peaking, 1_200.0, 2.5, 1.4),
        BiquadBand::new(FilterType::Peaking, 2_500.0, 4.0, 1.4),
        BiquadBand::new(FilterType::Peaking, 3_500.0, 3.0, 2.0),
        BiquadBand::new(FilterType::Peaking, 5_000.0, -2.0, 2.0),
        BiquadBand::new(FilterType::Peaking, 8_000.0, 2.5, 1.5),
        BiquadBand::new(FilterType::Peaking, 11_000.0, 1.5, 2.0),
        BiquadBand::new(FilterType::HighShelf, 15_000.0, -3.0, 0.707),
    ];

    let (out, diff) = optimize_bands_lm(&bands, 5, 48_000.0);
    assert_eq!(out.len(), 5, "Decimation to 5 bands must return exactly 5 bands");
    assert!(
        diff.rms_db < 0.8,
        "LM-optimized 10-to-5 decimation should keep RMS below 0.8 dB, got {:.2} dB",
        diff.rms_db
    );
}

#[test]
fn test_bidirectional_boost_slope_guard_limits_narrow_dip_boost() {
    use dac_peq_core::fitter::apply_bidirectional_boost_slope_limit;

    // Dense logarithmic grid from 20 Hz to 20 kHz
    let n = 600;
    let freqs: Vec<f64> = (0..n)
        .map(|i| 20.0 * (1_000.0f64).powf(i as f64 / (n - 1) as f64))
        .collect();

    // Delta: broad -6 dB bass deficit (20..120 Hz) plus a sharp -12 dB dip at 4 kHz
    let mut delta: Vec<f64> = freqs
        .iter()
        .map(|&f| {
            let bass = if f < 100.0 {
                6.0
            } else {
                let oct_above = (f / 100.0).log2();
                6.0 * (1.0 - oct_above).max(0.0)
            };
            let dip = -12.0 * (-((f / 4_000.0).log2() / 0.05).powi(2)).exp();
            bass + dip
        })
        .collect();

    apply_bidirectional_boost_slope_limit(&freqs, &mut delta, 36.0);

    // The narrow 4 kHz dip must NOT be filled with an extreme boost
    let narrow_boost = delta
        .iter()
        .zip(freqs.iter())
        .filter(|(_, &f)| (3_500.0..=4_500.0).contains(&f))
        .map(|(&d, _)| d)
        .fold(f64::NEG_INFINITY, f64::max);
    assert!(
        narrow_boost < 7.0,
        "Slope guard should cap narrow dip boost well below 12 dB, got {narrow_boost:.2} dB"
    );

    // The broad 20 Hz bass deficit boost must stay intact
    let bass_boost = delta[0];
    assert!(
        bass_boost >= 5.5,
        "Broad 20 Hz bass boost should be preserved by the slope guard, got {bass_boost:.2} dB"
    );
}

#[test]
fn test_fit_target_curve_graphiceq_direct() {
    use dac_peq_core::fitter::fit_target_curve_with_options;

    // 121-point curve: 20 Hz to ~20.5 kHz in 1/12-oct steps
    let freqs: Vec<f64> = (0..=120).map(|i| 20.0 * 2.0f64.powf(i as f64 / 12.0)).collect();

    // Smooth low-shelf boost + mid cut + treble peak (GraphicEQ-like target)
    let db: Vec<f64> = freqs
        .iter()
        .map(|&f| {
            let low_shelf = 4.5 / (1.0 + (f / 150.0).powi(2));
            let mid_cut = -3.0 * (-((f / 1_000.0).log2() / 0.8).powi(2)).exp();
            let treble_peak = 4.0 * (-((f / 9_000.0).log2() / 0.7).powi(2)).exp();
            low_shelf + mid_cut + treble_peak
        })
        .collect();

    let (preset, diff) = fit_target_curve_with_options(&freqs, &db, 5, &FitOptions::default())
        .expect("Direct target-curve fit should succeed");

    assert_eq!(preset.bands.len(), 5);
    assert!(preset.preamp <= 0.0, "Preamp must be non-positive, got {:.2}", preset.preamp);
    assert!(
        diff.rms_db < 1.2,
        "Direct target-curve fit should track curve within 1.2 dB RMS, got {:.2} dB",
        diff.rms_db
    );
}
