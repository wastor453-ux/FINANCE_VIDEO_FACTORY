import React from "react";
import { AbsoluteFill } from "remotion";
import { useLook, withAlpha } from "../style/StyleContext";
import { bloomsAt, checkAtmosphere } from "../motion/atmosphere.mjs";

/**
 * Brand environment layer: huge blurred colour blooms behind everything, drifting slowly and following the camera at a fraction.
 * Sits between the background image and the camera layer. Renders nothing when the pack has no `scene.atmosphere`.
 */
export const Atmosphere: React.FC<{ frame: number; cam: { x: number; y: number }; seed: string; width: number; height: number }> = ({ frame, cam, seed, width, height }) => {
  const l = useLook(), a = l.pack.scene.atmosphere;
  if (!a) return null;
  const problems = checkAtmosphere(a);
  if (problems.length) throw new Error(`style pack atmosphere is invalid: ${problems.join("; ")}`);
  const blooms = bloomsAt(frame, a, l.color, cam, l.fps, seed, width, height);
  return (
    <AbsoluteFill style={{ overflow: "hidden", pointerEvents: "none" }}>
      <AbsoluteFill style={{ filter: `blur(${l.px(a.blurPx)}px)`, transform: "scale(1.12)" }}>
        {blooms.map((b, i) => (
          <div key={i} style={{ position: "absolute", left: b.x - b.radius, top: b.y - b.radius, width: b.radius * 2, height: b.radius * 2, borderRadius: "50%", background: `radial-gradient(circle at 50% 50%, ${withAlpha(b.color, b.opacity)}, ${withAlpha(b.color, 0)} 70%)` }} />
        ))}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
