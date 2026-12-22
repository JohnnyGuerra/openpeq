# Task 02 (Wave 4): Wire Wave 3/4 Features into `web/app.js`

- **Role:** `ui_app_wiring`
- **Allowed Files:** `dac-peq-manager/web/app.js`
- **Scope Rule:** Read ONLY `CONTRACT.md`, this file, and these exact line windows of `dac-peq-manager/web/app.js`: L1-90, L970-995, L2104-2180, L2260-2300, L3035-3130, L3235-3385. Do NOT read the whole 3,520-line file and do NOT browse other files.

## Requirements
Implement every `web/app.js` item from `CONTRACT.md`:
1. Import `optimizeBandsLmWasm`, `fitTargetCurveWasm`, `parsePresetDetailedWasm`, `calculateExactPeakGainWasm` from `./modules/wasm_engine.js`.
2. Add `updateFitAccuracyBadge(diff)` and `optimizeForHardware(bands, targetCount)` (strictly using `textContent`, zero `innerHTML`).
3. Use `optimizeForHardware` in `setHardwareBandArchitecture` (when `fullBands.length > activeHardwareBands`) and `pullCommunityPreset`.
4. Handle `targetCurve` from offline 6,033-profile `autoeq.bin` in `pullCommunityPreset`, and `parsePresetDetailedWasm` (`warnings` + `target_curve`) in `fileInputPreset` (`fitTargetCurveWasm` into 10-band reference + active hardware bands).
5. Wire `#selSweepSignal` into `startTone`/`startSweepWithRange`, and `#btnMarkEarPeak` + `Space` keydown during active sweep (`sweepInterval !== null`, skipping editable inputs/selects/buttons) to insert/snap a `-2.5 dB, Q=4.0` peaking notch.
6. Wire all `#musicAuditionPanel` controls (`#btnLoadMusicFile`, `#fileInputMusic` with `<= 100 MB` cap, `#btnCaptureTab`, `#btnFreezeTabLoop`, `#btnMusicPlay`, `#btnAbEq`, `#btnAbBypass`, `#btnBlindTest`, `#btnBlindReveal`, `#chkLoudnessMatch`, `#lblLoudnessTrim`, `#lblMusicStatus`) strictly using `textContent` and `aria-pressed`. Update `#lblLoudnessTrim` inside `updateWebAudioFilters()` when music is active.
7. ZERO new `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `alert`, `confirm`, or `prompt`.
8. Preserve `isMoondropGen1Dsp` checks inside `triggerAutoApply` / `applyToDevice`, and preserve Double-EQ Guard.
9. Run `run_check` (`node --check dac-peq-manager/web/app.js`), then reply with a one-line summary and stop.
