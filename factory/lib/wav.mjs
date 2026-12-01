// Minimal WAV reader for the files this factory writes (PCM 16/24/32-bit or float32, any channel count). Returns mono-summed float samples.
import fs from "node:fs";

export function readWav(file) {
  const b = fs.readFileSync(file);
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") throw new Error(`${file}: not a WAV file`);
  let pos = 12, fmt = null, data = null;
  while (pos + 8 <= b.length) {
    const id = b.toString("ascii", pos, pos + 4); let size = b.readUInt32LE(pos + 4); const body = pos + 8;
    if (id === "fmt ") fmt = { format: b.readUInt16LE(body), channels: b.readUInt16LE(body + 2), rate: b.readUInt32LE(body + 4), bits: b.readUInt16LE(body + 14) };
    if (id === "data") { if (body + size > b.length) size = b.length - body; data = b.subarray(body, body + size); break; }
    pos = body + size + (size & 1);
  }
  if (!fmt || !data) throw new Error(`${file}: missing fmt or data chunk`);
  const { channels: C, bits, format } = fmt, bytes = bits / 8, n = Math.floor(data.length / (bytes * C)), out = new Float32Array(n);
  const get = (o) => {
    if (format === 3 && bits === 32) return data.readFloatLE(o);
    if (bits === 16) return data.readInt16LE(o) / 32768;
    if (bits === 24) return data.readIntLE(o, 3) / 8388608;
    if (bits === 32) return data.readInt32LE(o) / 2147483648;
    throw new Error(`${file}: unsupported WAV format ${format}/${bits}`);
  };
  for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < C; c++) s += get((i * C + c) * bytes); out[i] = s / C; }
  return { rate: fmt.rate, samples: out };
}

/** Sample index of the energy peak (sliding RMS window) inside [from, to). */
export function energyPeak(samples, from, to, winSamples = 192) {
  const a = Math.max(0, from), z = Math.min(samples.length, to); let best = -1, at = a, acc = 0;
  for (let i = a; i < z; i++) {
    acc += samples[i] * samples[i]; if (i - a >= winSamples) acc -= samples[i - winSamples] ** 2;
    if (acc > best) { best = acc; at = i - Math.floor(winSamples / 2); }
  }
  return { sample: Math.max(a, at), energy: best / winSamples };
}

/** Lag (in samples, within +-maxLag) at which `ref` best matches `samples` when placed at `start`: 0 means the sound sits exactly where it was asked to. */
export function findLag(samples, ref, start, maxLag = 480, n = 2400) {
  const len = Math.min(n, ref.length); let best = -Infinity, lag = 0;
  for (let l = -maxLag; l <= maxLag; l++) {
    const o = start + l; if (o < 0 || o + len > samples.length) continue;
    let c = 0; for (let i = 0; i < len; i++) c += samples[o + i] * ref[i];
    if (c > best) { best = c; lag = l; }
  }
  return lag;
}
