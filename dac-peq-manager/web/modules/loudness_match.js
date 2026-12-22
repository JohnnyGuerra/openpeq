/**
 * loudness_match.js — K-weighted (ITU-R BS.1770) loudness passage analysis
 * and adaptive A/B trim helpers.
 *
 * Conceptually based on techniques from EduardR02/unveil-eq (MIT License).
 * Zero dependencies; safe to import in Node.js or the browser.
 */

import { FFT } from "./pink_wavetable.js";

// Pre-allocated FFT instances keyed by size (48k / 4096 dominates usage).
const fftCache = new Map();
const getFft = (size) => {
  let f = fftCache.get(size);
  if (!f) {
    f = new FFT(size);
    fftCache.set(size, f);
  }
  f.real.fill(0);
  f.imag.fill(0);
  return f;
};

// Biquad magnitude-squared response |H(e^jw)|^2.
function biquadMagSq(b0, b1, b2, a0, a1, a2, w) {
  const cw = Math.cos(w);
  const cw2 = Math.cos(2 * w);
  const sw = Math.sin(w);
  const sw2 = Math.sin(2 * w);
  // Numerator: b0 + b1 e^-jw + b2 e^-2jw  -> real/imag parts
  const nr = b0 + b1 * cw + b2 * cw2;
  const ni = -(b1 * sw + b2 * sw2);
  // Denominator: a0 + a1 e^-jw + a2 e^-2jw
  const dr = a0 + a1 * cw + a2 * cw2;
  const di = -(a1 * sw + a2 * sw2);
  const nMagSq = nr * nr + ni * ni;
  const dMagSq = dr * dr + di * di;
  if (dMagSq === 0) return 0;
  return nMagSq / dMagSq;
}

/**
 * K-weighting magnitude-squared gain at a frequency (ITU-R BS.1770).
 * Stage 1: high-shelf +4 dB @ ~1681.97 Hz, Q = 0.707175.
 * Stage 2: RLB high-pass @ ~38.135 Hz, Q = 0.500327.
 *
 * @param {number} hz frequency in Hz
 * @param {number} [sampleRate=48000]
 * @returns {number} |H1|^2 * |H2|^2 (finite, >= 0)
 */
export function kWeightMagSq(hz, sampleRate = 48000) {
  let s1;
  let s2;
  if (sampleRate === 48000) {
    s1 = {
      b: [1.53512485958697, -2.69169618940638, 1.19839281085285],
      a: [1, -1.69065929318241, 0.73248077421585],
    };
    s2 = { b: [1.0, -2.0, 1.0], a: [1, -1.99004745483398, 0.99007225036621] };
  } else {
    const fs = sampleRate;
    // Stage 1: high shelf, G = 3.999843853973347 dB, f0 = 1681.974450955533 Hz,
    // Q = 0.7071752369554196 (BS.1770 general bilinear form).
    const G = 3.999843853973347;
    const f0 = 1681.974450955533;
    const Q = 0.7071752369554196;
    const A = 10 ** (G / 40);
    const Ks = Math.tan((Math.PI * f0) / fs);
    const Ks2 = Ks * Ks;
    const sqrtA = Math.sqrt(A);
    const alphaS = (sqrtA * Ks) / Q;
    const normS = 1 + alphaS / A + Ks2;
    const shelf = {
      b: [
        (A + 1 + (A - 1) * Ks2 + 2 * sqrtA * alphaS) / normS,
        (-2 * (A - 1 + (A - 1) * Ks2)) / normS,
        (A + 1 + (A - 1) * Ks2 - 2 * sqrtA * alphaS) / normS,
      ],
      a: [1, (2 * (Ks2 - 1)) / normS, (A + 1 - (A - 1) * Ks2 + 2 * sqrtA * alphaS) / normS],
    };

    // Stage 2: RLB high-pass, f0 = 38.13547087602444 Hz, Q = 0.5003270373238773.
    const f0h = 38.13547087602444;
    const Qh = 0.5003270373238773;
    const Kh = Math.tan((Math.PI * f0h) / fs);
    const Kh2 = Kh * Kh;
    const alphaH = Kh / Qh;
    const normH = 1 + alphaH + Kh2;
    const hp = {
      b: [1 / normH, -2 / normH, 1 / normH],
      a: [1, (2 * (Kh2 - 1)) / normH, (1 - alphaH + Kh2) / normH],
    };
    s1 = shelf;
    s2 = hp;
  }

  const w = (2 * Math.PI * hz) / sampleRate;
  const m1 = biquadMagSq(s1.b[0], s1.b[1], s1.b[2], s1.a[0], s1.a[1], s1.a[2], w);
  const m2 = biquadMagSq(s2.b[0], s2.b[1], s2.b[2], s2.a[0], s2.a[1], s2.a[2], w);
  const mag = m1 * m2;
  if (!Number.isFinite(mag)) return 0;
  return Math.max(0, mag);
}

/**
 * Welch-style K-weighted power spectrum of a stereo (or mono) passage.
 *
 * @param {Float32Array|Float64Array|number[]} leftSamples
 * @param {Float32Array|Float64Array|number[]|null} rightSamples optional
 * @param {number} [sampleRate=48000]
 * @param {number} [fftSize=4096] power-of-two FFT size
 * @returns {{leftPower: Float64Array, rightPower: Float64Array, reference: number, binHz: number}}
 */
export function computePassageSpectrum(
  leftSamples,
  rightSamples,
  sampleRate = 48000,
  fftSize = 4096
) {
  const halfBins = (fftSize >> 1) + 1;
  const leftPower = new Float64Array(halfBins);
  const rightPower = new Float64Array(halfBins);

  const right = rightSamples && rightSamples.length > 0 ? rightSamples : null;
  const numFrames = Math.max(1, Math.ceil((leftSamples ? leftSamples.length : 0) / (fftSize >> 1)));

  const fft = getFft(fftSize);

  // Hann window with power normalization for periodogram scaling.
  const window = new Float64Array(fftSize);
  let winPowerSum = 0;
  for (let i = 0; i < fftSize; i++) {
    window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / fftSize));
    winPowerSum += window[i] * window[i];
  }
  const norm = 1 / (fftSize * winPowerSum);

  const hop = fftSize >> 1;
  for (let frame = 0; frame < numFrames; frame++) {
    const start = frame * hop;
    if (start >= (leftSamples ? leftSamples.length : 0)) break;
    for (let i = 0; i < fftSize; i++) {
      const idx = start + i;
      const inRange = idx < leftSamples.length;
      fft.real[i] = (inRange ? leftSamples[idx] : 0) * window[i];
      fft.imag[i] = 0;
    }
    fft.transform(false);

    // Frequency-domain power accumulation for left channel.
    for (let k = 0; k < halfBins; k++) {
      const re = fft.real[k];
      const im = fft.imag[k];
      leftPower[k] += (re * re + im * im) * norm;
    }

    if (right) {
      for (let i = 0; i < fftSize; i++) {
        const idx = start + i;
        const inRange = idx < right.length;
        fft.real[i] = (inRange ? right[idx] : 0) * window[i];
        fft.imag[i] = 0;
      }
      fft.transform(false);
      for (let k = 0; k < halfBins; k++) {
        const re = fft.real[k];
        const im = fft.imag[k];
        rightPower[k] += (re * re + im * im) * norm;
      }
    }
  }

  // Apply K-weighting per bin and average frames.
  const binHz = sampleRate / fftSize;
  const frameCount = Math.max(1, numFrames);
  let reference = 0;
  for (let k = 0; k < halfBins; k++) {
    const weight = kWeightMagSq(k * binHz, sampleRate);
    leftPower[k] = (leftPower[k] / frameCount) * weight;
    rightPower[k] = right ? (rightPower[k] / frameCount) * weight : leftPower[k];
    reference += leftPower[k] + rightPower[k];
  }

  return { leftPower, rightPower, reference, binHz };
}

/**
 * K-weighted loudness-matching trim in dB, clamped to [-12, 12].
 *
 * @param {{leftPower: Float64Array, rightPower: Float64Array, reference: number, binHz: number}|null} spectrum
 * @param {(hz: number) => number} curveDbAtFreqFn gain (dB) applied by the EQ at each frequency
 * @returns {number} trim dB
 */
export function computeKWeightedTrimDb(spectrum, curveDbAtFreqFn) {
  if (!spectrum || !(spectrum.reference > 0)) return 0.0;
  const { leftPower, rightPower, reference, binHz } = spectrum;
  let equalized = 0;
  for (let k = 0; k < leftPower.length; k++) {
    const gainLinear = 10 ** (curveDbAtFreqFn(k * binHz) / 10);
    equalized += (leftPower[k] + rightPower[k]) * gainLinear;
  }
  if (!(equalized > 0) || !Number.isFinite(equalized)) return 0.0;
  return Math.max(-12, Math.min(12, 10 * Math.log10(spectrum.reference / equalized)));
}

/**
 * Computes matched A/B trims for EQ-on vs bypass paths.
 *
 * @param {object|null} spectrum
 * @param {(hz: number) => number} eqCurveFn
 * @param {(hz: number) => number} [bypassCurveFn=() => 0]
 * @param {"full"|"off"} [mode="full"]
 * @returns {{eqTrimDb: number, bypassTrimDb: number}}
 */
export function computeAdaptiveAbTrim(
  spectrum,
  eqCurveFn,
  bypassCurveFn = () => 0,
  mode = "full"
) {
  if (mode === "off" || !spectrum || !(spectrum.reference > 0)) {
    return { eqTrimDb: 0, bypassTrimDb: 0 };
  }
  const eqTrim = computeKWeightedTrimDb(spectrum, eqCurveFn);
  const bpTrim = computeKWeightedTrimDb(spectrum, bypassCurveFn);
  return { eqTrimDb: eqTrim, bypassTrimDb: bpTrim };
}