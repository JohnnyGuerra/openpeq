# Task 03 (Wave 3): `ATTRIBUTION.md` & `tests/test_unveil_upgrades.py`

- **Role:** `docs_and_qa`
- **Allowed Files:** `dac-peq-manager/ATTRIBUTION.md,dac-peq-manager/tests/test_unveil_upgrades.py`
- **Scope Rule:** Read ONLY `CONTRACT.md`, this file, and `dac-peq-manager/ATTRIBUTION.md` (lines 68-120). Do NOT browse unrelated repo files.

## Requirements
1. **`dac-peq-manager/ATTRIBUTION.md`:**
   - Insert a concise section under `## 2. DSP Mathematics & Acoustic Engineering` crediting [`EduardR02/unveil-eq`](https://github.com/EduardR02/unveil-eq) (Author: `@EduardR02`, License: MIT License) for warped-bilinear biquad evaluation & turning-point branch-and-bound preamp, matching-pursuit + Levenberg-Marquardt PEQ fitting, bidirectional boost-slope guard, 1/3-octave pink noise wavetable, ITU-R BS.1770 K-weighted loudness matching, rolling RAM `AudioWorklet` ring buffer, and compact binary AutoEq curve packing.
2. **`dac-peq-manager/tests/test_unveil_upgrades.py`:**
   - Write clean pytest tests (use `subprocess.run(["node", "--input-type=module", "-e", ...], cwd=WEB_DIR, capture_output=True, text=True, check=True)` with `pytestmark = pytest.mark.skipif(shutil.which("node") is None, ...)`).
   - Cover all 6 areas in `CONTRACT.md` section 5:
     - `test_pink_wavetable_and_fft_invariants`
     - `test_loudness_match_k_weight_and_trim`
     - `test_live_ring_wrap_and_reset`
     - `test_autoeq_binary_roundtrip_and_corruption` (import `scripts/build_autoeq_bin.py` via `importlib` or `sys.path`, call `pack_curves_to_binary`, pass base64 bytes to Node `parseAutoEqBinaryCatalog`, verify curve values within `0.2 dB`, verify length-mismatch throws)
     - `test_exporters_bw_oct_unveil_header_and_stereo` (assert `BW Oct 1.0` -> `Q ≈ 1.4142`, blank line before title, stereo warning without R duplication, `freq=0` or `bw=-1` never produces NaN Q)
     - `test_audio_audition_pink13_music_ab_blind_and_double_eq_guard` (mock `AudioContext` supporting `createBuffer`, `createBufferSource` with `playbackRate`, `createGain`, `createBiquadFilter`, `createOscillator`; verify `playbackStart` sample alignment, `startTone(4000, "pink13")`, `loadAudioBuffer` + `startMusicLoop` + `setAbMode` + `setLoudnessMatchEnabled` + `startBlindTrial`/`revealBlindTrial`, AND Double-EQ Guard creates 0 biquads on `startMusicLoop`).
   - Run `run_syntax_check` on `dac-peq-manager/tests/test_unveil_upgrades.py`. (Do NOT fail if `audio_audition.js` doesn't have the Wave 3 edits yet in your isolated worktree — `--judge` runs pytest post-merge!)
   - Reply with a one-line summary and stop.
