/**
 * Audio EQ Cookbook (Robert Bristow-Johnson) discrete biquad filter engine,
 * composite frequency response evaluator, acoustic coupler artifact linter,
 * and N-band psychoacoustic landmark decimation.
 *
 * Mathematically synchronized with Python `src/dac_peq/biquad.py` and verified
 * via `tests/test_cross_engine_parity.py`.
 */

export const DB_PER_LN = 10.0 / Math.LN10;

export function warpFreq(f, fs = 48000.0) {
  if (f <= 0.0 || fs <= 0.0) return 0.0;
  if (f >= fs * 0.5) return Infinity;
  const t = Math.tan((Math.PI * f) / fs);
  return t * t;
}

function warpedBandParams(type, freq, gainDb, q, fs) {
  const safeFs = Number.isFinite(fs) && fs > 0 ? fs : 48000.0;
  const freqClamped = Math.max(10.0, Math.min(Number(freq), safeFs * 0.499));
  const qClamped = Math.max(0.01, Number(q));
  const ftype = String(type || "PK").toUpperCase().replace(/[- ]/g, "_");
  let direction = 2;
  if (ftype === "PK" || ftype === "PEAK" || ftype === "PEAKING" || ftype === "PEQ") {
    direction = 0;
  } else if (ftype === "LSQ" || ftype === "LOW_SHELF" || ftype === "LOWSHELF" || ftype === "LS" || ftype === "LSC") {
    direction = 1;
  } else if (ftype === "HSQ" || ftype === "HIGH_SHELF" || ftype === "HIGHSHELF" || ftype === "HS" || ftype === "HSC") {
    direction = -1;
  }
  const center = warpFreq(freqClamped, safeFs);
  const invCenter = center > 0 && Number.isFinite(center) ? 1.0 / center : 0.0;
  const gain = Number(gainDb);
  const a = Math.pow(10.0, gain / 20.0);
  const v = 1.0 / (qClamped * qClamped);
  const va = v * a;
  const via = v / a;
  const root = Math.sqrt(a);
  const b = (v - 2.0) * root;
  return { direction, center, invCenter, a, va, via, b, gain, halfGain: gain * 0.5 };
}

function warpedBandDb(p, x) {
  if (p.direction === 2 || p.gain === 0.0) return 0.0;
  if (x <= 0.0) return p.direction === 1 ? p.gain : 0.0;
  if (!Number.isFinite(x)) return p.direction === -1 ? p.gain : 0.0;
  const y = x * p.invCenter;
  if (p.direction === 0) {
    const d1 = 1.0 - y;
    const c = d1 * d1;
    const n = c + p.va * y;
    const m = c + p.via * y;
    if (m <= 0.0 || n <= 0.0) return 0.0;
    return DB_PER_LN * Math.log(n / m);
  }
  const y2 = y * y;
  const t = p.b * y;
  const n = y2 + t + p.a;
  const m = p.a * y2 + t + 1.0;
  if (m <= 0.0 || n <= 0.0) return 0.0;
  return p.halfGain + p.direction * DB_PER_LN * Math.log(n / m);
}

function warpedBandTurningPoints(p) {
  if (p.direction === 2 || p.gain === 0.0) return [];
  const out = [];
  if (p.direction === 0) {
    if (Number.isFinite(p.center) && p.center > 0) {
      out.push(p.center / (1.0 + p.center));
    }
  } else if (p.b < 0.0) {
    const c = -(1.0 + p.a) / p.b;
    if (c >= 1.0) {
      const r = c + Math.sqrt(c * c - 1.0);
      const x1 = p.center / r;
      const x2 = p.center * r;
      if (Number.isFinite(x1) && x1 > 0) out.push(x1 / (1.0 + x1));
      if (Number.isFinite(x2) && x2 > 0) out.push(x2 / (1.0 + x2));
    }
  }
  return out;
}

export function calculateRBJCoeffs(type, freq, gainDb, q, fs = 48000.0) {
  const ftype = String(type || "PK").toUpperCase().replace(/[- ]/g, "_");
  const f = Math.max(10.0, Math.min(Number(freq), fs * 0.499));
  const Q = Math.max(0.01, Number(q));
  const w0 = (2.0 * Math.PI * f) / fs;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const A = Math.pow(10.0, Number(gainDb) / 40.0);
  const alpha = sinW0 / (2.0 * Q);

  let b0 = 1.0, b1 = 0.0, b2 = 0.0, a0 = 1.0, a1 = 0.0, a2 = 0.0;

  if (ftype === "PK" || ftype === "PEAK" || ftype === "PEAKING") {
    b0 = 1.0 + alpha * A;
    b1 = -2.0 * cosW0;
    b2 = 1.0 - alpha * A;
    a0 = 1.0 + alpha / A;
    a1 = -2.0 * cosW0;
    a2 = 1.0 - alpha / A;
  } else if (ftype === "LSQ" || ftype === "LOW_SHELF" || ftype === "LOWSHELF") {
    const twoSqrtAAlpha = 2.0 * Math.sqrt(A) * alpha;
    const aPlus1 = A + 1.0;
    const aMinus1 = A - 1.0;
    b0 = A * (aPlus1 - aMinus1 * cosW0 + twoSqrtAAlpha);
    b1 = 2.0 * A * (aMinus1 - aPlus1 * cosW0);
    b2 = A * (aPlus1 - aMinus1 * cosW0 - twoSqrtAAlpha);
    a0 = aPlus1 + aMinus1 * cosW0 + twoSqrtAAlpha;
    a1 = -2.0 * (aMinus1 + aPlus1 * cosW0);
    a2 = aPlus1 + aMinus1 * cosW0 - twoSqrtAAlpha;
  } else if (ftype === "HSQ" || ftype === "HIGH_SHELF" || ftype === "HIGHSHELF") {
    const twoSqrtAAlpha = 2.0 * Math.sqrt(A) * alpha;
    const aPlus1 = A + 1.0;
    const aMinus1 = A - 1.0;
    b0 = A * (aPlus1 + aMinus1 * cosW0 + twoSqrtAAlpha);
    b1 = -2.0 * A * (aMinus1 + aPlus1 * cosW0);
    b2 = A * (aPlus1 + aMinus1 * cosW0 - twoSqrtAAlpha);
    a0 = aPlus1 - aMinus1 * cosW0 + twoSqrtAAlpha;
    a1 = 2.0 * (aMinus1 - aPlus1 * cosW0);
    a2 = aPlus1 - aMinus1 * cosW0 - twoSqrtAAlpha;
  }

  if (Math.abs(a0) < 1e-12) a0 = 1.0;

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
    freq: f,
    gain_db: Number(gainDb),
    q: Q,
    fs,
    type: ftype,
  };
}

export function evaluateBiquadAt(coeffs, freq, fs = 48000.0) {
  if (
    coeffs &&
    typeof coeffs.freq === "number" &&
    typeof coeffs.gain_db === "number" &&
    typeof coeffs.q === "number" &&
    typeof coeffs.type === "string"
  ) {
    const sampleRate = typeof coeffs.fs === "number" ? coeffs.fs : fs;
    const p = warpedBandParams(coeffs.type, coeffs.freq, coeffs.gain_db, coeffs.q, sampleRate);
    return warpedBandDb(p, warpFreq(freq, sampleRate));
  }
  const w = (2.0 * Math.PI * freq) / fs;
  const cosW = Math.cos(w);
  const sinW = Math.sin(w);
  const cos2W = Math.cos(2.0 * w);
  const sin2W = Math.sin(2.0 * w);

  const numRe = coeffs.b0 + coeffs.b1 * cosW + coeffs.b2 * cos2W;
  const numIm = -coeffs.b1 * sinW - coeffs.b2 * sin2W;

  const denRe = 1.0 + coeffs.a1 * cosW + coeffs.a2 * cos2W;
  const denIm = -coeffs.a1 * sinW - coeffs.a2 * sin2W;

  const numMag2 = numRe * numRe + numIm * numIm;
  const denMag2 = denRe * denRe + denIm * denIm;

  if (denMag2 <= 1e-12) return 0.0;
  const mag2 = numMag2 / denMag2;
  return mag2 <= 1e-12 ? -120.0 : 10.0 * Math.log10(mag2);
}

export function computeCompositeCurve(bands, preampDb, frequencies, fs = 48000.0) {
  const filters = bands.map((b) => calculateRBJCoeffs(b.type, b.freq, b.gain, b.q, fs));
  return frequencies.map((f) => {
    let db = Number(preampDb);
    for (const filt of filters) {
      db += evaluateBiquadAt(filt, f, fs);
    }
    return db;
  });
}

export function generateLogFrequencies(points = 127, fMin = 20.0, fMax = 20000.0) {
  const logMin = Math.log10(fMin);
  const logMax = Math.log10(fMax);
  const step = (logMax - logMin) / (points - 1);
  return Array.from({ length: points }, (_, i) => Math.pow(10.0, logMin + i * step));
}

export function calculatePeakCompositeGain(bands, points = 500, fs = 48000.0) {
  void points;
  if (!bands || bands.length === 0) return 0.0;
  const warped = [];
  for (const b of bands) {
    if (b.enabled === false) continue;
    const g = Number(b.gain ?? 0.0);
    if (Math.abs(g) <= 0.0) continue;
    const p = warpedBandParams(b.type, b.freq, g, b.q, fs);
    if (p.direction !== 2) warped.push(p);
  }
  if (warped.length === 0) return 0.0;

  const safeFs = Number.isFinite(fs) && fs > 0 ? fs : 48000.0;
  const toU = (x) => (Number.isFinite(x) ? x / (1.0 + x) : 1.0);
  const uLo = toU(warpFreq(20.0, safeFs));
  const uHi = toU(warpFreq(Math.min(20000.0, safeFs * 0.499), safeFs));

  const edges = [uLo, uHi];
  for (const p of warped) {
    for (const u of warpedBandTurningPoints(p)) {
      if (u > uLo && u < uHi) edges.push(u);
    }
  }
  edges.sort((a, b) => a - b);
  const deduped = [];
  for (const e of edges) {
    if (deduped.length === 0 || Math.abs(e - deduped[deduped.length - 1]) > 1e-15) {
      deduped.push(e);
    }
  }

  let bestPeak = -Infinity;
  function visit(lo, hi, depth) {
    const xLo = lo >= 1.0 ? Infinity : lo / (1.0 - lo);
    const xHi = hi >= 1.0 ? Infinity : hi / (1.0 - hi);
    let leftSum = 0.0;
    let rightSum = 0.0;
    let bound = 0.0;
    for (const p of warped) {
      const a = warpedBandDb(p, xLo);
      const b = warpedBandDb(p, xHi);
      leftSum += a;
      rightSum += b;
      bound += a >= b ? a : b;
    }
    if (leftSum > bestPeak) bestPeak = leftSum;
    if (rightSum > bestPeak) bestPeak = rightSum;
    if (bound <= bestPeak + 1e-4 || depth >= 40 || hi - lo <= 1e-13) return;
    const mid = 0.5 * (lo + hi);
    if (mid === lo || mid === hi) return;
    visit(lo, mid, depth + 1);
    visit(mid, hi, depth + 1);
  }

  for (let i = 0; i < deduped.length - 1; i++) {
    visit(deduped[i], deduped[i + 1], 0);
  }
  return Number.isFinite(bestPeak) ? bestPeak : 0.0;
}

export function calculateRecommendedPreamp(bands, headroom = 0.5, fs = 48000.0) {
  const peak = calculatePeakCompositeGain(bands, 500, fs);
  if (peak <= 0.0) return 0.0;
  const rec = -(peak + headroom);
  return Math.round(rec * 2.0) / 2.0;
}

export function calculateHeadroomStatus(bands, fs = 48000.0) {
  const peak = calculatePeakCompositeGain(bands, 500, fs);
  return {
    peak_db: Number(peak.toFixed(2)),
    is_clipping_risk: peak > 0.05,
    recommended_preamp_db: calculateRecommendedPreamp(bands, 0.5, fs),
    excess_db: Number(Math.max(0.0, peak).toFixed(2)),
  };
}

export function normalizeHeadroom(bands, targetPeakDb = 0.0, fs = 48000.0) {
  const peak = calculatePeakCompositeGain(bands, 500, fs);
  if (peak <= targetPeakDb + 0.01) {
    return bands.map((b) => ({ ...b }));
  }

  const excess = peak - targetPeakDb;
  const result = bands.map((b) => {
    const copy = { ...b };
    const gain = Number(copy.gain || 0.0);
    if (gain > 0.0) {
      copy.gain = Number(Math.max(0.0, gain - excess).toFixed(2));
    }
    return copy;
  });

  const newPeak = calculatePeakCompositeGain(result, 500, fs);
  if (newPeak > targetPeakDb + 0.01) {
    const secondExcess = newPeak - targetPeakDb;
    result.forEach((b) => {
      if (b.gain > 0.0) {
        b.gain = Number(Math.max(0.0, b.gain - secondExcess).toFixed(2));
      }
    });
  }

  return result;
}

export function calculateCurveDifference(bandsA, preampA, bandsB, preampB, fs = 48000.0, points = 220) {
  const frequencies = generateLogFrequencies(points, 20.0, 20000.0);
  const curveA = computeCompositeCurve(bandsA, preampA, frequencies, fs);
  const curveB = computeCompositeCurve(bandsB, preampB, frequencies, fs);

  let sumSq = 0.0;
  let pinnaSumSq = 0.0;
  let pinnaCount = 0;
  let maxDiff = 0.0;
  let maxFreq = 1000.0;

  for (let i = 0; i < frequencies.length; i++) {
    const f = frequencies[i];
    const diff = curveA[i] - curveB[i];
    sumSq += diff * diff;
    if (Math.abs(diff) > Math.abs(maxDiff)) {
      maxDiff = diff;
      maxFreq = f;
    }
    if (f >= 2000.0 && f <= 4000.0) {
      pinnaSumSq += diff * diff;
      pinnaCount += 1;
    }
  }

  const rms = frequencies.length > 0 ? Math.sqrt(sumSq / frequencies.length) : 0.0;
  const pinnaRms = pinnaCount > 0 ? Math.sqrt(pinnaSumSq / pinnaCount) : 0.0;

  return {
    rms_db: Number(rms.toFixed(2)),
    max_diff_db: Number(maxDiff.toFixed(2)),
    max_diff_freq: Number(maxFreq.toFixed(1)),
    pinna_rms_db: Number(pinnaRms.toFixed(2)),
  };
}

export function lintAcousticBands(bands) {
  const warnings = [];
  bands.forEach((b, i) => {
    if (b.enabled === false) return;
    const idx = i + 1;
    const freq = Number(b.freq ?? 1000);
    const gain = Number(b.gain ?? 0);
    const q = Number(b.q ?? 1.0);
    const ftype = String(b.type || "PK").toUpperCase();

    if (freq >= 7400 && freq <= 9600 && q > 2.0 && gain <= -3.0) {
      warnings.push(
        `Band ${idx} (${Math.round(freq)} Hz, ${gain > 0 ? "+" : ""}${gain.toFixed(1)} dB, Q=${q.toFixed(2)}) matches a common IEC 60318-4 (711) coupler artificial resonance spike. Deep, narrow cuts here can hollow out natural treble on real ears. Consider smoothing Q &le; 1.4 or using a High-Shelf.`
      );
    }

    if (gain > 6.0) {
      warnings.push(
        `Band ${idx} (${Math.round(freq)} Hz, +${gain.toFixed(1)} dB) exceeds +6 dB boost. Ensure digital preamp headroom to avoid clipping.`
      );
    }

    if (q > 5.0 && ftype !== "NOTCH") {
      warnings.push(
        `Band ${idx} (${Math.round(freq)} Hz, Q=${q.toFixed(2)}) has ultra-narrow Q > 5.0 which may cause audible phase ringing.`
      );
    }
  });
  return warnings;
}

export function refitDecimatedGains(originalBands, decimatedBands, fs = 48000.0) {
  if (!decimatedBands || decimatedBands.length === 0 || originalBands.length <= decimatedBands.length) {
    return decimatedBands.map((b) => ({ ...b }));
  }

  const freqs = generateLogFrequencies(64, 20.0, 20000.0);
  const targetCurve = computeCompositeCurve(originalBands, 0.0, freqs, fs);
  const currentBands = decimatedBands.map((b) => ({ ...b }));

  function getSse(bList) {
    const curve = computeCompositeCurve(bList, 0.0, freqs, fs);
    let sse = 0.0;
    for (let i = 0; i < freqs.length; i++) {
      const diff = curve[i] - targetCurve[i];
      sse += diff * diff;
    }
    return sse;
  }

  let currentSse = getSse(currentBands);
  const deltas = [-1.5, -1.0, -0.5, -0.2, 0.2, 0.5, 1.0, 1.5];

  for (let pass = 0; pass < 2; pass++) {
    for (let bi = 0; bi < currentBands.length; bi++) {
      const b = currentBands[bi];
      let bestGain = Number(b.gain ?? 0.0);
      let bestSse = currentSse;
      const origGain = bestGain;

      for (let di = 0; di < deltas.length; di++) {
        const d = deltas[di];
        const cand = Math.round((origGain + d) * 100) / 100;
        if (cand < -18.0 || cand > 18.0) continue;
        b.gain = cand;
        const candSse = getSse(currentBands);
        if (candSse < bestSse - 1e-6) {
          bestSse = candSse;
          bestGain = cand;
        }
      }
      b.gain = bestGain;
      currentSse = bestSse;
    }
  }

  return currentBands;
}

export function decimateBands(bands, targetBands = 5, refitGains = true, fs = 48000.0) {
  if (!bands || bands.length === 0) return [];
  const target = Math.max(1, targetBands);

  if (bands.length <= target) {
    const out = bands.map((b) => ({ ...b }));
    const hasHighShelf = out.some((b) => {
      const t = String(b.type || "PK").toUpperCase();
      return t === "HSQ" || t === "HIGH_SHELF" || t === "HIGHSHELF";
    });
    const maxExistingF = out.reduce((m, b) => Math.max(m, Number(b.freq ?? 1000.0)), 1000.0);
    if (!hasHighShelf && out.length < target && maxExistingF >= 6000.0) {
      const airF = maxExistingF < 11000.0 ? 12500.0 : Math.min(18000.0, Math.round(maxExistingF * 1.25));
      out.push({ type: "HSQ", freq: airF, gain: 0.0, q: 0.71 });
    }

    const padFreqs = [120.0, 350.0, 750.0, 1500.0, 3000.0, 6000.0, 8000.0, 12500.0, 15000.0, 17500.0];
    while (out.length < target) {
      let chosenF = 1000.0;
      for (const pf of padFreqs) {
        const collides = out.some(
          (eb) => Math.abs(Math.log10(Math.max(20.0, Number(eb.freq ?? 1000.0))) - Math.log10(pf)) < 0.08
        );
        if (!collides) {
          chosenF = pf;
          break;
        }
      }
      out.push({ type: "PK", freq: chosenF, gain: 0.0, q: 1.0 });
    }
    out.sort((a, b) => Number(a.freq ?? 1000.0) - Number(b.freq ?? 1000.0));
    return out.map((b, i) => ({ ...b, index: i + 1 }));
  }

  // When bands.length > target:
  const activeFiltered = bands.filter((b) => b.enabled !== false);
  const activeBands = activeFiltered.length === 0 ? bands : activeFiltered;

  if (activeBands.length <= target) {
    return decimateBands(activeBands, target, false, fs);
  }

  function score(b) {
    const g = Math.abs(Number(b.gain ?? 0.0));
    const f = Number(b.freq ?? 1000.0);
    const t = String(b.type || "PK").toUpperCase();
    const q = Number(b.q ?? 1.0);

    if ((t === "LSQ" || t === "LOW_SHELF" || t === "LOWSHELF") && f <= 150) {
      return 100.0 + g * 3.0;
    }
    if ((t === "HSQ" || t === "HIGH_SHELF" || t === "HIGHSHELF") && f >= 7000) {
      return 90.0 + g * 3.0;
    }
    if (f >= 7000 && f <= 8500 && q >= 2.5) {
      return g * 0.35;
    }
    if (f >= 2000 && f <= 4000) {
      return g * 2.5;
    }
    if (f >= 150 && f <= 600) {
      return g * 1.8;
    }
    if (f >= 4000 && f <= 7000) {
      return g * 1.5;
    }
    return g;
  }

  const fMin = 20.0, fMax = 20000.0;
  const lMin = Math.log10(fMin), lMax = Math.log10(fMax);
  const bins = [];
  for (let i = 0; i < target; i++) {
    const bLo = Math.pow(10, lMin + (i * (lMax - lMin)) / target);
    const bHi = Math.pow(10, lMin + ((i + 1) * (lMax - lMin)) / target);
    bins.push({ lo: bLo, hi: bHi });
  }

  let selected = [];
  const used = new Set();

  for (const bin of bins) {
    const candidates = activeBands
      .map((b, idx) => ({ b, idx }))
      .filter(({ b, idx }) => !used.has(idx) && Number(b.freq ?? 0.0) >= bin.lo && Number(b.freq ?? 0.0) < bin.hi);
    if (candidates.length > 0) {
      candidates.sort((a, b) => score(b.b) - score(a.b));
      const best = candidates[0];
      selected.push({ ...best.b });
      used.add(best.idx);
    }
  }

  if (selected.length < target) {
    const remaining = activeBands
      .map((b, idx) => ({ b, idx }))
      .filter(({ idx }) => !used.has(idx))
      .sort((a, b) => score(b.b) - score(a.b));
    const needed = target - selected.length;
    for (let i = 0; i < needed; i++) {
      if (remaining[i]) {
        selected.push({ ...remaining[i].b });
        used.add(remaining[i].idx);
      }
    }
  }

  if (refitGains && activeBands.length > selected.length) {
    selected = refitDecimatedGains(activeBands, selected, fs);
  }

  selected.sort((a, b) => Number(a.freq ?? 1000.0) - Number(b.freq ?? 1000.0));
  return selected.map((b, i) => ({ ...b, index: i + 1 }));
}

export function applyMacroAdjustments(
  bands,
  bassDb = 0.0,
  earGainDb = 0.0,
  trebleDb = 0.0,
  minGainDb = -12.0,
  maxGainDb = 12.0
) {
  if (!bands || bands.length === 0) return [];

  const out = bands.map((b) => ({ ...b }));
  const n = out.length;

  let bassIdx = 0;
  let bestBassFreq = Infinity;
  for (let i = 0; i < n; i++) {
    const f = Number(out[i].freq ?? 1000.0);
    if (f < bestBassFreq) {
      bestBassFreq = f;
      bassIdx = i;
    }
  }

  let earIdx = 0;
  let bestEarDist = Infinity;
  for (let i = 0; i < n; i++) {
    if (n >= 2 && i === bassIdx) continue;
    const f = Number(out[i].freq ?? 1000.0);
    const dist = Math.abs(f - 2850.0);
    if (dist < bestEarDist) {
      bestEarDist = dist;
      earIdx = i;
    }
  }

  let trebleIdx = n - 1;
  let bestTrebleFreq = -1.0;
  for (let i = 0; i < n; i++) {
    if (n >= 3 && (i === bassIdx || i === earIdx)) continue;
    const f = Number(out[i].freq ?? 1000.0);
    if (f >= bestTrebleFreq) {
      bestTrebleFreq = f;
      trebleIdx = i;
    }
  }

  if (Math.abs(Number(bassDb)) > 1e-6) {
    const newG = Number(out[bassIdx].gain ?? 0.0) + Number(bassDb);
    out[bassIdx].gain = Math.round(Math.max(minGainDb, Math.min(maxGainDb, newG)) * 100) / 100;
  }

  if (Math.abs(Number(earGainDb)) > 1e-6 && n >= 2) {
    const newG = Number(out[earIdx].gain ?? 0.0) + Number(earGainDb);
    out[earIdx].gain = Math.round(Math.max(minGainDb, Math.min(maxGainDb, newG)) * 100) / 100;
  }

  if (Math.abs(Number(trebleDb)) > 1e-6 && n >= 3) {
    const newG = Number(out[trebleIdx].gain ?? 0.0) + Number(trebleDb);
    out[trebleIdx].gain = Math.round(Math.max(minGainDb, Math.min(maxGainDb, newG)) * 100) / 100;
  }

  return out;
}

export function smoothCouplerBiquads(bands) {
  if (!bands || bands.length === 0) return [];
  return bands.map((b) => {
    const copy = { ...b };
    const freq = Number(copy.freq ?? 1000.0);
    const gain = Number(copy.gain ?? 0.0);
    const q = Number(copy.q ?? 1.0);

    if (freq >= 7400.0 && freq <= 9600.0 && q > 2.0 && gain <= -3.0) {
      copy.q = 1.4;
      copy.gain = Math.round(Math.max(-2.0, gain * 0.5) * 100) / 100;
    }
    return copy;
  });
}

