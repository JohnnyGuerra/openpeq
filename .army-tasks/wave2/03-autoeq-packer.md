# Task 03 (Wave 2): Create `scripts/build_autoeq_bin.py`

- **Role:** `autoeq_packer`
- **Allowed Files:** `dac-peq-manager/scripts/build_autoeq_bin.py`
- **Scope Rule:** Read ONLY `CONTRACT.md` and this file. Target file is brand new; write it directly with `write_file`. Do NOT browse other repo files.

## Requirements
Create `dac-peq-manager/scripts/build_autoeq_bin.py` strictly per `CONTRACT.md`:
1. Stdlib-only Python 3 (`argparse`, `hashlib`, `math`, `pathlib`, `re`, `struct`, `sys`, `urllib.request`).
2. Credit `EduardR02/unveil-eq` `scripts/autoeq.ts` (MIT) and `jaakkopasanen/AutoEq` (MIT).
3. Constants:
   - `AUTOEQ_REVISION = "7ae0f56d53074872b028649617a22bbb4232feb7"`
   - `EXPECTED_ZIP_SHA256 = "96cc6df6cad65523c120cfd263f2c42a32eeb8a14a82dbfda25f23699c50c00b"`
   - `BINS = 121`
4. Expose pure testable `pack_curves_to_binary(entries)` (taking `list[tuple[str, list[tuple[float, float]]]]` and returning `(names_text, binary_bytes)`). Note: handle single-entry or small inputs safely (zero `total` guard), sort entries by name ascending, use `struct.pack(f"{len(vals)}b", *vals)` or `bytearray` with `(v & 0xFF)` for signed int8 tenths of a dB.
5. Note on sequential ZIP local header parsing: `struct.unpack_from("<I", data, p)[0] == 0x04034B50`; `fname_len = struct.unpack_from("<H", data, p + 26)[0]`; `extra_len = struct.unpack_from("<H", data, p + 28)[0]`; `comp_size = struct.unpack_from("<I", data, p + 18)[0]`; `comp_method = struct.unpack_from("<H", data, p + 8)[0]`; verify `comp_method == 0` (uncompressed), slice `data[start:start+comp_size]`, strip `"GraphicEQ: "` prefix, parse `freq gain` pairs separated by `"; "`.
6. Download strictly over HTTPS, verify exact SHA-256 BEFORE parsing, verify `len(presets) == len(names)`, write `autoeq.txt`, `autoeq.bin`, `autoeq-license.txt` into `--out-dir` (default `dac-peq-manager/web/data`, created via `mkdir(parents=True, exist_ok=True)`).
7. Run `run_syntax_check` on `dac-peq-manager/scripts/build_autoeq_bin.py`, then reply with a one-line summary and stop.
