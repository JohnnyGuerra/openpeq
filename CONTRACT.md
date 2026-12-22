# Wave 4 Contract: Web Flasher UI Integration, Accessible Styling & E2E QA

All backend DSP, offline 6,033-profile `web/data/autoeq.bin`, `web/wasm/` v0.4.0, `audio_audition.js`, and `autoeq_client.js` are ALREADY committed on `HEAD`.

## Role Ownership (Zero Overlap)

| Role | Combo | Owned Files |
| --- | --- | --- |
| `ui_html_css` | `army-helper` | `dac-peq-manager/web/index.html`, `dac-peq-manager/web/styles.css` |
| `ui_app_wiring` | `army-coder` | `dac-peq-manager/web/app.js` |
| `ui_qa` | `army-qa` | `dac-peq-manager/tests/test_web_flasher.py` |
| `review` | `army-review` | READONLY |

## Exact New Element IDs (`web/index.html`) — ALL must appear EXACTLY ONCE

1. In `.tone-generator-panel` (keep ALL existing IDs unchanged!):
   - `<label for="selSweepSignal" ...>Signal:</label>` + `<select id="selSweepSignal" aria-label="Sweep Signal Type">` with `<option value="sine">Pure Sine</option>` and `<option value="pink13" selected>1/3-Oct Pink Noise</option>`.
   - Add `<option value="pink13">1/3-Oct Pink Wavetable</option>` inside existing `#selAxisPreviewMode` (keeping `sine` and `bandpass`).
   - Add `<button type="button" id="btnMarkEarPeak" class="quick-tag" title="Mark piercing ear-canal peak during sweep and insert/snap a -2.5 dB Q=4.0 notch cut (Shortcut: Space while sweeping)">Mark Peak (Space)</button>`.
2. New `<details id="musicAuditionPanel" class="music-audition-panel">` right after `.tone-generator-panel` (before `#impedanceSimPanel`):
   - `<summary class="collapsible-summary">` containing `Music Audition & Loudness-Matched A/B`, short hint, and `<span id="lblMusicStatus" class="sim-swing-badge" aria-live="polite">No track loaded</span>`.
   - Controls grid inside:
     - `<button type="button" id="btnLoadMusicFile" class="quick-tag">Load Audio File</button>`
     - `<input type="file" id="fileInputMusic" accept="audio/*" aria-label="Load local audio file for EQ auditioning" class="visually-hidden">` (or positioned visually hidden matching `#fileInputPreset` style)
     - `<button type="button" id="btnCaptureTab" class="quick-tag">Capture Tab Audio</button>`
     - `<button type="button" id="btnFreezeTabLoop" class="quick-tag" disabled>Freeze Loop</button>`
     - `<button type="button" id="btnMusicPlay" class="quick-tag tone-transport-btn" disabled>Play Loop</button>`
     - A/B toggle group (`role="group" aria-label="A/B Comparison Controls"`):
       - `<button type="button" id="btnAbEq" class="quick-tag active" aria-pressed="true" disabled>EQ Active</button>`
       - `<button type="button" id="btnAbBypass" class="quick-tag" aria-pressed="false" disabled>Bypass (Stock)</button>`
       - `<button type="button" id="btnBlindTest" class="quick-tag" disabled>Blind A/B</button>`
       - `<button type="button" id="btnBlindReveal" class="quick-tag" style="display: none;">Reveal</button>`
     - Loudness match: `<label class="checkbox-label" for="chkLoudnessMatch"><input type="checkbox" id="chkLoudnessMatch" checked><span>K-Weighted Loudness Match</span></label>` and `<span id="lblLoudnessTrim" style="font-family: var(--font-mono); font-size: 0.72rem; color: var(--accent-cyan);">Trim: 0.0 dB</span>`.
3. Inside `#autoeqGuardrailsPanel`'s `<summary>`: add `<span id="lblFitAccuracy" class="sim-swing-badge" aria-live="polite" style="display: none;"></span>`.
4. Bump cache-bust query strings in `<head>`: `styles.css?v=16` and `app.js?v=20261221_01`.
5. In `<footer>`: add link to `<a href="https://github.com/EduardR02/unveil-eq" target="_blank" rel="noopener">EduardR02/unveil-eq</a>`.

## `web/styles.css`
Add clean styling for `.music-audition-panel`, `.music-audition-controls`, `.music-ab-group`, `:focus-visible` outlines, and `min-height: 28px` tap targets using existing CSS variables (`--bg-card`, `--border-color`, `--accent-cyan`, `--text-primary`, `--text-muted`, `--radius-sm`).

## `web/app.js`
- Import from `./modules/wasm_engine.js`: `optimizeBandsLmWasm`, `fitTargetCurveWasm`, `parsePresetDetailedWasm`, `calculateExactPeakGainWasm`.
- Add helper `updateFitAccuracyBadge(diff)`: sets `#lblFitAccuracy` via `textContent` (`Fit RMS: X.XX dB | Peak Δ: ±Y.YY dB @ Z Hz`) and displays it (`inline-flex`), or hides if `!diff`.
- Add helper `optimizeForHardware(bands, targetCount)`: calls `optimizeBandsLmWasm(bands, targetCount, 48000)`, updates `#lblFitAccuracy`, returns `sanitizeBandsForDevice(res.bands)`.
- Wire `optimizeForHardware` in `setHardwareBandArchitecture` (when `fullBands.length > activeHardwareBands`).
- Wire `pullCommunityPreset`:
  - If `fetchAndParseAutoEqPreset(entry)` returns `targetCurve` (`{ freqs, db }` from offline 6,033-profile `autoeq.bin`):
    - `const opts = getFitGuardrailOptions().options;`
    - `const fullRes = fitTargetCurveWasm(targetCurve.freqs, targetCurve.db, 10, opts);`
    - `const hwRes = activeHardwareBands === 10 ? fullRes : fitTargetCurveWasm(targetCurve.freqs, targetCurve.db, activeHardwareBands, opts);`
    - Use `fullRes.preset.bands` for `fullBands` and `referenceTargetCurve`, `sanitizeBandsForDevice(hwRes.preset.bands)` for `bands`, `hwRes.preset.preamp` for `preamp`, and `updateFitAccuracyBadge(hwRes.diff)`.
  - Otherwise use `optimizeForHardware(bands, activeHardwareBands)`.
- Wire `fileInputPreset`:
  - Try `parsePresetDetailedWasm(text)` before `parseAnyPresetWasm(text)`.
  - If `parsed?.warnings?.length`, toast the first warning safely via `showToast`.
  - If `parsed?.target_curve?.length >= 2` (array of `[freq, db]` pairs), fit via `fitTargetCurveWasm(freqs, db, 10, opts)` and `fitTargetCurveWasm(freqs, db, activeHardwareBands, opts)`, update `#lblFitAccuracy`, set `referenceTargetCurve` from 10-band fit!
- Wire sweep signal & ear-peak notcher:
  - Read `document.getElementById("selSweepSignal")?.value || "sine"` in `startTone` / `startSweepWithRange`, pass to `audioAudition.startTone(freq, signal)`.
  - Wire `#btnMarkEarPeak` click AND `Space` keydown while `sweepInterval !== null` (ignoring events when focus is in `INPUT`, `TEXTAREA`, `SELECT`, or `BUTTON`):
    - Pick first band with `Math.abs(b.gain || 0) < 0.05` (preferring non-LSQ), else closest band to `currentFreq` (avoiding band 0 if it's `LSQ` and `bands.length > 1`).
    - Set `{ type: "PK", freq: Math.round(currentFreq), gain: -2.5, q: 4.0, enabled: true }`, refresh UI + curve + auto-apply, toast `"Notched ear-canal peak: -2.5 dB (Q 4.0) at <freq> Hz"`.
- Wire `#musicAuditionPanel` controls (STRICTLY `textContent` — ZERO `innerHTML`, `alert`, `confirm`, `prompt`):
  - `#btnLoadMusicFile` clicks `#fileInputMusic`.
  - `#fileInputMusic` change: reject if `file.size > 100 * 1024 * 1024` with toast; decode via `initSharedAudioContext().decodeAudioData(await file.arrayBuffer())`; call `audioAudition.loadAudioBuffer(buf, file.name)`; update `#lblMusicStatus.textContent` with sanitized filename & duration; enable `#btnMusicPlay`, `#btnAbEq`, `#btnAbBypass`, `#btnBlindTest`; update `#lblLoudnessTrim.textContent`.
  - `#btnCaptureTab`: call `audioAudition.startTabCapture()`, enable `#btnFreezeTabLoop`, update `#lblMusicStatus.textContent = "Capturing tab audio (RAM only)..."`.
  - `#btnFreezeTabLoop`: call `audioAudition.freezeTabLoop()`, update `#lblMusicStatus.textContent` and enable playback/A-B buttons.
  - `#btnMusicPlay`: toggle `startMusicLoop()` / `stopMusicLoop()` and button label + toast noting software vs hardware Double-EQ Guard mode.
  - `#btnAbEq` / `#btnAbBypass`: if `blindActive` call `setBlindChoice("A" | "B")`, else call `setAbMode("eq" | "bypass")`; update `active` class & `aria-pressed` & `#lblLoudnessTrim`.
  - `#btnBlindTest`: call `startBlindTrial()`, relabel `#btnAbEq` -> `"Option A"`, `#btnAbBypass` -> `"Option B"`, show `#btnBlindReveal`.
  - `#btnBlindReveal`: call `revealBlindTrial()`, restore labels (`"EQ Active"`, `"Bypass (Stock)"`), hide `#btnBlindReveal`, toast which option was EQ!
  - `#chkLoudnessMatch`: call `audioAudition.setLoudnessMatchEnabled(e.target.checked)` and update `#lblLoudnessTrim.textContent`.
  - Update `#lblLoudnessTrim.textContent` inside `updateWebAudioFilters()` when `audioAudition.getState().isMusicActive` (or `getLoudnessTrimDb()`).

## `tests/test_web_flasher.py`
Keep ALL existing tests intact (except update line 2187 `app.js?v=20261211_01` -> `app.js?v=20261221_01`!). Append 3 tests:
1. `test_wave3_html_controls_present_and_unique`: verifies all 16 new IDs appear exactly once in `web/index.html`.
2. `test_wasm_v04_lm_optimizer_and_exact_preamp_real`: loads real `./wasm/dac_peq_wasm_bg.wasm` via `initSync`, tests `wasm_version() === "0.4.0"`, `optimize_bands_lm_json` (10 -> 5 bands, `rms_db < 0.8`), `fit_target_curve_json` (121-point curve -> 5 bands), `calculate_exact_peak_gain` (`Q=40` off-grid peak within `0.01 dB`), and `parse_preset_detailed_json` (`BW Oct` + stereo `Channel: L/R` warning).
3. `test_offline_autoeq_binary_file_valid`: loads actual `./data/autoeq.txt` and `./data/autoeq.bin` via `autoeq_binary.js`, asserts `count > 4000`, `byteLength === count * 121`, and searches `"Sennheiser HD 600"` and `"Truthear"`.

## Hard Security Rules
- ZERO new `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `alert`, `confirm`, or `prompt`.
- Do NOT weaken Double-EQ Guard or any hardware safety check.
- Read ONLY `CONTRACT.md`, your task file, and exact targeted line windows of your allowed files.
