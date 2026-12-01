// Music ducking from the narrator's real word timings (not a side-chain approximation).
// The envelope is computed in dB with one-pole smoothing: fast attack when speech starts, a hold after it ends, a slow release, and gaps shorter than
// `mergeGapSec` are bridged so the music only lifts at real pauses (no pumping between words).
import fs from "node:fs";

/** Speech spans in seconds on the mix timeline. voice.scenes[].startMs places each scene; timings[].words[] are relative to their scene. Words without timings fall back to the whole scene. */
export function speechSpansSec({ voice, timings, mergeGapSec = 0.6 }) {
  const spans = [], by = new Map((timings ?? []).map((t) => [t.sceneId, t])); let cursorMs = 0;
  for (const sc of voice.scenes) {
    const start = Number.isFinite(sc.startMs) ? sc.startMs : cursorMs; cursorMs = start + sc.durationMs;
    const words = by.get(sc.sceneId)?.words;
    if (words?.length) for (const w of words) spans.push([start / 1000 + w.startSec, start / 1000 + w.endSec]); else spans.push([start / 1000, (start + sc.durationMs) / 1000]);
  }
  spans.sort((a, b) => a[0] - b[0]); const merged = [];
  for (const s of spans) { const l = merged[merged.length - 1]; if (l && s[0] - l[1] <= mergeGapSec) l[1] = Math.max(l[1], s[1]); else merged.push([...s]); }
  return merged;
}

/** Linear gain envelope at `rate` Hz: 1.0 between sentences, 10^(-depthDb/20) while the narrator speaks. */
export function duckEnvelope({ spans, durationSec, depthDb, attackSec = 0.15, holdSec = 0.35, releaseSec = 0.6, rate = 1000 }) {
  const n = Math.ceil(durationSec * rate), env = new Float32Array(n), aA = 1 - Math.exp(-1 / (attackSec * rate)), aR = 1 - Math.exp(-1 / (releaseSec * rate));
  let si = 0, cur = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate; while (si < spans.length && spans[si][1] + holdSec < t) si++;
    const target = si < spans.length && t >= spans[si][0] - attackSec ? -depthDb : 0;   // start ducking one attack time before the first word, so the music is already down when it begins
    cur += (target - cur) * (target < cur ? aA : aR);
    env[i] = 10 ** (cur / 20);
  }
  return env;
}

/** Mono 32-bit float WAV (control signal for ffmpeg's amultiply). */
export function writeFloatWav(file, samples, rate) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength), h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(3, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(32, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}
