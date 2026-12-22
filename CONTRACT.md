# Wave 1 Contract: APO Parser Upgrades & Wave 1 QA

Core warped-bilinear math (`biquad.rs`, `models.rs`, `biquad.py`, `biquad_math.js`) is ALREADY committed on `HEAD`. Do NOT modify those files.

## Role Ownership (Zero Overlap)

| Role | Combo | Owned Files |
| --- | --- | --- |
| `rust_parser` | `army-coder` | `dac-peq-manager/crates/dac-peq-core/src/parser.rs` |
| `js_parser` | `army-helper` | `dac-peq-manager/web/modules/exporters.js` |
| `wave1_qa` | `army-qa` | `dac-peq-manager/crates/dac-peq-core/tests/test_parser.rs`, `dac-peq-manager/tests/test_biquad.py` |
| `review` | `army-review` | READONLY |

## Exact Specs

### 1. `ParsedPreset` (`parser.rs`)
Add backward-compatible fields (and initialize them in every constructor in `parser.rs`):
```rust
#[serde(default, skip_serializing_if = "Option::is_none")]
pub target_curve: Option<Vec<(f64, f64)>>,
#[serde(default, skip_serializing_if = "Vec::is_empty")]
pub warnings: Vec<String>,
```

### 2. Equalizer APO Extensions (`parser.rs` and `exporters.js`)
- **Unveil EQ header:** Detect `# Unveil EQ - <rate> Hz` or `# EQ Unlocked - <rate> Hz` (case-insensitive, allow optional BOM/leading whitespace). Parse `sample_rate` clamped to `[40000.0, 384000.0]` (default `48000.0`). If the next non-empty comment line is a plain title (not starting with `Preset:`, `Name:`, `Profile:`, `Description:`, `Keep `, `Starting `, `End `, `Added `, `Correction`, `Preference`, `Manual`, `None`, `Left/right`), use it as preset `name` unless an explicit `# Preset:`/`# Name:`/`# Profile:` sets it.
- **Filter aliases:** Accept `PK`, `PEAK`, `PEAKING`, `PEQ` -> `Peaking`/`"PK"`; `LS`, `LSC`, `LSQ`, `LSH`, `LOW_SHELF`, `LOWSHELF` -> `LowShelf`/`"LSQ"`; `HS`, `HSC`, `HSQ`, `HSH`, `HIGH_SHELF`, `HIGHSHELF` -> `HighShelf`/`"HSQ"`.
- **`BW Oct` -> `Q` conversion:** When encountering `BW` followed by optional `Oct` (case-insensitive) and numeric `bw`:
  - For Peaking filters with `bw > 0.0`:
    `w0 = 2.0 * PI * freq / sample_rate`
    If `abs(sin(w0)) > 1e-12`:
    `q = clamp(1.0 / (2.0 * sinh((LN_2 / 2.0) * bw * w0 / sin(w0))), 0.01, 1000.0)`
  - (In Rust, if `BW` appears on non-peaking filter, ignore or leave Q untouched.)
- **`Channel:` sections:** Parse `Channel: all`, `Channel: L`, `Channel: R`, `Channel: L R`, `Channel: R L` (case-insensitive).
  - Track separate sections: `all`, `left`, `right` (each holds `filters` and optional `graphic: Vec<(f64, f64)>`, plus per-channel preamp offset for L/R difference).
  - Do NOT duplicate L+R bands into `bands`: populate `bands` with `all` + `left` (or `right` if `left` is empty).
- **`GraphicEQ:` lines:** Support inline `GraphicEQ: f1 g1; f2 g2; ...` inside APO files (in addition to standalone single-line `GraphicEQ:` which still routes to `parse_graphiceq` in Rust).
  - In `parse_graphiceq`: keep existing `bands` output unchanged AND populate `target_curve = Some(points)`.
- **Flattening when `has_stereo || (has_graphic && has_parametric)` (Rust `parser.rs`):**
  - Generate 127 log-spaced frequencies `20.0..20000.0` via `crate::biquad::generate_log_frequencies(20.0, 20000.0, 127)`.
  - Evaluate `all` (log-frequency linear interpolation of `all.graphic` + sum of `WarpedBand::new(...).db_at_warped(warp_freq(f, sample_rate))` for enabled `all.filters`), and similarly `left` and `right` (including `left_preamp` / `right_preamp` offset if stereo preamps differ).
  - Combine: `mono[i] = all_db[i] + 0.5 * (left_db[i] + right_db[i])` when stereo, or `all_db[i]` otherwise.
  - Set `target_curve = Some(freqs.into_iter().zip(mono).collect())`.
  - Push descriptive warning(s) into `warnings` (e.g., `"Stereo Channel: L/R EQ detected; averaged L/R into a mono target curve and kept L+shared bands."` / `"Combined GraphicEQ and parametric filters flattened into a 127-point target curve."`).
  - Note: For JS `parseParametricEq`, populate `warnings` (array) when stereo or mixed `GraphicEQ:`+`Filter:` occurs, and `target_curve` (array of `[freq, db]` pairs) if a `GraphicEQ:` line was parsed.

## Hard Rules
- Read ONLY `CONTRACT.md`, your task file, and your own allowed file(s). Do NOT browse unrelated repo files.
- Never use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `alert`, `confirm`, or `prompt`.
- Keep all existing tests green.
