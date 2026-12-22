# Task 01 (Wave 2): Create `pink_wavetable.js` & `loudness_match.js`

- **Role:** `dsp_modules`
- **Allowed Files:** `dac-peq-manager/web/modules/pink_wavetable.js,dac-peq-manager/web/modules/loudness_match.js`
- **Scope Rule:** Read ONLY `CONTRACT.md` and this file. Both target files are brand new; write them directly with `write_file`. Do NOT browse other repo files.

## Requirements
Implement both files strictly per `CONTRACT.md`:
1. `dac-peq-manager/web/modules/pink_wavetable.js`:
   - Credit `EduardR02/unveil-eq` (MIT) in header comment.
   - Export `PINK_STRIDE`, `FFT`, `createPinkBandWavetable`, `pinkKnee`, `pinkRate`.
   - Use Catmull-Rom cubic interpolation (matching `t = j / half; u = 1 - t; s = t * u * 0.5; wa = -u * s; wb = u + (2 - 3 * t) * s; wc = t + (3 * t - 1) * s; wd = -t * s;`).
   - Peak-normalize `out` so max `|sample| <= 1.0`.
   - Guard zero-length / non-power-of-two `FFT` size cleanly.
2. `dac-peq-manager/web/modules/loudness_match.js`:
   - Credit `EduardR02/unveil-eq` (MIT) in header comment.
   - Import `{ FFT } from "./pink_wavetable.js"`.
   - Export `kWeightMagSq`, `computePassageSpectrum`, `computeKWeightedTrimDb`, `computeAdaptiveAbTrim`.
   - Ensure `computePassageSpectrum` safely handles short buffers (`leftSamples.length < fftSize`) and mono inputs (`!rightSamples`).
   - Ensure `computeKWeightedTrimDb` returns exact `-3.0` dB when `curveDbAtFreqFn = () => 3.0`, and clamps to `[-12, 12]`.
3. Run `run_syntax_check` on both files, then reply with a one-line summary and stop.
