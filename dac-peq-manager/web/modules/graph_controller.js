/**
 * Interactive EQ Graph Controller & Pure Interaction Helpers
 *
 * Provides pure, unit-testable math/state helpers for band handle editing,
 * cursor readout interpolation, hardware realization stats, and SVG DOM
 * interaction wiring. Safe to import in Node.js ESM (no top-level DOM access).
 */

const SHELF_TYPES = new Set([
  "LSQ",
  "HSQ",
  "LOW_SHELF",
  "HIGH_SHELF",
  "LOWSHELF",
  "HIGHSHELF",
]);

const Q_WHEEL_FACTOR = 1.08;
const AXIS_LOCK_THRESHOLD_PX = 4;
const AXIS_PREVIEW_ZONE_PX = 36;

/**
 * Resolve Shift-drag axis locking for a band handle.
 *
 * - Returns `null` when `shiftHeld` is false.
 * - Preserves `currentLock` if already locked while Shift is held.
 * - Once pointer movement reaches 4px, locks to `'freq'` if horizontal movement
 *   is dominant (`|dx| >= |dy|`), otherwise `'gain'`.
 *
 * @param {number} dx - Horizontal displacement in pixels from drag start
 * @param {number} dy - Vertical displacement in pixels from drag start
 * @param {'freq'|'gain'|null} currentLock - Existing axis lock state
 * @param {boolean} shiftHeld - Whether Shift is currently pressed
 * @returns {'freq'|'gain'|null}
 */
export function resolveAxisLock(dx, dy, currentLock, shiftHeld) {
  if (!shiftHeld) return null;
  if (currentLock === "freq" || currentLock === "gain") {
    return currentLock;
  }
  const adx = Math.abs(Number(dx) || 0);
  const ady = Math.abs(Number(dy) || 0);
  if (Math.hypot(adx, ady) < AXIS_LOCK_THRESHOLD_PX) {
    return null;
  }
  return adx >= ady ? "freq" : "gain";
}

/**
 * Compute a new Q value for a band from a mouse wheel deltaY event.
 *
 * - Scrolls up (`deltaY < 0`) to increase Q (~1.08x).
 * - Scrolls down (`deltaY > 0`) to decrease Q (~1/1.08x).
 * - Clamps to `[0.1, 2.0]` for shelf filters (`LSQ`/`HSQ`/`LOW_SHELF`/`HIGH_SHELF`)
 *   and `[0.1, 10.0]` for all other filter types, rounded to 2 decimal places.
 * - Pure function: does not mutate `band` and returns safe fallback if invalid.
 *
 * @param {{ type?: string, q?: number }|null|undefined} band
 * @param {number} deltaY
 * @returns {number}
 */
export function adjustBandQ(band, deltaY) {
  if (!band || typeof band !== "object") {
    return 1.0;
  }
  const currentQ = Number(band.q);
  if (!Number.isFinite(currentQ) || currentQ <= 0) {
    return 1.0;
  }

  const ftype = String(band.type || "PK").toUpperCase();
  const minQ = 0.1;
  const maxQ = SHELF_TYPES.has(ftype) ? 2.0 : 10.0;

  if (!Number.isFinite(deltaY) || deltaY === 0) {
    const clamped = Math.max(minQ, Math.min(maxQ, currentQ));
    return Math.round(clamped * 100) / 100;
  }

  const nextRaw = deltaY < 0 ? currentQ * Q_WHEEL_FACTOR : currentQ / Q_WHEEL_FACTOR;
  const clamped = Math.max(minQ, Math.min(maxQ, nextRaw));
  return Math.round(clamped * 100) / 100;
}

/**
 * Toggle a band's `enabled` state in-place.
 * Treats `undefined` as `true` (enabled), returning the new boolean state.
 *
 * @param {{ enabled?: boolean }|null|undefined} band
 * @returns {boolean}
 */
export function toggleBandEnabled(band) {
  if (!band || typeof band !== "object") {
    return false;
  }
  const currentlyEnabled = band.enabled !== false;
  band.enabled = !currentlyEnabled;
  return band.enabled;
}

/**
 * Log-frequency linear interpolation returning exact dB gain at `targetFreq`.
 *
 * @param {number[]} freqs - Monotonically increasing frequency array (Hz)
 * @param {number[]} gains - Corresponding dB gain array
 * @param {number} targetFreq - Frequency (Hz) to sample
 * @returns {number}
 */
export function interpolateCurveAtFreq(freqs, gains, targetFreq) {
  if (!Array.isArray(freqs) || !Array.isArray(gains)) return 0;
  const len = Math.min(freqs.length, gains.length);
  if (len === 0) return 0;

  const fTarget = Number(targetFreq);
  if (!Number.isFinite(fTarget) || len === 1 || fTarget <= freqs[0]) {
    return Number(gains[0]) || 0;
  }
  if (fTarget >= freqs[len - 1]) {
    return Number(gains[len - 1]) || 0;
  }

  // Binary search for bracketing interval [lo, lo + 1]
  let lo = 0;
  let hi = len - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (freqs[mid] <= fTarget) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const f0 = freqs[lo];
  const f1 = freqs[lo + 1];
  const g0 = Number(gains[lo]) || 0;
  const g1 = Number(gains[lo + 1]) || 0;

  if (f0 === fTarget || f1 === f0) return g0;

  const log0 = Math.log10(Math.max(1e-6, f0));
  const log1 = Math.log10(Math.max(1e-6, f1));
  const logT = Math.log10(Math.max(1e-6, fTarget));
  const t = log1 === log0 ? 0 : (logT - log0) / (log1 - log0);
  return g0 + t * (g1 - g0);
}

/**
 * Compute hardware realization error & headroom clipping statistics.
 *
 * @param {number[]} targetCurve - Desired target response (dB)
 * @param {number[]} realizedCurve - Actual hardware-realized response (dB)
 * @param {Array<{ gain?: number, enabled?: boolean }>} [bands] - Optional bands fallback
 * @param {boolean} [hasNoPregain=false] - True for hardware without preamp register (e.g. Allegro Mini)
 * @returns {{ rmsDb: number, maxDeltaDb: number, peakGainDb: number, headroomWarning: boolean }}
 */
export function computeHardwareRealizationStats(
  targetCurve,
  realizedCurve,
  bands = [],
  hasNoPregain = false
) {
  const target = Array.isArray(targetCurve) ? targetCurve : [];
  const realized = Array.isArray(realizedCurve) ? realizedCurve : [];
  const len = Math.min(target.length, realized.length);

  let sumSq = 0;
  let maxDeltaDb = 0;
  for (let i = 0; i < len; i++) {
    const delta = (Number(realized[i]) || 0) - (Number(target[i]) || 0);
    sumSq += delta * delta;
    const absDelta = Math.abs(delta);
    if (absDelta > maxDeltaDb) {
      maxDeltaDb = absDelta;
    }
  }
  const rmsDb = len > 0 ? Math.sqrt(sumSq / len) : 0;

  let peakGainDb = 0;
  if (realized.length > 0) {
    peakGainDb = -Infinity;
    for (let i = 0; i < realized.length; i++) {
      const val = Number(realized[i]) || 0;
      if (val > peakGainDb) peakGainDb = val;
    }
  } else if (Array.isArray(bands) && bands.length > 0) {
    let maxBandGain = 0;
    for (const b of bands) {
      if (b && b.enabled !== false) {
        const g = Number(b.gain) || 0;
        if (g > maxBandGain) maxBandGain = g;
      }
    }
    peakGainDb = maxBandGain;
  }

  const headroomWarning = Boolean(hasNoPregain && peakGainDb > 0.5);

  return {
    rmsDb,
    maxDeltaDb,
    peakGainDb,
    headroomWarning,
  };
}

/**
 * Format frequency in Hz / kHz for compact graph readouts.
 *
 * @param {number} freq
 * @returns {string}
 */
function formatFreqLabel(freq) {
  const f = Math.max(20, Math.min(20000, Number(freq) || 20));
  if (f >= 1000) {
    return `${(f / 1000).toFixed(2)} kHz`;
  }
  return `${Math.round(f)} Hz`;
}

/**
 * Wire mouse-wheel Q adjustment and right-click mute toggle onto a band SVG `<g>` handle.
 *
 * @param {SVGGElement} group
 * @param {number} bandIndex
 * @param {{
 *   getBand: (index: number) => ({ type?: string, q?: number, enabled?: boolean } | null),
 *   onQChange?: (index: number, newQ: number) => void,
 *   onToggleEnabled?: (index: number, enabled: boolean) => void,
 * }} handlers
 * @returns {() => void} Cleanup function
 */
export function attachHandleEnhancements(
  group,
  bandIndex,
  { getBand, onQChange, onToggleEnabled } = {}
) {
  if (!group || typeof group.addEventListener !== "function") {
    return () => {};
  }

  const onWheel = (e) => {
    e.preventDefault();
    const band = typeof getBand === "function" ? getBand(bandIndex) : null;
    if (!band) return;
    const newQ = adjustBandQ(band, e.deltaY);
    if (typeof onQChange === "function") {
      onQChange(bandIndex, newQ);
    }
  };

  const onContextMenu = (e) => {
    e.preventDefault();
    const band = typeof getBand === "function" ? getBand(bandIndex) : null;
    if (!band) return;
    const enabled = toggleBandEnabled(band);
    if (typeof onToggleEnabled === "function") {
      onToggleEnabled(bandIndex, enabled);
    }
  };

  group.addEventListener("wheel", onWheel, { passive: false });
  group.addEventListener("contextmenu", onContextMenu);

  return () => {
    group.removeEventListener("wheel", onWheel);
    group.removeEventListener("contextmenu", onContextMenu);
  };
}

/**
 * Attach live `(Hz, dB)` cursor readout on SVG `mousemove`/`touchmove`,
 * hiding on `mouseleave`/`touchend`.
 *
 * @param {SVGSVGElement} svg
 * @param {{
 *   width?: number,
 *   height?: number,
 *   padding?: number | { left?: number, right?: number, top?: number, bottom?: number },
 *   xToFreq: (x: number, width: number) => number,
 *   yToGain?: (y: number, height: number) => number,
 *   getCurveData?: () => ({ freqs: number[], gains: number[] } | null),
 *   readoutEl: HTMLElement | null,
 * }} options
 * @returns {() => void} Cleanup function
 */
export function attachGraphCursorReadout(
  svg,
  { width, height, padding = 0, xToFreq, yToGain, getCurveData, readoutEl } = {}
) {
  if (!svg || typeof svg.addEventListener !== "function" || !readoutEl) {
    return () => {};
  }

  const padLeft = typeof padding === "number" ? padding : Number(padding?.left) || 0;
  const padRight = typeof padding === "number" ? padding : Number(padding?.right) || 0;
  const padTop = typeof padding === "number" ? padding : Number(padding?.top) || 0;
  const padBottom = typeof padding === "number" ? padding : Number(padding?.bottom) || 0;

  const updateReadout = (clientX, clientY) => {
    const rect = typeof svg.getBoundingClientRect === "function"
      ? svg.getBoundingClientRect()
      : { left: 0, top: 0, width: width || 800, height: height || 280 };

    const effWidth = rect.width || width || 800;
    const effHeight = rect.height || height || 280;

    const rawX = clientX - rect.left;
    const rawY = clientY - rect.top;
    const clampedX = Math.max(padLeft, Math.min(effWidth - padRight, rawX));
    const clampedY = Math.max(padTop, Math.min(effHeight - padBottom, rawY));

    const freq = typeof xToFreq === "function"
      ? xToFreq(clampedX, effWidth)
      : 1000;

    let displayDb = null;
    const curveData = typeof getCurveData === "function" ? getCurveData() : null;
    if (curveData && Array.isArray(curveData.freqs) && Array.isArray(curveData.gains) && curveData.freqs.length > 0) {
      displayDb = interpolateCurveAtFreq(curveData.freqs, curveData.gains, freq);
    } else if (typeof yToGain === "function") {
      displayDb = yToGain(clampedY, effHeight);
    }

    const freqText = formatFreqLabel(freq);
    const dbText = displayDb !== null
      ? `${displayDb >= 0 ? "+" : ""}${displayDb.toFixed(1)} dB`
      : "";

    readoutEl.textContent = dbText ? `${freqText} · ${dbText}` : freqText;
    if (readoutEl.style) {
      readoutEl.style.display = "inline-flex";
    }
  };

  const hideReadout = () => {
    if (readoutEl.style) {
      readoutEl.style.display = "none";
    }
  };

  const onMouseMove = (e) => {
    updateReadout(e.clientX, e.clientY);
  };

  const onTouchMove = (e) => {
    if (!e.touches || !e.touches[0]) return;
    updateReadout(e.touches[0].clientX, e.touches[0].clientY);
  };

  svg.addEventListener("mousemove", onMouseMove);
  svg.addEventListener("mouseleave", hideReadout);
  svg.addEventListener("touchmove", onTouchMove, { passive: true });
  svg.addEventListener("touchend", hideReadout);
  svg.addEventListener("touchcancel", hideReadout);

  return () => {
    svg.removeEventListener("mousemove", onMouseMove);
    svg.removeEventListener("mouseleave", hideReadout);
    svg.removeEventListener("touchmove", onTouchMove);
    svg.removeEventListener("touchend", hideReadout);
    svg.removeEventListener("touchcancel", hideReadout);
  };
}

/**
 * Attach X-axis frequency preview drag interaction on the bottom 36px strip of the SVG.
 *
 * @param {SVGSVGElement} svg
 * @param {{
 *   padding?: number | { left?: number, right?: number },
 *   height?: number,
 *   xToFreq: (x: number, width: number) => number,
 *   onStart?: (freq: number, event: Event) => void,
 *   onMove?: (freq: number, event: Event) => void,
 *   onEnd?: (event: Event) => void,
 * }} options
 * @returns {() => void} Cleanup function
 */
export function attachAxisPreviewInteraction(
  svg,
  { padding = 0, height, xToFreq, onStart, onMove, onEnd } = {}
) {
  if (!svg || typeof svg.addEventListener !== "function") {
    return () => {};
  }

  const padLeft = typeof padding === "number" ? padding : Number(padding?.left) || 0;
  const padRight = typeof padding === "number" ? padding : Number(padding?.right) || 0;
  const win = typeof globalThis !== "undefined" && globalThis.window ? globalThis.window : svg;

  let active = false;

  const getCoords = (clientX, clientY) => {
    const rect = typeof svg.getBoundingClientRect === "function"
      ? svg.getBoundingClientRect()
      : { left: 0, top: 0, width: 800, height: height || 280 };
    const effWidth = rect.width || 800;
    const effHeight = rect.height || height || 280;
    const x = Math.max(padLeft, Math.min(effWidth - padRight, clientX - rect.left));
    const y = clientY - rect.top;
    const rawFreq = typeof xToFreq === "function" ? xToFreq(x, effWidth) : 1000;
    const freq = Math.max(20, Math.min(20000, Number(rawFreq) || 1000));
    return { x, y, effHeight, freq };
  };

  const handleMove = (clientX, clientY, e) => {
    if (!active) return;
    const { freq } = getCoords(clientX, clientY);
    if (typeof onMove === "function") {
      onMove(freq, e);
    }
  };

  const onMouseMove = (e) => handleMove(e.clientX, e.clientY, e);
  const onTouchMove = (e) => {
    if (!active || !e.touches || !e.touches[0]) return;
    e.preventDefault();
    handleMove(e.touches[0].clientX, e.touches[0].clientY, e);
  };

  const finishDrag = (e) => {
    if (!active) return;
    active = false;
    win.removeEventListener("mousemove", onMouseMove);
    win.removeEventListener("mouseup", finishDrag);
    win.removeEventListener("touchmove", onTouchMove);
    win.removeEventListener("touchend", finishDrag);
    win.removeEventListener("touchcancel", finishDrag);
    if (typeof onEnd === "function") {
      onEnd(e);
    }
  };

  const startDrag = (clientX, clientY, e) => {
    if (e.target && typeof e.target.closest === "function" && e.target.closest("g[data-index]")) {
      return;
    }
    const { y, effHeight, freq } = getCoords(clientX, clientY);
    if (y < effHeight - AXIS_PREVIEW_ZONE_PX || y > effHeight) {
      return;
    }
    e.preventDefault();
    active = true;
    if (typeof onStart === "function") {
      onStart(freq, e);
    }
    win.addEventListener("mousemove", onMouseMove);
    win.addEventListener("mouseup", finishDrag);
    win.addEventListener("touchmove", onTouchMove, { passive: false });
    win.addEventListener("touchend", finishDrag);
    win.addEventListener("touchcancel", finishDrag);
  };

  const onMouseDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    startDrag(e.clientX, e.clientY, e);
  };

  const onTouchStart = (e) => {
    if (!e.touches || !e.touches[0]) return;
    startDrag(e.touches[0].clientX, e.touches[0].clientY, e);
  };

  svg.addEventListener("mousedown", onMouseDown);
  svg.addEventListener("touchstart", onTouchStart, { passive: false });

  return () => {
    finishDrag(null);
    svg.removeEventListener("mousedown", onMouseDown);
    svg.removeEventListener("touchstart", onTouchStart);
  };
}
