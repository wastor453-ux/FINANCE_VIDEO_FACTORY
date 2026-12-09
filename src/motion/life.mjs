import { bezier } from "./math.mjs";
// "Life layer": one continuous virtual camera for the whole video (not per beat), plus slow background drift and a tiny handheld wobble.
// Pure functions of (plan, pack.scene.life, frame): same input, same output. Every number comes from the style pack (`scene.life`); kits scale it with `amp`.
const hashStr = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** Camera keys: one per beat (at its middle), plus the first and last frame. Push modes move in, overview modes pull back; direction and size are seeded per beat id. */
export function buildCameraKeys(plan, life) {
  if (life.mode === "planned") return buildPlannedKeys(plan, life);
  const beats = plan.scenes.flatMap((s) => s.beats), amp = life.amp ?? 1, keys = [];
  const total = plan.totalFrames ?? (beats.length ? beats[beats.length - 1].endFrame : 1);
  const push = new Set(life.pushModes ?? []);
  beats.forEach((b, i) => {
    const r = rng(hashStr(`${plan.style?.packId}|${plan.seed ?? ""}|${b.id}`)), mid = Math.round((b.startFrame + b.endFrame) / 2);
    const inward = push.has(b.mode), dir = i % 2 ? -1 : 1;
    keys.push({ f: mid, zoom: 1 + amp * (inward ? life.zoomMax * (0.65 + 0.35 * r()) : life.zoomMax * 0.2 * r()),
      x: dir * amp * life.panPx * (0.5 + 0.5 * r()), y: (r() - 0.5) * 2 * amp * life.panPx * 0.45, roll: (r() - 0.5) * 2 * amp * life.rollDeg, ox: life.focus?.[b.mode]?.[0] ?? 50, oy: life.focus?.[b.mode]?.[1] ?? 50 });
  });
  if (!keys.length) return [{ f: 0, zoom: 1, x: 0, y: 0, roll: 0, ox: 50, oy: 50 }, { f: total, zoom: 1, x: 0, y: 0, roll: 0, ox: 50, oy: 50 }];
  const first = { ...keys[0], f: 0, zoom: 1 + (keys[0].zoom - 1) * 0.3, x: -keys[0].x * 0.5, y: 0, ox: 50, oy: 50 }, last = { ...keys[keys.length - 1], f: Math.max(total, keys[keys.length - 1].f + 1) };
  return limitKeys([first, ...keys, last], life, plan.fps ?? 30);
}

/** Speed limiter: if the seeded path would move faster than the pack limits (short beats, high amp), shrink the move size, never the timing. */
function limitKeys(keys, life, fps) {
  const L = life.limits, end = keys[keys.length - 1].f, hh = life.handheldPx * (life.amp ?? 1) * 0.9, os = orbitShape(life), orbitSpeed = os.R * os.w;   // the orbit uses part of the speed budget
  const rate = (get) => { let m = 0, p = get(0); for (let f = 1; f <= end; f++) { const v = get(f); m = Math.max(m, Math.abs(v - p) * fps); p = v; } return m; };
  const ch = (k) => (f) => hermite(keys, k, f);
  const pan = Math.max(rate(ch("x")), rate(ch("y"))), zoom = rate(ch("zoom")), roll = rate(ch("roll"));
  const sp = Math.min(1, (L.maxPxPerSec * 0.8 - hh * 2.5 - orbitSpeed) / Math.max(pan, 1e-6)), sz = Math.min(1, (L.maxZoomPerSec * 0.8) / Math.max(zoom, 1e-9)), sr = Math.min(1, (L.maxRollDegPerSec * 0.8) / Math.max(roll, 1e-9));
  return keys.map((k) => ({ ...k, x: k.x * sp, y: k.y * sp, zoom: 1 + (k.zoom - 1) * sz, roll: k.roll * sr }));
}

/** Hermite spline through the keys with Catmull-Rom tangents (smooth, never stops at a key). */
function hermite(keys, key, f) {
  if (f <= keys[0].f) return keys[0][key]; const n = keys.length; if (f >= keys[n - 1].f) return keys[n - 1][key];
  let i = 0; while (keys[i + 1].f <= f) i++;
  const k0 = keys[i], k1 = keys[i + 1], h = k1.f - k0.f, u = (f - k0.f) / h;
  const m = (j) => (j <= 0 || j >= n - 1 ? 0 : (keys[j + 1][key] - keys[j - 1][key]) / (keys[j + 1].f - keys[j - 1].f));
  const m0 = m(i) * h, m1 = m(i + 1) * h;
  return (2 * u ** 3 - 3 * u ** 2 + 1) * k0[key] + (u ** 3 - 2 * u ** 2 + u) * m0 + (-2 * u ** 3 + 3 * u ** 2) * k1[key] + (u ** 3 - u ** 2) * m1;
}

/**
 * Slow circular drift on top of the keyed path. The keyed path reverses direction at beat keys, and at a reversal it nearly stops; with long beats that
 * becomes seconds of a frozen-looking frame. A circle never stops: its x and y speeds are 90 degrees apart, so the faster of the two is always at least
 * speed/sqrt(2), whatever the keyed path is doing. Size comes from the pack's own motion gate (`limits.minPxPerSec`) unless the pack sets `orbitPx`
 * (0 turns it off), so the camera can never be built to fail the gate it is checked by.
 */
function orbitShape(life) {
  const L = life.limits ?? {}, w = (2 * Math.PI) / (life.orbitPeriodSec ?? 14), R = life.orbitPx ?? ((L.minPxPerSec ?? 0) * (life.orbitMargin ?? 2.2) * Math.SQRT2) / w;
  return { w, R: R > 0 ? R * (life.amp ?? 1) : 0 };
}
export function orbitAt(t, life, seed = "") {
  const { w, R } = orbitShape(life); if (!(R > 0)) return { x: 0, y: 0 };
  const p = rng(hashStr(`orbit|${seed}`))() * 2 * Math.PI;
  return { x: R * Math.cos(w * t + p), y: R * Math.sin(w * t + p) };
}

/** Camera state at an absolute frame: { x, y (px), zoom, roll (deg) } = path + handheld wobble (slow sines with periods that never line up). */
export function cameraAt(frame, keys, life, fps = 30, seed = "") {
  const t = frame / fps, amp = life.amp ?? 1, ph = rng(hashStr(`hh|${seed}`));
  const wob = (period, p) => Math.sin((2 * Math.PI * t) / period + p * 6.2832);
  const hx = life.handheldPx * amp * (wob(7.3, ph()) + 0.6 * wob(3.1, ph())) / 1.6, hy = life.handheldPx * amp * (wob(9.1, ph()) + 0.6 * wob(4.3, ph())) / 1.6, hr = life.handheldRollDeg * amp * wob(11.7, ph());
  if (life.mode === "planned") {
    const k = life.planned.ambientScale, p = plannedAt(frame, keys);
    return { x: hx * k, y: hy * k, zoom: p.zoom, roll: hr * k, ox: p.ox, oy: p.oy };
  }
  const o = orbitAt(t, life, seed);
  return { x: hermite(keys, "x", frame) + hx + o.x, y: hermite(keys, "y", frame) + hy + o.y, zoom: hermite(keys, "zoom", frame), roll: hermite(keys, "roll", frame) + hr, ox: hermite(keys, "ox", frame), oy: hermite(keys, "oy", frame) };
}

/** CSS transform for the beat layer (foreground, moves with the camera). */
/** transform-origin for the camera layer: the camera pushes toward the beat's main item (origin follows the focus table, interpolated between beats). */
export const cameraOrigin = (c) => `${c.ox.toFixed(2)}% ${c.oy.toFixed(2)}%`;
export const cameraTransform = (c) => `translate3d(${c.x.toFixed(2)}px, ${c.y.toFixed(2)}px, 0) scale(${c.zoom.toFixed(5)}) rotate(${c.roll.toFixed(4)}deg)`;

/** Background layer: follows the camera at a fraction (depth), plus a slow drift; over-scaled so edges never show. */
export function backgroundAt(frame, cam, life, fps = 30, seed = "") {
  const t = frame / fps, amp = life.amp ?? 1, ph = rng(hashStr(`bg|${seed}`)), d = life.bgDriftPx * amp;
  const x = -cam.x * life.bgFollow + d * Math.sin((2 * Math.PI * t) / life.bgPeriodSec + ph() * 6.2832), y = -cam.y * life.bgFollow + d * 0.6 * Math.sin((2 * Math.PI * t) / (life.bgPeriodSec * 1.37) + ph() * 6.2832);
  return { x, y, scale: life.bgScale + (cam.zoom - 1) * 0.5 };
}
export const backgroundTransform = (b) => `translate3d(${b.x.toFixed(2)}px, ${b.y.toFixed(2)}px, 0) scale(${b.scale.toFixed(5)})`;

/**
 * Motion gate. Samples the camera over the whole plan and reports problems: too fast (pan, zoom, roll), or "dead" windows where the corner of the frame
 * barely moves for too long. Returns { problems, stats }.
 */
export function motionReport(plan, life) {
  const fps = plan.fps ?? 30, keys = buildCameraKeys(plan, life), L = life.limits, W = plan.width ?? 1920, H = plan.height ?? 1080, seed = String(plan.seed ?? "");
  const total = plan.totalFrames, pts = [[-W / 2, -H / 2], [W / 2, H / 2]], problems = [];
  const pos = (f) => { const c = cameraAt(f, keys, life, fps, seed); const a = (c.roll * Math.PI) / 180; return pts.flatMap(([px, py]) => [c.x + c.zoom * (px * Math.cos(a) - py * Math.sin(a)), c.y + c.zoom * (px * Math.sin(a) + py * Math.cos(a))]); };
  let maxV = 0, maxZ = 0, maxR = 0, prev = pos(0), pc = cameraAt(0, keys, life, fps, seed); const win = Math.round(fps * L.deadWindowSec), speeds = [];
  for (let f = 1; f < total; f++) {
    const p = pos(f), c = cameraAt(f, keys, life, fps, seed); let v = 0; for (let i = 0; i < p.length; i++) v = Math.max(v, Math.abs(p[i] - prev[i])); v *= fps;
    maxV = Math.max(maxV, v); maxZ = Math.max(maxZ, Math.abs(c.zoom - pc.zoom) * fps); maxR = Math.max(maxR, Math.abs(c.roll - pc.roll) * fps); speeds.push(v); prev = p; pc = c;
  }
  const LP = life.mode === "planned" ? { ...L, ...(L.planned ?? {}) } : L;   // planned moves are short eased pushes: their peak speed is higher than a drift's, so they have their own limits
  if (maxV > LP.maxPxPerSec) problems.push(`camera too fast: ${maxV.toFixed(0)} px/s (limit ${LP.maxPxPerSec})`);
  if (maxZ > LP.maxZoomPerSec) problems.push(`camera zoom too fast: ${maxZ.toFixed(3)}/s (limit ${LP.maxZoomPerSec})`);
  if (maxR > L.maxRollDegPerSec) problems.push(`camera roll too fast: ${maxR.toFixed(2)} deg/s (limit ${L.maxRollDegPerSec})`);
  if (life.mode === "planned") {
    const ls = lockedShare(keys); if (ls < L.minLockedShare) problems.push(`camera moves too often: locked only ${(ls * 100).toFixed(0)}% of the video (minimum ${(L.minLockedShare * 100).toFixed(0)}%)`);
    return { problems, stats: { maxPxPerSec: +maxV.toFixed(1), maxZoomPerSec: +maxZ.toFixed(4), maxRollDegPerSec: +maxR.toFixed(3), lockedShare: +ls.toFixed(3) } };
  }
  let worst = Infinity;
  for (let s = 0; s + win <= speeds.length; s += Math.round(fps / 2)) { let m = 0; for (let k = s; k < s + win; k++) m += speeds[k]; worst = Math.min(worst, m / win); }
  if (speeds.length >= win && worst < L.minPxPerSec) problems.push(`dead motion: average ${worst.toFixed(1)} px/s over ${L.deadWindowSec} s (minimum ${L.minPxPerSec})`);
  return { problems, stats: { maxPxPerSec: +maxV.toFixed(1), maxZoomPerSec: +maxZ.toFixed(4), maxRollDegPerSec: +maxR.toFixed(3), minWindowPxPerSec: speeds.length >= win ? +worst.toFixed(1) : null } };
}

/** Float of a card layer (px). Back plates move against the front card (opposite sign, smaller), so the layers slide over each other. */
export function floatAt(frame, life, fps = 30, layer = "front") {
  const t = frame / fps, a = life.floatPx * (life.amp ?? 1) * (layer === "back" ? -0.6 : 1), ph = layer === "back" ? 1.7 : 0;
  return a * Math.sin((2 * Math.PI * t) / life.floatPeriodSec + ph);
}
/** Glass sheen: position (percent of a 250% wide gradient) sweeping once per beat after `startSec`; null outside the sweep. */
export function sheenAt(frame, life, fps = 30) {
  const sh = life.sheen, t = frame / fps - sh.startSec; if (t < 0 || t > sh.durSec) return null;
  const u = t / sh.durSec, e = u * u * (3 - 2 * u); return { pos: 100 - 100 * e, alpha: sh.alpha * Math.sin(Math.PI * u) };
}

// ---- Planned camera (mode "planned") -----------------------------------------------------------------------------------------------------------
// Research-pack rule: the camera is LOCKED by default and moves only for meaning. Each beat that carries a `camera_push` event gets one push toward its focus
// point (cubic-bezier(0.16,1,0.3,1), 1.2-1.6 s) and one calm pull-back that finishes exactly at the beat's end. Everything else is locked, apart from a tiny
// ambient wobble so the frame never looks frozen. Segments are plain data: [{ f0, f1, zoom, ox, oy, ease }]; state between segments is the previous target.
const PLAN_EASE = { push: [0.16, 1, 0.3, 1], back: [0.65, 0, 0.35, 1] };
export function buildPlannedKeys(plan, life) {
  const P = life.planned, fps = plan.fps ?? 30, mv = Math.round(P.moveSec * fps), ret = Math.round(P.returnSec * fps), segs = [];
  let rest = 1, minGap = Math.round(P.minGapSec * fps), lastEnd = -1e9, moved = 0;
  const budget = 1 - (life.limits?.minLockedShare ?? 0.7) - 0.04;           // share of the video the camera may spend moving (with a safety margin below the gate)
  for (const b of plan.scenes.flatMap((s) => s.beats)) {
    const e = b.events.find((x) => x.recipe === "camera_push"); if (!e) continue;
    const f0 = Math.max(e.startFrame, lastEnd + minGap), f1 = f0 + mv, b0 = b.endFrame - ret;
    if (f1 > b0) continue;                                                  // not enough room for push + calm pull-back inside this beat: stay locked
    if (moved + (f1 - f0) + ret > budget * b.endFrame) continue;           // cumulative budget: the camera moves only where it has "earned" it, so most of the video is locked
    const zoom = 1 + (life.amp ?? 1) * P.pushZoom, [ox, oy] = life.focus?.[b.mode] ?? [50, 50];
    segs.push({ f0, f1, zoom, ox, oy, ease: "push" }, { f0: b0, f1: b.endFrame, zoom: rest, ox, oy, ease: "back" }); lastEnd = b.endFrame; moved += (f1 - f0) + ret;
  }
  segs.planned = true; segs.total = plan.totalFrames ?? (plan.scenes.at(-1)?.endFrame ?? 1);
  return segs;
}
function plannedAt(frame, segs) {
  let zoom = 1, ox = 50, oy = 50;
  for (const s of segs) {
    if (frame < s.f0) break;
    const u = frame >= s.f1 ? 1 : (frame - s.f0) / (s.f1 - s.f0), e = bezier(PLAN_EASE[s.ease])(u);
    zoom = zoom + (s.zoom - zoom) * e; ox = s.ox; oy = s.oy;
  }
  return { zoom, ox, oy };
}
/** Share of the video (0..1) during which the planned camera is not moving. */
export function lockedShare(segs) { let moving = 0; for (const s of segs) moving += s.f1 - s.f0; return 1 - moving / Math.max(1, segs.total); }
