# Task 01 (Wave 1): Rust APO Parser Upgrades

- **Role:** `rust_parser`
- **Allowed Files:** `dac-peq-manager/crates/dac-peq-core/src/parser.rs`
- **Scope Rule:** Read ONLY `CONTRACT.md`, this file, and `dac-peq-manager/crates/dac-peq-core/src/parser.rs`. Do NOT browse other files.

## Requirements
Implement every Rust `parser.rs` item in `CONTRACT.md`:
1. Add `target_curve: Option<Vec<(f64, f64)>>` and `warnings: Vec<String>` (with `#[serde(default, skip_serializing_if = ...)]`) to `ParsedPreset` and initialize them in all `ParsedPreset { ... }` constructors (`parse_equalizer_apo`, `parse_graphiceq`, `parse_poweramp_string`, `parse_json_preset`).
2. Update `looks_like_apo` to also match `"graphiceq:"` and `"channel:"`.
3. Add shared `parse_graphiceq_points(line: &str) -> Vec<(f64, f64)>` and use it in both `parse_graphiceq` (keep `bands` unchanged and set `target_curve = Some(points)`) and `parse_equalizer_apo`.
4. Update `parse_apo_filter_line(line: &str, sample_rate: f64) -> Option<BiquadBand>`:
   - Accept `PEQ`, `LS`, `LSC`, `HS`, `HSC`.
   - Handle `BW Oct <val>` and `BW <val>` with the exact formula in `CONTRACT.md` (using `std::f64::consts::{LN_2, PI}`). Note: guard `w0.sin().abs() > 1e-12` and `bw > 0.0`.
5. Update `parse_equalizer_apo(text: &str)`:
   - Strip leading UTF-8 BOM `\u{feff}` if present.
   - Detect `# Unveil EQ - <rate> Hz` / `# EQ Unlocked - <rate> Hz` header and optional title comment per `CONTRACT.md`.
   - Track `Channel:` sections (`All`, `Left`, `Right`), per-section `Preamp:`, `GraphicEQ:`, and `Filter:` lines.
   - Preserve exact behavior for normal mono APO files (plus `PEQ` and `BW Oct`).
   - When `has_stereo || (has_graphic && has_parametric)`, compute the 127-point `target_curve` using `crate::biquad::{generate_log_frequencies, warp_freq, WarpedBand}`, push clear warning(s) into `warnings`, and populate `bands` from `all` + `left` (or `right` if `left` empty), never duplicating L+R bands.
   - Only error if `bands.is_empty() && target_curve.is_none() && preamp.abs() < 1e-6`.
   - Run `run_check` to verify `cargo check -p dac-peq-core` exits 0 with no errors.
6. Reply with a one-line summary and stop.
