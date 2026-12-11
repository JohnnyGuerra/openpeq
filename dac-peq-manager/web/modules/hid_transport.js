/**
 * WebHID Transport, Register Framing (KTMicro KT02H20 & Moondrop FreeDSP),
 * Firmware Clock Quirk Detection, NVRAM Wear Tracker, and Event-Driven USB Re-Enumeration.
 */
import { entryFor } from "./safety_guard.js";

export const KTMICRO_FILTERS = [
  { vendorId: 0x31b2 }, // KTMicro / Kiwi Ears Allegro Mini / Moondrop FreeDSP (0x31B2)
  { vendorId: 0x35d8 }, // Moondrop Gen 1 DSP cables (FreeDSP 0x1496, MAY 0x1497, DUSK-SP 0x1499)
  { vendorId: 0x2972 }, // FiiO JA11
  { vendorId: 0x3302 }, // KTMicro / Kiwi Ears OEM Type-C DACs / WalkPlay
  { vendorId: 0x0bda, productId: 0x0023 }, // WalkPlay OEM
  { vendorId: 0x0bda, productId: 0x5452 }, // Tanchjim STARGATE II (Realtek bridge)
  { vendorId: 0x0661 },
  { vendorId: 0x262a },
];

export function isMoondropFreeDsp(dev) {
  const entry = entryFor(dev);
  return Boolean(entry) && entry.architecture === "moondrop_dsp";
}

export function isMoondropGen1Dsp(dev) {
  const entry = entryFor(dev);
  return Boolean(entry) && entry.architecture === "moondrop_gen1_dsp";
}

export function isWalkplayDsp(dev) {
  const entry = entryFor(dev);
  return Boolean(entry) && entry.architecture === "walkplay_dsp";
}

// ── WebHID Report Descriptor Inspection & Safe Dispatch ───────────────────────

/**
 * Calculate expected report byte length from WebHID collection descriptors.
 */
export function getReportByteLength(dev, reportId, reportType = "output") {
  if (!dev || !dev.collections) return 0;
  for (const c of dev.collections) {
    const list =
      reportType === "feature"
        ? c.featureReports
        : reportType === "input"
        ? c.inputReports
        : c.outputReports;
    if (!list) continue;
    for (const r of list) {
      if (r.reportId === reportId) {
        if (!r.items || r.items.length === 0) return 0;
        let bits = 0;
        for (const it of r.items) {
          bits += (it.reportSize || 0) * (it.reportCount || 0);
        }
        return Math.ceil(bits / 8);
      }
    }
  }
  return 0;
}

/**
 * When a physical USB DAC exposes multiple top-level HID collections (e.g. Realtek
 * or KT02H20 exposing Consumer Control buttons on collection 0 and Vendor DSP registers
 * on collection 1), select the collection with DSP output or feature reports.
 */
export function selectBestHidDevice(devices) {
  if (!devices || devices.length === 0) return null;
  if (devices.length === 1) return devices[0];

  const dspCandidate = devices.find((d) => {
    if (!d.collections || d.collections.length === 0) return false;
    return d.collections.some((c) => {
      const isVendorPage = (c.usagePage || 0) >= 0xff00;
      const hasOutputReports = Array.isArray(c.outputReports) && c.outputReports.length > 0;
      const hasFeatureReports = Array.isArray(c.featureReports) && c.featureReports.length > 0;
      const has4bOut = (c.outputReports || []).some((r) => r.reportId === 0x4b || r.reportId === 0x00 || r.reportId === 0x01);
      const has4bFeat = (c.featureReports || []).some((r) => r.reportId === 0x4b || r.reportId === 0x00 || r.reportId === 0x01);
      return has4bOut || has4bFeat || isVendorPage || hasOutputReports || hasFeatureReports;
    });
  });

  return dspCandidate || devices[0];
}

/**
 * Dispatch an HID report safely, matching the descriptor's expected byte length by
 * zero-padding unpadded frames to prevent Chromium's "The buffer is not of the correct size"
 * DOMException, and falling back gracefully to 64-byte padding or feature reports.
 */
export async function sendSafeHidReport(dev, reportId, data) {
  if (!dev) throw new Error("No device provided.");

  const payload = data instanceof Uint8Array ? data : new Uint8Array(data);
  const outLen = getReportByteLength(dev, reportId, "output");
  const featLen = getReportByteLength(dev, reportId, "feature");

  const isFeature = featLen > 0 && outLen === 0;
  const targetLen = isFeature ? featLen : outLen;

  let outData = payload;
  if (targetLen > payload.byteLength) {
    const padded = new Uint8Array(targetLen);
    padded.set(payload);
    outData = padded;
  }

  if (isFeature && typeof dev.sendFeatureReport === "function") {
    return await dev.sendFeatureReport(reportId, outData);
  }

  try {
    return await dev.sendReport(reportId, outData);
  } catch (err) {
    // Fallback: If sendReport failed because the descriptor was not inspectable or length mismatched:
    if (reportId !== 0 && outData.byteLength < 63 && typeof dev.sendReport === "function") {
      try {
        const padded63 = new Uint8Array(63);
        padded63.set(payload);
        return await dev.sendReport(reportId, padded63);
      } catch (_) {}
    }
    if (outData.byteLength < 64 && typeof dev.sendReport === "function") {
      try {
        const padded64 = new Uint8Array(64);
        padded64.set(payload);
        return await dev.sendReport(reportId, padded64);
      } catch (_) {}
    }
    if (typeof dev.sendFeatureReport === "function") {
      try {
        return await dev.sendFeatureReport(reportId, outData);
      } catch (_) {}
    }
    throw err;
  }
}

// ── NVRAM Flash Wear-Out Health Tracker ───────────────────────────────────────
export function getFlashWearKey(dev) {
  if (!dev) return "dac_flash_history_generic";
  const vid = (dev.vendorId || 0).toString(16).toLowerCase().padStart(4, "0");
  const pid = (dev.productId || 0).toString(16).toLowerCase().padStart(4, "0");
  return `dac_flash_history_${vid}_${pid}`;
}

export function getFlashStats(dev, storage = globalThis.localStorage) {
  if (!storage) return { total: 0, timestamps: [] };
  const key = getFlashWearKey(dev);
  try {
    const raw = storage.getItem(key);
    if (!raw) return { total: 0, timestamps: [] };
    const parsed = JSON.parse(raw);
    const total = typeof parsed.total === "number" ? parsed.total : (typeof parsed === "number" ? parsed : 0);
    const timestamps = Array.isArray(parsed.timestamps) ? parsed.timestamps : [];
    return { total, timestamps };
  } catch {
    return { total: 0, timestamps: [] };
  }
}

export function recordFlashCommit(dev, storage = globalThis.localStorage) {
  const key = getFlashWearKey(dev);
  const stats = getFlashStats(dev, storage);
  const now = Date.now();
  stats.total += 1;
  stats.timestamps.push(now);
  const oneDayAgo = now - 24 * 3600 * 1000;
  stats.timestamps = stats.timestamps.filter((t) => t > oneDayAgo);
  if (storage) {
    try {
      storage.setItem(key, JSON.stringify(stats));
    } catch (e) {
      console.warn("Could not save flash stats to localStorage:", e);
    }
  }
  return stats;
}

// ── Factory Stock Backup Tracker ──────────────────────────────────────────────
export function getStockBackupKey(dev, slotId = 3) {
  if (!dev) return `dac_stock_backup_generic_slot${slotId}`;
  const vid = (dev.vendorId || 0).toString(16).toLowerCase().padStart(4, "0");
  const pid = (dev.productId || 0).toString(16).toLowerCase().padStart(4, "0");
  return `dac_stock_backup_${vid}_${pid}_slot${slotId}`;
}

export function getStockBackup(dev, slotId = 3, storage = globalThis.localStorage) {
  if (!storage) return null;
  const key = getStockBackupKey(dev, slotId);
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveStockBackup(dev, slotId = 3, preset, storage = globalThis.localStorage) {
  if (!storage || !preset) return false;
  const key = getStockBackupKey(dev, slotId);
  try {
    if (!storage.getItem(key)) {
      storage.setItem(key, JSON.stringify(preset));
      return true;
    }
  } catch (e) {
    console.warn("Could not save stock backup to localStorage:", e);
  }
  return false;
}

export function hasStockBackup(dev, slotId = 3, storage = globalThis.localStorage) {
  if (!storage) return false;
  const key = getStockBackupKey(dev, slotId);
  return Boolean(storage.getItem(key));
}

// ── Firmware Clock Divisor Quirk Prober ───────────────────────────────────────
// NOTE: The W3C WebHID standard HIDDevice interface exposes vendorId, productId,
// and productName, but does NOT expose bcdDevice or deviceVersion (audit credit: Captain Ødegard, Head-Fi).
// Therefore, WebHID cannot inspect the device firmware revision directly.
// We apply static heuristics based on VID/PID/product name:
//   - Moondrop FreeDSP (0x31b2:0x0112): Standard clocking (requiresCompensate2X = false).
//   - FiiO JA11 (0x2972): Production firmware (v1.8+) corrected the clock bug internally,
//     so default to native clocking (requiresCompensate2X = false).
//   - Kiwi Ears Allegro Mini / generic KT02H20 (0x31b2:0x0111, 0x0bda:0x0023, "allegro"):
//     Default to requiresCompensate2X = true.
// For all KT02H20 devices, the web UI provides an explicit "2X Clock Divisor (KT02H20)"
// checkbox (#chkCompensate2X) so the user can override this heuristic if their specific
// firmware revision behaves differently.
export function detectFirmwareQuirks(dev) {
  if (!dev) return { requiresCompensate2X: false, reason: "No device" };
  const entry = entryFor(dev);
  if (entry && (entry.quirks || []).includes("compensate2x")) {
    return { requiresCompensate2X: true, reason: `${entry.name}: 2X clock divisor compensation (toggleable via checkbox)` };
  }
  if (!entry) return { requiresCompensate2X: false, reason: "Device not in the table: no clocking assumption" };
  return { requiresCompensate2X: false, reason: `${entry.name}: standard clocking` };
}

// ── Packet Encoders ───────────────────────────────────────────────────────────
export function encodeKtMicroBandPackets(bandIndex, band, compensate2X = false) {
  const typeMap = { PK: 0, LSQ: 3, HSQ: 4 };
  let freq = Number(band.freq ?? 1000.0);
  if (compensate2X) freq = freq / 2.0;

  const effGain = band.enabled === false ? 0.0 : Number(band.gain ?? 0.0);
  let gainScaled = Math.round(effGain * 10);
  if (gainScaled < 0) gainScaled += 0x10000;
  const gainLo = gainScaled & 0xff;
  const gainHi = (gainScaled >> 8) & 0xff;

  const freqVal = Math.round(freq);
  const freqLo = freqVal & 0xff;
  const freqHi = (freqVal >> 8) & 0xff;

  const qScaled = Math.round(Number(band.q ?? 1.0) * 1000);
  const qLo = qScaled & 0xff;
  const qHi = (qScaled >> 8) & 0xff;

  const typeVal = typeMap[String(band.type || "PK").toUpperCase()] ?? 0;

  const regGf = 0x26 + bandIndex * 2;
  const regQ = regGf + 1;

  return {
    regGf,
    regQ,
    gfData: [gainLo, gainHi, freqLo, freqHi],
    qData: [qLo, qHi, typeVal, 0],
  };
}

export function encodeMoondropReport(bands, preampDb, commitFlash = false) {
  const typeMap = { PK: 0, LSQ: 1, HSQ: 2 };
  const cmdByte = commitFlash ? 0x21 : 0x20;
  const payload = new Uint8Array(64);
  const activeBands = bands.slice(0, 9);

  payload[0] = cmdByte;
  payload[1] = activeBands.length & 0xff;

  let preampScaled = Math.round(Number(preampDb ?? 0.0) * 100.0);
  if (preampScaled < 0) preampScaled += 0x10000;
  payload[2] = preampScaled & 0xff;
  payload[3] = (preampScaled >> 8) & 0xff;

  let offset = 4;
  for (const b of activeBands) {
    const ftype = typeMap[String(b.type || "PK").toUpperCase()] ?? 0;
    const freq = Math.round(Number(b.freq ?? 1000.0));
    const effGain = b.enabled === false ? 0.0 : Number(b.gain ?? 0.0);
    let gain = Math.round(effGain * 10.0);
    if (gain < 0) gain += 256;
    const qVal = Math.round(Number(b.q ?? 1.0) * 10.0) & 0xff;

    payload[offset] = ftype & 0xff;
    payload[offset + 1] = freq & 0xff;
    payload[offset + 2] = (freq >> 8) & 0xff;
    payload[offset + 3] = gain & 0xff;
    payload[offset + 4] = qVal & 0xff;
    offset += 5;
  }

  return payload;
}

// ── Moondrop Gen 1 (0x35D8: FreeDSP 1st Gen 0x1496 / MAY / DUSK-SP) Codec ─────
// Protocol reference: EffectiveEquivalent/FreeDSP-Studio (MIT) & Chronosauros/contour.
// Wire format: Report ID 0x01 + 61-byte payload (62 bytes total).
// Header after Report ID: [0x00, 0x0d, 0x00, cmd, flag, 0x00, 0x23, 0x2d, 0xb3]
// followed by little-endian signed int32 dwords starting at payload offset 9.
export const MOONDROP_GEN1_REPORT_ID = 0x01;
export const MOONDROP_GEN1_PAYLOAD_LEN = 61;
const MOONDROP_GEN1_BQ_SCALE = 4194304.0; // 2^22 (Q2.22)
const MOONDROP_GEN1_SAMPLE_RATES = [
  [4, 44100.0],
  [5, 48000.0],
  [6, 96000.0],
  [7, 192000.0],
  [8, 384000.0],
];

export function buildMoondropGen1Frame(cmd, flag, dwords = []) {
  const payload = new Uint8Array(MOONDROP_GEN1_PAYLOAD_LEN);
  payload[0] = 0x00;
  payload[1] = 0x0d;
  payload[2] = 0x00;
  payload[3] = cmd & 0xff;
  payload[4] = flag & 0xff;
  payload[5] = 0x00;
  payload[6] = 0x23;
  payload[7] = 0x2d;
  payload[8] = 0xb3;

  const view = new DataView(payload.buffer);
  let offset = 9;
  for (const d of dwords) {
    if (offset + 4 > MOONDROP_GEN1_PAYLOAD_LEN) break;
    view.setInt32(offset, Math.trunc(d), true);
    offset += 4;
  }
  return payload;
}

export function encodeMoondropGen1Gain24(gainDb) {
  const g = Math.round(Number(gainDb ?? 0.0));
  return g < 0 ? 0x1000000 + g : g;
}

export function computeMoondropGen1Biquad(type, freq, gain, q, fs) {
  const safeFreq = Math.max(10.0, Math.min(fs * 0.49, Number(freq ?? 1000.0)));
  const safeGain = Number(gain ?? 0.0);
  const safeQ = Math.max(0.2, Math.min(10.0, Number(q ?? 1.0)));

  if (Math.abs(safeGain) < 1e-6) {
    return [Math.round(MOONDROP_GEN1_BQ_SCALE), 0, 0, 0, 0];
  }

  const t = String(type || "PK").toUpperCase();
  const A = Math.pow(10.0, safeGain / 40.0);
  const w0 = (2.0 * Math.PI * safeFreq) / fs;
  const cw = Math.cos(w0);
  const sw = Math.sin(w0);
  const alpha = sw / (2.0 * safeQ);

  let b0, b1, b2, a0, a1, a2;
  if (t === "LSQ" || t === "LOW_SHELF" || t === "LOWSHELF" || t === "HSQ" || t === "HIGH_SHELF" || t === "HIGHSHELF") {
    const inner = Math.max(0.0, (A + 1.0 / A) * (1.0 / safeQ - 1.0) + 2.0);
    const sa = (sw / 2.0) * Math.sqrt(inner);
    const tsa = 2.0 * Math.sqrt(A) * sa;
    if (t === "LSQ" || t === "LOW_SHELF" || t === "LOWSHELF") {
      b0 = A * (A + 1.0 - (A - 1.0) * cw + tsa);
      b1 = 2.0 * A * (A - 1.0 - (A + 1.0) * cw);
      b2 = A * (A + 1.0 - (A - 1.0) * cw - tsa);
      a0 = A + 1.0 + (A - 1.0) * cw + tsa;
      a1 = -2.0 * (A - 1.0 + (A + 1.0) * cw);
      a2 = A + 1.0 + (A - 1.0) * cw - tsa;
    } else {
      b0 = A * (A + 1.0 + (A - 1.0) * cw + tsa);
      b1 = -2.0 * A * (A - 1.0 + (A + 1.0) * cw);
      b2 = A * (A + 1.0 + (A - 1.0) * cw - tsa);
      a0 = A + 1.0 - (A - 1.0) * cw + tsa;
      a1 = 2.0 * (A - 1.0 - (A + 1.0) * cw);
      a2 = A + 1.0 - (A - 1.0) * cw - tsa;
    }
  } else {
    b0 = 1.0 + alpha * A;
    b1 = -2.0 * cw;
    b2 = 1.0 - alpha * A;
    a0 = 1.0 + alpha / A;
    a1 = -2.0 * cw;
    a2 = 1.0 - alpha / A;
  }

  return [b0, b1, b2, -a1, -a2].map((x) => Math.round((x / a0) * MOONDROP_GEN1_BQ_SCALE));
}

export function encodeMoondropGen1Packets(bands, preampDb = 0.0, commitFlash = true) {
  const typeMap = { PK: 0, PEAK: 0, PEAKING: 0, LSQ: 1, LOW_SHELF: 1, LOWSHELF: 1, HSQ: 2, HIGH_SHELF: 2, HIGHSHELF: 2 };
  const normBands = [];
  for (let i = 0; i < 9; i++) {
    const raw = (bands && bands[i]) || { type: "PK", freq: 1000, gain: 0, q: 1.0, enabled: true };
    const effGain = raw.enabled === false ? 0.0 : Number(raw.gain ?? 0.0);
    normBands.push({
      type: String(raw.type || "PK").toUpperCase(),
      freq: Number(raw.freq ?? 1000.0),
      gain: Number.isFinite(effGain) ? effGain : 0.0,
      q: Number(raw.q ?? 1.0),
    });
  }

  const safePreamp = Number.isFinite(Number(preampDb)) ? Number(preampDb) : 0.0;
  const k = Math.pow(10.0, safePreamp / 20.0);
  let preampBand = -1;
  if (Math.abs(safePreamp) > 1e-6) {
    for (let i = 8; i >= 0; i--) {
      if (Math.abs(normBands[i].gain) > 1e-6) {
        preampBand = i;
        break;
      }
    }
    if (preampBand < 0) preampBand = 8;
  }

  const packets = [];
  // 1. Select Custom EQ bank (index 0)
  packets.push(buildMoondropGen1Frame(0x5a, 0x00, [0x5a, 0]));

  // 2. Band metadata (9 bands, 1-indexed)
  for (let i = 0; i < 9; i++) {
    const b = normBands[i];
    const tcode = typeMap[b.type] ?? 0;
    packets.push(
      buildMoondropGen1Frame(0xdc, 0x00, [
        0,
        i + 1,
        Math.round(b.freq),
        Math.round(b.q * 256.0),
        tcode,
        encodeMoondropGen1Gain24(b.gain),
      ])
    );
  }

  // 3. Biquad coefficients for all 5 sample rates (9 * 5 = 45 frames)
  for (let i = 0; i < 9; i++) {
    const b = normBands[i];
    for (const [srCode, fs] of MOONDROP_GEN1_SAMPLE_RATES) {
      const cf = computeMoondropGen1Biquad(b.type, b.freq, b.gain, b.q, fs);
      if (i === preampBand) {
        cf[0] = Math.round(cf[0] * k);
        cf[1] = Math.round(cf[1] * k);
        cf[2] = Math.round(cf[2] * k);
      }
      packets.push(buildMoondropGen1Frame(0xdc, 0x00, [srCode, i + 1, 3, cf[0], cf[1], cf[2], cf[3], cf[4]]));
    }
  }

  // 4. Optional NVRAM commit (stores Custom bank to flash & restarts cable)
  if (commitFlash) {
    packets.push(buildMoondropGen1Frame(0xdc, 0x00, [0xff]));
  }

  return packets;
}

export function encodeMoondropGen1SelectCustom() {
  return buildMoondropGen1Frame(0x5a, 0x00, [0x5a, 0]);
}

// ── Event-Driven Post-Commit USB Re-Enumeration Watcher ───────────────────────
export function waitForUsbReenumeration(
  hidApi,
  filters = KTMICRO_FILTERS,
  timeoutMs = 4000,
  pollIntervalMs = 200,
  options = {}
) {
  if (!hidApi) return Promise.resolve(null);

  const {
    requireDisconnect = false,
    previousDevice = null,
    initialGraceMs = 250,
    onDisconnect = null,
  } = options || {};

  const matchesFilters = (d) =>
    Boolean(d) &&
    filters.some(
      (f) => f.vendorId === d.vendorId && (f.productId === undefined || f.productId === d.productId)
    );

  return new Promise((resolve) => {
    let settled = false;
    let sawDisconnect = !requireDisconnect;
    let graceTimer = null;
    let pollTimer = null;
    let timeoutTimer = null;

    const cleanup = () => {
      settled = true;
      if (graceTimer) clearTimeout(graceTimer);
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (typeof hidApi.removeEventListener === "function") {
        hidApi.removeEventListener("connect", onConnect);
        if (requireDisconnect) {
          hidApi.removeEventListener("disconnect", onDisconnectEvent);
        }
      }
    };

    const onDisconnectEvent = (e) => {
      if (settled) return;
      const dev = e && e.device;
      if (!dev || matchesFilters(dev) || (previousDevice && dev === previousDevice)) {
        if (!sawDisconnect) {
          sawDisconnect = true;
          if (typeof onDisconnect === "function") onDisconnect(dev);
        }
      }
    };

    const onConnect = (e) => {
      if (settled) return;
      const dev = e && e.device;
      if (matchesFilters(dev)) {
        sawDisconnect = true;
        cleanup();
        resolve(dev);
      }
    };

    if (typeof hidApi.addEventListener === "function") {
      hidApi.addEventListener("connect", onConnect);
      if (requireDisconnect) {
        hidApi.addEventListener("disconnect", onDisconnectEvent);
      }
    }

    // Also poll getDevices() every pollIntervalMs after an initial reboot grace window
    graceTimer = setTimeout(() => {
      if (settled) return;
      pollTimer = setInterval(async () => {
        if (settled) return;
        try {
          const paired = (await hidApi.getDevices()) || [];
          const matchedList = paired.filter(matchesFilters);
          const matched = selectBestHidDevice(matchedList);
          if (requireDisconnect && !sawDisconnect) {
            if (!matched) {
              sawDisconnect = true;
              if (typeof onDisconnect === "function") onDisconnect(null);
            } else if (previousDevice && matched !== previousDevice) {
              sawDisconnect = true;
              if (typeof onDisconnect === "function") onDisconnect(previousDevice);
              cleanup();
              resolve(matched);
            }
          } else if (matched) {
            cleanup();
            resolve(matched);
          }
        } catch {
          // Ignore transient USB bus enumeration errors during reboot
        }
      }, pollIntervalMs);
    }, initialGraceMs);

    timeoutTimer = setTimeout(async () => {
      if (settled) return;
      let fallbackDevice = null;
      try {
        const paired = await hidApi.getDevices();
        if (paired && paired.length > 0) {
          const matchedList = paired.filter(matchesFilters);
          fallbackDevice = selectBestHidDevice(matchedList);
        }
      } catch {
        // Ignore
      }
      cleanup();
      resolve(fallbackDevice);
    }, timeoutMs);
  });
}

// ── Two-Way WebHID Register Readback ──────────────────────────────────────────

export async function sendKtMicroFilter(dev, filterVal = 1) {
  const entry = entryFor(dev);
  if (!entry || !(entry.quirks || []).includes("fiio_dac_filter")) {
    const vidHex = "0x" + ((dev && dev.vendorId) || 0).toString(16).toUpperCase();
    throw new Error(
      `SAFETY BLOCK: Register 0x11 (DAC Filter) is a FiiO hardware-DSP feature and is blocked on ${entry ? entry.name : "other hardware"} (${vidHex}) to prevent volume control lockout.`
    );
  }
  const REPORT_ID = 0x4b;
  const CMD_WRITE = 0x57;
  const payload = new Uint8Array([
    0x11, 0x00, 0x00, 0x00,
    CMD_WRITE, 0x00,
    filterVal & 0xff, 0x00, 0x00, 0x00,
  ]);
  return sendSafeHidReport(dev, REPORT_ID, payload);
}

export async function sendKtMicroClearFlash(dev) {
  if (!dev) throw new Error("No device provided.");
  const REPORT_ID = 0x4b;
  const CMD_CLEAR = 0x43;
  const payload = new Uint8Array([
    0x00, 0x00, 0x00, 0x00,
    CMD_CLEAR, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  return sendSafeHidReport(dev, REPORT_ID, payload);
}

export function decodeKtMicroBandRegisters(gfResp, qResp, compensate2X = false) {
  const typeRevMap = { 0: "PK", 3: "LSQ", 4: "HSQ" };
  const gainRaw = gfResp[6] | (gfResp[7] << 8);
  const gainSigned = gainRaw > 0x7fff ? gainRaw - 0x10000 : gainRaw;
  const gainDb = Math.round((gainSigned / 10.0) * 10) / 10;

  let freqHz = gfResp[8] | (gfResp[9] << 8);
  if (compensate2X) freqHz = freqHz * 2.0;

  const qRaw = qResp[6] | (qResp[7] << 8);
  const qVal = Math.round((qRaw / 1000.0) * 100) / 100;
  const typeVal = qResp[8];
  const ftype = typeRevMap[typeVal] || "PK";

  return {
    type: ftype,
    freq: freqHz,
    gain: gainDb,
    q: qVal,
  };
}

export function readKtMicroRegister(dev, reg, timeoutMs = 500) {
  if (!dev) return Promise.reject(new Error("No device provided."));

  return new Promise((resolve, reject) => {
    let timer = null;

    const onInputReport = (event) => {
      const dv = event.data;
      if (!dv || dv.byteLength < 6) return;
      const respReg = dv.getUint8(0);
      const respCmd = dv.getUint8(4);

      if (respReg === reg && respCmd === 0x52) {
        cleanup();
        const bytes = [];
        for (let i = 0; i < dv.byteLength; i++) {
          bytes.push(dv.getUint8(i));
        }
        resolve(bytes);
      }
    };

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      try {
        dev.removeEventListener("inputreport", onInputReport);
      } catch (_) {}
    };

    timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timeout reading register 0x${reg.toString(16).toUpperCase().padStart(2, "0")}`));
    }, timeoutMs);

    try {
      dev.addEventListener("inputreport", onInputReport);
      const REPORT_ID = 0x4b;
      const CMD_READ = 0x52;
      const payload = new Uint8Array([
        reg & 0xff, 0x00, 0x00, 0x00,
        CMD_READ, 0x00,
        0x00, 0x00, 0x00, 0x00,
      ]);
      sendSafeHidReport(dev, REPORT_ID, payload).catch((err) => {
        cleanup();
        reject(err);
      });
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}

export async function readKtMicroPeq(dev, options = {}) {
  const compensate2X = typeof options === "boolean" ? options : Boolean(options && options.compensate2X);
  const entry = entryFor(dev);
  const isNoPregain = Boolean(options && typeof options === "object" && options.noPregain) ||
    Boolean(entry && (entry.quirks || []).includes("noPregain"));

  // 1. Slot (0x24)
  let slotId = 3;
  try {
    const slotResp = await readKtMicroRegister(dev, 0x24);
    if (slotResp && slotResp.length > 6) slotId = slotResp[6];
  } catch (err) {
    console.warn("Could not read slot ID register 0x24:", err);
  }

  // 2. Preamp (0x66)
  let preampDb = 0.0;
  if (!isNoPregain) {
    try {
      const preampResp = await readKtMicroRegister(dev, 0x66);
      if (preampResp && preampResp.length > 6) {
        const raw = preampResp[6];
        const signed = raw > 127 ? raw - 256 : raw;
        preampDb = Math.round((signed / 2.0) * 10) / 10;
      }
    } catch (err) {
      console.warn("Could not read preamp register 0x66:", err);
    }
  }

  // 3. DAC filter (0x11)
  let dacFilter = null;
  const isFiio = Boolean(entry && (entry.quirks || []).includes("fiio_dac_filter")) && !isNoPregain;
  if (isFiio) {
    try {
      const filtResp = await readKtMicroRegister(dev, 0x11, 200);
      if (filtResp && filtResp.length > 6) dacFilter = filtResp[6];
      else dacFilter = 1;
    } catch (_) {
      dacFilter = 1;
    }
  }

  // 4. Five bands (0x26 - 0x2F)
  const bands = [];
  for (let i = 0; i < 5; i++) {
    const regGf = 0x26 + i * 2;
    const regQ = regGf + 1;
    const gfResp = await readKtMicroRegister(dev, regGf);
    const qResp = await readKtMicroRegister(dev, regQ);
    const bandData = decodeKtMicroBandRegisters(gfResp, qResp, compensate2X);
    bandData.index = i + 1;
    bands.push(bandData);
  }

  return {
    slotId,
    preamp: preampDb,
    dacFilter,
    bands,
  };
}

export function decodeMoondropReport(raw) {
  const typeRevMap = { 0: "PK", 1: "LSQ", 2: "HSQ" };
  const numBands = Math.min(9, Math.max(1, raw[1] || 1));
  let preampRaw = raw[2] | (raw[3] << 8);
  if (preampRaw > 32767) preampRaw -= 65536;
  const preampDb = Math.round((preampRaw / 100.0) * 10) / 10;

  const bands = [];
  let offset = 4;
  for (let i = 0; i < numBands; i++) {
    if (offset + 5 > raw.length) break;
    const typeVal = raw[offset];
    const ftype = typeRevMap[typeVal] || "PK";
    const freqHz = raw[offset + 1] | (raw[offset + 2] << 8);
    let gainRaw = raw[offset + 3];
    if (gainRaw > 127) gainRaw -= 256;
    const gainDb = Math.round((gainRaw / 10.0) * 10) / 10;
    const qRaw = raw[offset + 4];
    const qVal = Math.round((qRaw / 10.0) * 100) / 100;
    bands.push({
      index: i + 1,
      type: ftype,
      freq: freqHz,
      gain: gainDb,
      q: qVal,
    });
    offset += 5;
  }
  while (bands.length < 9) {
    bands.push({
      index: bands.length + 1,
      type: "PK",
      freq: 1000.0,
      gain: 0.0,
      q: 1.0,
    });
  }
  return { preamp: preampDb, bands };
}

export function readMoondropReport(dev, timeoutMs = 500) {
  if (!dev) return Promise.reject(new Error("No device provided."));

  return new Promise((resolve, reject) => {
    let timer = null;

    const onInputReport = (event) => {
      const dv = event.data;
      if (!dv || dv.byteLength < 4) return;
      cleanup();
      const bytes = [];
      for (let i = 0; i < dv.byteLength; i++) {
        bytes.push(dv.getUint8(i));
      }
      resolve(decodeMoondropReport(bytes));
    };

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      try {
        dev.removeEventListener("inputreport", onInputReport);
      } catch (_) {}
    };

    timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timeout reading Moondrop FreeDSP status report."));
    }, timeoutMs);

    try {
      dev.addEventListener("inputreport", onInputReport);
      const req = new Uint8Array(64);
      req[0] = 0x22;
      sendSafeHidReport(dev, 0x00, req).catch((err) => {
        cleanup();
        reject(err);
      });
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}

// ── WalkPlay Scheme 11 & Scheme 16 Hardware Transport ─────────────────────────
export function computeWalkplayBiquad(freq, gain, q, typeStr = "PK") {
  const bArr = new Uint8Array(20);
  const dv = new DataView(bArr.buffer);
  if (!Number.isFinite(freq) || freq <= 0 || !Number.isFinite(q) || q <= 0) {
    dv.setInt32(0, 1073741824, true); // 1.0 in Q2.30 (unity pass-through)
    return bArr;
  }

  const ftype = String(typeStr || "PK").toUpperCase().replace(/[- ]/g, "_");
  const A = Math.pow(10, gain / 40);
  const w0 = (freq * 2 * Math.PI) / 96000;
  const sinw0 = Math.sin(w0);
  const cosw0 = Math.cos(w0);
  const alpha = sinw0 / (2 * Math.max(q, 0.01));

  let b0, b1, b2, a0, a1, a2;
  if (ftype === "LSQ" || ftype === "LOW_SHELF" || ftype === "LOWSHELF") {
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    const aPlus1 = A + 1;
    const aMinus1 = A - 1;
    b0 = A * (aPlus1 - aMinus1 * cosw0 + twoSqrtAAlpha);
    b1 = 2 * A * (aMinus1 - aPlus1 * cosw0);
    b2 = A * (aPlus1 - aMinus1 * cosw0 - twoSqrtAAlpha);
    a0 = aPlus1 + aMinus1 * cosw0 + twoSqrtAAlpha;
    a1 = -2 * (aMinus1 + aPlus1 * cosw0);
    a2 = aPlus1 + aMinus1 * cosw0 - twoSqrtAAlpha;
  } else if (ftype === "LP" || ftype === "LOW_PASS" || ftype === "LOWPASS") {
    b0 = (1 - cosw0) / 2;
    b1 = 1 - cosw0;
    b2 = (1 - cosw0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosw0;
    a2 = 1 - alpha;
  } else if (ftype === "HP" || ftype === "HIGH_PASS" || ftype === "HIGHPASS") {
    b0 = (1 + cosw0) / 2;
    b1 = -(1 + cosw0);
    b2 = (1 + cosw0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosw0;
    a2 = 1 - alpha;
  } else {
    // PK and HSQ share the peaking Q2.30 biquad formula for bytes[7..26]; WalkPlay CB1300D computes
    // high-shelf coefficients on-chip from metadata typeId=3 (verified in protocolmax.log line 173).
    b0 = 1 + alpha * A;
    b1 = -2 * cosw0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosw0;
    a2 = 1 - alpha / A;
  }

  const scale = 1073741824; // 2^30
  const iArr = [1, a1 / a0, a2 / a0].map((d) => Math.round(d * scale));
  const iArr2 = [b0 / a0, b1 / a0, b2 / a0].map((d) => Math.round(d * scale));

  const quant = [iArr2[0], iArr2[1], iArr2[2], -iArr[1], -iArr[2]];
  quant.forEach((v, idx) => {
    // No silent wrap: a value that does not fit int32 is refused, not truncated.
    if (v < -2147483648 || v > 2147483647) {
      throw new Error(`SAFETY GUARD: coefficient ${idx} out of int32 range (${v}) for freq ${freq} Hz, gain ${gain} dB, Q ${q}.`);
    }
    dv.setInt32(idx * 4, v, true);
  });
  return bArr;
}

export function encodeWalkplayFilterPacket(filterIdx, freq, gain, q, typeStr = "PK", slot = 101) {
  const typeMap = {
    LSQ: 1, LOW_SHELF: 1, LOWSHELF: 1,
    PK: 2, PEAK: 2, PEAKING: 2,
    HSQ: 3, HIGH_SHELF: 3, HIGHSHELF: 3,
    LP: 4, LOW_PASS: 4, LOWPASS: 4,
    HP: 5, HIGH_PASS: 5, HIGHPASS: 5,
  };
  const normType = String(typeStr || "PK").toUpperCase().replace(/[- ]/g, "_");
  const typeId = typeMap[normType] || 2;

  const pkt = new Uint8Array(37);
  pkt[0] = 0x01; // WRITE
  pkt[1] = 0x09; // PEQ_VALUES
  pkt[2] = 0x18; // 24 bytes payload
  pkt[3] = 0x00;
  pkt[4] = filterIdx & 0xff;
  pkt[5] = 0x00;
  pkt[6] = 0x00;

  // Refuse, never clamp: the guard has already checked the accepted ranges, this
  // is the backstop that stops a value that cannot be packed before biquad quantization.
  if (!Number.isFinite(freq) || freq <= 0 || freq > 65535) {
    throw new Error(`SAFETY GUARD: write rejected - band ${filterIdx}: freq ${freq} Hz cannot be packed (uint16).`);
  }
  if (!Number.isFinite(q) || q <= 0 || q * 256 > 65535) {
    throw new Error(`SAFETY GUARD: write rejected - band ${filterIdx}: Q ${q} cannot be packed (uint16 x256).`);
  }
  if (!Number.isFinite(gain) || gain * 256 < -32768 || gain * 256 > 32767) {
    throw new Error(`SAFETY GUARD: write rejected - band ${filterIdx}: gain ${gain} dB cannot be packed (int16 x256).`);
  }

  const biquad = computeWalkplayBiquad(freq, gain, q, normType);
  pkt.set(biquad, 7);
  const freqU16 = Math.round(freq);
  const qU16 = Math.round(q * 256);
  const gainI16 = Math.round(gain * 256);

  const dv = new DataView(pkt.buffer);
  dv.setUint16(27, freqU16, true);
  dv.setUint16(29, qU16, true);
  dv.setInt16(31, gainI16, true);

  pkt[33] = typeId;
  pkt[34] = 0x00;
  pkt[35] = slot & 0xff;
  pkt[36] = 0x00; // END

  return pkt;
}

export function decodeWalkplayFilterPacket(bytes) {
  if (!bytes || bytes.length < 34) return null;
  const dv = new DataView(new Uint8Array(bytes).buffer);
  const filterIdx = bytes[4];
  const freqRaw = dv.getUint16(27, true);
  const qRaw = dv.getUint16(29, true);
  const gainRaw = dv.getInt16(31, true);
  const typeId = bytes[33];

  if (freqRaw === 0xffff && qRaw === 0xffff && gainRaw === -1) {
    return {
      index: filterIdx + 1,
      freq: 0,
      gain: 0,
      q: 0,
      type: "PK",
      enabled: false,
      disabled: true,
    };
  }

  const typeRevMap = { 1: "LSQ", 2: "PK", 3: "HSQ", 4: "LP", 5: "HP" };
  const isDisabled = freqRaw === 0 || qRaw === 0;
  return {
    index: filterIdx + 1,
    freq: freqRaw,
    gain: Math.round((gainRaw / 256) * 100) / 100,
    q: Math.round((qRaw / 256) * 100) / 100,
    type: typeRevMap[typeId] || "PK",
    enabled: !isDisabled,
    disabled: isDisabled,
  };
}

export function encodeWalkplayGlobalGain(gainDb) {
  const int8 = Math.round(Math.max(-128, Math.min(127, gainDb)));
  return new Uint8Array([0x01, 0x03, 0x02, 0x00, int8 & 0xff]);
}

export function getWalkplayTempWritePacket() {
  return new Uint8Array([0x01, 0x0a, 0x04, 0x00, 0x00, 0xff, 0xff, 0x00]);
}

export function getWalkplayCommitSequence() {
  return [
    getWalkplayTempWritePacket(),
    new Uint8Array([0x01, 0x01, 0x01, 0x00]),
  ];
}

export async function readWalkplayPeq(dev, maxFilters = 8, timeoutMs = 2000) {
  if (!dev) throw new Error("No device provided.");

  const filters = [];
  const onReport = (event) => {
    const dv = event.data;
    if (!dv || dv.byteLength < 34) return;
    const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
    if (bytes[0] !== 0x80 || bytes[1] !== 0x09) return; // PEQ_VALUES
    const filter = decodeWalkplayFilterPacket(bytes);
    if (filter) {
      filters[filter.index - 1] = filter;
    }
  };

  dev.addEventListener("inputreport", onReport);
  try {
    for (let i = 0; i < maxFilters; i++) {
      const req = new Uint8Array([0x80, 0x09, 0x00, 0x00, i, 0x00]);
      await sendSafeHidReport(dev, 0x4b, req);
      await new Promise((r) => setTimeout(r, 40));
    }

    // Await responses
    const start = Date.now();
    while (filters.filter(Boolean).length < maxFilters && Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 50));
    }
  } finally {
    try {
      dev.removeEventListener("inputreport", onReport);
    } catch (_) {}
  }

  // Read global gain
  let preamp = 0;
  try {
    preamp = await readWalkplayGlobalGain(dev, 300);
  } catch (_) {}

  return { preamp, bands: filters.filter(Boolean) };
}

export function readWalkplayGlobalGain(dev, timeoutMs = 500) {
  return new Promise((resolve, reject) => {
    let timer = null;
    const onReport = (event) => {
      const dv = event.data;
      if (!dv || dv.byteLength < 5) return;
      const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
      if (bytes[0] === 0x80 && bytes[1] === 0x03) {
        cleanup();
        const int8 = new Int8Array([bytes[4]])[0];
        resolve(int8);
      }
    };

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      try {
        dev.removeEventListener("inputreport", onReport);
      } catch (_) {}
    };

    timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timeout reading WalkPlay global gain."));
    }, timeoutMs);

    try {
      dev.addEventListener("inputreport", onReport);
      sendSafeHidReport(dev, 0x4b, new Uint8Array([0x80, 0x03, 0x00])).catch((err) => {
        cleanup();
        reject(err);
      });
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}
