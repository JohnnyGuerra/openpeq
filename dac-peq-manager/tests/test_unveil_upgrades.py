"""Test Suite for Unveil EQ-inspired DSP, Offline AutoEq Binary, APO Parser, and Auditioning Upgrades."""

from __future__ import annotations

import base64
import importlib.util
import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT_DIR / "web"
SCRIPTS_DIR = ROOT_DIR / "scripts"

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="Node.js is required")


def run_node_eval(js_code: str) -> dict:
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", js_code],
        cwd=str(WEB_DIR),
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout.strip())


def test_pink_wavetable_and_fft_invariants():
    js_code = """
    import { PINK_STRIDE, FFT, createPinkBandWavetable, pinkKnee, pinkRate } from "./modules/pink_wavetable.js";
    const fft = new FFT(128);
    fft.real[5] = 2.0;
    fft.imag[11] = -1.25;
    fft.transform(false);
    fft.transform(true);
    const fftErr = Math.max(Math.abs(fft.real[5] - 2.0), Math.abs(fft.imag[11] + 1.25), Math.abs(fft.real[0]));

    const t1 = createPinkBandWavetable();
    const t2 = createPinkBandWavetable();
    let peak = 0;
    let deterministic = t1.length === t2.length;
    for (let i = 0; i < t1.length; i++) {
      const a = Math.abs(t1[i]);
      if (a > peak) peak = a;
      if (t1[i] !== t2[i]) deterministic = false;
    }
    const knee44 = pinkKnee(44100);
    const knee48 = pinkKnee(48000);
    const rate44High = pinkRate(20000, 44100);
    const rate48Mid = pinkRate(1000, 48000);
    console.log(JSON.stringify({
      stride: PINK_STRIDE,
      length: t1.length,
      peak,
      deterministic,
      fftErr,
      knee44,
      knee48,
      rate44High,
      rate48Mid,
      rateCompressed: rate44High < (20000 * PINK_STRIDE) / 44100,
    }));
    """
    res = run_node_eval(js_code)
    assert res["stride"] == 32
    assert res["length"] == 32 * 8192
    assert 0.99 <= res["peak"] <= 1.0001
    assert res["deterministic"] is True
    assert res["fftErr"] < 1e-12
    assert res["knee44"] < 20000
    assert abs(res["knee48"] - 20000) < 1e-6
    assert res["rateCompressed"] is True
    assert abs(res["rate48Mid"] - (1000 * 32 / 48000)) < 1e-9


def test_loudness_match_k_weight_and_trim():
    js_code = """
    import { kWeightMagSq, computePassageSpectrum, computeKWeightedTrimDb, computeAdaptiveAbTrim } from "./modules/loudness_match.js";
    const db = (hz, sr) => 10 * Math.log10(kWeightMagSq(hz, sr));
    const sig = new Float32Array(8192);
    for (let i = 0; i < sig.length; i++) sig[i] = Math.sin((2 * Math.PI * 1000 * i) / 48000);
    const spec = computePassageSpectrum(sig, null, 48000, 4096);
    const trimPlus3 = computeKWeightedTrimDb(spec, () => 3.0);
    const trimClamped = computeKWeightedTrimDb(spec, () => 30.0);
    const abOff = computeAdaptiveAbTrim(spec, () => 3.0, () => 0.0, "off");
    const abFull = computeAdaptiveAbTrim(spec, () => 3.0, () => 0.0, "full");
    console.log(JSON.stringify({
      kw48_100: db(100, 48000),
      kw48_1k: db(1000, 48000),
      kw48_4k: db(4000, 48000),
      kw44_100: db(100, 44100),
      kw44_1k: db(1000, 44100),
      kw44_4k: db(4000, 44100),
      trimPlus3,
      trimClamped,
      abOff,
      abFull,
    }));
    """
    res = run_node_eval(js_code)
    assert res["kw48_100"] < res["kw48_1k"] < res["kw48_4k"]
    assert res["kw44_100"] < res["kw44_1k"] < res["kw44_4k"]
    assert abs(res["kw48_1k"] - res["kw44_1k"]) < 0.2
    assert abs(res["trimPlus3"] + 3.0) < 1e-6
    assert res["trimClamped"] == -12.0
    assert res["abOff"]["eqTrimDb"] == 0
    assert abs(res["abFull"]["eqTrimDb"] + 3.0) < 1e-6


def test_live_ring_wrap_and_reset():
    js_code = """
    import { createStereoBuffer, LiveRing } from "./modules/live_ring_worklet.js";
    const ring = new LiveRing(createStereoBuffer(10, 0.5)); // capacity 5
    ring.append(new Float32Array([1, 2, 3]), new Float32Array([11, 12, 13]));
    ring.append(new Float32Array([4, 5, 6, 7]), new Float32Array([14, 15, 16, 17]));
    const snap = ring.take();
    ring.reset();
    const afterReset = ring.take();
    console.log(JSON.stringify({
      left: Array.from(snap.left),
      right: Array.from(snap.right),
      afterResetLen: afterReset.length,
    }));
    """
    res = run_node_eval(js_code)
    assert res["left"] == [3, 4, 5, 6, 7]
    assert res["right"] == [13, 14, 15, 16, 17]
    assert res["afterResetLen"] == 0


def test_autoeq_binary_roundtrip_and_corruption():
    spec = importlib.util.spec_from_file_location("build_autoeq_bin", str(SCRIPTS_DIR / "build_autoeq_bin.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    pts_flat = [(20.0, 2.0), (1000.0, 2.0), (20000.0, 2.0)]
    pts_bass = [(20.0, -4.0), (100.0, -4.0), (1000.0, 0.0), (20000.0, 0.0)]
    names_text, bin_bytes = mod.pack_curves_to_binary([("Zeta IEM", pts_flat), ("Alpha IEM", pts_bass)])
    b64 = base64.b64encode(bin_bytes).decode("ascii")

    js_code = f"""
    import {{ parseAutoEqBinaryCatalog, getCurveFromBinaryCatalog, searchBinaryCatalog }} from "./modules/autoeq_binary.js";
    const buf = Buffer.from({json.dumps(b64)}, "base64");
    const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    const cat = parseAutoEqBinaryCatalog({json.dumps(names_text)}, view);
    const hits = searchBinaryCatalog(cat, "alpha iem", 5);
    const cAlpha = getCurveFromBinaryCatalog(cat, hits[0].binaryIndex);
    const cZeta = getCurveFromBinaryCatalog(cat, 1);
    let mismatchThrew = false;
    try {{
      parseAutoEqBinaryCatalog("OneOnly\\nTwoOnly", view.subarray(0, 121));
    }} catch (_) {{
      mismatchThrew = true;
    }}
    console.log(JSON.stringify({{
      count: cat.count,
      firstName: cat.names[0],
      hitName: hits[0].name,
      isBinaryCurve: hits[0].isBinaryCurve,
      alphaLow: cAlpha.db[0],
      alphaMid: cAlpha.db[68],
      zetaMid: cZeta.db[68],
      mismatchThrew,
    }}));
    """
    res = run_node_eval(js_code)
    assert res["count"] == 2
    assert res["firstName"] == "Alpha IEM"
    assert res["hitName"] == "Alpha IEM"
    assert res["isBinaryCurve"] is True
    assert abs(res["alphaLow"] + 4.0) < 0.2
    assert abs(res["alphaMid"]) < 0.2
    assert abs(res["zetaMid"] - 2.0) < 0.2
    assert res["mismatchThrew"] is True


def test_exporters_bw_oct_unveil_header_and_stereo():
    js_code = """
    import { parseParametricEq } from "./modules/exporters.js";
    const stereoApo = [
      "# Unveil EQ - 48000 Hz",
      "",
      "# My Custom IEM",
      "Channel: all",
      "Filter 1: ON PEQ Fc 1000 Hz Gain -3.0 dB BW Oct 1.0",
      "Channel: L",
      "Filter 2: ON PK Fc 2000 Hz Gain 2.0 dB Q 1.5",
      "Channel: R",
      "Filter 3: ON PK Fc 3000 Hz Gain -2.0 dB Q 1.5",
    ].join("\\n");
    const parsed = parseParametricEq(stereoApo, "fallback");

    const edgeApo = [
      "Filter 1: ON PK Fc 0 Hz Gain 1.0 dB BW Oct 1.0",
      "Filter 2: ON PK Fc 1000 Hz Gain 1.0 dB BW Oct -2.0",
    ].join("\\n");
    const edge = parseParametricEq(edgeApo, "edge");

    console.log(JSON.stringify({
      name: parsed.name,
      bandCount: parsed.bands.length,
      q0: parsed.bands[0].q,
      warningsLen: (parsed.warnings || []).length,
      edgeQFinite: edge.bands.every(b => Number.isFinite(b.q)),
    }));
    """
    res = run_node_eval(js_code)
    assert "My Custom IEM" in res["name"]
    assert res["bandCount"] == 2
    assert abs(res["q0"] - 1.4142) < 0.01
    assert res["warningsLen"] >= 1
    assert res["edgeQFinite"] is True


def test_audio_audition_pink13_music_ab_blind_and_double_eq_guard():
    js_code = """
    import { createAudioAuditionController, playbackStart } from "./modules/audio_audition.js";

    const counts = { biquads: 0, bufferStarts: [] };
    function makeParam(initial = 0) {
      return {
        value: initial,
        setValueAtTime: () => {},
        exponentialRampToValueAtTime: () => {},
        linearRampToValueAtTime: () => {},
        cancelScheduledValues: () => {},
        setTargetAtTime: () => {},
      };
    }

    globalThis.AudioContext = class MockAudioContext {
      constructor() {
        this.currentTime = 1.0003;
        this.sampleRate = 48000;
        this.state = "running";
        this.destination = { id: "dest" };
      }
      resume() {}
      createGain() { return { gain: makeParam(1), connect: () => {}, disconnect: () => {} }; }
      createBiquadFilter() {
        counts.biquads++;
        return { type: "peaking", frequency: makeParam(1000), gain: makeParam(0), Q: makeParam(1), connect: () => {}, disconnect: () => {} };
      }
      createOscillator() {
        return { type: "sine", frequency: makeParam(1000), connect: () => {}, disconnect: () => {}, start: (t) => counts.bufferStarts.push(t), stop: () => {} };
      }
      createBuffer(ch, len, sr) {
        const channels = Array.from({ length: ch }, () => new Float32Array(len));
        return { sampleRate: sr, numberOfChannels: ch, duration: len / sr, getChannelData: (i) => channels[i] };
      }
      createBufferSource() {
        return { buffer: null, loop: false, playbackRate: makeParam(1), connect: () => {}, disconnect: () => {}, start: (t) => counts.bufferStarts.push(t), stop: () => {} };
      }
    };

    const aligned = playbackStart({ currentTime: 1.0003, sampleRate: 48000 }, 0.004);
    const isFrameAligned = Math.abs(aligned * 48000 - Math.round(aligned * 48000)) < 1e-6;

    let hwConnected = false;
    const preset = { preamp: 0, bands: [{ type: "PK", freq: 1000, gain: 3.0, q: 1.0, enabled: true }] };
    const ctrl = createAudioAuditionController({
      getPreset: () => preset,
      isHardwareConnected: () => hwConnected,
      isDemoMode: () => false,
      getVolume: () => 0.04,
    });

    const pinkRes = ctrl.startTone(4000, "pink13");
    ctrl.setToneFrequency(6000);
    const pinkState = ctrl.getState();
    ctrl.stopTone();

    const buf = new globalThis.AudioContext().createBuffer(2, 8192, 48000);
    const ch0 = buf.getChannelData(0);
    const ch1 = buf.getChannelData(1);
    for (let i = 0; i < ch0.length; i++) {
      ch0[i] = ch1[i] = Math.sin((2 * Math.PI * 1000 * i) / 48000);
    }
    const loadMeta = ctrl.loadAudioBuffer(buf, "Test Track");
    const musicSoft = ctrl.startMusicLoop();
    const abBypass = ctrl.setAbMode("bypass");
    const lmOff = ctrl.setLoudnessMatchEnabled(false);
    const lmOn = ctrl.setLoudnessMatchEnabled(true);
    const blind = ctrl.startBlindTrial();
    ctrl.setBlindChoice("B");
    const reveal = ctrl.revealBlindTrial();
    ctrl.stopMusicLoop();

    hwConnected = true;
    const bqBeforeHw = counts.biquads;
    const musicHw = ctrl.startMusicLoop();
    const bqAddedHw = counts.biquads - bqBeforeHw;
    ctrl.stopMusicLoop();

    console.log(JSON.stringify({
      isFrameAligned,
      pinkSignal: pinkRes.signal,
      pinkStateSignal: pinkState.toneSignal,
      pinkStateActive: pinkState.isToneActive,
      loadHasSpectrum: loadMeta.hasSpectrum,
      musicSoftChain: musicSoft.usingSoftwareChain,
      musicSoftTrimDb: musicSoft.trimDb,
      abBypassMode: abBypass.mode,
      lmOffTrim: lmOff.trimDb,
      lmOnTrim: lmOn.trimDb,
      blindActive: blind.active,
      revealLastChoice: reveal.lastChoice,
      revealHasBoth: Boolean(reveal.mapping && reveal.mapping.A && reveal.mapping.B && reveal.mapping.A !== reveal.mapping.B),
      musicHwChain: musicHw.usingSoftwareChain,
      bqAddedHw,
    }));
    """
    res = run_node_eval(js_code)
    assert res["isFrameAligned"] is True
    assert res["pinkSignal"] == "pink13"
    assert res["pinkStateSignal"] == "pink13"
    assert res["pinkStateActive"] is True
    assert res["loadHasSpectrum"] is True
    assert res["musicSoftChain"] is True
    assert abs(res["musicSoftTrimDb"] + 3.0) < 0.25
    assert res["abBypassMode"] == "bypass"
    assert res["lmOffTrim"] == 0.0
    assert abs(res["lmOnTrim"] + 3.0) < 0.25
    assert res["blindActive"] is True
    assert res["revealLastChoice"] == "B"
    assert res["revealHasBoth"] is True
    assert res["musicHwChain"] is False
    assert res["bqAddedHw"] == 0
