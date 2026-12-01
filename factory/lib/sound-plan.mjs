// Sound plan, derived from the picture's own timing. Nothing here is specific to one video: the look-up table is the sound kit (config/sound/kit.json),
// and WHEN a sound happens comes from src/motion/cues.mjs, the same module the scene components animate with, so a cue lands on the frame its element does.
//   beat -> elementWindows(pack, beat) -> a cue per element (kit.cues, filtered by the kit profile) -> the frame the element reaches the cue's progress
//   transitions -> whoosh whose peak lands just before the cut completes
//   sample-accurate: a sound's own hit moment (measured in its manifest: onsetSec or peakSec) is placed exactly on the cue frame's sample.
// Then density limits (priority first), a level cut for sounds that land on speech, and deterministic variant choice. Same inputs, same plan.
import fs from "node:fs";
import { elementWindows, firstFrameAtProgress } from "../../src/motion/cues.mjs";

export const RATE = 48000;

/** Frame ranges where the narrator is speaking (words closer than `gapSec` are merged), on the plan's own timeline. */
export function speechFrames({ plan, voice, timings, fps, gapSec = 0.25 }) {
  if (!voice || !timings) return [];
  const first = plan.scenes[0]?.id, o = voice.scenes.find((s) => s.sceneId === first)?.startMs ?? 0, spans = [];
  for (const t of timings) {
    const sc = voice.scenes.find((s) => s.sceneId === t.sceneId); if (!sc || !plan.scenes.some((s) => s.id === t.sceneId)) continue;
    for (const w of t.words ?? []) spans.push([sc.startMs - o + w.startSec * 1000, sc.startMs - o + w.endSec * 1000]);
  }
  spans.sort((a, b) => a[0] - b[0]); const merged = [];
  for (const s of spans) { const l = merged[merged.length - 1]; if (l && s[0] - l[1] <= gapSec * 1000) l[1] = Math.max(l[1], s[1]); else merged.push([...s]); }
  return merged.map(([a, b]) => [Math.round((a * fps) / 1000), Math.round((b * fps) / 1000)]);
}

const frameAt = (pack, w, p) => Math.ceil(firstFrameAtProgress(pack, w.ease, w.start, w.end, p) - 1e-9);
const base = (id) => id.replace(/_\d+$/, "");

/** All cues of a beat (before density limits): [{ name, frame, degree, sfx, ... }] */
function beatCues({ pack, beat, fps, kit, on }) {
  const C = kit.cues, out = [], wins = elementWindows(pack, beat, fps);
  const push = (name, frame, extra = {}) => { if (!C[name]) return; if (!on.has(name)) { out.push({ skippedBy: name }); return; } out.push({ name, frame: Math.max(0, Math.round(frame)), beat: beat.id, ...extra }); };
  const bars = wins.filter((w) => w.kind === "bar"), draws = wins.filter((w) => w.kind === "draw");
  const callouts = wins.filter((w) => w.kind === "callout").length, items = wins.filter((w) => w.kind === "item").length;
  for (const w of wins) {
    if (w.kind === "item" && callouts && items === 1) continue;   // a lone callout is one element arriving: it gets the callout sound, not a second one on top
    if (w.kind === "item") push("item", frameAt(pack, w, C.item?.atProgress ?? 0.3), { degree: w.item ?? 0, recipe: w.recipe });
    else if (w.kind === "callout") push("callout", frameAt(pack, w, C.callout?.atProgress ?? 0.25), { recipe: w.recipe });
    else if (w.kind === "pill") push("pill", frameAt(pack, w, C.pill?.atProgress ?? 0.3), { recipe: w.recipe });
    else if (w.kind === "highlight") push("highlight", frameAt(pack, w, C.highlight?.atProgress ?? 0.3), { degree: Number(String(C.highlight?.degree ?? "fixed:4").split(":")[1]) || 4, recipe: w.recipe });
    else if (w.kind === "count") {
      const N = C.count_tick?.ticks ?? 6;
      for (let k = 0; k < N; k++) push("count_tick", frameAt(pack, w, (k + 1) / (N + 1)), { degree: N > 1 ? Math.round((k * 7) / (N - 1)) : 0, recipe: w.recipe });
      push("count_land", frameAt(pack, w, C.count_land?.atProgress ?? 0.985), { recipe: w.recipe });
    } else if (w.kind === "bar") push("bar", frameAt(pack, w, C.bar?.atProgress ?? 0.85), { degree: w.item ?? 0, recipe: w.recipe });
    else if (w.kind === "draw") {
      const sec = (w.end - w.start) / fps, size = (C.draw?.bySeconds ?? []).find(([max]) => sec < max)?.[1];
      push("draw", frameAt(pack, w, C.draw?.atProgress ?? 0.97), { sfxOverride: size, recipe: w.recipe });
    }
  }
  if (bars.length) push("bar_done", Math.ceil(Math.max(...bars.map((w) => w.end))) + (C.bar_done?.afterFrames ?? 2), { recipe: bars[0].recipe });
  if (draws.length) push("draw_done", Math.ceil(Math.max(...draws.map((w) => w.end))) + (C.draw_done?.afterFrames ?? 1), { recipe: draws[0].recipe });
  const tr = beat.transitionIn;
  if (tr && tr.type && tr.type !== "none" && C.transition) push("transition", tr.startFrame + (tr.endFrame - tr.startFrame) * (C.transition.peakAt ?? 0.85) - 1, { recipe: `transition:${tr.type}` });
  return out;
}

/**
 * @param o.plan   scene_plan v2
 * @param o.kit    sound kit (v3)
 * @param o.pack   style pack (its easing and stagger decide the animation windows)
 * @param o.manifest  rendered sound manifest (each file's onsetSec / peakSec / align); without it sounds are placed by their start
 * @param o.profile   "minimal" | "balanced" | "rich" (default: kit.profile)
 * @param o.voice, o.timings  optional: sounds that land on speech are lowered
 * @returns { sound, report }
 */
export function planSound({ plan, kit, pack, manifest, profile, fps = 30, voice, timings }) {
  if (!pack) throw new Error("planSound needs the style pack: the sound is timed from the same animation windows the picture uses");
  const L = kit.limits, prof = profile ?? kit.profile ?? "balanced", enabled = kit.profiles?.[prof]; if (!enabled) throw new Error(`sound kit has no profile "${prof}"`);
  const on = new Set(enabled), C = kit.cues;
  const offsetFrames = (() => { const s = voice?.scenes?.find((x) => x.sceneId === plan.scenes[0]?.id); return s && Number.isFinite(s.startMs) ? Math.round((s.startMs * fps) / 1000) : 0; })();
  const speech = speechFrames({ plan, voice, timings, fps }), inSpeech = (f) => speech.some(([a, b]) => f >= a && f <= b);
  const report = { profile: prof, skipped: {}, dropped: [], unknown: [] }, cand = [];
  for (const sc of plan.scenes) for (const bt of sc.beats) for (const c of beatCues({ pack, beat: bt, fps, kit, on })) {
    if (c.skippedBy) { report.skipped[c.skippedBy] = (report.skipped[c.skippedBy] ?? 0) + 1; continue; }
    const cue = C[c.name]; cand.push({ ...c, cue, sfx: c.sfxOverride ?? cue.sfx });
  }
  // density: most important first; a sound is kept only if every limit still holds with it
  const kept = [], perBeat = {}, tight = (list, t, span, max) => { const a = list.filter((k) => Math.abs(k.frame - t) < span).map((k) => k.frame).concat(t).sort((x, y) => x - y); return a.every((s) => a.filter((z) => z >= s && z < s + span).length <= max); };
  const isCount = (c) => c.name === "count_tick", order = [...cand].sort((a, b) => Number(isCount(a)) - Number(isCount(b)) || b.cue.priority - a.cue.priority || a.frame - b.frame);
  for (const c of order) {
    let why = null; const mine = kept.filter((k) => !isCount(k));
    if (isCount(c)) { if (kept.some((k) => Math.abs(k.frame - c.frame) < (isCount(k) ? (L.minGapCountFrames ?? 3) : L.minGapAnyFrames))) why = "lands within a few frames of another sound"; }
    else if (c.name !== "transition" && (perBeat[c.beat] ?? 0) >= L.perBeatMax) why = "beat already has its maximum number of sounds";
    else if (kept.some((k) => Math.abs(k.frame - c.frame) < L.minGapAnyFrames)) why = "lands within a few frames of another sound";
    else if (!tight(mine, c.frame, fps, L.maxPerSec)) why = "too many sounds in one second";
    else if (!tight(mine, c.frame, 60 * fps, L.maxPerMinute)) why = "more than the allowed number of sounds in one minute";
    if (why) { report.dropped.push({ beat: c.beat, source: c.name, frame: c.frame, why }); continue; }
    kept.push(c); if (!isCount(c) && c.name !== "transition") perBeat[c.beat] = (perBeat[c.beat] ?? 0) + 1;
  }
  // a rise of count ticks that lost members is worse than none: keep a rise only when all of it (or all but one) survived, else drop it whole
  const rises = {}; for (const c of cand.filter(isCount)) (rises[`${c.beat}:${c.recipe}`] ??= []).push(c);
  for (const [key, list] of Object.entries(rises)) { const have = list.filter((c) => kept.includes(c)); if (have.length && have.length < list.length - 1) for (const c of have) { kept.splice(kept.indexOf(c), 1); report.dropped.push({ beat: c.beat, source: c.name, frame: c.frame, why: "the counting rise was cut short by density limits" }); } }
  kept.sort((a, b) => a.frame - b.frame || b.cue.priority - a.cue.priority);
  // variant per sound: tuned families by scale degree (same degree = same note, on purpose); others rotate and never repeat back to back
  const meta = new Map((manifest?.files ?? []).map((f) => [f.id, f])), rot = {}, last = {}, events = [];
  for (const c of kept) {
    const def = kit.sfx[c.sfx]; if (!def) throw new Error(`sound kit: cue "${c.name}" names sound "${c.sfx}" which is not defined`);
    const nv = def.variants ?? 1; let v;
    if (def.tuned) v = ((c.degree ?? 0) % nv) + 1;
    else { v = (rot[c.sfx] = (rot[c.sfx] ?? -1) + 1) % nv + 1; if (nv > 1 && last[c.sfx] === v) v = (v % nv) + 1; last[c.sfx] = v; }
    const file = `${c.sfx}_${v}`, m = meta.get(file), alignSec = m ? (m.align === "peak" ? m.peakSec : m.onsetSec ?? 0) : 0;
    const target = c.frame + offsetFrames, targetSample = Math.round((target * RATE) / fps), sample = Math.max(0, targetSample - Math.round(alignSec * RATE));
    const speak = inSpeech(c.frame), gainDb = Math.min(L.maxRelDb, c.cue.relDb + (speak ? L.speechRelDb : 0));
    events.push({ frame: Math.floor((sample * fps) / RATE), sample, targetFrame: target, targetSample, alignSec: Number(alignSec.toFixed(5)), sfx: file, pool: c.sfx, cue: c.name, gainDb: Math.round(gainDb * 10) / 10, reason: `${c.cue.reason} (${c.recipe}, ${c.beat})${speak ? "; lowered under speech" : ""}` });
  }
  const sound = { schema_version: "1.0", musicBedDb: -26, levelRef: "narration", levels: kit.levels, events, ducking: { depthDb: kit.levels.musicGapDb - kit.levels.musicDuckedDb, rampSec: kit.ducking.releaseSec }, kit: kit.id, profile: prof, sources: { origin: kit.origin, license: kit.license } };
  return { sound, report: { ...report, count: events.length, speechSpans: speech.length } };
}

/** Problems with a sound_plan, as a list of strings. Used by `ffx sound-check` and by the tests. */
export function checkSound({ sound, kit, manifest, totalFrames, fps = 30 }) {
  const P = [], L = kit.limits, ev = [...sound.events].sort((a, b) => (a.sample ?? a.frame) - (b.sample ?? b.frame)), files = new Set(manifest?.files?.map((f) => f.id));
  if (sound.musicBedDb > -18) P.push(`music bed ${sound.musicBedDb} dB is louder than -18 dB`);
  const t = (e) => e.targetFrame ?? e.frame, nonCount = ev.filter((e) => e.cue !== "count_tick");
  ev.forEach((e, i) => {
    if (!e.reason || e.reason.length < 3) P.push(`event ${i}: no reason`);
    if (e.gainDb > L.maxRelDb) P.push(`event ${i} (${e.sfx}): level ${e.gainDb} dB re narration is above the kit ceiling ${L.maxRelDb} dB`);
    if (manifest && !files.has(e.sfx)) P.push(`event ${i}: sound file "${e.sfx}" is not in the rendered set`);
    if (i && ev[i - 1].sfx === e.sfx && !kit.sfx?.[base(e.sfx)]?.tuned && t(e) - t(ev[i - 1]) < 2 * fps) P.push(`event ${i}: "${e.sfx}" twice in a row`);
    if (totalFrames != null && t(e) >= totalFrames) P.push(`event ${i}: frame ${t(e)} is after the end of the video`);
    if (e.sample != null && (!Number.isInteger(e.sample) || e.sample < 0)) P.push(`event ${i}: sample ${e.sample} is not a whole number >= 0`);
  });
  for (let i = 0; i < nonCount.length; i++) { const m = nonCount.filter((x) => t(x) >= t(nonCount[i]) && t(x) < t(nonCount[i]) + 60 * fps).length; if (m > L.maxPerMinute) { P.push(`${m} sounds in one minute at frame ${t(nonCount[i])} (limit ${L.maxPerMinute})`); break; } }
  for (let i = 0; i < nonCount.length; i++) { const n = nonCount.filter((x) => t(x) >= t(nonCount[i]) && t(x) < t(nonCount[i]) + fps).length; if (n > L.maxPerSec) { P.push(`${n} sounds in one second at frame ${t(nonCount[i])} (limit ${L.maxPerSec})`); break; } }
  return P;
}

export const loadKit = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
