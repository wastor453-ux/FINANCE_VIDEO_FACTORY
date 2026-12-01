#!/usr/bin/env python3
"""Generate a calm music bed from a recipe (config/sound/music.json) for an exact length. Deterministic (seeded), original, no samples.
Layers: slow detuned pads on the chord tones, a soft root, a quiet arpeggio. Everything is low-passed, so the 800 Hz-3 kHz voice range stays thin.
Usage: synth_music.py --music music.json --seconds N --out file.wav   (writes <out>.json with measured stats)"""
import argparse, json, numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt, fftconvolve

SR = 48000

def lp(x, hz, order=2):
    return sosfilt(butter(order, min(hz, SR / 2 - 100), btype="low", fs=SR, output="sos"), x)

def hp(x, hz, order=2):
    return sosfilt(butter(order, hz, btype="high", fs=SR, output="sos"), x)

def note(semis, root):
    return root * 2 ** (semis / 12)

def pad_voice(freq, n, p, rng, side):
    t = np.arange(n) / SR; det = p["detuneCents"] / 1200
    a = min(n, int(p["attackSec"] * SR)); r = min(n, int(p["releaseSec"] * SR)); env = np.ones(n); env[:a] = np.linspace(0, 1, a) ** 2; env[-r:] *= np.linspace(1, 0, r) ** 2
    out = 0
    for k, d in enumerate((-det, 0.0, det)):
        ph = rng.uniform(0, 2 * np.pi); f = freq * 2 ** d
        # soft saw-ish: first four harmonics with falling weights; the side shifts which detune leans left/right
        w = np.sin(2 * np.pi * f * t + ph) + 0.35 * np.sin(2 * np.pi * 2 * f * t + ph) + 0.12 * np.sin(2 * np.pi * 3 * f * t + ph) + 0.05 * np.sin(2 * np.pi * 4 * f * t + ph)
        out = out + w * (0.5 + 0.5 * side * (k - 1))
    # slow movement: gentle tremolo of the brightness
    lfo = 0.85 + 0.15 * np.sin(2 * np.pi * rng.uniform(0.04, 0.09) * t + rng.uniform(0, 6.28))
    return lp(out * lfo * env, p["lowpassHz"])

def pluck(freq, n, dec, lowhz):
    t = np.arange(n) / SR
    x = (np.sin(2 * np.pi * freq * t) + 0.3 * np.sin(2 * np.pi * 2 * freq * t)) * np.exp(-t / dec) * (1 - np.exp(-t / 0.004))
    return lp(x, lowhz)

def reverb(x, tail, rng, mix):
    n = int(tail * SR); ir = lp(rng.standard_normal(n), 3000) * np.exp(-np.arange(n) / SR / (tail / 5.5)); ir /= np.sqrt(np.sum(ir ** 2)) or 1
    return x * (1 - mix) + fftconvolve(x, ir)[: len(x)] * mix

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--music", required=True); ap.add_argument("--seconds", type=float, required=True); ap.add_argument("--out", required=True); a = ap.parse_args()
    m = json.load(open(a.music)); rng = np.random.default_rng(int(m["seed"])); total = int(a.seconds * SR)
    beat = 60.0 / m["bpm"]; bar = 4 * beat; chord_len = m["barsPerChord"] * bar
    L = np.zeros(total + SR * 4); R = np.zeros_like(L); pos = 0.0; ci = 0
    while pos < a.seconds + 1:
        ch = m["progression"][ci % len(m["progression"])]; i0 = int(pos * SR); n = int((chord_len + m["pad"]["releaseSec"]) * SR)
        n = min(n, len(L) - i0)
        if n <= 0: break
        for k, s in enumerate(ch["semis"]):
            f = note(s, m["rootHz"]) * (2 if k >= 2 else 1)
            L[i0:i0 + n] += pad_voice(f, n, m["pad"], rng, -1) * m["pad"]["level"] * 0.22; R[i0:i0 + n] += pad_voice(f, n, m["pad"], rng, 1) * m["pad"]["level"] * 0.22
        root = note(ch["semis"][0], m["rootHz"]) * 2 ** m["bass"]["octave"]; bn = min(n, len(L) - i0); t = np.arange(bn) / SR
        env = np.minimum(1, t / 1.2) * np.clip((chord_len + 1.0 - t) / 1.0, 0, 1); b = np.sin(2 * np.pi * root * t) * env * m["bass"]["level"] * 0.3
        L[i0:i0 + bn] += b; R[i0:i0 + bn] += b
        # quiet arpeggio: one note every `everyBeats` beats, walking up the chord tones, pan alternating, a little velocity variation
        steps = int(chord_len / (m["pluck"]["everyBeats"] * beat)); tones = [s for s in ch["semis"]]
        for j in range(steps):
            pi = int((pos + j * m["pluck"]["everyBeats"] * beat) * SR); semi = tones[(j * 2) % len(tones)]; f = note(semi, m["rootHz"]) * 2 ** m["pluck"]["octave"]
            pn = min(int(m["pluck"]["decaySec"] * 5 * SR), len(L) - pi)
            if pn <= 0: continue
            v = pluck(f, pn, m["pluck"]["decaySec"], m["pluck"]["lowpassHz"]) * m["pluck"]["level"] * 0.3 * rng.uniform(0.7, 1.0); pan = 0.35 if j % 2 else -0.35
            L[pi:pi + pn] += v * (1 - pan) / 2 * 1.4; R[pi:pi + pn] += v * (1 + pan) / 2 * 1.4
        pos += chord_len; ci += 1
    L = L[:total]; R = R[:total]
    L = reverb(L, m["reverbSec"], rng, 0.35); R = reverb(R, m["reverbSec"], rng, 0.35)
    # thin the voice range: shallow valley 800 Hz-3 kHz (-5 dB) so it never fights the narration, and clear the low rumble
    def valley(x):
        sos = butter(2, [800, 3000], btype="band", fs=SR, output="sos"); return x - 0.44 * sosfilt(sos, x)
    L = hp(valley(L), 35); R = hp(valley(R), 35)
    ft = np.ones(total); fi = int(m["introFadeSec"] * SR); fo = int(m["outroFadeSec"] * SR)
    ft[:fi] = np.linspace(0, 1, fi) ** 1.5; ft[-fo:] *= np.linspace(1, 0, fo) ** 1.5
    st = np.stack([L * ft, R * ft], axis=1); st = st / (np.max(np.abs(st)) or 1) * 0.5
    wavfile.write(a.out, SR, st.astype(np.float32))
    mono = st.mean(axis=1); spec = np.abs(np.fft.rfft(mono)) ** 2; fr = np.fft.rfftfreq(len(mono), 1 / SR)
    share = lambda lo, hi: float(spec[(fr >= lo) & (fr < hi)].sum() / (spec.sum() or 1))
    stats = {"id": m["id"], "seconds": round(total / SR, 3), "bpm": m["bpm"], "rmsDb": round(float(20 * np.log10(np.sqrt(np.mean(mono ** 2)) + 1e-12)), 2), "share800to3000": round(share(800, 3000), 4), "shareBelow800": round(share(0, 800), 4), "origin": m.get("origin"), "license": m.get("license")}
    json.dump(stats, open(a.out + ".json", "w"), indent=2); print(json.dumps(stats))

if __name__ == "__main__":
    main()
