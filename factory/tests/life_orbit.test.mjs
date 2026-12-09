import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url";
import { buildCameraKeys, cameraAt, motionReport, orbitAt } from "../../src/motion/life.mjs";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), life = JSON.parse(fs.readFileSync(path.join(ROOT, "config/styles/owner-pale-glass/style.json"), "utf8")).scene.life; life.mode = "continuous";
const modes = ["hero_number", "annotation_callout", "action_checklist", "line_chart", "bar_chart", "process_flow"];
const mkPlan = (seed, beatFrames) => { let f = 0; const beats = Array.from({ length: 24 }, (_, i) => { const b = { id: `S01B${i + 1}`, mode: modes[i % modes.length], startFrame: f, endFrame: f + beatFrames }; f += beatFrames; return b; }); return { fps: 30, seed, width: 1920, height: 1080, totalFrames: f, style: { packId: "owner-pale-glass" }, scenes: [{ id: "S01", beats }] }; };

test("the camera never stalls: long beats with alternating direction still pass the dead-motion gate, and stay under the speed limits", () => {
  for (const seed of ["a", "b", "c", "dan", "7"]) for (const bf of [240, 330, 420]) {
    const r = motionReport(mkPlan(seed, bf), life); assert.deepEqual(r.problems, [], `seed ${seed}, beat ${bf} frames: ${r.problems}`); assert.ok(r.stats.minWindowPxPerSec >= life.limits.minPxPerSec);
  }
});
test("the orbit is deterministic, switched off by orbitPx 0, and sized from the pack's own gate", () => {
  assert.deepEqual(orbitAt(3.3, life, "s"), orbitAt(3.3, life, "s")); assert.notDeepEqual(orbitAt(3.3, life, "s"), orbitAt(3.3, life, "t"));
  assert.deepEqual(orbitAt(5, { ...life, orbitPx: 0 }), { x: 0, y: 0 });
  const o = Array.from({ length: 1400 }, (_, i) => orbitAt(i / 30, life, "s")), reach = Math.max(...o.map((p) => Math.hypot(p.x, p.y))); assert.ok(reach > 5 && reach < 25, `orbit radius ${reach.toFixed(1)} px`);
  const plan = mkPlan("a", 300), keys = buildCameraKeys(plan, { ...life, orbitPx: 0 }), c0 = cameraAt(100, keys, { ...life, orbitPx: 0 }, 30, "a"), c1 = cameraAt(100, keys, life, 30, "a");
  assert.ok(Math.abs(c1.x - c0.x) > 0 || Math.abs(c1.y - c0.y) > 0);
});
