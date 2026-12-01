#!/usr/bin/env node
// ffx — Finance Video Factory command line. Zero dependencies (Node >= 20).
import { motionReport } from "../../src/motion/life.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "../lib/schema.mjs";
import { createClient } from "../lib/youtube.mjs";
import { selectWinner } from "../lib/select.mjs";
import { planChunks, verifyCoverage, audioSegment } from "../lib/chunks.mjs";
import { probe, verifyProbe } from "../lib/media.mjs";
import { lintScenePlan, lintScript } from "../lib/lint.mjs";
import { runMix } from "../lib/mix.mjs";
import { planSound, checkSound, loadKit } from "../lib/sound-plan.mjs";
import { checkPreviewJob, runSoundPreview } from "../lib/sound-preview.mjs";
import { spawnSync } from "node:child_process";
import { assemble, writeChunkMeta } from "../lib/assemble.mjs";
import { qaVideo } from "../lib/qa.mjs";
import { checkJob } from "../lib/job.mjs";
import { searchVoices } from "../lib/voices.mjs";
import { localChecks, onlineChecks, liveChecks, summarize } from "../lib/doctor.mjs";
import { generateTheme, validateTheme, seedFromString, seedWithLedger } from "../lib/theme.mjs";
import { loadStylePack } from "../lib/style.mjs";
import { compilePlan } from "../lib/planner.mjs";
import { designAndVerify } from "../lib/design-draft.mjs";
import { lintPlanV2 } from "../lib/plan-v2.mjs";
import { loadRegistry, validateRegistry, coverage } from "../lib/registry.mjs";
import { loadKits, loadPackById, chooseKit, validateKit } from "../lib/kits.mjs";
import { makeRunId, newRunState, setStage, approveGate, revokeGate, isComplete, markArchived, isExpired } from "../lib/run.mjs";
import { parseVtt, parseSrt, validateTranscript } from "../lib/transcript.mjs";
import { scoreScript } from "../lib/script-quality.mjs";
import { fitScore, itemsFrom } from "../lib/fit.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const writeJson = (p, o) => { fs.mkdirSync(path.dirname(path.resolve(p)), { recursive: true }); fs.writeFileSync(p, JSON.stringify(o, null, 2) + "\n"); };
const cfg = () => readJson(path.join(ROOT, "config/pipeline.json"));

function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const k = argv[i].slice(2);
      const nxt = argv[i + 1];
      if (nxt === undefined || nxt.startsWith("--")) flags[k] = true; else { flags[k] = nxt; i++; }
    } else pos.push(argv[i]);
  }
  return { pos, flags };
}

const HELP = `ffx <command>
  doctor [--online] [--live]        capability audit (VERIFIED / FAILED / UNVERIFIED), never prints secrets
  validate <schema> <file>          validate an artifact against factory/schemas/<schema>.schema.json
  discover --out <file>             fetch recent uploads of all channels (needs YouTube key in env)
  select --in <discovery.json> --out <selection.json> [--seen state/seen_videos.json] [--now ISO]
  mark-seen --selection <file> --seen <file>   record ALL evaluated videos as seen (after the winner is approved)
  motion-check <scene_plan.json> [--kit id]   camera speed limits and "dead motion" gate (also part of lint-plan)
  kit-check        validate every style kit (pack gates, tags, no two kits identical)
  registry-check   validate the variant registry and print coverage per mode (modes under the target are reported, not failed)
  design-draft --script script.json --voice voice_manifest.json [--timings word_timings.json] [--kit id] [--overrides beats.json] [--scenes S01,S02] --out beat_design.json   draft the whole design file from the script and its verified claims, lint-checked (weak beats are listed in beat_design.report.json)
  plan-compile --script script.json --voice voice_manifest.json --design beat_design.json [--timings word_timings.json] [--scenes S01,S02] [--blocked blocked_words.json] [--kit id|auto | --style dir] --out scene_plan.json   compile script + word timing + per-beat design into a scene plan v2 (then run lint-plan)
  lint-plan <scene_plan.json> [--voice voice_manifest.json] [--script script.json] [--style dir] [--renderable]   schema + cross-checks (v1 and v2 plans; v2 = scenes > beats > typed events)
  lint-script <script.json>         schema + claim/source rules
  fit-score <script.json|analysis.json>   topic-fit: share of runtime shown by real charts/diagrams (exit 1 below the bar)
  hook-record <script.json>          append the script's hookType to state/hook_history.json (run when G2 is approved)
  script-score <script.json> [--min 85] [--legacy]   AI-tell / spoken-English / promise / freshness quality gate (exit 1 below --min or on any P0)
  plan-chunks --start N --end N [--size N]     print the chunk matrix as JSON
  verify-media <file> --frames N [--audio] [--width W --height H --fps F]
  audio-segment --start N --end N [--fps F]    exact ffmpeg -ss/-t values for a frame range
  voices --search NAME [--type T]   search the Gemini voice library (read-only; prints raw matches for a human to confirm)
  check-job <job.json> [--root D]   preflight a render job: schema, approval, safe paths, input hashes, chunk plan (never renders)
  chunk-meta --dir D --id N --start N --end N  write the hash sidecar for a rendered chunk (used by the render workflow)
  assemble --chunks D --job job.json --out D [--audio mix.wav]   verify chunks (hash + ffprobe + coverage), concat, mux audio
  mix-audio --voice voice_manifest.json --voice-dir D --sound sound_plan.json --sfx-dir D --frames N --out mix.wav [--music file]
  sfx-render --out D [--kit sound-kit.json]   synthesise the sound kit to WAV files (deterministic) + manifest.json
  sound-plan --plan plan.json --out sound_plan.json [--voice voice.json --timings t.json] [--kit k.json] [--sfx-dir D] [--pack id] [--profile minimal|balanced|rich]   sound events from the plan's event list, with checks
  sound-check --sound sound_plan.json --sfx-dir D [--kit k.json] [--frames N]   check a sound plan (reasons, gains, density, files exist)
  sound-preview --job jobs/sound/<name>.json --out D [--root repo]   AUDIO ONLY: sounds + music + stems + master + phone check + report/timeline (no video)
  qa-video <file> --frames N --out-dir D [--plan scene_plan.json] [--no-audio] [--human-reviewed]   QA on the real master + contact sheet
  run-init --channel @handle --video videoId [--title T] [--now ISO]   create one isolated run folder for a video (runs/<runId>/), with run_state.json
  run-set-stage <runDir> <stage> <status> [--note T]   record a stage's status in that run's run_state.json (PENDING/IN_PROGRESS/VERIFIED/FAILED/UNVERIFIED/NEEDS_HUMAN)
  theme --seed-string "topic|episode" [--recent recent_seeds.json] [--out theme.json]   generate a validated OPTIONAL generated theme family (the channel look comes from a style pack: style-check)
  style-check <styleDir>   validate a style pack (colours with provenance, contrast gates, assets, motion curves)
  run-approve <runDir> <gate> --by NAME [--note T]   record a gate approval (G1..G5) in that run's run_state.json
  run-revoke <runDir> <gate> --by NAME --reason T    undo a gate approval recorded on the wrong gate (reason is kept in the note)
  voice-approve <runDir> --by NAME [--note T]        approve the VOICEOVER (sets voice_manifest.approved; this is not a gate)
  run-status <runDir>   print a run's current stage/gate status
  run-archive <runDir> [--archive-root D] [--force]   move a run folder to the archive once every gate is approved (refuses otherwise unless --force)
  run-cleanup [--archive-root D] [--days N] [--dry-run]   delete archived run folders past the retention window; --dry-run only lists them
  transcript --video-id ID --title T --duration-sec N --source SRC --language L [--vtt F | --srt F | --manual F] --out transcript.json
    parse (vtt/srt) or wrap (manual, plain text) an already-obtained transcript, validate it (word count, duration match, title-word match), write transcript.json. Does NOT fetch captions or call any transcription API itself -- obtain the raw text first (tools/gemini_transcript.py, a hosted transcript API, or a human paste), per the ffx-transcript skill's resilient chain, then run this. Exits 1 if validation fails; never silently proceeds on a bad transcript.`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags } = parseArgs(rest);
  const c = cfg();

  switch (cmd) {
    case "doctor": {
      const voice = readJson(path.join(ROOT, "config/voice.json"));
      let rows = localChecks(c);
      if (flags.online || flags.live) rows = rows.concat(await onlineChecks());
      if (flags.live) rows = rows.concat(await liveChecks(c, voice));
      console.log(JSON.stringify({ at: new Date().toISOString(), summary: summarize(rows), rows }, null, 2));
      process.exit(rows.some((r) => r.status === "FAILED") ? 1 : 0);
      break;
    }
    case "validate": {
      const [name, file] = pos;
      if (!name || !file) throw new Error("usage: ffx validate <schema> <file>");
      const schema = readJson(path.join(ROOT, "schemas", `${name}.schema.json`));
      const errors = validate(schema, readJson(file));
      if (errors.length) { console.error(`INVALID (${errors.length}):\n  - ${errors.join("\n  - ")}`); process.exit(1); }
      console.log(`VALID ${name}: ${file}`);
      break;
    }
    case "discover": {
      const key = process.env[c.secrets.youtubeApiKeyEnv];
      const backup = [process.env[c.secrets.youtubeApiKeyEnvBackup]].filter(Boolean);
      const client = createClient({ apiKey: key, backupKeys: backup, authMode: process.env.YOUTUBE_AUTH_MODE || c.secrets.youtubeAuthMode || "header" });
      const handles = readJson(path.join(ROOT, "config/channels.json")).channels.map((x) => x.handle);
      const res = await client.discover(handles, c.selection.perChannelFetch);
      const out = { schema_version: "1.0", fetchedAt: new Date().toISOString(), ...res };
      writeJson(flags.out || "discovery.json", out);
      console.log(`discovered ${res.videos.length} videos from ${res.channels.length}/${handles.length} channels; failures: ${res.failures.length}; quota units: ${res.quotaUnitsUsed}; key in use: ${client.keyInUse} of ${client.keyCount}`);
      process.exit(res.failures.length ? 2 : 0); // non-zero: partial discovery must be seen by a human
      break;
    }
    case "select": {
      const disc = readJson(flags.in);
      const seenFile = flags.seen;
      const seen = new Set(seenFile && fs.existsSync(seenFile) ? readJson(seenFile).videoIds : []);
      const now = flags.now || new Date().toISOString();
      const result = selectWinner(disc.videos, c.selection, now, seen);
      const out = { schema_version: "1.0", selectedAt: now, discoveryFailures: disc.failures || [], config: c.selection, ...result };
      writeJson(flags.out || "selection.json", out);
      console.log(result.winner ? `winner: ${result.winner.channelTitle} — ${result.winner.title} (score ${result.winner.score})` : "NO ELIGIBLE WINNER");
      process.exit(result.winner ? 0 : 3);
      break;
    }
    case "mark-seen": {
      const sel = readJson(flags.selection);
      const seenFile = flags.seen;
      const prev = fs.existsSync(seenFile) ? readJson(seenFile).videoIds : [];
      const all = [...new Set([...prev, ...sel.evaluated.map((e) => e.videoId)])].sort();
      writeJson(seenFile, { schema_version: "1.0", updatedAt: new Date().toISOString(), videoIds: all });
      console.log(`seen set now has ${all.length} videos`);
      break;
    }
    case "motion-check": {
      const plan = readJson(pos[0]), { pack } = loadPackById(ROOT, flags.kit ?? plan.style.packId), mr = motionReport(plan, pack.scene.life);
      console.log(JSON.stringify(mr.stats)); mr.problems.forEach((p) => console.error(`MOTION ${p}`)); if (mr.problems.length) process.exit(1); console.log("MOTION OK");
      break;
    }
    case "kit-check": {
      const { kits, index } = loadKits(ROOT), errs = [], seen = new Map();
      if (!kits.some((k) => k.id === index.default)) errs.push(`index default "${index.default}" is not a kit`);
      for (const k of kits) {
        const r = loadPackById(ROOT, k.id); r.problems.forEach((p) => errs.push(`${k.id}: ${p}`));
        const { pack: base } = loadStylePack(path.join(ROOT, "config/styles", k.base)); validateKit(k, base).forEach((x) => errs.push(x));
        const sig = JSON.stringify([r.pack.color.series[0].id, r.pack.backgrounds.default, r.pack.scene.settleTiltDeg, r.pack.scene.glass.radiusAtReference, r.pack.motion.durationSec.line_draw]);
        if (seen.has(sig)) errs.push(`${k.id} looks identical to ${seen.get(sig)} (same lead colour, background, tilt, corners and motion)`); seen.set(sig, k.id);
        console.log(`${r.problems.length ? "BAD " : "ok  "} ${k.id}: lead ${r.pack.color.series[0].id}, background ${r.pack.backgrounds.default}, tilt ${r.pack.scene.settleTiltDeg.x}/${r.pack.scene.settleTiltDeg.y}, corners ${r.pack.scene.glass.radiusAtReference}; mood ${k.mood.join("/")}`);
      }
      errs.forEach((e) => console.error(`ERROR ${e}`));
      if (errs.length) process.exit(1);
      console.log(`kits OK (${kits.length})`);
      break;
    }
    case "registry-check": {
      const reg = loadRegistry(), modes = readJson(path.join(ROOT, "config/visual_modes.json")), comp = readJson(path.join(ROOT, "config/components.json"));
      const errs = validateRegistry(reg, { modeIds: new Set(modes.modes.map((m) => m.id)), renderable: comp.modes });
      for (const m of Object.keys(comp.modes)) if (!reg.variants.some((v) => v.mode === m && v.status === "verified")) errs.push(`renderable mode ${m} has no verified variant in the registry`);
      const cov = coverage(reg, Object.keys(comp.modes));
      for (const c of cov) console.log(`${c.ready ? "ok  " : "LOW "} ${c.mode}: ${c.verified} verified${c.draft ? `, ${c.draft} draft` : ""} (target ${reg.minVerifiedPerMode ?? 3})`);
      errs.forEach((e) => console.error(`ERROR ${e}`));
      if (errs.length) process.exit(1);
      console.log(`registry OK (${reg.variants.length} variants); ${cov.filter((c) => !c.ready).length} modes below target`);
      break;
    }
    case "sfx-render": {
      if (!flags.out) { console.error("sfx-render needs --out [--kit file]"); process.exit(2); }
      const r = spawnSync("python3", [path.join(ROOT, "tools/synth_sfx.py"), "--kit", flags.kit ?? path.join(ROOT, "config/sound/kit.json"), "--out", flags.out], { encoding: "utf8" });
      if (r.status !== 0) { console.error((r.stderr || r.stdout || "sfx render failed").trim()); process.exit(1); }
      console.log(r.stdout.trim()); break;
    }
    case "sound-plan": {
      if (!flags.plan || !flags.out) { console.error("sound-plan needs --plan --out [--voice --timings --kit --sfx-dir]"); process.exit(2); }
      const plan = readJson(flags.plan), kit = loadKit(flags.kit ?? path.join(ROOT, "config/sound/kit.json")), voice = flags.voice ? readJson(flags.voice) : undefined;
      const timings = flags.timings ? readJson(flags.timings) : voice?.wordTimings, fps = Number(flags.fps ?? c.video.fps);
      const manifest = flags["sfx-dir"] ? readJson(path.join(flags["sfx-dir"], "manifest.json")) : undefined, pack = loadPackById(ROOT, flags.pack ?? "pale-glass").pack;
      if (!manifest) console.error("note: no --sfx-dir, so sounds are placed by their start, not their hit moment (render them with sfx-render and pass --sfx-dir for sample-accurate placement)");
      const { sound, report } = planSound({ plan, kit, pack, manifest, profile: flags.profile, fps, voice, timings });
      const bad = [...validate(readJson(path.join(ROOT, "schemas/sound_plan.schema.json")), sound), ...checkSound({ sound, kit, manifest, fps })];
      writeJson(flags.out, sound); writeJson(flags.out.replace(/\.json$/, "") + ".report.json", report);
      console.log(`wrote ${flags.out}: ${sound.events.length} sounds, ${report.dropped.length} dropped for density, ${Object.values(report.skipped).reduce((a, b) => a + b, 0)} motions left silent on purpose${report.unknown.length ? `; no sound defined for: ${report.unknown.join(", ")}` : ""}`);
      if (bad.length) { bad.forEach((b) => console.error(`PROBLEM ${b}`)); process.exit(1); }
      break;
    }
    case "sound-preview": {
      if (!flags.job || !flags.out) { console.error("sound-preview needs --job <file> --out <dir> [--root <repo>]"); process.exit(2); }
      const repoRoot = path.resolve(flags.root ?? path.join(ROOT, "..")), job = readJson(flags.job);
      const problems = checkPreviewJob(job, { schema: readJson(path.join(ROOT, "schemas/sound_preview_job.schema.json")), root: repoRoot });
      if (problems.length) { problems.forEach((x) => console.error(`PROBLEM ${x}`)); process.exit(1); }
      try {
        const rep = runSoundPreview({ job, root: repoRoot, factory: ROOT, outDir: flags.out, fps: Number(flags.fps ?? c.video.fps), log: (m) => console.error(`[sound-preview] ${m}`) });
        console.log(JSON.stringify({ out: flags.out, sounds: rep.sounds, perMinute: rep.soundsPerMinute, master: rep.mix.master, voiceLufs: rep.mix.voiceLufs, warnings: rep.mix.warnings }, null, 2));
        if (rep.mix.warnings.length) process.exit(3);
      } catch (e) { console.error(`PROBLEM ${e.message}`); process.exit(1); }
      break;
    }
    case "sound-check": {
      if (!flags.sound) { console.error("sound-check needs --sound [--sfx-dir --kit --frames]"); process.exit(2); }
      const sound = readJson(flags.sound), kit = loadKit(flags.kit ?? path.join(ROOT, "config/sound/kit.json"));
      const bad = [...validate(readJson(path.join(ROOT, "schemas/sound_plan.schema.json")), sound), ...checkSound({ sound, kit, manifest: flags["sfx-dir"] ? readJson(path.join(flags["sfx-dir"], "manifest.json")) : undefined, totalFrames: flags.frames ? Number(flags.frames) : undefined, fps: Number(flags.fps ?? c.video.fps) })];
      if (bad.length) { bad.forEach((b) => console.error(`PROBLEM ${b}`)); process.exit(1); }
      console.log(`sound plan ok: ${sound.events.length} sounds`); break;
    }
    case "design-draft": {
      if (!flags.script || !flags.voice || !flags.out) { console.error("design-draft needs --script --voice --out [--timings] [--kit id] [--overrides file] [--scenes S01,S02]"); process.exit(2); }
      const script = readJson(flags.script), voice = readJson(flags.voice), timings = flags.timings ? readJson(flags.timings) : voice.wordTimings;
      if (!timings) { console.error("no word timings: pass --timings or use a voice manifest that contains wordTimings"); process.exit(2); }
      const r0 = loadPackById(ROOT, flags.kit ?? "pale-glass"); if (r0.problems.length) { console.error(`style problems: ${r0.problems.join("; ")}`); process.exit(1); }
      const res = designAndVerify({ script, voice, timings, pack: r0.pack, root: ROOT, overrides: flags.overrides ? readJson(flags.overrides).beats ?? readJson(flags.overrides) : {}, run: flags.run ?? "draft", scenes: flags.scenes ? String(flags.scenes).split(",") : undefined });
      const rep = res.traceReport ?? res.report;
      writeJson(flags.out, res.design); writeJson(flags.out.replace(/\.json$/, "") + ".report.json", { schema_version: "1.0", errors: res.errors, rounds: res.rounds, beats: rep });
      const low = rep.filter((x) => x.confidence === "low");
      console.log(`wrote ${flags.out}: ${rep.length} beats, ${res.errors.length} lint problems after ${res.rounds} repair rounds; modes ${[...new Set(rep.map((x) => x.mode))].join(", ")}; ${low.length} low-confidence beats (${low.map((x) => x.beat).join(" ") || "none"}); see the .report.json`);
      if (res.errors.length) { res.errors.forEach((e) => console.error(`PROBLEM ${e}`)); process.exit(1); }
      break;
    }
    case "plan-compile": {
      if (!flags.script || !flags.voice || !flags.design || !flags.out) { console.error("plan-compile needs --script --voice --design --out"); process.exit(2); }
      const voice = readJson(flags.voice), script = readJson(flags.script), design = readJson(flags.design);
      const timings = flags.timings ? readJson(flags.timings) : voice.wordTimings;
      if (!timings) { console.error("no word timings: pass --timings or use a voice manifest that contains wordTimings"); process.exit(2); }
      let pack, styleDecision = { kit: "owner-pale-glass", reason: "default style pack" };
      try {
        if (flags.style && flags.kit) throw new Error("use either --style (a pack directory) or --kit, not both");
        if (flags.style) ({ pack } = loadStylePack(path.resolve(flags.style)));
        else {
          const want = flags.kit ?? design.kit ?? (design.brief ? "auto" : "owner-pale-glass");
          if (want === "auto") { const k = loadKits(ROOT); styleDecision = chooseKit(k, design.brief ?? {}, { seed: design.seed ?? "", locked: design.kitLock, banned: design.kitBan ?? [], recent: design.recentKits ?? [] }); }
          else styleDecision = { kit: want, reason: "set by --kit or the design file" };
          const r = loadPackById(ROOT, styleDecision.kit); if (r.problems.length) throw new Error(`style ${styleDecision.kit} has problems: ${r.problems.join("; ")}`);
          pack = r.pack;
        }
      } catch (e) { console.error(e.message); process.exit(1); }
      try {
        const { plan, notes, decisions } = compilePlan({ script, voice, timings, design, pack, recipes: readJson(path.join(ROOT, "config/motion_recipes.json")), scenes: flags.scenes ? String(flags.scenes).split(",") : undefined, blockedWords: flags.blocked ? readJson(flags.blocked) : [] });
        writeJson(flags.out, plan);
        writeJson(flags.out.replace(/\.json$/, "") + ".decisions.json", { schema_version: "1.0", style: styleDecision, decisions });
        notes.forEach((n) => console.error(`NOTE ${n}`));
        console.log(`wrote ${flags.out}: ${plan.scenes.length} scenes, ${plan.scenes.flatMap((x) => x.beats).length} beats, ${plan.totalFrames} frames (${(plan.totalFrames / plan.fps).toFixed(1)} s). Now run: ffx lint-plan ${flags.out} --script ${flags.script} --renderable`);
      } catch (e) { console.error(e.message); process.exit(1); }
      break;
    }
    case "lint-plan": {
      const plan = readJson(pos[0]);
      if (plan.schema_version === "2.0") {
        const schemaErrs = validate(readJson(path.join(ROOT, "schemas/scene_plan_v2.schema.json")), plan);
        if (schemaErrs.length) { console.error(`PLAN SCHEMA PROBLEMS (${schemaErrs.length}):\n  - ${schemaErrs.join("\n  - ")}`); process.exit(1); }
        const { pack, problems: packProblems } = flags.style ? loadStylePack(path.resolve(flags.style)) : loadPackById(ROOT, plan.style.packId);
        if (packProblems.length) { console.error(`STYLE PROBLEMS (${packProblems.length}):\n  - ${packProblems.join("\n  - ")}`); process.exit(1); }
        const res = lintPlanV2(plan, { recipes: readJson(path.join(ROOT, "config/motion_recipes.json")), modes: readJson(path.join(ROOT, "config/visual_modes.json")), pack, voice: flags.voice ? readJson(flags.voice) : null, script: flags.script ? readJson(flags.script) : null, renderable: flags.renderable ? readJson(path.join(ROOT, "config/components.json")).modes : null, renderableTransitions: flags.renderable ? readJson(path.join(ROOT, "config/components.json")).transitions : null });
        if (pack.scene?.life) { const mr = motionReport(plan, pack.scene.life); res.errors.push(...mr.problems.map((x) => `motion gate: ${x}`)); }
        if (res.warnings.length) console.error(`PLAN WARNINGS (${res.warnings.length}):\n  - ${res.warnings.join("\n  - ")}`);
        if (res.errors.length) { console.error(`PLAN PROBLEMS (${res.errors.length}):\n  - ${res.errors.join("\n  - ")}`); process.exit(1); }
        console.log("PLAN OK (v2)");
        break;
      }
      const errs = validate(readJson(path.join(ROOT, "schemas/scene_plan.schema.json")), plan);
      const voice = flags.voice ? readJson(flags.voice) : null;
      const probs = errs.length ? errs : lintScenePlan(plan, readJson(path.join(ROOT, "config/visual_modes.json")), voice, c.video.fps);
      if (probs.length) { console.error(`PLAN PROBLEMS (${probs.length}):\n  - ${probs.join("\n  - ")}`); process.exit(1); }
      console.log("PLAN OK");
      break;
    }
    case "lint-script": {
      const sc = readJson(pos[0]);
      const errs = validate(readJson(path.join(ROOT, "schemas/script.schema.json")), sc);
      const probs = errs.length ? errs : lintScript(sc);
      if (probs.length) { console.error(`SCRIPT PROBLEMS (${probs.length}):\n  - ${probs.join("\n  - ")}`); process.exit(1); }
      console.log("SCRIPT OK");
      break;
    }
    case "fit-score": {
      const doc = readJson(pos[0]);
      const modes = readJson(path.join(ROOT, "config/visual_modes.json")).modes;
      const res = fitScore(itemsFrom(doc, c.script.wpm), modes, c.fit);
      console.log(JSON.stringify(res, null, 2));
      if (!res.pass) { console.error(`TOPIC FIT: FAIL (${res.reasons.join("; ")})`); process.exit(1); }
      console.error(`TOPIC FIT: PASS (score ${res.score})`);
      break;
    }
    case "hook-record": {
      const sc = readJson(pos[0]);
      if (!sc.hookType) { console.error("script has no hookType"); process.exit(1); }
      const hp = path.join(ROOT, "..", "state", "hook_history.json");
      let h = { types: [] }; try { h = readJson(hp); } catch {}
      h.types = [...(h.types || []), sc.hookType].slice(-12);
      fs.mkdirSync(path.dirname(hp), { recursive: true }); fs.writeFileSync(hp, JSON.stringify(h, null, 2) + "\n");
      console.log(`recorded hook type ${sc.hookType}; recent: ${h.types.slice(-3).join(", ")}`);
      break;
    }
    case "script-score": {
      const sc = readJson(pos[0]);
      const creatorNames = readJson(path.join(ROOT, "config/channels.json")).channels.flatMap((x) => [x.name, x.handle.replace(/^@/, "")]);
      const histPath = path.join(ROOT, "..", "state", "hook_history.json");
      let recentHookTypes = []; try { recentHookTypes = readJson(histPath).types || []; } catch {}
      const modeIds = new Set(readJson(path.join(ROOT, "config/visual_modes.json")).modes.map((m) => m.id));
      const structure = flags.legacy ? null : c.script;
      const modeFamilies = new Map(readJson(path.join(ROOT, "config/visual_modes.json")).modes.map((m) => [m.id, m.family]));
      const voiceCfg = readJson(path.join(ROOT, "config/voice.json"));
      const allowedTags = voiceCfg.request.inlineTags;
      const registerIds = new Set(Object.keys(voiceCfg.request.registers?.byId || {}));
      const res = scoreScript(sc, { now: flags.now ? new Date(flags.now) : new Date(), creatorNames, structure, modeIds, modeFamilies, recentHookTypes, allowedTags, registerIds });
      console.log(JSON.stringify(res, null, 2));
      const min = Number(flags.min ?? c.script.passScore);
      if (res.verdict === "FAIL" || res.score < min) { console.error(`SCRIPT QUALITY: ${res.verdict} (score ${res.score}, need >= ${min} and no P0)`); process.exit(1); }
      console.error(`SCRIPT QUALITY: PASS (score ${res.score})`);
      break;
    }
    case "plan-chunks": {
      const size = Number(flags.size ?? c.render.chunkFrames);
      console.log(JSON.stringify({ chunk: planChunks(Number(flags.start), Number(flags.end), size) }));
      break;
    }
    case "verify-media": {
      const file = pos[0];
      const exp = { width: Number(flags.width ?? c.video.width), height: Number(flags.height ?? c.video.height), fps: Number(flags.fps ?? c.video.fps), frames: Number(flags.frames), audio: !!flags.audio, audioSampleRate: flags["sample-rate"] ? Number(flags["sample-rate"]) : undefined };
      if (!Number.isFinite(exp.frames)) throw new Error("--frames is required");
      const res = verifyProbe(probe(file), exp);
      console.log(JSON.stringify(res, null, 2));
      process.exit(res.pass ? 0 : 1);
      break;
    }
    case "audio-segment": {
      console.log(JSON.stringify(audioSegment(Number(flags.start), Number(flags.end), Number(flags.fps ?? c.video.fps))));
      break;
    }
    case "voices": {
      const key = process.env[c.secrets.geminiApiKeyEnv];
      const res = await searchVoices({ apiKey: key, search: flags.search, type: flags.type });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case "check-job": {
      const job = readJson(pos[0]);
      const res = checkJob(job, { schema: readJson(path.join(ROOT, "schemas/render_job.schema.json")), root: path.resolve(flags.root ?? "."), pipeline: c });
      console.log(JSON.stringify({ ...res, composition: job.composition, jobId: job.jobId, commit: job.commit, propsFile: job.propsFile ?? null, audioFile: job.audioFile ?? null, planFile: job.planFile ?? null }, null, 2));
      process.exit(res.ok ? 0 : 1);
      break;
    }
    case "chunk-meta": {
      const m = writeChunkMeta(flags.dir, { chunk_id: Number(flags.id), start: Number(flags.start), end: Number(flags.end) });
      console.log(JSON.stringify(m));
      break;
    }
    case "assemble": {
      const job = readJson(flags.job);
      const rep = assemble({ chunkDir: flags.chunks, job: { startFrame: job.startFrame, endFrame: job.endFrame, chunkFrames: job.chunkFrames }, video: { width: Number(job.width ?? c.video.width), height: Number(job.height ?? c.video.height), fps: Number(job.fps ?? c.video.fps) }, outDir: flags.out, audioFile: flags.audio });
      console.log(JSON.stringify(rep, null, 2));
      break;
    }
    case "mix-audio": {
      const built = runMix({ voice: readJson(flags.voice), voiceDir: flags["voice-dir"], sound: flags.sound ? readJson(flags.sound) : { events: [], musicBedDb: -24, ducking: { depthDb: 8, rampSec: 0.4 } }, sfxDir: flags["sfx-dir"], musicFile: flags.music, fps: Number(flags.fps ?? c.video.fps), totalFrames: Number(flags.frames), outFile: flags.out, targetLufs: c.audio.targetLufs, truePeakDbfs: c.audio.truePeakDbfs });
      console.log(JSON.stringify({ out: flags.out, durationSec: built.durationSec, inputs: built.inputs.length }));
      break;
    }
    case "qa-video": {
      const plan = flags.plan ? readJson(flags.plan) : null;
      const rep = qaVideo({ file: pos[0], frames: Number(flags.frames), fps: Number(flags.fps ?? c.video.fps), width: Number(flags.width ?? c.video.width), height: Number(flags.height ?? c.video.height), outDir: flags["out-dir"], scenes: plan?.scenes, audio: !flags["no-audio"], humanReviewed: !!flags["human-reviewed"], thresholds: { lufsTarget: c.audio.targetLufs, truePeakMax: c.audio.truePeakDbfs + 0.5 } });
      const problems = validate(readJson(path.join(ROOT, "schemas/qa_report.schema.json")), rep);
      if (problems.length) throw new Error("qa_report failed its own schema: " + problems.join("; "));
      console.log(JSON.stringify({ verdict: rep.verdict, failed: rep.unresolved.length, needsHuman: rep.needsHuman.length, report: path.join(flags["out-dir"], "qa_report.json"), contactSheet: rep.contactSheet }, null, 2));
      process.exit(rep.verdict === "fail" ? 1 : 0);
      break;
    }
    case "run-init": {
      const now = flags.now || new Date().toISOString();
      const runId = makeRunId({ now, channelHandle: flags.channel, videoId: flags.video });
      const runDir = path.resolve(flags["runs-root"] || c.retention.runsDir, runId); // relative to cwd, like every other --out path in this CLI
      const statePath = path.join(runDir, "run_state.json");
      if (fs.existsSync(statePath)) throw new Error(`run already exists: ${runDir} (reuse it, don't re-init)`);
      const state = newRunState({ runId, channelHandle: flags.channel, videoId: flags.video, title: flags.title, createdAt: now });
      writeJson(statePath, state);
      console.log(JSON.stringify({ runId, runDir: path.relative(process.cwd(), runDir) }, null, 2));
      break;
    }
    case "run-set-stage": {
      const [runDir, stage, status] = pos;
      if (!runDir || !stage || !status) throw new Error("usage: ffx run-set-stage <runDir> <stage> <status> [--note T]");
      const statePath = path.join(runDir, "run_state.json");
      const next = setStage(readJson(statePath), stage, status, flags.note);
      writeJson(statePath, next);
      console.log(`${stage}: ${status}`);
      break;
    }
    case "run-approve": {
      const [runDir, gate] = pos;
      if (!runDir || !gate) throw new Error("usage: ffx run-approve <runDir> <gate> --by NAME [--note T]");
      if (!flags.by) throw new Error("--by NAME is required (who approved this gate, in the current conversation)");
      const statePath = path.join(runDir, "run_state.json");
      const next = approveGate(readJson(statePath), gate, flags.by, flags.note);
      writeJson(statePath, next);
      console.log(`${gate}: approved by ${flags.by}`);
      break;
    }
    case "theme": {
      let seed, ledger = null;
      if (flags["seed-string"]) {
        const recent = flags.recent ? readJson(flags.recent) : [];
        const r = seedWithLedger(flags["seed-string"], recent);
        seed = r.seed; ledger = { minHueUsed: r.minHueUsed, relaxed: r.relaxed };
      } else throw new Error('usage: ffx theme --seed-string "topic|episode" [--recent file] [--out theme.json]');
      const theme = generateTheme(seed);
      const problems = validateTheme(theme);
      if (problems.length) throw new Error("theme failed the gate:\n- " + problems.join("\n- "));
      if (flags.out) writeJson(flags.out, theme);
      console.log(JSON.stringify({ id: theme.id, seed, ledger, gate: "pass", out: flags.out || null }, null, 2));
      break;
    }
    case "style-check": {
      const [dir] = pos;
      if (!dir) throw new Error("usage: ffx style-check <styleDir>");
      const { pack, problems } = loadStylePack(path.resolve(dir));
      console.log(JSON.stringify({ id: pack.id, series: pack.color.series.length, backgrounds: pack.backgrounds.items.length, problems }, null, 2));
      if (problems.length) process.exit(2);
      break;
    }
    case "run-revoke": {
      const [runDir, gate] = pos;
      if (!runDir || !gate) throw new Error("usage: ffx run-revoke <runDir> <gate> --by NAME --reason T");
      const statePath = path.join(runDir, "run_state.json");
      writeJson(statePath, revokeGate(readJson(statePath), gate, flags.by, flags.reason));
      console.log(`${gate}: approval revoked`);
      break;
    }
    case "voice-approve": {
      const [runDir] = pos;
      if (!runDir || !flags.by) throw new Error("usage: ffx voice-approve <runDir> --by NAME [--note T]");
      const mp = path.join(runDir, "voice", "voice_manifest.json");
      if (!fs.existsSync(mp)) throw new Error(`no voice manifest at ${mp}`);
      const m = readJson(mp);
      writeJson(mp, { ...m, approved: true, approvedBy: flags.by, approvedAt: new Date().toISOString(), approvalNote: flags.note || null });
      console.log(`voice approved by ${flags.by} (${m.scenes?.length ?? "?"} scenes, ${m.totalMs} ms)`);
      break;
    }
    case "run-status": {
      const runDir = pos[0];
      if (!runDir) throw new Error("usage: ffx run-status <runDir>");
      const state = readJson(path.join(runDir, "run_state.json"));
      console.log(JSON.stringify(state, null, 2));
      break;
    }
    case "run-archive": {
      const runDir = pos[0];
      if (!runDir) throw new Error("usage: ffx run-archive <runDir> [--archive-root D] [--force]");
      const statePath = path.join(runDir, "run_state.json");
      const state = readJson(statePath);
      if (!isComplete(state) && !flags.force) {
        console.error(`refusing to archive: not every gate is approved yet (${Object.entries(state.gates).filter(([, g]) => !g.approved).map(([k]) => k).join(", ")}). Use --force only if you mean to archive an abandoned/skipped run.`);
        process.exit(1);
      }
      const archiveRoot = path.resolve(flags["archive-root"] || c.retention.archiveDir);
      const dest = path.join(archiveRoot, state.runId);
      if (fs.existsSync(dest)) throw new Error(`archive destination already exists: ${dest}`);
      fs.mkdirSync(archiveRoot, { recursive: true });
      fs.renameSync(path.resolve(runDir), dest);
      const archivedAt = new Date().toISOString();
      writeJson(path.join(dest, "run_state.json"), markArchived(readJson(path.join(dest, "run_state.json")), archivedAt, path.relative(process.cwd(), dest)));
      console.log(JSON.stringify({ archived: path.relative(process.cwd(), dest), archivedAt }, null, 2));
      break;
    }
    case "run-cleanup": {
      const archiveRoot = path.resolve(flags["archive-root"] || c.retention.archiveDir);
      const days = Number(flags.days ?? c.retention.retentionDays);
      const now = flags.now || new Date().toISOString();
      const entries = fs.existsSync(archiveRoot) ? fs.readdirSync(archiveRoot, { withFileTypes: true }).filter((e) => e.isDirectory()) : [];
      const deleted = [], kept = [];
      for (const e of entries) {
        const dir = path.join(archiveRoot, e.name);
        const statePath = path.join(dir, "run_state.json");
        if (!fs.existsSync(statePath)) { kept.push({ runId: e.name, reason: "no run_state.json; left alone" }); continue; }
        const state = readJson(statePath);
        if (!state.archived) { kept.push({ runId: e.name, reason: "archived field missing; left alone" }); continue; }
        if (isExpired(state.archived.at, now, days)) {
          if (!flags["dry-run"]) fs.rmSync(dir, { recursive: true, force: true });
          deleted.push({ runId: e.name, archivedAt: state.archived.at });
        } else {
          kept.push({ runId: e.name, archivedAt: state.archived.at, daysLeft: Math.ceil(days - (new Date(now) - new Date(state.archived.at)) / 86_400_000) });
        }
      }
      console.log(JSON.stringify({ dryRun: !!flags["dry-run"], retentionDays: days, deleted, kept }, null, 2));
      break;
    }
    case "transcript": {
      const { "video-id": videoId, title, source, language } = flags;
      const durationSec = Number(flags["duration-sec"]);
      if (!videoId || !title || !source || !language || !Number.isFinite(durationSec)) {
        throw new Error("usage: ffx transcript --video-id ID --title T --duration-sec N --source SRC --language L [--vtt F | --srt F | --manual F] --out transcript.json");
      }
      const validSources = ["gemini_video_understanding", "hosted_transcript_api", "manual"];
      if (!validSources.includes(source)) throw new Error(`--source must be one of: ${validSources.join(", ")}`);

      let segments;
      if (flags.vtt) segments = parseVtt(fs.readFileSync(flags.vtt, "utf8"));
      else if (flags.srt) segments = parseSrt(fs.readFileSync(flags.srt, "utf8"));
      else if (flags.manual) {
        const text = fs.readFileSync(flags.manual, "utf8").replace(/\s+/g, " ").trim();
        segments = text ? [{ startMs: 0, endMs: durationSec * 1000, text }] : [];
      } else {
        throw new Error("one of --vtt, --srt, or --manual is required (this command parses/validates an already-obtained transcript; it does not fetch one)");
      }
      if (!segments.length) throw new Error("no segments parsed from the given input -- empty or unparseable file");

      const validation = validateTranscript({ segments, videoDurationSec: durationSec, title, expectedLanguage: flags["expected-language"], actualLanguage: language });
      const out = {
        schema_version: "1.0",
        videoId,
        source,
        language,
        validated: validation.ok,
        validation,
        segments,
        storage: "private_workspace_only",
      };
      writeJson(flags.out || "transcript.json", out);
      console.log(validation.ok ? `VALID transcript: ${validation.wordCount} words, duration match ok, ${validation.titleWordsFound}/${validation.titleWordsNeeded} title words found` : `INVALID transcript:\n  - ${validation.notes.join("\n  - ")}`);
      process.exit(validation.ok ? 0 : 1);
      break;
    }
    default:
      console.log(HELP);
      process.exit(cmd ? 1 : 0);
  }
}

main().catch((e) => { console.error(`ffx error: ${e.message}`); process.exit(1); });
export { verifyCoverage };
