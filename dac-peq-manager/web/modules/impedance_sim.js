/**
 * Earphone / IEM Output-Impedance Interaction Physics Simulator
 *
 * Models load impedance:
 *   Z_load(f) = R_base + j * 2 * pi * f * L_vc + sum_k Z_RLC,k(f)
 * where each parallel RLC resonance peak k has impedance:
 *   Z_RLC,k(f) = R_k / (1 + j * Q_k * (f / f_k - f_k / f))
 *
 * Computes relative voltage-divider frequency response shift:
 *   H_dB(f) = 20 * log10(|Z_load(f) / (Z_out + Z_load(f))|)
 * normalized so 1000 Hz equals 0.0 dB.
 *
 * Pure ES6 module — safe to import in browsers and Node.js ESM.
 */

export const IEM_IMPEDANCE_PRESETS = {
  single_dd_flat: {
    id: "single_dd_flat",
    name: "Single DD (32 Ω Flat)",
    description: "Flat 32 Ω single dynamic driver — minimal shift across output impedances.",
    rBase: 32.0,
    lvcH: 0.000015, // 15 µH voice coil inductance
    peaks: [
      { freq: 90, peakOhms: 1.5, q: 1.6 },
    ],
  },
  dual_ba_crossover: {
    id: "dual_ba_crossover",
    name: "Hybrid / Dual-BA (15 Ω Crossover)",
    description: "15 Ω hybrid/dual-BA with bass impedance bump and upper-mid crossover rise.",
    rBase: 15.0,
    lvcH: 0.00018, // 180 µH
    peaks: [
      { freq: 85, peakOhms: 14.0, q: 1.4 },
      { freq: 3200, peakOhms: 22.0, q: 1.1 },
    ],
  },
  multi_ba_low_z: {
    id: "multi_ba_low_z",
    name: "Sensitive Multi-BA (10 Ω Low-Z)",
    description: "10 Ω sensitive multi-BA with strong bass and treble impedance swings.",
    rBase: 8.5,
    lvcH: 0.00025, // 250 µH
    peaks: [
      { freq: 120, peakOhms: 18.0, q: 1.2 },
      { freq: 2400, peakOhms: 28.0, q: 1.0 },
      { freq: 8500, peakOhms: 35.0, q: 1.3 },
    ],
  },
};

function resolveModel(presetOrModel) {
  if (typeof presetOrModel === "string") {
    return IEM_IMPEDANCE_PRESETS[presetOrModel] || IEM_IMPEDANCE_PRESETS.single_dd_flat;
  }
  if (presetOrModel && typeof presetOrModel === "object") {
    return presetOrModel;
  }
  return IEM_IMPEDANCE_PRESETS.single_dd_flat;
}

/**
 * Compute complex load impedance components `{ re, im }` at frequency `freq` (Hz).
 *
 * @param {number} freq
 * @param {string | { rBase?: number, lvcH?: number, peaks?: Array<{ freq: number, peakOhms: number, q: number }> }} presetOrModel
 * @returns {{ re: number, im: number }}
 */
function computeComplexImpedance(freq, presetOrModel) {
  const model = resolveModel(presetOrModel);
  const f = Math.max(1e-3, Number(freq) || 1000);
  const rBase = Math.max(1e-3, Number(model.rBase) || 32.0);
  const lvcH = Math.max(0, Number(model.lvcH) || 0);
  const peaks = Array.isArray(model.peaks) ? model.peaks : [];

  let re = rBase;
  let im = 2 * Math.PI * f * lvcH;

  for (let i = 0; i < peaks.length; i++) {
    const p = peaks[i];
    if (!p) continue;
    const fk = Math.max(1e-3, Number(p.freq) || 1000);
    const rk = Math.max(0, Number(p.peakOhms) || 0);
    const qk = Math.max(1e-3, Number(p.q) || 1.0);
    if (rk <= 0) continue;

    const x = qk * (f / fk - fk / f);
    const denom = 1 + x * x;
    re += rk / denom;
    im -= (rk * x) / denom;
  }

  return { re, im };
}

/**
 * Compute load impedance magnitude `|Z_load(f)|` in Ohms at `freq` Hz.
 *
 * @param {number} freq - Frequency in Hz
 * @param {string | { rBase?: number, lvcH?: number, peaks?: Array<{ freq: number, peakOhms: number, q: number }> }} model
 * @returns {number}
 */
export function computeImpedanceOhms(freq, model) {
  const { re, im } = computeComplexImpedance(freq, model);
  return Math.hypot(re, im);
}

/**
 * Compute raw voltage-divider transfer magnitude in dB:
 *   20 * log10(|Z_load(f) / (Z_out + Z_load(f))|)
 *
 * @param {number} freq
 * @param {number} zOut
 * @param {object} model
 * @returns {number}
 */
function dividerGainDb(freq, zOut, model) {
  if (zOut <= 0) return 0;
  const { re, im } = computeComplexImpedance(freq, model);
  const zLoadMag = Math.hypot(re, im);
  const zTotalMag = Math.hypot(zOut + re, im);
  if (zTotalMag <= 0 || zLoadMag <= 0) return 0;
  return 20 * Math.log10(zLoadMag / zTotalMag);
}

/**
 * Compute relative frequency response shift (in dB) caused by amplifier output
 * impedance `outputZOhms` interacting with an IEM load model, normalized so
 * `1000 Hz` equals `0.0 dB`.
 *
 * @param {number[]} freqs - Frequencies in Hz
 * @param {number} outputZOhms - Amplifier output impedance in Ohms (>= 0)
 * @param {string | { rBase?: number, lvcH?: number, peaks?: Array<{ freq: number, peakOhms: number, q: number }> }} presetOrModel
 * @returns {number[]}
 */
export function computeImpedanceShiftDb(freqs, outputZOhms, presetOrModel) {
  if (!Array.isArray(freqs) || freqs.length === 0) {
    return [];
  }

  const zOut = Math.max(0, Number(outputZOhms) || 0);
  if (zOut === 0) {
    return freqs.map(() => 0.0);
  }

  const model = resolveModel(presetOrModel);
  const refDb1k = dividerGainDb(1000, zOut, model);

  return freqs.map((f) => {
    const shift = dividerGainDb(f, zOut, model) - refDb1k;
    return Object.is(shift, -0) ? 0.0 : shift;
  });
}
