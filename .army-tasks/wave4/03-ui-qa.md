# Task 03 (Wave 4): E2E Tests in `tests/test_web_flasher.py`

- **Role:** `ui_qa`
- **Allowed Files:** `dac-peq-manager/tests/test_web_flasher.py`
- **Scope Rule:** Read ONLY `CONTRACT.md`, this file, and lines 2170-2192 of `dac-peq-manager/tests/test_web_flasher.py`. Do NOT read the entire file and do NOT browse other files.

## Requirements
1. Update line 2187: change `assert "app.js?v=20261211_01" in index_html` to `assert "app.js?v=20261221_01" in index_html`.
2. Append these 3 test functions at the end of `dac-peq-manager/tests/test_web_flasher.py` (reusing existing `WEB_DIR`, `run_node_eval`, `json`, `Path`):
   - `test_wave3_html_controls_present_and_unique()`: checks `re.findall(rf'\bid="{re.escape(elem_id)}"', html)` has length `1` for all 16 IDs:
     `["selSweepSignal", "btnMarkEarPeak", "musicAuditionPanel", "lblMusicStatus", "btnLoadMusicFile", "fileInputMusic", "btnCaptureTab", "btnFreezeTabLoop", "btnMusicPlay", "btnAbEq", "btnAbBypass", "btnBlindTest", "btnBlindReveal", "chkLoudnessMatch", "lblLoudnessTrim", "lblFitAccuracy"]`.
   - `test_wasm_v04_lm_optimizer_and_exact_preamp_real()`: loads real `./wasm/dac_peq_wasm_bg.wasm` in Node via `readFileSync` + `wasmMod.initSync({ module: wasmBytes })`:
     - Asserts `wasmMod.wasm_version() === "0.4.0"`.
     - Runs `JSON.parse(wasmMod.optimize_bands_lm_json(JSON.stringify(bands10), 5, 48000))` on a realistic 10-band IEM preset -> asserts `bands.length === 5` and `diff.rms_db < 0.8`.
     - Runs `JSON.parse(wasmMod.fit_target_curve_json(new Float64Array(freqs121), new Float64Array(db121), 5, null))` -> asserts `preset.bands.length === 5` and `preset.preamp <= 0`.
     - Runs `wasmMod.calculate_exact_peak_gain(JSON.stringify([{ type: "PK", freq: 1337.17, gain: 6.0, q: 40.0, enabled: true }]), 48000)` -> asserts `abs(val - 6.0) < 0.01`.
     - Runs `JSON.parse(wasmMod.parse_preset_detailed_json(stereoApo))` with `BW Oct 1.0` + `Channel: L` / `Channel: R` -> asserts `warnings.length >= 1` and `Math.abs(bands[0].q - 1.4142) < 0.01`.
   - `test_offline_autoeq_binary_file_valid()`: reads `./data/autoeq.txt` and `./data/autoeq.bin` in Node via `readFileSync`, passes to `parseAutoEqBinaryCatalog` and `searchBinaryCatalog` + `getCurveFromBinaryCatalog` from `./modules/autoeq_binary.js`; asserts `count > 4000`, `byteLength === count * 121`, and non-empty hits for `"Sennheiser HD 600"` and `"Truthear"`.
3. Run `run_syntax_check` on `dac-peq-manager/tests/test_web_flasher.py`, then reply with a one-line summary and stop.
