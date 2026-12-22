# Wave 3 Contract: WASM v0.4.0 Bindings, Auditioning & AutoEq Client Integration, Attribution & Tests

Already committed on `HEAD`:
- `dac-peq-core`: `calculate_exact_peak_composite_gain`, `optimize_bands_lm`, `fit_target_curve_with_options`, `apply_bidirectional_boost_slope_limit`, `FitOptions` (with `adaptive_treble_smoothing`, `max_boost_slope_db_per_oct`), `ParsedPreset` (with `target_curve: Option<Vec<(f64, f64)>>`, `warnings: Vec<String>`).
- `web/modules/pink_wavetable.js`: `PINK_STRIDE`, `FFT`, `createPinkBandWavetable`, `pinkKnee`, `pinkRate`.
- `web/modules/loudness_match.js`: `kWeightMagSq`, `computePassageSpectrum`, `computeKWeightedTrimDb`, `computeAdaptiveAbTrim`.
- `web/modules/live_ring_worklet.js`: `createStereoBuffer`, `LiveRing`, registered processor `"openpeq-live-ring"`.
- `web/modules/autoeq_binary.js`: `AUTOEQ_BIN_BINS`, `AUTOEQ_BIN_FREQS`, `parseAutoEqBinaryCatalog`, `getCurveFromBinaryCatalog`, `searchBinaryCatalog`.
- `web/data/autoeq.bin` + `autoeq.txt` (6,033 SHA-256 verified profiles).

## Role Ownership (Zero Overlap)

| Role | Combo | Owned Files |
| --- | --- | --- |
| `wasm_bridge` | `army-coder` | `dac-peq-manager/crates/dac-peq-wasm/src/lib.rs`, `dac-peq-manager/web/modules/wasm_engine.js`, `dac-peq-manager/crates/dac-peq-core/tests/test_fitter.rs` |
| `web_audition` | `army-qa` | `dac-peq-manager/web/modules/audio_audition.js`, `dac-peq-manager/web/modules/autoeq_client.js` |
| `docs_and_qa` | `army-helper` | `dac-peq-manager/ATTRIBUTION.md`, `dac-peq-manager/tests/test_unveil_upgrades.py` |
| `review` | `army-review` | READONLY |

## Exact Signatures & Requirements

### 1. `dac-peq-wasm/src/lib.rs` & `web/modules/wasm_engine.js`
- Keep ALL existing `#[wasm_bindgen]` exports untouched.
- Bump `wasm_version()` to `"0.4.0"`.
- Add `#[wasm_bindgen]` exports in `lib.rs`:
  - `pub fn calculate_exact_peak_gain(bands_json: &str, fs: f64) -> std::result::Result<f64, JsValue>`
  - `pub fn optimize_bands_lm_json(bands_json: &str, target_count: usize, fs: Option<f64>) -> std::result::Result<String, JsValue>` -> returns JSON `{ "bands": [...], "diff": { rms_db, max_diff_db, max_diff_freq, pinna_rms_db } }`
  - `pub fn fit_target_curve_json(freqs: &[f64], target_db: &[f64], target_bands: usize, options_json: Option<String>) -> std::result::Result<String, JsValue>` -> returns JSON `{ "preset": PeqPreset, "diff": CurveDifference }`
  - `pub fn parse_preset_detailed_json(input_text: &str) -> std::result::Result<String, JsValue>` -> returns serialized `ParsedPreset` (including `target_curve` and `warnings`).
- In `web/modules/wasm_engine.js`:
  - Import `decimateBands`, `calculateCurveDifference`, `calculatePeakCompositeGain` from `./biquad_math.js` (keeping existing imports).
  - Add exported wrappers (NOTE: EVERY `mod.<name>` reference in `wasm_engine.js` MUST match an exact `#[wasm_bindgen]` export name in `lib.rs` for `test_wasm_engine_export_parity`!):
    - `export function calculateExactPeakGainWasm(bands, fs = 48000)` -> calls `mod.calculate_exact_peak_gain(JSON.stringify(activeBands), fs)`, falls back to `calculatePeakCompositeGain(bands, 500, fs)`.
    - `export function optimizeBandsLmWasm(bands, targetCount, fs = 48000)` -> calls `mod.optimize_bands_lm_json(JSON.stringify(bands), targetCount, fs)`, falls back to `{ bands: decimateBands(bands, targetCount), diff: calculateCurveDifference(decimateBands(bands, targetCount), 0, bands, 0, fs, 241) }`.
    - `export function fitTargetCurveWasm(freqs, targetDb, targetBands = 5, options = null)` -> calls `mod.fit_target_curve_json(new Float64Array(freqs), new Float64Array(targetDb), targetBands, options ? JSON.stringify(options) : null)`. Throws if WASM unavailable.
    - `export function parsePresetDetailedWasm(text)` -> calls `mod.parse_preset_detailed_json(text)`, returns parsed object or `null` if unavailable/error.

### 2. `dac-peq-core/tests/test_fitter.rs`
Keep existing 8 tests untouched. Append 3 tests:
- `test_lm_optimizer_beats_heuristic_on_10_to_5_decimation`: 10-band realistic IEM preset -> `optimize_bands_lm(&bands, 5, 48000.0)` -> assert `out.len() == 5` and `diff.rms_db < 0.8`.
- `test_bidirectional_boost_slope_guard_limits_narrow_dip_boost`: synthetic sharp `-12 dB` dip at 4 kHz (`0.1` oct width) vs broad `-6 dB` bass deficit (`20..120 Hz`); call `apply_bidirectional_boost_slope_limit(&freqs, &mut delta, 36.0)` -> assert narrow dip boost capped significantly below `12.0` (`< 7.0`) while `20 Hz` broad boost stays `>= 5.5`.
- `test_fit_target_curve_graphiceq_direct`: 121-point curve (`20 * 2**(i/12)`) representing a smooth low-shelf + mid-cut + treble peak -> `fit_target_curve_with_options(&freqs, &db, 5, &FitOptions::default())` -> assert `preset.bands.len() == 5`, `preset.preamp <= 0.0`, `diff.rms_db < 1.2`.

### 3. `dac-peq-manager/web/modules/audio_audition.js`
- Keep ALL existing exports & behaviors 100% compatible (`RAMP_TIME_CONSTANT`, `getWebAudioFilterType`, `createAudioAuditionController`, Double-EQ Guard, `startTone`, `stopTone`, `startNoise`, `stopNoise`, `startAxisPreview(freq, mode)` where `'bandpass'` STILL creates a `BiquadFilterNode` with `type = "bandpass"`!).
- Import `{ createPinkBandWavetable, pinkKnee, pinkRate } from "./pink_wavetable.js"`, `{ computePassageSpectrum, computeKWeightedTrimDb } from "./loudness_match.js"`, and `{ computeCompositeCurve } from "./biquad_math.js"`.
- Export `export function playbackStart(ctx, delay = 0.004)` -> `const sr = ctx.sampleRate || 48000; return (Math.round((ctx.currentTime || 0) * sr) + Math.ceil(delay * sr)) / sr;`.
- Support `signal = "sine" | "pink13"` in `startTone(freq = 7000, signal = "sine")` and `startAxisPreview(freq, mode = "sine")`:
  - Cache `createPinkBandWavetable()` buffer once per `AudioContext` sample rate.
  - For `"pink13"`, loop the wavetable buffer with `source.playbackRate.setValueAtTime(pinkRate(f, ctx.sampleRate), now)` (and update via `setTargetAtTime` in `setToneFrequency` / `updateAxisPreview`).
  - Route through `connectSourceThroughDspChain` (Double-EQ Guard preserved!).
- Add Music Loop + Tab Capture + K-Weighted Loudness-Matched A/B + Blind Trial methods to controller:
  - `loadAudioBuffer(audioBuffer, label = "Track")`: computes K-weighted spectrum from `getChannelData(0)` and optional channel 1 via `computePassageSpectrum`, stores strictly in RAM, returns `{ label, duration: audioBuffer.duration, hasSpectrum: true }`.
  - `startMusicLoop()`: stops existing music source, creates looped `BufferSource` starting at `playbackStart(ctx)`. If `isDoubleEqGuarded()` is true, connects flat to `ctx.destination` (ZERO software biquads!). Otherwise routes through parallel `eqBranch` (live `buildFilterChain` + `eqTrimGain`) and `bypassBranch` (`bypassGain`) to `ctx.destination`, crossfading smoothly with `setTargetAtTime` according to active A/B mode and loudness match setting.
  - `stopMusicLoop()`: fades & stops music source cleanly.
  - `setAbMode(mode)` (`"eq" | "bypass"`): updates crossfade gains smoothly; returns `{ mode, trimDb }`.
  - `setLoudnessMatchEnabled(enabled)`: enables/disables K-weighted trim on EQ branch and updates gain smoothly; returns `{ enabled, trimDb }`.
  - `getLoudnessTrimDb()`: returns current computed K-weighted trim in dB (`0` if disabled/no spectrum).
  - `startBlindTrial()`: randomizes `mapping = Math.random() < 0.5 ? { A: "eq", B: "bypass" } : { A: "bypass", B: "eq" }`, sets active choice `"A"`, returns `{ active: true, choice: "A" }`.
  - `setBlindChoice(choice)` (`"A" | "B"`): switches playback to `mapping[choice]` without stopping loop.
  - `revealBlindTrial()`: clears blind mode, returns `{ mapping, lastChoice }`.
  - `startTabCapture()`: feature-detects `navigator?.mediaDevices?.getDisplayMedia`, requests `{ audio: true, video: true }`, stops video tracks immediately, loads `./modules/live_ring_worklet.js` via `ctx.audioWorklet.addModule`, connects `AudioWorkletNode(ctx, "openpeq-live-ring")`, sends `{ type: "record", value: true, reset: true }`, returns `{ active: true }`.
  - `freezeTabLoop()`: sends `{ type: "snapshot", id }`, waits for snapshot message, builds `AudioBuffer` from returned stereo `Float32Array`s, calls `loadAudioBuffer(buf, "Tab Loop")`, stops capture tracks, starts `startMusicLoop()`.
  - `stopTabCapture()`: sends `{ type: "close" }`, disconnects node, stops media tracks.
  - Extend `getState()` with `toneSignal`, `isMusicActive`, `musicLabel`, `abMode`, `loudnessMatchEnabled`, `loudnessTrimDb`, `blindActive`, `blindChoice`, `isTabCapturing`.
  - Update `updateFilters()` to also refresh the music EQ branch biquads and K-weighted trim gain when music is playing!
  - **CRITICAL:** Never use `innerHTML`, `alert`, `confirm`, `prompt`, `localStorage`, or `indexedDB`.

### 4. `dac-peq-manager/web/modules/autoeq_client.js`
- Keep `OFFLINE_AUTOEQ_FALLBACK`, `AUTOEQ_INDEX_URL`, `AUTOEQ_RAW_BASE`, `loadAutoEqDatabase`, `searchAutoEqEntries`, `parseAutoEqReadme`, `fetchAndParseAutoEqPreset` ALL exported and **keep `OFFLINE_AUTOEQ_FALLBACK` completely unchanged**.
- Import `{ parseAutoEqBinaryCatalog, getCurveFromBinaryCatalog, searchBinaryCatalog } from "./autoeq_binary.js"`.
- Add `export async function loadOfflineBinaryCatalog(baseUrl = "./data")`: fetches `${baseUrl}/autoeq.txt` and `${baseUrl}/autoeq.bin`, parses & caches via `parseAutoEqBinaryCatalog`, returns catalog or `null` on failure.
- Update `loadAutoEqDatabase(onFallbackNotice = null)`: tries `loadOfflineBinaryCatalog()` first; if loaded, caches an entry array built from the binary catalog (`{ name, source: "AutoEq Offline", binaryIndex: i, isBinaryCurve: true }`) and returns it immediately (zero network calls to GitHub!). Falls back to existing GitHub Raw index fetch and `OFFLINE_AUTOEQ_FALLBACK` if unavailable.
- Update `searchAutoEqEntries(entries, query, sourceFilter = "", maxResults = 24)`: works seamlessly for binary entries too (treat `sourceFilter` case-insensitively as before).
- Update `fetchAndParseAutoEqPreset(entry)`: when `entry.isBinaryCurve === true` and binary catalog is loaded, extracts `{ freqs, db } = getCurveFromBinaryCatalog(binaryCatalog, entry.binaryIndex)` and returns `{ preamp: 0.0, bands: [], targetCurve: { freqs, db }, isOfflineBinary: true, isOfflineFallback: false }`.

### 5. `dac-peq-manager/ATTRIBUTION.md` & `dac-peq-manager/tests/test_unveil_upgrades.py`
- In `ATTRIBUTION.md`: add a concise section crediting [`EduardR02/unveil-eq`](https://github.com/EduardR02/unveil-eq) (MIT License) for warped-bilinear biquad math, branch-and-bound preamp, LM PEQ fitting, boost-slope guard, 1/3-oct pink wavetable, BS.1770 K-weighted loudness matching, rolling RAM `AudioWorklet` ring buffer, and compact binary AutoEq curve packing.
- Create `dac-peq-manager/tests/test_unveil_upgrades.py` (skip Node tests if `node` missing) testing:
  1. `pink_wavetable.js`: deterministic wavetable, peak `<= 1.0`, `FFT` roundtrip `< 1e-12`, `pinkKnee`/`pinkRate` clamping at 44.1 & 48 kHz.
  2. `loudness_match.js`: `kWeightMagSq` at 44.1/48/96 kHz (`100 Hz < 1 kHz < 4 kHz`), `computePassageSpectrum` + `computeKWeightedTrimDb` recovers `-3.0 dB` for flat `+3.0 dB` boost, clamping to `[-12, 12]`.
  3. `live_ring_worklet.js`: `LiveRing` wrap-around chronological snapshot & `reset()`.
  4. `build_autoeq_bin.py` + `autoeq_binary.js`: roundtrip `pack_curves_to_binary` -> `parseAutoEqBinaryCatalog` -> `getCurveFromBinaryCatalog` + `searchBinaryCatalog` + length-mismatch `Error`.
  5. `exporters.js`: `BW Oct 1.0` -> `Q ≈ 1.4142`, `# Unveil EQ - 48000 Hz` header + title after blank line, stereo `Channel: L/R` warning without duplicating R bands, `sin(w0) == 0` guard (never NaN).
  6. `audio_audition.js`: `playbackStart` sample alignment, `'pink13'` wavetable tone/axis preview, `loadAudioBuffer` + `startMusicLoop` + K-weighted A/B + blind trial reveal + Double-EQ Guard bypassing biquads on music playback!

## Hard Rules
- Read ONLY `CONTRACT.md`, your task file, and your allowed files. Do NOT browse unrelated repo files.
- Never weaken hardware safety guardrails or Double-EQ Guard.
- Never use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `alert`, `confirm`, or `prompt`.
