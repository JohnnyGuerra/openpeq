use std::str::FromStr;
use wasm_bindgen::prelude::*;

use dac_peq_core::models::{BiquadBand, FilterType, PeqPreset};
use dac_peq_core::{
    calculate_curve_difference, calculate_exact_peak_composite_gain, calculate_rbj_biquad,
    compute_composite_response, decimate_bands, encode_factory_reset, encode_nvram_commit,
    encode_preset_payload, format_equalizer_apo, format_pipewire_filter_chain,
    format_wavelet_graphiceq, generate_log_frequencies, is_conexant_cx31993,
    optimize_bands_lm, DEFAULT_CX31993_SINK,
};

#[wasm_bindgen]
pub fn wasm_version() -> String {
    "0.4.0".to_string()
}

#[wasm_bindgen]
pub fn calculate_biquad(
    filter_type: &str,
    freq: f64,
    gain_db: f64,
    q: f64,
    fs: f64,
) -> Vec<f64> {
    let ftype = FilterType::from_str(filter_type).unwrap_or(FilterType::Peaking);
    let coeffs = calculate_rbj_biquad(ftype, freq, gain_db, q, fs);
    vec![coeffs.b0, coeffs.b1, coeffs.b2, coeffs.a1, coeffs.a2]
}

#[wasm_bindgen]
pub fn compute_composite_curve(
    bands_json: &str,
    preamp_db: f64,
    points: usize,
    fs: f64,
) -> std::result::Result<Vec<f64>, JsValue> {
    let bands: Vec<BiquadBand> = serde_json::from_str(bands_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid bands JSON: {e}")))?;
    let freqs = generate_log_frequencies(20.0, 20000.0, points);
    Ok(compute_composite_response(&bands, preamp_db, &freqs, fs))
}

#[wasm_bindgen]
pub fn compute_composite_curve_at_freqs(
    bands_json: &str,
    preamp_db: f64,
    freqs: &[f64],
    fs: f64,
) -> std::result::Result<Vec<f64>, JsValue> {
    let bands: Vec<BiquadBand> = serde_json::from_str(bands_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid bands JSON: {e}")))?;
    Ok(compute_composite_response(&bands, preamp_db, freqs, fs))
}

#[wasm_bindgen]
pub fn calculate_peak_gain(bands_json: &str, fs: f64) -> std::result::Result<f64, JsValue> {
    let bands: Vec<BiquadBand> = serde_json::from_str(bands_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid bands JSON: {e}")))?;
    Ok(dac_peq_core::calculate_peak_composite_gain(&bands, fs, 500))
}

#[wasm_bindgen]
pub fn calculate_recommended_preamp(
    bands_json: &str,
    headroom_db: f64,
    fs: f64,
) -> std::result::Result<f64, JsValue> {
    let bands: Vec<BiquadBand> = serde_json::from_str(bands_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid bands JSON: {e}")))?;
    Ok(dac_peq_core::calculate_recommended_preamp(&bands, headroom_db, fs))
}

#[wasm_bindgen]
pub fn decimate_bands_json(
    bands_json: &str,
    target_count: usize,
    refit_gains: Option<bool>,
    fs: Option<f64>,
) -> std::result::Result<String, JsValue> {
    let bands: Vec<BiquadBand> = serde_json::from_str(bands_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid bands JSON: {e}")))?;
    let decimated = decimate_bands(
        &bands,
        target_count,
        refit_gains.unwrap_or(true),
        fs.unwrap_or(48000.0),
    );
    serde_json::to_string(&decimated)
        .map_err(|e| JsValue::from_str(&format!("Serialization error: {e}")))
}

#[wasm_bindgen]
pub fn decimate_preset_bands(
    preset_json: &str,
    target_count: usize,
    refit_gains: Option<bool>,
    fs: Option<f64>,
) -> std::result::Result<String, JsValue> {
    let mut preset: PeqPreset = serde_json::from_str(preset_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid preset JSON: {e}")))?;
    preset.bands = decimate_bands(
        &preset.bands,
        target_count,
        refit_gains.unwrap_or(true),
        fs.unwrap_or(48000.0),
    );
    serde_json::to_string(&preset)
        .map_err(|e| JsValue::from_str(&format!("Serialization error: {e}")))
}

#[wasm_bindgen]
pub fn calculate_curve_difference_json(
    bands_a_json: &str,
    preamp_a: f64,
    bands_b_json: &str,
    preamp_b: f64,
    fs: f64,
    points: usize,
) -> std::result::Result<String, JsValue> {
    let bands_a: Vec<BiquadBand> = serde_json::from_str(bands_a_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid bands A JSON: {e}")))?;
    let bands_b: Vec<BiquadBand> = serde_json::from_str(bands_b_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid bands B JSON: {e}")))?;
    let diff = calculate_curve_difference(&bands_a, preamp_a, &bands_b, preamp_b, fs, points);
    serde_json::to_string(&diff)
        .map_err(|e| JsValue::from_str(&format!("Serialization error: {e}")))
}

#[wasm_bindgen]
pub fn encode_ktmicro_payload(
    preset_json: &str,
    vid: u16,
    pid: u16,
    slot_id: u8,
    compensate_2x: bool,
    commit_nvram: bool,
) -> std::result::Result<js_sys::Array, JsValue> {
    let preset: PeqPreset = serde_json::from_str(preset_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid preset JSON: {e}")))?;

    let reports = encode_preset_payload(&preset, vid, pid, slot_id, compensate_2x, commit_nvram)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;

    let arr = js_sys::Array::new();
    for r in reports {
        let u8_arr = js_sys::Uint8Array::from(r.as_bytes());
        arr.push(&u8_arr);
    }
    Ok(arr)
}

#[wasm_bindgen]
pub fn encode_walkplay_payload(
    preset_json: &str,
    slot_id: u8,
    commit_flash: bool,
) -> std::result::Result<js_sys::Array, JsValue> {
    let preset: PeqPreset = serde_json::from_str(preset_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid preset JSON: {e}")))?;

    let arr = js_sys::Array::new();
    for (i, band) in preset.bands.iter().enumerate() {
        let eff_gain = if band.enabled { band.gain } else { 0.0 };
        let pkt = dac_peq_core::codec::walkplay::encode_walkplay_filter_packet(
            i as u8,
            band.freq,
            eff_gain,
            band.q,
            band.filter_type,
            slot_id,
        ).map_err(|e| JsValue::from_str(&e.to_string()))?;
        arr.push(&js_sys::Uint8Array::from(&pkt[..]));
    }

    let gain_pkt = dac_peq_core::codec::walkplay::encode_walkplay_global_gain(preset.preamp);
    arr.push(&js_sys::Uint8Array::from(&gain_pkt[..]));

    if commit_flash {
        for seq in dac_peq_core::codec::walkplay::get_walkplay_commit_sequence() {
            arr.push(&js_sys::Uint8Array::from(&seq[..]));
        }
    } else {
        let temp_write = dac_peq_core::codec::walkplay::get_walkplay_temp_write_packet();
        arr.push(&js_sys::Uint8Array::from(&temp_write[..]));
    }

    Ok(arr)
}

#[wasm_bindgen]
pub fn encode_moondrop_payload(
    preset_json: &str,
    commit_flash: bool,
) -> std::result::Result<js_sys::Uint8Array, JsValue> {
    let preset: PeqPreset = serde_json::from_str(preset_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid preset JSON: {e}")))?;
    let payload = dac_peq_core::codec::moondrop::encode_moondrop_report(
        &preset.bands,
        preset.preamp,
        commit_flash,
    ).map_err(|e| JsValue::from_str(&e.to_string()))?;
    Ok(js_sys::Uint8Array::from(&payload[..]))
}

#[wasm_bindgen]
pub fn encode_factory_reset_report() -> js_sys::Uint8Array {
    let rpt = encode_factory_reset();
    js_sys::Uint8Array::from(rpt.as_bytes())
}

#[wasm_bindgen]
pub fn encode_nvram_commit_report() -> js_sys::Uint8Array {
    let rpt = encode_nvram_commit();
    js_sys::Uint8Array::from(rpt.as_bytes())
}

#[wasm_bindgen]
pub fn set_device_table(json: &str) -> std::result::Result<String, JsValue> {
    dac_peq_core::codec::safety::set_device_table(json)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    Ok(String::new())
}

#[wasm_bindgen]
pub fn check_is_conexant_cx31993(vid: u16, pid: u16, product_name: Option<String>) -> bool {
    is_conexant_cx31993(vid, pid, product_name.as_deref())
}

#[wasm_bindgen]
pub fn export_pipewire_conf(preset_json: &str, sink_target: Option<String>) -> std::result::Result<String, JsValue> {
    let preset: PeqPreset = serde_json::from_str(preset_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid preset JSON: {e}")))?;
    let sink = sink_target.unwrap_or_else(|| DEFAULT_CX31993_SINK.to_string());
    format_pipewire_filter_chain(&preset, &sink).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn generate_pipewire_config(preset_json: &str, sink_target: Option<String>) -> std::result::Result<String, JsValue> {
    export_pipewire_conf(preset_json, sink_target)
}

#[wasm_bindgen]
pub fn export_apo_txt(preset_json: &str) -> std::result::Result<String, JsValue> {
    let preset: PeqPreset = serde_json::from_str(preset_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid preset JSON: {e}")))?;
    Ok(format_equalizer_apo(&preset))
}

#[wasm_bindgen]
pub fn generate_apo_config(preset_json: &str) -> std::result::Result<String, JsValue> {
    export_apo_txt(preset_json)
}

#[wasm_bindgen]
pub fn export_wavelet_txt(preset_json: &str) -> std::result::Result<String, JsValue> {
    let preset: PeqPreset = serde_json::from_str(preset_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid preset JSON: {e}")))?;
    Ok(format_wavelet_graphiceq(&preset))
}

#[wasm_bindgen]
pub fn export_equalizer314_txt(preset_json: &str) -> std::result::Result<String, JsValue> {
    let preset: PeqPreset = serde_json::from_str(preset_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid preset JSON: {e}")))?;
    Ok(dac_peq_core::exporters::equalizer314::format_equalizer314_export(&preset))
}

#[wasm_bindgen]
pub fn parse_any_preset_to_json(input_text: &str) -> std::result::Result<String, JsValue> {
    let parsed = dac_peq_core::parser::parse_preset_permissive(input_text)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let preset = parsed.to_peq_preset();
    serde_json::to_string(&preset)
        .map_err(|e| JsValue::from_str(&format!("Serialization error: {e}")))
}

fn parse_standard_target(target_name: &str) -> dac_peq_core::fitter::StandardTarget {
    match target_name.to_ascii_lowercase().as_str() {
        "harman" | "harman_ie_2019" | "harman_2019" => dac_peq_core::fitter::StandardTarget::HarmanInEar2019,
        "ief" | "ief_neutral" => dac_peq_core::fitter::StandardTarget::IefNeutral,
        "jm1" | "jm_1" | "diffuse" | "diffuse_field_tilted" => dac_peq_core::fitter::StandardTarget::DiffuseFieldTilted,
        _ => dac_peq_core::fitter::StandardTarget::HarmanInEar2019,
    }
}

#[wasm_bindgen]
pub fn fit_measurement_to_target_json(
    measurement_text: &str,
    target_name: &str,
    target_bands: usize,
    anchor_shelves: Option<bool>,
    fs: Option<f64>,
) -> std::result::Result<String, JsValue> {
    let target = parse_standard_target(target_name);

    let preset = dac_peq_core::fitter::fit_measurement_to_target(
        measurement_text,
        target,
        target_bands,
        anchor_shelves.unwrap_or(true),
        fs.unwrap_or(48000.0),
    ).map_err(|e| JsValue::from_str(&e.to_string()))?;

    serde_json::to_string(&preset)
        .map_err(|e| JsValue::from_str(&format!("Serialization error: {e}")))
}

#[wasm_bindgen]
pub fn fit_measurement_with_options_json(
    measurement_text: &str,
    target_name: &str,
    target_bands: usize,
    options_json: Option<String>,
) -> std::result::Result<String, JsValue> {
    let target = parse_standard_target(target_name);
    let options: dac_peq_core::fitter::FitOptions = match options_json {
        Some(ref raw) if !raw.trim().is_empty() => serde_json::from_str(raw)
            .map_err(|e| JsValue::from_str(&format!("Invalid FitOptions JSON: {e}")))?,
        _ => dac_peq_core::fitter::FitOptions::default(),
    };

    let preset = dac_peq_core::fitter::fit_measurement_with_options(
        measurement_text,
        target,
        target_bands,
        &options,
    ).map_err(|e| JsValue::from_str(&e.to_string()))?;

    serde_json::to_string(&preset)
        .map_err(|e| JsValue::from_str(&format!("Serialization error: {e}")))
}

#[wasm_bindgen]
pub fn calculate_exact_peak_gain(
    bands_json: &str,
    fs: f64,
) -> std::result::Result<f64, JsValue> {
    let bands: Vec<BiquadBand> = serde_json::from_str(bands_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid bands JSON: {e}")))?;
    Ok(calculate_exact_peak_composite_gain(&bands, fs))
}

#[wasm_bindgen]
pub fn optimize_bands_lm_json(
    bands_json: &str,
    target_count: usize,
    fs: Option<f64>,
) -> std::result::Result<String, JsValue> {
    let bands: Vec<BiquadBand> = serde_json::from_str(bands_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid bands JSON: {e}")))?;
    let (optimized, diff) = optimize_bands_lm(&bands, target_count, fs.unwrap_or(48000.0));
    serde_json::to_string(&serde_json::json!({
        "bands": optimized,
        "diff": diff,
    }))
    .map_err(|e| JsValue::from_str(&format!("Serialization error: {e}")))
}

#[wasm_bindgen]
pub fn fit_target_curve_json(
    freqs: &[f64],
    target_db: &[f64],
    target_bands: usize,
    options_json: Option<String>,
) -> std::result::Result<String, JsValue> {
    let options: dac_peq_core::fitter::FitOptions = match options_json {
        Some(ref raw) if !raw.trim().is_empty() => serde_json::from_str(raw)
            .map_err(|e| JsValue::from_str(&format!("Invalid FitOptions JSON: {e}")))?,
        _ => dac_peq_core::fitter::FitOptions::default(),
    };

    let (preset, diff) = dac_peq_core::fitter::fit_target_curve_with_options(
        freqs,
        target_db,
        target_bands,
        &options,
    )
    .map_err(|e| JsValue::from_str(&e.to_string()))?;

    serde_json::to_string(&serde_json::json!({
        "preset": preset,
        "diff": diff,
    }))
    .map_err(|e| JsValue::from_str(&format!("Serialization error: {e}")))
}

#[wasm_bindgen]
pub fn parse_preset_detailed_json(input_text: &str) -> std::result::Result<String, JsValue> {
    let parsed = dac_peq_core::parser::parse_preset_permissive(input_text)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    serde_json::to_string(&parsed)
        .map_err(|e| JsValue::from_str(&format!("Serialization error: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compute_composite_curve_at_freqs() {
        let json = r#"[{"type":"PK","freq":1000.0,"gain":6.0,"q":1.414}]"#;
        let freqs = vec![1000.0];
        let curve = compute_composite_curve_at_freqs(json, 0.0, &freqs, 48000.0).expect("compute");
        assert_eq!(curve.len(), 1);
        assert!((curve[0] - 6.0).abs() < 1e-3);
    }
}
