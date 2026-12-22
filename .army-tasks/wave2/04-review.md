# Review Task (Wave 2): Standalone Web DSP Modules & AutoEq Binary Packer

Read ONLY `CONTRACT.md`, this file, and these 5 new files:
- `dac-peq-manager/web/modules/pink_wavetable.js`
- `dac-peq-manager/web/modules/loudness_match.js`
- `dac-peq-manager/web/modules/live_ring_worklet.js`
- `dac-peq-manager/web/modules/autoeq_binary.js`
- `dac-peq-manager/scripts/build_autoeq_bin.py`

Do NOT browse unrelated files. Check:
1. All 4 JS files are Node-safe (no top-level `window`, `document`, `AudioWorkletProcessor`, or `registerProcessor`) and match `CONTRACT.md` export names.
2. `pink_wavetable.js` uses deterministic xorshift seed, Catmull-Rom interpolation, peak normalization `<= 1.0`, and Nyquist knee clamping.
3. `loudness_match.js` computes BS.1770 K-weighting properly (safe at 48 kHz and arbitrary sample rates), handles short/mono buffers, and clamps trim to `[-12, 12]`.
4. `live_ring_worklet.js` keeps audio strictly in RAM and wraps chronologically on snapshot.
5. `autoeq_binary.js` validates `byteLength === names.length * 121` and handles typed-array `byteOffset`/`byteLength` views.
6. `build_autoeq_bin.py` downloads strictly over HTTPS from pinned revision `7ae0f56d53074872b028649617a22bbb4232feb7` and verifies `EXPECTED_ZIP_SHA256` before parsing.
7. Zero unsafe DOM/exec sinks (`innerHTML`, `eval`, `exec`, `alert`, etc.).

Output a concise review ending with exactly `VERDICT: PASS` or `VERDICT: ISSUES_FOUND`.
