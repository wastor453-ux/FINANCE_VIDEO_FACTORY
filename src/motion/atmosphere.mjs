// Atmosphere: the brand "environment" behind every beat (huge blurred colour blooms that drift slowly and follow the camera at a fraction, so the
// scene has depth without any element competing with the data). Pure functions of (frame, pack.scene.atmosphere, camera): same input, same output.
// Every number comes from the style pack / kit (`scene.atmosphere`); a pack without the section renders the old background unchanged.
const hashStr = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** Colour roles a bloom may use. Resolved against the pack so a kit never needs hex codes in the atmosphere recipe. */
export const BLOOM_ROLES = ["canvas", "surface", "primary", "cyan", "teal", "lavender", "ink", "seriesFill0", "seriesFill1", "seriesFill2"];
export function resolveRole(color, role) {
  if (role.startsWith("seriesFill")) { const s = color.series[Number(role.slice(10))]; if (!s) throw new Error(`atmosphere: pack has no series ${role}`); return s.fill; }
  if (!BLOOM_ROLES.includes(role) || !color[role]) throw new Error(`atmosphere: unknown colour role "${role}"`);
  return color[role];
}

/** Validate the recipe (used by the style-pack checks and by the renderer, so a bad recipe fails loudly instead of rendering something odd). */
export function checkAtmosphere(a) {
  const p = [];
  if (!a) return p;
  if (!Array.isArray(a.blooms) || a.blooms.length < 2 || a.blooms.length > 6) p.push("atmosphere.blooms needs 2-6 entries");
  const L = a.limits ?? { maxOpacity: 0.55, maxDriftPx: 120, minPeriodSec: 18, maxFollow: 0.3 };
  for (const [i, b] of (a.blooms ?? []).entries()) {
    const at = `atmosphere.blooms[${i}]`;
    if (!BLOOM_ROLES.includes(b.role)) p.push(`${at}: unknown role "${b.role}"`);
    if (!(b.opacity > 0 && b.opacity <= L.maxOpacity)) p.push(`${at}: opacity ${b.opacity} outside (0, ${L.maxOpacity}]`);
    if (!(b.driftPx >= 0 && b.driftPx <= L.maxDriftPx)) p.push(`${at}: driftPx ${b.driftPx} outside [0, ${L.maxDriftPx}]`);
    if (!(b.periodSec >= L.minPeriodSec)) p.push(`${at}: periodSec ${b.periodSec} is faster than ${L.minPeriodSec} s (atmosphere must stay calm)`);
    if (!(b.xPct >= -20 && b.xPct <= 120 && b.yPct >= -20 && b.yPct <= 120)) p.push(`${at}: centre is off-canvas`);
    if (!(b.radiusPx >= 300)) p.push(`${at}: radiusPx must be at least 300 (a bloom is a huge soft shape, never a visible blob)`);
  }
  if (!(a.blurPx >= 40)) p.push("atmosphere.blurPx must be at least 40");
  if (!(a.follow >= 0 && a.follow <= L.maxFollow)) p.push(`atmosphere.follow ${a.follow} outside [0, ${L.maxFollow}]`);
  return p;
}

/** Bloom states at a frame: centre in px (relative to the frame), radius, opacity. Camera offset is applied at `follow` (parallax depth). */
export function bloomsAt(frame, atmo, color, cam = { x: 0, y: 0 }, fps = 30, seed = "", W = 1920, H = 1080) {
  const t = frame / fps, out = [];
  atmo.blooms.forEach((b, i) => {
    const r = rng(hashStr(`atmo|${seed}|${i}`)), ph = r() * 6.2832, ph2 = r() * 6.2832;
    const dx = b.driftPx * Math.sin((2 * Math.PI * t) / b.periodSec + ph), dy = b.driftPx * 0.7 * Math.sin((2 * Math.PI * t) / (b.periodSec * 1.31) + ph2);
    out.push({ x: (b.xPct / 100) * W + dx - cam.x * atmo.follow * (1 + 0.4 * (i % 2)), y: (b.yPct / 100) * H + dy - cam.y * atmo.follow * (1 + 0.4 * (i % 2)), radius: b.radiusPx, opacity: b.opacity, color: resolveRole(color, b.role) });
  });
  return out;
}

/** The glass rim: a 1 px lighter edge on the top-left of a panel plus a faint inner glow (what makes glass read as glass on a pale ground). Returns CSS box-shadow text. */
export const rimShadow = (rim, light, withAlpha) => rim ? `inset ${rim.offsetPx}px ${rim.offsetPx}px 0 0 ${withAlpha(light, rim.alpha)}, inset 0 0 ${rim.glowPx}px ${withAlpha(light, rim.glowAlpha)}` : "";
