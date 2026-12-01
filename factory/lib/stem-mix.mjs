// Stem mixer: narration, sound effects and music are built as SEPARATE stems, levelled relative to the narrator's measured loudness,
// summed, brought to the loudness target with one linear gain (no dynamic loudnorm), peak-limited, and written as stems + master + a phone-speaker check version.
// Needs ffmpeg only. Every number it used is returned, so a report can show it.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { speechSpansSec, duckEnvelope, writeFloatWav } from "./duck.mjs";
import { voiceTimeline, frameToSamples } from "./mix.mjs";
import { readWav, findLag } from "./wav.mjs";

const NORM = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";
const WAV = ["-c:a", "pcm_s24le", "-ar", "48000"];

function ff(args, what) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`ffmpeg ${what} failed: ${(r.stderr || "").trim().slice(-600)}`);
}

/** Integrated loudness (LUFS), loudness range and true peak of a file. */
export function measure(file) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }), t = r.stderr || "", s = t.slice(t.lastIndexOf("Summary:"));
  const num = (re) => { const m = re.exec(s); return m ? Number(m[1]) : null; };
  const I = num(/\n\s*I:\s+(-?[\d.]+|-inf)\s+LUFS/), LRA = num(/LRA:\s+(-?[\d.]+)\s+LU/), TP = num(/Peak:\s+(-?[\d.]+|-inf)\s+dBFS/);
  return { lufs: I, lra: LRA, truePeakDb: TP };
}
/** Mean level (dB) of a file between two times inside a frequency band. */
const bandDb = (file, a, b, lo, hi) => { const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-ss", String(Math.max(0, a)), "-t", String(Math.max(0.05, b - a)), "-i", file, "-af", `highpass=f=${lo},lowpass=f=${hi},volumedetect`, "-f", "null", "-"], { encoding: "utf8" }); const x = /mean_volume:\s+(-?[\d.]+)\s+dB/.exec(r.stderr || ""); return x ? Number(x[1]) : -91; };
const powSum = (...d) => 10 * Math.log10(d.reduce((s, x) => s + 10 ** (x / 10), 0));
const meanDb = (file, a, b) => { const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-ss", String(a), "-t", String(b - a), "-i", file, "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" }); const m = /mean_volume:\s+(-?[\d.]+)\s+dB/.exec(r.stderr || ""); return m ? Number(m[1]) : null; };

/**
 * @param o.voice, o.voiceDir   voice manifest and its folder
 * @param o.timings             word timings (for ducking)
 * @param o.sound               sound_plan (event gains are dB relative to the narration)
 * @param o.sfxDir, o.sfxManifest  rendered sounds and their manifest (rmsDb per file)
 * @param o.kit                 sound kit (levels, ducking)
 * @param o.musicFile           music bed (generated or licensed); optional
 * @param o.fps, o.totalFrames  length of the video
 * @param o.outDir              writes voice/sfx/music/mix/phone .m4a here; o.workDir for intermediates
 */
export function runStemMix(o) {
  const { voice, voiceDir, timings, sound, sfxDir, sfxManifest, kit, musicFile, fps, totalFrames, outDir, targetLufs = -16, truePeakDbfs = -1.5 } = o;
  const workDir = o.workDir ?? path.join(outDir, "_work"), dur = totalFrames / fps, durS = dur.toFixed(6), rep = { warnings: [] };
  fs.mkdirSync(outDir, { recursive: true }); fs.mkdirSync(workDir, { recursive: true });
  const W = (n) => path.join(workDir, n);

  // 1. narration stem: scenes on their exact timeline, rumble below 90 Hz removed
  { const tl = voiceTimeline(voice), args = [], ch = [];
    tl.forEach((t, i) => { const f = path.resolve(voiceDir, t.file); if (!fs.existsSync(f)) throw new Error(`mix input missing: ${f}`); args.push("-i", f); ch.push(`[${i}:a]${NORM},adelay=${t.startSamples}S:all=1[v${i}]`); });
    ch.push(`${tl.map((_, i) => `[v${i}]`).join("")}amix=inputs=${tl.length}:normalize=0:duration=longest,highpass=f=90,apad=whole_dur=${durS},atrim=0:${durS},asetpts=PTS-STARTPTS[o]`);
    ff([...args, "-filter_complex", ch.join(";"), "-map", "[o]", ...WAV, W("voice.wav")], "voice stem"); }
  const v = measure(W("voice.wav")); rep.voiceLufs = v.lufs; if (v.lufs == null || v.lufs < -50) throw new Error("narration is silent or unmeasurable");

  // 2b. music stem (built before the effects so each effect can be fitted to it): level set from the track's own loudness, voice range carved, ducked by the real word timings, faded at the end
  const stems = ["voice", "sfx"];
  if (musicFile) {
    const mm = measure(musicFile); if (mm.lufs == null || mm.lufs < -60) throw new Error("music file is silent or unmeasurable");
    const lv = kit.levels, depth = lv.musicGapDb - lv.musicDuckedDb, gain = v.lufs + lv.musicGapDb - mm.lufs, spans = speechSpansSec({ voice, timings, mergeGapSec: kit.ducking.mergeGapSec });
    const env = duckEnvelope({ spans, durationSec: dur, depthDb: depth, attackSec: kit.ducking.attackSec, holdSec: kit.ducking.holdSec, releaseSec: kit.ducking.releaseSec, rate: 1000 }); writeFloatWav(W("env.wav"), env, 1000);
    const fo = Math.min(4, dur / 4), ch = [
      `[0:a]${NORM},equalizer=f=1700:width_type=h:w=2200:g=-3,aloop=loop=-1:size=2147483647,atrim=0:${durS},asetpts=PTS-STARTPTS,volume=${gain.toFixed(2)}dB[m]`,
      `[1:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${durS}[e]`,
      `[m][e]amultiply,afade=t=in:d=2,afade=t=out:st=${(dur - fo).toFixed(3)}:d=${fo.toFixed(3)},apad=whole_dur=${durS},atrim=0:${durS}[o]`];
    ff(["-i", musicFile, "-i", W("env.wav"), "-filter_complex", ch.join(";"), "-map", "[o]", ...WAV, W("music.wav")], "music stem");
    stems.push("music"); rep.music = { file: path.basename(musicFile), lufs: mm.lufs, gainDb: Number(gain.toFixed(2)), gapDb: lv.musicGapDb, duckedDb: lv.musicDuckedDb, depthDb: depth, spans: spans.length, spansSec: spans };
  }

  // 2. effects stem. Each sound is FITTED to the narration+music playing under it, in the sound's own frequency band (so it is heard whether it lands on speech or in a pause),
  //    but never louder than its ceiling vs the narration (kit map relDb) and never quieter than the floor (kit levels.sfxMinRelDb).
  const rms = new Map((sfxManifest?.files ?? []).map((f) => [f.id, f])), events = [...(sound?.events ?? [])].filter((e) => e.frame < totalFrames).sort((a, b) => (a.sample ?? a.frame) - (b.sample ?? b.frame)); rep.events = [];
  if (events.length) { const args = [], ch = [], lv = kit.levels;
    events.forEach((e, i) => { const id = e.sfx.replace(/\.wav$/, ""), f = path.resolve(sfxDir, /\.[a-z0-9]{2,4}$/i.test(e.sfx) ? e.sfx : `${e.sfx}.wav`); if (!fs.existsSync(f)) throw new Error(`mix input missing: ${f}`); args.push("-i", f);
      const meta = rms.get(id), r = meta?.rmsDb; if (r == null) rep.warnings.push(`no level data for ${e.sfx}; using -15 dB`);
      const base = id.replace(/_\d+$/, ""), band = kit.sfx?.[base]?.band ?? meta?.band ?? [200, 5000], t0 = (e.sample ?? frameToSamples(e.frame, fps)) / 48000, d = meta?.durSec ?? 0.4;
      const sfxBand = meta ? bandDb(f, 0, d, band[0], band[1]) : -30, vB = bandDb(W("voice.wav"), t0, t0 + d, band[0], band[1]), mB = musicFile ? bandDb(W("music.wav"), t0, t0 + d, band[0], band[1]) : -91, masker = powSum(vB, mB);
      const capAbs = v.lufs + e.gainDb + (lv.sfxMasterDb ?? 0) - (r ?? -15), floorAbs = v.lufs + (lv.sfxMinRelDb ?? -26) + (lv.sfxMasterDb ?? 0) - (r ?? -15), fitAbs = masker + (lv.sfxToMaskerDb ?? 0) + (lv.sfxMasterDb ?? 0) - sfxBand;
      const overAbs = masker + (lv.sfxMaxOverMaskerDb ?? 99) - sfxBand, hiAbs = Math.max(floorAbs, Math.min(capAbs, overAbs));   // never louder than its ceiling, nor more than sfxMaxOverMaskerDb above what is playing under it (a pause needs no shout), never under the floor
      const g = Math.min(hiAbs, Math.max(floorAbs, fitAbs)), how = fitAbs > hiAbs ? (hiAbs === capAbs ? "ceiling" : "over-masker cap") : fitAbs < floorAbs ? "floor" : "fitted";
      rep.events.push({ frame: e.frame, sample: e.sample ?? null, cue: e.cue ?? null, sec: Number(t0.toFixed(2)), sfx: e.sfx, bandHz: band, maskerBandDb: Number(masker.toFixed(1)), effectBandDb: Number((sfxBand + g).toFixed(1)), effectToMaskerDb: Number((sfxBand + g - masker).toFixed(1)), gainDb: Number(g.toFixed(1)), limitedBy: how });
      ch.push(`[${i}:a]${NORM},volume=${g.toFixed(2)}dB,adelay=${e.sample ?? frameToSamples(e.frame, fps)}S:all=1[s${i}]`); });
    ch.push(`${events.map((_, i) => `[s${i}]`).join("")}amix=inputs=${events.length}:normalize=0:duration=longest,apad=whole_dur=${durS},atrim=0:${durS},asetpts=PTS-STARTPTS[o]`);
    ff([...args, "-filter_complex", ch.join(";"), "-map", "[o]", ...WAV, W("sfx.wav")], "sfx stem");
  } else ff(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", durS, ...WAV, W("sfx.wav")], "empty sfx stem");

  // 2c. alignment audit: read the rendered effects stem back and check, for every sound, that its waveform starts exactly at the sample the plan asked for (cross-correlation against the sound's own file)
  if (events.length && events.every((e) => e.sample != null)) { const wav = readWav(W("sfx.wav")), tol = kit.limits?.alignToleranceSamples ?? 96, rows = [], refs = new Map();
    for (const e of events) { const id = e.sfx.replace(/\.wav$/, ""), m = rms.get(id); if (!m) continue; const len = Math.round(m.durSec * 48000);
      if (events.some((x) => x !== e && x.sample < e.sample + len && x.sample + Math.round((rms.get(x.sfx.replace(/\.wav$/, ""))?.durSec ?? 0.4) * 48000) > e.sample - 480)) { rows.push({ sfx: e.sfx, sample: e.sample, status: "overlapped" }); continue; }
      if (!refs.has(id)) refs.set(id, readWav(path.resolve(sfxDir, `${id}.wav`)).samples);
      const lag = findLag(wav.samples, refs.get(id), e.sample); rows.push({ sfx: e.sfx, sample: e.sample, hitSample: e.sample + Math.round((m.align === "peak" ? m.peakSec : m.onsetSec ?? 0) * 48000), deviationSamples: lag, status: Math.abs(lag) <= tol ? "ok" : "off" }); }
    const checked = rows.filter((r) => r.status !== "overlapped"), off = rows.filter((r) => r.status === "off");
    rep.alignment = { toleranceSamples: tol, checked: checked.length, overlappedSkipped: rows.length - checked.length, maxDeviationSamples: checked.length ? Math.max(...checked.map((r) => Math.abs(r.deviationSamples))) : 0, off: off.length, rows: rows.slice(0, 40) };
    if (off.length) rep.warnings.push(`${off.length} of ${checked.length} sounds are more than ${tol} samples (${(tol / 48).toFixed(1)} ms) from their frame (first: ${off[0].sfx} at sample ${off[0].sample})`); }

  // 4. sum, one linear gain to the target, peak limit
  const sum = (extra) => { const a = stems.flatMap((s) => ["-i", W(`${s}.wav`)]); ff([...a, "-filter_complex", `${stems.map((_, i) => `[${i}:a]`).join("")}amix=inputs=${stems.length}:normalize=0:duration=longest${extra}[o]`, "-map", "[o]", ...WAV, W("sum.wav")], "sum"); };
  sum(""); const s0 = measure(W("sum.wav")), G = targetLufs - s0.lufs, limit = (10 ** ((truePeakDbfs - 0.5) / 20)).toFixed(4);
  rep.gainToTargetDb = Number(G.toFixed(2));
  const enc = (name, wav, extra = "") => ff(["-i", wav, "-af", `volume=${G.toFixed(3)}dB,alimiter=limit=${limit}:level=disabled${extra}`, "-c:a", "aac", "-b:a", "256k", "-ar", "48000", path.join(outDir, name)], name);
  for (const s of stems) enc(`${s}.m4a`, W(`${s}.wav`));
  sum(`,volume=${G.toFixed(3)}dB,alimiter=limit=${limit}:level=disabled`);
  ff(["-i", W("sum.wav"), "-c:a", "aac", "-b:a", "256k", "-ar", "48000", path.join(outDir, "mix.m4a")], "mix");
  // A/B listening aid: for every sound, 4 s of the mix WITH it, a short pause, then the same 4 s WITHOUT it, so you know exactly where to listen and what to listen for.
  if (events.length) { const nos = ["voice", ...(stems.includes("music") ? ["music"] : [])], a = nos.flatMap((s) => ["-i", W(`${s}.wav`)]);
    ff([...a, "-filter_complex", `${nos.map((_, i) => `[${i}:a]`).join("")}amix=inputs=${nos.length}:normalize=0:duration=longest,volume=${G.toFixed(3)}dB,alimiter=limit=${limit}:level=disabled[o]`, "-map", "[o]", ...WAV, W("nosfx.wav")], "mix without effects");
    const ev = events.slice(0, 12), ch = [], seg = [];
    ev.forEach((e, i) => { const t = e.frame / fps, s = Math.max(0, t - 2), d = Math.min(4, dur - s);
      ch.push(`[0:a]atrim=${s.toFixed(3)}:${(s + d).toFixed(3)},asetpts=PTS-STARTPTS,apad=pad_dur=0.7[a${i}]`, `[1:a]atrim=${s.toFixed(3)}:${(s + d).toFixed(3)},asetpts=PTS-STARTPTS,apad=pad_dur=1.6[b${i}]`); seg.push(`[a${i}]`, `[b${i}]`); });
    ch.push(`${seg.join("")}concat=n=${seg.length}:v=0:a=1[o]`);
    ff(["-i", W("sum.wav"), "-i", W("nosfx.wav"), "-filter_complex", ch.join(";"), "-map", "[o]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", path.join(outDir, "ab_check.m4a")], "A/B check");
    rep.abCheck = { file: "ab_check.m4a", order: "for each sound: 4 s WITH the effect, pause, the same 4 s WITHOUT it, longer pause", sounds: ev.map((e, i) => ({ n: i + 1, atSec: Number((e.frame / fps).toFixed(2)), sfx: e.sfx })) }; }
  // listening aid: the same mix with the effects 9 dB louder. If these are audible there but not in mix.m4a, the effects exist and only need a higher level (levels.sfxMasterDb).
  { const a = stems.flatMap((s) => ["-i", W(`${s}.wav`)]), w = stems.map((s) => (s === "sfx" ? "2.8" : "1")).join(" ");
    ff([...a, "-filter_complex", `${stems.map((_, i) => `[${i}:a]`).join("")}amix=inputs=${stems.length}:normalize=0:duration=longest:weights='${w}',volume=${G.toFixed(3)}dB,alimiter=limit=${limit}:level=disabled[o]`, "-map", "[o]", "-c:a", "aac", "-b:a", "256k", "-ar", "48000", path.join(outDir, "mix_effects_louder.m4a")], "effects-louder mix"); }
  // phone-speaker check: narrow band, mono, a little compression, like a small speaker
  ff(["-i", W("sum.wav"), "-af", "highpass=f=350,lowpass=f=7500,pan=mono|c0=0.5*c0+0.5*c1,acompressor=threshold=0.25:ratio=3", "-c:a", "aac", "-b:a", "128k", path.join(outDir, "phone.m4a")], "phone");

  // 5. what actually came out (measured on the files written, not on the intentions)
  rep.master = measure(path.join(outDir, "mix.m4a")); rep.target = { lufs: targetLufs, truePeakDb: truePeakDbfs };
  rep.stems = Object.fromEntries(stems.map((s) => [s, measure(path.join(outDir, `${s}.m4a`))]));
  if (rep.music) { const sp = rep.music.spansSec, inSp = [], gap = [];
    for (let i = 0; i < sp.length && inSp.length < 5; i++) if (sp[i][1] - sp[i][0] >= 2.4) inSp.push([sp[i][0] + 1, sp[i][1] - 0.6]);
    for (let i = 1; i < sp.length && gap.length < 5; i++) if (sp[i][0] - sp[i - 1][1] >= 1.3) gap.push([sp[i - 1][1] + 0.85, sp[i][0] - 0.15]);
    const avg = (w) => { const m = w.map(([a, b]) => meanDb(W("music.wav"), a, b)).filter((x) => x != null); return m.length ? m.reduce((a, b) => a + b, 0) / m.length : null; }, d = avg(inSp), g = avg(gap);
    rep.music.measured = { duckedMeanDb: d, gapMeanDb: g, depthDb: d != null && g != null ? Number((g - d).toFixed(2)) : null, windows: { speech: inSp.length, gap: gap.length } }; }
  // audibility check: an effect that peaks more than ~20 dB under the narration's peaks cannot be heard; one within ~5 dB competes with it
  if (stems.includes("sfx") && events.length && rep.stems.voice.truePeakDb != null && rep.stems.sfx.truePeakDb != null) {
    const gap = Number((rep.stems.voice.truePeakDb - rep.stems.sfx.truePeakDb).toFixed(1)); rep.audibility = { sfxPeakBelowNarrationPeakDb: gap, okRangeDb: [5, 20] };
    if (gap > 20) rep.warnings.push(`effects peak ${gap} dB under the narration peaks: probably inaudible (raise sfxMasterDb)`); else if (gap < 5) rep.warnings.push(`effects peak only ${gap} dB under the narration peaks: they will compete with the voice (lower sfxMasterDb)`); }
  if (rep.events.length) { const snr = rep.events.map((x) => x.effectToMaskerDb).sort((a, b) => a - b), med = snr[Math.floor(snr.length / 2)];
    rep.audibility = { ...(rep.audibility ?? {}), effectToMaskerDb: { min: snr[0], median: med, max: snr[snr.length - 1] }, atCeiling: rep.events.filter((x) => x.limitedBy === "ceiling").length, atFloor: rep.events.filter((x) => x.limitedBy === "floor").length, fitted: rep.events.filter((x) => x.limitedBy === "fitted").length };
    const weak = rep.events.filter((x) => x.effectToMaskerDb < -9); if (weak.length) rep.warnings.push(`${weak.length} of ${rep.events.length} effects are more than 9 dB under what is playing in their own band, so they will be hard to hear (at ${weak.slice(0, 5).map((x) => x.sec + " s").join(", ")}); raise the ceilings in the kit map or sfxMasterDb`); }
  if (Math.abs(rep.master.lufs - targetLufs) > 0.6) rep.warnings.push(`master is ${rep.master.lufs} LUFS, target ${targetLufs}`);
  if (rep.master.truePeakDb != null && rep.master.truePeakDb > truePeakDbfs + 0.4) rep.warnings.push(`true peak ${rep.master.truePeakDb} dB is above ${truePeakDbfs} dB`);
  if (!o.keepWork) fs.rmSync(workDir, { recursive: true, force: true });
  return rep;
}
