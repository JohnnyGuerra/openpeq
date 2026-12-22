/**
 * pink_wavetable.js — Standalone pink-noise band wavetable builder.
 *
 * Conceptually based on the pink-noise band wavetable technique from
 * EduardR02/unveil-eq (MIT License). Zero dependencies; safe to import
 * in Node.js or the browser (no window/document access at top level).
 */

/** Samples per pitch step in the wavetable (envelope stride). */
export const PINK_STRIDE = 32;

/**
 * Minimal in-place radix-2 Cooley-Tukey FFT (real + imaginary parts).
 */
export class FFT {
  constructor(size) {
    if (!Number.isInteger(size) || size <= 0 || (size & (size - 1)) !== 0) {
      throw new Error(`FFT size must be a positive power of two, got ${size}`);
    }
    this.size = size;
    this.real = new Float64Array(size);
    this.imag = new Float64Array(size);
    this.levels = Math.log2(size);

    // Precomputed bit-reversal table.
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < this.levels; b++) {
        r = (r << 1) | (x & 1);
        x >>>= 1;
      }
      this.rev[i] = r >>> 0;
    }

    // Precomputed twiddle factors: twRe[m] + i * twIm[m], m = 0..size/2-1,
    // stepping around the lower half of the unit circle.
    const half = size / 2;
    this.twRe = new Float64Array(half);
    this.twIm = new Float64Array(half);
    for (let m = 0; m < half; m++) {
      const angle = (-2 * Math.PI * m) / size;
      this.twRe[m] = Math.cos(angle);
      this.twIm[m] = Math.sin(angle);
    }
  }

  /**
   * In-place transform of this.real/this.imag.
   * @param {boolean} inverse When true, performs the inverse (conjugate-free
   *   normalization) pass and divides outputs by size.
   */
  transform(inverse = false) {
    const size = this.size;
    const re = this.real;
    const im = this.imag;
    const rev = this.rev;

    if (inverse) {
      for (let i = 0; i < size; i++) {
        const j = rev[i];
        if (j > i) {
          let t = re[i]; re[i] = re[j]; re[j] = t;
          t = im[i]; im[i] = im[j]; im[j] = t;
        }
      }
    }

    // Bit-reversal permutation (skip for inverse pass which did it above).
    if (!inverse) {
      for (let i = 0; i < size; i++) {
        const j = rev[i];
        if (j > i) {
          let t = re[i]; re[i] = re[j]; re[j] = t;
          t = im[i]; im[i] = im[j]; im[j] = t;
        }
      }
    }

    // Radix-2 butterflies.
    const half = size / 2;
    for (let len = 2; len <= size; len <<= 1) {
      const step = size / len;
      for (let i = 0; i < size; i += len) {
        for (let j = 0; j < half; j += step) {
          const m = (j * (size / len)) / 2;
          const wRe = this.twRe[m];
          const wIm = this.twIm[m] * (inverse ? -1 : 1);
          const a = i + j;
          const b = a + half;
          const br = re[b];
          const bi = im[b];
          const tr = wRe * br - wIm * bi;
          const ti = wRe * bi + wIm * br;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] = re[a] + tr;
          im[a] = im[a] + ti;
        }
      }
    }

    if (inverse) {
      const inv = 1 / size;
      for (let i = 0; i < size; i++) {
        re[i] *= inv;
        im[i] *= inv;
      }
    }
  }
}

/**
 * Builds the pink-noise band wavetable: 32 samples per octave-step pitch,
 * 8192 cycles, complex band-limited spectrum, IFFT, Catmull-Rom
 * interpolation of the complex envelope, then peak normalization.
 *
 * @returns {Float32Array} wavetable of length PINK_STRIDE * cycles.
 */
export function createPinkBandWavetable() {
  const edge = 2 ** (1 / 6);
  const q = 1 / (edge - 1 / edge);
  const limit = 1.2;
  const stride = PINK_STRIDE;
  const cycles = 8192;
  const size = 2 * cycles; // 16384

  // Deterministic xorshift32 PRNG.
  let seed = 0x37a36b19;
  const randPhase = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    seed |= 0;
    return (seed * Math.PI) / 0x80000000;
  };

  const fft = new FFT(size);
  const low = Math.ceil(cycles / limit);
  const high = Math.floor(cycles * limit);
  for (let k = low; k <= high; k++) {
    const r = k / cycles;
    const offset = q * (r - 1 / r);
    const t = Math.min(1, (limit - Math.max(r, 1 / r)) / 0.015);
    const amp = (t * t * (3 - 2 * t)) / Math.sqrt(k * (1 + 2 * offset * offset));
    const phase = randPhase();
    const idx = (k - cycles) & (size - 1);
    fft.real[idx] = amp * Math.cos(phase);
    fft.imag[idx] = amp * Math.sin(phase);
  }
  fft.transform(true);

  // Interpolate the complex envelope with cubic Catmull-Rom onto the table.
  const half = stride / 2; // 16 samples per envelope point
  const out = new Float32Array(stride * cycles);
  const re = fft.real;
  const im = fft.imag;

  for (let p = 0; p < stride * cycles; p++) {
    const env = (p / stride) % cycles; // fractional envelope position in [0, cycles)
    const k0 = Math.floor(env);
    const t = env - k0;
    const u = 1 - t;
    const s = t * u * 0.5;
    const wa = -u * s;
    const wb = u + (2 - 3 * t) * s;
    const wc = t + (3 * t - 1) * s;
    const wd = -t * s;

    const i0 = ((k0 - 1 + cycles) % cycles);
    const i1 = k0 % cycles;
    const i2 = (k0 + 1) % cycles;
    const i3 = (k0 + 2) % cycles;

    let reSum = 0;
    let imSum = 0;
    // Envelope bins live in real/imag pairs at index bin (0..cycles-1) mapped
    // to both +freq and mirrored -freq storage: bin b -> index b and size - b.
    const readRe = (b) => re[b] + re[(size - b) & (size - 1)];
    const readIm = (b) => im[b] - im[(size - b) & (size - 1)];

    reSum = wa * readRe(i0) + wb * readRe(i1) + wc * readRe(i2) + wd * readRe(i3);
    imSum = wa * readIm(i0) + wb * readIm(i1) + wc * readIm(i2) + wd * readIm(i3);

    const angle = (2 * Math.PI * p) / stride;
    out[p] = reSum * Math.cos(angle) - imSum * Math.sin(angle);
  }

  // Peak-normalize so max |sample| === 1.0.
  let peak = 0;
  for (let i = 0; i < out.length; i++) {
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0) {
    const scale = 1 / peak;
    for (let i = 0; i < out.length; i++) {
      out[i] *= scale;
    }
  }
  return out;
}

/**
 * Effective rate knee for a given playback rate (Nyquist-style rolloff guard).
 * @param {number} rate playback rate
 * @returns {number}
 */
export function pinkKnee(rate) {
  return rate / 1.2 - Math.min(20000, rate / 2);
}

/**
 * Maps a frequency in Hz to a wavetable index at the given rate.
 * @param {number} hz frequency in Hz
 * @param {number} rate playback rate
 * @param {number} [knee] precomputed knee (defaults to pinkKnee(rate))
 * @returns {number}
 */
export function pinkRate(hz, rate, knee = pinkKnee(rate)) {
  return ((hz <= knee ? hz : (hz + knee) / 2) * PINK_STRIDE) / rate;
}