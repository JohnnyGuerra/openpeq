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
    for (let len = 2; len <= size; len <<= 1) {
      const halfLen = len >> 1;
      const step = size / len;
      const sign = inverse ? -1 : 1;
      for (let i = 0; i < size; i += len) {
        for (let j = 0; j < halfLen; j++) {
          const m = j * step;
          const wRe = this.twRe[m];
          const wIm = this.twIm[m] * sign;
          const a = i + j;
          const b = a + halfLen;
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

  // Interpolate the complex envelope with cubic Catmull-Rom onto the table,
  // then modulate it onto the carrier (32 samples/cycle).
  const mask = size - 1;
  const half = stride / 2; // 16 samples per envelope point
  const out = new Float32Array(stride * cycles);
  const re = fft.real;
  const im = fft.imag;
  const cos = new Float64Array(stride);
  const sin = new Float64Array(stride);
  for (let i = 0; i < stride; i++) {
    const angle = (2 * Math.PI * i) / stride;
    cos[i] = Math.cos(angle);
    sin[i] = Math.sin(angle);
  }

  for (let i = 0; i < size; i++) {
    const a = (i - 1) & mask;
    const b = (i + 1) & mask;
    const c = (i + 2) & mask;
    for (let j = 0; j < half; j++) {
      const t = j / half;
      const u = 1 - t;
      const s = t * u * 0.5;
      const wa = -u * s;
      const wb = u + (2 - 3 * t) * s;
      const wc = t + (3 * t - 1) * s;
      const wd = -t * s;
      const x = wa * re[a] + wb * re[i] + wc * re[b] + wd * re[c];
      const y = wa * im[a] + wb * im[i] + wc * im[b] + wd * im[c];
      const n = i * half + j;
      const p = n % stride;
      out[n] = x * cos[p] - y * sin[p];
    }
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