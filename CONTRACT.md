# Wave 2 Contract: Standalone Browser DSP Modules & Offline AutoEq Binary Packer

All modules are zero-dependency, MIT-attributed to `EduardR02/unveil-eq` concepts, and MUST be safe to import in Node.js (no top-level `window`, `document`, `AudioWorkletProcessor`, or `registerProcessor` access).

## Role Ownership (Zero Overlap)

| Role | Combo | Owned Files |
| --- | --- | --- |
| `dsp_modules` | `army-coder` | `dac-peq-manager/web/modules/pink_wavetable.js`, `dac-peq-manager/web/modules/loudness_match.js` |
| `ring_and_bin` | `army-helper` | `dac-peq-manager/web/modules/live_ring_worklet.js`, `dac-peq-manager/web/modules/autoeq_binary.js` |
| `autoeq_packer` | `army-qa` | `dac-peq-manager/scripts/build_autoeq_bin.py` |
| `review` | `army-review` | READONLY |

## Exact Export Signatures & Specs

### 1. `dac-peq-manager/web/modules/pink_wavetable.js`
- `export const PINK_STRIDE = 32;`
- `export class FFT`:
  - `constructor(size)` (power of 2; allocates `this.size`, `this.real = new Float64Array(size)`, `this.imag = new Float64Array(size)`, precomputed bit-reversal and/or twiddle tables).
  - `transform(inverse = false)` — in-place radix-2 Cooley-Tukey FFT; when `inverse === true`, divides `real` and `imag` by `size`.
- `export function createPinkBandWavetable()`:
  - Uses `edge = 2 ** (1 / 6)`, `q = 1 / (edge - 1 / edge)`, `limit = 1.2`, `stride = PINK_STRIDE (32)`, `cycles = 8192` (fast in Node/browser while dense in pitch; `size = 2 * cycles = 16384`).
  - Deterministic xorshift32 PRNG (`seed = 0x37a36b19`, steps `seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; phase = seed * Math.PI / 0x80000000`). Note: use `seed |= 0` so signed shift matches 32-bit int.
  - Bins `low = Math.ceil(cycles / limit)` to `high = Math.floor(cycles * limit)`:
    - `r = k / cycles`, `offset = q * (r - 1 / r)`, `t = Math.min(1, (limit - Math.max(r, 1 / r)) / 0.015)`, `amp = (t * t * (3 - 2 * t)) / Math.sqrt(k * (1 + 2 * offset * offset))`.
    - Store at `idx = (k - cycles) & (size - 1)`: `real[idx] = amp * Math.cos(phase)`, `imag[idx] = amp * Math.sin(phase)`.
  - Run `fft.transform(true)`.
  - Interpolate complex envelope with cubic Catmull-Rom (`half = stride / 2 = 16` samples per envelope point) onto `out = new Float32Array(stride * cycles)` modulated by `cos(2*PI*p/stride)` and `-sin(2*PI*p/stride)`.
  - Peak-normalize `out` so max `Math.abs(out[i]) === 1.0` (if `peak > 0`). Return `out`.
- `export function pinkKnee(rate)`:
  - Returns `rate / 1.2 - Math.min(20000, rate / 2)`.
- `export function pinkRate(hz, rate, knee = pinkKnee(rate))`:
  - Returns `((hz <= knee ? hz : (hz + knee) / 2) * PINK_STRIDE) / rate`.

### 2. `dac-peq-manager/web/modules/loudness_match.js`
- `export function kWeightMagSq(hz, sampleRate = 48000)`:
  - ITU-R BS.1770 K-weighting cascade of two analog-derived/bilinear biquads (Stage 1 pre-filter high-shelf +4 dB @ ~1681.97 Hz Q=0.707175; Stage 2 RLB high-pass @ ~38.135 Hz Q=0.500327).
  - For `sampleRate === 48000` use standard BS.1770-4 coefficients:
    - Stage 1: `b=[1.53512485958697, -2.69169618940638, 1.19839281085285]`, `a=[1, -1.69065929318241, 0.73248077421585]`
    - Stage 2: `b=[1.0, -2.0, 1.0]`, `a=[1, -1.99004745483398, 0.99007225036621]`
  - For arbitrary `sampleRate`, compute general BS.1770 bilinear coefficients (`f0=1681.974450955533, G=3.999843853973347, Q=0.7071752369554196` and `f0=38.13547087602444, Q=0.5003270373238773`).
  - Evaluate `|H1(e^jw)|^2 * |H2(e^jw)|^2` (clamped `>= 0`, finite). At `1000 Hz`, normalize or verify `~1.0` (actually BS.1770 has `~0 dB` near `1 kHz`, `-3 dB` to `-8 dB` at `60-100 Hz`, and `+4 dB` at `4 kHz+`).
- `export function computePassageSpectrum(leftSamples, rightSamples, sampleRate = 48000, fftSize = 4096)`:
  - Import `FFT` from `./pink_wavetable.js`.
  - Hann-windowed Welch periodogram with 50% overlap (`hop = fftSize / 2`). Handle buffers shorter than `fftSize` gracefully (zero-pad single frame). Handle mono (`!rightSamples`) by mirroring `leftSamples`.
  - Weight each FFT bin `k = 0..fftSize/2` by `kWeightMagSq(k * binHz, sampleRate)` where `binHz = sampleRate / fftSize`.
  - Return `{ leftPower: Float64Array, rightPower: Float64Array, reference: number, binHz: number }` where `reference = sum(leftPower[k] + rightPower[k])`.
- `export function computeKWeightedTrimDb(spectrum, curveDbAtFreqFn)`:
  - If `!spectrum || !(spectrum.reference > 0)` return `0.0`.
  - Compute `equalized = sum_k (leftPower[k] + rightPower[k]) * Math.pow(10, curveDbAtFreqFn(k * binHz) / 10)`.
  - If `!(equalized > 0) || !Number.isFinite(equalized)` return `0.0`.
  - Return `Math.max(-12, Math.min(12, 10 * Math.log10(spectrum.reference / equalized)))`.
- `export function computeAdaptiveAbTrim(spectrum, eqCurveFn, bypassCurveFn = () => 0, mode = "full")`:
  - If `mode === "off"` or `!spectrum || !(spectrum.reference > 0)` return `{ eqTrimDb: 0, bypassTrimDb: 0 }`.
  - Compute `eqTrim = computeKWeightedTrimDb(spectrum, eqCurveFn)` and `bpTrim = computeKWeightedTrimDb(spectrum, bypassCurveFn)`.
  - Return `{ eqTrimDb: eqTrim, bypassTrimDb: bpTrim }`.

### 3. `dac-peq-manager/web/modules/live_ring_worklet.js`
- `export function createStereoBuffer(sampleRate, maxSeconds = 12)`:
  - `capacity = Math.max(1, Math.floor(sampleRate * maxSeconds))`.
  - Returns `{ left: new Float32Array(capacity), right: new Float32Array(capacity), capacity, write: 0, filled: 0 }`.
- `export class LiveRing`:
  - `constructor(ring)` storing `this.ring = ring`.
  - `append(ch0, ch1, offset = 0)`: appends stereo samples wrapping modulo `capacity`, updating `write` and `filled = Math.min(capacity, filled + count)`.
  - `reset()`: zeroes `write = 0`, `filled = 0` (and clears buffers optional/clean).
  - `take()`: returns chronological `{ sampleRate: undefined, length: filled, left: Float32Array(filled), right: Float32Array(filled) }` starting from oldest sample `(write - filled + capacity) % capacity`.
- Guard `AudioWorkletProcessor` / `registerProcessor("openpeq-live-ring", LiveRingProcessor)` behind `if (typeof AudioWorkletProcessor !== "undefined" && typeof registerProcessor === "function")`.
  - Inside `LiveRingProcessor`: keeps PCM strictly in RAM, skips leading silence (`abs <= 0.001`), handles `{ type: "record", value, reset }`, `{ type: "snapshot", id }`, and `{ type: "close" }`.

### 4. `dac-peq-manager/web/modules/autoeq_binary.js`
- `export const AUTOEQ_BIN_BINS = 121;`
- `export const AUTOEQ_BIN_FREQS = Float64Array.from({ length: AUTOEQ_BIN_BINS }, (_, i) => 20 * 2 ** (i / 12));`
- `export function parseAutoEqBinaryCatalog(namesText, binaryBuffer)`:
  - Split `namesText` on `/\r?\n/`, trim trailing empty lines (do NOT drop internal blank lines? Better: filter empty trailing lines via `.replace(/\r?\n$/, "").split(/\r?\n/)` when non-empty, `[]` when empty).
  - Normalize `binaryBuffer` (accept `ArrayBuffer`, `Uint8Array`, `Int8Array`). Validate `byteLength === names.length * AUTOEQ_BIN_BINS`; if mismatch throw descriptive `Error`.
  - Return `{ names, data: Int8Array, count: names.length }`.
- `export function getCurveFromBinaryCatalog(catalog, index)`:
  - Validate `index >= 0 && index < catalog.count` (throw `RangeError` otherwise).
  - Extract `db = new Float64Array(AUTOEQ_BIN_BINS)` with `db[i] = catalog.data[index * AUTOEQ_BIN_BINS + i] / 10.0`.
  - Return `{ freqs: AUTOEQ_BIN_FREQS, db }`.
- `export function searchBinaryCatalog(catalog, query, maxResults = 24)`:
  - Case-insensitive multi-word substring match against `catalog.names[i]`.
  - Return array of up to `maxResults` objects: `{ name, source: "AutoEq Offline", binaryIndex: i, isBinaryCurve: true }`.

### 5. `dac-peq-manager/scripts/build_autoeq_bin.py`
- Pure Python 3 stdlib only (`argparse`, `hashlib`, `math`, `pathlib`, `re`, `struct`, `sys`, `urllib.request`).
- Constants:
  - `AUTOEQ_REVISION = "7ae0f56d53074872b028649617a22bbb4232feb7"`
  - `EXPECTED_ZIP_SHA256 = "96cc6df6cad65523c120cfd263f2c42a32eeb8a14a82dbfda25f23699c50c00b"`
  - `BINS = 121`
- Pure helper `pack_curves_to_binary(entries: list[tuple[str, list[tuple[float, float]]]]) -> tuple[str, bytes]`:
  - Applies frequency-adaptive Gaussian smoothing (`20 * 2**(i/12)` Hz, `t = clamp(log2(f / 3500) / 1.5, 0, 1)`, `high = t*t*(3 - 2*t)`, `sigma = 0.045 + 0.175 * high`, `strength = 1.0 - 0.55 * high`), clamps smoothed gain to `[-12.0, 9.0]`, multiplies by `strength`, converts to signed `int8` tenths of a dB (`max(-128, min(127, round(10 * strength * clamp(gain, -12, 9))))`).
  - Returns `(names_text, binary_bytes)` sorted by name with `names.encode` newline-delimited (no trailing blank mismatch!).
- CLI `main()`:
  - `--out-dir` (default `dac-peq-manager/web/data`).
  - Fetches `results/hesuvi.zip`, `results/README.md`, `LICENSE` over **HTTPS** from `https://raw.githubusercontent.com/jaakkopasanen/AutoEq/{AUTOEQ_REVISION}/{path}`.
  - Verifies `hashlib.sha256(zip_bytes).hexdigest() == EXPECTED_ZIP_SHA256`; aborts with non-zero exit if mismatch!
  - Sequentially parses uncompressed local ZIP entries (`0x04034b50`), matches order with `results/README.md` (`^- \[(.+?)\]\(\./`, multiline), verifies `count == len(names)`, sorts by name, writes `autoeq.txt`, `autoeq.bin`, `autoeq-license.txt`.

## Hard Rules
- Read ONLY `CONTRACT.md` and your task file (these are brand-new files). Do NOT browse unrelated repo files.
- Never use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `alert`, `confirm`, or `prompt`.
- Keep all code clean and strictly syntax-checked.
