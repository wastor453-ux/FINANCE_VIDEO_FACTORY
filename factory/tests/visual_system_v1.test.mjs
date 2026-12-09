import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkAtmosphere, bloomsAt, resolveRole } from "../../src/motion/atmosphere.mjs";
import { buildCameraKeys, cameraAt, motionReport, lockedShare } from "../../src/motion/life.mjs";
import { loadKits, loadPackById } from "../lib/kits.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const mkPlan = (beatFrames, withPush = true, mode = "line_chart") => {
  let f = 0; const beats = beatFrames.map((n, i) => { const b = { id: `b${i}`, mode, startFrame: f, endFrame: f + n, events: withPush ? [{ recipe: "camera_push", startFrame: f + 20, endFrame: f + n }] : [] }; f += n; return b; });
  return { fps: 30, width: 1920, height: 1080, totalFrames: f, seed: "t", style: { packId: "x" }, scenes: [{ id: "s", startFrame: 0, endFrame: f, beats }] };
};

test("every kit carries a valid atmosphere recipe and passes the pack validator", () => {
  for (const k of loadKits(ROOT).kits) {
    const { pack } = loadPackById(ROOT, k.id);
    assert.ok(pack.scene.atmosphere, `${k.id} has no atmosphere`);
    assert.deepEqual(checkAtmosphere(pack.scene.atmosphere), [], k.id);
    assert.ok(pack.scene.glass.rim, `${k.id} has no glass rim`);
  }
});

test("atmosphere recipe rules reject loud, fast or tiny blooms", () => {
  const { pack } = loadPackById(ROOT, "pale-glass"), a = pack.scene.atmosphere;
  const bad = (m) => checkAtmosphere({ ...a, blooms: [{ ...a.blooms[0], ...m }, a.blooms[1]] }).length > 0;
  assert.ok(bad({ opacity: 0.9 })); assert.ok(bad({ periodSec: 5 })); assert.ok(bad({ radiusPx: 100 })); assert.ok(bad({ role: "hotpink" })); assert.ok(bad({ driftPx: 400 }));
  assert.ok(checkAtmosphere({ ...a, blurPx: 10 }).length > 0);
});

test("blooms are deterministic, drift slowly, and follow the camera only at the parallax fraction", () => {
  const { pack } = loadPackById(ROOT, "pale-glass"), a = pack.scene.atmosphere, c = pack.color;
  assert.deepEqual(bloomsAt(100, a, c, { x: 0, y: 0 }, 30, "s"), bloomsAt(100, a, c, { x: 0, y: 0 }, 30, "s"));
  let maxV = 0, prev = bloomsAt(0, a, c, { x: 0, y: 0 }, 30, "s");
  for (let f = 1; f < 900; f++) { const n = bloomsAt(f, a, c, { x: 0, y: 0 }, 30, "s"); n.forEach((b, i) => { maxV = Math.max(maxV, Math.hypot(b.x - prev[i].x, b.y - prev[i].y) * 30); }); prev = n; }
  assert.ok(maxV < 25, `atmosphere moves ${maxV.toFixed(1)} px/s, must stay calm`);
  const b0 = bloomsAt(10, a, c, { x: 0, y: 0 }, 30, "s"), b1 = bloomsAt(10, a, c, { x: 100, y: 0 }, 30, "s");
  assert.ok(Math.abs(b0[0].x - b1[0].x - 100 * a.follow) < 1e-9);
  assert.equal(resolveRole(c, "seriesFill0"), c.series[0].fill);
  assert.throws(() => resolveRole(c, "nope"));
});

test("planned camera: locked outside meaning moves, push then pull-back finishing exactly at the beat end, no jump between beats", () => {
  const { pack } = loadPackById(ROOT, "pale-glass"), life = pack.scene.life, plan = mkPlan([300, 300, 300]), keys = buildCameraKeys(plan, life);
  assert.equal(life.mode, "planned"); assert.deepEqual(keys, buildCameraKeys(plan, life));
  const cam = (f) => cameraAt(f, keys, life, 30, "t");
  assert.equal(cam(5).zoom, 1);                                   // locked before the first push
  const mid = cam(20 + Math.round(life.planned.moveSec * 30) + 10).zoom;
  assert.ok(mid > 1.04 && mid <= 1 + life.planned.pushZoom + 1e-9, `push settled at ${mid}`);
  assert.ok(Math.abs(cam(299).zoom - 1) < 0.01, "pull-back is complete by the end of the beat");
  assert.ok(Math.abs(cam(300).zoom - 1) < 1e-6);
  for (const f of [299, 599]) assert.ok(Math.abs(cam(f).zoom - cam(f + 1).zoom) < 0.002);
  const movePx = Math.max(...Array.from({ length: 899 }, (_, f) => Math.abs(cam(f + 1).zoom - cam(f).zoom) * 30));
  assert.ok(movePx <= life.limits.planned.maxZoomPerSec, `zoom speed ${movePx}`);
});

test("planned camera skips a push that does not fit and the gate demands >= 70% locked", () => {
  const { pack } = loadPackById(ROOT, "pale-glass"), life = pack.scene.life;
  const short = buildCameraKeys(mkPlan([60, 60, 60]), life); assert.equal(short.length, 0, "short beats stay locked");
  assert.equal(lockedShare(short), 1);
  const ok = motionReport(mkPlan([300, 300, 300, 300]), life); assert.deepEqual(ok.problems, []);
  const noisy = { ...life, planned: { ...life.planned, minGapSec: 0, moveSec: 1.6, returnSec: 1.6 } }, dense = mkPlan(Array(12).fill(135));
  const keys = buildCameraKeys(dense, noisy); assert.ok(keys.length > 0 && keys.length < 24, "some pushes are granted, not all");
  assert.ok(lockedShare(keys) >= life.limits.minLockedShare, `builder budget keeps the camera locked ${(lockedShare(keys) * 100).toFixed(0)}%`);
  assert.deepEqual(motionReport(dense, noisy).problems, []);
});

test("camera_push events are positioned by the planner on beats long enough for a meaningful move (kit-wide)", () => {
  for (const k of loadKits(ROOT).kits) {
    const { pack, problems } = loadPackById(ROOT, k.id);
    assert.equal(pack.scene.life.mode, "planned", k.id);
    assert.deepEqual(problems, [], k.id);
  }
});

import fs from "node:fs";
test("flat chart world: no tilt, no ghost panel, hero bar colouring, and the scene components honour them", () => {
  const { pack } = loadPackById(ROOT, "pale-glass"), sc = pack.scene;
  assert.equal(sc.chartTiltScale, 0); assert.equal(sc.cameraPushScale, 0); assert.equal(sc.ghostPanel, 0); assert.equal(sc.barColoring, "hero");
  const src = (f) => fs.readFileSync(path.join(ROOT, "..", "src/components", f), "utf8");
  for (const f of ["LineScene.tsx", "BarScene.tsx", "ListScene.tsx", "DiagramScene.tsx"]) assert.match(src(f), /sc\.ghostPanel \?\?/, f);
  for (const f of ["LineScene.tsx", "BarScene.tsx", "HeroScene.tsx", "stage.tsx"]) assert.match(src(f), /!\(sc\.atmosphere\)/, `${f} must not paint its own glow when the atmosphere layer exists`);
  assert.match(src("BarScene.tsx"), /barColoring === "hero"/);
});
test("comparison series is part of the plan schema (data[].compare + compareLabel)", async () => {
  const schema = JSON.parse(fs.readFileSync(path.join(ROOT, "schemas/scene_plan_v2.schema.json"), "utf8"));
  const dp = schema.definitions.dataPoint.properties; assert.equal(dp.compare.type, "number"); assert.equal(dp.compareLabel.type, "string");
});
