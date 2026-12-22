# Task 02 (Wave 2): Create `live_ring_worklet.js` & `autoeq_binary.js`

- **Role:** `ring_and_bin`
- **Allowed Files:** `dac-peq-manager/web/modules/live_ring_worklet.js,dac-peq-manager/web/modules/autoeq_binary.js`
- **Scope Rule:** Read ONLY `CONTRACT.md` and this file. Both target files are brand new; write them directly with `write_file`. Do NOT browse other repo files.

## Requirements
Implement both files strictly per `CONTRACT.md`:
1. `dac-peq-manager/web/modules/live_ring_worklet.js`:
   - Credit `EduardR02/unveil-eq` (MIT) in header comment.
   - Export `createStereoBuffer(sampleRate, maxSeconds = 12)` and `LiveRing` class (`append`, `reset`, `take`).
   - Guard `AudioWorkletProcessor` / `registerProcessor("openpeq-live-ring", LiveRingProcessor)` behind `if (typeof AudioWorkletProcessor !== "undefined" && typeof registerProcessor === "function")`.
   - Inside `LiveRingProcessor`: skip silence (`<= 0.001`) until signal heard, handle `{ type: "record", value, reset }`, `{ type: "snapshot", id }`, and `{ type: "close" }`. Never persist audio to storage.
2. `dac-peq-manager/web/modules/autoeq_binary.js`:
   - Credit `EduardR02/unveil-eq` (MIT) in header comment.
   - Export `AUTOEQ_BIN_BINS`, `AUTOEQ_BIN_FREQS`, `parseAutoEqBinaryCatalog`, `getCurveFromBinaryCatalog`, `searchBinaryCatalog`.
   - Validate `binaryBuffer` byteLength strictly equals `names.length * 121` (handle `ArrayBuffer`, `Uint8Array`, `Int8Array` cleanly, slicing view with `byteOffset` / `byteLength` if typed array).
   - Validate `index` bounds in `getCurveFromBinaryCatalog`.
   - Never use `innerHTML`, `eval`, `alert`, `confirm`, or `prompt`.
3. Run `run_syntax_check` on both files, then reply with a one-line summary and stop.
