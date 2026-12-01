// Audio-only preview: everything that decides how the video SOUNDS, without rendering a single video frame.
//   sound kit -> sfx files; music recipe -> music bed; plan -> sound plan; voice + sfx + music -> stems + master + phone check; report + timeline.
// Runs on GitHub (workflow sound-preview.yml) so what a person hears is what the render will use. Pure orchestration; all decisions live in data.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { validate } from "./schema.mjs";
import { isSafeRelPath } from "./job.mjs";
import { planSound, checkSound, loadKit } from "./sound-plan.mjs";
import { runStemMix } from "./stem-mix.mjs";
import { loadPackById } from "./kits.mjs";

const rj = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const py = (script, args) => { const r = spawnSync("python3", [script, ...args], { encoding: "utf8" }); if (r.status !== 0) throw new Error(`${path.basename(script)} failed: ${(r.stderr || r.stdout || "").trim().slice(-500)}`); return r.stdout; };

/** Problems with a preview job before anything runs (schema, safe paths, files exist). */
export function checkPreviewJob(job, { schema, root }) {
  const p = validate(schema, job); if (p.length) return p;
  for (const k of ["plan", "voice", "voiceDir", "timings", "kit", "music", "musicFile"]) if (job[k] !== undefined) {
    if (!isSafeRelPath(job[k])) p.push(`${k} must be a safe repo-relative path (got "${job[k]}")`);
    else if (!fs.existsSync(path.join(root, job[k]))) p.push(`${k}: "${job[k]}" does not exist in the repository`);
  }
  return p;
}

export function runSoundPreview({ job, root, factory, outDir, fps = 30, log = () => {} }) {
  const R = (p) => path.join(root, p), kit = loadKit(job.kit ? R(job.kit) : path.join(factory, "config/sound/kit.json"));
  const plan = rj(R(job.plan)), voice = rj(R(job.voice)), timings = job.timings ? rj(R(job.timings)) : voice.wordTimings;
  if (!timings) throw new Error("no word timings: add `timings` to the job or use a voice manifest with wordTimings");
  fs.mkdirSync(outDir, { recursive: true });
  const endMs = Math.max(...voice.scenes.map((s) => (Number.isFinite(s.startMs) ? s.startMs : 0) + s.durationMs)), totalFrames = job.totalFrames ?? Math.ceil((endMs / 1000 + 1.5) * fps), dur = totalFrames / fps;

  const sfxDir = path.join(outDir, "sfx"); log("rendering sounds"); py(path.join(factory, "tools/synth_sfx.py"), ["--kit", job.kit ? R(job.kit) : path.join(factory, "config/sound/kit.json"), "--out", sfxDir]);
  const manifest = rj(path.join(sfxDir, "manifest.json"));

  let musicFile = null, musicStats = null;
  if (job.musicFile) musicFile = R(job.musicFile);
  else if (!job.noMusic) { musicFile = path.join(outDir, "music_bed.wav"); log("generating the music bed"); py(path.join(factory, "tools/synth_music.py"), ["--music", job.music ? R(job.music) : path.join(factory, "config/sound/music.json"), "--seconds", String(Math.ceil(dur)), "--out", musicFile]); musicStats = rj(musicFile + ".json"); }

  log("planning sound"); const pack = loadPackById(factory, job.pack ?? "pale-glass").pack; const { sound, report: planReport } = planSound({ plan, kit, pack, manifest, profile: job.profile, fps, voice, timings });
  const problems = checkSound({ sound, kit, manifest, totalFrames, fps });
  fs.writeFileSync(path.join(outDir, "sound_plan.json"), JSON.stringify(sound, null, 2) + "\n");
  if (problems.length) { fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ problems, plan: planReport }, null, 2)); throw Object.assign(new Error(`sound plan problems: ${problems.join("; ")}`), { problems }); }

  log("mixing stems"); const mix = runStemMix({ voice, voiceDir: R(job.voiceDir), timings, sound, sfxDir, sfxManifest: manifest, kit, musicFile, fps, totalFrames, outDir, targetLufs: job.targetLufs ?? -16, workDir: path.join(outDir, "_work") });
  const report = { kit: kit.id, fps, totalFrames, durationSec: Number(dur.toFixed(2)), sounds: sound.events.length, soundsPerMinute: Number((sound.events.length / (dur / 60)).toFixed(2)), planner: planReport, mix, musicStats, spec: { sfxShare2to5kHzMax: Math.max(...manifest.files.filter((f) => f.align === "onset").map((f) => f.share2to5k)), airShare2to5kHzMax: Math.max(...manifest.files.filter((f) => f.align === "peak").map((f) => f.share2to5k)), sfxLongestSec: Math.max(...manifest.files.map((f) => f.durSec)) } };
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2) + "\n");
  fs.writeFileSync(path.join(outDir, "timeline.html"), timelineHtml({ report, sound, speech: mix.music?.spansSec ?? [], fps, dur }));
  return report;
}

/** One self-contained page: narrator speech, every sound (with its reason) and the ducking, on a single time axis. */
export function timelineHtml({ report, sound, speech, fps, dur }) {
  const W = 1400, X = (s) => 60 + (s / dur) * (W - 80), esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const colour = { land: "#d9534f", chime: "#2e7d32", whoosh: "#1565c0", draw: "#6a1b9a", tick: "#555", tap: "#8d6e00", count: "#999" };
  const ticks = Array.from({ length: Math.floor(dur / 30) + 1 }, (_, i) => i * 30).map((s) => `<line x1="${X(s)}" y1="20" x2="${X(s)}" y2="150" stroke="#ddd"/><text x="${X(s)}" y="14" font-size="10" fill="#666">${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}</text>`).join("");
  const sp = speech.map(([a, b]) => `<rect x="${X(a)}" y="40" width="${Math.max(1, X(b) - X(a))}" height="26" fill="#9bb7d4"/>`).join("");
  const ev = sound.events.map((e) => { const x = X(e.frame / fps); return `<g><line x1="${x}" y1="80" x2="${x}" y2="130" stroke="${colour[e.pool] ?? "#555"}" stroke-width="2"/><circle cx="${x}" cy="130" r="4" fill="${colour[e.pool] ?? "#555"}"/><title>${esc(e.sfx)} at ${(e.frame / fps).toFixed(1)} s, ${e.gainDb} dB re narration: ${esc(e.reason)}</title></g>`; }).join("");
  const m = report.mix; const row = (k, v) => `<tr><td>${k}</td><td>${v}</td></tr>`;
  return `<!doctype html><meta charset="utf-8"><title>Sound timeline</title><body style="font:14px system-ui;margin:20px;color:#222"><h2>Sound timeline: ${report.sounds} sounds in ${report.durationSec} s (${report.soundsPerMinute} per minute)</h2>
<svg width="${W}" height="160" style="background:#fafafa;border:1px solid #ddd">${ticks}<text x="4" y="58" font-size="11">narrator</text><text x="4" y="110" font-size="11">sounds</text>${sp}${ev}</svg>
<p>Blue bars: narrator speaking. Lines: sounds (red = key figure lands, green = chart finished, blue = scene change, purple = line drawn, grey = items and counters). Hover a line for its reason.</p>
<table cellpadding="4">${row("Master loudness", `${m.master.lufs} LUFS (target ${m.target.lufs}), true peak ${m.master.truePeakDb} dB (ceiling ${m.target.truePeakDb} dB)`)}${row("Narration / effects / music stems", Object.entries(m.stems).map(([k, v]) => `${k} ${v.lufs} LUFS`).join(", "))}${m.music ? row("Music", `${m.music.gapDb} dB between sentences, ${m.music.duckedDb} dB while speaking (measured lift ${m.music.measured?.depthDb ?? "n/a"} dB)`) : ""}${row("Warnings", m.warnings.length ? esc(m.warnings.join("; ")) : "none")}</table>
<p><b>Where to listen:</b> ${sound.events.map((e) => `${Math.floor(e.frame / fps / 60)}:${String(Math.floor(e.frame / fps % 60)).padStart(2, "0")}`).join(", ")}. The first sound is not at the start, so skip ahead. <code>ab_check.m4a</code> plays each spot with the effect, then without it.</p><h3>Each sound, as mixed</h3><table cellpadding="4" border="1" style="border-collapse:collapse"><tr><th>time</th><th>sound</th><th>level vs what is playing in its band</th><th>limited by</th><th>why</th></tr>${sound.events.map((e) => { const x = m.events?.find((y) => y.frame === e.frame); return `<tr><td>${(e.frame / fps).toFixed(1)} s</td><td>${esc(e.sfx)}</td><td>${x ? `${x.effectToMaskerDb > 0 ? "+" : ""}${x.effectToMaskerDb} dB` : "n/a"}</td><td>${x?.limitedBy ?? ""}</td><td>${esc(e.reason)}</td></tr>`; }).join("")}</table><p>0 dB = as loud as the narration and music playing at that moment, in the sound's own frequency band. Below about -9 dB the effect is hard to hear.</p></body>`;
}
