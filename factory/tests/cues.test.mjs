import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { elementWindows, localWindows, firstFrameAtProgress, countTickFrames, pick } from "../../src/motion/cues.mjs";
import { eased } from "../../src/motion/math.mjs";
import { loadStylePack } from "../lib/style.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { pack } = loadStylePack(path.join(ROOT, "config/styles/owner-pale-glass"));
const FPS = 30;
const fx = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures", `beat_${n}.json`), "utf8"));
const shift = (beat, by) => ({ ...beat, startFrame: beat.startFrame + by, endFrame: beat.endFrame + by, events: beat.events.map((e) => ({ ...e, startFrame: e.startFrame + by, endFrame: e.endFrame + by, holdUntilFrame: e.holdUntilFrame + by, ...(e.exitFrame === undefined ? {} : { exitFrame: e.exitFrame + by }) })) });
const sig = (ws) => ws.map((w) => [w.kind, w.item, w.recipe, w.start, w.end, w.ease].join("|"));

test("per-item events give one exact window per item", () => {
  for (const [name, kind] of [["checklist", "item"], ["flow", "item"]]) {
    const b = fx(name), ws = elementWindows(pack, b, FPS).filter((w) => w.kind === kind);
    const evs = b.events.filter((e) => typeof e.params?.item === "number");
    assert.equal(ws.length, evs.length);
    for (const e of evs) { const w = pick(ws, kind, e.params.item); assert.deepEqual([w.start, w.end, w.ease], [e.startFrame, e.endFrame, e.ease]); }
  }
});

test("a single build event is staggered: 60% windows for items, 70% for bars, last window ends with the event", () => {
  const b = fx("checklist"), one = { ...b, events: [{ ...b.events[0], startFrame: 14, endFrame: 152, params: {} }, b.events[3]] };
  const ws = elementWindows(pack, one, FPS).filter((w) => w.kind === "item");
  assert.equal(ws.length, 3);
  assert.equal(ws[0].start, 14); assert.ok(Math.abs(ws[2].end - 152) < 1e-9);
  assert.ok(Math.abs((ws[0].end - ws[0].start) - 138 * 0.6) < 1e-9);
  const bar = fx("bar"), bw = elementWindows(pack, bar, FPS).filter((w) => w.kind === "bar");
  assert.equal(bw.length, 5); assert.equal(bw[0].start, 22); assert.ok(Math.abs(bw[4].end - 44) < 1e-9);
  assert.ok(Math.abs((bw[0].end - bw[0].start) - 22 * 0.7) < 1e-9);
});

test("axes, line, count, pill, tile, callout and highlight windows are the events' own frames", () => {
  const get = (name, kind, item = null) => pick(elementWindows(pack, fx(name), FPS), kind, item);
  assert.deepEqual([get("bar", "axes").start, get("bar", "axes").end], [8, 22]);
  assert.deepEqual([get("bar", "tile").start, get("bar", "tile").end], [50, 62]);
  assert.deepEqual([get("line", "draw").start, get("line", "draw").end], [22, 52]);
  assert.deepEqual([get("line", "pill").start, get("line", "pill").end], [52, 64]);
  assert.deepEqual([get("hero", "count").start, get("hero", "count").end], [10, 36]);
  assert.deepEqual([get("callout", "callout").start, get("callout", "callout").end], [12, 22]);
  assert.deepEqual([get("callout", "highlight").start, get("callout", "highlight").end], [70, 94]);
});

test("absolute windows equal local windows plus the beat start, for any beat position", () => {
  for (const n of ["bar", "checklist", "flow", "hero", "line", "callout"]) {
    const b = fx(n), s = shift(b, 1234);
    const a = elementWindows(pack, s, FPS), l = localWindows(pack, s, FPS);
    assert.equal(a.length, l.length);
    a.forEach((w, i) => { assert.ok(Math.abs(w.start - 1234 - l[i].start) < 1e-9 && Math.abs(w.end - 1234 - l[i].end) < 1e-9, `${n} window ${i}`); });
    const base = localWindows(pack, b, FPS);
    base.forEach((w, i) => { assert.ok(Math.abs(w.start - l[i].start) < 1e-9 && Math.abs(w.end - l[i].end) < 1e-9, `${n}: local windows must not depend on where the beat sits`); });
  }
});

test("staggered flows also expose the arrow window into each later element", () => {
  const b = fx("flow"), one = { ...b, events: [{ ...b.events[0], startFrame: 14, endFrame: 160, params: {} }, b.events[3]] };
  const ar = elementWindows(pack, one, FPS).filter((w) => w.kind === "arrow");
  assert.deepEqual(ar.map((w) => w.item), [1, 2]);
  const it = pick(elementWindows(pack, one, FPS), "item", 1);
  assert.equal(ar[0].start, it.start); assert.ok(Math.abs((ar[0].end - ar[0].start) - (it.end - it.start) / 2) < 1e-9);
});

test("firstFrameAtProgress is monotone, hits the target and clamps", () => {
  for (const ease of Object.keys(pack.motion.easing)) {
    let prev = -Infinity;
    for (let p = 0; p <= 1.0001; p += 0.05) {
      const f = firstFrameAtProgress(pack, ease, 100, 140, Math.min(1, p));
      assert.ok(f >= prev - 1e-9 && f >= 100 && f <= 140, `${ease} p=${p}`); prev = f;
      if (p > 0 && p < 0.99) assert.ok(Math.abs(eased(pack, ease, f, 100, 140) - p) < 1e-4, `${ease} p=${p} lands on target`);
    }
  }
  assert.equal(firstFrameAtProgress(pack, "ease-out", 10, 20, 0), 10);
});

test("countTickFrames: strictly increasing, one per displayed value, inside the window", () => {
  for (const n of [3, 12, 47, 100, 1500]) {
    const t = countTickFrames(pack, "ease-out", 10, 46, n);
    for (let i = 1; i < t.length; i++) assert.ok(t[i] > t[i - 1]);
    assert.ok(t.length >= 1 && t.length <= Math.min(n, 37));
    assert.ok(t[0] >= 10 && t[t.length - 1] <= 46);
    const shownAt = (f) => Math.round(n * eased(pack, "ease-out", f, 10, 46));
    assert.equal(shownAt(46), n);
    for (const f of t) assert.notEqual(shownAt(f), shownAt(f - 1));
  }
});

test("no scene component keeps its own copy of the stagger or window arithmetic", () => {
  for (const f of ["ListScene", "DiagramScene", "BarScene"]) {
    const src = fs.readFileSync(path.join(ROOT, "../src/components", `${f}.tsx`), "utf8");
    assert.ok(src.includes("motion/cues.mjs"), `${f} reads cues.mjs`);
    assert.ok(!/win = dur \* 0\.[67]/.test(src), `${f} must not recompute stagger windows`);
  }
});
