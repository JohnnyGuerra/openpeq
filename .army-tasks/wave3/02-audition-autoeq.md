# Task 02 (Wave 3): Upgrade `audio_audition.js` & `autoeq_client.js`

- **Role:** `web_audition`
- **Allowed Files:** `dac-peq-manager/web/modules/audio_audition.js,dac-peq-manager/web/modules/autoeq_client.js`
- **Scope Rule:** Read ONLY `CONTRACT.md`, this file, and your 2 allowed files (read `audio_audition.js` lines 1-515 in one pass and `autoeq_client.js` lines 280-415). Do NOT browse unrelated repo files.

## Requirements
1. **`dac-peq-manager/web/modules/audio_audition.js`:**
   - Keep ALL existing behavior intact (`RAMP_TIME_CONSTANT`, `getWebAudioFilterType`, Double-EQ Guard, `startAxisPreview(freq, "bandpass")` MUST still create a `BiquadFilterNode` with `type = "bandpass"`!).
   - Implement everything specified in `CONTRACT.md` section 3:
     - `export function playbackStart(ctx, delay = 0.004)`
     - Imports from `./pink_wavetable.js`, `./loudness_match.js`, `./biquad_math.js`
     - `signal = "sine" | "pink13"` in `startTone` and `startAxisPreview` (cached wavetable per sampleRate, `pinkRate` playbackRate)
     - `loadAudioBuffer`, `startMusicLoop`, `stopMusicLoop`, `setAbMode`, `setLoudnessMatchEnabled`, `getLoudnessTrimDb`, `startBlindTrial`, `setBlindChoice`, `revealBlindTrial`, `startTabCapture`, `freezeTabLoop`, `stopTabCapture`
     - Extended `getState()` fields
     - Double-EQ Guard on `startMusicLoop` (when `isDoubleEqGuarded()` is true, connect flat to `ctx.destination` with ZERO software biquads!)
     - Helper `computeCurrentEqTrimDb()` using `computeKWeightedTrimDb(musicSpectrum, (f) => computeCompositeCurve(activeBands, preset.preamp || 0, [f], ctx.sampleRate)[0])` (or cache curve efficiently across `spectrum.leftPower.length` bins via a single `computeCompositeCurve` call so it's super fast!).
   - Wait: make sure `updateFilters()` safely checks `if (!audioCtx || isDoubleEqGuarded()) return;`.
   - Zero `innerHTML`, `alert`, `confirm`, `prompt`, `localStorage`, or `indexedDB`.
2. **`dac-peq-manager/web/modules/autoeq_client.js`:**
   - Keep `OFFLINE_AUTOEQ_FALLBACK` (lines 1-281) **COMPLETELY UNCHANGED**!
   - Implement `loadOfflineBinaryCatalog`, updated `loadAutoEqDatabase`, updated `searchAutoEqEntries` (safe when `entry.source` is `"AutoEq Offline"`), and updated `fetchAndParseAutoEqPreset` (returning `{ preamp: 0.0, bands: [], targetCurve: { freqs, db }, isOfflineBinary: true, isOfflineFallback: false }` when `entry.isBinaryCurve`) per `CONTRACT.md` section 4.
3. Run `run_syntax_check` on both files, then reply with a one-line summary and stop.
