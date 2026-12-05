// Where two curves cross on screen — the kernel's answer, and the one
// definition of "on the arc".
//
// This file is pure screen-space geometry over plain numbers. It has never
// heard of a Model, which is what lets `picking.ts` and `snapping.ts` both
// sit on top of it without either depending on the other.
//
// **Screen space, not world space**, and deliberately so. Everything that asks
// this file a question asks it in pixels: the snap prefilter measures pixel
// distance to the cursor, the tolerance for "is that a crossing I meant" is a
// pixel count, and the arc-sweep test picking already had was written against
// screen angles. The view is an orthographic projection, so a segment stays a
// segment under it, and a circle or arc seen face-on stays a circle or a
// circular arc; seen obliquely its plane makes it (part of) an ellipse, which
// reaches this file as a polyline. (Which world point a screen crossing *is*
// is no longer one inverse away in 3D — see `projection.ts`, which lifts a
// crossing back onto each curve and keeps it only where the two agree.)
//
// **The crossings are the solid kernel's** (docs/plans/kernel-answers-the-
// plane.md): the two curves are handed to its curve intersector in screen
// coordinates (src/solids/plane.ts), the same question the drawing's regions
// ask of it in a plane. There is no closed form here any more — segment,
// circle and polyline go in as the kernel's own curves and the crossings
// come back — and an arc is a circle that then filters its results by sweep.
//
// **Degenerate cases return nothing.** Parallel lines, coincident lines,
// tangent circles, a circle inside another: all of them produce either no
// crossing or a touch — which the kernel reports as the one meeting it is,
// with the two tangents agreeing there — and a touch is a *tangency*, which is
// already its own relation. Manufacturing a phantom crossing out of one would
// put a snap where the drawing says two curves touch rather than cross.

import type { Member } from "./solids/kernel.ts";
import { planeKernel } from "./solids/plane.ts";

export type Pt = [number, number];

export type Curve =
  | { kind: "segment"; a: Pt; b: Pt }
  | { kind: "circle"; c: Pt; r: number }
  /** `a0`/`a1` are screen angles of the arc's start and end; `slack` is in radians. */
  | { kind: "arc"; c: Pt; r: number; a0: number; a1: number; slack: number }
  /**
   * A curve that is none of the above on screen, as a fine chain of segments —
   * which in practice means an arc seen obliquely, whose projection is part of
   * an ellipse. See `projection.ts` for how fine (a quarter-pixel at worst) and
   * why an arc seen face-on stays an exact `arc` instead.
   */
  | { kind: "polyline"; pts: Pt[] };

/**
 * Two candidate crossings closer together than this (in screen pixels) are one
 * crossing, and one crossing is a tangency.
 *
 * A tangency the solver actually holds leaves the two roots a fraction of a
 * thousandth of a pixel apart rather than exactly zero — the residual is
 * ~1e-11 but the root *separation* goes as its square root, so an exact test
 * for a doubled root never fires on real numbers. Half a twentieth of a pixel
 * is far above that noise and far below anything a hand could aim between.
 */
export const TANGENT_EPS = 0.05;

/** Angle from a circle's centre to a point, in screen space (y-down). */
export function screenAngle(cx: number, cy: number, sx: number, sy: number): number {
  return Math.atan2(sy - cy, sx - cx);
}

/** How far counter-clockwise (in world terms) `to` is from `from`, in [0, 2pi). */
export function sweepFrom(from: number, to: number): number {
  let d = from - to; // screen angles run the other way from world angles
  while (d < 0) d += Math.PI * 2;
  while (d >= Math.PI * 2) d -= Math.PI * 2;
  return d;
}

/**
 * Is the screen angle `here` inside the arc running from `a0` to `a1`?
 *
 * The one definition of "on the arc" in the codebase. Picking asks it of the
 * cursor; intersection asks it of a candidate crossing. Two definitions would
 * eventually disagree about an arc's last few pixels, and the symptom — a snap
 * that exists but cannot be clicked, or the reverse — would be baffling.
 *
 * `slack` extends the far end of the sweep, so the very last pixels of an arc
 * are still reachable — picking's reason, and intersection's too: a crossing
 * that lands on an endpoint is on the arc.
 */
export function withinSweep(a0: number, a1: number, here: number, slack: number): boolean {
  return sweepFrom(a0, here) <= sweepFrom(a0, a1) + slack;
}

/**
 * A pixel tolerance as an angle on a rim of screen radius `r`. Tiny arcs would
 * otherwise get a slack wider than themselves, so it is capped.
 */
export function arcSlack(r: number, pixels: number): number {
  return r > 1 ? pixels / r : 0.1;
}

/**
 * Every point at which two curves cross, in screen space. Empty for the
 * degenerate cases — see the note at the top of this file.
 *
 * Order of the arguments does not matter; the result is unordered.
 */
export function intersect(p: Curve, q: Curve): Pt[] {
  const [a, b] = [memberOf(p), memberOf(q)];
  if (!a || !b) return [];
  const K = planeKernel();
  let loaded;
  try {
    loaded = K.load([a, b]);
  } catch {
    // A curve the kernel will not take — a segment of no length, a circle of no radius — crosses nothing.
    return [];
  }
  // Two curves lying along each other cross everywhere, which is not a place;
  // two roots within `TANGENT_EPS` are a touch, and so is one root with the
  // tangents agreeing (`Loaded.crossings`).
  return onArcs(onArcs(loaded.crossings(0, 1, TANGENT_EPS).points, p), q);
}

/** A screen curve as the kernel's: a polyline as the degree-one B-spline through its points. */
function memberOf(c: Curve): Member | null {
  if (c.kind === "segment") return { kind: "line", from: c.a, to: c.b };
  if (c.kind === "circle" || c.kind === "arc") return c.r > 0 ? { kind: "circle", centre: c.c, radius: c.r } : null;
  const pts = c.pts.filter((p, i) => i === 0 || p[0] !== c.pts[i - 1][0] || p[1] !== c.pts[i - 1][1]);
  if (pts.length < 2) return null;
  return {
    kind: "nurbs", degree: 1,
    knots: pts.map((_, i) => i), mults: pts.map((_, i) => (i === 0 || i === pts.length - 1 ? 2 : 1)),
    points: pts.map((p): [number, number, number] => [p[0], p[1], 1]),
  };
}

/** Drops the candidates that fall outside `curve`'s sweep, if it is an arc. */
function onArcs(candidates: Pt[], curve: Curve): Pt[] {
  if (curve.kind !== "arc") return candidates;
  return candidates.filter(([x, y]) =>
    withinSweep(curve.a0, curve.a1, screenAngle(curve.c[0], curve.c[1], x, y), curve.slack));
}
