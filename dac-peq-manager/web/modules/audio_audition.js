/**
 * WebAudio Audition Controller (Noise, Tone, & X-Axis Frequency Preview)
 *
 * Uses AudioParam.setTargetAtTime smoothing (`RAMP_TIME_CONSTANT = 0.015s`) so
 * live EQ handle dragging is click-free, and enforces the Double-EQ Guard when
 * a physical hardware DSP DAC is connected outside of demo mode.
 *
 * Safe to import in Node.js ESM (no top-level `window`/`document` access).
 */

export const RAMP_TIME_CONSTANT = 0.015;
const AXIS_PREVIEW_MAX_GAIN = 0.05;
const AXIS_PREVIEW_FADE_SEC = 0.03;
const AXIS_PREVIEW_BANDPASS_Q = 8.0;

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

  // Main audition chain (tone or pink noise)
  let toneOsc = null;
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

  function startTone(freq = 7000) {
    const ctx = initSharedAudioContext();
    disconnectMainChain();

    toneOsc = ctx.createOscillator();
    toneOsc.type = "sine";
    toneOsc.frequency.setValueAtTime(clampFreq(freq), ctx.currentTime);

    const usingSoftwareChain = connectSourceThroughDspChain(toneOsc, 1.0);
    toneOsc.start();
    isToneActive = true;
    return { usingSoftwareChain };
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
    toneOsc.frequency.setTargetAtTime(
      clampFreq(freq),
      audioCtx.currentTime,
      RAMP_TIME_CONSTANT
    );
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
    const selectedMode = mode === "bandpass" ? "bandpass" : "sine";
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
    isDoubleEqGuarded,
    getState: () => ({
      isToneActive,
      isNoiseActive,
      isAxisPreviewActive,
      previewMode,
    }),
  };
}
