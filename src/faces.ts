// The faces of a solid — read off its live geometry every frame, stored
// nowhere.
//
// An extrude is real geometry (see `extrude` in operations.ts): twins, walls
// and a depth dimension. Its *faces* are not. They are what is filled between
// those pieces, recomputed from wherever the pieces are now, so a face can
// never disagree with the edges drawn over it: drag a lid corner, `set` the
// depth, and the faces are simply where the geometry is on the next frame.
//
// A pure function of (model, view), glyphs.ts's kind: no canvas, no state, and
// so testable without a browser. **This file says what the faces are; it does
// not draw them.** facelayer.ts does — by WebGL with a depth test where the
// browser has it, which answers per pixel which face is in front, and by the
// painter's (`facesToDraw`, the one sort left here) where it has not.
//
// **What a solid's faces are.** Two caps — the profile and the lid — each one
// set of outlines, every loop in the profile, filled **even-odd**, so a hole
// is empty and an island in a hole is solid with no triangulation and no rule
// about nesting anywhere. And one wall per profile member: a quad between a
// line and its twin, and between an arc or circle and its twin a ruled strip,
// sampled at the resolution the curve is drawn at (`arcSegments`), one quad per
// piece — and each piece carrying the round surface's own normal at its
// corners (`Face.vertexNormals`), so the wall shades round *across* its
// pieces too, not as a stack of flat strips (the owner, 2026-11-23:
// *"rendering of curved surfaces is piecemeal not smooth"*). A member that is a *portion* of its entity (a region split by a
// crossing or a T) is drawn between its two points as they are now — never
// over a span found when the region was, which a drag would leave behind — so
// the base cap and its walls end exactly where the twins and wall lines stand.
// Every face is planar, which is all a depth buffer needs of it: a convex one
// is its own triangle fan, and anything else is filled by the stencil method
// with no triangulator (see facelayer.ts).
//
// **Which way a face faces** is computed, not assumed. A cap's outward normal
// is the sketch frame's +z, toward the lid for the lid and away for the
// profile. A wall's is in the sketch plane, square to its edge, on the side the
// solid is not — which side that is comes from the loop's own winding (signed
// area about +z) and how deep it is nested (inside an even number of the other
// loops, it bounds material on its inside; an odd number, a hole). Nothing
// about the order the members were found in is trusted.
//
// **Back faces culled, lit from the eye** (`visibleFaces`). A face whose
// outward normal points away from the viewer is behind its solid and is left
// out; the rest are shaded by a headlight: Lambert's cosine with the light
// along the line of sight (`toward`). Not a world light: there is no world
// frame to hang one in, and a light fixed to the kernel's axes would be the
// gauge showing through again. A face square to the viewer is brightest; one
// seen edge-on goes dark, which is what makes a turned solid read as one.
// Which of the visible faces is in front is not this file's question any more:
// a depth buffer answers it exactly, for interpenetrating solids and a sweep
// that wraps round in front of its own cap alike, which no order of whole
// faces could (measured: docs/plans/display-depth.md).
//
// **Faces are display only.** They never pick, snap, box or wear a glyph —
// the entities do all of that, drawn *over* the faces — but a face is opaque
// to them: in the default shaded view what is behind one is neither drawn nor
// aimed at (occlusion.ts, viewmode.ts). A click on a face is a click on
// whatever visible entity is near it, or on nothing — except for a tool that
// asks for faces (`ToolContext.pickSolid`, solidpick.ts: the dimension tool),
// which gets the front face where nothing else is under the hand, by `name`.
//
// **A face says which of its sides are the solid's edges** (`Face.edges`): a
// cap's outlines all round, a wall's base and twin sides and its side at a
// profile vertex, a sweep's rims and its vertices' circles — never a seam
// between two pieces of one round surface. The face layer draws a fine dark
// line along them, as part of the solid, which is what outlines a body whose
// own edges the shaded view leaves quiet (quiet.ts).
//
// **A revolve's faces are the same machinery with more of them derived** (see
// `revolveFaces`). Its surface is not finitely many entities, so there is no
// twin to draw a wall between: each piece of the profile is swept round the
// axis in steps, a ring of quads, from the live profile and axis and the angle
// dimension's value. Caps only for a partial revolve, even-odd as an extrude's;
// normals the profile's own, turned; the same culling and headlight.

import { isClosedEntity, type FeatureEntry, type Model, type Portion, type ProfileMember } from "./model.ts";
import { arcPoint, arcSamples, arcSegments, frameReach, portionAngles } from "./arcgeom.ts";
import { curveFrame, curvePath, featurePlane, planeAxes } from "./curveplane.ts";
import { domain, pointAt, sampleParams } from "./bspline.ts";
import { axisReader, turnMatrix } from "./relations/revolution.ts";
import { extrusionChord, lidReach } from "./relations/extrusion.ts";
import { featureOutline } from "./regions.ts";
import { depth, viewAxes, worldToScreen, type View } from "./view.ts";
import { cross3, dot3, lift3, sub3, unit3 } from "./vec3.ts";

/** One face of a solid, in the world. */
export interface Face {
  feature: string;
  /**
   * `base` is the profile's own cap; `lid` an extrude's far cap and `end` a
   * partial revolve's; `wall` every piece of the surface between them.
   */
  kind: "base" | "lid" | "end" | "wall";
  /**
   * Closed outlines, world coordinates. A cap has one per profile loop and is
   * filled even-odd; a wall piece has one, a quad.
   */
  outlines: number[][][];
  /** Outward, unit length. */
  normal: number[];
  /** Where it is: the mean of its outline's points (a cap's, the outer loop's) — what the painter's fallback sorts by. */
  centroid: number[];
  /**
   * The parts of its outline that are **edges of the solid**, as open world
   * polylines — what the face layer draws its fine edge line along. A cap's
   * outlines are edges all the way round; a wall piece's are its base and twin
   * sides, and a side across the wall only at a profile vertex. The seams
   * between the pieces a curved wall or a sweep is drawn in are not edges:
   * they are where one flat piece of a round surface meets the next, and a
   * line there would draw the tessellation, not the solid. Nor is the line a
   * whole circle's wall would close on, or a full turn's profile: neither
   * has a vertex, so there is no edge for the line to be at.
   */
  edges: number[][][];
  /**
   * **A piece of a curved surface** carries the surface's own unit normal at
   * each of its outline's vertices — a cylinder wall's radial direction at
   * each quad corner, a kernel cylinder's area-weighted mean over the
   * triangles of that one kernel face meeting there — so the shade can be
   * worked out per vertex and blended across the piece (`VisibleFace.shades`,
   * facelayer.ts), and a cylinder drawn in 10° strips reads as one round
   * surface and not as the strips. Absent on a flat face, which has nothing
   * to smooth: a cap, a wall swept from a line, a kernel plane. Never shared
   * across two faces of the solid — a box's corner stays sharp and a
   * cylinder's rim stays a crease. `normal` is still what culls the face and
   * what the painter's fallback and picking read.
   */
  vertexNormals?: number[][][];
  /**
   * The face's name as the solid kernel names it (src/solids/naming.ts) —
   * `e1.base`, `e1.lid`, `e1.m3` for every piece of the wall member 3 swept —
   * so a face picked here and one the kernel built answer to one name
   * (docs/plans/smart-dimension.md). A kernel face carries its record's.
   */
  name?: string;
}

/** A face as the painter's fallback fills it this frame. */
export interface DrawnFace {
  feature: string;
  kind: Face["kind"];
  /** Screen outlines, one subpath each, filled even-odd. */
  outlines: [number, number][][];
  /** Its `edges` on screen, stroked over its fill in the solid's edge ink. */
  edges: [number, number][][];
  /** Lambert's cosine against the line of sight: 0 edge-on, 1 square to the viewer. */
  shade: number;
  /** Its centroid's depth, larger nearer — what the painter's sorts by; the list is ascending. */
  depth: number;
}

/**
 * A member's points in its own direction — a line's two ends, an arc or
 * circle sampled as it is drawn (`segments` forces the count, so a twin is
 * sampled piece for piece with its base). Null if it cannot be laid out.
 *
 * `span` draws only that part of it: fractions of the entity in its own
 * direction, as loops.ts measures a member's portion (a circle from its
 * frame's +x, so `curveFrame`'s parameter is the same one).
 */
function memberPath(model: Model, name: string, scale: number, segments?: number,
                    span: [number, number] | null = null): number[][] | null {
  const e = model.entities.get(name);
  if (!e) return null;
  if (e.kind === "line") {
    const [a, b] = [lift3(model.coords(e.refs[0])), lift3(model.coords(e.refs[1]))];
    if (!span) return [a, b];
    return span.map((t) => a.map((x, i) => x + t * (b[i] - x)));
  }
  // A curve laid out by an exact B-spline (a spline): sampled as it is drawn,
  // every chord within a quarter pixel (`pathFractions`).
  if (curvePath(model, e)) return pathAt(model, name, pathFractions(model, name, scale, span));
  const f = curveFrame(model, e);
  if (!f) return null;
  if (!span) return arcSamples(f, segments ?? arcSegments(f.sweep, frameReach(f) * scale));
  const [t0, t1] = span.map((t) => t * f.sweep);
  const n = segments ?? arcSegments(t1 - t0, frameReach(f) * scale);
  return Array.from({ length: n + 1 }, (_, k) => arcPoint(f, t0 + ((t1 - t0) * k) / n));
}

/**
 * Where along a B-spline member it is drawn, as fractions of its parameter:
 * the quarter-pixel samples (../bspline.ts's `sampleParams`) of the part
 * `span` says — the whole of it when null; a span past 1 runs on round a
 * closed one. Fractions, so a twin — the same curve moved, its knots the
 * same — is sampled at the same ones and its wall's quads pair up with its
 * base's even mid-drag, before the solve has made it exactly the same.
 */
function pathFractions(model: Model, name: string, scale: number, span: [number, number] | null): number[] {
  const path = curvePath(model, model.entities.get(name)!);
  if (!path) return [];
  const [lo, hi] = domain(path.curve);
  const all = sampleParams(path.curve, 0.25 / Math.max(scale, 1e-9)).map((u) => (u - lo) / (hi - lo));
  if (!span) return all;
  const [a, b] = span;
  // The samples inside the span, on every turn it covers, with its two ends.
  const inside: number[] = [a];
  for (let turn = Math.floor(a); turn <= Math.ceil(b); turn++) {
    for (const f of all) { const t = turn + f; if (t > a && t < b) inside.push(t); }
  }
  inside.push(b);
  return inside.sort((x, y) => x - y);
}

/** A B-spline member's points at fractions of its parameter (a closed one's past 1 round again), three coordinates each. */
function pathAt(model: Model, name: string, fractions: readonly number[]): number[][] | null {
  const path = curvePath(model, model.entities.get(name)!);
  if (!path) return null;
  const [lo, hi] = domain(path.curve);
  return fractions.map((f) => {
    const g = path.closed ? f - Math.floor(f) + (f > 0 && f === Math.floor(f) ? 1 : 0) : Math.min(1, Math.max(0, f));
    return lift3(pointAt(path.curve, lo + g * (hi - lo)));
  });
}

/** A loop member as `loopOutlines` takes it: a name for the whole entity, or loops.ts's member with its `span`. */
export type OutlineMember = string | { name: string; span: [number, number] | null };

const gap = (a: number[], b: number[]) => Math.hypot(...sub3(a, b));

/**
 * Which way to walk each path so the loop closes — by position, nearest end to
 * nearest end, trying the first path both ways and keeping the tighter
 * closure. Positional on purpose: this draws what is there, and a loop whose
 * join a deletion has since opened should still draw as nearly closed as it is,
 * rather than refuse to draw.
 */
function orient(paths: number[][][]): boolean[] {
  if (paths.length === 1) return [false];
  let best: { flips: boolean[]; total: number } | null = null;
  for (const first of [false, true]) {
    const flips = [first];
    const start = first ? paths[0][paths[0].length - 1] : paths[0][0];
    let end = first ? paths[0][0] : paths[0][paths[0].length - 1];
    let total = 0;
    for (let i = 1; i < paths.length; i++) {
      const p = paths[i];
      const [fwd, back] = [gap(p[0], end), gap(p[p.length - 1], end)];
      const flip = back < fwd;
      flips.push(flip);
      total += Math.min(fwd, back);
      end = flip ? p[0] : p[p.length - 1];
    }
    total += gap(end, start);
    if (!best || total < best.total) best = { flips, total };
  }
  return best!.flips;
}

/** Paths walked as `flips` says, joined into one closed outline (shared joints once). */
function joined(paths: number[][][], flips: boolean[]): number[][] {
  const out: number[][] = [];
  paths.forEach((p, i) => {
    const q = flips[i] ? p.slice().reverse() : p;
    for (let k = out.length ? 1 : 0; k < q.length; k++) out.push(q[k]);
  });
  // A closed walk ends where it began; the path closes itself.
  if (out.length > 1 && gap(out[0], out[out.length - 1]) < 1e-12) out.pop();
  return out;
}

/** An outline as a path that goes all the way round: its first point again at the end. */
const closedPath = (o: number[][]) => (o.length ? [...o, o[0]] : o);

/**
 * Whether a profile member has vertices at its ends — every member but a whole
 * circle, or a kind declared closed (model.ts's `EntityKindSpec.closed`), which closes on itself with no corner, so its wall has no
 * wall line and its sweep no edge but its rims. (A closed curve's samples start
 * somewhere on it; a line drawn there was a seam the solid does not have —
 * looked at, docs/plans/sketch-shapes.md.)
 */
function hasVertices(model: Model, m: ProfileMember): boolean {
  const e = typeof m === "string" ? model.entities.get(m) : undefined;
  return !e || !isClosedEntity(e);
}

const mean = (pts: number[][]) => [0, 1, 2].map((i) => pts.reduce((s, p) => s + p[i], 0) / pts.length);

/** Points of a plane as (u, v) — for winding and nesting, which are questions about a flat drawing. */
function flatten(pts: number[][], origin: number[], u: number[], v: number[]): [number, number][] {
  return pts.map((p) => { const d = sub3(p, origin); return [dot3(d, u), dot3(d, v)]; });
}

function signedArea(pts: [number, number][]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [a, b] = [pts[i], pts[(i + 1) % pts.length]];
    s += a[0] * b[1] - a[1] * b[0];
  }
  return s / 2;
}

/** Even-odd: whether a ray from `p` crosses `poly` an odd number of times. */
function inPolygon(poly: [number, number][], p: [number, number]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = [poly[i], poly[j]];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/**
 * The outlines of a set of loops, as they are drawn: each loop's members
 * walked closed, arcs sampled at `scale`. What the extrude tool previews a
 * region with, as well as what a cap is filled with. A member that is part of
 * its entity is drawn as that part, so a region split by a crossing or a T
 * is outlined exactly — the outline stops where the region does.
 */
export function loopOutlines(model: Model, loops: OutlineMember[][], scale: number): number[][][] {
  return loops.map((members) => {
    const paths = members.map((m) => (typeof m === "string" ? memberPath(model, m, scale) : memberPath(model, m.name, scale, undefined, m.span)))
      .filter((p): p is number[][] => p !== null);
    return paths.length ? joined(paths, orient(paths)) : [];
  }).filter((o) => o.length > 2);
}

/**
 * Every face of one feature, in the world — or none, when its geometry cannot
 * be laid out (a collapsed sketch frame, a curve with an end on its centre):
 * a renderer must not throw, and a solid that cannot be drawn should cost its
 * own faces and nothing else.
 */
export function featureFaces(model: Model, f: FeatureEntry, scale: number): Face[] {
  return f.kind === "revolve" ? revolveFaces(model, f, scale) : extrudeFaces(model, f, scale);
}

/**
 * A portion of a feature's profile, in its entity's own direction: the line
 * between its two points, or the part of the arc or circle between them,
 * sampled as drawn. Read off where the two points are **now** where both are
 * points, so the cap and the walls stop exactly at the points the twins and
 * walls stand on, however the geometry has moved since; and off its `span`
 * where an end is a crossing — a span the outline was read with this very
 * frame (regions.ts, `featureOutline`), never one found earlier. Null when it
 * cannot be laid out.
 */
function portionPath(model: Model, p: Portion, scale: number): number[][] | null {
  const e = model.entities.get(p.name);
  if (!e) return null;
  const [a, b] = [p.from, p.to].map((v) => (v !== null && model.entities.get(v)?.kind === "point" ? lift3(model.coords(v)) : null));
  if (!a || !b) return p.span ? memberPath(model, p.name, scale, undefined, p.span) : null;
  if (e.kind === "line") return [a, b];
  const f = curveFrame(model, e);
  if (!f) return null;
  const [t0, t1] = portionAngles(f, a, b);
  const n = arcSegments(t1 - t0, frameReach(f) * scale);
  const path = Array.from({ length: n + 1 }, (_, k) => arcPoint(f, t0 + ((t1 - t0) * k) / n));
  // Its ends are the points themselves, not their shadows on a rim a solve
  // has not quite reached: the cap closes where the walls stand.
  path[0] = a;
  path[n] = b;
  return path;
}

/** A profile member's path: the whole entity, or the portion. */
function profileMemberPath(model: Model, m: ProfileMember, scale: number): number[][] | null {
  return typeof m === "string" ? memberPath(model, m, scale) : portionPath(model, m, scale);
}

/**
 * A profile's paths, loop by loop, member by member, each sampled as drawn —
 * and, when `moved` is given, the same paths moved as the feature moves its
 * profile to its far end: by the chord for an extrude, turned for a revolve.
 * **The far end is the profile moved, by definition** — the one thing the
 * extrusion and the revolution hold every twin to — so it is drawn as that,
 * sample for sample with its base, whether or not a twin entity stands there:
 * a portion running to a crossing has none (docs/plans/cut-keeps-no-points.md),
 * and a rim drawn from its twin would have had nothing to draw. Null when
 * any of it cannot be laid out.
 */
function profilePaths(model: Model, loops: ProfileMember[][], scale: number, moved: ((p: number[]) => number[]) | null):
  { base: number[][][][]; twin: number[][][][] | null } | null {
  const base: number[][][][] = [];
  const twin: number[][][][] = [];
  for (let i = 0; i < loops.length; i++) {
    const b: number[][][] = [];
    const t: number[][][] = [];
    for (let k = 0; k < loops[i].length; k++) {
      const bp = profileMemberPath(model, loops[i][k], scale);
      if (!bp) return null;
      b.push(bp);
      if (moved) t.push(bp.map(moved));
    }
    base.push(b);
    twin.push(t);
  }
  return { base, twin: moved ? twin : null };
}

/**
 * How an extrude moves its profile to its lid: by its chord as it stands —
 * the chord pair's twin less its base (relations/extrusion.ts), which every
 * twin is held to — or, before the solve has made one, the plane's normal
 * times the reach the depth says.
 */
function extrudeMove(model: Model, f: Extract<FeatureEntry, { kind: "extrude" }>, n: number[]): ((p: number[]) => number[]) | null {
  let chord = extrusionChord(model, f.depth);
  if (!chord) {
    const d = model.relations.get(f.depth)?.args[1];
    if (typeof d !== "number" || !Number.isFinite(d)) return null;
    const reach = lidReach(model, f.depth, d);
    chord = n.map((c) => c * reach);
  }
  const c = chord;
  return (p) => p.map((x, i) => x + c[i]);
}

/**
 * The outline a feature is drawn from: its region's boundary as the drawing
 * stands (regions.ts), or nothing — for a region empty as the drawing stands,
 * whose feature cuts nothing, and for one that cannot be laid out, which costs
 * its own faces and no more (the render loop's rule).
 */
function outlineOf(model: Model, f: FeatureEntry): ProfileMember[][] {
  try {
    return featureOutline(model, f);
  } catch {
    return [];
  }
}

/**
 * Which way is out of the material at each loop's edges, read flat in the
 * sketch plane: +1 when a loop's outside is on its right as walked (edge ×
 * +z), −1 when on its left. From the loop's winding (signed area about +z) and
 * how deeply it is nested in the profile's other loops — inside an even number
 * it bounds material on its inside, an odd number and it is a hole. Nothing
 * about the order the members were found in is trusted.
 */
function outwardSigns(outlines: number[][][], plane: { u: number[]; v: number[] }): number[] {
  const origin = outlines[0][0];
  const flat = outlines.map((o) => flatten(o, origin, plane.u, plane.v));
  return outlines.map((_, i) => {
    const winding = signedArea(flat[i]) < 0 ? -1 : 1;
    // Nesting from a point *on* the loop (a segment's midpoint), so a loop
    // touching another at a vertex is not miscounted at the touch.
    const [a, b] = [flat[i][0], flat[i][1]];
    const probe: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const depthIn = flat.reduce((n, other, k) => n + (k !== i && inPolygon(other, probe) ? 1 : 0), 0);
    // Material on the loop's left (counter-clockwise, not a hole) puts the
    // outside on its right, which is edge × +z.
    return winding * (depthIn % 2 === 0 ? 1 : -1);
  });
}

/**
 * The surface normals at a **curved** profile member's samples, in its plane
 * — what a wall swept from it carries at each quad corner (`Face.vertexNormals`),
 * so the wall shades as the round surface it stands for and not as its
 * pieces. A conic's is read off its frame exactly, the gradient of its
 * implicit form, `(d·u / r²) u + (d·v / rv²) v` — the radial direction for a
 * circle or an arc, and still the true normal where the frame's two
 * semi-axes differ (`rv`). A B-spline's is the
 * bisector of its two chord normals at the sample (one chord at an open end):
 * within a fraction of a degree at quarter-pixel chords. Unoriented — each
 * is turned to its quad's own outward side where the quad is made (`facing`),
 * so nothing about the loop's winding is repeated here. Null for a line,
 * whose wall is flat and stays flat-shaded, and for anything that cannot be
 * laid out.
 */
function memberNormals(model: Model, m: ProfileMember, path: number[][], z: number[]): number[][] | null {
  const e = model.entities.get(typeof m === "string" ? m : m.name);
  if (!e || e.kind === "line" || path.length < 2) return null;
  if (!curvePath(model, e)) {
    const f = curveFrame(model, e);
    if (!f) return null;
    const [r2, rv2] = [f.r * f.r, (f.rv ?? f.r) * (f.rv ?? f.r)];
    const out: number[][] = [];
    for (const p of path) {
      const d = sub3(p, f.center);
      const [a, b] = [dot3(d, f.u) / r2, dot3(d, f.v) / rv2];
      const n = unit3([0, 1, 2].map((i) => a * f.u[i] + b * f.v[i]));
      if (!n) return null; // a sample on the centre: no normal to speak of
      out.push(n);
    }
    return out;
  }
  const chords = Array.from({ length: path.length - 1 }, (_, k) => unit3(cross3(sub3(path[k + 1], path[k]), z)));
  if (chords.some((c) => !c)) return null;
  const closed = gap(path[0], path[path.length - 1]) < 1e-12;
  const last = chords.length - 1;
  return path.map((_, k) => {
    const before = k > 0 ? chords[k - 1] : closed ? chords[last] : null;
    const after = k < chords.length ? chords[k] : closed ? chords[0] : null;
    const sum = before && after ? before.map((c, i) => c + after![i]) : (before ?? after)!;
    return unit3(sum) ?? (after ?? before)!;
  });
}

/** `n` on the side of `toward`: a member's unoriented normal turned to its quad's outward side. */
const facing = (n: number[], toward: number[]): number[] => (dot3(n, toward) < 0 ? n.map((c) => -c) : n);

/** A wall quad's four corner normals, from the member's at its two base samples: constant along a ruling, so the lid's are the base's. */
function quadNormals(vn: readonly number[][] | null, k: number, outward: number[]): { vertexNormals: number[][][] } | Record<string, never> {
  if (!vn) return {};
  const [a, b] = [facing(vn[k], outward), facing(vn[k + 1], outward)];
  return { vertexNormals: [[a, b, b, a]] };
}

/** The kernel's name for the wall loop `i`'s member `j` swept: members are counted loop by loop over the outline drawn (naming.ts). */
function memberFace(f: FeatureEntry, loops: readonly (readonly ProfileMember[])[], i: number, j: number): string {
  let k = j;
  for (let l = 0; l < i; l++) k += loops[l].length;
  return `${f.name}.m${k}`;
}

/** An extrude's faces: the profile's cap, the lid's, and a wall per member piece. */
function extrudeFaces(model: Model, f: Extract<FeatureEntry, { kind: "extrude" }>, scale: number): Face[] {
  // Its depth deleted, it builds nothing — and says so in the organiser (`unbuilt`).
  if (f.unbuilt !== undefined) return [];
  const axes = featurePlane(model, f); // the solid's own plane, square to its chord (profiles-held.md)
  if (!axes) return [];
  const z = axes.n;
  const loops = outlineOf(model, f);
  if (!loops.length) return [];
  const moved = extrudeMove(model, f, z);
  if (!moved) return [];
  const paths = profilePaths(model, loops, scale, moved);
  if (!paths) return [];
  const lid = paths.twin!;
  // A symmetric extrude's lid stands half its depth above the sketch, and its
  // base as far below: each base sample mirrored through the sketch from its
  // twin's (docs/plans/solid-tools-intuitive.md). The base cap has no entities
  // of its own — the sketch is the mid-plane — so it is drawn, never stored,
  // as a revolve's surface is.
  const base = f.extent === "symmetric"
    ? paths.base.map((loop, i) => loop.map((path, j) => path.map((p, k) => p.map((c, x) => 2 * c - lid[i][j][k][x]))))
    : paths.base;
  // **An open extrude** (docs/plans/linked-profiles.md): an edge of its
  // profile is gone from both profiles, so there is no region to cap. What is
  // left is swept as an edge extrude sweeps it — a wall per surviving member,
  // base to twin — and drawn as an **open surface**: no base, no lid, and each
  // wall from both sides, since a sheet has no inside to turn its back on.
  if (f.open) {
    const sheets: Face[] = [];
    base.forEach((loop, i) => loop.forEach((b, j) => {
      const t = lid[i][j];
      const cornered = hasVertices(model, loops[i][j]);
      const vn = memberNormals(model, loops[i][j], b, z);
      const last = b.length - 1;
      for (let k = 0; k + 1 < b.length; k++) {
        const quad = [b[k], b[k + 1], t[k + 1], t[k]];
        const n = unit3(cross3(sub3(b[k + 1], b[k]), z));
        if (!n) continue;
        const edges = [[b[k], b[k + 1]], [t[k], t[k + 1]]];
        if (cornered && k === 0) edges.push([b[0], t[0]]);
        if (cornered && k + 1 === last) edges.push([b[last], t[last]]);
        for (const side of [1, -1]) {
          const normal = n.map((c) => side * c);
          sheets.push({ feature: f.name, kind: "wall", outlines: [quad], normal, centroid: mean(quad), edges, name: memberFace(f, loops, i, j), ...quadNormals(vn, k, normal) });
        }
      }
    }));
    return sheets;
  }
  const flips = base.map(orient);
  const baseOutlines = base.map((p, i) => joined(p, flips[i]));
  const lidOutlines = lid.map((p, i) => joined(p, flips[i]));
  if (baseOutlines.some((o) => o.length < 3)) return [];

  // Which way the lid went: its centre against the profile's, along +z.
  const [baseMid, lidMid] = [mean(baseOutlines[0]), mean(lidOutlines[0])];
  const up = dot3(sub3(lidMid, baseMid), z) < 0 ? -1 : 1;
  const faces: Face[] = [
    { feature: f.name, kind: "base", outlines: baseOutlines, normal: z.map((c) => -up * c), centroid: baseMid, edges: baseOutlines.map(closedPath), name: `${f.name}.base` },
    { feature: f.name, kind: "lid", outlines: lidOutlines, normal: z.map((c) => up * c), centroid: lidMid, edges: lidOutlines.map(closedPath), name: `${f.name}.lid` },
  ];

  const signs = outwardSigns(baseOutlines, axes);
  base.forEach((loop, i) => loop.forEach((path, j) => {
    const flip = flips[i][j];
    const b = flip ? path.slice().reverse() : path;
    const t = flip ? lid[i][j].slice().reverse() : lid[i][j];
    const cornered = hasVertices(model, loops[i][j]);
    // A curved member's wall carries the surface's normal at each corner.
    const vn = memberNormals(model, loops[i][j], b, z);
    const last = b.length - 1;
    for (let k = 0; k + 1 < b.length; k++) {
      const quad = [b[k], b[k + 1], t[k + 1], t[k]];
      const n = unit3(cross3(sub3(b[k + 1], b[k]), z));
      if (!n) continue; // a piece of no length faces nowhere
      // The wall line at a profile vertex is an edge; a seam between two
      // pieces of one curved wall is not.
      const edges = [[b[k], b[k + 1]], [t[k], t[k + 1]]];
      if (cornered && k === 0) edges.push([b[0], t[0]]);
      if (cornered && k + 1 === last) edges.push([b[last], t[last]]);
      const normal = n.map((c) => signs[i] * c);
      faces.push({ feature: f.name, kind: "wall", outlines: [quad], normal, centroid: mean(quad), edges, name: memberFace(f, loops, i, j), ...quadNormals(vn, k, normal) });
    }
  }));
  return faces;
}

/**
 * A revolve's faces: every piece of every profile member swept round the axis
 * in angular steps — a ring of quads per piece — and, for a partial revolve
 * only, the two caps (the profile, and the end face), each even-odd as an
 * extrude's are, so a hole in the profile turns into a tunnel and an island in
 * it into a ring inside the tunnel.
 *
 * **The steps are sized from the swept radius**: as many as `arcSegments` gives
 * the farthest point of the profile from the axis at this zoom, so the outer
 * rim of the sweep is drawn as finely as a circle of that radius would be and
 * everything nearer the axis — which turns through the same angle on a smaller
 * circle — more finely still. One step count for the whole solid, so the rings
 * of neighbouring members meet edge to edge with no crack between them.
 *
 * **Normals are the profile's, turned.** A surface of revolution's normal at a
 * point is the profile's own in-plane normal there, turned about the axis —
 * which is why the axis must lie in the profile's plane — so each quad faces
 * the way its piece of the profile faces (`outwardSigns`, extrude's rule),
 * turned to the middle of its step. A piece lying on the axis sweeps nothing
 * and is skipped; one meeting the axis at an end sweeps a fan whose quads close
 * to a point there — the solid closed on its axis, as a sphere or a cone is.
 *
 * **The caps**: the start cap faces back against the sweep, the end cap on along
 * it, turned through the angle. The angle is the dimension's; the end cap and
 * the last ring of every wall are read off the end face's live twins, so the
 * surface meets the edges drawn over it however the end face got where it is.
 */
function revolveFaces(model: Model, f: Extract<FeatureEntry, { kind: "revolve" }>, scale: number): Face[] {
  const plane = featurePlane(model, f);
  if (!plane) return [];
  const theta = model.relations.get(f.angle)?.args[1];
  if (typeof theta !== "number" || !Number.isFinite(theta) || theta === 0) return [];
  const axis = axisReader(model, f.axis).read();
  const k = axis.dir;
  if (k.every((c) => c === 0)) return [];
  const partial = f.twins.length > 0;
  // A twin rim's samples start where its base's first one turns to.
  const whole = turnMatrix(k, theta);
  const turned = (p: number[]) => {
    const v = sub3(p, axis.origin);
    return [0, 1, 2].map((r) => axis.origin[r] + whole[r][0] * v[0] + whole[r][1] * v[1] + whole[r][2] * v[2]);
  };
  const loops = outlineOf(model, f);
  if (!loops.length) return [];
  const paths = profilePaths(model, loops, scale, partial ? turned : null);
  if (!paths) return [];
  const flips = paths.base.map(orient);
  const outlines = paths.base.map((p, i) => joined(p, flips[i]));
  if (outlines.some((o) => o.length < 3)) return [];
  const signs = outwardSigns(outlines, plane);

  // How far each point is from the axis, and so how many steps the sweep takes.
  const fromAxis = (p: number[]) => {
    const v = sub3(p, axis.origin);
    const along = dot3(v, k);
    return Math.hypot(v[0] - along * k[0], v[1] - along * k[1], v[2] - along * k[2]);
  };
  const reach = Math.max(...outlines.flat().map(fromAxis));
  const steps = arcSegments(Math.abs(theta), reach * scale);
  const turns = Array.from({ length: steps + 1 }, (_, s) => turnMatrix(k, (theta * s) / steps));
  const middles = Array.from({ length: steps }, (_, s) => turnMatrix(k, (theta * (s + 0.5)) / steps));
  const apply = (m: number[][], v: number[]) => [0, 1, 2].map((r) => m[r][0] * v[0] + m[r][1] * v[1] + m[r][2] * v[2]);
  const place = (m: number[][], p: number[]) => {
    const v = apply(m, sub3(p, axis.origin));
    return [0, 1, 2].map((i) => axis.origin[i] + v[i]);
  };
  const onAxis = (p: number[]) => fromAxis(p) <= 1e-9 * Math.max(1, reach);
  const faces: Face[] = [];

  if (partial) {
    // Which way the material leaves the profile: the sweep's own direction at
    // its middle, sgn(θ)·(axis × the way out from the axis to it).
    const v = sub3(mean(outlines[0]), axis.origin);
    const along = dot3(v, k);
    const t0 = unit3(cross3(k, [0, 1, 2].map((i) => v[i] - along * k[i])));
    if (!t0) return [];
    const ahead = t0.map((c) => Math.sign(theta) * c);
    const endOutlines = paths.twin!.map((p, i) => joined(p, flips[i]));
    faces.push({ feature: f.name, kind: "base", outlines, normal: ahead.map((c) => -c), centroid: mean(outlines[0]), edges: outlines.map(closedPath), name: `${f.name}.base` });
    faces.push({ feature: f.name, kind: "end", outlines: endOutlines, normal: apply(turns[steps], ahead), centroid: mean(endOutlines[0]), edges: endOutlines.map(closedPath), name: `${f.name}.lid` });
  }

  paths.base.forEach((loop, i) => loop.forEach((path, j) => {
    const flip = flips[i][j];
    const b = flip ? path.slice().reverse() : path;
    const tw = partial ? paths.twin![i][j] : null;
    const t = tw && flip ? tw.slice().reverse() : tw;
    // The member's rings: each step's turn of it, the last the end face's own twin.
    const rings = turns.map((m, s) => (s === steps && t ? t : b.map((p) => place(m, p))));
    const cornered = hasVertices(model, loops[i][j]);
    // The profile's normal at each of its samples, turned with each ring: a
    // surface of revolution is curved round the axis whatever its profile,
    // so a line's sweep (a cylinder, a cone) smooths round too — except a
    // line square to the axis, whose sweep is a flat annulus and stays flat.
    const vn = memberNormals(model, loops[i][j], b, plane.n);
    // Each segment's outward normal in the profile's plane, and the normal
    // at each sample oriented to its segment's side (a curved member's is
    // the same side at both ends of a segment, so the orientation holds).
    const outs = b.slice(0, -1).map((p, q) => { const n = unit3(cross3(sub3(b[q + 1], p), plane.n)); return n ? n.map((c) => signs[i] * c) : null; });
    const sampleNormal = (q: number): number[] | null => {
      const out = outs[Math.min(q, outs.length - 1)];
      return out ? (vn ? facing(vn[q], out) : out) : null;
    };
    // The sample normals turned with each ring, once per ring and sample
    // rather than four times per quad: the quads share them.
    const ringNormals = turns.map((m) => b.map((_, q) => { const n = sampleNormal(q); return n ? apply(m, n) : null; }));
    const last = b.length - 1;
    for (let q = 0; q + 1 < b.length; q++) {
      const out = outs[q];
      if (!out || (onAxis(b[q]) && onAxis(b[q + 1]))) continue; // no length, or on the axis: it sweeps nothing
      const flat = !vn && Math.hypot(...cross3(out, k)) < 1e-9;
      for (let s = 0; s < steps; s++) {
        const quad = [rings[s][q], rings[s][q + 1], rings[s + 1][q + 1], rings[s + 1][q]];
        const vertexNormals = flat ? {} : { vertexNormals: [[ringNormals[s][q]!, ringNormals[s][q + 1]!, ringNormals[s + 1][q + 1]!, ringNormals[s + 1][q]!]] };
        // A vertex's sweep is an edge — the circle a box's corner turns
        // through is where two of the revolve's surfaces meet — and so are the
        // caps' outlines; a seam between two steps, or two pieces of a curve,
        // is the tessellation and is not.
        const edges: number[][][] = [];
        if (partial && s === 0) edges.push([rings[0][q], rings[0][q + 1]]);
        if (partial && s === steps - 1) edges.push([rings[steps][q], rings[steps][q + 1]]);
        if (cornered && q === 0 && !onAxis(b[0])) edges.push([rings[s][0], rings[s + 1][0]]);
        if (cornered && q + 1 === last && !onAxis(b[last])) edges.push([rings[s][last], rings[s + 1][last]]);
        faces.push({ feature: f.name, kind: "wall", outlines: [quad], normal: apply(middles[s], out), centroid: mean(quad), edges, name: memberFace(f, loops, i, j), ...vertexNormals });
      }
    }
  }));
  return faces;
}

/**
 * Faces drawn in place of some features' own: a solid kernel's body
 * (bodies.ts), which is the boolean of its features and no longer any of
 * them alone. The faces are in the world, as `featureFaces` gives them.
 */
export interface SolidFaces {
  faces: readonly Face[];
  replaces: ReadonlySet<string>;
}

/** A face that faces the viewer, in the world, with its headlight shade. */
export interface VisibleFace extends Face {
  /** Lambert's cosine against the line of sight: 0 edge-on, 1 square to the viewer. */
  shade: number;
  /**
   * The same cosine at each vertex of each outline, from `vertexNormals`,
   * clamped to 0 where a vertex's normal leans past the line of sight — on a
   * piece of a curved surface only, for the face layer to blend across the
   * piece. Absent where the face is flat, and so where it is one `shade`.
   */
  shades?: number[][];
}

/** `face` lit by the headlight along `toward`, or null when it faces away — per vertex too where it is a piece of a curved surface. */
function lit(face: Face, toward: number[]): VisibleFace | null {
  const shade = dot3(face.normal, toward);
  if (shade <= 1e-9) return null;
  const out: VisibleFace = { ...face, shade: Math.min(1, shade) };
  if (face.vertexNormals) out.shades = face.vertexNormals.map((o) => o.map((n) => Math.max(0, Math.min(1, dot3(n, toward)))));
  return out;
}

/**
 * Every face of every solid that faces the viewer, in the world, each with its
 * headlight shade — in no particular order, because nothing that draws them by
 * depth needs one. A face whose outward normal points away from the viewer is
 * behind its own solid and is left out. `skip` names features whose faces are
 * someone else's to draw just now — the edit dialog's preview stands in for the
 * feature it edits — and which so hide nothing either.
 */
export function visibleFaces(model: Model, view: View, skip: ReadonlySet<string> = new Set(),
                             solid: SolidFaces | null = null): VisibleFace[] {
  const { toward } = viewAxes(view);
  const out: VisibleFace[] = [];
  // A body the solid kernel built (bodies.ts) stands in for its features: its
  // faces are the kernel's triangles, culled and lit exactly as these are.
  for (const face of solid?.faces ?? []) {
    const v = lit(face, toward);
    if (v) out.push(v);
  }
  for (const f of model.features.values()) {
    // A hidden feature has no faces on screen — and so hides nothing behind
    // them either, since occlusion is asked of these same faces.
    if (model.hidden.has(f.name) || skip.has(f.name) || solid?.replaces.has(f.name)) continue;
    let faces: Face[];
    try {
      faces = featureFaces(model, f, view.scale);
    } catch {
      continue; // the render loop's rule: one solid's trouble costs its own faces
    }
    for (const face of faces) {
      const v = lit(face, toward);
      if (v) out.push(v);
    }
  }
  return out;
}

/**
 * The painter's: every visible face projected, far to near by its centroid —
 * what the fallback fills where there is no WebGL (facelayer.ts's
 * `paintFaces`). The plainest key, and a sort, so it is wrong where any sort
 * is: solids that pass through each other, a sweep that wraps round in front
 * of its own cap, a cap seen at a grazing angle past its own hole's far wall.
 * The depth layer is right in all three; this exists so a browser without
 * WebGL still sees solids. **Flat-shaded**, a curved face included: a 2D
 * canvas has no blended fill, and a gradient per piece is not worth the
 * fallback's while (TODO.md's register, 2026-11-23).
 */
export function facesToDraw(model: Model, view: View, skip: ReadonlySet<string> = new Set(),
                            solid: SolidFaces | null = null): DrawnFace[] {
  return visibleFaces(model, view, skip, solid)
    .map((face) => ({ face, depth: depth(view, face.centroid) }))
    .sort((a, b) => a.depth - b.depth)
    .map(({ face, depth }) => ({
      feature: face.feature,
      kind: face.kind,
      outlines: face.outlines.map((o) => o.map((w) => worldToScreen(view, w))),
      edges: face.edges.map((e) => e.map((w) => worldToScreen(view, w))),
      shade: face.shade,
      depth,
    }));
}

/**
 * The surface tones a face is filled with, edge-on to square to the viewer: a
 * body tone from a mid slate to a light grey-blue, well clear of the
 * near-black background (#0a0e13) at both ends — the owner: "when you extrude
 * a solid, it should look like a solid". The faces used to be the panels' own
 * dark slate, kept under the edges' ink so the drawing read on top, which is
 * what made a solid read as tinted glass. Measured against the background
 * (WCAG contrast): 2.6:1 edge-on, 12.4:1 square-on, 5–9:1 for the faces of a
 * box seen from a corner — and those faces against each other 1.3–1.8:1,
 * where the old range gave 1.1–1.3:1 (CHANGELOG, 2026-11-02).
 */
export const FACE_DARK = [72, 86, 102];
export const FACE_LIGHT = [196, 208, 222];

/**
 * The ink a solid's own edges are drawn in over its faces — its profile, the
 * lid's twins, the walls — as Onshape draws a part's edges dark on a light
 * body, so the shape reads even where two faces shade alike. Chosen with the
 * face tones: 4:1 or better against every face of the corner view above.
 *
 * Drawn by the face layer, as part of the solid, along every face's `edges`
 * (facelayer.ts) — the solid's edges are quiet sketch geometry in the shaded
 * view (quiet.ts), so this line is what outlines the body there; the entity
 * pass inks an edge in it too where it draws one (the hidden view, or an edge
 * revealed but not lit).
 */
export const SOLID_EDGE = "#1b2530";

/**
 * How wide the face layer draws that line, in CSS pixels: fine — an outline of
 * the body, a little under the 1.4 px the entity pass strokes sketch geometry
 * at, so a hovered edge drawn over it covers it whole.
 */
export const SOLID_EDGE_PX = 1.2;

/**
 * The fill for a face of this shade, as three bytes — straight along the range,
 * so the whole of it goes to telling one plane from the next; the dark end is
 * itself well off the background, so an edge-on face is still a face. Whole
 * numbers on purpose: both renderers write exactly these, so a test can ask a
 * pixel for them.
 */
export function faceRGB(shade: number): number[] {
  return between(FACE_DARK, FACE_LIGHT, shade);
}

/** `faceRGB` for a face of a construction body. A function of its own, not a flag on `faceRGB`, which is mapped over shades. */
export function referenceRGB(shade: number): number[] {
  return between(REFERENCE_DARK, REFERENCE_LIGHT, shade);
}

/**
 * `dark` to `light` by `t`, clamped, to whole bytes. Written out rather than
 * mapped: the face layer asks it once per corner of every curved piece, a
 * few thousand times a frame, and a map with a closure was a measurable
 * share of the draw.
 */
function between(dark: readonly number[], light: readonly number[], shade: number): number[] {
  const t = Math.max(0, Math.min(1, shade));
  return [
    Math.round(dark[0] + (light[0] - dark[0]) * t),
    Math.round(dark[1] + (light[1] - dark[1]) * t),
    Math.round(dark[2] + (light[2] - dark[2]) * t),
  ];
}

/**
 * **A construction body's faces** (docs/plans/fillets-one-thing.md): the
 * construction ink's teal, darker and over half the range a part's faces
 * have — a body that is reference reads as one beside a part at any angle,
 * and its planes still tell apart. Opaque, as every face is: the depth test
 * that puts a part in front of it is the one that draws it.
 */
export const REFERENCE_DARK = [40, 66, 64];
export const REFERENCE_LIGHT = [94, 140, 132];

/** `faceRGB` as a canvas fill style. */
export function faceColour(shade: number, reference = false): string {
  const [r, g, b] = reference ? referenceRGB(shade) : faceRGB(shade);
  return `rgb(${r}, ${g}, ${b})`;
}
