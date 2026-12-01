import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { planSound, checkSound, loadKit, speechFrames } from "../lib/sound-plan.mjs";
import { designAndVerify } from "../lib/design-draft.mjs";
import { loadPackById } from "../lib/kits.mjs";
import { elementWindows, firstFrameAtProgress } from "../../src/motion/cues.mjs";
import { runMix } from "../lib/mix.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const F = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/dan", n), "utf8"));
const kit = loadKit(path.join(ROOT, "config/sound/kit.json")), recipes = JSON.parse(fs.readFileSync(path.join(ROOT, "config/motion_recipes.json"), "utf8")).recipes;
const have = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8" }).status === 0;
const synthOk = have("python3", ["-c", "import numpy, scipy"]), ffOk = have("ffmpeg", ["-version"]);
const draft = () => designAndVerify({ script: F("script_s01_s03.json"), voice: F("voice_s01_s03.json"), timings: F("timings_s01_s03.json"), pack: loadPackById(ROOT, "pale-glass").pack, root: ROOT });

const pack = loadPackById(ROOT, "pale-glass").pack, RATE = 48000;
const manifestOf = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "mf-")); assert.equal(spawnSync("python3", [path.join(ROOT, "tools/synth_sfx.py"), "--kit", path.join(ROOT, "config/sound/kit.json"), "--out", d], { encoding: "utf8" }).status, 0); return { dir: d, manifest: JSON.parse(fs.readFileSync(path.join(d, "manifest.json"), "utf8")) }; };
const ctx = synthOk ? manifestOf() : { dir: null, manifest: undefined };

test("the sound kit is consistent: every cue names a defined sound, every profile names defined cues, levels and lengths are inside the kit's own limits", () => {
  for (const [n, c] of Object.entries(kit.cues)) { assert.ok(kit.sfx[c.sfx], `cue ${n} names unknown sound ${c.sfx}`); for (const [, id] of c.bySeconds ?? []) assert.ok(kit.sfx[id], `cue ${n}: size ${id} is not a defined sound`); assert.ok(c.relDb <= kit.limits.maxRelDb, `cue ${n}: ${c.relDb} dB above the kit's own ceiling`); assert.ok(c.reason.length >= 3 && Number.isInteger(c.priority), `cue ${n} needs a reason and a priority`); }
  for (const [p, l] of Object.entries(kit.profiles)) for (const n of l) assert.ok(kit.cues[n], `profile ${p} names unknown cue ${n}`);
  assert.ok(kit.profiles[kit.profile], "the default profile exists"); assert.ok(kit.profiles.minimal.length < kit.profiles.balanced.length && kit.profiles.balanced.length < kit.profiles.rich.length);
  assert.ok(kit.levels.musicDuckedDb <= -12 && kit.levels.musicDuckedDb >= -25 && kit.levels.musicGapDb > kit.levels.musicDuckedDb, "music sits 12-25 dB under the narration and lifts between sentences");
  for (const [id, s] of Object.entries(kit.sfx)) assert.ok(s.durSec <= kit.limits.maxSfxSec, `${id} is longer than ${kit.limits.maxSfxSec} s`);
  for (const [id, s] of Object.entries(kit.sfx)) if (s.tuned) assert.ok(s.variants <= kit.tuning.scaleSemis.length, `${id}: more variants than scale degrees`);
});

test("sound plan from the real Dan plan: cue frames equal the picture's own animation frames, hits land on the exact sample, limits hold, profiles nest", { skip: !synthOk }, () => {
  const r = draft(), voice = F("voice_s01_s03.json"), timings = F("timings_s01_s03.json"), manifest = ctx.manifest, run = (profile) => planSound({ plan: r.plan, kit, pack, manifest, profile, fps: 30, voice, timings });
  const { sound, report } = run("balanced"); assert.ok(sound.events.length >= 15, `too sparse: ${sound.events.length}`);
  assert.deepEqual(checkSound({ sound, kit, manifest, fps: 30 }), []);
  assert.ok(sound.events.every((e) => e.reason.length > 3 && e.gainDb <= kit.limits.maxRelDb));
  for (const e of sound.events) assert.equal(e.sample, Math.max(0, e.targetSample - Math.round(e.alignSec * RATE)), "start = target sample minus the sound's own hit moment");
  for (const e of sound.events) assert.equal(e.targetSample, Math.round((e.targetFrame * RATE) / 30), "the hit is on a frame boundary");
  // independent cross-check: the key-figure landing is at the first frame the count reaches 98.5 %
  const lands = sound.events.filter((e) => e.cue === "count_land"); assert.ok(lands.length >= 2);
  for (const e of lands) { const beat = r.plan.scenes.flatMap((s) => s.beats).find((b) => e.reason.includes(b.id)), w = elementWindows(pack, beat, 30).find((x) => x.kind === "count"); assert.equal(e.targetFrame, Math.ceil(firstFrameAtProgress(pack, w.ease, w.start, w.end, 0.985) - 1e-9)); }
  const names = (p) => new Set(run(p).sound.events.map((e) => e.cue)); assert.ok([...names("minimal")].every((n) => kit.profiles.minimal.includes(n)));
  assert.ok(run("minimal").sound.events.length < sound.events.length && sound.events.length < run("rich").sound.events.length, "minimal < balanced < rich");
  assert.ok(sound.events.some((e) => /lowered under speech/.test(e.reason)), "speech timings are used");
  assert.deepEqual(report.unknown, []);
  assert.deepEqual(run("balanced").sound, sound, "same plan and kit give the same sound plan");
  const ticks = sound.events.filter((e) => e.cue === "count_tick"); if (ticks.length > 3) { const d = ticks.slice(0, 3).map((e) => Number(e.sfx.split("_")[1])); assert.ok(d[0] < d[1] || d[1] < d[2], "counter ticks rise in pitch"); }
});

test("a transition whoosh peaks inside the transition, before the cut completes; a burst of items is thinned to the per-second limit", { skip: !synthOk }, () => {
  const mk = (events, tr, content) => ({ scenes: [{ id: "S01", beats: [{ id: "S01B1", startFrame: 0, endFrame: 300, events, content }, { id: "S01B2", startFrame: 300, endFrame: 400, events: [], transitionIn: tr }] }] });
  const t = planSound({ plan: mk([], { type: "clean_wipe", startFrame: 300, endFrame: 330 }), kit, pack, manifest: ctx.manifest, fps: 30 }).sound.events[0];
  assert.equal(t.pool, "whoosh"); assert.ok(t.targetFrame < 330 && t.targetFrame >= 315, `whoosh peak at frame ${t.targetFrame}`);
  const f = ctx.manifest.files.find((x) => x.id === t.sfx); assert.equal(t.sample + Math.round(f.peakSec * RATE), t.targetSample, "the whoosh's energy peak sits on the target sample");
  const items = Array.from({ length: 8 }, (_, i) => ({ id: `e${i}`, recipe: "checklist_build", role: "primary", startFrame: 80 + i * 2, endFrame: 100 + i * 2, params: { item: i }, ease: "ease-out" }));
  const rep = planSound({ plan: mk(items, undefined, { items: items.map((_, i) => `item ${i}`) }), kit, pack, manifest: ctx.manifest, fps: 30 });
  assert.ok(rep.sound.events.length <= kit.limits.maxPerSec, `${rep.sound.events.length} sounds`); assert.ok(rep.report.dropped.length >= 4);
});

test("a recipe with no animation window makes no sound and no error", { skip: !synthOk }, () => {
  const plan = { scenes: [{ id: "S01", beats: [{ id: "S01B1", startFrame: 0, endFrame: 100, events: [{ id: "e", recipe: "brand_new_effect", role: "primary", startFrame: 10, endFrame: 30 }] }] }] };
  assert.equal(planSound({ plan, kit, pack, manifest: ctx.manifest, fps: 30 }).sound.events.length, 0);
});

test("speech spans merge short gaps", () => {
  const plan = { scenes: [{ id: "S01", beats: [] }] }, voice = { scenes: [{ sceneId: "S01", startMs: 0 }] };
  const sp = speechFrames({ plan, voice, timings: [{ sceneId: "S01", words: [{ startSec: 0, endSec: 1 }, { startSec: 1.1, endSec: 2 }, { startSec: 3, endSec: 4 }] }], fps: 30 });
  assert.deepEqual(sp, [[0, 60], [90, 120]]);
});

test("end to end: synthesise the kit, plan sound for the Dan plan, mix with narration into one loudness-normalised file", { skip: !(synthOk && ffOk) }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snd-")), sfx = path.join(dir, "sfx");
  let r = spawnSync("python3", [path.join(ROOT, "tools/synth_sfx.py"), "--kit", path.join(ROOT, "config/sound/kit.json"), "--out", sfx], { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(sfx, "manifest.json"), "utf8")); assert.ok(manifest.files.every((f) => f.origin && f.license && f.sha256));
  const plan = draft().plan, voice = F("voice_s01_s03.json"), { sound } = planSound({ plan, kit, pack, manifest, fps: 30, voice, timings: F("timings_s01_s03.json") });
  assert.deepEqual(checkSound({ sound, kit, manifest, fps: 30 }), []);
  const vd = path.join(dir, "voice"); fs.mkdirSync(vd); const tl = { scenes: [] };
  for (const s of voice.scenes.slice(0, 3)) { const f = `${s.sceneId}.wav`; spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000", "-t", String(Math.min(8, s.durationMs / 1000)), path.join(vd, f)]); tl.scenes.push({ sceneId: s.sceneId, file: f, startMs: s.startMs, durationMs: Math.min(8000, s.durationMs) }); }
  const frames = 30 * 30, out = path.join(dir, "mix.wav"), ev = sound.events.filter((e) => e.frame < frames);
  runMix({ voice: tl, voiceDir: vd, sound: { ...sound, events: ev }, sfxDir: sfx, fps: 30, totalFrames: frames, outFile: out });
  const pr = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out], { encoding: "utf8" });
  assert.ok(Math.abs(Number(pr.stdout) - 30) < 0.05, `mix is 30 s (got ${pr.stdout})`);
  const lv = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", out, "-af", "ebur128=peak=true", "-f", "null", "-"], { encoding: "utf8" }).stderr, lufs = Number(/I:\s+(-?[\d.]+) LUFS/g.exec(lv.slice(lv.lastIndexOf("Summary")))?.[1]);
  assert.ok(Math.abs(lufs - -16) < 1.5, `loudness ${lufs} near -16 LUFS`);
});

import { speechSpansSec, duckEnvelope } from "../lib/duck.mjs";
import { runStemMix, measure } from "../lib/stem-mix.mjs";

test("ducking follows the real word timings: down before the first word, held after the last, bridged across short gaps, lifted at real pauses", () => {
  const voice = { scenes: [{ sceneId: "S01", startMs: 1000, durationMs: 20000 }] }, words = [[0, 0.4], [0.5, 0.9], [1.0, 1.5], [5, 5.4]].map(([a, b]) => ({ startSec: a, endSec: b }));
  const spans = speechSpansSec({ voice, timings: [{ sceneId: "S01", words }], mergeGapSec: 0.6 });
  assert.deepEqual(spans.map((s) => s.map((x) => Number(x.toFixed(2)))), [[1, 2.5], [6, 6.4]], "words 0.1 s apart are one phrase; a 3.5 s pause is not");
  const env = duckEnvelope({ spans, durationSec: 10, depthDb: 6, attackSec: 0.15, holdSec: 0.35, releaseSec: 0.6, rate: 1000 }), db = (t) => 20 * Math.log10(env[Math.round(t * 1000)]);
  assert.ok(db(0.5) > -0.3, "music up before the narrator starts"); assert.ok(db(1.0) < -2.5, "already down when the first word starts");
  assert.ok(db(2) < -5.5, "fully ducked mid-phrase"); assert.ok(db(2.7) < -4, "held a moment after the phrase ends");
  assert.ok(db(4.5) > -0.5, "lifted again in a long pause"); assert.ok(db(6.2) < -5, "ducked again for the next phrase");
  assert.ok(Math.max(...env) <= 1.0001, "never louder than the gap level");
});

test("stem mix end to end: narration, quiet sounds and a generated music bed -> separate stems, one master at the target loudness, ducked by the real timings", { skip: !(synthOk && ffOk), timeout: 120000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stem-")), sfx = path.join(dir, "sfx"), vd = path.join(dir, "voice"), out = path.join(dir, "out"); fs.mkdirSync(vd);
  assert.equal(spawnSync("python3", [path.join(ROOT, "tools/synth_sfx.py"), "--kit", path.join(ROOT, "config/sound/kit.json"), "--out", sfx], { encoding: "utf8" }).status, 0);
  const music = path.join(dir, "music.wav"); assert.equal(spawnSync("python3", [path.join(ROOT, "tools/synth_music.py"), "--music", path.join(ROOT, "config/sound/music.json"), "--seconds", "24", "--out", music], { encoding: "utf8" }).status, 0);
  // stand-in narration: a tone that speaks for 2.5 s then pauses 2.5 s, for 24 s
  spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `aevalsrc=exprs='lt(mod(t,5),2.5)*(0.14*sin(2*PI*170*t)*(0.15+0.85*lt(mod(t,3),2))+0.45*lt(mod(t,0.37),0.004)*sin(2*PI*900*t))':s=48000`, "-t", "24", path.join(vd, "S01.wav")]);   // speech-like: low body with sharp peaks, 2.5 s on / 2.5 s off
  const words = []; for (let k = 0; k < 5; k++) for (let j = 0; j < 5; j++) words.push({ startSec: k * 5 + j * 0.5, endSec: k * 5 + j * 0.5 + 0.45 });
  const voice = { scenes: [{ sceneId: "S01", file: "S01.wav", startMs: 0, durationMs: 24000 }] }, manifest = JSON.parse(fs.readFileSync(path.join(sfx, "manifest.json"), "utf8"));
  const sound = { events: [{ frame: 100, sample: 160000, sfx: "land_1", pool: "land", gainDb: -9, reason: "key figure lands" }, { frame: 400, sample: 640000 - 16000, sfx: "whoosh_1", pool: "whoosh", gainDb: -10, reason: "scene transition" }] };
  const rep = runStemMix({ voice, voiceDir: vd, timings: [{ sceneId: "S01", words }], sound, sfxDir: sfx, sfxManifest: manifest, kit, musicFile: music, fps: 30, totalFrames: 24 * 30, outDir: out });
  for (const f of ["voice", "sfx", "music", "mix", "phone", "mix_effects_louder", "ab_check"]) assert.ok(fs.statSync(path.join(out, `${f}.m4a`)).size > 5000, `${f}.m4a written`);
  assert.ok(Math.abs(rep.master.lufs - -16) < 0.7, `master ${rep.master.lufs} LUFS near -16`); assert.ok(rep.master.truePeakDb <= -1.0, `true peak ${rep.master.truePeakDb}`);
  assert.ok(rep.stems.sfx.lufs < rep.stems.voice.lufs - 6, `effects ${rep.stems.sfx.lufs} are below narration ${rep.stems.voice.lufs}`);
  assert.ok(rep.audibility.sfxPeakBelowNarrationPeakDb >= 5 && rep.audibility.sfxPeakBelowNarrationPeakDb <= 20, `effects are audible but not competing: ${rep.audibility.sfxPeakBelowNarrationPeakDb} dB under the narration peaks`);
  assert.ok(rep.stems.music.lufs < rep.stems.voice.lufs - 8, "music below narration");
  const dd = rep.music.measured.depthDb; assert.ok(dd > 3.5 && dd < 8.5, `music lifts about ${kit.levels.musicGapDb - kit.levels.musicDuckedDb} dB between phrases (measured ${dd})`);
  assert.equal(rep.events.length, 2); if (process.env.SHOW_REPORT) console.log(JSON.stringify(rep.events)); for (const x of rep.events) assert.ok(x.effectToMaskerDb > -9 && (x.effectToMaskerDb <= 6 || x.limitedBy === "floor"), `${x.sfx}: ${x.effectToMaskerDb} dB vs the local mix`);
  assert.equal(rep.alignment.off, 0, JSON.stringify(rep.alignment)); assert.equal(rep.alignment.checked, 2); assert.ok(rep.alignment.maxDeviationSamples <= kit.limits.alignToleranceSamples, `hits within ${rep.alignment.maxDeviationSamples} samples of their frame`);
  assert.deepEqual(rep.warnings, []);
  if (process.env.SHOW_REPORT) console.log(JSON.stringify({ events: rep.events, aud: rep.audibility, master: rep.master, stems: rep.stems, music: { ...rep.music, spansSec: undefined }, voiceLufs: rep.voiceLufs, G: rep.gainToTargetDb }));
  const last = measure(path.join(out, "music.m4a")); assert.ok(last.lufs != null);
});

test("ffx sound-preview: one job file in, stems + master + phone version + report + timeline out; unsafe or missing paths are refused before any work", { skip: !(synthOk && ffOk), timeout: 300000 }, () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "prev-")), run = (job, out) => spawnSync("node", [path.join(ROOT, "bin/ffx.mjs"), "sound-preview", "--job", job, "--out", out, "--root", repo], { encoding: "utf8" });
  const w = (p, o) => { fs.mkdirSync(path.dirname(path.join(repo, p)), { recursive: true }); fs.writeFileSync(path.join(repo, p), typeof o === "string" ? o : JSON.stringify(o)); };
  const voice = F("voice_s01_s03.json"), timings = F("timings_s01_s03.json"), scenes = voice.scenes.map((s) => ({ ...s, file: `${s.sceneId}.wav` }));
  w("run/plan.json", draft().plan); w("run/voice.json", { ...voice, scenes }); w("run/timings.json", timings); fs.mkdirSync(path.join(repo, "run/voice"), { recursive: true });
  for (const s of scenes) spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `aevalsrc=exprs='0.14*sin(2*PI*170*t)*(0.15+0.85*lt(mod(t,3),2))+0.45*lt(mod(t,0.37),0.004)*sin(2*PI*900*t)*lt(mod(t,3),2)':s=48000`, "-t", String(s.durationMs / 1000), path.join(repo, "run/voice", s.file)]);   // speech-like: low steady body with sharp peaks (crest factor ~15 dB, like real speech)
  w("jobs/sound/ok.json", { schema_version: "1.0", plan: "run/plan.json", voice: "run/voice.json", voiceDir: "run/voice", timings: "run/timings.json" });
  w("jobs/sound/bad.json", { schema_version: "1.0", plan: "../etc/passwd", voice: "run/voice.json", voiceDir: "run/voice" });
  w("jobs/sound/missing.json", { schema_version: "1.0", plan: "run/none.json", voice: "run/voice.json", voiceDir: "run/voice" });
  const bad = run(path.join(repo, "jobs/sound/bad.json"), path.join(repo, "o1")), miss = run(path.join(repo, "jobs/sound/missing.json"), path.join(repo, "o2"));
  assert.notEqual(bad.status, 0); assert.match(bad.stderr, /safe repo-relative/); assert.notEqual(miss.status, 0); assert.match(miss.stderr, /does not exist/); assert.ok(!fs.existsSync(path.join(repo, "o1")));
  const out = path.join(repo, "out"), r = run(path.join(repo, "jobs/sound/ok.json"), out); assert.ok([0, 3].includes(r.status), r.stderr + r.stdout);   // 3 = mix warnings (the stand-in voice is synthetic, so level warnings are allowed here; alignment is checked below)
  for (const f of ["mix.m4a", "voice.m4a", "sfx.m4a", "music.m4a", "phone.m4a", "mix_effects_louder.m4a", "ab_check.m4a", "report.json", "timeline.html", "sound_plan.json"]) assert.ok(fs.existsSync(path.join(out, f)), `${f} written`);
  const rep = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8")); assert.ok(Math.abs(rep.mix.master.lufs - -16) < 0.7); assert.ok(rep.soundsPerMinute <= 24); assert.ok(rep.spec.sfxLongestSec <= kit.limits.maxSfxSec); assert.ok(rep.spec.sfxShare2to5kHzMax < 0.15, "hit sounds keep out of the consonant band"); assert.equal(rep.mix.alignment.off, 0, "every sound sits on its frame");
  assert.match(fs.readFileSync(path.join(out, "timeline.html"), "utf8"), /Sound timeline/);
  assert.ok(!fs.existsSync(path.join(out, "_work")), "intermediates are removed");
});
