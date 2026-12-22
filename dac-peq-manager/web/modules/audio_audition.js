/**
 * WebAudio Audition Controller (Noise, Tone, & X-Axis Frequency Preview)
 *
 * Uses AudioParam.setTargetAtTime smoothing (`RAMP_TIME_CONSTANT = 0.015s`) so
 * live EQ handle dragging is click-free, and enforces the Double-EQ Guard when
 * a physical hardware DSP DAC is connected outside of demo mode.
 *
 * Safe to import in Node.js ESM (no top-level `window`/`document` access).
 */

import { createPinkBandWavetable, pinkRate } from "./pink_wavetable.js";
import { computePassageSpectrum, computeKWeightedTrimDb } from "./loudness_match.js";
import { computeCompositeCurve } from "./biquad_math.js";

export const RAMP_TIME_CONSTANT = 0.015;
const AXIS_PREVIEW_MAX_GAIN = 0.05;
const AXIS_PREVIEW_FADE_SEC = 0.03;
const AXIS_PREVIEW_BANDPASS_Q = 8.0;

/**
 * Sample-aligned Web Audio start time to avoid Chromium fractional-sample
 * interpolation rolling off up to 12 dB at 20 kHz on 44.1 kHz outputs.
 * Concept adapted from EduardR02/unveil-eq (MIT License).
 */
export function playbackStart(ctx, delay = 0.004) {
  const sr = Number(ctx?.sampleRate) || 48000;
  const now = Number(ctx?.currentTime) || 0;
  return (Math.round(now * sr) + Math.ceil(delay * sr)) / sr;
}

/**
 * Map PEQ filter type abbreviations to Web Audio API `BiquadFilterType` strings.
 *
 * @param {string} ftype
 * @returns {'peaking'|'lowshelf'|'highshelf'|'lowpass'|'highpass'}
 */
export function getWebAudioFilterType(ftype) {
  const t = String(ftype || "PK").toUpperCase();
  if (t === "LSQ" || t === "LOW_SHELF" || t === "LOWSHELF") return "lowshelf";
  if (t === "HSQ" || t === "HIGH_SHELF" || t === "HIGHSHELF") return "highshelf";
  if (t === "LPF" || t === "LPQ" || t === "LOW_PASS" || t === "LOWPASS") return "lowpass";
  if (t === "HPF" || t === "HPQ" || t === "HIGH_PASS" || t === "HIGHPASS") return "highpass";
  return "peaking";
}

function clampFreq(freq) {
  return Math.max(20, Math.min(20000, Number(freq) || 1000));
}

function clampQ(q) {
  return Math.max(0.1, Math.min(20, Number(q) || 1.0));
}

function createPinkNoiseBuffer(ctx, durationSeconds = 4) {
  const bufferSize = Math.max(1, Math.floor(ctx.sampleRate * durationSeconds));
  const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
  const output = noiseBuffer.getChannelData(0);

  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < bufferSize; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    output[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.08;
    b6 = white * 0.115926;
  }
  return noiseBuffer;
}

/**
 * Create a stateful WebAudio audition controller.
 *
 * @param {{
 *   getPreset?: () => { preamp?: number, bands?: Array<{ type?: string, freq?: number, gain?: number, q?: number, enabled?: boolean }> },
 *   isHardwareConnected?: () => boolean,
 *   isDemoMode?: () => boolean,
 *   getVolume?: () => number,
 * }} [options]
 */
export function createAudioAuditionController({
  getPreset = () => ({ preamp: 0, bands: [] }),
  isHardwareConnected = () => false,
  isDemoMode = () => false,
  getVolume = () => 0.03,
} = {}) {
  let audioCtx = null;
  let pinkBufferCache = null;
  let pinkBandBufferCache = null;

  // Main audition chain (tone, 1/3-oct pink wavetable, or full-band pink noise)
  let toneOsc = null;
  let toneSignal = "sine";
  let noiseNode = null;
  let masterVolGainNode = null;
  let preampGainNode = null;
  let webAudioFiltNodes = [];
  let isToneActive = false;
  let isNoiseActive = false;
  let activeVolumeMultiplier = 1.0;

  // X-axis frequency preview chain
  let previewSource = null;
  let previewBandpass = null;
  let previewGainNode = null;
  let previewPreampNode = null;
  let previewFiltNodes = [];
  let previewMode = null;
  let isAxisPreviewActive = false;

  // Music loop, K-weighted loudness matching & blind A/B state (strictly in RAM)
  let musicBuffer = null;
  let musicSpectrum = null;
  let musicLabel = "";
  let musicSource = null;
  let musicEqBranchGain = null;
  let musicEqTrimGain = null;
  let musicBypassGain = null;
  let musicPreampNode = null;
  let musicFiltNodes = [];
  let isMusicActive = false;
  let abMode = "eq";
  let loudnessMatchEnabled = true;
  let loudnessTrimDb = 0.0;
  let blindActive = false;
  let blindChoice = "A";
  let blindMapping = null;

  // Tab capture AudioWorklet ring buffer state (strictly in RAM)
  let tabStream = null;
  let tabSource = null;
  let tabWorkletNode = null;
  let isTabCapturing = false;
  let snapshotSeq = 0;

  function isDoubleEqGuarded() {
    return Boolean(isHardwareConnected() && !isDemoMode());
  }

  function initSharedAudioContext() {
    if (!audioCtx) {
      const g = typeof globalThis !== "undefined" ? globalThis : {};
      const AudioCtx = g.AudioContext || g.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error("Web Audio API AudioContext is not available in this environment.");
      }
      audioCtx = new AudioCtx();
    }
    if (audioCtx.state === "suspended" && typeof audioCtx.resume === "function") {
      audioCtx.resume();
    }
    return audioCtx;
  }

  function getPinkNoiseBuffer(ctx) {
    if (!pinkBufferCache || pinkBufferCache.sampleRate !== ctx.sampleRate) {
      pinkBufferCache = createPinkNoiseBuffer(ctx, 4);
    }
    return pinkBufferCache;
  }

  function getPinkBandWavetableBuffer(ctx) {
    if (!pinkBandBufferCache || pinkBandBufferCache.sampleRate !== ctx.sampleRate) {
      const table = createPinkBandWavetable();
      const buf = ctx.createBuffer(1, table.length, ctx.sampleRate);
      if (typeof buf.getChannelData === "function") {
        buf.getChannelData(0).set(table);
      }
      pinkBandBufferCache = buf;
    }
    return pinkBandBufferCache;
  }

  function computeCurrentEqTrimDb(preset = null) {
    if (!musicSpectrum || !audioCtx) return 0.0;
    const p = preset || getPreset();
    const activeBands = (p?.bands || [])
      .filter((b) => b && b.enabled !== false)
      .map((b) => ({
        type: String(b.type || "PK").toUpperCase(),
        freq: Number(b.freq ?? 1000),
        gain: Number(b.gain ?? 0),
        q: Number(b.q ?? 1.0),
      }));
    const preampDb = Number(p?.preamp ?? 0);
    const numBins = musicSpectrum.leftPower.length;
    const binHz = musicSpectrum.binHz;
    const freqs = new Array(numBins);
    for (let k = 0; k < numBins; k++) {
      freqs[k] = Math.max(1.0, k * binHz);
    }
    const curve = computeCompositeCurve(activeBands, preampDb, freqs, audioCtx.sampleRate || 48000);
    return computeKWeightedTrimDb(musicSpectrum, (hz) => {
      const k = Math.max(0, Math.min(numBins - 1, Math.round(hz / binHz)));
      return curve[k];
    });
  }

  function updateMusicBranchGains(now = null) {
    if (!audioCtx) return;
    const t = now !== null ? now : audioCtx.currentTime;
    const computedTrim = computeCurrentEqTrimDb();
    loudnessTrimDb = loudnessMatchEnabled ? computedTrim : 0.0;
    const eqLinearTrim = Math.pow(10, loudnessTrimDb / 20);
    const effectiveMode = blindActive && blindMapping ? blindMapping[blindChoice] : abMode;
    const eqTarget = effectiveMode === "eq" ? 1.0 : 0.0;
    const bypassTarget = effectiveMode === "bypass" ? 1.0 : 0.0;

    if (musicEqTrimGain?.gain) {
      musicEqTrimGain.gain.setTargetAtTime(eqLinearTrim, t, RAMP_TIME_CONSTANT);
    }
    if (musicEqBranchGain?.gain) {
      musicEqBranchGain.gain.setTargetAtTime(eqTarget, t, RAMP_TIME_CONSTANT);
    }
    if (musicBypassGain?.gain) {
      musicBypassGain.gain.setTargetAtTime(bypassTarget, t, RAMP_TIME_CONSTANT);
    }
  }

  function buildFilterChain(ctx, inputNode, preset) {
    const now = ctx.currentTime;
    const preampNode = ctx.createGain();
    const linearGain = Math.pow(10, (Number(preset?.preamp) || 0.0) / 20);
    preampNode.gain.setValueAtTime(linearGain, now);

    inputNode.connect(preampNode);
    let lastNode = preampNode;

    const filtNodes = [];
    const bands = preset?.bands || [];
    for (let i = 0; i < bands.length; i++) {
      const b = bands[i];
      const filt = ctx.createBiquadFilter();
      filt.type = getWebAudioFilterType(b.type);
      filt.frequency.setValueAtTime(clampFreq(b.freq), now);
      const effGain = b.enabled === false ? 0.0 : (Number(b.gain) || 0.0);
      filt.gain.setValueAtTime(effGain, now);
      filt.Q.setValueAtTime(clampQ(b.q), now);
      lastNode.connect(filt);
      lastNode = filt;
      filtNodes.push(filt);
    }

    lastNode.connect(ctx.destination);
    return { preampNode, filtNodes };
  }

  function connectSourceThroughDspChain(sourceNode, baseVolumeMultiplier = 1.0) {
    const ctx = initSharedAudioContext();
    const now = ctx.currentTime;
    activeVolumeMultiplier = baseVolumeMultiplier;

    masterVolGainNode = ctx.createGain();
    const rawVol = Number(getVolume());
    const safeVol = Number.isFinite(rawVol) && rawVol > 0 ? rawVol : 0.03;
    masterVolGainNode.gain.setValueAtTime(0.0001, now);
    masterVolGainNode.gain.exponentialRampToValueAtTime(
      Math.max(0.0001, safeVol * baseVolumeMultiplier),
      now + 0.04
    );

    sourceNode.connect(masterVolGainNode);

    // Double-EQ Guard:
    // When a physical hardware DSP DAC is connected (and not in demo mode),
    // route flat audio directly to ctx.destination so hardware DSP does the EQ.
    if (isDoubleEqGuarded()) {
      masterVolGainNode.connect(ctx.destination);
      return false;
    }

    const { preampNode, filtNodes } = buildFilterChain(ctx, masterVolGainNode, getPreset());
    preampGainNode = preampNode;
    webAudioFiltNodes = filtNodes;
    return true;
  }

  function disconnectMainChain() {
    const fadeSec = 0.025;
    const stopTime = audioCtx ? audioCtx.currentTime + fadeSec : 0;
    const gainToFade = masterVolGainNode;
    const oscToStop = toneOsc;
    const noiseToStop = noiseNode;
    const preampToDisc = preampGainNode;
    const filtsToDisc = webAudioFiltNodes;

    toneOsc = null;
    noiseNode = null;
    masterVolGainNode = null;
    preampGainNode = null;
    webAudioFiltNodes = [];
    isToneActive = false;
    isNoiseActive = false;

    if (gainToFade && audioCtx) {
      try {
        gainToFade.gain.linearRampToValueAtTime(0.0001, stopTime);
      } catch (_) {}
    }

    if (oscToStop) {
      try {
        oscToStop.stop(stopTime);
      } catch (_) {
        try { oscToStop.stop(); } catch (__) {}
      }
    }

    if (noiseToStop) {
      try {
        noiseToStop.stop(stopTime);
      } catch (_) {
        try { noiseToStop.stop(); } catch (__) {}
      }
    }

    const cleanupNodes = () => {
      try { oscToStop?.disconnect(); } catch (_) {}
      try { noiseToStop?.disconnect(); } catch (_) {}
      try { gainToFade?.disconnect(); } catch (_) {}
      try { preampToDisc?.disconnect(); } catch (_) {}
      for (const f of filtsToDisc) {
        try { f.disconnect(); } catch (_) {}
      }
    };

    if (audioCtx && typeof setTimeout === "function") {
      setTimeout(cleanupNodes, Math.ceil(fadeSec * 1000) + 10);
    } else {
      cleanupNodes();
    }
  }

  function startNoise() {
    const ctx = initSharedAudioContext();
    disconnectMainChain();

    noiseNode = ctx.createBufferSource();
    noiseNode.buffer = getPinkNoiseBuffer(ctx);
    noiseNode.loop = true;

    const usingSoftwareChain = connectSourceThroughDspChain(noiseNode, 1.2);
    noiseNode.start();
    isNoiseActive = true;
    return { usingSoftwareChain };
  }

  function stopNoise() {
    if (!isNoiseActive && !noiseNode) return;
    disconnectMainChain();
  }

  function startTone(freq = 7000, signal = "sine") {
    const ctx = initSharedAudioContext();
    disconnectMainChain();

    const f = clampFreq(freq);
    const chosenSignal = signal === "pink13" ? "pink13" : "sine";
    toneSignal = chosenSignal;
    let usingSoftwareChain;

    if (chosenSignal === "pink13") {
      const src = ctx.createBufferSource();
      src.buffer = getPinkBandWavetableBuffer(ctx);
      src.loop = true;
      if (src.playbackRate && typeof src.playbackRate.setValueAtTime === "function") {
        src.playbackRate.setValueAtTime(pinkRate(f, ctx.sampleRate), ctx.currentTime);
      }
      toneOsc = src;
      usingSoftwareChain = connectSourceThroughDspChain(src, 1.2);
      src.start(playbackStart(ctx));
    } else {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(f, ctx.currentTime);
      toneOsc = osc;
      usingSoftwareChain = connectSourceThroughDspChain(osc, 1.0);
      osc.start(playbackStart(ctx));
    }
    isToneActive = true;
    return { usingSoftwareChain, signal: chosenSignal };
  }

  function stopTone() {
    if (!isToneActive && !toneOsc) return;
    disconnectMainChain();
  }

  function applyFiltersSmooth(preampNode, filtNodes, preset, now) {
    if (preampNode) {
      const linearGain = Math.pow(10, (Number(preset?.preamp) || 0.0) / 20);
      preampNode.gain.setTargetAtTime(linearGain, now, RAMP_TIME_CONSTANT);
    }

    const bands = preset?.bands || [];
    for (let i = 0; i < filtNodes.length; i++) {
      const filt = filtNodes[i];
      const b = bands[i];
      if (!b) {
        filt.gain.setTargetAtTime(0.0, now, RAMP_TIME_CONSTANT);
        continue;
      }
      const typeStr = getWebAudioFilterType(b.type);
      if (filt.type !== typeStr) filt.type = typeStr;
      filt.frequency.setTargetAtTime(clampFreq(b.freq), now, RAMP_TIME_CONSTANT);
      const effGain = b.enabled === false ? 0.0 : (Number(b.gain) || 0.0);
      filt.gain.setTargetAtTime(effGain, now, RAMP_TIME_CONSTANT);
      filt.Q.setTargetAtTime(clampQ(b.q), now, RAMP_TIME_CONSTANT);
    }
  }

  function updateFilters() {
    if (!audioCtx) return;
    if (isDoubleEqGuarded()) return;

    const preset = getPreset();
    const now = audioCtx.currentTime;
    const bandCount = Array.isArray(preset?.bands) ? preset.bands.length : 0;

    if (isNoiseActive || isToneActive) {
      if (masterVolGainNode && bandCount > webAudioFiltNodes.length) {
        try { masterVolGainNode.disconnect(); } catch (_) {}
        try { preampGainNode?.disconnect(); } catch (_) {}
        for (const f of webAudioFiltNodes) {
          try { f.disconnect(); } catch (_) {}
        }
        const rebuilt = buildFilterChain(audioCtx, masterVolGainNode, preset);
        preampGainNode = rebuilt.preampNode;
        webAudioFiltNodes = rebuilt.filtNodes;
      } else {
        applyFiltersSmooth(preampGainNode, webAudioFiltNodes, preset, now);
      }
    }
    if (isAxisPreviewActive && previewFiltNodes.length > 0) {
      applyFiltersSmooth(previewPreampNode, previewFiltNodes, preset, now);
    }
    if (isMusicActive && musicFiltNodes.length > 0) {
      if (musicSource && bandCount > musicFiltNodes.length) {
        try { musicPreampNode?.disconnect(); } catch (_) {}
        for (const f of musicFiltNodes) {
          try { f.disconnect(); } catch (_) {}
        }
        const rebuilt = buildFilterChainToNode(audioCtx, musicSource, musicEqTrimGain, preset);
        musicPreampNode = rebuilt.preampNode;
        musicFiltNodes = rebuilt.filtNodes;
      } else {
        applyFiltersSmooth(musicPreampNode, musicFiltNodes, preset, now);
      }
      updateMusicBranchGains(now);
    }
  }

  function buildFilterChainToNode(ctx, inputNode, outputNode, preset) {
    const now = ctx.currentTime;
    const preampNode = ctx.createGain();
    const linearGain = Math.pow(10, (Number(preset?.preamp) || 0.0) / 20);
    preampNode.gain.setValueAtTime(linearGain, now);
    inputNode.connect(preampNode);
    let lastNode = preampNode;
    const filtNodes = [];
    const bands = preset?.bands || [];
    for (let i = 0; i < bands.length; i++) {
      const b = bands[i];
      const filt = ctx.createBiquadFilter();
      filt.type = getWebAudioFilterType(b.type);
      filt.frequency.setValueAtTime(clampFreq(b.freq), now);
      const effGain = b.enabled === false ? 0.0 : (Number(b.gain) || 0.0);
      filt.gain.setValueAtTime(effGain, now);
      filt.Q.setValueAtTime(clampQ(b.q), now);
      lastNode.connect(filt);
      lastNode = filt;
      filtNodes.push(filt);
    }
    lastNode.connect(outputNode);
    return { preampNode, filtNodes };
  }

  function setVolume(vol) {
    if (!masterVolGainNode || !audioCtx) return;
    const v = Math.max(0.0001, Math.min(1.0, Number(vol) || 0.03));
    masterVolGainNode.gain.setTargetAtTime(
      v * activeVolumeMultiplier,
      audioCtx.currentTime,
      RAMP_TIME_CONSTANT
    );
  }

  function setToneFrequency(freq) {
    if (!toneOsc || !audioCtx) return;
    const f = clampFreq(freq);
    if (toneSignal === "pink13" && toneOsc.playbackRate && typeof toneOsc.playbackRate.setTargetAtTime === "function") {
      toneOsc.playbackRate.setTargetAtTime(pinkRate(f, audioCtx.sampleRate), audioCtx.currentTime, RAMP_TIME_CONSTANT);
    } else if (toneOsc.frequency) {
      toneOsc.frequency.setTargetAtTime(f, audioCtx.currentTime, RAMP_TIME_CONSTANT);
    }
  }

  function teardownPreviewNodesImmediate() {
    if (previewSource) {
      try { previewSource.stop(); } catch (_) {}
      try { previewSource.disconnect(); } catch (_) {}
      previewSource = null;
    }
    if (previewBandpass) {
      try { previewBandpass.disconnect(); } catch (_) {}
      previewBandpass = null;
    }
    if (previewGainNode) {
      try { previewGainNode.disconnect(); } catch (_) {}
      previewGainNode = null;
    }
    if (previewPreampNode) {
      try { previewPreampNode.disconnect(); } catch (_) {}
      previewPreampNode = null;
    }
    for (const f of previewFiltNodes) {
      try { f.disconnect(); } catch (_) {}
    }
    previewFiltNodes = [];
    previewMode = null;
    isAxisPreviewActive = false;
  }

  /**
   * Start X-axis frequency preview audition (`'sine'` or `'bandpass'` noise).
   * Gain-capped safely (`<= 0.05` linear) with 30ms fade-in, respecting Double-EQ Guard.
   *
   * @param {number} freq
   * @param {'sine'|'bandpass'} [mode='sine']
   */
  function startAxisPreview(freq, mode = "sine") {
    const ctx = initSharedAudioContext();
    teardownPreviewNodesImmediate();

    const now = ctx.currentTime;
    const f = clampFreq(freq);
    const selectedMode = mode === "bandpass" ? "bandpass" : mode === "pink13" ? "pink13" : "sine";
    previewMode = selectedMode;

    previewGainNode = ctx.createGain();
    const rawVol = Number(getVolume());
    const targetGain = Math.min(
      AXIS_PREVIEW_MAX_GAIN,
      Math.max(0.0001, Number.isFinite(rawVol) && rawVol > 0 ? rawVol : 0.03)
    );
    previewGainNode.gain.setValueAtTime(0.0001, now);
    previewGainNode.gain.linearRampToValueAtTime(targetGain, now + AXIS_PREVIEW_FADE_SEC);

    if (selectedMode === "bandpass") {
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = getPinkNoiseBuffer(ctx);
      noiseSrc.loop = true;

      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(f, now);
      bp.Q.setValueAtTime(AXIS_PREVIEW_BANDPASS_Q, now);

      noiseSrc.connect(bp);
      bp.connect(previewGainNode);

      previewSource = noiseSrc;
      previewBandpass = bp;
    } else if (selectedMode === "pink13") {
      const src = ctx.createBufferSource();
      src.buffer = getPinkBandWavetableBuffer(ctx);
      src.loop = true;
      if (src.playbackRate && typeof src.playbackRate.setValueAtTime === "function") {
        src.playbackRate.setValueAtTime(pinkRate(f, ctx.sampleRate), now);
      }
      src.connect(previewGainNode);
      previewSource = src;
      previewBandpass = null;
    } else {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(f, now);
      osc.connect(previewGainNode);

      previewSource = osc;
      previewBandpass = null;
    }

    // Respect Double-EQ Guard for axis preview too
    if (isDoubleEqGuarded()) {
      previewGainNode.connect(ctx.destination);
    } else {
      const { preampNode, filtNodes } = buildFilterChain(ctx, previewGainNode, getPreset());
      previewPreampNode = preampNode;
      previewFiltNodes = filtNodes;
    }

    previewSource.start(now);
    isAxisPreviewActive = true;
    return { mode: selectedMode, usingSoftwareChain: !isDoubleEqGuarded() };
  }

  function updateAxisPreview(freq) {
    if (!isAxisPreviewActive || !audioCtx) return;
    const now = audioCtx.currentTime;
    const f = clampFreq(freq);
    if (previewMode === "bandpass" && previewBandpass) {
      previewBandpass.frequency.setTargetAtTime(f, now, RAMP_TIME_CONSTANT);
    } else if (previewMode === "pink13" && previewSource?.playbackRate?.setTargetAtTime) {
      previewSource.playbackRate.setTargetAtTime(pinkRate(f, audioCtx.sampleRate), now, RAMP_TIME_CONSTANT);
    } else if (previewSource && previewSource.frequency) {
      previewSource.frequency.setTargetAtTime(f, now, RAMP_TIME_CONSTANT);
    }
  }

  function stopAxisPreview() {
    if (!isAxisPreviewActive) return;

    const src = previewSource;
    const bp = previewBandpass;
    const gain = previewGainNode;
    const preamp = previewPreampNode;
    const filts = previewFiltNodes;

    previewSource = null;
    previewBandpass = null;
    previewGainNode = null;
    previewPreampNode = null;
    previewFiltNodes = [];
    previewMode = null;
    isAxisPreviewActive = false;

    if (gain && audioCtx) {
      const now = audioCtx.currentTime;
      try {
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value || 0.0001), now);
        gain.gain.linearRampToValueAtTime(0.0001, now + AXIS_PREVIEW_FADE_SEC);
      } catch (_) {}

      const stopTime = now + AXIS_PREVIEW_FADE_SEC + 0.005;
      if (src) {
        try { src.stop(stopTime); } catch (_) {}
      }
      setTimeout(() => {
        try { src?.disconnect(); } catch (_) {}
        try { bp?.disconnect(); } catch (_) {}
        try { gain?.disconnect(); } catch (_) {}
        try { preamp?.disconnect(); } catch (_) {}
        for (const f of filts) {
          try { f.disconnect(); } catch (_) {}
        }
      }, Math.ceil((AXIS_PREVIEW_FADE_SEC + 0.02) * 1000));
    } else {
      try { src?.stop(); } catch (_) {}
      try { src?.disconnect(); } catch (_) {}
      try { bp?.disconnect(); } catch (_) {}
      try { gain?.disconnect(); } catch (_) {}
      try { preamp?.disconnect(); } catch (_) {}
      for (const f of filts) {
        try { f.disconnect(); } catch (_) {}
      }
    }
  }

  function loadAudioBuffer(audioBuffer, label = "Track") {
    const sr = Number(audioBuffer?.sampleRate) || 48000;
    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;
    musicBuffer = audioBuffer;
    musicLabel = String(label || "Track");
    musicSpectrum = computePassageSpectrum(ch0, ch1, sr, 4096);
    loudnessTrimDb = loudnessMatchEnabled ? computeCurrentEqTrimDb() : 0.0;
    return {
      label: musicLabel,
      duration: Number(audioBuffer.duration) || ch0.length / sr,
      hasSpectrum: Boolean(musicSpectrum && musicSpectrum.reference > 0),
      trimDb: loudnessTrimDb,
    };
  }

  function disconnectMusicNodes() {
    const src = musicSource;
    const eqBranch = musicEqBranchGain;
    const eqTrim = musicEqTrimGain;
    const bpBranch = musicBypassGain;
    const preamp = musicPreampNode;
    const filts = musicFiltNodes;

    musicSource = null;
    musicEqBranchGain = null;
    musicEqTrimGain = null;
    musicBypassGain = null;
    musicPreampNode = null;
    musicFiltNodes = [];
    isMusicActive = false;

    try { src?.stop(); } catch (_) {}
    try { src?.disconnect(); } catch (_) {}
    try { eqBranch?.disconnect(); } catch (_) {}
    try { eqTrim?.disconnect(); } catch (_) {}
    try { bpBranch?.disconnect(); } catch (_) {}
    try { preamp?.disconnect(); } catch (_) {}
    for (const f of filts) {
      try { f.disconnect(); } catch (_) {}
    }
  }

  function startMusicLoop() {
    if (!musicBuffer) throw new Error("No audio buffer loaded.");
    const ctx = initSharedAudioContext();
    disconnectMusicNodes();

    const src = ctx.createBufferSource();
    src.buffer = musicBuffer;
    src.loop = true;
    musicSource = src;

    // Double-EQ Guard: bypass all software biquads when hardware DSP DAC is connected.
    if (isDoubleEqGuarded()) {
      src.connect(ctx.destination);
      src.start(playbackStart(ctx));
      isMusicActive = true;
      loudnessTrimDb = 0.0;
      return { usingSoftwareChain: false, trimDb: 0.0 };
    }

    const eqTrim = ctx.createGain();
    const eqBranch = ctx.createGain();
    const bpBranch = ctx.createGain();
    musicEqTrimGain = eqTrim;
    musicEqBranchGain = eqBranch;
    musicBypassGain = bpBranch;

    const { preampNode, filtNodes } = buildFilterChainToNode(ctx, src, eqTrim, getPreset());
    musicPreampNode = preampNode;
    musicFiltNodes = filtNodes;
    eqTrim.connect(eqBranch);
    eqBranch.connect(ctx.destination);

    src.connect(bpBranch);
    bpBranch.connect(ctx.destination);

    updateMusicBranchGains(ctx.currentTime);
    src.start(playbackStart(ctx));
    isMusicActive = true;
    return { usingSoftwareChain: true, trimDb: loudnessTrimDb };
  }

  function stopMusicLoop() {
    disconnectMusicNodes();
  }

  function setAbMode(mode) {
    abMode = mode === "bypass" ? "bypass" : "eq";
    if (!blindActive) {
      updateMusicBranchGains();
    }
    return { mode: abMode, trimDb: loudnessTrimDb };
  }

  function setLoudnessMatchEnabled(enabled) {
    loudnessMatchEnabled = Boolean(enabled);
    loudnessTrimDb = loudnessMatchEnabled ? computeCurrentEqTrimDb() : 0.0;
    if (isMusicActive && !isDoubleEqGuarded()) {
      updateMusicBranchGains();
    }
    return { enabled: loudnessMatchEnabled, trimDb: loudnessTrimDb };
  }

  function getLoudnessTrimDb() {
    return loudnessMatchEnabled ? computeCurrentEqTrimDb() : 0.0;
  }

  function startBlindTrial() {
    blindMapping = Math.random() < 0.5 ? { A: "eq", B: "bypass" } : { A: "bypass", B: "eq" };
    blindActive = true;
    blindChoice = "A";
    if (isMusicActive && !isDoubleEqGuarded()) {
      updateMusicBranchGains();
    }
    return { active: true, choice: blindChoice };
  }

  function setBlindChoice(choice) {
    if (!blindActive || !blindMapping) return { active: false, choice: null };
    blindChoice = choice === "B" ? "B" : "A";
    if (isMusicActive && !isDoubleEqGuarded()) {
      updateMusicBranchGains();
    }
    return { active: true, choice: blindChoice };
  }

  function revealBlindTrial() {
    const mapping = blindMapping ? { ...blindMapping } : null;
    const lastChoice = blindChoice;
    blindActive = false;
    blindMapping = null;
    if (isMusicActive && !isDoubleEqGuarded()) {
      updateMusicBranchGains();
    }
    return { mapping, lastChoice };
  }

  function stopTabCapture() {
    if (tabWorkletNode) {
      try { tabWorkletNode.port.postMessage({ type: "close" }); } catch (_) {}
      try { tabWorkletNode.disconnect(); } catch (_) {}
      tabWorkletNode = null;
    }
    if (tabSource) {
      try { tabSource.disconnect(); } catch (_) {}
      tabSource = null;
    }
    if (tabStream) {
      try {
        for (const track of tabStream.getTracks()) track.stop();
      } catch (_) {}
      tabStream = null;
    }
    isTabCapturing = false;
  }

  async function startTabCapture() {
    const mediaDevices = globalThis?.navigator?.mediaDevices;
    if (!mediaDevices || typeof mediaDevices.getDisplayMedia !== "function") {
      throw new Error("Tab audio capture requires desktop Chromium with getDisplayMedia support.");
    }
    const ctx = initSharedAudioContext();
    if (!ctx.audioWorklet || typeof globalThis.AudioWorkletNode !== "function") {
      throw new Error("AudioWorklet is not supported in this browser.");
    }
    stopTabCapture();

    const stream = await mediaDevices.getDisplayMedia({ audio: true, video: true });
    for (const vt of stream.getVideoTracks ? stream.getVideoTracks() : []) {
      vt.stop();
    }
    if (!stream.getAudioTracks || stream.getAudioTracks().length === 0) {
      for (const t of stream.getTracks ? stream.getTracks() : []) t.stop();
      throw new Error("No audio track was shared from the selected tab.");
    }

    await ctx.audioWorklet.addModule("./modules/live_ring_worklet.js");
    const src = ctx.createMediaStreamSource(stream);
    const node = new globalThis.AudioWorkletNode(ctx, "openpeq-live-ring", {
      processorOptions: { maxSeconds: 10 },
    });
    src.connect(node);
    node.port.postMessage({ type: "record", value: true, reset: true });

    tabStream = stream;
    tabSource = src;
    tabWorkletNode = node;
    isTabCapturing = true;
    return { active: true };
  }

  async function freezeTabLoop() {
    if (!isTabCapturing || !tabWorkletNode) {
      throw new Error("Tab audio capture is not currently active.");
    }
    const ctx = initSharedAudioContext();
    const node = tabWorkletNode;
    const reqId = ++snapshotSeq;
    const snap = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for tab audio snapshot.")), 4000);
      const onMsg = ({ data }) => {
        if (data?.type === "snapshot" && data.id === reqId) {
          clearTimeout(timer);
          node.port.removeEventListener?.("message", onMsg);
          resolve(data);
        }
      };
      if (typeof node.port.addEventListener === "function") {
        node.port.addEventListener("message", onMsg);
        node.port.start?.();
      } else {
        node.port.onmessage = onMsg;
      }
      node.port.postMessage({ type: "snapshot", id: reqId });
    });

    const len = snap?.left?.length || 0;
    if (len < 128) {
      throw new Error("Not enough tab audio captured yet. Play a few seconds of music first.");
    }
    const sr = Number(snap.sampleRate) || ctx.sampleRate || 48000;
    const buf = ctx.createBuffer(2, len, sr);
    buf.getChannelData(0).set(snap.left);
    buf.getChannelData(1).set(snap.right || snap.left);

    const meta = loadAudioBuffer(buf, "Tab Loop");
    stopTabCapture();
    const playback = startMusicLoop();
    return { ...meta, ...playback };
  }

  return {
    initSharedAudioContext,
    startNoise,
    stopNoise,
    startTone,
    stopTone,
    updateFilters,
    setVolume,
    setToneFrequency,
    startAxisPreview,
    updateAxisPreview,
    stopAxisPreview,
    loadAudioBuffer,
    startMusicLoop,
    stopMusicLoop,
    setAbMode,
    setLoudnessMatchEnabled,
    getLoudnessTrimDb,
    startBlindTrial,
    setBlindChoice,
    revealBlindTrial,
    startTabCapture,
    freezeTabLoop,
    stopTabCapture,
    isDoubleEqGuarded,
    getState: () => ({
      isToneActive,
      toneSignal,
      isNoiseActive,
      isAxisPreviewActive,
      previewMode,
      isMusicActive,
      musicLabel,
      abMode,
      loudnessMatchEnabled,
      loudnessTrimDb,
      blindActive,
      blindChoice,
      isTabCapturing,
    }),
  };
}
