# Review Task (Wave 3): WASM Bindings, Auditioning, AutoEq Client & Tests

Inspect ONLY `CONTRACT.md`, this file, and these changed files (use line windows where helpful):
- `dac-peq-manager/crates/dac-peq-wasm/src/lib.rs` (tail / new exports)
- `dac-peq-manager/web/modules/wasm_engine.js` (tail / new wrappers)
- `dac-peq-manager/web/modules/audio_audition.js` (new imports, `playbackStart`, `pink13`, music/AB/blind/tab-capture)
- `dac-peq-manager/web/modules/autoeq_client.js` (lines 280-end)

Keep it fast (<=8 turns). Verify:
1. Every `mod.<fn>` in `wasm_engine.js` matches a `#[wasm_bindgen]` export in `lib.rs`.
2. Double-EQ Guard is strictly preserved in `audio_audition.js` for `startTone`, `startNoise`, `startAxisPreview`, AND `startMusicLoop`.
3. `OFFLINE_AUTOEQ_FALLBACK` is unchanged in `autoeq_client.js`.
4. Zero `innerHTML`, `eval`, `alert`, `confirm`, `prompt`, `localStorage`, or `indexedDB` added in `audio_audition.js` / `autoeq_client.js`.

End with exactly `VERDICT: PASS` or `VERDICT: ISSUES_FOUND`.
