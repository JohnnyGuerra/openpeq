# Review Task (Wave 1): APO Parser Upgrades & QA

Read ONLY `CONTRACT.md`, this file, and these 4 changed files:
- `dac-peq-manager/crates/dac-peq-core/src/parser.rs`
- `dac-peq-manager/web/modules/exporters.js` (lines 200-420)
- `dac-peq-manager/crates/dac-peq-core/tests/test_parser.rs`
- `dac-peq-manager/tests/test_biquad.py` (last 60 lines)

Do NOT browse unrelated files. Check:
1. `BW Oct` -> `Q` formula matches `CONTRACT.md` in both Rust and JS (guarded against `sin(w0) == 0` and `bw <= 0`).
2. `PEQ`, `LS`, `LSC`, `HS`, `HSC` aliases and `# Unveil EQ - <rate> Hz` header/title parsing work in both Rust and JS.
3. Stereo `Channel: L`/`R` blocks do not duplicate bands into `bands`, emit warnings, and (in Rust) produce a 127-point `target_curve`.
4. Mixed `GraphicEQ:` + `Filter:` lines flatten accurately in Rust and warn in both Rust and JS.
5. No unsafe DOM sinks (`innerHTML`, `eval`, `alert`, `confirm`, `prompt`) were added.

Output a concise review ending with exactly `VERDICT: PASS` or `VERDICT: ISSUES_FOUND`.
