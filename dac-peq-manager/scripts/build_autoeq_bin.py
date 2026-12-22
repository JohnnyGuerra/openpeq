#!/usr/bin/env python3
"""Build the offline AutoEq binary catalog (autoeq.txt + autoeq.bin) for dac-peq-manager.

Credits / licenses
------------------
* Curve data: jaakkopasanen/AutoEq (MIT License)
  https://github.com/jaakkopasanen/AutoEq
  Pinned revision: 7ae0f56d53074872b028649617a22bbb4232feb7
* Packaging / smoothing approach inspired by: EduardR02/unveil-eq
  scripts/autoeq.ts (MIT License)
  https://github.com/EduardR02/unveil-eq

The output format is consumed by web/modules/autoeq_binary.js:

* ``autoeq.txt``  -- one headphone/headphone-profile name per line, sorted A-Z.
* ``autoeq.bin``  -- ``names.length * 121`` bytes, one signed int8 per bin,
  each value representing tenths of a dB (value / 10.0 == dB).
* Bin frequencies: ``20 * 2 ** (i / 12)`` Hz for ``i`` in ``[0, 121)``.

Pure Python 3, standard library only. No third-party dependencies.
"""

from __future__ import annotations

import argparse
import hashlib
import math
import pathlib
import re
import struct
import sys
import urllib.request

AUTOEQ_REVISION = "7ae0f56d53074872b028649617a22bbb4232feb7"
EXPECTED_ZIP_SHA256 = "96cc6df6cad65523c120cfd263f2c42a32eeb8a14a82dbfda25f23699c50c00b"
BINS = 121

AUTOEQ_BASE_URL = (
    "https://raw.githubusercontent.com/jaakkopasanen/AutoEq/{revision}/{path}"
)
LICENSE_CREDIT = (
    "AutoEq curve data: https://github.com/jaakkopasanen/AutoEq (MIT)\n"
    "Pinned revision: " + AUTOEQ_REVISION + "\n"
    "Packaging approach: https://github.com/EduardR02/unveil-eq "
    "scripts/autoeq.ts (MIT)\n"
)

# Bin center frequencies (equal-tempered octaves from 20 Hz), matching
# AUTOEQ_BIN_FREQS in web/modules/autoeq_binary.js.
BIN_FREQS = [20.0 * 2.0 ** (i / 12.0) for i in range(BINS)]

GRAPHIC_EQ_PREFIX = "GraphicEQ: "


def _clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def _interpolate_points_to_bins(points):
    """Resample ``[(freq_hz, gain_db), ...]`` onto the fixed 121-bin grid.

    Linear interpolation in log-frequency space; edge bins use the nearest
    measured point. An empty point list yields an all-zero (flat) curve.
    """
    if not points:
        return [0.0] * BINS

    pts = sorted(points, key=lambda fg: fg[0])
    freqs = [p[0] for p in pts]
    gains = [p[1] for p in pts]
    log_freqs = [math.log2(max(f, 1e-9)) for f in freqs]

    out = []
    for f in BIN_FREQS:
        if f <= freqs[0]:
            out.append(gains[0])
            continue
        if f >= freqs[-1]:
            out.append(gains[-1])
            continue
        lf = math.log2(f)
        # Locate the bracketing segment.
        j = 0
        for k in range(len(log_freqs) - 1):
            if log_freqs[k] <= lf <= log_freqs[k + 1]:
                j = k
                break
        span = log_freqs[j + 1] - log_freqs[j]
        if span <= 0.0:
            out.append(gains[j])
        else:
            frac = (lf - log_freqs[j]) / span
            out.append(gains[j] + frac * (gains[j + 1] - gains[j]))
    return out


def _smooth_curve(gains):
    """Frequency-adaptive Gaussian smoothing.

    High-frequency corrections are smoothed more aggressively and scaled
    back (``strength``), mirroring unveil-eq's autoeq.ts behaviour.
    Returns ``[(smoothed_gain, strength), ...]``.
    """
    n = len(gains)
    result = []
    for i in range(n):
        t = _clamp(math.log2(BIN_FREQS[i] / 3500.0) / 1.5, 0.0, 1.0)
        high = t * t * (3.0 - 2.0 * t)
        sigma = 0.045 + 0.175 * high
        strength = 1.0 - 0.55 * high

        acc = 0.0
        total = 0.0
        if sigma > 0.0:
            radius = max(1, int(math.ceil(3.0 * sigma)))
            lo = max(0, i - radius)
            hi = min(n, i + radius + 1)
            for j in range(lo, hi):
                w = math.exp(-0.5 * ((j - i) / sigma) ** 2)
                acc += w * gains[j]
                total += w
        # Zero-total guard for degenerate kernels / tiny inputs.
        smoothed = (acc / total) if total > 0.0 else gains[i]
        result.append((smoothed, strength))
    return result


def pack_curves_to_binary(entries):
    """Pack ``list[tuple[str, list[tuple[float, float]]]]`` into catalog form.

    Returns ``(names_text, binary_bytes)`` where ``names_text`` is a
    newline-delimited list of profile names (sorted ascending, no trailing
    newline) and ``binary_bytes`` holds ``len(entries) * BINS`` signed int8
    values (tenths of a dB).
    """
    ordered = sorted(entries, key=lambda e: e[0])
    names_text = "\n".join(name for name, _points in ordered)

    binary = bytearray()
    for _name, points in ordered:
        gains = _interpolate_points_to_bins(points)
        for gain, strength in _smooth_curve(gains):
            clamped = _clamp(gain, -12.0, 9.0)
            q = round(10.0 * strength * clamped)
            binary.append(int(_clamp(q, -128, 127)) & 0xFF)
    return names_text, bytes(binary)


def parse_graphic_eq_text(text):
    """Extract ``[(freq_hz, gain_db), ...]`` from a GraphicEQ text blob."""
    for line in text.splitlines():
        line = line.strip()
        if not line.startswith(GRAPHIC_EQ_PREFIX):
            continue
        body = line[len(GRAPHIC_EQ_PREFIX):]
        points = []
        for token in body.split(";"):
            token = token.strip()
            if not token:
                continue
            parts = token.split()
            if len(parts) < 2:
                continue
            try:
                freq = float(parts[0])
                gain = float(parts[1])
            except ValueError:
                continue
            if freq > 0.0:
                points.append((freq, gain))
        if points:
            return points
    return None


def parse_zip_local_entries(data):
    """Yield ``(name, blob)`` from an uncompressed ZIP's sequential local headers."""
    p = 0
    size = len(data)
    while p + 30 <= size:
        if struct.unpack_from("<I", data, p)[0] != 0x04034B50:
            break
        comp_method = struct.unpack_from("<H", data, p + 8)[0]
        comp_size = struct.unpack_from("<I", data, p + 18)[0]
        fname_len = struct.unpack_from("<H", data, p + 26)[0]
        extra_len = struct.unpack_from("<H", data, p + 28)[0]
        if comp_method != 0:
            raise RuntimeError(
                "ZIP entry at offset %d uses compression method %d; "
                "expected stored (0)" % (p, comp_method)
            )
        header_end = p + 30
        name = data[header_end:header_end + fname_len].decode("utf-8")
        start = header_end + fname_len + extra_len
        blob = data[start:start + comp_size]
        yield name, blob
        p = start + comp_size


def _fetch_bytes(url):
    if not url.startswith("https://"):
        raise RuntimeError("Refusing to download over non-HTTPS URL: %s" % url)
    with urllib.request.urlopen(url) as response:
        return response.read()


def _download(revision, path):
    url = AUTOEQ_BASE_URL.format(revision=revision, path=path)
    return _fetch_bytes(url)


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Build the offline AutoEq binary catalog."
    )
    parser.add_argument(
        "--out-dir",
        default="dac-peq-manager/web/data",
        help="Output directory (default: dac-peq-manager/web/data).",
    )
    args = parser.parse_args(argv)

    out_dir = pathlib.Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    print("Downloading AutoEq revision %s ..." % AUTOEQ_REVISION)
    zip_bytes = _download(AUTOEQ_REVISION, "results/hesuvi.zip")
    readme_bytes = _download(AUTOEQ_REVISION, "results/README.md")
    license_bytes = _download(AUTOEQ_REVISION, "LICENSE")

    digest = hashlib.sha256(zip_bytes).hexdigest()
    if digest != EXPECTED_ZIP_SHA256:
        print(
            "ERROR: SHA-256 mismatch for results/hesuvi.zip\n"
            "  expected: %s\n  got:      %s" % (EXPECTED_ZIP_SHA256, digest),
            file=sys.stderr,
        )
        return 1

    readme_text = readme_bytes.decode("utf-8", errors="replace")
    names = re.findall(r"^- \[(.+?)\]\(\./", readme_text, re.M)

    curves = []
    for name, blob in parse_zip_local_entries(zip_bytes):
        if name.endswith("/"):
            continue
        text = blob.decode("utf-8", errors="replace")
        points = parse_graphic_eq_text(text)
        if points is None:
            continue
        curves.append((name, points))

    if len(curves) != len(names):
        print(
            "ERROR: curve count mismatch: ZIP has %d curves, README lists %d names"
            % (len(curves), len(names)),
            file=sys.stderr,
        )
        return 1

    entries = [(names[i], curves[i][1]) for i in range(len(names))]
    names_text, binary = pack_curves_to_binary(entries)

    (out_dir / "autoeq.txt").write_text(names_text + "\n", encoding="utf-8")
    (out_dir / "autoeq.bin").write_bytes(binary)

    license_text = license_bytes.decode("utf-8", errors="replace")
    (out_dir / "autoeq-license.txt").write_text(
        license_text.rstrip("\n") + "\n\n" + LICENSE_CREDIT, encoding="utf-8"
    )

    print(
        "Wrote %d profiles: %s/autoeq.txt, %s/autoeq.bin, %s/autoeq-license.txt"
        % (len(entries), out_dir, out_dir, out_dir)
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
