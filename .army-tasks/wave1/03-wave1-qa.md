# Task 03 (Wave 1): QA Tests for APO Parser & Warped-Bilinear Preamp

- **Role:** `wave1_qa`
- **Allowed Files:** `dac-peq-manager/crates/dac-peq-core/tests/test_parser.rs,dac-peq-manager/tests/test_biquad.py`
- **Scope Rule:** Read ONLY `CONTRACT.md`, this file, `dac-peq-manager/crates/dac-peq-core/tests/test_parser.rs`, and lines 360-407 of `dac-peq-manager/tests/test_biquad.py`. Do NOT browse other files.

## Requirements

1. **`dac-peq-manager/crates/dac-peq-core/tests/test_parser.rs`:**
   - Keep all 5 existing tests untouched.
   - Append:
     - `test_parse_apo_bw_oct_and_peq_alias`:
       Input:
       ```
       Preamp: -2.0 dB
       Filter 1: ON PEQ Fc 1000 Hz Gain -3.0 dB BW Oct 1.0
       Filter 2: ON LS Fc 80 Hz Gain +4.0 dB Q 0.71
       Filter 3: ON HS Fc 10000 Hz Gain +1.5 dB Q 0.71
       ```
       Assert `bands.len() == 3`, `bands[0].filter_type == FilterType::Peaking`, `(bands[0].q - 1.4142).abs() < 0.01`, `bands[1].filter_type == FilterType::LowShelf`, `bands[2].filter_type == FilterType::HighShelf`.
     - `test_parse_unveil_eq_header_stereo_and_mixed_graphiceq`:
       - Case A (stereo `Channel: L` / `Channel: R` with `# Unveil EQ - 48000 Hz` and `# My Headphones` title line, 1 shared `Filter` under `Channel: all`, 1 `Filter` under `Channel: L`, 1 `Filter` under `Channel: R`): assert `res.name.contains("My Headphones")`, `!res.warnings.is_empty()`, `res.target_curve.as_ref().map(|c| c.len()) == Some(127)`, and `res.bands.len() == 2` (NOT 3).
       - Case B (mixed `GraphicEQ: 20 0.0; 1000 3.0; 20000 0.0` + `Filter 1: ON PK Fc 1000 Hz Gain 2.0 dB Q 1.41`): assert `!res.warnings.is_empty()`, `let curve = res.target_curve.expect("target_curve")`, find point closest to `1000.0` Hz and assert `(pt.1 - 5.0).abs() < 0.25`.

2. **`dac-peq-manager/tests/test_biquad.py`:**
   - Keep all existing tests untouched.
   - Append two functions at the end of the file (matching lines 360-407 cleanly — note `math`, `calculate_rbj_biquad`, `calculate_peak_composite_gain`, `pytest` are already imported at top of file):
     - `test_biquad_high_sample_rate_low_bass_stability()`:
       - `ls = calculate_rbj_biquad("LSQ", freq=20.0, gain_db=4.0, q=0.71, fs=384000.0)`
       - `resp_20 = ls.response_at(20.0)`, `resp_10k = ls.response_at(10000.0)`
       - assert `math.isfinite(resp_20)` and `abs(resp_20 - 2.0) < 0.15` and `abs(resp_10k) < 0.1`
       - `pk = calculate_rbj_biquad("PK", freq=25.0, gain_db=3.0, q=1.41, fs=384000.0)`
       - `resp_25 = pk.response_at(25.0)`
       - assert `math.isfinite(resp_25)` and `abs(resp_25 - 3.0) < 0.05`
     - `test_exact_branch_and_bound_catches_narrow_off_grid_peak()`:
       - Narrow off-grid peak: `[{"type": "PK", "freq": 1337.17, "gain": 6.0, "q": 40.0, "enabled": True}]`, assert `abs(calculate_peak_composite_gain(bands, fs=48000.0) - 6.0) < 0.01`.
       - Disabled band returns `0.0`: `[{"type": "PK", "freq": 1000.0, "gain": 6.0, "q": 1.0, "enabled": False}]`.
       - High-Q low-shelf overshoot: `[{"type": "LSQ", "freq": 100.0, "gain": 3.0, "q": 2.0, "enabled": True}]`, assert `calculate_peak_composite_gain(shelf, fs=48000.0) > 3.0`.

## Verification
- Run `run_syntax_check` on `dac-peq-manager/tests/test_biquad.py`.
- Do NOT run `run_check` expecting `parser.rs` edits to exist yet in your isolated worktree (post-merge `--judge` runs `cargo test --workspace`).
- Reply with a one-line summary and stop.
