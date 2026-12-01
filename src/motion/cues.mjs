// Single source of truth for per-element animation windows.
// The scene components take their element timing from here, and a sound planner reads the same windows, so a cue can never drift from the picture.
// Pure and frame-based: no clocks, no DOM, no randomness. Imports only the easing math.
import { eased, progress } from "./math.mjs";

/** @typedef {"item"|"callout"|"highlight"|"count"|"pill"|"bar"|"axes"|"draw"|"tile"|"arrow"} CueKind */

const loc = (beat, e) => ({ ...e, startFrame: e.startFrame - beat.startFrame, endFrame: e.endFrame - beat.startFrame });
const find = (evs, recipe) => evs.find((x) => x.recipe === recipe);
const win = (recipe, item, kind, start, end, ease) => ({ recipe, item, kind, start, end, ease });

/** Staggered windows used when a build is one event without params.item: each element gets 60% (list/diagram) or 70% (bars) of the event, evenly offset. */
function stagger(build, n, share) {
  const dur = build.endFrame - build.startFrame, w = dur * share, off = n > 1 ? (dur - w) / (n - 1) : 0;
  return (i) => [build.startFrame + i * off, build.startFrame + i * off + w];
}

function itemWindows(evs, recipes, n, kind, share) {
  const per = {};
  for (const e of evs) if (recipes.includes(e.recipe) && typeof e.params?.item === "number") per[e.params.item] = e;
  const out = [];
  if (Object.keys(per).length > 0) {
    for (let i = 0; i < n; i++) if (per[i]) out.push(win(per[i].recipe, i, kind, per[i].startFrame, per[i].endFrame, per[i].ease));
    return { out, build: per[0] ?? Object.values(per)[0], perItem: true };
  }
  const build = recipes.map((r) => find(evs, r)).find(Boolean);
  if (!build) return { out, build: undefined, perItem: false };
  const at = stagger(build, n, share);
  for (let i = 0; i < n; i++) { const [s, e] = at(i); out.push(win(build.recipe, i, kind, s, e, build.ease)); }
  return { out, build, perItem: false };
}

/** Windows in beat-local frames (frame 0 = beat start). Components animate with these. */
export function localWindows(pack, beat, fps) {
  const evs = (beat.events ?? []).map((e) => loc(beat, e));
  const out = [];
  const count = (beat.content?.items?.length) ?? 0;
  const dataN = (beat.data ?? []).length;

  // list scenes: one checklist_build per item (or one event staggered)
  if (evs.some((e) => e.recipe === "checklist_build")) out.push(...itemWindows(evs, ["checklist_build"], count || 1, "item", 0.6).out);

  // diagram scenes: process_flow_build / flow_arrows per item, or callout_in
  const callIn = beat.mode === "annotation_callout" ? find(evs, "callout_in") : undefined;
  const nI = count || 1;
  const dg = itemWindows(evs, ["process_flow_build", "flow_arrows"], nI, "item", 0.6);
  if (callIn && !dg.perItem) {
    // the callout event is the build event: per-item progress follows it
    const at = stagger(callIn, nI, 0.6);
    for (let i = 0; i < nI; i++) { const [s, e] = at(i); out.push(win("callout_in", i, "item", s, e, callIn.ease)); }
  } else out.push(...dg.out);
  if (!dg.perItem && (dg.build || callIn)) {
    // staggered flows: the arrow into element i draws over the first half of that element's window
    const b = callIn ?? dg.build, dur = b.endFrame - b.startFrame, w = dur * 0.6, off = nI > 1 ? (dur - w) / (nI - 1) : 0;
    for (let i = 1; i < nI; i++) out.push(win(b.recipe, i, "arrow", b.startFrame + i * off, b.startFrame + i * off + w * 0.5, b.ease));
  }
  if (callIn) out.push(win("callout_in", null, "callout", callIn.startFrame, callIn.endFrame, callIn.ease));
  const hi = find(evs, "highlight");
  if (hi) out.push(win("highlight", null, "highlight", hi.startFrame, hi.endFrame, hi.ease));

  // charts
  const axes = find(evs, "axes_in"); if (axes) out.push(win("axes_in", null, "axes", axes.startFrame, axes.endFrame, axes.ease));
  if (evs.some((e) => e.recipe === "bar_rise")) out.push(...itemWindows(evs, ["bar_rise"], dataN || 1, "bar", 0.7).out);
  const line = find(evs, "line_draw"); if (line) out.push(win("line_draw", null, "draw", line.startFrame, line.endFrame, line.ease));
  const tile = find(evs, "legend_in"); if (tile) out.push(win("legend_in", null, "tile", tile.startFrame, tile.endFrame, tile.ease));

  // figures
  const up = find(evs, "count_up");
  if (up) {
    out.push(win("count_up", null, "count", up.startFrame, up.endFrame, up.ease));
    const d = (beat.data ?? [])[up.params?.dataRef ?? 0];
    const st = Math.round(pack.scene.staggerSec * fps);
    if (d && d.series) out.push(win("count_up", null, "draw", up.startFrame + st, up.endFrame + st, up.ease));
  }
  const pill = find(evs, "pill_in"); if (pill) out.push(win("pill_in", null, "pill", pill.startFrame, pill.endFrame, pill.ease));
  return out;
}

/**
 * Per-element animation windows of a beat in ABSOLUTE plan frames (what a sound planner needs).
 * Each: { recipe, item (index or null), kind, start, end, ease }.
 */
export function elementWindows(pack, beat, fps) {
  return localWindows(pack, beat, fps).map((w) => ({ ...w, start: w.start + beat.startFrame, end: w.end + beat.startFrame }));
}

/** First (fractional) frame in [start,end] at which the eased progress reaches p (0..1); end if never. Monotone in p. */
export function firstFrameAtProgress(pack, ease, start, end, p) {
  if (p <= 0) return start;
  if (eased(pack, ease, end, start, end) < p) return end;
  let lo = start, hi = end;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (eased(pack, ease, mid, start, end) < p) lo = mid; else hi = mid; }
  return hi;
}

/** Frames at which a count-up (target n, integer steps) shows a new value: the first frame of each distinct integer 1..n. Strictly increasing. */
export function countTickFrames(pack, ease, start, end, n) {
  const frames = [];
  const target = Math.max(0, Math.floor(n));
  let prev = 0;
  for (let f = Math.ceil(start); f <= end; f++) {
    const v = Math.round(target * eased(pack, ease, f, start, end));
    if (v !== prev) { frames.push(f); prev = v; }
  }
  return frames;
}

export { progress };

/** The window of a kind (and item index for per-element kinds) from a windows list, or undefined. */
export const pick = (wins, kind, item = null) => wins.find((w) => w.kind === kind && w.item === item);
/** Eased 0..1 progress of a window at a frame; `fallback` when the window does not exist. */
export const windowP = (pack, w, frame, fallback = 0) => (w ? eased(pack, w.ease, frame, w.start, w.end) : fallback);
