#!/usr/bin/env python3
"""Sound family renderer for config/sound/kit.json. Original sounds, designed (not stock): modal glass partials, felt knocks, sub weight, airy sweeps,
each sound built from layers that have one job each, short soft plate tails, and pitches tuned to the music key (kit.tuning). Deterministic (seeded per sound).
Writes <out>/<id>.wav and <out>/manifest.json (measured peak time = the moment of the hit, level, spectrum share, origin, licence, sha256).
Usage: synth_sfx.py --kit kit.json --out DIR"""
import argparse, hashlib, json, os, zlib
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt, fftconvolve

SR = 48000

def rng(name): return np.random.default_rng(zlib.crc32(name.encode()))
def T(n): return np.arange(n) / SR
def exp(n, tau): return np.exp(-T(n) / tau)
def lp(x, hz, order=2): return sosfilt(butter(order, min(hz, SR / 2 - 100), btype="low", fs=SR, output="sos"), x)
def hp(x, hz, order=2): return sosfilt(butter(order, hz, btype="high", fs=SR, output="sos"), x)
def bp(x, lo, hi, order=2): return sosfilt(butter(order, [max(20, lo), min(hi, SR / 2 - 100)], btype="band", fs=SR, output="sos"), x)
def attack(x, ms=1.5):
    k = max(1, int(ms / 1000 * SR)); y = x.copy(); y[:k] *= np.linspace(0, 1, k) ** 2; return y

def modal(f, partials, n, r, detune=0.0):
    """struck-body synthesis: a sum of decaying sinusoids at the body's partial ratios (what makes glass sound like glass, not like a beep)."""
    t = T(n); x = np.zeros(n)
    for ratio, amp, dec in partials:
        ph = r.uniform(0, 2 * np.pi); fr = f * ratio * (1 + detune * r.uniform(-1, 1))
        if fr < SR / 2 - 500: x += amp * np.sin(2 * np.pi * fr * t + ph) * np.exp(-t / dec)
    return x

GLASS = [(1, 1.0, 0.060), (2.32, 0.50, 0.034), (4.25, 0.24, 0.020), (6.63, 0.10, 0.011)]
BELL = [(1, 1.0, 0.34), (2.0, 0.42, 0.22), (2.76, 0.20, 0.15), (5.4, 0.07, 0.07)]

def plate(x, tail, r, mix):
    """short soft plate-style tail: a few early reflections + a dark decaying diffuse tail; adds depth, not wash."""
    n = int(tail * SR); ir = lp(r.standard_normal(n), 3200) * np.exp(-np.arange(n) / SR / (tail / 5.0))
    for d, a in ((0.007, 0.5), (0.013, 0.35), (0.021, 0.25)): ir[int(d * SR)] += a * np.abs(ir).max()
    ir /= np.sqrt(np.sum(ir ** 2)) or 1.0
    return x * (1 - mix) + fftconvolve(x, ir)[: len(x)] * mix

def synth(kind, dur, f, r, tail_mix=None):
    n = int(dur * SR); t = T(n)
    if kind == "glass_tick":      # a light glass tap: struck-glass partials + a 2 ms "contact" transient
        x = modal(f, GLASS, n, r, 0.002); click = bp(r.standard_normal(n), 1200, 3200) * np.exp(-t / 0.0012) * 0.08
        x = plate(attack(lp(x + click, 3000), 0.6), 0.14, r, 0.10)   # lowpass keeps it out of the consonant band (2-5 kHz) so it never fights the voice
    elif kind == "count_tick":    # tiny dry tick for counters: two partials, 25 ms
        x = modal(f, [(1, 1.0, 0.020), (2.0, 0.22, 0.010)], n, r) + bp(r.standard_normal(n), 1000, 2600) * np.exp(-t / 0.0008) * 0.05
        x = attack(lp(x, 2800), 0.4)
    elif kind == "felt_pop":      # soft felt "pat": a short pitch-down body + a lowpassed breath
        sweep = f * (1.0 + 0.9 * np.exp(-t / 0.028)); body = np.sin(2 * np.pi * np.cumsum(sweep) / SR) * np.exp(-t / 0.045)
        puff = lp(r.standard_normal(n), 1300) * np.exp(-t / 0.018) * 0.22
        x = plate(attack(body + puff, 2.5), 0.12, r, 0.08)
    elif kind == "land":          # weight: sub drop + felt knock + a soft glass note on the tonic + a short tail
        sub = np.sin(2 * np.pi * np.cumsum(55 * (1 + 1.0 * np.exp(-t / 0.035))) / SR) * np.exp(-t / 0.11)
        knock = modal(190, [(1, 1.0, 0.085), (1.62, 0.55, 0.055), (2.31, 0.3, 0.035)], n, r) * 0.55
        noise = lp(r.standard_normal(n), 420) * np.exp(-t / 0.012) * 0.5
        note = np.concatenate([np.zeros(int(0.006 * SR)), modal(f, BELL, n - int(0.006 * SR), r)]) * 0.34
        x = plate(attack(sub * 1.0 + knock + noise + note, 0.8), 0.38, r, 0.16)
    elif kind == "chime2":        # chart finished: tonic + fifth, soft bell partials
        a = modal(f, BELL, n, r); b = np.concatenate([np.zeros(int(0.058 * SR)), modal(f * 1.5, BELL, n - int(0.058 * SR), r)]) * 0.7
        x = plate(attack(lp(a + b, 5200), 1.2), 0.5, r, 0.22)
    elif kind == "air_whoosh":    # scene change: airy band sweep that rises to the peak and falls away, a low body swell, a faint tonal tail, panned across the stereo field
        pk = 0.6; c = f * (0.55 + 1.7 * np.clip(t / dur, 0, 1) ** 1.1); raw = r.standard_normal(n); air = np.zeros(n); blk = 480
        for i in range(0, n, blk):
            seg = raw[max(0, i - 480):i + blk]; y = bp(seg, c[i] * 0.5, c[i] * 1.5); air[i:i + blk] = y[-min(blk, n - i):]
        env = np.exp(-0.5 * ((t / dur - pk) / 0.17) ** 2); body = lp(r.standard_normal(n), 420) * np.exp(-0.5 * ((t / dur - pk) / 0.22) ** 2) * 0.55
        tonal = np.sin(2 * np.pi * (f * 0.375) * t) * np.exp(-0.5 * ((t / dur - pk - 0.08) / 0.25) ** 2) * 0.12
        x = lp(air * env, 7800) + body + tonal; x = attack(x, 8)
    elif kind == "draw_swell":    # a line/bars being drawn: rising band noise + a soft rising glide, a gentle landing at the end
        env = np.sin(np.pi / 2 * np.clip(t / (dur * 0.9), 0, 1)) ** 2 * np.clip((dur - t) / 0.06, 0, 1)
        c = 450 + 1900 * (t / dur) ** 1.4; raw = r.standard_normal(n); air = np.zeros(n); blk = 480
        for i in range(0, n, blk):
            seg = raw[max(0, i - 480):i + blk]; y = bp(seg, c[i] * 0.6, c[i] * 1.4); air[i:i + blk] = y[-min(blk, n - i):]
        glide = np.sin(2 * np.pi * np.cumsum(f * 0.5 * (1 + (t / dur))) / SR) * 0.18
        x = lp((air * 0.8 + glide) * env, 6000)
    else:
        raise SystemExit(f"unknown sound kind: {kind}")
    x = x - np.mean(x[: max(1, int(0.001 * SR))]) * 0  # (no DC offset is introduced; kept explicit)
    fo = min(len(x), int(0.02 * SR)); x[-fo:] *= np.linspace(1, 0, fo)
    # phone-friendly: nothing below 60 Hz except the land's sub (which has its own, gentler floor)
    x = hp(x, 45 if kind == "land" else 70, 1)
    m = np.max(np.abs(x)) or 1.0
    return (x / m * 0.7).astype(np.float32)

def stereo(x, kind, r):
    if kind == "air_whoosh":
        n = len(x); t = np.linspace(0, 1, n); pan = 0.5 + 0.28 * np.sin(np.pi * (t - 0.5)); d = int(0.0006 * SR)
        L = x * np.cos(pan * np.pi / 2); R = np.roll(x, d) * np.sin(pan * np.pi / 2); return np.stack([L, R], axis=1) * 1.4
    if kind in ("land", "chime2", "glass_tick", "felt_pop"):
        d = int(0.0004 * SR); return np.stack([x, np.roll(x, d) * 0.96], axis=1)
    return np.stack([x, x], axis=1)

def energy_peak_sec(x, win_ms=4):
    k = max(1, int(win_ms / 1000 * SR)); e = np.sqrt(np.convolve(x.astype(np.float64) ** 2, np.ones(k) / k, mode="same")); return float(np.argmax(e) / SR)

def onset_sec(x, win_ms=2, frac=0.2):
    """first moment the 2 ms energy envelope reaches 20% of its maximum: the audible start of a hit"""
    k = max(1, int(win_ms / 1000 * SR)); e = np.sqrt(np.convolve(x.astype(np.float64) ** 2, np.ones(k) / k, mode="same")); i = int(np.argmax(e >= frac * e.max())); return float(i / SR)

def band_share(x, lo, hi):
    spec = np.abs(np.fft.rfft(x.astype(np.float64))) ** 2; fr = np.fft.rfftfreq(len(x), 1 / SR)
    return float(spec[(fr >= lo) & (fr < hi)].sum() / (spec.sum() or 1.0))

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--kit", required=True); ap.add_argument("--out", required=True); a = ap.parse_args()
    kit = json.load(open(a.kit)); os.makedirs(a.out, exist_ok=True); files = []; tu = kit.get("tuning", {"rootHz": 523.25, "scaleSemis": [0, 2, 4, 7, 9, 12, 14, 16]})
    for sid, s in kit["sfx"].items():
        nv = int(s.get("variants", 1))
        for v in range(nv):
            name = f"{sid}_{v + 1}"; r = rng(f"{kit['id']}:{name}")
            f = s["freq"] if "freq" in s else tu["rootHz"]
            if s.get("tuned"): f = tu["rootHz"] * 2 ** (tu["scaleSemis"][v % len(tu["scaleSemis"])] / 12) * s.get("octave", 1)
            x = synth(s["kind"], s["durSec"], f, r); st = stereo(x, s["kind"], r)
            fp = os.path.join(a.out, name + ".wav"); wavfile.write(fp, SR, st.astype(np.float32)); mono = x.astype(np.float64)
            files.append({"sfx": sid, "id": name, "file": name + ".wav", "kind": s["kind"], "freqHz": round(float(f), 2), "durSec": round(len(x) / SR, 4), "peakSec": round(energy_peak_sec(mono), 5), "onsetSec": round(onset_sec(mono), 5),
                          "align": s.get("align", "peak" if s["kind"] in ("air_whoosh", "draw_swell") else "onset"),
                          "rmsDb": round(float(20 * np.log10(np.sqrt(np.mean(mono ** 2)) + 1e-12)), 2), "peakDb": round(float(20 * np.log10(np.max(np.abs(mono)) + 1e-12)), 2),
                          "share2to5k": round(band_share(mono, 2000, 5000), 4), "sha256": hashlib.sha256(open(fp, "rb").read()).hexdigest(), "origin": kit.get("origin", "synthesized"), "license": kit.get("license", "original")})
    json.dump({"kit": kit["id"], "sampleRate": SR, "files": files}, open(os.path.join(a.out, "manifest.json"), "w"), indent=2)
    print(json.dumps({"out": a.out, "files": len(files)}))

if __name__ == "__main__":
    main()
