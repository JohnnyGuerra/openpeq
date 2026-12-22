# Task 01 (Wave 3): WASM v0.4.0 Bindings & LM Fitter Rust Tests

- **Role:** `wasm_bridge`
- **Allowed Files:** `dac-peq-manager/crates/dac-peq-wasm/src/lib.rs,dac-peq-manager/web/modules/wasm_engine.js,dac-peq-manager/crates/dac-peq-core/tests/test_fitter.rs`
- **Scope Rule:** Read ONLY `CONTRACT.md`, this file, and your 3 allowed files. Do NOT browse unrelated repo files.

## Requirements
1. **`dac-peq-manager/crates/dac-peq-wasm/src/lib.rs`:**
   - Bump `wasm_version()` to `"0.4.0"`.
   - Keep all existing exports unchanged.
   - Add the 4 new `#[wasm_bindgen]` functions specified in `CONTRACT.md` (`calculate_exact_peak_gain`, `optimize_bands_lm_json`, `fit_target_curve_json`, `parse_preset_detailed_json`).
   - Use `serde_json::json!({ "bands": bands, "diff": diff })` for `optimize_bands_lm_json` and `serde_json::json!({ "preset": preset, "diff": diff })` for `fit_target_curve_json`.
   - For `fit_target_curve_json`, parse optional `options_json` into `dac_peq_core::fitter::FitOptions` (defaulting if `None`/empty).
2. **`dac-peq-manager/web/modules/wasm_engine.js`:**
   - Import `{ computeCompositeCurve, generateLogFrequencies, decimateBands, calculateCurveDifference, calculatePeakCompositeGain } from "./biquad_math.js"`.
   - Keep all existing exports unchanged.
   - Add `calculateExactPeakGainWasm`, `optimizeBandsLmWasm`, `fitTargetCurveWasm`, `parsePresetDetailedWasm` per `CONTRACT.md`.
   - Double-check every `mod.<fn>` call in `wasm_engine.js` matches an exact `#[wasm_bindgen]` function name in `lib.rs`!
3. **`dac-peq-manager/crates/dac-peq-core/tests/test_fitter.rs`:**
   - Keep all 8 existing tests untouched.
   - Append the 3 new tests specified in `CONTRACT.md` (`test_lm_optimizer_beats_heuristic_on_10_to_5_decimation`, `test_bidirectional_boost_slope_guard_limits_narrow_dip_boost`, `test_fit_target_curve_graphiceq_direct`).
4. Run `run_syntax_check` on `wasm_engine.js` and `run_check` (`cargo check --workspace && cargo check --target wasm32-unknown-unknown -p dac-peq-wasm`).
5. Reply with a one-line summary and stop.
