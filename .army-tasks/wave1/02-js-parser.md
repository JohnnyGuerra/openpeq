# Task 02 (Wave 1): JS `parseParametricEq` APO Upgrades

- **Role:** `js_parser`
- **Allowed Files:** `dac-peq-manager/web/modules/exporters.js`
- **Scope Rule:** Read ONLY `CONTRACT.md`, this file, and `dac-peq-manager/web/modules/exporters.js` (lines 200-380 covers `parseParametricEq`). Do NOT browse other files.

## Requirements
Update `parseParametricEq(rawText, defaultName = "imported_peq")` in `web/modules/exporters.js`:
1. Strip leading `\uFEFF` BOM if present.
2. Detect `# Unveil EQ - <rate> Hz` or `# EQ Unlocked - <rate> Hz` header (case-insensitive) to set `sampleRate` (clamped `[40000, 384000]`, default `48000`). If an immediately following plain comment line appears (not `# Preset:`/`# Name:`/`# Profile:`/`# Description:`/`# Keep `/`# Starting `/`# End `/`# Added `/`# Correction`/`# Preference`/`# Manual`/`# None`/`# Left/right`), use it as `name` if no explicit name was set.
3. Convert `BW Oct <val>` (or `BW <val>`) on peaking (`PK`) filters to Q using:
   `const w0 = (2 * Math.PI * freq) / sampleRate; const qVal = 1 / (2 * Math.sinh((Math.LN2 / 2) * bw * w0 / Math.sin(w0)));`
   clamped to `[0.01, 1000]`.
   (Check `tLower === "bw"` and skip `"oct"` token if `tokens[i + 1]?.toLowerCase() === "oct"`!)
4. Track `Channel: all | L | R | L R | R L` sections (`all`, `left`, `right`). Keep `all` + `left` (or `right` if `left` empty) in `bands` so stereo files do NOT concatenate duplicate L+R bands. When `hasStereo` is true, add a warning string to `warnings`.
5. Support inline `GraphicEQ: f1 g1; f2 g2; ...` lines: parse numeric `[freq, gain]` pairs (20..22000 Hz) into `target_curve`, and if combined with `Filter:` lines (or standalone), populate `target_curve` and add a warning if mixed with parametric filters. (Only reject empty text / zero bands AND zero `target_curve`.)
6. Keep existing return fields `{ name, description, preamp, bands }` intact; add `warnings` and `target_curve` only when non-empty.
7. Run `run_syntax_check` on `dac-peq-manager/web/modules/exporters.js`, then reply with a one-line summary and stop.
