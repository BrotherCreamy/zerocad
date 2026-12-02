// Operations, as distinct from relations. A relation only ever *adds an
// equation* — the model's structure is untouched and the solver does the
// rest. An operation changes the structure itself: it creates entities,
// re-points references, trims things back. Fillet is the first, and the
// distinction is worth a file of its own because the two want reviewing
// with different eyes: a relation can only ever over- or under-constrain,
// while an operation can leave the model malformed.

import { addEllipse, addEllipticArc, checkEllipse, ellipseOf, semiAxes } from "./kinds/ellipse.ts";
import { addBSpline, splineOf } from "./kinds/spline.ts";
import { addSpline } from "./relations/spline.ts";
import {
  Model, ORIGIN, SETTABLE_PROPERTY, endName, endRelation, entityKind, extrudeOfDepth, extrudeOfEnd, isClosedEntity, isCurveKind, memberName,
  parseValueRef, referentOf, referentsOf, valueArgIndex,
  EXTENTS, FEATURE_MODES, isShellFeature, parseFaceName, wallName, type BlendFeature, type Entity, type Expansion, type Extent, type ExtrudeFeature, type FeatureDraft,
  type FeatureEntry, type FeatureMode, type ModifierFeature, type Portion, type ProfileMember, type RegionEntry, type RegionOp, type RegionSide, type RegionStep,
  type ShellFeature, type SurfaceEntry,
} from "./model.ts";
import { shellThickness } from "./relations/blend.ts";
import { bodyNameOf, defaultMode, resolveMode } from "./modes.ts";
import { faceAhead, farSide, lidOff } from "./farside.ts";
import { throughPast } from "./solids.ts";
import { coplanar, dist, onPlane } from "./relations/basic.ts";
import { capPoints, faceKernelNames, faceRef, faceSource, planeNow } from "./relations/solidref.ts";
import { followWith, linksOf, partnersOf, syncTwins } from "./twins.ts";
import { angle, arcEndpoints, diameter, majorAxis, minorAxis, onCircle, onEllipse, perpendicular, pointOnLine, radius, tangent } from "./relations/geometry.ts";
import { chordPair, extrusion, extrusionChord, lidReach } from "./relations/extrusion.ts";
import { profileFlat, profilePoints } from "./relations/profilesquare.ts";
import { FULL_TURN, axisReader, isFullTurn, revolution, seatTurned, turnPoint } from "./relations/revolution.ts";
import { arcPoint, portionAngles, sweepsAs } from "./arcgeom.ts";
import { curveFrame, featurePlane, framePlaneAxes, planeAxes } from "./curveplane.ts";
import { facePlaneFor } from "./faceplane.ts";
import {
  describeLoop, findLoops, heldOnCurves, insideLoop, isVirtual, joinClasses, loopAround, loopKey, memberLabel, parallel, type Held,
  type Loop, type LoopMember,
} from "./loops.ts";
import {
  alignedTo, alike, alikeRefusal, cellIndex, cellInside, cellsArea, cellsOf, closedLoopsOf, depthBelow, faceNames, faceSignature, faceTree, findNamed, keyOf, loopLabel, loopSignature, memberText, namedLoop,
  pointAlong, regionBoundary, regionMembers, regionValue, signatureLabel, treeDepth, within, type RegionValue, type Signature,
} from "./regions.ts";
import { cross3, dot3, lift3, sub3 } from "./vec3.ts";

// The region's own readers live in regions.ts, below the solids and the faces
// that read a feature's outline from them; what the tests and the layers above
// asked of this file keeps its door here.
export {
  cellsArea, cellsOf, closedLoopsOf, depthBelow, faceNames, faceTree, loopLabel, regionArea, regionAtPoint, regionBoundary, regionHolds,
  regionValue, settleSignature, treeDepth, within, type RegionValue,
} from "./regions.ts";
import { ungroup } from "./groups.ts";
import { leaveFor, shrinkFor } from "./among.ts";

function unit(v: number[]): number[] {
  const len = Math.hypot(...v);
  if (len < 1e-12) throw new Error("cannot take the direction of a zero-length line");
  return v.map((c) => c / len);
}

/** The point both lines reference, plus each line's far end. */
function corner(model: Model, l1Name: string, l2Name: string) {
  const l1 = model.line(l1Name), l2 = model.line(l2Name);
  const shared = l1.refs.find((n) => l2.refs.includes(n));
  if (!shared) throw new Error(`"${l1Name}" and "${l2Name}" do not meet at a shared point`);
  const a = l1.refs[0] === shared ? l1.refs[1] : l1.refs[0];
  const b = l2.refs[0] === shared ? l2.refs[1] : l2.refs[0];
  return { l1, l2, shared, a, b };
}

/**
 * Rounds the corner where two lines meet, with an arc of the given radius
 * tangent to both.
 *
 * The whole thing composes out of the existing relation vocabulary, which is
 * the point worth noticing: `tan` on each leg, `arcends` to hold the arc's
 * ends on its own circle, and `rad` for the size. Nothing bespoke. Those four
 * are also *complete* — a tangent line touches its circle exactly once, so an
 * endpoint that lies on both the leg and the circle can only be the point of
 * tangency. There is no need to state that separately.
 *
 * Structurally: the shared corner point is *reused* as the tangent point on
 * the first leg rather than being replaced, so the operation leaves no
 * orphaned geometry behind (the model has no delete yet, so an operation that
 * stranded points would leave stray dots on the canvas forever). The second
 * leg is re-pointed at a new tangent point.
 *
 * The legs' *directions* are deliberately left alone. A fillet in a
 * parametric sketch does not pin the lines it rounds — whatever already
 * constrains them (an axis par, a dimension, another relation) still decides
 * where they point, and the fillet solves within that. On an otherwise
 * unconstrained pair of lines the result is therefore under-determined, and
 * the seeded starting positions are what pick a sensible answer.
 *
 * Which makes the *form* those constraints were written in matter. A relation
 * on a line ("this edge is level") resolves the line's endpoints at every
 * evaluation, so it follows the leg through this re-pointing. A relation on
 * two points ("these two share a y") keeps constraining the two points it
 * named — including the old corner, which is now leg one's tangent point —
 * and leaves the re-pointed leg free to swing. Both behaviours are pinned in
 * test/sketch.test.ts. Prefer the line form for anything that is a property
 * of an edge; it is what the built-in tools use.
 *
 * **In 3D the corner is a plane** — the one the two legs span — and every
 * step above is the same arithmetic in it: the bisector, the back-off along
 * each leg and the centre along the bisector are all lengths and dot products.
 * The arc it makes carries its own normal, as every 3D arc does (see
 * `ArcEntity`), and **needs no frame**: its two tangents hold both legs in its
 * plane (`tangent` in 3D), so the arc follows its corner wherever the corner
 * turns. It used to be given the default frame and refused a corner out of
 * that frame's orientation; a fillet in a fresh document then made a frame of
 * the corner's points first, which is the frame the owner asked why he never
 * wanted (docs/plans/frameless-curves.md).
 *
 * `side` says which of the corner's two normals the arc's is — which only
 * decides which endpoint it starts at, since the sweep is counter-clockwise
 * about the normal (arcgeom.ts) and the short arc between the tangent points is
 * drawn either way. Left out, the drawing plane's normal when the corner lies
 * square to it, else the corner's own normal on the side of its largest
 * component (loops.ts's rule, up for a corner drawn level); journalled only
 * where given — an old file's frame, translated into its +z (persist.ts), so
 * the arc starts where it did. In 2D the answer is the old one, and a 2D
 * model refuses the argument, like `addArc`.
 *
 * **The corner is kept** (docs/plans/fillets-one-thing.md; everything above
 * about re-pointing describes `"repointed"`, below). The owner: *"the previous
 * geometry should not be deleted - as in the two lines and corner point on the
 * two linked sketches which form the extrude - it should be made into
 * construction geometry."* So the two lines and their corner point stay
 * exactly as they were, with every relation on them, and become
 * **construction**; what is new is a tangent point on each (`on` its line),
 * a shorter line from each leg's far end to its tangent point, and the arc
 * between, tangent to the two lines that were set aside (`cutCorner`). A
 * dimension to the corner still measures the sharp corner — the fillet that
 * re-pointed moved the corner point to a tangent point, so a 40 wide block
 * rounded at 5 became 45 wide (measured: its solid 10969.05 for 9946.35).
 *
 * **On a profile a solid stands on, the same on both profiles in the same
 * call** (`regenerateRounded`): the lid's two lines and corner are set aside
 * as construction with the base's, the chord between the two corners with
 * them, and the body is swept from the new loop. Asked of the lid's lines it
 * is made on the base and comes out the same, name for name; and a fillet of
 * the solid's edge between the two walls (`filletEdges`) is this call.
 *
 * **`how`, `"repointed"`, is a file's from before format 22** (persist.ts
 * writes it into every older entry): the fillet as it was — the corner point
 * reused as leg one's tangent point, leg two re-pointed, nothing set aside —
 * because the names every later entry of that file holds were handed out by
 * that expansion. Never typed.
 *
 * Returns the new arc's name.
 */
export function fillet(model: Model, l1Name: string, l2Name: string, r: number, side?: number[] | null,
                       regenerated?: unknown, how?: unknown): string {
  if (model.dim !== 2 && model.dim !== 3) throw new Error("fillet rounds a corner in a 2D or 3D model");
  if (!(r > 0)) throw new Error("fillet needs a positive radius");
  if (model.dim === 2 && side != null) {
    throw new Error("a 2D fillet takes no side — its arc lies in the one plane a 2D model has");
  }
  if (side != null && typeof side === "string") {
    throw new Error(`fillet's fourth argument is the side its arc's normal is on, three numbers — "${side}" names a `
      + "frame, which a fillet no longer needs: its arc follows the corner");
  }
  const given = regenerated == null ? null : givenRegenerated(regenerated, "fillet");
  // Journalled as the one call the user made, not as the entities and
  // relations it expands into — replaying it re-expands them identically. The
  // side only where given, so a fillet's entry is the three arguments it
  // always was in 2D, and is now in 3D too. So is the regeneration — the
  // features standing on a leg, with what each profile became — and only where
  // there was such a feature, so a fillet that touched none journals exactly
  // what it always did.
  let after: Regenerated[] | null = null;
  if (how != null) {
    if (how !== REPOINTED) throw new Error(`fillet's last argument is a file's from before format 22 — "${REPOINTED}" — and nothing else`);
    return model.asOperation("fillet", () => [l1Name, l2Name, r, side ?? null, after, REPOINTED], () => {
      const arc = filletBody(model, l1Name, l2Name, r, side ?? null);
      // A profile with a rounded corner is a restructured profile: every feature
      // standing on either leg follows it, inside this same call.
      after = regenerateAfter(model, [l1Name, l2Name], given);
      return arc;
    });
  }
  // Asked of a lid's two lines, it is made on the profile the record is rebuilt from.
  const [a, b] = baseCorner(model, l1Name, l2Name);
  const cut = cornerCut(model, a, b, "fillet");
  const { theta, backoff } = cornerFits(model, cut, r);
  const args: unknown[] = side == null ? [a, b, r] : [a, b, r, side];
  return model.asOperation("fillet", () => (after === null ? args : [a, b, r, side ?? null, after]), () => {
    const { p, u, v } = cut;
    const turn = model.dim === 2 ? [0, 0, 1] : side ?? filletSide(model, u, v);
    const bisector = unit(u.map((ui, i) => ui + v[i]));
    const t1 = p.map((pi, i) => pi + u[i] * backoff);
    const t2 = p.map((pi, i) => pi + v[i] * backoff);
    const ctr = p.map((pi, i) => pi + (bisector[i] * r) / Math.sin(theta / 2));
    const [T1, T2] = [model.addPoint(t1).name, model.addPoint(t2).name];
    const C = model.addPoint(ctr).name;
    const job = shortenLegs(model, cut, T1, T2);
    // The short way round, as ever (see `filletBody`).
    const short = cross3(sub3(lift3(t1), lift3(ctr)), sub3(lift3(t2), lift3(ctr)));
    const [start, end] = sweepsAs(ctr, t1, t2, short, turn) ? [T1, T2] : [T2, T1];
    const arc = model.addArc(C, start, end, r, model.dim === 3 ? turn : null).name;
    // A rounded construction corner is construction too, as it was.
    if (cut.legs.every((l) => l.was)) model.setConstruction(arc, true);
    radius(model, arc, r);
    arcEndpoints(model, arc);
    // Tangent to the lines set aside, which are what say where the corner is.
    tangent(model, cut.legs[0].on, arc);
    tangent(model, cut.legs[1].on, arc);
    after = regenerateRounded(model, job, given);
    return arc;
  });
}

/** What marks a `fillet` or `chamfer` entry of a file from before format 22: it re-pointed its legs, and set nothing aside. */
export const REPOINTED = "repointed";

/**
 * One leg of a corner being cut (`cornerCut`).
 *
 * **A leg is a piece when an earlier cut already stands on its line**: a real
 * line from this corner whose other end is held `on` a construction line that
 * also ends here — the shorter line a fillet at the far corner made. A piece
 * is shortened again in place (re-pointed to the new tangent point) and the
 * new end is held on the construction line it stands on, so a rectangle
 * rounded at four corners is four construction lines, four real ones and four
 * arcs — not a construction line stacked on a construction line for every
 * second corner. What was *drawn* is never re-pointed.
 */
export interface CornerLeg {
  /** The real line that ends at the corner: set aside for a shorter one, or (a piece) shortened in place. */
  line: string;
  /** Its other end. */
  far: string;
  /** The line the new end is held on, and the cut is tangent or measured to: `line` itself, or the line a piece stands on. */
  on: string;
  piece: boolean;
  /** Whether `line` was construction already. */
  was: boolean;
}

/** A corner about to be cut: its point, its legs, and where it is — the legs' unit directions from the corner. */
export interface CornerCut {
  corner: string;
  legs: [CornerLeg, CornerLeg];
  /** For `cornerFits`: the far ends. */
  a: string;
  b: string;
  p: number[];
  u: number[];
  v: number[];
}

/**
 * The corner two lines share, read for a cut that keeps it. Each name may be
 * the line that bounds there now, or the construction line it stands on —
 * whichever a person can see to pick: `fillet("l1", "l4", 3)` at the far end
 * of an `l1` already rounded at its near end means the piece of `l1` there.
 * Read off names and relations only, so a replay reads the same.
 */
export function cornerCut(model: Model, aName: string, bName: string, op: string): CornerCut {
  const { shared } = corner(model, aName, bName);
  const farOf = (n: string) => { const r = model.line(n).refs; return r[0] === shared ? r[1] : r[0]; };
  const heldOn = (pt: string, line: string) =>
    [...model.relations.values()].some((r) => r.op === "pointOnLine" && r.args[0] === pt && r.args[1] === line);
  const here = [...model.entities.values()].filter((e) => e.kind === "line" && e.refs.includes(shared)).map((e) => e.name);
  const leg = (name: string): CornerLeg => {
    const was = model.isConstruction(name);
    if (was) {
      const pieces = here.filter((n) => n !== name && !model.isConstruction(n) && heldOn(farOf(n), name));
      if (pieces.length === 1) return { line: pieces[0], far: farOf(pieces[0]), on: name, piece: true, was: false };
    } else {
      const parents = here.filter((n) => n !== name && model.isConstruction(n) && heldOn(farOf(name), n));
      if (parents.length === 1) return { line: name, far: farOf(name), on: parents[0], piece: true, was: false };
    }
    return { line: name, far: farOf(name), on: name, piece: false, was };
  };
  const legs: [CornerLeg, CornerLeg] = [leg(aName), leg(bName)];
  if (legs[0].line === legs[1].line) throw new Error(`${op} needs two lines that meet: "${aName}" and "${bName}" are one edge there`);
  // An edge another edge ends on bounds its regions in parts, and a part of
  // the line set aside is no part of the shorter line made in its place: said
  // before anything changes.
  for (const l of legs) {
    if (l.piece) continue;
    const part = (m: ProfileMember) => typeof m !== "string" && m.name === l.line;
    const f = [...model.features.values()].find((x) => x.loops.some((loop) => loop.some(part)));
    const rg = [...model.regions.values()].find((x) => x.steps.some((st) => st.face.some(part)));
    if (f || rg) {
      throw new Error(`"${l.line}" bounds ${(f ?? rg)!.name} only in part — another edge ends on it — and ${op} does not yet cut the corner `
        + "of an edge that is cut along its length: it would set the whole line aside, and the parts with it");
    }
  }
  const p = model.coords(shared);
  const u = unit(model.coords(legs[0].far).map((x, i) => x - p[i]));
  const v = unit(model.coords(legs[1].far).map((x, i) => x - p[i]));
  return { corner: shared, legs, a: legs[0].far, b: legs[1].far, p, u, v };
}

/**
 * **A line a cut set aside stands for the piece made in its place**
 * (docs/plans/fillets-one-thing.md): `extrude("l1")` after `fillet("l1",
 * "l2", 5)` means the loop the shorter line bounds, as it did before the
 * corner was cut — the construction line is what is still named `l1`, and
 * what a person sees to point at. The piece is the one real line whose every
 * end is an end of `name` or held `on` it; anything else is itself.
 */
export function standsFor(model: Model, name: string): string {
  const e = model.entities.get(name);
  if (e?.kind !== "line" || !model.isConstruction(name)) return name;
  const held = new Set<string>(e.refs);
  for (const r of model.relations.values()) if (r.op === "pointOnLine" && r.args[1] === name && typeof r.args[0] === "string") held.add(r.args[0]);
  const pieces = [...model.entities.values()].filter((x) => x.kind === "line" && x.name !== name && !model.isConstruction(x.name)
    && x.refs.every((p) => held.has(p))).map((x) => x.name);
  return pieces.length === 1 ? pieces[0] : name;
}

/**
 * The two lines of a corner **on the profile a record is rebuilt from**: a
 * lid's two edges are their partners on the base (twins.ts), and a lid's lid's
 * theirs — the owner's *"adding a 2d fillet to the originating chain of a
 * region of a body should produce an identical outcome to 3d filleting that
 * edge"*, read from the other profile: whichever of the linked sketches the
 * corner is picked on, the call made and journalled is the one.
 */
export function baseCorner(model: Model, a: string, b: string): [string, string] {
  for (let guard = 0; guard < 16; guard++) {
    const link = linksOf(model).find((l) => model.features.has(l.record) && l.back.has(a) && l.back.has(b));
    if (!link) break;
    [a, b] = [link.back.get(a)!, link.back.get(b)!];
  }
  return [a, b];
}

/**
 * What a cut of a corner did to the profile, for the records that stand on
 * it (`regenerateRounded`).
 */
export interface Rounding {
  /** The two lines the profile ran along at the corner — set aside, or shortened in place. */
  legs: string[];
  /** Each line set aside, to the shorter line made in its place. */
  map: Map<string, string>;
  /** The corner point, kept. */
  corner: string;
}

/**
 * **The legs of a cut corner, shortened to `T1` and `T2`** — two points just
 * made, on legs one and two. A leg that was drawn is **set aside**: it stays
 * as it is, flagged construction, and a new line runs from its far end to the
 * new point, in its direction. A piece (`CornerLeg`) is re-pointed. Each new
 * point is held `on` the line its leg stands on. The corner point is flagged
 * construction once no real curve ends at it. Returns what the records need.
 */
export function shortenLegs(model: Model, cut: CornerCut, T1: string, T2: string): Rounding {
  const map = new Map<string, string>();
  const ends = [T1, T2];
  cut.legs.forEach((l, k) => {
    if (l.piece) {
      model.retargetLine(l.line, cut.corner, ends[k]);
      return;
    }
    const refs = model.line(l.line).refs;
    const made = refs[0] === cut.corner ? model.addLine(ends[k], l.far).name : model.addLine(l.far, ends[k]).name;
    if (l.was) model.setConstruction(made, true);
    else model.setConstruction(l.line, true);
    map.set(l.line, made);
  });
  cut.legs.forEach((l, k) => void pointOnLine(model, ends[k], l.on));
  flagIfReference(model, cut.corner);
  return { legs: cut.legs.map((l) => l.line), map, corner: cut.corner };
}

/** Flags a point construction when every curve that ends at it is construction — a corner a cut has set aside. */
function flagIfReference(model: Model, point: string): void {
  if (model.entities.get(point)?.kind !== "point") return;
  const needs = model.dependents(point);
  if (needs.length && needs.every((e) => isCurveKind(e.kind) && model.isConstruction(e.name))) model.setConstruction(point, true);
}

/**
 * How far out of a plane a corner, a loop or an axis may lean and still count
 * as in it: the sine of the angle between two normals. A millionth — far above
 * the solver's tolerance on legs held in a plane by `onPlane`, far below
 * anything a drawing would show.
 */
export const IN_PLANE_SINE = 1e-6;

/** A corner's lines and points, with the unit directions of its legs from the shared point. */
function cornerOf(model: Model, l1Name: string, l2Name: string) {
  const c = corner(model, l1Name, l2Name);
  const p = model.coords(c.shared);
  const u = unit(model.coords(c.a).map((x, i) => x - p[i]));
  const v = unit(model.coords(c.b).map((x, i) => x - p[i]));
  return { ...c, p, u, v };
}

/**
 * The interior angle at a corner and how far back each leg is cut for radius
 * `r` — refusing legs on one line, and a radius the legs are too short for.
 */
function cornerFits(model: Model, c: Pick<CornerCut, "a" | "b" | "p" | "u" | "v">, r: number): { theta: number; backoff: number } {
  const { p, u, v } = c;
  const cosTheta = Math.min(1, Math.max(-1, u.reduce((s, ui, i) => s + ui * v[i], 0)));
  const theta = Math.acos(cosTheta);
  if (theta < 1e-6 || Math.PI - theta < 1e-6) {
    throw new Error("cannot fillet a corner whose legs are collinear");
  }
  const backoff = r / Math.tan(theta / 2); // corner -> each tangent point
  const legA = Math.hypot(...model.coords(c.a).map((x, i) => x - p[i]));
  const legB = Math.hypot(...model.coords(c.b).map((x, i) => x - p[i]));
  if (backoff > legA || backoff > legB) {
    throw new Error(`radius ${r} is too large for this corner (needs ${backoff.toFixed(3)} of leg, have ${Math.min(legA, legB).toFixed(3)})`);
  }
  return { theta, backoff };
}

/**
 * The side a new fillet's arc faces when none is given: the drawing plane's
 * normal where the corner lies square to it, else the corner's own normal on
 * the side of its largest component. Plain numbers, for a seed.
 */
function filletSide(model: Model, u: number[], v: number[]): number[] {
  const n = cross3(lift3(u), lift3(v));
  const len = Math.hypot(...n);
  const corner = len > 1e-12 ? n.map((x) => x / len) : [0, 0, 1];
  const drawing = model.planeValues(model.drawingPlane())?.n;
  if (drawing && Math.hypot(...cross3(corner, drawing)) <= IN_PLANE_SINE) return drawing;
  const big = corner.reduce((k, x, i) => (Math.abs(x) > Math.abs(corner[k]) + 1e-12 ? i : k), 0);
  return corner[big] < 0 ? corner.map((x) => -x) : corner;
}

function filletBody(model: Model, l1Name: string, l2Name: string, r: number, given: number[] | null): string {
  const c = cornerOf(model, l1Name, l2Name);
  const { l1, shared, p, u, v } = c;
  // The side the arc turns about: its own normal's, or the 2D drawing's.
  const side = model.dim === 2 ? [0, 0, 1] : given ?? filletSide(model, u, v);

  // The interior angle at the corner decides how far back the legs are cut.
  const { theta, backoff } = cornerFits(model, c, r);
  const toCenter = r / Math.sin(theta / 2); // corner -> arc center

  const bisector = unit(u.map((ui, i) => ui + v[i]));
  const t1 = p.map((pi, i) => pi + u[i] * backoff);
  const t2 = p.map((pi, i) => pi + v[i] * backoff);
  const ctr = p.map((pi, i) => pi + bisector[i] * toCenter);

  // Reuse the corner as leg one's tangent point; leg two gets a fresh one.
  model.setCoords(shared, t1);
  const t2p = model.addPoint(t2);
  const ctrp = model.addPoint(ctr);
  model.retargetLine(l2Name, shared, t2p.name);

  // Sweep counter-clockwise from start to end, so order the two ends by which
  // way round is the short way — otherwise the arc renders as the reflex one.
  // "Counter-clockwise" is about the arc's plane's +z; the short way from t1
  // to t2 is counter-clockwise about the normal t1 × t2 (taken from the
  // centre), so t1 starts exactly when that normal is on +z's side.
  const short = cross3(sub3(lift3(t1), lift3(ctr)), sub3(lift3(t2), lift3(ctr)));
  const [start, end] = sweepsAs(ctr, t1, t2, short, side) ? [shared, t2p.name] : [t2p.name, shared];

  const arc = model.addArc(ctrp.name, start, end, r, model.dim === 3 ? side : null);
  // A rounded construction corner is construction too: a real arc between two
  // construction legs would be a stray edge drawn as if it were the outline.
  // Only when both are — with one real leg there is no saying which it is.
  if (model.isConstruction(l1.name) && model.isConstruction(l2Name)) model.setConstruction(arc.name, true);
  radius(model, arc.name, r);
  arcEndpoints(model, arc.name);
  tangent(model, l1.name, arc.name);
  tangent(model, l2Name, arc.name);

  return arc.name;
}

// --- extrude ----------------------------------------------------------------

/**
 * The depth an extrude gets when it is not told one — a seed, by the
 * free-entities rule, and from then on the depth dimension's value, which
 * `set` edits like any other.
 */
export const DEFAULT_DEPTH = Model.DEFAULT_RADIUS;

/**
 * A profile **resolved**: the frame the lid is offset along, and the loops —
 * the one extruded first, then every loop inside it, each as its members in
 * walk order. A member is a whole entity's name, or a `Portion` of one between
 * two vertices. What `extrude` journals (with every vertex a real point by
 * then); see there for why.
 *
 * A profile **found** — by `profileOf`, for a typed member or a click — may
 * run through a crossing, whose vertex is no point but a key (`l1×l5`, see
 * loops.ts). `crossings` says where each such key is now. Neither is ever
 * journalled: a key names a crossing by its place along an edge, which a drag
 * can renumber, and a crossing is no point of the feature's
 * (docs/plans/cut-keeps-no-points.md) — the journal writes `null` for it.
 */
export interface Profile {
  frame: string;
  loops: ProfileMember[][];
  crossings?: Map<string, number[]>;
  /** Where the face was pressed, in the world, when a press found it: what the region made for the feature remembers (`RegionStep.at`). */
  at?: number[];
  /** The cell the outline was found as, when it was found (`profileOf`): what the region made for the feature reads its signature off. */
  cell?: Loop;
}

/**
 * Extrudes the closed loop `member` is in — a solid of that region, `depth`
 * deep along its sketch frame's +z — and returns the new feature's name, `e1`.
 *
 * **An expansion into real geometry**, which is the one-model decision paying
 * out: nothing here is a mesh. For every corner of the profile a twin point on
 * the lid; for every member a twin member between the twins (an arc's or
 * circle's on the frame its base is on — the sketch frame, for a curve drawn
 * on the sketch, since a translation turns nothing and a curve's frame is an
 * orientation, not a place); for every corner a wall line from base to twin;
 * **no frame** (see `Expansion` for why there was one and why it went); and
 * **one dimension** — an `extrusion`,
 * `d`-named — holding every twin at its base plus the depth along the frame's
 * +z. So `set("d9.value", 40)` re-solves the solid like any dimension, and the
 * twins and walls are ordinary entities: draggable, constrainable,
 * dimensionable, with the solver negotiating between them and the depth. A
 * record (`e1`, see `FeatureEntry`) says which pieces are one solid, for the
 * renderer and for `del`; the faces are drawn from the live geometry and
 * stored nowhere.
 *
 * **A region split by a crossing or a T extrudes as itself, and a cut keeps
 * no points of its own** (docs/plans/cut-keeps-no-points.md, bug 88). Its
 * members are *portions*: the part of an edge between two vertices. A T's
 * vertex is a point already, held on the edge, and is twinned and walled
 * like a corner. A crossing's is not — nothing holds two edges where they
 * cross — and **the feature makes nothing there**: no point, no relation
 * holding one on either curve, no twin at the far end, no wall. The
 * crossing is a place on the drawing, found again from where the curves are
 * every time the feature is drawn or built (regions.ts, `featureOutline`),
 * and its far end is drawn where the sweep puts it. So nothing the operation
 * makes constrains the person's curves: the owner's circle across the
 * plate's edge can be pulled onto the face and the notch becomes a round
 * hole, where the points a cut used to make there, held `on` the edge and
 * `oncircle` the circle, pinned the circle to the edge and bent the free
 * plate instead (the owner, 2026-12-01: *"This doesn't make sense."*). A
 * portion of a line between two real points twins to a line between their
 * twins, a portion of an arc to an arc about the twinned centre; a portion
 * that runs to a crossing twins only what is real of it — its centre, a real
 * end — and has no twin member (`twins` holds null there). The chord and its
 * squareness are measured from a real vertex or centre and its twin
 * (`chordPair`).
 *
 * **Holes come with the loop.** Every loop inside the one extruded is part of
 * the profile — a hole, and inside a hole an island — and gets twins and walls
 * exactly as the outline does. The caps are drawn even-odd, so an island in a
 * hole extrudes solid without anyone deciding so. A circle has no corners, so a
 * circle's walls are **display-only**: a tube is its two rims, their centres
 * and the depth, and the cylinder between them is drawn, not built — there is
 * no finite set of lines that is that surface, and a seam line drawn at an
 * arbitrary angle would be a lie about where the circle starts.
 *
 * **Which loop.** `member` names any line, arc or circle; the loop is the one
 * it is in (`findLoops`). A member in more than one — an edge two faces share,
 * a line across a rectangle, and after an extrude every profile edge, which is
 * also an edge of a wall — is refused with the loops listed, unless `frame`
 * narrows it to the loops parallel to that frame's plane. A member in none is
 * refused with what makes a loop. The extrude tool skips the question: it
 * hands over the region under the click (`extrudeProfile`).
 *
 * **Which way.** Along the normal of `frame` — any plane reference
 * (`Model.planeKind`): a frame's +z, a curve's own normal, or three points'
 * — given, or else `orientingPlane`'s: the drawing plane, the loop's frame, a
 * parallel frame (the origin last), or three of the loop's own points. None
 * is made (docs/plans/frameless-curves.md): it used to be a frame of those
 * three points, typed by the layer above before this call. The command line
 * and the tool hand over `orientingPlane` with the viewer's line of sight, so
 * a profile in no frame's plane comes out at the viewer. A negative depth
 * extrudes the other way.
 *
 * **Journalled as the call, with the profile resolved** — `extrude("l1", 20,
 * "f1", [["l1","a1","l2","l3","l4"],["c1"]])`, and over a split region
 * `[[{"name":"l1","from":"p1","to":"p9"},"l2",…]]` — the same rule by which
 * `fix`, `circ` and `fillet` journal the frame they resolved: a saved entry
 * must not change meaning with the drawing it is replayed into. Here that is
 * not hypothetical. Replay runs on *seeds* (nothing is solved until the saved
 * values are put back), and a profile built from free lines and relations has
 * no loop at all at its seeds — measured: a rectangle of four `ln()`s, coin'd
 * and fixed into place, has one loop solved and none at replay — so
 * re-finding the loop would fail the file and every undo after it. Given
 * `loops`, nothing is looked for: the members are walked by their joins
 * (relations, never positions) and checked closed, and that is all. A user
 * never needs to type them.
 *
 * **A vertex at a crossing is written `null`** — `{"name":"c1","from":null,
 * "to":null}`: the entry says the member runs to a crossing there and no
 * more, since where the crossing is belongs to the drawing. Two members
 * written so meet there, which is all the walk needs. A key is never a name
 * here: a vertex spelled with `×` that is no point is refused.
 *
 * **`expansion` is for a replay, and only an old file's.** `9` re-expands the
 * call as a build of format 9 or below did — a lid frame with three points of
 * its own even where a lid corner already stands — and `10` as format 10 did,
 * a lid frame standing on the lid's corners, because the names a later entry
 * of that file holds were handed out by that expansion (see `Expansion`).
 * `11` re-expands as a build of format 25 or below did, which **materialised**
 * every crossing of its profile as a point held `on` both edges, twinned it
 * and walled it — and then takes all of that away again (`unmaterialise`),
 * so the names the file's later entries hold are the ones that build handed
 * out, and no such point is left. A typed call never passes it, and a new
 * file never journals it.
 *
 * An operation, refusing before it changes anything (`asOperation` records only
 * on success). 3D only.
 */
export function extrude(model: Model, member: string, ...rest: unknown[]): string {
  if (model.dim !== 3) throw new Error("extrude needs a 3D model — a 2D drawing has no direction out of its plane");
  const { args, options } = peelOptions(rest, "extrude", 4);
  const [depth, frame, loops, expansion] = args as [number | null | undefined, string | null | undefined,
    ProfileMember[][] | null | undefined, number | null | undefined];
  const d = extrudeDepth(depth);
  const x = expansionOf(expansion, "extrude");
  if (typeof member === "string") member = standsFor(model, member);
  if (typeof member === "string" && model.regions.has(member)) {
    checkOptions(model, options, "extrude");
    const profile = featureProfile(model, member, frame, loops, EXTRUDE, x);
    return extruded(model, member, d, profile, x, options, member);
  }
  checkMember(model, member, "extrude");
  checkOptions(model, options, "extrude");
  const found = loops != null ? givenProfile(model, member, frame, loops, EXTRUDE, x !== 12) : foundProfile(model, member, frame ?? null, EXTRUDE);
  const { profile, options: opts } = pressedOff(options, found);
  // A replay of a file from before regions: persist.ts gives the feature its
  // region in entries of its own, so the entry builds the feature and no more.
  if (!model.journalling) return extruded(model, member, d, profile, x, opts, null);
  planSweep(model, profile, x); // the walk's own refusals first, before a region is looked for
  return onNewRegion(model, profile, member, (r) => extruded(model, r, d, profile, x, opts, r));
}

/**
 * A feature call's options with the press's point taken off and put on the
 * profile, for the region made on the way (`onNewRegion`): the feature's own
 * entry never carries it.
 */
function pressedOff(options: FeatureOptions, profile: Profile): { options: FeatureOptions; profile: Profile } {
  const { pressed, ...rest } = options;
  return { options: rest, profile: pressed ? { ...profile, at: pressed } : profile };
}

/**
 * The member a feature on region `r` records — the one its region's first
 * face was named by, as a feature's member has always been the one its call
 * named, when the outline has it; else the outline's first.
 */
function regionMember(model: Model, r: string, profile: Profile): string {
  const named = model.regionEntry(r).steps[0].member;
  return profile.loops[0].some((m) => memberName(m) === named) ? named : memberName(profile.loops[0][0]);
}

/**
 * The profile of a feature on region `r`: the journal's loops, walked by their
 * joins — a replay finds nothing — or else the region's boundary as the
 * drawing stands (`regionProfile`), along `frame` or the region's own plane.
 */
function featureProfile(model: Model, r: string, frame: string | null | undefined, loops: ProfileMember[][] | null | undefined,
                        words: ProfileWords, x: Expansion): Profile {
  const plane = frame ?? model.regionEntry(r).frame;
  if (loops != null) {
    const first = Array.isArray(loops) && Array.isArray(loops[0]) && loops[0].length ? memberName(loops[0][0]) : "";
    return givenProfile(model, first, plane, loops, words, x !== 12);
  }
  return regionProfile(model, r, plane);
}

/**
 * What a feature call says about the body it makes or changes
 * (docs/plans/solids-kernel.md): `{ mode: "cut" }`, `{ mode: "add", into:
 * "e1" }`. Typed as the call's last argument wherever it stands —
 * `extrude("l1", 10, { mode: "cut" })` — and journalled resolved, the mode
 * and the body both, like the frame and the loops.
 */
export interface FeatureOptions {
  mode?: FeatureMode;
  into?: string;
  /**
   * How an extrude ends when not blind: `"through"` (through all), `"upto"`
   * (up to a face) or `"symmetric"` (half each side) — `Extent`. An extrude's
   * only; journalled beside the mode, **with what it found resolved**
   * (docs/plans/through-all-relation.md): a replay runs on seeds and searches
   * nothing.
   */
  end?: Extent;
  /**
   * What the end resolved to (`EndTo`) — the journal's, never typed: for
   * through all, the far vertex held on the lid (`"p7"`), the depth it was
   * placed at where the far side has no vertex (`-15.4`), or null where
   * nothing was met; for up to a face, the depth a face that cannot be held
   * was placed at. Absent in a typed call, which finds it.
   */
  to?: EndTo;
  /** Up to a face: the face, as a relation writes one — `"e1:l2"`, `"e1.base"`. */
  face?: string;
  /** Up to a face only the kernel knows: the point it was picked at, which is where the lid is placed. Never journalled. */
  at?: number[];
  /**
   * Where the profile's face was pressed, in the world — what a feature tool's
   * press types beside the loops it names, so the region made for the call
   * remembers it (`RegionStep.at`; docs/plans/pull-and-press.md). Never in
   * the feature's own entry: the `region` entry ahead of it carries the point.
   */
  pressed?: number[];
}

/** What a through-all or up-to-face end resolved to: a point held, a depth placed at, or nothing met. */
export type EndTo = string | number | null;

/**
 * A feature call's arguments with its options taken off the end: the first
 * plain object among them, which must be the last thing given. At most
 * `positional` arguments before it.
 */
export function peelOptions(rest: readonly unknown[], op: string, positional: number): { args: unknown[]; options: FeatureOptions } {
  let end = rest.length;
  while (end > 0 && rest[end - 1] === undefined) end--;
  const at = rest.findIndex((a) => a !== null && typeof a === "object" && !Array.isArray(a));
  if (at < 0) {
    if (end > positional) throw new Error(`${op} takes at most ${positional} arguments after the member, then its options — got ${end}`);
    return { args: rest.slice(0, end), options: {} };
  }
  if (at !== end - 1) throw new Error(`${op}'s options — { mode: "cut" } — come last`);
  const raw = rest[at] as Record<string, unknown>;
  const keys = op === "extrude" ? ["mode", "into", "end", "face", "to", "at", "pressed"] : ["mode", "into", "pressed"];
  const said = op === "extrude" ? ["mode", "into", "end", "face"] : ["mode", "into"];
  for (const k of Object.keys(raw)) {
    if (!keys.includes(k)) throw new Error(`${op} has no option ${JSON.stringify(k)} — its options are { ${said.join(", ")} }`);
  }
  const options: FeatureOptions = {};
  // The press's point rides with the call to the region made for it, and no further (`onNewRegion`).
  if (raw.pressed !== undefined && raw.pressed !== null) options.pressed = givenPoint(raw.pressed, `${op}'s pressed`);
  if (raw.mode !== undefined && raw.mode !== null) {
    if (typeof raw.mode !== "string" || !(FEATURE_MODES as readonly string[]).includes(raw.mode)) {
      throw new Error(`${op}'s mode is one of ${FEATURE_MODES.map((m) => JSON.stringify(m)).join(", ")} — not ${JSON.stringify(raw.mode)}`);
    }
    options.mode = raw.mode as FeatureMode;
  }
  if (raw.into !== undefined && raw.into !== null) {
    if (typeof raw.into !== "string") throw new Error(`${op}'s into names a feature of the body — "e1" — not ${JSON.stringify(raw.into)}`);
    options.into = raw.into;
  }
  if (raw.end !== undefined && raw.end !== null && raw.end !== "blind") {
    if (typeof raw.end !== "string" || !(EXTENTS as readonly string[]).includes(raw.end)) {
      throw new Error(`${op}'s end is ${ENDS} — not ${JSON.stringify(raw.end)}`);
    }
    options.end = raw.end as Extent;
    if (options.end === "upto") {
      if (typeof raw.face !== "string") throw new Error(`${op}'s end "upto" ends on a face — { end: "upto", face: "e1:l2" } — and got ${JSON.stringify(raw.face)}`);
      options.face = raw.face;
      if (raw.at !== undefined && raw.at !== null) options.at = givenPoint(raw.at, `${op}'s at`);
    }
    if ("to" in raw && raw.to !== undefined) options.to = givenEndTo(raw.to, options.end, op);
  }
  return { args: rest.slice(0, Math.min(at, positional)), options };
}

/** The ends an extrude can be told, as every refusal lists them. */
const ENDS = '"blind" (the depth), "through" (through all), "upto" (up to a face) or "symmetric" (half each side)';

/** Three finite numbers, or the refusal that says what was given. */
function givenPoint(at: unknown, what: string): number[] {
  if (!Array.isArray(at) || at.length !== 3 || !at.every((c) => typeof c === "number" && Number.isFinite(c))) {
    throw new Error(`${what} is a point, [x, y, z] — got ${JSON.stringify(at)}`);
  }
  return [...at] as number[];
}

/** A journal's resolved end (`EndTo`), checked for shape: a point's name, a depth, or null for through; a depth for up to a face. */
function givenEndTo(to: unknown, end: Extent, op: string): EndTo {
  const depth = typeof to === "number" && Number.isFinite(to) && to !== 0;
  if (end === "through" && (to === null || typeof to === "string" || depth)) return to as EndTo;
  if (end === "upto" && depth) return to as number;
  throw new Error(`${op}'s "to" is what its end resolved to — a point's name or a depth for "through", a depth for "upto" — not ${JSON.stringify(to)}`);
}

/** The refusals options can have before anything is made: a body that is no feature, a new body told one. */
function checkOptions(model: Model, o: FeatureOptions, op: string): void {
  if (o.into === undefined) return;
  if (o.mode === "new") throw new Error(`${op}'s mode "new" makes a body of its own — it has no "into"`);
  if (!model.features.has(o.into)) throw new Error(`${op}'s into names a feature of the body it changes — "${o.into}" is not a feature`);
}

/**
 * The mode the record gets, once the feature is made (so its solid can be
 * probed): what the options said, the body resolved; or, said nothing, the
 * default — add to a body it touches, else new (modes.ts). Never throws: the
 * body has run, and an operation refuses only before it changes anything. A
 * cut or intersect that touches no body is kept, with no body — the
 * evaluation leaves it out and says so — rather than refused after the fact.
 *
 * **A replay decides nothing** (`live` false): its entry carries the mode
 * resolved, or carries none and means new — as an entry from before modes
 * does. So what is journalled is the options for anything but a new body,
 * and nothing for a new one: a new file's new bodies journal exactly what an
 * old file's did. Returns what to journal.
 */
function chooseMode(model: Model, name: string, o: FeatureOptions, op: string, live: boolean): FeatureOptions[] {
  const f = model.featureOf(name);
  let choice: FeatureOptions;
  if (o.mode === undefined && !live) choice = { mode: "new" };
  else {
    try {
      choice = o.mode === undefined ? defaultMode(model, f) : resolveMode(model, f, o.mode, o.into, op);
    } catch {
      choice = { mode: o.mode };
    }
  }
  const mode = choice.mode ?? "new";
  // A new body's record carries no mode, exactly as an old file's does: one
  // record, one meaning, however it was made.
  if (mode === "new") {
    delete f.mode;
    delete f.into;
    return [];
  }
  f.mode = mode;
  if (choice.into === undefined) delete f.into;
  else f.into = choice.into;
  return [{ mode, ...(choice.into === undefined ? {} : { into: choice.into }) }];
}

/**
 * Which expansion a feature was made by — and so which a replay must make it
 * by again, since the auto-names every later entry holds were handed out by it.
 *
 * - **12**, today's extrude and revolve: **no point at a crossing**
 *   (docs/plans/cut-keeps-no-points.md). A profile that runs through a
 *   crossing is twinned and walled only at its real vertices, and the
 *   crossing is found again from the drawing whenever the feature is drawn
 *   or built.
 * - **11**, a file of format 25 or below: every crossing of the profile
 *   **materialised** — a point held `on` both edges, twinned at the far end,
 *   walled — which is what pinned the owner's circle to his plate's edge
 *   (bug 88). Replayed exactly so, so the names come out as that file's
 *   later entries hold them, and converted at once to 12 (`unmaterialise`):
 *   the points, their holds, their twins and walls taken away by the ordinary
 *   cascade, and whatever a later entry put on them dropped with it, said in
 *   the log (persist.ts). Otherwise as 11 was: **no frame at all**. An extrude made
 *   a lid frame "so a sketch on the cap has a plane", and sketch-on-face builds
 *   that plane from the cap itself now (sketchface.ts); what the lid frame
 *   still did was double points — two rectangles extruded at once share one
 *   plane, which for the second stands off its profile, so the second lid frame
 *   laid three points of its own on the *first* lid's corners, the owner's
 *   *"i'm getting a lot of overlapping points"* (docs/plans/no-lid-frame.md).
 *   A revolve made end frames because a curve on its turned end face needed a
 *   turned orientation; a curve carries its own normal now
 *   (docs/plans/frameless-curves.md), and the twin rim's is held to its base's
 *   turned by the revolution's own `.n` block, so a revolve makes none either.
 * - **10**, a format-12 file's partial revolve and a format-10 file's extrude:
 *   a frame the feature makes (an extrude's lid, a revolve's end frames)
 *   **reuses the twin of every point of the frame it copies that is a profile
 *   vertex**, and makes a point of its own only for one that is not
 *   (`frameOver`). Kept for those files: their later entries name the end
 *   frames' points.
 * - **9**, files of format 9 and below: every such frame has three points of
 *   its own, made before the twins.
 *
 * The old ones are kept rather than translated away because each makes a
 * different number of points in a different order: an old file re-expanded
 * today would hand every point after its first extrude another name, and its
 * later entries — a `dist` on `p14`, a `deleteEntity("p20")` — would land on
 * the wrong points or on none. persist.ts writes the old expansion into such an
 * entry on the way in, so the file goes on saying which expansion it means
 * after it is saved again.
 *
 * Today's is what every call makes, and what an entry with no expansion means.
 */
export const EXPANSION: Readonly<Record<"extrude" | "revolve", Expansion>> = { extrude: 12, revolve: 12 };

function expansionOf(x: number | null | undefined, op: "extrude" | "revolve"): Expansion {
  if (x == null || x === EXPANSION[op]) return EXPANSION[op];
  if (x === 9 || x === 10 || x === 11) return x;
  const old = op === "extrude"
    ? "9 or 10 (a file of version 9 or 10, whose lid frame had points of its own or stood on the lid's), or 11 (a file of 25 or below, which made a point at every crossing)"
    : "9 or 10 (a file of version 9 or below, whose end frames had points of their own, or 10 to 12, whose end frames stood on the end face's corners), or 11 (a file of 25 or below, which made a point at every crossing)";
  throw new Error(`${op}'s expansion is ${old} or left out — got ${JSON.stringify(x)}`);
}

/** The journal's tail for an expansion: nothing for today's, so a new entry is the call as it always was. */
function expansionArgs(x: Expansion, op: "extrude" | "revolve"): number[] {
  return x === EXPANSION[op] ? [] : [x];
}

/**
 * The extrude tool's door: the region it found under a click, crossings and
 * all, extruded — and journalled exactly as a typed call is.
 */
export function extrudeProfile(model: Model, profile: Profile, depth?: number | null, given: FeatureOptions = {}): string {
  const { profile: pressed, options } = pressedOff(given, profile);
  profile = pressed;
  if (model.dim !== 3) throw new Error("extrude needs a 3D model — a 2D drawing has no direction out of its plane");
  checkOptions(model, options, "extrude");
  const d = extrudeDepth(depth);
  planSweep(model, profile);
  return onNewRegion(model, profile, memberName(profile.loops[0][0]), (r) => extruded(model, r, d, profile, EXPANSION.extrude, options, r));
}

function extrudeDepth(depth: number | null | undefined): number {
  const d = depth ?? DEFAULT_DEPTH;
  if (typeof d !== "number" || !Number.isFinite(d) || d === 0) {
    throw new Error(`extrude needs a non-zero depth, got ${JSON.stringify(depth)}`);
  }
  return d;
}

/**
 * Plans, then expands and journals — the entry read after the body, since it
 * names what the body materialised. On a region, the entry names the region
 * (`extrude("rg1", 10, …)`) and the record its outline's first member, which
 * is what a feature's member has always been.
 */
function extruded(model: Model, head: string, d: number, profile: Profile, x: Expansion, options: FeatureOptions,
                  region: string | null): string {
  const member = region === null ? head : regionMember(model, region, profile);
  const plan = planSweep(model, profile, x);
  // The frame's +z when the call was made — where the twins are seeded, and nothing else.
  const z = planeAxes(model, profile.frame)!.n;
  const live = model.journalling;
  let chosen: FeatureOptions[] = [];
  // What the entry says it was made by: today's, once an old file's 11 has had
  // its points taken away again (`unmaterialise`) — the entry then means what
  // it did and carries no name the model has not got; 9 and 10 stay.
  let wrote: Expansion = x;
  // What the end resolved to, known once the body is made: journalled, so a replay searches nothing.
  let ended: Pick<FeatureOptions, "end" | "face" | "to"> = {};
  // The depth as journalled: the one typed, or turned round where a face to end on stood behind the sketch.
  let depth = d;
  // The end condition rides with the mode in one options object — a new body's
  // has no mode to say, but a through or symmetric one still says how it ends.
  const said = (): FeatureOptions[] => {
    const o = { ...(chosen[0] ?? {}), ...ended };
    return Object.keys(o).length ? [o] : [];
  };
  // Options after the expansion: written out when there are options, so they do not land in its place.
  const tail = () => (said().length ? [wrote === EXPANSION.extrude ? null : wrote, ...said()] : expansionArgs(wrote, "extrude"));
  return model.asOperation("extrude", () => [head, depth, plan.frame, resolvedLoops(model, plan), ...tail()],
    () => {
      // Seeded where the lid will stand when it is symmetric; a held end's lid
      // is seated on what holds it once the record says what that is.
      const name = extrudeBody(model, member, d, plan, z, x, options.end === "symmetric" ? d / 2 : d);
      const f = model.featureOf(name, "extrude");
      if (region !== null) f.region = region;
      // An old file's expansion made points at the crossings: taken away now,
      // before the end is held — the lid's point is read off what is left.
      if (x !== 12) unmaterialise(model, name);
      wrote = f.expansion;
      // Before the mode is chosen: the default reads the solid the end condition makes.
      if (options.end === "symmetric") {
        f.extent = "symmetric";
        ended = { end: "symmetric" };
      } else if (options.end === "through") {
        // A typed call finds the far side; a replay is handed it — or, from a
        // file older than the relation, is handed nothing and holds nothing
        // until the file's values are back (persist.ts).
        const to = "to" in options ? options.to! : live ? throughTo(model, f) : undefined;
        if (to === undefined) f.extent = "through";
        else endThrough(model, f, to);
        ended = { end: "through", ...(to === undefined ? {} : { to }) };
      } else if (options.end === "upto") {
        const r = live && !("to" in options) ? uptoTo(model, f, options.face!, options.at ?? null) : { face: options.face!, to: options.to as number | undefined, turn: false };
        if (r.turn) { turnDepth(model, f); depth = -d; }
        endUpto(model, f, r.face, r.to);
        ended = { end: "upto", face: r.face, ...(r.to === undefined ? {} : { to: r.to }) };
      }
      chosen = chooseMode(model, name, options, "extrude", live);
      return name;
    });
}

/**
 * What a profile-taking operation says about itself in the refusals the two of
 * them share — so a revolve that cannot find its loop does not tell the user
 * how to call `extrude`.
 */
interface ProfileWords {
  op: "extrude" | "revolve" | "region";
  /** The call that narrows an ambiguous member to one loop, by its sketch frame. */
  narrowed: (member: string) => string;
  /** Why the operation needs a sketch frame at all. */
  needsFrame: string;
}

const EXTRUDE: ProfileWords = {
  op: "extrude",
  narrowed: (m) => `extrude(${JSON.stringify(m)}, depth, "f1")`,
  needsFrame: "an extrude runs along its profile's plane, +z",
};

const REVOLVE: ProfileWords = {
  op: "revolve",
  narrowed: (m) => `revolve(${JSON.stringify(m)}, axis, angle, "f1")`,
  needsFrame: "a revolve's end face lies on its profile's plane turned",
};

/**
 * The profile for the loop at `index` of `all` (what `findLoops` returned):
 * that loop, every loop inside it, and the frame it is extruded along. What the
 * extrude and revolve tools hand on for the region under a click. Throws when
 * no frame orients the loop — see `extrude`.
 *
 * A member that is part of its entity becomes a `Portion` between the
 * vertices it runs between, **in the entity's own direction** (loops.ts's
 * `memberLabel` order), whichever way the loop walks it, with its `span`; a
 * crossing among those vertices keeps its key for the walk, and `crossings`
 * says where it is (regions.ts, `regionMembers`).
 */
export function profileOf(model: Model, all: Loop[], index: number, frame?: string | null,
                          words: ProfileWords = EXTRUDE): Profile {
  return profileOfLoops(model, all, [index], frame, words);
}

/**
 * `profileOf` for loops chosen one by one — `indices` into `all`, the outline
 * first — rather than for a loop and everything inside it: what a region is
 * once its membership is the record's and not containment's (`featureRegion`),
 * and what the creating dialog builds once a hole has been clicked out of the
 * proposal. The frame is the outline's when none is named.
 */
export function profileOfLoops(model: Model, all: Loop[], indices: readonly number[], frame?: string | null,
                               words: ProfileWords = EXTRUDE): Profile {
  const f = frame ?? orientingPlane(model, all[indices[0]]);
  void words;
  return { frame: f, ...regionMembers(model, all, indices), cell: all[indices[0]] };
}

/** `profileOf`, for a revolve: the same region, and refusals that say "revolve". */
export function revolveProfileOf(model: Model, all: Loop[], index: number, toward?: number[]): Profile {
  return profileOf(model, all, index, orientingPlane(model, all[index], toward), REVOLVE);
}

/**
 * The region a loop bounds, as indices into `all`: the loop, then every loop
 * inside it in `findLoops` order. Every descendant, not only the children — a
 * hole's island is part of the region too, and even-odd decides it is solid.
 * What an extrude takes, and what the tool outlines before the click.
 */
export function regionOf(all: Loop[], index: number): number[] {
  const inner: number[] = [];
  const queue = [...all[index].children];
  while (queue.length) {
    const i = queue.shift()!;
    inner.push(i);
    queue.push(...all[i].children);
  }
  return [index, ...inner.sort((a, b) => a - b)];
}

/** The frames to try, the default first, then in creation order, the origin last — loops.ts's preference. */
function framesByPreference(model: Model): string[] {
  // A construction frame is reference: never the plane a feature is laid out by unless it is named.
  const all = model.frameNames().filter((f) => f !== ORIGIN && !model.isConstruction(f));
  const d = model.defaultFrame;
  return [...(d != null && all.includes(d) ? [d, ...all.filter((f) => f !== d)] : all), ORIGIN];
}

/**
 * The plane a loop is extruded along (or revolved in) when none is named — a
 * plane reference (`Model.planeKind`), always one, since **nothing makes a
 * frame for it** (docs/plans/frameless-curves.md):
 *
 * 1. the drawing plane — the work plane, the default frame or the origin —
 *    when the loop lies in it: a sketch on a face extrudes along that face, and
 *    follows it;
 * 2. else a frame the loop lies in, then one parallel to it — the default
 *    first and the origin last, so a loop drawn level runs along the origin's
 *    +z and a loop on a user's frame along that frame's, as they always did;
 * 3. else the loop's own plane (`facePlaneFor`): three of its points, facing
 *    `toward` (the viewer, so a positive depth comes out at them; headless the
 *    loop's own normal, loops.ts's — up for anything drawn level), or a whole
 *    circle's own plane. It used to be a frame of those three points, made by
 *    the layer above before the call; the points are the same, and no frame is.
 */
export function orientingPlane(model: Model, loop: Loop, toward: number[] = loop.plane.normal): string {
  const drawing = model.drawingPlane();
  // A construction frame is reference (docs/plans/fillets-one-thing.md): never
  // the plane a feature is laid out by unless it is named.
  if (!model.isConstruction(drawing) && liesIn(model, loop, drawing)) {
    // A curve's plane cannot be turned over the way three points can be
    // chosen facing the viewer: sketch on a cylinder's base, and the work
    // plane is the base rim, whose normal points up into the solid. A
    // positive depth there must come out at the viewer, so a curve plane
    // facing away gives way to the loop's own, facing `toward`.
    const away = model.planeKind(drawing) === "curve" && dot3(planeAxes(model, drawing)!.n, toward) < 0;
    if (!away) return drawing;
    return facePlaneFor(model, loop, toward);
  }
  if (loop.plane.frame !== null && !model.isConstruction(loop.plane.frame)) return loop.plane.frame;
  for (const f of framesByPreference(model)) {
    const axes = framePlaneAxes(model, f);
    if (axes && parallel(axes.n, loop.plane.normal)) return f;
  }
  return facePlaneFor(model, loop, toward);
}

/**
 * The entities a plane or axis reference stands on, for a feature's record to
 * name: a frame's name, a curve's, a face's three points, a line — and nothing
 * for the origin, which is no entity and can never be deleted out from under a
 * record (`ORIGIN`).
 */
function planeNames(model: Model, ref: string): string[] {
  return referentsOf(ref).filter((n) => model.entities.has(n));
}

/** Whether `loop` lies in the plane `ref` names: parallel to it, and on it. */
function liesIn(model: Model, loop: Loop, ref: string): boolean {
  const p = planeAxes(model, ref);
  if (!p || !parallel(p.n, loop.plane.normal)) return false;
  const off = Math.abs(dot3(sub3(loop.plane.origin, p.origin), p.n));
  return off <= 1e-6 * Math.max(1, Math.sqrt(Math.abs(loop.area)));
}
/** The loop `member` is in, found — and refused if it is in none, or in several. */
function foundProfile(model: Model, member: string, frame: string | null, words: ProfileWords): Profile {
  const { all, index } = foundLoop(model, member, frame, words);
  return profileOf(model, all, index, frame, words);
}

/** `foundProfile`'s search, without the profile: the loops there are, and which of them `member` is in. */
function foundLoop(model: Model, member: string, frame: string | null, words: ProfileWords): { all: Loop[]; index: number } {
  const all = findLoops(model);
  const mine = loopsWith(model, all, member, frame);
  if (mine.length === 0) {
    const where = frame === null ? "" : ` parallel to ${frame}`;
    throw new Error(`"${member}" is in no closed loop${where} — loops() lists the loops there are. A loop's ends join `
      + "only at a shared point or a coin (never by touching), and lie in one plane");
  }
  if (mine.length > 1) {
    const list = mine.map((i) => describeLoop(all[i], all)).join("; ");
    throw new Error(`"${member}" is in ${mine.length} loops — ${list}. Name the frame of the profile it is in `
      + `(${words.narrowed(member)}), name a member only one of them has, or click inside the `
      + `region with the ${words.op} tool`);
  }
  return { all, index: mine[0] };
}

/** The loops of `all` that `member` is in — parallel to `frame`'s plane, if one is named. `foundLoop`'s search, and `regionNaming`'s. */
function loopsWith(model: Model, all: Loop[], member: string, frame: string | null): number[] {
  const mine = all.map((_, i) => i).filter((i) => all[i].members.some((m) => m.name === member));
  if (frame === null) return mine;
  model.planeKind(frame);
  const axes = planeAxes(model, frame);
  if (!axes) throw new Error(`"${frame}" has collapsed — it has no plane for a profile to lie in`);
  return mine.filter((i) => parallel(all[i].plane.normal, axes.n));
}

/**
 * The shortest typed call that means the region at `index` of `all` (what
 * `findLoops` returned) — what the feature tools type on a confirm, so the log
 * shows a line a user could have written and the journal holds what that line
 * journals. In order of preference:
 *
 * - a member only this loop has: `extrude("l1", 20)` — the form `help()`
 *   teaches, and a plain rectangle's every time;
 * - a member only this loop has among those parallel to the frame that
 *   orients it: `extrude("l9", 20, "f2")` — a lid, whose edges are walls' too;
 * - the profile resolved, as the journal carries it: `extrude("l1", 20, "f1",
 *   [["l1", {"name": "l5", "from": "p3", "to": "p9"}, …]])` — a region every
 *   member of which is shared with a neighbour.
 *
 * Each is the region the typed call would find — the same loop, so the same
 * holes with it — because each asks `foundLoop`'s own question of the same
 * loops. Null when none can be typed: no frame orients the loop (the tool types
 * the plane first, so only a host with no command line meets this), or the
 * profile runs through a crossing no point marks yet, which a typed profile
 * cannot name (a key is not a point, see `givenProfile`) — the tool then calls
 * the operation itself, which materialises the crossing as a short form would.
 */
export function regionNaming(model: Model, all: Loop[], index: number, toward?: number[]):
    { member: string; frame: string | null; loops: ProfileMember[][] | null } | null {
  const own = all[index];
  const wholes = [...new Set(own.members.filter((m) => m.span === null).map((m) => m.name))];
  const only = (member: string, frame: string | null) => {
    const found = loopsWith(model, all, member, frame);
    return found.length === 1 && found[0] === index;
  };
  // The plane the call would run along. Where the bare call would choose the
  // same one, it need not be said; where only the viewer's side settles it —
  // a loop no frame orients, its own points facing the one who clicked — it
  // is typed, so the line in the log means what the click did.
  const frame = orientingPlane(model, own, toward);
  const said = frame === orientingPlane(model, own) ? null : frame;
  for (const m of wholes) if (only(m, null)) return { member: m, frame: said, loops: null };
  for (const m of wholes) if (only(m, frame)) return { member: m, frame, loops: null };
  const profile = profileOf(model, all, index, frame);
  if (profile.crossings?.size) return null;
  return { member: memberName(profile.loops[0][0]), frame, loops: profile.loops };
}

/**
 * The loop a typed `extrude` or `revolve` of `member` would find — refused as
 * the call refuses, when it is in none or several. What the command layer asks
 * to give a typed call the viewer's side (`orientingPlane`'s `toward`), which
 * only it knows.
 */
export function loopOfMember(model: Model, member: string, op: "extrude" | "revolve"): Loop {
  checkMember(model, member, op);
  const { all, index } = foundLoop(model, member, null, op === "extrude" ? EXTRUDE : REVOLVE);
  return all[index];
}

/**
 * A revolve of an ellipse is **out of scope** (docs/plans/sketch-shapes.md): its
 * surface is a revolution of an ellipse, which neither the exact B-rep
 * (solids.ts) nor STEP writing has a spelling for yet. Refused by name, before
 * anything is planned, whichever member of the profile was named.
 */
function refuseEllipse(model: Model, member: string): void {
  const e = model.entities.get(member);
  if (e?.kind === "ellipse") throw new Error(`"${member}" is an ellipse — revolving an ellipse is not supported yet`);
  if (e?.kind === "earc") throw new Error(`"${member}" is an elliptical arc — revolving an ellipse is not supported yet`);
}

/**
 * The kinds a profile is made of: a line, an arc, a circle, an ellipse or a
 * spline (docs/plans/spline.md) — and the pieces a trim leaves of the last two,
 * an elliptical arc and a spline of control points (docs/plans/trim-everything.md).
 */
function isProfileKind(kind: string | undefined): boolean {
  return kind === "line" || kind === "arc" || kind === "circle" || kind === "ellipse" || kind === "spline"
    || kind === "earc" || kind === "bspline";
}

/** How a refusal names what a profile is made of. */
const PROFILE_KINDS = "a line, arc, circle, ellipse or spline";

function checkMember(model: Model, member: string, op: "extrude" | "revolve"): void {
  const e = typeof member === "string" ? model.entities.get(member) : undefined;
  if (!e || !isProfileKind(e.kind)) {
    throw new Error(`${JSON.stringify(member)} is not ${PROFILE_KINDS} — ${op} names a member of the loop to ${op}`);
  }
  // Said by name rather than left to "in no closed loop", which would send the
  // reader looking for a gap in the outline that is not there.
  if (model.isConstruction(member)) throw new Error(constructionBoundsNothing(member, op));
}

/** Why a construction entity cannot be a profile's member, and the way out. */
function constructionBoundsNothing(name: string, op: string): string {
  return `"${name}" is construction geometry, which bounds no region — construction(${JSON.stringify(name)}, false) `
    + `makes it a boundary ${op} can use`;
}

/**
 * A profile handed over whole — the journal's, or typed — checked for shape: a
 * member is a name, or `{name, from, to}` naming two vertices. An entity may
 * be in a profile as several portions (a band across a circle runs along two
 * arcs of it), but whole only once, and no portion twice.
 */
function givenProfile(model: Model, member: string, frame: string | null | undefined, loops: unknown,
                      words: ProfileWords, made = false): Profile {
  if (typeof frame !== "string") throw new Error("a profile given as loops needs the frame it is drawn on");
  model.planeKind(frame);
  const vertex = (v: unknown) => typeof v === "string" || v === null;
  const isMember = (m: unknown) => typeof m === "string" || (m !== null && typeof m === "object" && !Array.isArray(m)
    && typeof (m as Record<string, unknown>).name === "string" && vertex((m as Record<string, unknown>).from) && vertex((m as Record<string, unknown>).to));
  const ok = Array.isArray(loops) && loops.length > 0
    && loops.every((l) => Array.isArray(l) && l.length > 0 && l.every(isMember));
  if (!ok) {
    throw new Error(`${words.op}'s loops are lists of member names, the outer loop first — or {name, from, to} `
      + "for the part of a member between two vertices, a point's name or null for a crossing");
  }
  // Copied field by field, so nothing else a hand-written entry carried rides along into the journal.
  const given = (loops as ProfileMember[][]).map((l) => l.map((m): ProfileMember =>
    (typeof m === "string" ? m : { name: m.name, from: m.from, to: m.to })));
  const flat = given.flat();
  const wholes = flat.filter((m) => typeof m === "string");
  const parts = flat.filter((m): m is Portion => typeof m !== "string");
  const texts = parts.map(memberText);
  // Two portions of one entity both written between crossings read the same
  // (`c1[×→×]`): the two arcs of a circle a band crosses, told apart by the
  // drawing and not by the record, so only named parts are held to once each.
  const named = parts.filter((p) => p.from !== null || p.to !== null).map(memberText);
  if (new Set(wholes).size !== wholes.length || new Set(named).size !== named.length
      || parts.some((p) => wholes.includes(p.name))) {
    throw new Error(`a member appears twice in ${words.op}'s loops`);
  }
  void texts;
  if (!flat.some((m) => memberName(m) === member)) throw new Error(`"${member}" is not in the loops given`);
  // A profile handed over whole is walked by its joins and never asks
  // findLoops, so it has to be told what findLoops would have left out. A
  // replay meets this only if the file was edited: the flag cannot be set on a
  // profile member (`construction`), so a journal never flags one first.
  const flagged = flat.map(memberName).find((n) => model.isConstruction(n));
  if (flagged !== undefined) throw new Error(constructionBoundsNothing(flagged, words.op));
  for (const p of parts) {
    for (const v of [p.from, p.to]) {
      if (v !== null && !model.entities.has(v) && v.includes("×")) {
        throw new Error(`"${v}" is a crossing's key, not a point — a key names a crossing by where it lies along an `
          + `edge, and a drag can renumber it, so a profile writes a crossing as null. ${words.op} by a member's name, or `
          + `click the region with the ${words.op} tool`);
      }
    }
  }
  // A vertex that is no point and no key — the name a file of 25 or below
  // gave a crossing it made a point of — is a crossing here: nothing by that
  // name will be made. Kept only where the expansion is the one that made it
  // (`made`), to make it again under that name and then take it away.
  if (!made) {
    for (const p of parts) {
      for (const k of ["from", "to"] as const) {
        const v = p[k];
        if (v !== null && !model.entities.has(v)) p[k] = null;
      }
    }
  }
  return { frame, loops: given };
}

/** One member of a profile loop, walked. */
interface Walked {
  name: string;
  kind: "line" | "arc" | "circle" | "ellipse" | "spline" | "earc" | "bspline";
  /**
   * Its ends in walk order; null for a whole circle. A vertex is a point's
   * name, or — at a crossing — a key (a found profile's) or null (a journal's):
   * no point, and nothing the feature makes (`isReal`).
   */
  from: string | null;
  to: string | null;
  /**
   * Its ends in the entity's own direction — a whole line's points, a whole
   * arc's start and end, a portion's `from` and `to` — the direction its twin
   * is made in. Null for a whole circle.
   */
  ends: [string | null, string | null] | null;
  /** Whether it is part of its entity. */
  part: boolean;
}

/** A profile walked by its joins, ready to expand — what extrude and revolve both plan from. */
interface SweepPlan {
  frame: string;
  loops: ProfileMember[][];
  walked: Walked[][];
  classOf: Map<string, number>;
  /** Where a found profile's crossings are now — an old expansion's seeds for the points it made of them. */
  crossings: Map<string, number[]> | null;
  /**
   * **Expansion 11 only** (an old file's): the vertices that are no point yet,
   * in walk order, each with the edges the profile bounds there — what that
   * expansion materialised. Empty for today's, which makes nothing at a
   * crossing.
   */
  toMake: { v: string; edges: string[] }[];
  /** The frames an old revolve turns for its end face (`sweptFrames`) — empty for everything today makes. */
  swept: string[];
  /** Each vertex an old expansion materialised, to the point it made — filled by the body, read by the journal. */
  made: Map<string, string>;
}

/**
 * Everything an extrude or revolve checks before it makes anything: the frame
 * has a plane, and every loop walks closed by its joins. Read off relations
 * and names only — which is what lets a replay, running on seeds, plan exactly
 * what the call did. `x` is the expansion the plan is for: 11, an old
 * file's, lists the crossings it made points of; anything else makes none.
 */
function planSweep(model: Model, profile: Profile, x: Expansion = EXPANSION.extrude): SweepPlan {
  if (!planeAxes(model, profile.frame)) throw new Error(`"${profile.frame}" has collapsed — it has no plane for a profile to lie in`);
  const classOf = joinClasses(model);
  const held = heldOnCurves(model);
  const walked = profile.loops.map((members) => walkLoop(model, classOf, held, members));
  // A crossing is where two edges meet: a profile that runs along one entity,
  // then along the same entity again through a vertex that is no point, names
  // a crossing of that entity with itself — a point the drawing does not have
  // (a name a file of 25 or below gave one, or a typo), on one edge only.
  for (const loop of walked) {
    loop.forEach((w, i) => {
      const next = loop[(i + 1) % loop.length];
      if (w.to === null && loop.length > 1 && next.name === w.name) {
        throw new Error(`"${w.name}" meets only itself where the profile ${loopLabel(profile.loops[walked.indexOf(loop)])} has a vertex that is no point — `
          + "a crossing is where two edges meet. Name a point of the drawing, or hold one there");
      }
    });
  }
  const toMake: { v: string; edges: string[] }[] = [];
  if (x !== 12) {
    for (const w of walked.flat()) {
      for (const v of [w.from, w.to]) {
        if (v === null || model.entities.has(v) || toMake.some((t) => t.v === v)) continue;
        const edges = [...new Set(walked.flat().filter((m) => m.ends?.includes(v)).map((m) => m.name))];
        if (edges.length < 2) {
          throw new Error(`"${v}" would be made where "${edges[0]}" meets only itself — a crossing is where two edges meet`);
        }
        toMake.push({ v, edges });
      }
    }
  }
  return {
    frame: profile.frame, loops: profile.loops, walked, classOf,
    crossings: profile.crossings ?? null, toMake, made: new Map(), swept: [],
  };
}

/** Whether a vertex of a plan is a real point — a point's name, after any an old expansion made (`real`). Null and a crossing's key are not. */
function isReal(model: Model, v: string | null): v is string {
  return v !== null && model.entities.get(v)?.kind === "point";
}

/**
 * The profile as the journal and the record carry it: a real point by its
 * name (an old expansion's just-made points by their new names), and **a
 * crossing as null** — never its key, which the next drag can renumber.
 */
function resolvedLoops(model: Model, plan: SweepPlan): ProfileMember[][] {
  const real = (v: string | null): string | null => {
    if (v === null) return null;
    const p = plan.made.get(v) ?? v;
    return model.entities.get(p)?.kind === "point" ? p : null;
  };
  return plan.loops.map((l) => l.map((m) => (typeof m === "string" ? m : { name: m.name, from: real(m.from), to: real(m.to) })));
}

/**
 * A loop's members walked end to end by their **joins** — the joined classes
 * loops.ts reads off the `coin` relations, never positions — starting forward
 * along the first unless its far end does not meet the second. The same walk at
 * the call and at every replay, so the twins come out in the same order under
 * the same names. Refuses a loop that does not close, naming where it breaks.
 *
 * A portion's ends are its `from` and `to`, and each must be on its entity *by
 * a relation*: one of its own ends (or joined to one), or a point held on it
 * as loops.ts reads a T (`heldOnCurves`). **A vertex that is no point is a
 * crossing** — a found profile's key, or a journal's null — and two members
 * meet there exactly when both end in one: a found profile's keys are the
 * same key, and a journal's nulls are read as meeting, which is all the entry
 * says of them (an old expansion's vertex, a name no point has yet, is a
 * class of its own until it is made).
 */
function walkLoop(model: Model, classOf: Map<string, number>, held: Held[], members: ProfileMember[]): Walked[] {
  const names = members.map(memberName);
  const label = members.map(memberText).join(",");
  const entity = (n: string) => {
    const e = model.entities.get(n);
    if (!e || !isProfileKind(e.kind)) {
      throw new Error(`"${n}" is not ${PROFILE_KINDS} — it cannot be part of a loop`);
    }
    return e;
  };
  const cls = (p: string | null) => (p === null ? null : classKey(classOf, p));
  // An open spline runs between its first and last points; a closed one is a
  // loop on its own, as a circle is.
  // An elliptical arc and a spline of control points run between their own two (`EntityKindSpec.ends`).
  const ownEnds = (e: Entity): [string, string] | null =>
    (e.kind === "line" ? [e.refs[0], e.refs[1]] : e.kind === "arc" ? [e.start, e.end]
      : e.kind === "spline" && !e.closed ? [e.points[0], e.points[e.points.length - 1]] : entityKind(e.kind)?.ends?.(e) ?? null);
  const closedOnItself = (e: Entity) => isClosedEntity(e);
  const onIt = (v: string | null, e: Entity): boolean => {
    if (v === null) return true; // a crossing: on both edges by where they are
    const kind = model.entities.get(v)?.kind;
    if (kind === undefined) return true; // a crossing's key, or a vertex an old expansion makes
    if (kind !== "point") throw new Error(`"${v}" is a ${kind}, not a point — a part of an edge runs between two points`);
    if (ownEnds(e)?.some((q) => cls(q) === cls(v))) return true;
    return held.some((h) => h.curve === e.name && cls(h.point) === cls(v));
  };
  const resolved = members.map((m) => {
    const e = entity(memberName(m));
    if (typeof m === "string") return { e, own: ownEnds(e), part: false };
    // There is no elliptic arc to twin a part of an ellipse with, so a region
    // an ellipse bounds only in part is found (loops.ts) but not built: said
    // here, by name, before anything is made (docs/plans/sketch-shapes.md).
    if (e.kind === "ellipse") {
      throw new Error(`a part of the ellipse "${e.name}" bounds this region — an ellipse makes a solid only whole, `
        + "on its own or as a hole; nothing yet can make part of one");
    }
    // Nor a part of a spline (docs/plans/spline.md): its twin would be a spline
    // through points that are no through-points of it. A whole one extrudes.
    if (e.kind === "earc") {
      throw new Error(`a part of the elliptical arc "${e.name}" bounds this region — an elliptical arc makes a solid only whole, `
        + "an edge from its start to its end; trim it to the piece meant (a curve crossing it, or a point held on it, cuts it)");
    }
    if (e.kind === "spline" || e.kind === "bspline") {
      throw new Error(`a part of the spline "${e.name}" bounds this region — a spline makes a solid only whole, `
        + "an edge from its first point to its last or a loop on its own; nothing yet can make part of one "
        + "(a curve crossing it, or a point held on it, cuts it)");
    }
    if (m.from !== null && m.from === m.to) throw new Error(`the part of "${m.name}" from "${m.from}" to itself is no part — name the whole member`);
    for (const v of [m.from, m.to]) {
      if (!onIt(v, e)) throw new Error(`"${v}" is not on "${m.name}" — a part of an edge runs between its own points, or points held on it`);
    }
    return { e, own: [m.from, m.to] as [string | null, string | null], part: true };
  });
  if (members.length === 1) {
    const { e, part } = resolved[0];
    if (!closedOnItself(e) || part) {
      throw new Error(`a loop of one member is a circle, an ellipse or a closed spline — "${names[0]}" is ${part ? "part of one" : e.kind === "arc" ? "an arc" : e.kind === "spline" ? "an open spline" : "a line"}`);
    }
    return [{ name: e.name, kind: e.kind as Walked["kind"], from: null, to: null, ends: null, part: false }];
  }
  const ends = (i: number): [string | null, string | null] => {
    const { e, own } = resolved[i];
    const noun = e.kind === "ellipse" ? "n ellipse" : e.kind === "spline" ? " closed spline" : " circle";
    if (!own) throw new Error(`a${noun} is a loop on its own — the whole of "${e.name}" cannot be part of the loop ${label}${e.kind === "circle" ? " (a part of it can)" : ""}`);
    return own;
  };
  const meets = (p: string | null, i: number) => ends(i).some((q) => cls(q) === cls(p));
  const apart = (a: string, b: string) => new Error(`"${a}" and "${b}" do not meet — the loop ${label} is not closed`);
  const walk = (i: number, from: string | null, to: string | null): Walked =>
    ({ name: names[i], kind: resolved[i].e.kind as Walked["kind"], from, to, ends: ends(i), part: resolved[i].part });

  const [a0, b0] = ends(0);
  const back = !meets(b0, 1);
  if (back && !meets(a0, 1)) throw apart(names[0], names[1]);
  const out: Walked[] = [walk(0, back ? b0 : a0, back ? a0 : b0)];
  for (let i = 1; i < members.length; i++) {
    const [a, b] = ends(i);
    const at = out[i - 1].to!;
    if (cls(a) === cls(at)) out.push(walk(i, a, b));
    else if (cls(b) === cls(at)) out.push(walk(i, b, a));
    else throw apart(names[i - 1], names[i]);
  }
  if (cls(out[out.length - 1].to!) !== cls(out[0].from!)) throw apart(names[names.length - 1], names[0]);
  return out;
}

/** A point's joined class — or, for a point no shared end or `coin` joins (one made since the classes were read), itself. */
function classKey(classOf: Map<string, number>, p: string): number | string {
  return classOf.get(p) ?? p;
}

/**
 * **Expansion 11 only — a file of format 25 or below replaying**: makes every
 * vertex of the profile that is no point yet a real one, under the name the
 * journal gives it, held on each edge the profile bounds there: `on` on a
 * line, `oncircle` on an arc or circle. In walk order, so the replay makes
 * the same points and relations under the same names that build did, and
 * every later entry of the file lands where it meant to. Everything made goes
 * through `made` (the feature owns it) — and is taken away again as soon as
 * the feature stands (`unmaterialise`): a crossing is no point of a feature's
 * (docs/plans/cut-keeps-no-points.md). Today's expansion lists nothing here.
 */
function materialise(model: Model, plan: SweepPlan, made: (name: string) => string): void {
  for (const { v, edges } of plan.toMake) {
    const seed = plan.crossings?.get(v) ?? placeholderSeed(model, edges);
    const p = model.addPoint(seed, plan.crossings?.has(v) ? null : v).name;
    plan.made.set(v, made(p));
    for (const e of edges) made(model.entities.get(e)!.kind === "line" ? pointOnLine(model, p, e) : onCircle(model, p, e));
  }
}

/**
 * Where a replay seeds a materialised point before the saved values put it
 * back: where the first two edges' lines come closest, when both are lines,
 * else halfway between the edges' first points. Nothing reads it but the
 * solver's starting guess.
 */
function placeholderSeed(model: Model, edges: string[]): number[] {
  const [a, b] = edges.map((n) => model.entities.get(n)!);
  if (a.kind === "line" && b.kind === "line") {
    const [p, q] = [model.coords(a.refs[0]), model.coords(b.refs[0])];
    const [u, v] = [sub3(model.coords(a.refs[1]), p), sub3(model.coords(b.refs[1]), q)];
    // The closest approach of p + s·u to q + t·v.
    const w = sub3(p, q);
    const [uu, uv, vv, uw, vw] = [dot3(u, u), dot3(u, v), dot3(v, v), dot3(u, w), dot3(v, w)];
    const den = uu * vv - uv * uv;
    if (den > 1e-12 * uu * vv) {
      const s = (uv * vw - vv * uw) / den;
      return p.map((x, i) => x + s * u[i]);
    }
  }
  const first = (e: Entity) => model.coords(model.refsOf(e)[0]);
  const [x, y] = [first(a), first(b)];
  return x.map((c, i) => (c + y[i]) / 2);
}

/**
 * One twin per joined class, made the first time a point of the class is
 * asked for, at `place(point)`: an extrude's lid and a revolve's end face both
 * twin this way, so their corners are joined exactly where the profile's are —
 * one point where the profile had a shared point or a coin — and the twin
 * face is itself a loop.
 */
function twinner(model: Model, classOf: Map<string, number>, place: (p: string) => number[], made: (n: string) => string) {
  const byClass = new Map<number | string, { base: string; twin: string }>();
  const twinOf = (p: string): string => {
    const k = classKey(classOf, p);
    let t = byClass.get(k);
    if (!t) {
      t = { base: p, twin: made(model.addPoint(place(p)).name) };
      byClass.set(k, t);
    }
    return t.twin;
  };
  return { twinOf, byClass };
}

/**
 * The frame an expansion makes over `base` — an extrude's lid, a revolve's end
 * frame — its points at `place` of `base`'s. **A point of `base` that is a
 * profile vertex stands on that vertex's twin** (`shared`, the twinner's
 * classes), because the twin is already there: a frame of three of the
 * profile's corners, as a frameless sketch's is, would otherwise lay three
 * points of its own exactly on three of the lid's, held there by the depth —
 * doubled labels, and three places that are each two points. Any other point
 * of `base` (a frame floating off the profile, a user's `plane()` elsewhere)
 * gets one of the frame's own, as before.
 *
 * Returns the frame and, as base/twin pairs, only the points it made: a shared
 * point's pair is already its corner's, and a dimension holds each place once.
 * A version-9 expansion calls this before there are any twins, so nothing is
 * shared — which is exactly what it did then.
 */
function frameOver(model: Model, base: string, classOf: Map<string, number>,
                   shared: Map<number | string, { base: string; twin: string }>,
                   place: (p: string) => number[], made: (n: string) => string): { frame: string; own: string[] } {
  const f = model.frame(base);
  const own: string[] = [];
  const [o, x, y] = [f.origin, f.xref, f.yref!].map((p) => {
    const t = shared.get(classKey(classOf, p));
    if (t) return t.twin;
    const q = made(model.addPoint(place(p)).name);
    own.push(p, q);
    return q;
  });
  return { frame: made(model.addFrame(o, x, y).name), own };
}

/**
 * A whole revolve's profile as the angle names it: each joined class's first
 * point, and each member with a normal of its own, paired with itself — the
 * walk's order, as `twinPoints` meets them (docs/plans/profiles-held.md). A
 * whole turn takes every one onto itself, so the pair is the honest shape of
 * "this is the profile", and `revolution` reads it as nothing to twin.
 */
function selfPairs(model: Model, plan: SweepPlan, real: (v: string) => string): string[] {
  const seen = new Map<number | string, string>();
  const take = (p: string) => {
    const k = classKey(plan.classOf, p);
    if (!seen.has(k)) seen.set(k, p);
    return p;
  };
  const curves: string[] = [];
  for (const loop of plan.walked) {
    for (const m of loop) {
      twinPoints(model, m, real, take);
      if (m.kind !== "line" && !curves.includes(m.name)) curves.push(m.name);
    }
  }
  return [...seen.values(), ...curves].flatMap((n) => [n, n]);
}

/**
 * Twins a member's points as the walk meets them — its from, its centre if it
 * has one, its to — so they are named in that order. **Only the real ones**:
 * a crossing is no point and gets no twin (docs/plans/cut-keeps-no-points.md),
 * so a portion of a circle between two crossings twins its centre alone.
 */
function twinPoints(model: Model, m: Walked, real: (v: string) => string, twinOf: (p: string) => string): void {
  const e = model.entities.get(m.name)!;
  const vertex = (v: string | null) => { if (v !== null && isReal(model, real(v))) twinOf(real(v)); };
  if (e.kind === "circle" && !m.part) { twinOf(e.center); return; }
  if (e.kind === "ellipse") { twinOf(e.center); twinOf(e.major); return; }
  // An elliptical arc's: its ends as an arc's, and its axes as an ellipse's.
  if (e.kind === "earc") { vertex(m.from); twinOf(e.center); twinOf(e.major); vertex(m.to); return; }
  // A spline's every point, in the way the walk goes along it — a spline of control points' too.
  if (e.kind === "spline" || e.kind === "bspline") {
    const pts = m.from !== null && m.from !== e.points[0] ? [...e.points].reverse() : e.points;
    for (const p of pts) twinOf(real(p));
    return;
  }
  vertex(m.from);
  if (e.kind === "arc" || e.kind === "circle") twinOf(e.center);
  vertex(m.to);
}

/** Whether every end of a walked member is a real point — what a twin member and a wall need at each end. */
function realEnds(model: Model, m: Walked, real: (v: string) => string): boolean {
  return m.ends === null || m.ends.every((v) => v !== null && isReal(model, real(v)));
}

/**
 * **The point a depth is measured from when the outline has none of its own**
 * — a slot right across a plate, every vertex of its region a crossing
 * (docs/plans/cut-keeps-no-points.md, the oracle's `cut-that-splits`). The
 * person's curves still have points: the first own point of the first member
 * that is a curve of the person's and not a piece another feature made (the
 * slot's corner, not the plate's lid corner, which is the plate's twin and
 * would double a point there). Its twin at the far end is the chord's, as a
 * circle's centre's is for a lens: a point of the person's, moved by the
 * depth, holding nothing of the person's where it is.
 */
function anchorPoint(model: Model, plan: SweepPlan): string {
  const made = new Set([...model.features.values()].flatMap((g) => g.owns));
  const own = (m: Walked): string | null => {
    const e = model.entities.get(m.name);
    if (!e) return null;
    const refs = model.refsOf(e).filter((p) => model.entities.get(p)?.kind === "point");
    return refs[0] ?? null;
  };
  const members = plan.walked.flat();
  const first = members.find((m) => !made.has(m.name) && own(m) !== null) ?? members.find((m) => own(m) !== null);
  if (!first) {
    throw new Error(`the profile ${loopLabel(plan.loops[0])} has no point of the person's to measure a depth from — `
      + "hold one of its corners (a point on both edges), or extrude a loop that has a corner or a centre");
  }
  return own(first)!;
}

/**
 * A member's twin, in the member's own direction, between the twins of its
 * ends: a line for a line or part of one; an arc about the twinned centre for
 * an arc, or for part of an arc or circle — the same sense about the same
 * normal, so the same part; a circle for a whole circle. A curve's twin is
 * seeded facing `normalFor` its base (its base's normal moved as the twin is:
 * as it is, for a translation; turned, for a turn) — a seed, which the
 * feature's dimension then holds (`extrusion`, `revolution`). **Null for a
 * portion that runs to a crossing**: there is no point at the far end to twin
 * between, and the rim there is drawn from the outline swept
 * (docs/plans/cut-keeps-no-points.md).
 */
function twinMember(model: Model, m: Walked, real: (v: string) => string, twinOf: (p: string) => string,
                    normalFor: (curve: string) => number[]): string | null {
  const e = model.entities.get(m.name)!;
  if (!realEnds(model, m, real)) return null;
  if (e.kind === "circle" && !m.part) return model.addCircle(twinOf(e.center), model.radius(e.name), normalFor(e.name)).name;
  // A whole ellipse's twin: its centre's and major end's twins, its minor, its
  // normal — the depth holds the minor and the normal to the base's (`extrusion`).
  if (e.kind === "ellipse") {
    const raw = e.normal ? e.normal.map((i) => model.problem.getVar(i)) : null;
    return addEllipse(model, twinOf(e.center), twinOf(e.major), semiAxes(model, e.name).b, raw ? normalFor(e.name) : null).name;
  }
  // A spline's twin is the spline through its points' twins, open or closed as
  // it is: a spline is its points, so the depth's point pairs hold all of it.
  if (e.kind === "spline") return addSpline(model, e.points.map((p) => twinOf(real(p))), e.closed === true);
  // The piece of an ellipse: its twin from its ends' twins about its axes' twins, its minor and normal held as an ellipse's are.
  if (e.kind === "earc") {
    const raw = e.normal ? e.normal.map((i) => model.problem.getVar(i)) : null;
    return addEllipticArc(model, twinOf(e.center), twinOf(e.major), semiAxes(model, e.name).b, twinOf(real(e.start)), twinOf(real(e.end)),
      raw ? normalFor(e.name) : null).name;
  }
  // The piece of a spline: the same knots on its points' twins — exactly the curve moved, a B-spline being affine in its points.
  if (e.kind === "bspline") return addBSpline(model, e.points.map((p) => twinOf(real(p))), e.knots).name;
  const [a, b] = m.ends!.map((v) => twinOf(real(v!)));
  if (e.kind === "line") return model.addLine(a, b).name;
  if (e.kind === "arc" || e.kind === "circle") return model.addArc(twinOf(e.center), a, b, model.radius(e.name), normalFor(e.name)).name;
  throw new Error(`"${m.name}" is not a line, arc or circle`); // unreachable: walkLoop checked
}

/**
 * What a feature's record names as built on: every profile entity once, and
 * every point a portion runs to that was a point before the call (a T's, or a
 * crossing another feature made) — so deleting one takes the record, as
 * deleting a profile member does, and a record never names a point that is
 * gone.
 */
function builtOn(model: Model, plan: SweepPlan): string[] {
  const out = new Set<string>();
  for (const loop of plan.loops) {
    for (const m of loop) {
      out.add(memberName(m));
      if (typeof m !== "string") for (const v of [m.from, m.to]) if (isReal(model, v) && !plan.made.has(v)) out.add(v);
    }
  }
  return [...out];
}

/**
 * The expansion, in an order a replay reproduces name for name: the crossings
 * made points (each with its holds), one twin point per joined class in walk
 * order, the twin members, the walls, the depth, the record. An old file's
 * expansion also makes the lid frame it made (`Expansion`): version 10's after
 * the twins, standing on them where it can (`frameOver`); version 9's before
 * them, all three of its points its own.
 */
function extrudeBody(model: Model, member: string, depth: number, plan: SweepPlan, z: number[], x: Expansion, seed = depth): string {
  const { frame, walked, classOf } = plan;
  const owns: string[] = [];
  const made = (name: string) => { owns.push(name); return name; };
  materialise(model, plan, made);
  const real = (v: string) => plan.made.get(v) ?? v;
  // Seeds only: the depth relation is what holds them, and the solve after the
  // call settles any frame that has turned since the plan was made.
  const lifted = (p: string) => model.coords(p).map((c, i) => c + seed * z[i]);

  // An old file's lid frame: the sketch frame, moved. Its own points are held
  // there by the depth's pairs — read as a datum, so the lid can never turn the
  // sketch.
  const before = x === 9 ? frameOver(model, frame, classOf, new Map(), lifted, made) : null;
  const { twinOf, byClass } = twinner(model, classOf, lifted, made);
  for (const loop of walked) for (const m of loop) twinPoints(model, m, real, twinOf);
  const lid = before ?? (x === 10 ? frameOver(model, frame, classOf, byClass, lifted, made) : null);
  const top = lid?.frame;

  // A twin curve faces as its base does: a translation turns nothing, so it is
  // the same orientation and the same arc, with no side to decide — and the
  // depth holds the two normals together from here on (`extrusion`). A
  // portion running to a crossing has none (`twinMember`).
  const own = (n: string | null) => (n === null ? null : made(n));
  const twins = walked.map((loop) => loop.map((m) => own(twinMember(model, m, real, twinOf, (c) => model.normalOf(c)))));

  // A wall at every real corner, base to twin — once per joined class, so a
  // corner two loops share has one. A circle has none (see `extrude`), and
  // nor has a crossing: its wall line is drawn from the outline swept.
  const walls: string[] = [];
  const walled = new Set<number | string>();
  for (const loop of walked) {
    for (const m of loop) {
      if (m.from === null || !isReal(model, real(m.from))) continue;
      const k = classKey(classOf, real(m.from));
      if (walled.has(k)) continue;
      walled.add(k);
      const { base, twin } = byClass.get(k)!;
      walls.push(made(model.addLine(base, twin).name));
    }
  }

  // The depth: corners and centres first (the label sits on the first wall),
  // then the curves' radii, then an old lid frame's own points.
  const pairs: string[] = [];
  for (const { base, twin } of byClass.values()) pairs.push(base, twin);
  walked.forEach((loop, i) => loop.forEach((m, j) => { const t = twins[i][j]; if (m.kind !== "line" && t !== null) pairs.push(m.name, t); }));
  pairs.push(...(lid?.own ?? []));
  // A profile every vertex of which is a crossing (a slot right across the
  // plate) has nothing on its outline to measure a depth from: a point of the
  // person's curves, off the outline, is twinned for it (`anchorPoint`).
  if (!chordPair(model, frame, pairs)) {
    const a = anchorPoint(model, plan);
    pairs.unshift(a, twinOf(a));
  }
  const held = made(extrusion(model, frame, depth, ...pairs));

  const name = model.addFeature({
    kind: "extrude", member, frame, ...(top === undefined ? {} : { top }), depth: held, expansion: x,
    loops: resolvedLoops(model, plan), twins, walls,
    names: [...new Set([...builtOn(model, plan), ...planeNames(model, frame), ...owns])], owns,
  }).name;
  squareChord(model, name, held);
  flattenProfile(model, name);
  return name;
}

/**
 * Moves an extrude's twins to where its depth, just set, puts them: each
 * pair's offset scaled from the reach it stood at to the reach it stands at
 * now, sign and all. **Seeds only, as the extrude's own are**: the chord holds
 * its length, not its side or which end gives (relations/extrusion.ts), so a
 * solve left to find the new depth from the old one would share it between
 * base and lid — measured: a free rectangle's base dropped 5.9 and tilted for
 * a depth set from 10 to 25 — and a depth set across zero would fold every
 * wall through nothing to reach the other side. Seated first, nothing has
 * anything left to do but the lid, as a dimension edit means. Every relation
 * still holds both ways: this is where the solve starts, not what it may do.
 */
export function reseatLid(model: Model, depth: string, reachWas: number): void {
  const r = model.relations.get(depth);
  if (!r || r.op !== "extrusion" || !(Math.abs(reachWas) > 0)) return;
  const k = lidReach(model, depth, r.args[1] as number) / reachWas;
  if (!Number.isFinite(k) || k === 1) return;
  const pairs = r.args.slice(2) as string[];
  for (let i = 0; i < pairs.length; i += 2) {
    const [b, t] = [pairs[i], pairs[i + 1]];
    if (model.entities.get(b)?.kind !== "point" || model.entities.get(t)?.kind !== "point") continue;
    const [B, T] = [model.coords(b), model.coords(t)];
    model.setCoords(t, B.map((c, j) => c + k * (T[j] - c)));
  }
}

/**
 * The chord most of an extrusion's point pairs agree on now, or null for one
 * with none. Not the chord pair's alone: an operation on the profile — a
 * fillet trimming a corner, a regeneration re-pointing an edge — may have just
 * moved that very base, and then its twin is the one pair that disagrees.
 */
function sharedChord(model: Model, depth: string): number[] | null {
  const r = model.relations.get(depth);
  if (!r || r.op !== "extrusion") return null;
  const pairs = r.args.slice(2) as string[];
  const offsets: number[][] = [];
  for (let i = 0; i < pairs.length; i += 2) {
    if (model.entities.get(pairs[i])?.kind !== "point" || model.entities.get(pairs[i + 1])?.kind !== "point") continue;
    const [b, t] = [model.coords(pairs[i]), model.coords(pairs[i + 1])];
    offsets.push(t.map((c, k) => c - b[k]));
  }
  let best: number[] | null = null, votes = 0;
  for (const c of offsets) {
    const tol = 1e-7 * Math.max(1, Math.hypot(...c));
    const n = offsets.filter((d) => Math.hypot(...d.map((x, k) => x - c[k])) <= tol).length;
    if (n > votes) { votes = n; best = c; }
  }
  return best;
}

/**
 * Every twin of an extrusion seated at its base plus `chord`, before the solve
 * after a regeneration: **seeds, as the expansion's own are**. Left to the
 * solve, a twin a fillet's trim left behind would be pulled back by a
 * minimum-norm step shared out over every free variable — the solid's turn
 * among them — and a block filleted at a corner came back tilted 0.3 in 10
 * (measured, the first-run walkthrough's rectangle). Seated, nothing is left
 * for the solve but what the fillet itself asks.
 */
function seatTwins(model: Model, depth: string, chord: number[]): void {
  const r = model.relations.get(depth);
  if (!r || r.op !== "extrusion") return;
  const pairs = r.args.slice(2) as string[];
  for (let i = 0; i < pairs.length; i += 2) {
    const [b, t] = [pairs[i], pairs[i + 1]];
    if (model.entities.get(b)?.kind !== "point" || model.entities.get(t)?.kind !== "point") continue;
    model.setCoords(t, model.coords(b).map((c, k) => c + chord[k]));
  }
}

/** The name an extrude's (or edge extrude's) perpendicular goes by: its record's, so it claims no `r`. */
export function perpName(record: string): string {
  return `${record}_perp`;
}

/** The name an extrude's flat-profile relation goes by (`e1_flat`): its record's, claiming no `r`, as the perpendicular's. */
export function flatName(record: string): string {
  return `${record}_flat`;
}

/**
 * The extrude's profile held flat — `flat(e1)`, named `e1_flat`
 * (docs/plans/flat-profile.md): the feature's own relation, beside its
 * perpendicular, visible and deletable. Made for a profile of four points or
 * more; a triangle or a lone circle has nothing to hold and gets none (see
 * `profileFlat`). **Named for the record, claiming no counter**, so a file
 * from before replays every later `r` under the name it had and gains the
 * relation all the same. A revolve needs none: its `revolution` holds the
 * profile in the plane through the axis. An edge extrude needs none either:
 * its curves are open, and the surface between them is drawn, not swept by
 * the kernel as a solid.
 */
function flattenProfile(model: Model, record: string): void {
  if (model.has(flatName(record)) || profilePoints(model, record).length < 4) return;
  model.namedRelation(flatName(record), () => profileFlat(model, record));
}

/**
 * The extrude's chord held square to its profile — `perp(b₀, t₀, e1)`, named
 * `e1_perp` (docs/plans/profiles-held.md, the owner: *"how could you have a
 * relation inside an extrude? that doesnt really make sense to me"*). An
 * ordinary relation, visible and deletable: deleted, the chord is free to
 * lean, and an `ang(wall, e1, θ)` makes the extrude drafted or oblique. The
 * chord's pair of points rather than a wall line, so a circle's extrude,
 * which has no wall, has one too. **Named for the record, claiming no
 * counter**, so a file from before it replays every later `r` under the name
 * it had and gains the perpendicular all the same: its solids stop skewing.
 */
function squareChord(model: Model, record: string, depth: string): void {
  const d = model.relationOf(depth);
  const pair = chordPair(model, d.args[0] as string, d.args.slice(2) as string[]);
  if (!pair || model.has(perpName(record))) return;
  model.namedRelation(perpName(record), () => perpendicular(model, pair.base, pair.twin, record));
}

// --- revolve ----------------------------------------------------------------

/**
 * Revolves the closed loop `member` is in about `axis` — through `angle`
 * radians, a whole turn when not told one — and returns the new feature's name.
 *
 * **Extrude's sibling, and most of it is not geometry.** A sweep is not
 * finitely many entities, so the surface of revolution is drawn from the live
 * profile every frame (faces.ts) and stored nowhere, exactly as an extrude's
 * faces are, only more of them. What is real: the profile (the user's, as it
 * was); the **axis**, a frame-axis reference (`"f1.y"`) or a line's name, read
 * as a datum and never pushed; **one `revolution` dimension** carrying the
 * angle, `d`-named and `set`-able, in radians with degrees on its label (`ang`'s
 * seam); and, for a **partial** revolve, the **end face** — a twin of every
 * profile corner, member and frame, turned through the angle about the axis and
 * held there by the dimension's closed-form rotation residuals. So
 * `set("d9.value", θ)` swings the end face, and the end face is ordinary
 * geometry a sketch can be constrained against: the one-model payoff, as an
 * extrude's lid is.
 *
 * **A whole turn makes no twins.** Its end face would be its start face, so
 * there is nothing to hold and the dimension holds nothing. Turning a full
 * revolve partial is a new feature, not a new value — there is no end face to
 * swing, and growing one inside `set` would be an operation pretending to be a
 * dimension edit — so a `set` on a full revolve's angle refuses and says so;
 * a partial one `set` to a whole turn refuses too (see `revolution`).
 *
 * **A split region revolves as itself**, exactly as it extrudes: its crossings
 * materialised first, as points held on the edges through them and owned by
 * the feature — a whole turn included, since its surface is swept from the
 * profile between those points every frame — and, for a partial turn, a twin
 * per vertex and a twin line or arc per portion on the end face.
 *
 * **The axis lies in the profile's plane, and the profile on one side of it.**
 * An axis leaning out of the plane, or beside it, does not make a solid of
 * revolution of this profile; a profile crossing the axis would pass through
 * itself as it turned. Both are refused, naming the geometry. **Touching is
 * allowed**: a profile with an edge or a corner on the axis closes the surface
 * there — a semicircle on its diameter turns into a sphere, a right triangle on
 * a leg into a cone, and the half of a rectangle on one side of a line across
 * it, about that line, into a cylinder. A twin of a point on the axis sits
 * where its base does.
 *
 * **Which loop** — exactly `extrude`'s: the loop `member` is in, every loop
 * inside it riding along as holes (turned, a hole is a tunnel round the axis),
 * `frame` to narrow when the member is in several. The revolve tool skips the
 * question, handing over the region under its first click.
 *
 * **Journalled as the call, with the profile resolved** —
 * `revolve("l1", "f1.y", 4.712, "f1", [["l1","l2","l3","l4"]])`, portions and
 * materialised points as `extrude` journals them — for extrude's measured
 * reason (a replay runs on seeds, where a profile of free lines has no loop),
 * and with the axis as the string that names it, which is already resolved:
 * `yaxis()` typed at the call has become `"f1.y"` by the time the call sees
 * it. Given loops a replay only walks them by their joins. The **geometric
 * refusals** — the axis in the plane, the profile on one side — are the call's
 * and the tool's, never a replay's: they read positions, and a replay has only
 * seeds to read.
 *
 * **`expansion`** is extrude's: `9` for an entry from a file of version 9 or
 * below, whose end frames had three points of their own (see `Expansion`).
 *
 * An operation, refusing before it changes anything. 3D only.
 */
export function revolve(model: Model, member: string, axis: string, ...rest: unknown[]): string {
  if (model.dim !== 3) throw new Error("revolve needs a 3D model — a 2D drawing has nothing to turn out of its plane into");
  const { args, options } = peelOptions(rest, "revolve", 5);
  const [angle, frame, loops, expansion, swept] = args as [number | null | undefined, string | null | undefined,
    ProfileMember[][] | null | undefined, number | null | undefined, unknown];
  const a = revolveAngle(angle);
  const x = expansionOf(expansion, "revolve");
  if (typeof member === "string") member = standsFor(model, member);
  if (typeof member === "string" && model.regions.has(member)) {
    axisReader(model, axis);
    checkOptions(model, options, "revolve");
    const profile = featureProfile(model, member, frame, loops, REVOLVE, x);
    if (loops == null) checkRevolve(model, profile, axis);
    return revolved(model, member, axis, a, profile, x, isFullTurn(a) ? [] : sweptFrames(model, profile.frame, x, swept), options, member);
  }
  checkMember(model, member, "revolve");
  refuseEllipse(model, member);
  axisReader(model, axis); // a name that is not an axis says so before anything is looked for
  checkOptions(model, options, "revolve");
  const found = loops != null ? givenProfile(model, member, frame, loops, REVOLVE, x !== 12) : foundProfile(model, member, frame ?? null, REVOLVE);
  const { profile, options: opts } = pressedOff(options, found);
  if (loops == null) checkRevolve(model, profile, axis);
  const turned = isFullTurn(a) ? [] : sweptFrames(model, profile.frame, x, swept);
  if (!model.journalling) return revolved(model, member, axis, a, profile, x, turned, opts, null);
  planSweep(model, profile, x); // the walk's own refusals first, before a region is looked for
  return onNewRegion(model, profile, member, (r) => revolved(model, r, axis, a, profile, x, turned, opts, r));
}

/**
 * The revolve tool's door: a profile it found under a click, refused on the
 * geometry exactly as a typed call is (`checkRevolve`), then revolved — so the
 * journal entry is the one a typed call makes.
 */
export function revolveProfile(model: Model, profile: Profile, axis: string, angle?: number | null, given: FeatureOptions = {}): string {
  if (model.dim !== 3) throw new Error("revolve needs a 3D model — a 2D drawing has nothing to turn out of its plane into");
  const { profile: pressed, options } = pressedOff(given, profile);
  profile = pressed;
  const a = revolveAngle(angle);
  axisReader(model, axis);
  checkOptions(model, options, "revolve");
  checkRevolve(model, profile, axis);
  planSweep(model, profile);
  return onNewRegion(model, profile, memberName(profile.loops[0][0]), (r) => revolved(model, r, axis, a, profile, EXPANSION.revolve, [], options, r));
}

function revolveAngle(angle: number | null | undefined): number {
  const a = angle ?? FULL_TURN;
  if (typeof a !== "number" || !Number.isFinite(a) || a === 0 || Math.abs(a) > FULL_TURN + 1e-9) {
    throw new Error(`revolve needs an angle in radians, more than 0 and at most a whole turn (2π), got ${JSON.stringify(angle)}`);
  }
  return a;
}

/** Plans, then expands and journals — as `extruded`, on a region as it is. */
function revolved(model: Model, head: string, axis: string, a: number, profile: Profile, x: Expansion,
                  swept: string[], options: FeatureOptions, region: string | null): string {
  const member = region === null ? head : regionMember(model, region, profile);
  const plan = { ...planSweep(model, profile, x), swept };
  let wrote: Expansion = x; // as `extruded`'s: today's once an old 11 has been taken away again
  // An ellipse anywhere in the profile — the outline or a hole — has no
  // surface of revolution this app can write (`refuseEllipse`).
  const oval = plan.walked.flat().find((w) => w.kind === "ellipse" || w.kind === "earc");
  if (oval) throw new Error(`"${oval.name}" is an ellipse — revolving an ellipse is not supported yet`);
  // An old revolve's turned frames ride in its entry only where they are more
  // than its sketch frame, so an old entry re-saves as it came in. Options,
  // when there are any, come after both, the two written out (null for
  // none) so neither lands in the other's place.
  const tail = swept.length > 1 ? [swept] : [];
  const live = model.journalling;
  let chosen: FeatureOptions[] = [];
  const end = () => (chosen.length
    ? [wrote === EXPANSION.revolve ? null : wrote, tail.length ? tail[0] : null, ...chosen]
    : [...expansionArgs(wrote, "revolve"), ...tail]);
  return model.asOperation("revolve", () => [head, axis, a, plan.frame, resolvedLoops(model, plan), ...end()],
  () => {
    const name = revolveBody(model, member, axis, a, plan, x);
    if (region !== null) model.featureOf(name).region = region;
    if (x !== 12) unmaterialise(model, name);
    wrote = model.featureOf(name).expansion;
    chosen = chooseMode(model, name, options, "revolve", live);
    return name;
  });
}

/**
 * How far a profile may stray across its axis, or the axis out of the
 * profile's plane, and still count as on one side and in the plane: a
 * millionth of the drawing's size — loops.ts's `liesOn` — and, for the axis's
 * lean, fillet's `IN_PLANE_SINE`.
 */
const SWEEP_TOL = 1e-6;

/**
 * The geometric refusals: the axis lies in the profile's plane (its direction
 * along it, a point of it on it), and the profile keeps to one side of it
 * (touching allowed). Reads positions, so only a live call asks it — see
 * `revolve`. A portion is measured over its own part, between where its ends
 * are now (a crossing's where `profileOf` found it): the half of a split
 * region that only touches the axis is on one side, though the edges it is
 * cut from run on across.
 */
export function checkRevolve(model: Model, profile: Profile, axis: string): void {
  const ax = axisReader(model, axis).read();
  if (ax.dir.every((c) => c === 0)) throw new Error(`the axis ${axis} has collapsed — it has no direction to turn about`);
  const plane = planeAxes(model, profile.frame);
  if (!plane) throw new Error(`"${profile.frame}" has collapsed — it has no plane for a profile to lie in`);
  checkRevolveIn(model, profile, axis, plane.n, ` (${profile.frame}'s)`);
}

/**
 * `checkRevolve` for a region no frame orients yet, asked of the loop's own
 * plane: what the revolve tool and the command line ask *before* they make the
 * frame a revolve of it needs, so an axis it refuses leaves no frame behind.
 * Which way round the loop's normal points does not matter — every question
 * is about lying in the plane, or keeping to one side of a line in it.
 */
export function checkRevolveRegion(model: Model, all: Loop[], index: number, axis: string): void {
  const ax = axisReader(model, axis).read();
  if (ax.dir.every((c) => c === 0)) throw new Error(`the axis ${axis} has collapsed — it has no direction to turn about`);
  checkRevolveIn(model, regionMembers(model, all, [index]), axis, all[index].plane.normal, "");
}

/** The two geometric refusals, about a plane of normal `n`; `whose` names it in the message, if anything does. */
function checkRevolveIn(model: Model, profile: Pick<Profile, "loops" | "crossings">, axis: string, n: number[],
                        whose: string): void {
  const ax = axisReader(model, axis).read();
  const plane = { n };
  const names = profile.loops[0].map(memberText).join(",");
  const lean = Math.abs(dot3(ax.dir, plane.n));
  if (lean > IN_PLANE_SINE) {
    const deg = Math.round((Math.asin(Math.min(1, lean)) * 180) / Math.PI * 1000) / 1000;
    throw new Error(`the axis ${axis} leans ${deg}° out of the plane of the profile ${names}${whose} — a `
      + "revolve turns a profile about an axis lying in its own plane, or it makes no solid of revolution");
  }
  const members = profile.loops.flat();
  const entities = [...new Set(members.map(memberName))].map((n) => model.entities.get(n)!);
  // The drawing's size, as far as this profile and axis are concerned: how far
  // any of it reaches from the axis's origin, a rim by its radius.
  const reach = (e: Entity) => model.refsOf(e).map((p) => Math.hypot(...sub3(model.coords(p), ax.origin))
    + (e.kind === "circle" || e.kind === "arc" ? model.radius(e.name) : 0));
  const tol = SWEEP_TOL * Math.max(1, ...entities.flatMap(reach));
  const first = entities[0];
  const onProfile = model.coords(first.kind === "line" ? first.refs[0] : model.refsOf(first)[0]);
  const off = Math.abs(dot3(sub3(ax.origin, onProfile), plane.n));
  if (off > tol) {
    throw new Error(`the axis ${axis} runs ${Math.round(off * 1000) / 1000} off the plane of the profile ${names}`
      + `${whose}, parallel to it — a revolve turns a profile about an axis lying in its own plane`);
  }
  // Which side of the axis, across the plane: the in-plane direction square to it.
  const w = cross3(plane.n, ax.dir);
  // A crossing's place: where the found profile says it is, or along the part's
  // span; a journal's bare null (no span, a replay) measures the whole member.
  const at = (m: Portion, v: string | null, k: 0 | 1): number[] | null => {
    if (v !== null && profile.crossings?.has(v)) return profile.crossings.get(v)!;
    if (v !== null && model.entities.get(v)?.kind === "point") return model.coords(v);
    return m.span ? pointAlong(model, m.name, m.span[k]) : null;
  };
  let lo = Infinity, hi = -Infinity;
  for (const m of members) {
    const e = model.entities.get(memberName(m))!;
    const [a, b] = typeof m === "string" ? [null, null] : [at(m, m.from, 0), at(m, m.to, 1)];
    const ends = a && b ? [a, b] as [number[], number[]] : null;
    for (const s of sideRange(model, e, ax.origin, w, ends)) { lo = Math.min(lo, s); hi = Math.max(hi, s); }
  }
  if (lo < -tol && hi > tol) {
    throw new Error(`the profile ${names} crosses the axis ${axis} — turned about it, it would pass through itself. `
      + "Keep it to one side of the axis; touching it is fine, and closes the solid there");
  }
}

/**
 * How far across the axis a member reaches, both ways: its signed distances
 * along `w` from `origin` at its ends and — for an arc or circle — at the
 * extremes of its rim that it actually sweeps through, so a bulge over the axis
 * is caught as surely as a corner. `ends`, for a portion, are where its two
 * ends are, and only the part between them counts.
 */
function sideRange(model: Model, e: Entity, origin: number[], w: number[], ends: [number[], number[]] | null): number[] {
  const s = (p: number[]) => dot3(sub3(lift3(p), origin), w);
  if (e.kind === "line") return (ends ?? e.refs.map((p) => model.coords(p))).map(s);
  const f = curveFrame(model, e);
  if (!f) return model.refsOf(e).map((p) => s(model.coords(p)));
  const [t0, t1] = ends ? portionAngles(f, ends[0], ends[1]) : [0, f.sweep];
  const [a, b, c] = [f.r * dot3(f.u, w), f.r * dot3(f.v, w), s(f.center)];
  const at = (t: number) => c + a * Math.cos(t) + b * Math.sin(t);
  const out = [at(t0), at(t1)];
  const peak = Math.atan2(b, a);
  for (const t of [peak, peak + Math.PI]) {
    // The extreme's first turn at or after t0, if the part reaches it.
    const tt = t0 + ((((t - t0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI));
    if (tt <= t1) out.push(at(tt));
  }
  return out;
}

/**
 * The expansion, in an order a replay reproduces name for name. First the
 * crossings made points (each with its holds) — a whole turn's too, see
 * `revolve`. A whole turn then: the dimension and the record, nothing else. A
 * partial one: one twin point per joined class in walk order, the end frames
 * (each a point of its own for each of its frame's points that is no profile
 * vertex, then the frame — `frameOver` — the sketch frame's first, then any
 * other frame a profile curve is drawn on), the twin members, the angle, the
 * record. A version-9 expansion makes the end frames before the twins, every
 * point their own, as it did (`Expansion`).
 */
function revolveBody(model: Model, member: string, axis: string, angle: number, plan: SweepPlan, x: Expansion): string {
  const { frame, walked, classOf } = plan;
  const owns: string[] = [];
  const made = (name: string) => { owns.push(name); return name; };
  materialise(model, plan, made);
  const real = (v: string) => plan.made.get(v) ?? v;
  const loops = resolvedLoops(model, plan);
  const axisOn = referentOf(axis)!;
  // Built on: the profile, its sketch frame and the axis (a profile edge may be the axis — named once).
  const base = [...builtOn(model, plan), ...planeNames(model, frame), ...planeNames(model, axisOn)];

  if (isFullTurn(angle)) {
    // No end face to twin onto: the profile named by itself, so the angle can
    // hold it in a plane with the axis (`revolution`'s `profileFlat`).
    const held = made(revolution(model, axis, angle, ...selfPairs(model, plan, real)));
    return model.addFeature({
      kind: "revolve", member, frame, axis, angle: held, loops, twins: [], end: null, expansion: x,
      names: [...new Set([...base, ...owns])], owns,
    }).name;
  }

  // Seeds only: the dimension is what holds them, and the solve after the call
  // settles anything that moved since the plan was made.
  const at = axisReader(model, axis).read();
  const turned = (p: string) => turnPoint(model.coords(p), at, angle);
  const turnedNormal = (c: string) => turnPoint(model.normalOf(c), { origin: [0, 0, 0], dir: at.dir }, angle);

  // An old file's end frames (`Expansion` 9 and 10): the sketch frame turned —
  // so a sketch on the end face had a plane — and any other frame a profile
  // curve was drawn on, turned too, so each twin curve lay in its base's plane
  // turned. Today's revolve makes none: a twin curve carries its own normal,
  // held at its base's turned by the dimension. Each stands on the end face's
  // own corners wherever its frame stands on the profile's.
  const twinFrame = new Map<string, string>();
  const endFrames = (shared: Map<number | string, { base: string; twin: string }>) => {
    for (const fr of plan.swept) {
      twinFrame.set(fr, frameOver(model, fr, classOf, shared, turned, made).frame);
    }
  };
  if (x === 9) endFrames(new Map());
  const { twinOf, byClass } = twinner(model, classOf, turned, made);
  for (const loop of walked) for (const m of loop) twinPoints(model, m, real, twinOf);
  if (x === 10) endFrames(byClass);

  // Each member's twin in its own direction, a curve facing its base turned:
  // the same arc, turned, with no side to decide. None for a portion running
  // to a crossing (`twinMember`).
  const twins = walked.map((loop) => loop.map((m) => { const t = twinMember(model, m, real, twinOf, turnedNormal); return t === null ? null : made(t); }));

  // The angle: corners and centres first (the label sits on the first corner's
  // path), then the curves' radii and normals, then an old file's frames — as
  // frames, which is what tells the relation their bases are a datum; it holds
  // a frame's point only where no corner pair already does (see `revolution`).
  const pairs: string[] = [];
  for (const { base: b, twin } of byClass.values()) pairs.push(b, twin);
  walked.forEach((loop, i) => loop.forEach((m, j) => { const t = twins[i][j]; if (m.kind !== "line" && t !== null) pairs.push(m.name, t); }));
  for (const [fr, tf] of twinFrame) pairs.push(fr, tf);
  const held = made(revolution(model, axis, angle, ...pairs));

  return model.addFeature({
    kind: "revolve", member, frame, axis, angle: held, loops, twins, end: twinFrame.get(frame) ?? null, expansion: x,
    ...(plan.swept.length ? { swept: plan.swept } : {}),
    names: [...new Set([...base, ...owns])], owns,
  }).name;
}

/**
 * The frames an old file's partial revolve turned for its end face, in order:
 * the sketch frame, then each other frame a profile curve was drawn on — given
 * by the entry, which persist.ts writes in from the frames those curves named
 * when the file was written (curves name no frame any more). Checked here, so
 * a hand edit fails at its own step. Empty for today's revolve, which turns
 * no frame (`Expansion`).
 */
function sweptFrames(model: Model, frame: string, x: Expansion, given: unknown): string[] {
  if (x === 11 || x === 12) {
    if (given != null) throw new Error("today's revolve turns no frames — only an old file's names the frames it turned");
    return [];
  }
  const list = given == null ? [frame] : given;
  if (!Array.isArray(list) || !list.length || list[0] !== frame || !list.every((f) => typeof f === "string")) {
    throw new Error(`an old revolve's turned frames are a list of frame names, its profile's frame "${frame}" first`);
  }
  for (const f of list) model.frame(f);
  return [...new Set(list as string[])];
}

// --- regeneration -----------------------------------------------------------

/**
 * One feature brought back into step with its profile, as the journal carries
 * it: the feature's name and the profile resolved — every vertex a real
 * point, portions as `{name, from, to}` — exactly as `extrude` journals the
 * profile it was built on, and for its measured reason: a replay runs on
 * seeds, where a profile of free lines has no loop to be found, so a replay is
 * handed the profile and walks it by its joins.
 */
export type Regenerated = [string, ProfileMember[][]] | [string, ProfileMember[][], "open"] | [string, ProfileMember[][], "end", EndTo];

/** Every feature whose profile names one of `names` — whole, or a portion of it — in creation order. */
export function featuresOnProfile(model: Model, names: readonly string[]): FeatureEntry[] {
  return [...model.features.values()].filter((f) => f.loops.some((l) => l.some((m) => names.includes(memberName(m)))));
}

/**
 * **The hook a restructuring operation ends with**: every feature whose profile
 * names one of `changed` is regenerated — and then every feature whose profile
 * names a piece one of those regenerations re-pointed (a solid standing on a
 * lid whose edge just moved its end), and so on. `fillet` is the one caller
 * today, with its two legs; the next operation that re-points or replaces a
 * profile member calls this with what it touched, inside its own
 * `asOperation`, so its journal entry stays the one call.
 *
 * At the call (`given` null) each profile is **found** (`refoundProfile`), and
 * a feature whose profile cannot be found any more is **left as it was** — the
 * operation has already changed the drawing, and refusing now could not put
 * that back; `regen("e1")` then says why, by name. What comes back is what the
 * operation journals beside its own arguments: which features were
 * regenerated, in order, with their profiles resolved — or null when no
 * feature's profile names anything that changed, so an operation that touched
 * no feature journals exactly what it always did. At a replay (`given`) the
 * features named are regenerated with the profiles named, and nothing is
 * looked for.
 */
export function regenerateAfter(model: Model, changed: readonly string[], given: Regenerated[] | null): Regenerated[] | null {
  if (given !== null) {
    regenerateGiven(model, given);
    return given;
  }
  const first = featuresOnProfile(model, changed);
  if (first.length === 0) return null;
  return regenerateFound(model, first.map((f) => f.name), null);
}

/**
 * Every feature a change to `names` reaches: those whose profile names one of
 * them (`featuresOnProfile`), and those standing on a region one of whose
 * faces names one — a face trimmed open, or closed again, is the region's
 * face changed. In creation order. What the sketch edits regenerate
 * (sketchedit.ts).
 */
export function featuresTouching(model: Model, names: readonly string[]): FeatureEntry[] {
  const set = new Set(names);
  const regions = [...model.regions.values()].filter((r) => r.steps.some((s) => stepNames(s, set))).map((r) => r.name);
  return [...model.features.values()].filter((f) => f.loops.some((l) => l.some((m) => set.has(memberName(m))))
    || (f.region !== undefined && regions.includes(f.region)));
}

/**
 * Whether each feature named can be brought into step with its profile as the
 * drawing now stands — the profile found and planned exactly as a
 * regeneration finds and plans it, nothing changed — and the first refusal,
 * named, when one cannot. What an operation that restructures a profile asks
 * *before* it keeps its change, so that it can refuse where `fillet` (which
 * predates the question) leaves the feature as it was.
 */
export function regenerationRefusal(model: Model, features: readonly string[]): string | null {
  for (const name of features) {
    if (!model.features.has(name)) continue;
    const f = model.featureOf(name);
    try {
      planRegen(model, f, refoundProfile(model, f));
    } catch (e) {
      return `${name}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  return null;
}

/**
 * `regenerateAfter` for a list of features already chosen: at a replay
 * (`given`) those it names with the profiles it names; at the call each
 * found, the chain after it followed — or null when the list is empty, so the
 * caller's entry is the one it always was.
 */
export function regenerateNamed(model: Model, features: readonly string[], given: Regenerated[] | null,
                                notes: string[] = []): Regenerated[] | null {
  if (given !== null) {
    regenerateGiven(model, given);
    return given;
  }
  if (!features.length) return null;
  return regenerateFound(model, [...features], null, notes);
}

/** A journal's (or a typed call's) list of regenerated features, checked for shape and copied. */
export function givenRegenerated(list: unknown, op: string): Regenerated[] {
  const ok = Array.isArray(list)
    && list.every((e) => Array.isArray(e) && (e.length === 2 || (e.length === 3 && e[2] === "open") || (e.length === 4 && e[2] === "end"))
      && typeof e[0] === "string" && Array.isArray(e[1]));
  if (!ok) throw new Error(`${op}'s regenerated features are [feature, loops] pairs — the profile each was brought into step with`);
  return (list as Regenerated[]).map((e): Regenerated => (e[2] === "open" ? [e[0], e[1], "open"]
    : e[2] === "end" ? [e[0], [], "end", givenEndTo(e[3], "through", op)] : [e[0], e[1]]));
}

function regenerateGiven(model: Model, given: Regenerated[]): void {
  for (const [name, loops, how, to] of given) {
    const f = model.featureOf(name);
    // A through-all end chosen again by the regeneration (`rechooseEnds`): handed, not searched for.
    if (how === "end") {
      if (f.kind === "extrude") endThrough(model, f, to as EndTo);
      continue;
    }
    if (how === "open" && f.kind === "extrude") {
      rebuildOpen(model, f, loops);
      continue;
    }
    const profile = givenProfile(model, f.member, f.frame, loops, f.kind === "extrude" ? EXTRUDE : REVOLVE);
    rebuildFeature(model, f, planSweep(model, profile));
  }
  unheld.delete(model);
}

/**
 * A sweep plan for an extrude whose profile **no longer closes**
 * (docs/plans/linked-profiles.md): its members each as they stand, end to
 * end where they still meet, with no walk round to check. What `rebuildBody`
 * needs to bring the other profile into step member for member — a trimmed
 * line's twin re-pointed to the twin of its new end, that end given its twin
 * and its wall — without the loop a solid needs.
 */
function planOpen(model: Model, f: Extract<FeatureEntry, { kind: "extrude" }>, loops: ProfileMember[][]): SweepPlan {
  if (!planeAxes(model, f.frame)) throw new Error(`"${f.frame}" has collapsed — it has no plane for a profile to lie in`);
  const walked = loops.map((members) => members.map((m): Walked => {
    const e = model.entities.get(memberName(m));
    if (!e || !isProfileKind(e.kind)) throw new Error(`"${memberName(m)}" is not ${PROFILE_KINDS} — it cannot be part of a profile`);
    const ends = chainEnds(model, m);
    return { name: e.name, kind: e.kind as Walked["kind"], from: ends?.[0] ?? null, to: ends?.[1] ?? null, ends, part: typeof m !== "string" };
  }));
  return { frame: f.frame, loops, walked, classOf: joinClasses(model), crossings: null, toMake: [], made: new Map(), swept: [] };
}

/** An extrude rebuilt on a profile that does not close (`planOpen`), and left open. */
function rebuildOpen(model: Model, f: Extract<FeatureEntry, { kind: "extrude" }>, loops: ProfileMember[][]): ProfileMember[][] {
  const out = rebuildFeature(model, f, planOpen(model, f, loops));
  const { name, ...draft } = model.featureOf(f.name, "extrude");
  model.rewriteFeature(name, { ...draft, open: true });
  return out.loops;
}

/**
 * Whether a feature named can be **left open** by an edit that takes its
 * profile's closure away — a trim back from a corner — rather than refuse the
 * edit: an extrude with its extrusion standing. The owner: *"reining in one
 * side should trim on the other also"*; a trim that leaves the loop open is
 * the same thing a deleted edge is, and that leaves the extrude open.
 */
export function canOpen(model: Model, feature: string): boolean {
  const f = model.features.get(feature);
  return f?.kind === "extrude" && model.relations.get(f.depth)?.op === "extrusion";
}

/**
 * The features named brought into step with their profiles **as open**
 * extrudes: each member's twin re-pointed or made, by `rebuildOpen`, and what
 * to journal for each — `[name, loops, "open"]`, which a replay rebuilds the
 * same way. What `trim` calls for a feature its change has opened.
 */
export function regenerateOpen(model: Model, features: readonly string[]): Regenerated[] {
  const out: Regenerated[] = [];
  for (const name of features) {
    const f = model.featureOf(name, "extrude");
    out.push([name, rebuildOpen(model, f, f.loops), "open"]);
  }
  return out;
}

/**
 * **Closes every open extrude whose profile is a loop again as the drawing
 * stands** — by any means: an end extended back to an edge, an arc drawn in.
 * `relinkOpen` closes one by its joins alone, where the model's follower can
 * run; this reads positions, as `regen` does, so it is the host's to call
 * after a person's edit, and each closing is journalled as the `regen` it is.
 * Returns the features closed.
 */
export function closeOpen(model: Model): string[] {
  const closed: string[] = [];
  for (const f of [...model.features.values()]) {
    if (f.kind !== "extrude" || !f.open || f.unbuilt !== undefined) continue;
    try {
      regen(model, f.name);
      closed.push(f.name);
    } catch {
      // not a loop yet
    }
  }
  return closed;
}

/**
 * Regenerates the features named, found, and every feature whose profile names
 * a piece one of them re-pointed, each once, in the order they come up.
 * `first`, when given, is the first feature's plan, already made — `regen`
 * makes it before anything changes, so its refusal is a refusal.
 */
function regenerateFound(model: Model, start: string[], first: SweepPlan | null, notes: string[] = []): Regenerated[] {
  const out: Regenerated[] = [];
  const queue = [...start];
  const seen = new Set<string>();
  while (queue.length) {
    const name = queue.shift()!;
    // A cascade earlier in the chain may have taken this record (the inward rule).
    if (seen.has(name) || !model.features.has(name)) continue;
    seen.add(name);
    const f = model.featureOf(name);
    let plan: SweepPlan;
    if (first !== null && name === start[0]) plan = first;
    else {
      try {
        plan = planRegen(model, f, refoundProfile(model, f, notes));
      } catch {
        continue; // left as it was — see `regenerateAfter`
      }
    }
    const { loops, touched } = rebuildFeature(model, f, plan);
    out.push([name, loops]);
    for (const g of featuresOnProfile(model, touched)) if (!seen.has(g.name)) queue.push(g.name);
  }
  // The bodies are as they will be: every through-all end's far point, chosen again.
  if (out.length) out.push(...rechooseEnds(model));
  return out;
}

/**
 * **Every record standing on a corner that was just cut, brought into step —
 * with what the cut replaced set aside, not taken**
 * (docs/plans/fillets-one-thing.md). The owner: *"adding them to the
 * originating chain/loop of a region of a body shouldn't break the body. The
 * change should propagate through the entire hierarchy (yes: hierarchies do
 * exist, but they are not timeline based)."*
 *
 * For each feature whose profile runs along a leg of the corner, in the order
 * they were made:
 *
 * 1. what the cut replaced is **set aside** on the record (`setAside`): the
 *    two lines, their twins on the other profile, the corner and its twin, and
 *    the chord between the corners — kept, construction, no longer swept;
 * 2. the regions whose faces named a line set aside name the shorter line
 *    made in its place — a region is found again by its member — and so does
 *    the record's own member;
 * 3. the record is rebuilt on its profile as it is now (`rebuildFeature`):
 *    the new lines and the arc get their twins and walls as any new member
 *    does, and the twins made across the link follow by themselves (twins.ts);
 * 4. a fillet or chamfer of the body's edges that named a wall by its place
 *    names the place that wall is in now (`remapBlends`);
 * 5. **the hierarchy**: the same cut, seen from the other profile — its twin
 *    lines, the twins of their replacements, the corner's twin — is the next
 *    job, so a solid standing on this one's lid is cut at that corner too, and
 *    so on up. What depends on what is read off the records and the links,
 *    never off the order things were made in.
 *
 * At the call (`given` null) each profile is found, and a feature whose
 * profile cannot be found any more is left as it was, as `regenerateAfter`
 * leaves it. At a replay the journal's list is followed, each feature with
 * the profile it names. Returns what the operation journals, or null when no
 * record stood on the corner.
 */
export function regenerateRounded(model: Model, first: Rounding, given: Regenerated[] | null): Regenerated[] | null {
  const out: Regenerated[] = [];
  const jobs: Rounding[] = [first];
  const seen = new Set<string>();
  const along = (f: FeatureEntry, job: Rounding) => f.loops.some((l) => l.some((m) => job.legs.includes(memberName(m))));
  const run = (name: string, job: Rounding, loops: ProfileMember[][] | null, how?: "open"): void => {
    seen.add(name);
    const before = model.featureOf(name);
    setAside(model, before, job);
    renameInRegions(model, job);
    const f = model.featureOf(name);
    let plan: SweepPlan;
    if (loops !== null) {
      plan = how === "open" && f.kind === "extrude" ? planOpen(model, f, loops)
        : planSweep(model, givenProfile(model, f.member, f.frame, loops, f.kind === "extrude" ? EXTRUDE : REVOLVE));
    } else {
      try {
        plan = planRegen(model, f, refoundProfile(model, f));
      } catch {
        return; // left as it was: `regen` says why, by name
      }
    }
    const built = rebuildFeature(model, f, plan);
    if (how === "open" && f.kind === "extrude") {
      const { name: _, ...draft } = model.featureOf(name, "extrude");
      model.rewriteFeature(name, { ...draft, open: true });
      out.push([name, built.loops, "open"]);
    } else out.push([name, built.loops]);
    const after = model.featureOf(name);
    remapBlends(model, before, after, job.map);
    const next = roundingAcross(model, before, after, job);
    if (next) jobs.push(next);
  };
  if (given !== null) {
    for (const [name, loops, how, to] of given) {
      // A through-all end the rounding chose again (`rechooseEnds`): handed on, as a `regen`'s is.
      if (how === "end") {
        regenerateGiven(model, [[name, [], "end", to as EndTo]]);
        continue;
      }
      const job = jobs.find((j) => along(model.featureOf(name), j));
      if (job) run(name, job, loops, how);
      else regenerateGiven(model, [how === "open" ? [name, loops, how] : [name, loops]]);
    }
    return given;
  }
  for (let i = 0; i < jobs.length; i++) {
    for (const f of [...model.features.values()]) {
      if (seen.has(f.name) || !model.features.has(f.name) || !along(model.featureOf(f.name), jobs[i])) continue;
      const open = f.kind === "extrude" && f.open === true;
      run(f.name, jobs[i], open ? f.loops.map((l) => l.map((m) => renamed(m, jobs[i]))) : null, open ? "open" : undefined);
    }
  }
  // The bodies are as they will be: every through-all end's far point, chosen
  // again (docs/plans/through-all-relation.md) — a corner the end was held on
  // may be a corner no longer, as after any regeneration (`regenerateFound`).
  if (out.length) out.push(...rechooseEnds(model));
  return out.length ? out : null;
}

/** A profile member as a cut leaves it: a line set aside is the shorter line made in its place. */
function renamed(m: ProfileMember, job: Rounding): ProfileMember {
  if (typeof m !== "string") return m;
  return job.map.get(m) ?? m;
}

/**
 * A record's part of a cut corner **set aside** (`ExtrudeFeature.aside`): each
 * line the cut replaced, and its twin; the corner, and its twin; the chord
 * between the two corners. The twins are flagged construction here, as the
 * operation flagged the lines it was asked about — the two profiles are one
 * thing — and the chord and the corner's twin once the rebuild knows the
 * corner bounds nothing any more (`rebuildBody`). The record's member follows
 * the line it named to the one made in its place.
 */
function setAside(model: Model, f: FeatureEntry, job: Rounding): void {
  const flat = f.loops.flat();
  const twins = f.twins.flat();
  const gone = [...job.map.keys()].filter((l) => flat.includes(l));
  const member = job.map.get(f.member) ?? f.member;
  // The corner leaves the walk whenever the profile ran along a leg of it — set aside or shortened in place.
  const here = gone.length > 0 || job.legs.some((l) => flat.includes(l));
  if (!here && member === f.member) return;
  const aside = new Set(f.aside ?? []);
  const owns = new Set(f.owns);
  const add = (n: string | undefined, own: boolean) => {
    if (n === undefined || !model.entities.has(n)) return;
    aside.add(n);
    if (own) owns.add(n);
  };
  for (const l of gone) {
    add(l, false);
    const t = twins[flat.indexOf(l)];
    if (t != null && model.entities.has(t)) {
      add(t, true);
      model.setConstruction(t, true);
    }
  }
  if (here) {
    add(job.corner, false);
    const dim = model.relations.get(f.kind === "extrude" ? f.depth : f.angle);
    const pairs = (dim?.args.slice(2) ?? []) as string[];
    const at = pairs.findIndex((n, i) => i % 2 === 0 && n === job.corner);
    const twin = at < 0 ? undefined : pairs[at + 1];
    if (twin !== undefined && twin !== job.corner) {
      add(twin, true);
      if (f.kind === "extrude") {
        add(f.walls.find((w) => { const r = model.line(w).refs; return r.includes(job.corner) && r.includes(twin); }), true);
      }
    }
  }
  const { name, ...draft } = f;
  model.rewriteFeature(name, { ...draft, member, aside: [...aside], names: [...new Set([...f.names, ...aside])], owns: [...owns] } as FeatureDraft);
}

/** Every region step that named a line a cut set aside names the shorter line made in its place: a face is found again by its member. */
function renameInRegions(model: Model, job: Rounding): void {
  if (!job.map.size) return;
  const rename = (n: string) => job.map.get(n) ?? n;
  for (const r of model.regions.values()) {
    for (const st of r.steps) {
      st.member = rename(st.member);
      st.face = st.face.map((m) => renamed(m, job));
      // The signature's loops follow the lines made in the legs' place too: the
      // arc the cut adds is found by the superset rule (regions.ts, `regionValue`).
      if (st.inside) st.inside = st.inside.map((l) => l.map(rename));
      if (st.outside) st.outside = st.outside.map((l) => l.map(rename));
      if (st.sides) st.sides = st.sides.map(([c, s]) => [rename(c), s]);
    }
  }
  model.revision++;
}

/**
 * **A trim tells the regions on the edge it shortened which loop that edge is
 * in now.** A region is inside the loops its signature names, each found
 * again as the loop those entities form (regions.ts, `findNamed`); a trim
 * re-points an edge's end onto the curve that cut it, and the loop the edge
 * was in may close no more — the plate's four sides, one of them now ending
 * at a line drawn across, do not — while a new one closes through the
 * trimmed edge and the cutter. Where that leaves exactly one closed loop of
 * the region's plane running along the trimmed edge, the signature names it
 * in the old loop's place: what the trim did, said by the one operation that
 * knows. Where it leaves none (the cutter's far end is free: the piece left
 * is bounded by a crossing, and a crossing closes nothing), or several, the
 * signature is left as it was and the region says its loop is gone, until
 * the drawing closes again — trimming the far edge to the cutter too does.
 * Returns what undoes it, for a trim that is taken back.
 */
export function reclosedInRegions(model: Model, curve: string): () => void {
  const undo: (() => void)[] = [];
  let closed: Loop[] | null = null;
  const closedNow = () => {
    if (closed === null) {
      try {
        closed = closedLoopsOf(model);
      } catch {
        closed = [];
      }
    }
    return closed;
  };
  for (const r of model.regions.values()) {
    const first = r.steps[0];
    if (!first.inside) continue;
    first.inside.forEach((names, k) => {
      if (!names.includes(curve) || findNamed(model, closedNow(), names).length) return;
      const axes = planeAxes(model, r.frame);
      const hits = closedNow().filter((l) => l.members.some((m) => m.name === curve) && (!axes || parallel(l.plane.normal, axes.n)));
      if (hits.length !== 1) return;
      const now = [...new Set(hits[0].members.map((m) => m.name))].sort();
      first.inside![k] = now;
      undo.push(() => { first.inside![k] = names; });
    });
  }
  if (undo.length) model.revision++;
  return () => {
    for (const u of undo.reverse()) u();
    if (undo.length) model.revision++;
  };
}

/**
 * **A fillet or chamfer of a body's edges keeps its edges through a cut of
 * the profile.** A kernel edge is named by its two faces, and a wall by its
 * place in the profile (`e1.m3`, src/solids/naming.ts) — and a corner cut in
 * the sketch puts two members where one was, moving every wall after it up.
 * Each place a blend names in `before` is rewritten as the place the same
 * member (or the line made in its place) has in `after`; a wall that is gone
 * is left as written, and the body says so as it always has.
 */
function remapBlends(model: Model, before: FeatureEntry, after: FeatureEntry, map: ReadonlyMap<string, string>): void {
  const was = before.loops.flat();
  const now = after.loops.flat();
  const used = new Set<number>();
  const place = new Map<number, number>();
  was.forEach((m, i) => {
    const want = typeof m === "string" ? map.get(m) ?? m : memberText(m);
    const j = now.findIndex((x, k) => !used.has(k) && (typeof x === "string" ? x : memberText(x)) === want);
    if (j < 0) return;
    used.add(j);
    place.set(i, j);
  });
  if ([...place].every(([i, j]) => i === j)) return;
  const face = new RegExp(`^${before.name}\\.m(\\d+)$`);
  for (const b of [...model.blends.values()]) {
    // A shell names faces by what they are swept from, never by a place: nothing of it moves (docs/plans/shell.md).
    if (isShellFeature(b)) continue;
    const edges = b.edges.map((e) => e.split("|").map((part) => {
      const hit = face.exec(part);
      const to = hit ? place.get(Number(hit[1])) : undefined;
      return to === undefined ? part : `${before.name}.m${to}`;
    }).join("|"));
    if (edges.some((e, i) => e !== b.edges[i])) {
      const { name, ...draft } = b;
      model.rewriteBlend<BlendFeature>(name, { ...draft, edges });
    }
  }
}

/**
 * The cut a record just followed, **as the record's other profile has it**:
 * its twin lines, each replaced one's twin to the twin of its replacement,
 * the corner's twin. Null for a record with no twins (a whole turn).
 */
function roundingAcross(model: Model, before: FeatureEntry, after: FeatureEntry, job: Rounding): Rounding | null {
  if (!before.twins.length) return null;
  const twinIn = (f: FeatureEntry, l: string): string | undefined => f.twins.flat()[f.loops.flat().indexOf(l)] ?? undefined;
  const legs: string[] = [];
  const map = new Map<string, string>();
  for (const l of job.legs) {
    const t = twinIn(before, l);
    if (t === undefined) continue;
    legs.push(t);
    const to = job.map.get(l);
    const tt = to === undefined ? undefined : twinIn(after, to);
    if (tt !== undefined) map.set(t, tt);
  }
  if (!legs.length) return null;
  const dim = model.relations.get(after.kind === "extrude" ? after.depth : after.angle);
  const pairs = (dim?.args.slice(2) ?? []) as string[];
  const at = pairs.findIndex((n, i) => i % 2 === 0 && n === job.corner);
  return { legs, map, corner: at < 0 ? job.corner : pairs[at + 1] };
}

/**
 * Where a feature's region is in the drawing as it stands — **its membership
 * read off the record, never off containment.** The owner: *"I don't think
 * coplanarity should be used as an automatic basis for deciding which entities
 * to include in a region."* So:
 *
 * - `outline` is the loop that now contains the feature's `member`, parallel to
 *   its sketch frame. A member in several such loops (a line across the region,
 *   an edge two regions share) takes the one that keeps the most of the outline
 *   the feature was built on, and a tie is refused. No such loop refuses by
 *   name: a feature whose outline is gone is a deletion, not a regeneration.
 * - `holes[k]` is where the record's inner loop `k + 1` is now: **the loop
 *   inside that outline keeping the most of that hole's own recorded members**
 *   — found by its joins, as the outline is — or null when no loop inside the
 *   outline keeps any of them (its circle deleted, a line of it removed, moved
 *   out). Each found loop answers for one recorded loop at most, in record
 *   order; a tie is refused, as the outline's is.
 *
 * A loop inside the outline that the record does not name is in neither list:
 * it is not part of the region, however it got there. `all` is `findLoops`'s
 * answer, which a caller that has one passes so the indices agree.
 */
export interface FeatureRegion {
  all: Loop[];
  outline: number;
  holes: (number | null)[];
}

export function featureRegion(model: Model, f: FeatureEntry, all: Loop[] = findLoops(model)): FeatureRegion {
  // Where the profile is, not where its frame is: a free profile's solid may
  // have turned off its frame, both ways (docs/plans/profiles-held.md).
  const axes = featurePlane(model, f);
  if (!axes) throw new Error(`"${f.frame}" has collapsed — ${f.name}'s profile has no plane to be found in`);
  const mine = all.map((_, i) => i)
    .filter((i) => parallel(all[i].plane.normal, axes.n) && all[i].members.some((m) => m.name === f.member));
  if (mine.length === 0) {
    throw new Error(`${f.name}'s profile is gone — "${f.member}" is in no closed loop parallel to ${f.frame} now, so there `
      + `is nothing to bring ${f.name} into step with. A feature whose profile is gone is deleted, not regenerated: `
      + `del("${f.name}"); or close the loop again and regen("${f.name}")`);
  }
  let pick = mine[0];
  if (mine.length > 1) {
    const was = new Set(f.loops[0].map(memberName));
    const kept = (i: number) => all[i].members.filter((m) => was.has(m.name)).length;
    const most = Math.max(...mine.map(kept));
    const best = mine.filter((i) => kept(i) === most);
    if (best.length > 1) {
      throw new Error(`${f.name}'s member "${f.member}" is in ${best.length} loops that keep as much of its profile — `
        + `${best.map((i) => describeLoop(all[i], all)).join("; ")} — and regenerating cannot tell which is ${f.name}'s now`);
    }
    pick = best[0];
  }
  const inner = all.map((_, i) => i).filter((i) => within(model, all, i, pick));
  const claimed = new Set<number>();
  const holes = f.loops.slice(1).map((rec): number | null => {
    const names = new Set(rec.map(memberName));
    const kept = (i: number) => all[i].members.filter((m) => names.has(m.name)).length;
    const scored = inner.filter((i) => !claimed.has(i) && kept(i) > 0);
    if (!scored.length) return null;
    const most = Math.max(...scored.map(kept));
    const best = scored.filter((i) => kept(i) === most);
    if (best.length > 1) {
      throw new Error(`${f.name}'s hole ${loopLabel(rec)} is in ${best.length} loops that keep as much of it — `
        + `${best.map((i) => describeLoop(all[i], all)).join("; ")} — and ${f.name} cannot tell which is its hole now`);
    }
    claimed.add(best[0]);
    return best[0];
  });
  return { all, outline: pick, holes };
}

/**
 * A feature's profile **found again**: its outline as the call found it, and
 * each recorded hole by its own members — never every loop inside the outline
 * (`featureRegion`). A recorded hole whose loop is gone is **dropped** — the
 * hole is filled, which is what the loop's going means — and said in `notes`
 * (`e1: hole c1 is gone, filled`), for the line the command prints. The
 * outline's going is a refusal, as ever. A revolve is asked its geometric
 * questions again (`checkRevolve`): this is a call, and reads positions as one.
 */
function refoundProfile(model: Model, f: FeatureEntry, notes: string[] = []): Profile {
  const words = f.kind === "extrude" ? EXTRUDE : REVOLVE;
  if (f.region !== undefined && model.regions.has(f.region)) {
    // A feature on a region is the region's: its chain, never containment.
    const profile = regionProfile(model, f.region, f.frame, notes);
    if (f.kind === "revolve") checkRevolve(model, profile, f.axis);
    return profile;
  }
  const r = featureRegion(model, f);
  const kept = r.holes.filter((i): i is number => i !== null);
  const profile = profileOfLoops(model, r.all, [r.outline, ...kept], f.frame, words);
  if (f.kind === "revolve") checkRevolve(model, profile, f.axis);
  // Said only once the profile stands: a refusal after this would be the line, not these.
  f.loops.slice(1).forEach((rec, k) => {
    if (r.holes[k] === null) notes.push(`${f.name}: hole ${loopLabel(rec)} is gone, filled`);
  });
  return profile;
}

/**
 * The sweep plan for a found profile — with each loop the feature already had,
 * member for member, **kept as the record wrote it**. findLoops may start a
 * loop at another member or walk it the other way round; the same members are
 * the same loop, and keeping the record's order keeps the twins, the
 * dimension's pairs and the journal exactly as they were when nothing
 * structural changed.
 */
function planRegen(model: Model, f: FeatureEntry, profile: Profile): SweepPlan {
  const key = (l: ProfileMember[]) => l.map(memberText).sort().join("|");
  const old = f.loops.map(key);
  const found = profile.loops.map(key);
  const same = old.length === found.length && old[0] === found[0]
    && [...old].sort().join("\n") === [...found].sort().join("\n");
  const loops = same ? f.loops : profile.loops.map((l, i) => {
    const j = old.indexOf(found[i]);
    return j >= 0 ? f.loops[j] : alignedTo(l, f.loops);
  });
  try {
    return planSweep(model, { ...profile, loops });
  } catch {
    return planSweep(model, profile); // the record's order no longer walks; the found one does
  }
}

/**
 * **The diff and rebuild**: a feature's expansion brought into step with
 * `plan`, its profile as it is now, keeping every piece whose identity
 * survives — so a relation a user put on a twin or a wall is kept wherever the
 * vertex or member it belongs to still exists.
 *
 * - A joined class of vertices that survives keeps its twin and its wall; a
 *   new one gets both, made as the expansion makes them; one that has left the
 *   profile loses both.
 * - A member that survives with the same ends keeps its twin. A line whose end
 *   was re-pointed (fillet's leg two) has its twin re-pointed to match
 *   (`retargetLine`), so the twin entity — and what refers to it — survives. A
 *   twin arc or circle whose ends or centre changed is made again: the model
 *   has no primitive that re-points an arc, and no operation has needed one. A
 *   new member gets a twin of its kind; a member that has gone loses its twin.
 * - Crossings the profile now runs through are materialised, as `extrude`
 *   does; one the feature made that the profile no longer runs through is
 *   released with its holds.
 * - The dimension keeps its name and value and is rebuilt in place to hold
 *   exactly the new twins — `set`'s `REBUILD` path. Today's extrude has no
 *   frame to keep. A revolve's end frames (and an old file's lid frame) keep
 *   their names and points; an end frame no curve needs any more goes, and one
 *   a new curve needs is made. A frame point that is a corner's twin is owned
 *   once, as the twin; one whose corner has left the profile stays, held as the
 *   frame's own; and a sketch-frame point the profile now runs through takes
 *   the frame point already over it as its twin — the expansion's rule
 *   (`frameOver`), so regenerating never lays a second point where the frame
 *   has one. A version-9 feature is rebuilt as version 9 built it, its frames'
 *   points their own (`Expansion`).
 * - The record is rewritten in place (`rewriteFeature`), under the same name.
 *
 * What has gone goes **last, by the ordinary cascade** (`delOne`), once nothing
 * of the feature names it: whatever referred to it goes with it — a user's
 * relation on a vanished wall, the record of a feature built on it — as
 * deleting it by hand would take them. Everything new is made in the order the
 * expansion makes it, so a replay handed the same profile makes the same names,
 * and the record lists what it owns in the order a fresh expansion would.
 *
 * Returns the profile resolved, for the journal, and the twins it re-pointed —
 * pieces a feature built on this one's lid or end face may have in *its*
 * profile, which the hook regenerates next.
 */
function rebuildFeature(model: Model, f: FeatureEntry, plan: SweepPlan): { loops: ProfileMember[][]; touched: string[] } {
  // **The groups a regeneration's new pieces join** (docs/plans/organiser.md):
  // every group that held all the entities the feature had made — so a group
  // that held the whole solid still does — and not the open group. A fillet
  // drawn into the sketch's group regenerates the lid, and the lid's new arc
  // is the solid's, not the sketch's; the open group is what the person is
  // drawing, and a regeneration is not drawing. Read before the rebuild, as
  // the groups stood; deterministic, so a replay makes the same members.
  const made = f.owns.filter((n) => model.entities.has(n));
  const holding = made.length ? [...model.groups.values()].filter((g) => made.every((n) => g.members.includes(n))).map((g) => g.name) : [];
  const before = new Set(model.entities.keys());
  const out = model.withoutOpenGroup(() => rebuildBody(model, f, plan));
  const fresh = [...model.entities.keys()].filter((n) => !before.has(n));
  for (const g of holding) if (model.groups.has(g) && fresh.length) model.addMembers(g, fresh);
  return out;
}

/** `rebuildFeature`'s body: the rebuild itself, which knows nothing of groups. */
function rebuildBody(model: Model, f: FeatureEntry, plan: SweepPlan): { loops: ProfileMember[][]; touched: string[] } {
  const { frame, walked, classOf } = plan;
  const dimName = f.kind === "extrude" ? f.depth : f.angle;
  const dim = model.relationOf(dimName);
  const hadPerp = model.relations.has(perpName(f.name));
  const hadFlat = model.relations.has(flatName(f.name));
  const value = dim.args[1] as number;
  const kindOf = (n: string) => model.entities.get(n)?.kind;
  const owns: string[] = [];
  const made = (n: string) => { owns.push(n); return n; };
  const touched: string[] = [];
  // What a cut of a corner set aside, still there: kept through the rebuild.
  const aside = new Set((f.aside ?? []).filter((n) => model.entities.has(n)));
  const carried: string[] = [];

  // The points an old expansion made of crossings that the profile still runs
  // through, with their holds (every relation it owns but its dimension), in
  // the record's order — none, once a feature is of today's expansion, whose
  // profile has no such vertex, so a point an old expansion made goes with
  // everything on it (`unmaterialise`).
  const wasVertex = new Set(f.loops.flat().flatMap((m) => (typeof m === "string" ? [] : [m.from, m.to])));
  const isVertex = new Set(plan.loops.flat().flatMap((m) => (typeof m === "string" ? [] : [m.from, m.to])));
  const still = new Set(f.owns.filter((n) => kindOf(n) === "point" && wasVertex.has(n) && isVertex.has(n)));
  for (const n of f.owns) {
    if (still.has(n)) owns.push(n);
    else if (n !== dimName && model.relations.has(n) && still.has(model.relationOf(n).args[0] as string)) owns.push(n);
  }
  materialise(model, plan, made);
  const real = (v: string) => plan.made.get(v) ?? v;
  const loops = resolvedLoops(model, plan);

  const twinned = f.kind === "extrude" || f.twins.length > 0;
  const twins: (string | null)[][] = [];
  const walls: string[] = [];
  const pairs: string[] = [];
  const framePairs: string[] = [];
  let end: string | null = null;
  let chordNow: number[] | null = null;

  if (twinned) {
    // Whether the feature's frames stand on its twins (see `Expansion`). A
    // version-9 feature is rebuilt the version-9 way, so a replay of its
    // file's `regen` or `fillet` makes the names that file's later entries hold.
    const shares = f.expansion !== 9;

    // The old expansion, read back off the dimension: one twin per joined
    // class, and for a revolve the end frame of each frame a curve was drawn
    // on. A version-9 lid frame's own pairs are not twins — its points are
    // always its own. A version-10 lid frame is in the pairs once a point, as
    // the corner it stands on or as a point of its own over a sketch-frame
    // point that is no vertex; read as a twin either way, so a sketch-frame
    // point the profile now runs through takes the lid point already over it,
    // rather than a second point in the same place. Today's has no lid frame.
    const lidFrame = new Set(f.kind === "extrude" && !shares && f.top !== undefined ? model.refsOf(model.frame(f.top)) : []);
    const oldClass = new Map<number | string, { base: string; twin: string }>();
    const oldFrames = new Map<string, string>();
    const was = dim.args.slice(2) as string[];
    for (let i = 0; i < was.length; i += 2) {
      const [b, t] = [was[i], was[i + 1]];
      if (kindOf(b) === "point" && kindOf(t) === "point" && !lidFrame.has(t)) {
        const k = classKey(classOf, b);
        if (!oldClass.has(k)) oldClass.set(k, { base: b, twin: t });
      } else if (kindOf(b) === "frame") oldFrames.set(b, t);
    }
    // An end frame's points the same way, after every corner's, so a corner
    // keeps its own twin.
    if (shares) {
      for (const [fr, tf] of oldFrames) {
        const tp = model.refsOf(model.frame(tf));
        model.refsOf(model.frame(fr)).forEach((p, k) => {
          const c = classKey(classOf, p);
          if (!oldClass.has(c)) oldClass.set(c, { base: p, twin: tp[k] });
        });
      }
    }

    // One twin per joined class, in walk order: the old one where the class
    // survives, else a new one where the expansion would put it.
    let place: (p: string) => number[];
    const byClass = new Map<number | string, { base: string; twin: string }>();
    const twinOf = (p: string): string => {
      const k = classKey(classOf, p);
      let t = byClass.get(k);
      if (!t) {
        t = oldClass.get(k) ?? { base: p, twin: model.addPoint(place(p)).name };
        byClass.set(k, t);
        owns.push(t.twin);
      }
      return t.twin;
    };
    const owned = (n: string) => { if (!owns.includes(n)) owns.push(n); };

    // Where a new twin goes — its base moved by the depth, or turned through
    // the angle, as the dimension holds it now — and which frame a curve's
    // twin lies on. The frames are owned (and a new end frame made) where the
    // expansion makes them: before the twins in a version-9 feature, after
    // them in today's, which is also when it is known which of their points
    // are twins.
    // A new twin curve's normal, seeded as the expansion seeds it: its base's,
    // moved as the twin is — and then held by the dimension, rebuilt below.
    let normalFor: (c: string) => number[];
    if (f.kind === "extrude") {
      // The chord as most of the solid has it now — the frame's z only for a
      // lid that has none — so a solid turned since it was made gains its new
      // twins where its lid is, not where the frame would put them.
      const z = planeAxes(model, frame)!.n;
      const c = sharedChord(model, dimName) ?? z.map((q) => value * q);
      chordNow = c;
      place = (p) => model.coords(p).map((q, i) => q + c[i]);
      // Today's extrude has no lid frame; an old file's lid frame is kept as
      // that file made it.
      const top = f.top;
      normalFor = (c) => model.normalOf(c);
      const lid = () => {
        if (top === undefined) return;
        for (const p of model.refsOf(model.frame(top))) owned(p);
        owns.push(top);
      };
      if (!shares) lid();
      for (const loop of walked) for (const m of loop) twinPoints(model, m, real, twinOf);
      if (shares) lid();
      // A lid point that is no corner's twin now — over a sketch-frame point
      // that is no vertex, or one that has left the profile — is held as the
      // lid frame's own.
      if (top !== undefined) {
        const corner = new Set([...byClass.values()].map((t) => t.twin));
        const [b, t] = [model.refsOf(model.frame(frame)), model.refsOf(model.frame(top))];
        b.forEach((p, k) => { if (!corner.has(t[k])) framePairs.push(p, t[k]); });
      }
    } else {
      const at = axisReader(model, f.axis).read();
      place = (p) => turnPoint(model.coords(p), at, value);
      normalFor = (c) => turnPoint(model.normalOf(c), { origin: [0, 0, 0], dir: at.dir }, value);
      // An old file's end frames in revolveBody's order, the old one wherever
      // there was one; today's revolve has none.
      const twinFrame = new Map<string, string>();
      const endFrames = (shared: Map<number | string, { base: string; twin: string }>) => {
        for (const fr of f.swept ?? []) {
          const old = oldFrames.get(fr);
          if (old !== undefined) {
            for (const p of model.refsOf(model.frame(old))) owned(p);
            owns.push(old);
            twinFrame.set(fr, old);
          } else {
            twinFrame.set(fr, frameOver(model, fr, classOf, shared, place, made).frame);
          }
        }
      };
      if (!shares) endFrames(new Map());
      for (const loop of walked) for (const m of loop) twinPoints(model, m, real, twinOf);
      if (shares) endFrames(byClass);
      end = twinFrame.get(frame) ?? null;
      for (const [fr, tf] of twinFrame) framePairs.push(fr, tf);
    }

    // Each member's twin: the old one, matched by entity and then by ends —
    // kept as it is, or re-pointed where it is a line — else a new one.
    const oldTwins = f.twins.flat();
    const old = f.loops.flat().map((m, i) => ({ text: memberText(m), name: memberName(m), twin: oldTwins[i], used: false }));
    const matched = (m: ProfileMember): string | null | undefined => {
      const same = old.filter((o) => !o.used && o.name === memberName(m));
      const hit = same.find((o) => o.text === memberText(m)) ?? same[0];
      if (hit) hit.used = true;
      return hit?.twin;
    };
    walked.forEach((loop, i) => {
      twins.push(loop.map((m, j): string | null => {
        const e = model.entities.get(m.name)!;
        const was = matched(loops[i][j]);
        // A portion running to a crossing has no twin member: whatever twin
        // the record had there (an old expansion's, between points it made) goes.
        if (!realEnds(model, m, real)) return null;
        const t = was === undefined || was === null ? undefined : model.entities.get(was);
        if (t?.kind === "line" && e.kind === "line") {
          const want = m.ends!.map((v) => twinOf(real(v!)));
          // Re-pointed end by end; a twin wanted the other way round is made again.
          if (t.refs[0] === want[0] || t.refs[1] !== want[0]) {
            for (const k of [0, 1]) {
              if (t.refs[k] !== want[k]) {
                model.retargetLine(t.name, t.refs[k], want[k]);
                touched.push(t.name);
              }
            }
            return made(t.name);
          }
        } else if (t?.kind === "arc" && (e.kind === "arc" || (e.kind === "circle" && m.part))) {
          const [s, n] = m.ends!.map((v) => twinOf(real(v!)));
          if (t.center === twinOf(e.center) && t.start === s && t.end === n) return made(t.name);
        } else if (t?.kind === "circle" && e.kind === "circle" && !m.part) {
          if (t.center === twinOf(e.center)) return made(t.name);
        } else if (t?.kind === "ellipse" && e.kind === "ellipse") {
          if (t.center === twinOf(e.center) && t.major === twinOf(e.major)) return made(t.name);
        } else if (t?.kind === "earc" && e.kind === "earc") {
          if (t.center === twinOf(e.center) && t.major === twinOf(e.major) && t.start === twinOf(real(e.start)) && t.end === twinOf(real(e.end))) return made(t.name);
        } else if (t?.kind === "bspline" && e.kind === "bspline") {
          if (t.points.length === e.points.length && t.points.every((p, k) => p === twinOf(real(e.points[k])))
            && t.knots.length === e.knots.length && t.knots.every((k, i) => k === e.knots[i])) return made(t.name);
        } else if (t?.kind === "spline" && e.kind === "spline") {
          // The old twin while it still runs through the twins of its base's points, in order.
          if (t.points.length === e.points.length && t.points.every((p, k) => p === twinOf(real(e.points[k])))) return made(t.name);
        }
        const fresh = twinMember(model, m, real, twinOf, normalFor);
        return fresh === null ? null : made(fresh);
      }));
    });

    if (f.kind === "extrude") {
      // A wall at every corner, once per joined class — the old wall wherever
      // it still stands between the class's base and its twin.
      const oldWall = new Map<number | string, string>();
      for (const w of f.walls) {
        const k = classKey(classOf, model.line(w).refs[0]);
        if (!oldWall.has(k)) oldWall.set(k, w);
      }
      const walled = new Set<number | string>();
      for (const loop of walked) {
        for (const m of loop) {
          if (m.from === null && m.to === null) continue;
          // Each member's start, then its end: in a closed loop the end is the
          // next member's start, so the order — and every name — is what it
          // was; an open chain's last vertex (`planOpen`) gets its wall too.
          // A crossing is no vertex of the solid's: no wall line there.
          for (const v of [m.from, m.to]) {
            if (v === null || !isReal(model, real(v))) continue;
            const k = classKey(classOf, real(v));
            if (walled.has(k)) continue;
            walled.add(k);
            const { base, twin } = byClass.get(k)!;
            const w = oldWall.get(k);
            const stands = w !== undefined && model.line(w).refs[0] === base && model.line(w).refs[1] === twin;
            walls.push(made(stands ? w : model.addLine(base, twin).name));
          }
        }
      }
    }

    // The pairs in the expansion's order: corners and centres, then the
    // corners a cut set aside (`ExtrudeFeature.aside`) — still held at their
    // partners, which is what keeps the two construction lines there a pair —
    // then the curves' radii, then the frames.
    for (const { base, twin } of byClass.values()) pairs.push(base, twin);
    const walkedClasses = new Set(byClass.keys());
    for (let i = 0; i + 1 < was.length; i += 2) {
      const [b, t] = [was[i], was[i + 1]];
      if (!(aside.has(b) || aside.has(t)) || kindOf(b) !== "point" || kindOf(t) !== "point") continue;
      if (walkedClasses.has(classKey(classOf, b)) || carried.includes(b)) continue;
      carried.push(b, t);
    }
    pairs.push(...carried);
    walked.forEach((loop, i) => loop.forEach((m, j) => { const t = twins[i][j]; if (m.kind !== "line" && t !== null) pairs.push(m.name, t); }));
    // An old lid frame's own point over a corner set aside is that corner's pair already.
    for (let i = 0; i + 1 < framePairs.length; i += 2) if (!carried.includes(framePairs[i])) pairs.push(framePairs[i], framePairs[i + 1]);
    // No point on the outline to measure the depth from: a point of the person's curves, as the expansion does (`anchorPoint`).
    if (f.kind === "extrude" && !chordPair(model, frame, pairs)) {
      const a = anchorPoint(model, plan);
      pairs.unshift(a, twinOf(a));
    }
  } else {
    // A whole revolve: its new profile, each entity paired with itself, as `revolveBody` names it.
    pairs.push(...selfPairs(model, plan, real));
  }

  // What is aside stays the record's: the part of it the feature made, owned as it was.
  for (const n of aside) if (f.owns.includes(n) && !owns.includes(n)) owns.push(n);
  owns.push(dimName);
  const args = [dim.args[0], value, ...pairs];
  const rebuild = REBUILD[dim.op];
  model.rebuildRelation(dimName, dim.op, args, () => rebuild(model, args));
  if (chordNow) seatTwins(model, dimName, chordNow);

  const on = [...builtOn(model, plan), ...planeNames(model, frame), ...(f.kind === "revolve" ? planeNames(model, f.axis) : [])];
  const names = [...new Set([...on, ...owns, ...aside])];
  if (f.kind === "extrude") {
    model.rewriteFeature(f.name, {
      kind: "extrude", member: f.member, frame, ...(f.top === undefined ? {} : { top: f.top }), depth: f.depth,
      loops, twins, walls, expansion: f.expansion, ...modeFields(f), names, owns,
    });
  } else {
    model.rewriteFeature(f.name, {
      kind: "revolve", member: f.member, frame, axis: f.axis, angle: f.angle, loops, twins, end, expansion: f.expansion,
      ...(f.swept ? { swept: f.swept } : {}), ...modeFields(f), names, owns,
    });
  }

  // What has gone, last: nothing of the feature names it now, so the ordinary
  // cascade takes it and whatever needed it, and leaves the feature be. The
  // plain inward rule, not the linked one: a twin made again is going because
  // its profile was restructured, and its partner on the base is what stays.
  const keep = new Set(owns);
  const going = new Set(f.owns.filter((n) => !keep.has(n) && model.entities.has(n)));
  releaseTwins(model, going);
  // An end held on a point that is going lets go of it first (`unholdEndsOn`).
  const hadUpto = f.kind === "extrude" && f.extent === "upto" && endRelation(model, f) !== null;
  unholdEndsOn(model, entityClosure(model, [...going]));
  for (const n of f.owns) if (!keep.has(n) && model.has(n)) delOne(model, n, false);
  if (hadUpto) reholdUpto(model, f.name);
  // The perpendicular stands on the chord's pair; if what went took a point of
  // it, it is made again on the new chord — it was the feature's, not deleted
  // by anyone. One the user had deleted stays deleted.
  if (f.kind === "extrude" && hadPerp && !model.relations.has(perpName(f.name))) squareChord(model, f.name, dimName);
  // The flat relation names the profile's points; if what went took one of
  // them, it is made again over the profile as it now is. One the user had
  // deleted stays deleted.
  if (f.kind === "extrude" && hadFlat && !model.relations.has(flatName(f.name))) flattenProfile(model, f.name);
  // A corner set aside bounds nothing on either profile: its twin is
  // reference as it is, and so is the chord that was the wall between them.
  for (let i = 0; i + 1 < carried.length; i += 2) {
    const [b, t] = [carried[i], carried[i + 1]];
    for (const n of aside) {
      const e = model.entities.get(n);
      if (e?.kind === "line" && e.refs.includes(b) && e.refs.includes(t)) model.setConstruction(n, true);
    }
    flagIfReference(model, b);
    flagIfReference(model, t);
  }
  return { loops: resolvedLoops(model, plan), touched };
}

/**
 * **A feature of an old file's expansion made today's** (docs/plans/
 * cut-keeps-no-points.md): the points it made at its profile's crossings,
 * their holds on the edges, their twins, the twin members between those twins
 * and the walls at them taken away, and the record, its depth and its
 * perpendicular rewritten on what is left — by the ordinary rebuild
 * (`rebuildFeature`) over the same profile with every such vertex written as
 * the crossing it is, so the diff is the rebuild's and the cascade takes
 * what nothing names any more. Whatever the file's later entries had put on
 * those points goes with them, and is said in the log: `dropped` keeps the
 * names for persist.ts, which leaves out the entries that meant them.
 */
function unmaterialise(model: Model, name: string): void {
  const f = model.featureOf(name);
  const vertices = new Set(f.loops.flat().flatMap((m) => (typeof m === "string" ? [] : [m.from, m.to])));
  const made = new Set(f.owns.filter((n) => model.entities.get(n)?.kind === "point" && vertices.has(n)));
  // 9 and 10 stay what they are: a regeneration of such a feature still makes
  // its frames as that build did, so the names come out as its file's later
  // entries hold them. Only 11 said nothing but "made the crossings".
  const settle = (g: FeatureEntry) => { if (g.expansion === 11) g.expansion = EXPANSION.extrude; };
  if (!made.size) {
    settle(f);
    return;
  }
  const loops = f.loops.map((l) => l.map((m): ProfileMember =>
    (typeof m === "string" ? m : { name: m.name, from: m.from !== null && made.has(m.from) ? null : m.from, to: m.to !== null && made.has(m.to) ? null : m.to })));
  const before = [...model.entities.keys(), ...model.relations.keys(), ...model.features.keys(), ...model.blends.keys()];
  rebuildFeature(model, f, planSweep(model, { frame: f.frame, loops }));
  const after = new Set([...model.entities.keys(), ...model.relations.keys(), ...model.features.keys(), ...model.blends.keys()]);
  const gone = before.filter((n) => !after.has(n));
  if (gone.length) {
    const set = dropped.get(model) ?? new Set<string>();
    for (const n of gone) set.add(n);
    dropped.set(model, set);
  }
  const g = model.features.get(name);
  if (g) settle(g);
}

/** The names `unmaterialise` has taken out of each model, until persist.ts takes them (`takeDropped`). */
const dropped = new WeakMap<Model, Set<string>>();

/**
 * What an old file's features have had taken away on their replay
 * (`unmaterialise`) since the last call: the points made at crossings and
 * everything on them. persist.ts asks after every step, so a later entry of
 * the file that names one is left out and said, rather than failing the open
 * or landing on something else.
 */
export function takeDropped(model: Model): string[] {
  const set = dropped.get(model);
  if (!set) return [];
  dropped.delete(model);
  return [...set];
}

/**
 * A record's mode and body, carried through a rewrite: a regenerated cut is
 * still a cut of the same body. And its region: a regenerated feature still
 * stands on the region it was made from.
 */
function modeFields(f: FeatureEntry): Pick<FeatureEntry, "mode" | "into" | "region" | "aside" | "construction"> & { extent?: Extent; upto?: string } {
  const aside = (f.aside ?? []);
  return {
    ...(f.mode === undefined ? {} : { mode: f.mode }), ...(f.into === undefined ? {} : { into: f.into }),
    ...(f.region === undefined ? {} : { region: f.region }),
    // What a cut set aside, and a construction body's flag: the record's, whatever it is rebuilt on.
    ...(aside.length ? { aside } : {}), ...(f.construction ? { construction: true as const } : {}),
    ...(f.kind === "extrude" && f.extent !== undefined ? { extent: f.extent } : {}),
    ...(f.kind === "extrude" && f.upto !== undefined ? { upto: f.upto } : {}),
  };
}

// --- how an extrude ends: through all and up to a face are relations ----------
//
// docs/plans/through-all-relation.md. Review item 8, which the owner passed:
// *"Through all should be a relation to the far face's defining geometry."*
// And his principles: *"correct relationships BETWEEN entities …
// bidirectional relationships everywhere by default"*; *"I should be able to
// pull on anything"*; *"hierarchies do exist, but they are not timeline
// based."*
//
// So a through-all extrude's lid is held by an ordinary relation — the far
// vertex of what it goes through, on its lid: `onplane("p7", "e2.lid")`,
// named `e2_through` — and an up-to-face one by the same relation the other
// way round, its lid point on the face: `onplane("p12", "e1:l2")`, `e2_upto`.
// Visible, deletable, both ways, with an exact row. What is here is the
// structure round that relation: making it, seating the lid on it, taking it
// away. **Which** point is farside.ts's to say, once, when the end is set.

/**
 * Where a through-all end resolves to, as the drawing stands: the far vertex
 * (held), the depth to place it at where the far side has no vertex — the
 * measure and a tenth past, signed as the depth — or null where the swept
 * profile meets nothing. A call's question, never a replay's.
 */
function throughTo(model: Model, f: ExtrudeFeature, held?: string | null): EndTo {
  const far = farSide(model, f, held);
  if (far.kind === "point") return far.point;
  if (far.kind === "none") return null;
  const d = model.relationOf(f.depth).args[1] as number;
  return Math.sign(d) * (far.off + throughPast(far.off));
}

/**
 * Where an up-to-face end resolves to: the face as a relation writes it,
 * held (no `to`) or the depth it is placed at, and whether the extrude has to
 * be turned round first — the face stands behind its sketch, the way its
 * depth now goes. Throws farside.ts's refusals, in words.
 */
function uptoTo(model: Model, f: ExtrudeFeature, face: string, at: readonly number[] | null): { face: string; to?: number; turn: boolean } {
  const ahead = faceAhead(model, f, face, at);
  const d = model.relationOf(f.depth).args[1] as number;
  if (!(Math.abs(ahead.off) > 1e-9)) throw new Error(`"${ahead.face}" is in ${f.name}'s own profile plane — an extrude up to it would have no depth`);
  const turn = ahead.off < 0;
  if (ahead.kind === "held") return { face: ahead.face, turn };
  return { face: ahead.face, to: Math.sign(d) * ahead.off, turn: false };
}

/** An extrude's depth rebuilt at `value`, in place, and its lid seated there (`reseatLid`) — nothing journalled. */
function redepth(model: Model, f: ExtrudeFeature, value: number): void {
  const dim = model.relationOf(f.depth);
  if (dim.args[1] === value) return;
  const reachWas = lidReach(model, f.depth, dim.args[1] as number);
  const args = [dim.args[0], value, ...dim.args.slice(2)];
  model.rebuildRelation(f.depth, "extrusion", args, () => REBUILD.extrusion(model, args));
  reseatLid(model, f.depth, reachWas);
}

/** An extrude turned to go the other way: its depth's sign, and its lid across its sketch. */
function turnDepth(model: Model, f: ExtrudeFeature): void {
  redepth(model, f, -(model.relationOf(f.depth).args[1] as number));
}

/** Takes away whatever relation holds `f`'s end, alone and unjournalled: the step every change of end begins with. */
function unhold(model: Model, f: ExtrudeFeature): void {
  for (const x of ["through", "upto"] as const) {
    const r = model.relations.get(endName(f.name, x));
    if (r) model.forgetRelation(r.name);
  }
}

/**
 * Makes `f` end **through all**, resolved: held on the far vertex `to`
 * (`onplane(to, "e2.lid")`, named `e2_through`, and the lid seated on it);
 * placed, at the depth `to`; or, null, through into nothing — the blind
 * extrude it was typed as. Decides nothing: what a call found and a replay
 * is handed.
 */
function endThrough(model: Model, f: ExtrudeFeature, to: EndTo): void {
  const reachWas = lidReach(model, f.depth, model.relationOf(f.depth).args[1] as number);
  unhold(model, f);
  f.extent = "through";
  delete f.upto;
  if (typeof to === "string") {
    model.namedRelation(endName(f.name, "through"), () => onPlane(model, to, `${f.name}.lid`));
    seatEnd(model, f);
    return;
  }
  // No relation holds it: the depth does, as a blind extrude's. Seated from
  // where the lid stood, which the relation just taken away may have set.
  if (typeof to === "number") {
    const dim = model.relationOf(f.depth);
    const args = [dim.args[0], to, ...dim.args.slice(2)];
    model.rebuildRelation(f.depth, "extrusion", args, () => REBUILD.extrusion(model, args));
  }
  reseatLid(model, f.depth, reachWas);
}

/**
 * Makes `f` end **up to `face`**: held — its lid's own point on the face,
 * `onplane(<lid point>, face)` named `e2_upto` — or, given a depth, placed
 * there. The lid point is the lid cap's first (`capPoints`), the point every
 * relation on the lid reads it by, so there is nothing to choose.
 */
function endUpto(model: Model, f: ExtrudeFeature, face: string, to?: number): void {
  const reachWas = lidReach(model, f.depth, model.relationOf(f.depth).args[1] as number);
  unhold(model, f);
  f.extent = "upto";
  f.upto = face;
  if (to === undefined) {
    const lid = capPoints(model, f, "lid")[0];
    if (lid === undefined) throw new Error(`${f.name}'s lid has no point to hold on "${face}"`);
    model.namedRelation(endName(f.name, "upto"), () => onPlane(model, lid, face));
    seatEnd(model, f);
    return;
  }
  const dim = model.relationOf(f.depth);
  const args = [dim.args[0], to, ...dim.args.slice(2)];
  model.rebuildRelation(f.depth, "extrusion", args, () => REBUILD.extrusion(model, args));
  reseatLid(model, f.depth, reachWas);
}

/**
 * A held end's lid moved along its own chord onto what holds it — the plane
 * of its lid through the far vertex, or its lid point onto the face.
 * **Seeds, as `reseatLid`'s are**: where the solve starts, with the relation
 * already met, so nothing is left for it to share out between this body and
 * the one it goes through. Leaves the lid be where what holds it is behind
 * the sketch or at it (a depth just turned round: the far point is about to
 * be chosen again), and where the chord has no length to give a way.
 */
function seatEnd(model: Model, f: ExtrudeFeature): void {
  const r = endRelation(model, f);
  const dim = model.relations.get(f.depth);
  if (!r || !dim || dim.op !== "extrusion") return;
  const pair = chordPair(model, dim.args[0] as string, dim.args.slice(2) as string[]);
  const chord = extrusionChord(model, f.depth);
  if (!pair || !chord) return;
  const len = Math.hypot(...chord);
  if (!(len > 1e-12)) return;
  const way = chord.map((c) => c / len);
  const base = model.coords(pair.base);
  let reach: number;
  if (f.extent === "through") {
    reach = dot3(sub3(model.coords(r.args[0] as string), base), way);
  } else {
    const plane = planeNow(model, r.args[1] as string);
    if (!plane) return;
    const along = dot3(plane.n, way);
    if (!(Math.abs(along) > 1e-9)) return;
    // The lid's point is its base moved by the chord, so the chord that puts it on the plane is this long.
    const lidBase = (dim.args.slice(2) as string[])[(dim.args.slice(2) as string[]).indexOf(r.args[0] as string) - 1];
    const from = lidBase !== undefined && model.entities.get(lidBase)?.kind === "point" ? model.coords(lidBase) : base;
    reach = dot3(sub3(plane.p, from), plane.n) / along;
  }
  if (!(reach > 1e-9) || Math.abs(reach - len) <= 1e-12 * Math.max(1, len)) return;
  seatTwins(model, f.depth, way.map((c) => c * reach));
}

/** Every held end in the model seated (`seatEnd`): what `set` ends with, since any depth may be what another body's end stands on. */
function seatEnds(model: Model): void {
  for (const f of model.features.values()) if (f.kind === "extrude" && f.extent !== undefined) seatEnd(model, f);
}

/**
 * How an extrude ends, changed afterwards — `setEnd("e2", "through")`, what
 * the edit dialog's end row types (docs/plans/solid-tools-intuitive.md,
 * docs/plans/through-all-relation.md):
 *
 * - `"blind"` — its depth. The relation holding its end, if one did, goes,
 *   and the depth is the number it had before: a through cut set back to
 *   blind is as deep as it was. With a depth — `setEnd("e2", "blind", -10)` —
 *   it is blind at that depth: what **deleting `e2_through`** journals, the
 *   depth the lid stood at, so the cut stays where it is.
 * - `"through"` — through all. A call finds the far side (farside.ts) and
 *   journals what it found: `setEnd("e2", "through", "p7")`, the far vertex,
 *   held on the lid by `e2_through`; a depth, where the far side has no
 *   vertex and the lid is placed; `null`, where nothing was met. Typed again
 *   on a through extrude it chooses the far point again — the one tap the
 *   organiser offers when a turn has left another corner farther.
 * - `"upto"` — up to a face: `setEnd("e2", "upto", "e1:l2")`. Held by
 *   `e2_upto` for a flat face parallel to the sketch; placed for a round wall,
 *   or at a point for a face only the kernel knows —
 *   `setEnd("e2", "upto", "e3.f0", [x, y, z])` — journalled with the depth
 *   it was placed at; refused, in words, for a face not parallel to the
 *   sketch. A face behind the sketch turns the extrude round first, as its
 *   own `set`.
 * - `"symmetric"` — half each side.
 *
 * An operation, journalled as the call **with what it found resolved** — a
 * replay runs on seeds and searches nothing. Refuses a name that is no
 * extrude, or an end that is none, before it changes anything. Returns the
 * feature's name.
 */
export function setEnd(model: Model, feature: string, end: unknown, a?: unknown, b?: unknown): string {
  checkFeatureName(model, feature, "setEnd");
  const f = model.featureOf(feature);
  if (f.kind !== "extrude") throw new Error(`setEnd changes how an extrude ends — ${feature} is a revolve, whose end is its angle`);
  if (end !== "blind" && !(typeof end === "string" && (EXTENTS as readonly string[]).includes(end))) {
    throw new Error(`setEnd's end is ${ENDS} — not ${JSON.stringify(end)}`);
  }
  if (model.relations.get(f.depth)?.op !== "extrusion") throw new Error(`${feature} has no depth to end — its dimension is deleted`);
  const live = model.journalling;
  if (end === "through") {
    const cur = endRelation(model, f);
    const to = a !== undefined ? givenEndTo(a, "through", "setEnd") : live ? throughTo(model, f, f.extent === "through" ? cur?.args[0] as string | undefined : null) : null;
    if (typeof to === "string" && model.entities.get(to)?.kind !== "point") throw new Error(`setEnd: "${to}" is not a point — a through-all end is held on a vertex of what it goes through`);
    return model.asOperation("setEnd", [feature, "through", to], () => { endThrough(model, f, to); return feature; });
  }
  if (end === "upto") {
    if (typeof a !== "string") throw new Error(`setEnd(${JSON.stringify(feature)}, "upto", face) ends on a face — "e1:l2", "e1.base" — and got ${JSON.stringify(a)}`);
    const placed = typeof b === "number";
    if (b !== undefined && b !== null && !placed) givenPoint(b, "setEnd's point on the face");
    // A replay, or the journal's own form typed: the face as written and the depth it was placed at.
    if (!live || placed) {
      const to = placed ? givenEndTo(b, "upto", "setEnd") as number : undefined;
      return model.asOperation("setEnd", [feature, "upto", a, ...(to === undefined ? [] : [to])], () => { endUpto(model, f, a, to); return feature; });
    }
    const r = uptoTo(model, f, a, Array.isArray(b) ? b as number[] : null);
    // The face is behind the sketch: turned round first, as the `set` it is.
    if (r.turn) set(model, `${f.depth}.${SETTABLE_PROPERTY}`, -(model.relationOf(f.depth).args[1] as number), true);
    return model.asOperation("setEnd", [feature, "upto", r.face, ...(r.to === undefined ? [] : [r.to])], () => { endUpto(model, f, r.face, r.to); return feature; });
  }
  if (end === "blind") {
    const at = a === undefined || a === null ? null : a;
    if (at !== null && !(typeof at === "number" && Number.isFinite(at) && at !== 0)) {
      throw new Error(`setEnd(${JSON.stringify(feature)}, "blind", depth) takes a depth that is not zero — got ${JSON.stringify(a)}`);
    }
    return model.asOperation("setEnd", at === null ? [feature, "blind"] : [feature, "blind", at], () => {
      const reachWas = lidReach(model, f.depth, model.relationOf(f.depth).args[1] as number);
      unhold(model, f);
      delete f.extent;
      delete f.upto;
      if (at !== null) {
        const dim = model.relationOf(f.depth);
        const args = [dim.args[0], at, ...dim.args.slice(2)];
        model.rebuildRelation(f.depth, "extrusion", args, () => REBUILD.extrusion(model, args));
      }
      reseatLid(model, f.depth, reachWas);
      return feature;
    });
  }
  return model.asOperation("setEnd", [feature, end], () => {
    const reachWas = lidReach(model, f.depth, model.relationOf(f.depth).args[1] as number);
    unhold(model, f);
    f.extent = end as Extent;
    delete f.upto;
    // The lid seated at its new reach before the solve, as a depth set is (`reseatLid`).
    reseatLid(model, f.depth, reachWas);
    return feature;
  });
}

/**
 * What the log says of an end just set — the relation by name where one
 * holds it, and **said, not faked, where none does** (the spec's point 8): a
 * round far side, a face only the kernel knows, nothing met. Null for blind
 * and symmetric.
 */
export function endSaid(model: Model, feature: string): string | null {
  const f = model.features.get(feature);
  if (f?.kind !== "extrude" || (f.extent !== "through" && f.extent !== "upto")) return null;
  const r = endRelation(model, f);
  if (f.extent === "through") {
    if (r) return `${f.name}: through all — ${r.args[0]} on its lid, held by ${r.name} (delete it for a blind depth where it stands)`;
    const far = farSide(model, f);
    if (far.kind === "placed") {
      return `${f.name}: through ${far.feature} as it stands — a round far side is not held; set the end again after changing it`;
    }
    return `${f.name}: through all meets no solid that way — it stands at its depth; set the end again once there is one`;
  }
  if (r) return `${f.name}: up to ${r.args[1]} — ${r.args[0]} on that face, held by ${r.name}`;
  return `${f.name}: up to ${f.upto} as it stands — a face that is round or the kernel's alone is not held; set the end again after changing it`;
}

/**
 * **Deleting the relation that holds an end leaves a blind extrude where it
 * stood** — `del("e2_through")` (docs/plans/through-all-relation.md: deletable,
 * like `e1_perp`). One journalled step, `setEnd("e2", "blind", -10)`: the
 * relation gone, the end condition cleared, and the depth the number the lid
 * stood at, in the entry — a replay cannot measure it. The feature relates
 * to the relation and does not own it; nothing else goes.
 */
function releaseEnd(model: Model, f: ExtrudeFeature): void {
  const d = model.relationOf(f.depth).args[1] as number;
  const stood = lidOff(model, f);
  setEnd(model, f.name, "blind", stood > 0 ? Math.sign(d) * stood : d);
}

/**
 * **A regeneration chooses the far point of every through-all end again**
 * (docs/plans/through-all-relation.md): a body it goes through has been
 * restructured, and the vertex it was held on may be a corner no longer, or
 * gone. Each end that comes out different is changed and returned for the
 * journal — `[feature, [], "end", to]`, in the regenerated list, so a replay
 * is handed the choice. An end still on a farthest vertex is left alone
 * (`farSide`'s `prefer`), and so is one that now meets nothing: the relation
 * it has still says something true of a point that is still there.
 */
function rechooseEnds(model: Model): Regenerated[] {
  const out: Regenerated[] = [];
  for (const f of [...model.features.values()]) {
    if (f.kind !== "extrude" || f.extent !== "through" || f.unbuilt !== undefined) continue;
    if (model.relations.get(f.depth)?.op !== "extrusion") continue;
    const held = endRelation(model, f)?.args[0] as string | undefined;
    const d = model.relationOf(f.depth).args[1] as number;
    let to: EndTo;
    try {
      to = throughTo(model, f, held ?? null);
    } catch {
      continue;
    }
    if (to === null) {
      // Nothing met. One whose relation this regeneration took (its vertex went) stays where it stood, placed.
      const stood = unheld.get(model)?.get(f.name);
      if (held !== undefined || stood === undefined) continue;
      to = stood;
    }
    if (typeof to === "string" ? to === held : held === undefined && Math.abs(to - d) <= 1e-9 * Math.max(1, Math.abs(d))) continue;
    endThrough(model, f, to);
    out.push([f.name, [], "end", to]);
  }
  unheld.delete(model);
  return out;
}

/** Through-all ends a regeneration has just taken the relation of (their far vertex went), each with the depth it stood at — until `rechooseEnds` holds them again. */
const unheld = new WeakMap<Model, Map<string, number>>();

/**
 * Before a regeneration deletes what has left a profile: an end held on one
 * of those points lets go first, alone and unjournalled, so the cascade that
 * takes the point does not turn the extrude blind in a step of its own
 * (`releaseEnd` is a deletion's, and journals). A through-all end is chosen
 * again as the regeneration ends (`rechooseEnds`); an up-to-face end of the
 * feature being rebuilt is made again on its new lid point (`reholdUpto`).
 */
function unholdEndsOn(model: Model, going: ReadonlySet<string>): void {
  for (const g of model.features.values()) {
    if (g.kind !== "extrude") continue;
    const r = endRelation(model, g);
    if (!r || !going.has(r.args[0] as string)) continue;
    const d = model.relationOf(g.depth).args[1] as number;
    const stood = lidOff(model, g);
    if (g.extent === "through") {
      if (!unheld.has(model)) unheld.set(model, new Map());
      unheld.get(model)!.set(g.name, stood > 0 ? Math.sign(d) * stood : d);
    }
    model.forgetRelation(r.name);
  }
}

/** An up-to-face end whose relation a regeneration took with the old lid point, made again on the lid as it is now. */
function reholdUpto(model: Model, name: string): void {
  const f = model.features.get(name);
  if (f?.kind !== "extrude" || f.extent !== "upto" || f.upto === undefined || endRelation(model, f)) return;
  // Only one that was held: a placed one's depth is a number other than the one it was typed with, and has no relation to lose.
  const lid = capPoints(model, f, "lid")[0];
  if (lid === undefined || !faceSource(model, f.upto)) return;
  try {
    model.namedRelation(endName(f.name, "upto"), () => onPlane(model, lid, f.upto!));
  } catch {
    // The face is flat no longer: it stays where it stood, placed.
  }
}

/**
 * Regenerates a feature — `regen("e1")` — bringing its expansion back into
 * step with its profile as it is now, keeping every piece whose identity
 * survives (see `rebuildFeature`); then every feature built on a piece it
 * re-pointed. Returns the feature's name.
 *
 * `fillet` does this by itself, for every feature on a leg it rounds (see
 * `regenerateAfter`). This is the explicit door, for a profile restructured
 * any other way: a line drawn across a region after it was extruded, an end
 * re-pointed at the command line. Not on a solve, a drag or a `set`: those
 * move geometry and restructure nothing, and a feature's faces are read off
 * live geometry already. On an untouched feature it changes nothing — the same
 * twins, walls and names — and journals once.
 *
 * **It adds no hole.** A circle drawn inside an extruded outline is not part
 * of the region until `hole("e1", "c1")` says so (`featureRegion`); a recorded
 * hole whose loop has gone is filled, and `notes` — the command line's, never
 * the journal's — says so: `e1: hole c1 is gone, filled`.
 *
 * Refuses a name that is no feature, and a feature whose profile is gone (see
 * `featureRegion`), before it changes anything. A feature built on this one
 * whose profile can no longer be found is left as it was, as `fillet` leaves
 * one.
 *
 * **Journalled as the call, with what it found resolved** — `regen("e1",
 * [["e1", [["l1","a1","l2","l3","l4"]]]])`, each feature it regenerated with
 * its profile — `extrude`'s rule, for `extrude`'s reason. A replay handed the
 * list walks those profiles by their joins and looks for nothing.
 */
export function regen(model: Model, feature: string, regenerated?: unknown, notes: string[] = []): string {
  checkFeatureName(model, feature, "regen");
  if (regenerated != null) {
    const given = givenRegenerated(regenerated, "regen");
    return model.asOperation("regen", [feature, given], () => { regenerateGiven(model, given); return feature; });
  }
  const f = model.featureOf(feature);
  const plan = planRegen(model, f, refoundProfile(model, f, notes));
  let out: Regenerated[] = [];
  return model.asOperation("regen", () => [feature, out], () => {
    out = regenerateFound(model, [feature], plan, notes);
    return feature;
  });
}

/** A name that is a feature, or the refusal that says what it is instead. */
function checkFeatureName(model: Model, feature: unknown, op: string): asserts feature is string {
  if (typeof feature === "string" && model.features.has(feature)) return;
  const kind = typeof feature !== "string" ? null
    : model.entities.get(feature)?.kind ?? (model.relations.has(feature) ? "relation" : null);
  const what = kind === null ? "is not a feature" : `is a ${kind}, not a feature`;
  throw new Error(`${JSON.stringify(feature)} ${what} — ${op} takes a feature's name, as ls() lists them (e1, e2, …)`);
}
// --- regions: inside these loops, outside those, combined by named operations ---

/**
 * **A region is "inside these loops, outside those"** (docs/plans/cut-keeps-
 * no-points.md), **combined by named operations** (docs/plans/regions-as-
 * operations.md) — `rg1 = region("l1")`, then `subtract("rg1", "c1")`, `add`,
 * `intersect` — and nothing in it is negative. The owner: *"there should be
 * no such thing as a negative face. a face is just a face"*; and, of the
 * whole system, *"no assumptions about user intent"*.
 *
 * **What a region keeps is a signature** (`RegionStep.inside`/`outside`): of
 * the drawing's closed loops in its plane when it was made — the loops
 * found with nothing cut at a crossing (loops.ts, `closedLoops`), each a
 * thing of the drawing with a name — which ones the pressed point, or the
 * face named, was inside and which outside. So the owner's lens, pressed
 * where a circle overlaps the plate's edge, is *inside c1 and inside l5–l8*;
 * pull the circle onto the face and that is the whole disc, pull it clear
 * and it is nothing, and the row says so. No cell, no count, no area and no
 * point of the press's decides anything after the press (bug 88: the
 * crossings a cut used to make points of, held on both curves, pinned the
 * circle to the edge and tilted the owner's free box when he pulled the
 * circle inward).
 *
 * **A face is still a loop's area**: `region("l1")` is everything inside the
 * closed loop `l1` is in, the loops drawn inside it included — a loop inside
 * is drawn as a loop and nothing more until an operation names it. So a
 * face's signature leaves out the loops nested inside its outline
 * (`faceSignature`), and a later `subtract` names one of them.
 *
 * **The algebra is of cells** (regions.ts): the drawing's cells — the pieces
 * `findLoops` cuts it into, crossings and all — each asked whether it lies
 * inside each loop, read off the two walks where they run together. Subtract,
 * add and intersect are then set difference, union and intersection of
 * cells: exact, nothing sampled, and the area is the cells' areas summed.
 *
 * **What a feature takes** is the region's boundary (`regionBoundary`), the
 * outline first, as the drawing stands — every time it is drawn or built
 * (regions.ts, `featureOutline`), not only when it is made.
 */
const REGION: ProfileWords & { pointed: (m: string, plane?: string, face?: string[]) => string } = {
  op: "region",
  narrowed: (m) => `region(${JSON.stringify(m)}, "f1")`,
  needsFrame: "a region lies in one plane",
  /** The call that settles an ambiguous face by a point inside it, with what is known of the plane and the face filled in. */
  pointed: (m, plane, face) => `region(${JSON.stringify(m)}, ${plane ? JSON.stringify(plane) : '"f1"'}, ${face ? JSON.stringify(face) : "null"}, [x, y, z])`,
};

/** The symbol a step is written with in a region's row: `rg1 = l1–l4 − c1 + c3`. */
export const REGION_SYMBOL: Readonly<Record<RegionOp, string>> = { region: "", subtract: "−", add: "+", intersect: "∩" };

/** A line, arc, circle or ellipse, not construction — or the refusal that says what it is instead. */
function checkCurve(model: Model, member: unknown, op: string): asserts member is string {
  const e = typeof member === "string" ? model.entities.get(member) : undefined;
  if (!e || !isProfileKind(e.kind)) {
    throw new Error(`${JSON.stringify(member) ?? String(member)} is not ${PROFILE_KINDS} — ${op} names a face `
      + "by a member of the loop around it");
  }
  if (model.isConstruction(member as string)) throw new Error(constructionBoundsNothing(member as string, op));
}

/** A journal's (or a typed call's) face: member names, the step's own member among them. */
function givenFace(face: unknown, member: string, op: string): string[] {
  const names = Array.isArray(face) ? face.map((m) => (typeof m === "string" ? m : memberName(m as ProfileMember))) : null;
  if (!names || !names.length || names.some((n) => typeof n !== "string")) {
    throw new Error(`${op}'s face is the names of the members of its loop — ["l1", "l2", "l3", "l4"]`);
  }
  if (!names.includes(member)) throw new Error(`"${member}" is not in the face given to ${op}`);
  return [...new Set(names)];
}

/**
 * Where a face was pressed, in the region's plane — `[u, v]` of `planeAxes`
 * — from the world point, or null where the plane has collapsed. What a
 * `region` step journals and keeps (`RegionStep.at`): the person's act, kept
 * for the record in the plane's own coordinates.
 */
function pressedIn(model: Model, frame: string, world: readonly number[]): number[] | null {
  const axes = planeAxes(model, frame);
  if (!axes) return null;
  const d = sub3(lift3([...world]), axes.origin);
  return [dot3(d, axes.u), dot3(d, axes.v)];
}

/**
 * Of the loops `mine` of `all`, the innermost holding `world` — or null when
 * none does. The press's own reading of a face (loops.ts's `loopAround`): the
 * smallest loop round the finger.
 */
function loopHolding(model: Model, all: Loop[], mine: readonly number[], world: readonly number[]): number | null {
  let best: number | null = null;
  for (const i of mine) {
    if (!insideLoop(model, all[i], [...world])) continue;
    if (best === null || Math.abs(all[i].area) < Math.abs(all[best].area)) best = i;
  }
  return best;
}

/** Whether a closed loop lies on the plane of a region as it stands. */
function onSheet(loop: Loop, plane: { origin: number[]; normal: number[] }): boolean {
  if (!parallel(loop.plane.normal, plane.normal)) return false;
  const off = Math.abs(dot3(sub3(loop.plane.origin, plane.origin), plane.normal));
  return off <= 1e-6 * Math.max(1, Math.sqrt(Math.abs(loop.area)));
}

/**
 * The profile a feature on region `name` is built from, as the drawing stands
 * — its boundary (`regionBoundary`), resolved as a found region is
 * (`profileOfLoops`), along `frame` or the region's own. A loop a later step
 * named that is gone is said in `notes`; a region empty as the drawing stands
 * is refused, since there is nothing to stand a feature on.
 */
export function regionProfile(model: Model, name: string, frame?: string | null, notes: string[] = []): Profile {
  const v = regionValue(model, name);
  const b = regionBoundary(model, name, v);
  const profile = profileOfLoops(model, b.all, b.loops, frame ?? model.regionEntry(name).frame);
  notes.push(...goneLoops(model, name, v));
  return profile;
}

/** What the notes say of a region's later steps whose loops are gone: each does nothing until its loop is back. */
function goneLoops(model: Model, name: string, v: RegionValue): string[] {
  const r = model.regionEntry(name);
  return r.steps.flatMap((s, k) => (k > 0 && v.loops[k] === null ? [`${name}: ${loopLabel(s.face)} is gone, so its ${s.op} does nothing now`] : []));
}

/**
 * A region as its organiser row and `ls()` write it — its signature, then its
 * steps: `rg1 = l1–l4 − c1`; the owner's lens `rg2 = c1 ∩ l5–l8`; the plate
 * round it `rg3 = l5–l8 − c1`. A region empty as the drawing stands says so,
 * in words, since a feature on it cuts nothing then.
 */
export function regionText(model: Model, name: string): string {
  const r = model.regionEntry(name);
  const [first, ...rest] = r.steps;
  // Each loop of the signature as the drawing walks it (`l1–l4`), where it
  // still has it; by its sorted names where it does not.
  let closed: Loop[] = [];
  try {
    closed = closedLoopsOf(model);
  } catch {
    // no drawing to walk: the names will do
  }
  const label = (names: readonly string[]) => {
    const l = findNamed(model, closed, names);
    return l.length === 1 ? loopLabel(faceNames(l[0])) : signatureLabel(names);
  };
  // Each open curve across the face with the side the face is on: `left of l5`, `inside a1's circle`.
  const sideOf = ([c, s]: [string, RegionSide]) => (s === "left" || s === "right" ? `${s} of ${c}` : `${s === "in" ? "inside" : "outside"} ${c}'s circle`);
  const head = first.inside?.length
    ? first.inside.map(label).join(" ∩ ") + (first.outside ?? []).map((l) => ` − ${label(l)}`).join("") + (first.sides ?? []).map((p) => `, ${sideOf(p)}`).join("")
    : loopLabel(first.face);
  const steps = rest.map((s) => ` ${REGION_SYMBOL[s.op]} ${loopLabel(s.face)}`).join("");
  let state = "";
  try {
    if (!regionValue(model, name).cells.size) state = " — empty as the drawing stands";
  } catch {
    // a loop gone, or a signature not yet read: the row says the chain, and the feature's row says why it is not built
  }
  return `${name} = ${head}${steps}${state}`;
}

/**
 * The shortest typed `region(…)` that means the face at `index` of `all` —
 * what the region tool types for a click, so the log shows a line a user
 * could have written: a member only this loop has; else one only it has
 * among the loops parallel to the plane that orients it (a lid, whose edges
 * are walls' too), with that plane; else its first member, with the plane
 * and the face resolved.
 */
export function faceNaming(model: Model, all: Loop[], index: number, toward?: number[]):
    { member: string; frame: string | null; face: string[] | null } {
  const own = all[index];
  const names = faceNames(own);
  const frame = orientingPlane(model, own, toward);
  const said = frame === orientingPlane(model, own) ? null : frame;
  const only = (m: string, f: string | null) => {
    const found = loopsWith(model, all, m, f);
    return found.length === 1 && found[0] === index;
  };
  for (const m of names) if (only(m, null)) return { member: m, frame: said, face: null };
  for (const m of names) if (only(m, frame)) return { member: m, frame, face: null };
  return { member: names[0], frame, face: names };
}

/**
 * The closed loops of the drawing through `member` on region `r`'s plane —
 * what a later step names — or the refusals: none, or none in the plane.
 */
function stepLoops(model: Model, r: string, v: RegionValue, member: string): Loop[] {
  const mine = v.closed.filter((l) => l.members.some((m) => m.name === member));
  if (!mine.length) {
    throw new Error(`"${member}" is in no closed loop — loops() lists the loops there are. A loop's ends join only at a `
      + "shared point or a coin (never by touching), and lie in one plane; a crossing joins nothing");
  }
  const level = mine.filter((l) => onSheet(l, v.plane));
  if (!level.length) {
    throw new Error(`"${member}"'s loop is not in ${r}'s plane — a region's loops lie in one plane: draw it there, `
      + "or make a region of it on its own");
  }
  return level;
}

/**
 * The shortest typed step — `subtract("rg1", "c1")` — that names the closed
 * loop at `index` of `all` for region `r`: a member in that loop alone, or the
 * loop's names beside its first member where none is. What the region tool
 * types; the step's own refusals are asked separately.
 */
export function regionStepNaming(model: Model, op: Exclude<RegionOp, "region">, r: string, all: Loop[], index: number):
    { member: string; face: string[] | null } {
  const v = regionValue(model, r, all);
  const names = faceNames(all[index]);
  const closed = v.closed.filter((l) => onSheet(l, v.plane));
  for (const m of names) {
    const level = closed.filter((l) => l.members.some((x) => x.name === m));
    if (level.length === 1) return { member: m, face: null };
  }
  void op;
  // The closed loop the cell lies in, named outright: the cell's own members
  // are portions of several loops' when a crossing cut it, so the loop is the
  // smallest one the cell is inside, and its names are typed.
  const around = closed.filter((l) => cellInside(model, all[index], l)).sort((a, b) => Math.abs(a.area) - Math.abs(b.area));
  const face = around.length ? [...new Set(around[0].members.map((m) => m.name))] : names;
  return { member: face.includes(names[0]) ? names[0] : face[0], face };
}

/**
 * **Makes a region of one face** — `region("l1")`: the closed loop `l1` is
 * in, everything inside it included — and returns its name, `rg1`. A member
 * in several loops is refused with them listed unless `frame` narrows it to
 * the loops parallel to a plane, as `extrude` refuses, or `face` names which
 * (the region tool hands over the face it found under the click). The region
 * lies in `frame`'s plane, or the plane that orients the loop
 * (`orientingPlane`).
 *
 * **What is kept is the signature** (docs/plans/cut-keeps-no-points.md): the
 * face's cell, found as the drawing stands, read against the drawing's closed
 * loops — inside these, outside those (`faceSignature`) — and journalled with
 * the face: `region("l6", "origin", ["l6", "c1"], [36, 0], { inside: [["c1"],
 * ["l5", "l6", "l7", "l8"]], outside: [] })`. A replay is handed it and
 * finds nothing. A press (`at`, a world point inside the face; what the
 * region tool and a feature tool's press hand over) settles which cell is
 * meant where the member is in several — the innermost holding it — and is
 * kept in the plane's own coordinates for the record. Typed with the face and
 * no point, several cells are told apart by how many of the face's names they
 * keep, as before, and `notes` says which was taken and that a point would
 * settle it.
 */
export function region(model: Model, member: string, frame?: string | null, face?: unknown, at?: unknown, signature?: unknown,
                       notes: string[] = []): string {
  if (typeof member === "string") member = standsFor(model, member);
  checkCurve(model, member, "region");
  if (frame != null) model.planeKind(frame);
  let plane: string, names: string[], pressed: number[] | undefined, sig: Signature | undefined;
  if (face != null && !model.journalling) {
    if (typeof frame !== "string") throw new Error("a region given its face needs the plane it lies in");
    plane = frame;
    names = givenFace(face, member, "region");
    // A replay: the point as journalled, in the plane's coordinates, and the
    // signature as journalled — or none, from a file older than 26, which
    // persist.ts reads once the saved drawing is back.
    pressed = at == null ? undefined : givenPlanePoint(at);
    sig = signature == null ? undefined : givenSignature(signature);
  } else {
    const world = at == null ? null : givenWorldPoint(model, at);
    const all = cellsOf(model);
    let mine = loopsWith(model, all, member, frame ?? null);
    let counted = false;
    if (mine.length > 1 && world) {
      const held = loopHolding(model, all, mine, world);
      if (held === null) {
        throw new Error(`"${member}" is in ${mine.length} loops — ${mine.map((i) => describeLoop(all[i], all)).join("; ")} — and none of `
          + `them holds [${world.join(", ")}]. A region's point lies inside the face meant`);
      }
      mine = [held];
    }
    if (mine.length > 1 && face != null) {
      const was = new Set(givenFace(face, member, "region"));
      const kept = (i: number) => all[i].members.filter((m) => was.has(m.name)).length;
      const most = Math.max(...mine.map(kept));
      mine = mine.filter((i) => kept(i) === most);
      counted = mine.length === 1;
    }
    if (mine.length === 0) {
      const where = frame == null ? "" : ` parallel to ${frame}`;
      throw new Error(`"${member}" is in no closed loop${where} — loops() lists the loops there are. A loop's ends join `
        + "only at a shared point or a coin (never by touching), and lie in one plane");
    }
    if (mine.length > 1) {
      throw new Error(`"${member}" is in ${mine.length} loops — ${mine.map((i) => describeLoop(all[i], all)).join("; ")}. `
        + `Name the plane (${REGION.narrowed(member)}), name a member only one of them has, give a point inside the face `
        + `(${REGION.pointed(member)}), or click the face with the region tool`);
    }
    plane = frame ?? orientingPlane(model, all[mine[0]]);
    names = faceNames(all[mine[0]]);
    pressed = world ? pressedIn(model, plane, world) ?? undefined : undefined;
    const n = planeAxes(model, plane)?.n ?? all[mine[0]].plane.normal;
    sig = faceSignature(model, closedLoopsOf(model), all[mine[0]], n);
    if (!sig.inside.length) {
      throw new Error(`"${member}"'s face is inside no closed loop of the drawing — a region is inside the loops it is pressed in, `
        + "and a face bounded only by crossings is inside none. Hold the edges that make it (a line from edge to edge is held at both ends)");
    }
    const others = alike(model, all, closedLoopsOf(model), mine[0], sig, n);
    if (others.length) throw new Error(alikeRefusal(model, all, mine[0], others));
    if (counted) {
      const typed = givenFace(face, member, "region");
      notes.push(`the face ${loopLabel(typed)} is in several loops; taken: the ${describeLoop(all[mine[0]], all)}, `
        + `which keeps most of its names. A point inside the face would settle it: ${REGION.pointed(member, plane, typed)}`);
    }
  }
  const step: RegionStep = { op: "region", member, face: names, ...(pressed ? { at: pressed } : {}), ...(sig ?? {}) };
  return model.asOperation("region", () => [member, plane, names, pressed ?? null, ...(sig ? [sig] : [])],
    () => model.addRegion(plane, step).name);
}

/** A region step's journalled point: two finite numbers in the region's plane. */
function givenPlanePoint(at: unknown): number[] {
  if (!Array.isArray(at) || at.length !== 2 || !at.every((c) => typeof c === "number" && Number.isFinite(c))) {
    throw new Error(`a region's journalled point is [u, v] in its plane — got ${JSON.stringify(at)}`);
  }
  return [...at] as number[];
}

/** A region's point as typed: a world point of the model's dimensions (a 2D point is taken in the drawing's plane). */
function givenWorldPoint(model: Model, at: unknown): number[] {
  if (!Array.isArray(at) || (at.length !== model.dim && at.length !== 2) || !at.every((c) => typeof c === "number" && Number.isFinite(c))) {
    throw new Error(`a region's point is a point inside its face, ${model.dim === 3 ? "[x, y, z]" : "[x, y]"} — got ${JSON.stringify(at)}`);
  }
  return [...at] as number[];
}

/** A journal's signature, checked for shape and copied: `{ inside: [[names…]…], outside: [[names…]…] }`. */
function givenSignature(sig: unknown): Signature {
  const list = (v: unknown): v is string[][] => Array.isArray(v) && v.every((l) => Array.isArray(l) && l.length > 0 && l.every((n) => typeof n === "string"));
  const SIDES = ["left", "right", "in", "out"];
  const sides = (v: unknown): v is [string, RegionSide][] => Array.isArray(v)
    && v.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === "string" && typeof p[1] === "string" && SIDES.includes(p[1]));
  const s = sig as { inside?: unknown; outside?: unknown; sides?: unknown } | null;
  if (!s || typeof s !== "object" || !list(s.inside) || !list(s.outside) || (s.sides !== undefined && !sides(s.sides))) {
    throw new Error("a region's signature is { inside: [[…names]], outside: [[…names]], sides?: [[name, left|right|in|out]] } — "
      + "the closed loops its face lies inside and outside of, and the side of each line or arc across it");
  }
  return { inside: s.inside.map((l) => [...l]), outside: s.outside.map((l) => [...l]), ...(s.sides?.length ? { sides: s.sides.map(([a, b]) => [a, b] as [string, RegionSide]) } : {}) };
}

/**
 * **Subtracts a loop from a region** — `subtract("rg1", "c1")`: everything
 * inside the closed loop `c1` is in taken out of `rg1` — and regenerates every
 * feature standing on `rg1`. Returns the region's name. Refused, before
 * anything changes, where it would take nothing away, leave nothing, or leave
 * a feature on the region with no single outline to stand on.
 */
export function subtract(model: Model, r: string, member: string, face?: unknown, regenerated?: unknown, notes: string[] = []): string {
  return regionStep(model, "subtract", r, member, face, regenerated, notes);
}

/** **Adds a loop to a region** — `add("rg1", "c3")`: its inside joined to the region's. As `subtract`. */
export function add(model: Model, r: string, member: string, face?: unknown, regenerated?: unknown, notes: string[] = []): string {
  return regionStep(model, "add", r, member, face, regenerated, notes);
}

/** **Keeps only what a region and a loop share** — `intersect("rg1", "l9")`. As `subtract`. */
export function intersect(model: Model, r: string, member: string, face?: unknown, regenerated?: unknown, notes: string[] = []): string {
  return regionStep(model, "intersect", r, member, face, regenerated, notes);
}

function checkRegionName(model: Model, r: unknown, op: string): asserts r is string {
  if (typeof r !== "string") throw new Error(`${op} takes a region's name first — ${op}("rg1", "c1")`);
  model.regionEntry(r);
}

/**
 * What a region step would do, found as the drawing stands — the loop, the
 * cells after — or the refusal that says why it would do nothing. Asks
 * nothing of the model but loops: the region tool asks it of a hover.
 */
export function planRegionStep(model: Model, op: Exclude<RegionOp, "region">, r: string, member: string, face?: unknown):
    { before: RegionValue; after: RegionValue; loop: Loop; names: string[] } {
  checkRegionName(model, r, op);
  checkCurve(model, member, op);
  const entry = model.regionEntry(r);
  const before = regionValue(model, r);
  const level = stepLoops(model, r, before, member);
  let loop: Loop;
  if (level.length === 1) loop = level[0];
  else if (face != null) {
    const key = keyOf(givenFace(face, member, op));
    const hit = level.find((l) => loopKey(l) === key);
    if (!hit) throw new Error(`no closed loop in ${r}'s plane is ${loopLabel(givenFace(face, member, op))} — loops() lists the loops there are`);
    loop = hit;
  } else {
    throw new Error(`"${member}" is in ${level.length} loops in ${r}'s plane — ${level.map((l) => describeLoop(l, before.closed)).join("; ")}. `
      + "Name a member only one of them has, or click the face with the region tool");
  }
  const names = [...new Set(loop.members.map((m) => m.name))];
  const label = loopLabel(names);
  const after = regionValue(model, r, before.all, [...entry.steps, { op, member, face: names }], before.closed);
  // Compared by area: what a cell is — a piece of the drawing — changes as
  // the drawing does, so the cells before and after are not compared by name.
  const [was, now] = [cellsArea(before), cellsArea(after)];
  if (Math.abs(now - was) <= 1e-9 * Math.max(1, was)) {
    throw new Error(op === "subtract" ? `${label} is not inside ${r} — subtracting it takes nothing away`
      : op === "add" ? `${label} is in ${r} already — adding it changes nothing`
        : `${r} is inside ${label} already — intersecting changes nothing`);
  }
  if (!after.cells.size || now <= 1e-9 * Math.max(1, was)) {
    throw new Error(op === "intersect" ? `${r} and ${label} share nothing — intersecting would leave ${r} empty`
      : `subtracting ${label} would leave ${r} empty — del("${r}") removes it`);
  }
  return { before, after, loop, names };
}

/**
 * One step of a region's chain, made: which loop, what it does to the cells,
 * the refusals, and the features on the region rebuilt. **Journalled as the
 * call with the loop's names resolved and what it rebuilt** —
 * `subtract("rg1", "c1", ["c1"], [["e1", [[…], […]]]])`, `regen`'s rule for
 * `regen`'s reason — and a replay handed both looks for nothing.
 */
function regionStep(model: Model, op: Exclude<RegionOp, "region">, r: string, member: string, face: unknown,
                    regenerated: unknown, notes: string[]): string {
  checkRegionName(model, r, op);
  checkCurve(model, member, op);
  const entry = model.regionEntry(r);
  if (regenerated != null) {
    const given = givenRegenerated(regenerated, op);
    const names = givenFace(face, member, op);
    return model.asOperation(op, [r, member, names, given], () => {
      entry.steps.push({ op, member, face: names });
      model.revision++;
      regenerateGiven(model, given);
      return r;
    });
  }
  const { after, names } = planRegionStep(model, op, r, member, face);
  // Every feature on the region must stand on what it becomes: asked now, so
  // a refusal is a refusal and nothing has changed.
  const on = model.featuresOnRegion(r);
  if (on.length) {
    const b = regionBoundary(model, r, after);
    for (const f of on) {
      const p = profileOfLoops(model, b.all, b.loops, f.frame);
      if (f.kind === "revolve") checkRevolve(model, p, f.axis);
      planRegen(model, f, p);
    }
  }
  let out: Regenerated[] = [];
  return model.asOperation(op, () => [r, member, names, out], () => {
    entry.steps.push({ op, member, face: names });
    model.revision++;
    if (on.length) out = regenerateFound(model, on.map((f) => f.name), null, notes);
    return r;
  });
}

/**
 * **A region loses the loops a deletion takes** (the decision this package
 * made, docs/plans/regions-as-operations.md): the steps at `indices` come out
 * of `r`'s chain, and the features on it are rebuilt — a hole whose circle is
 * deleted is filled, as it was before regions (explicit-regions.md). What a
 * deletion's or a flag's expansion journals ahead of itself, with what it
 * rebuilt resolved: `deleteRegionSteps("rg1", [1], [["e1", [[…]]]])`. Never
 * typed: `del` decides it. A loop of the signature's `inside` going takes the
 * region instead (`deleteRegion`), as a feature's outline going takes the
 * feature; one of its `outside` going constrains nothing from then on.
 */
export function deleteRegionSteps(model: Model, r: string, indices: unknown, regenerated?: unknown): string {
  checkRegionName(model, r, "deleteRegionSteps");
  const entry = model.regionEntry(r);
  const ks = Array.isArray(indices) ? [...new Set(indices as number[])].sort((a, b) => b - a) : [];
  if (!ks.length || ks.some((k) => !Number.isInteger(k) || k < 1 || k >= entry.steps.length)) {
    throw new Error(`deleteRegionSteps takes the indices of steps after ${r}'s first face — 1 to ${entry.steps.length - 1}`);
  }
  const drop = () => { for (const k of ks) model.removeRegionStep(r, k); model.revision++; };
  const journalled = [...ks].reverse();
  if (regenerated != null) {
    const given = givenRegenerated(regenerated, "deleteRegionSteps");
    return model.asOperation("deleteRegionSteps", [r, journalled, given], () => { drop(); regenerateGiven(model, given); return r; });
  }
  const on = model.featuresOnRegion(r);
  let out: Regenerated[] = [];
  return model.asOperation("deleteRegionSteps", () => [r, journalled, out], () => {
    drop();
    if (on.length) out = regenerateFound(model, on.map((f) => f.name), null);
    return r;
  });
}

/** Whether a step's face names any of `names` — its member, a member it was resolved to, or a loop of its signature it is inside of. */
function stepNames(s: RegionStep, names: ReadonlySet<string>): boolean {
  return names.has(s.member) || s.face.some((m) => names.has(memberName(m))) || (s.inside ?? []).some((l) => l.some((n) => names.has(n)));
}

/**
 * What a deletion (or a construction flag) of `names` does to the regions,
 * planned before anything changes: each region whose later step's face names
 * one of them loses that step (`deleteRegionSteps`) — runs returned, to be run
 * ahead of the deletion, so the features on it are rebuilt while the face is
 * still there to leave out. A region whose first step is named is left to the
 * cascade (`regionsGone`).
 */
function regionsLosing(model: Model, names: ReadonlySet<string>): (() => string[])[] {
  const runs: (() => string[])[] = [];
  for (const r of model.regions.values()) {
    if (stepNames(r.steps[0], names)) continue;
    const ks = r.steps.map((_, k) => k).filter((k) => k > 0 && stepNames(r.steps[k], names));
    if (!ks.length) continue;
    const name = r.name;
    runs.push(() => {
      const had = model.featuresOnRegion(name).flatMap((f) => f.owns);
      deleteRegionSteps(model, name, ks);
      return had.filter((n) => !model.has(n));
    });
  }
  return runs;
}

/**
 * The regions whose first step a deletion took, once the cascade has taken
 * the features on them: each deleted (`deleteRegion`), as a feature whose
 * outline goes is.
 */
function regionsGone(model: Model, gone: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const r of [...model.regions.values()]) {
    if (!stepNames(r.steps[0], gone) || model.featuresOnRegion(r.name).length) continue;
    model.deleteRegion(r.name);
    out.push(r.name);
  }
  return out;
}

/**
 * The cell a profile was found as, for the signature a new region takes: the
 * profile's own (`profileOf` carries it), or — a profile handed over whole,
 * typed with its loops — the cell its press's point is in, else the one cell
 * whose names are the outline's. A region cannot be made of a profile whose
 * cell cannot be found: there is nothing to read a signature off.
 */
function cellOf(model: Model, profile: Profile): Loop {
  if (profile.cell) return profile.cell;
  const all = cellsOf(model);
  if (profile.at) {
    const around = loopAround(model, profile.at, all);
    if (around) return around;
  }
  const want = keyOf(profile.loops[0].map(memberName));
  const hits = all.filter((l) => loopKey(l) === want);
  if (hits.length === 1) return hits[0];
  throw new Error(`the loop ${loopLabel(profile.loops[0])} is ${hits.length ? `${hits.length} faces` : "no face"} of the drawing as it stands — `
    + "a region is made of a face found, and a point inside it says which");
}

/**
 * A new feature's region, made for it on the way — a bare face is a region of
 * one step (`extrude("l1", 10)` makes `rg1`), and a profile given with loops
 * inside its outline is that face with each inner loop subtracted (a hole,
 * an odd number of loops down) or added back (an island, even) — so the
 * feature stands on a region like every other. The first step's signature is
 * the face's (`faceSignature`), less the loops the steps name — so a hole
 * clicked out of the proposal (the extrude tool) is in neither list, and
 * filled. `make` builds the feature on it; the region's entries are
 * journalled ahead of the feature's, and a feature that refuses takes the
 * region with it, so the call still refuses before it changes anything.
 */
function onNewRegion(model: Model, profile: Profile, named: string, make: (r: string) => string): string {
  const at = model.journal.length;
  const loops = profile.loops;
  const member = loops[0].some((m) => memberName(m) === named) ? named : memberName(loops[0][0]);
  const names = (l: ProfileMember[]) => [...new Set(l.map(memberName))];
  const ops = innerOps(model, loops);
  // The signature: the cell's where the outline is one cell of the drawing;
  // else, for an outline typed whole that the drawing cuts into several (a
  // circle across a lid's edge, given as `[["c5"]]`), the loop's own
  // (`loopSignature`) — whose cells are every cell inside it.
  let cell: Loop | null = null;
  let face: Signature;
  const n = planeAxes(model, profile.frame)!.n; // planSweep refused a collapsed frame already
  try {
    cell = cellOf(model, profile);
    face = faceSignature(model, closedLoopsOf(model), cell, n);
  } catch (e) {
    const own = profile.at ? null : namedLoop(model, names(loops[0]));
    if (!own) throw e;
    face = loopSignature(model, closedLoopsOf(model), own);
  }
  const stepped = new Set(loops.slice(1).map((l) => keyOf(names(l))));
  const sig: Signature = {
    inside: face.inside.filter((l) => !stepped.has(keyOf(l))),
    outside: face.outside.filter((l) => !stepped.has(keyOf(l))),
    ...(face.sides ? { sides: face.sides } : {}),
  };
  if (!sig.inside.length) {
    throw new Error(`the face ${loopLabel(loops[0])} is inside no closed loop of the drawing — a region is inside the loops it is pressed in, `
      + "and a face bounded only by crossings is inside none. Hold the edges that make it (a line from edge to edge is held at both ends)");
  }
  if (cell) {
    const all = cellsOf(model);
    const index = cellIndex(all, cell);
    const others = index < 0 ? [] : alike(model, all, closedLoopsOf(model), index, sig, n);
    if (others.length) throw new Error(alikeRefusal(model, all, index, others));
  }
  // Where the face was pressed, kept in the region's plane for the record (docs/plans/pull-and-press.md).
  const pressed = profile.at ? pressedIn(model, profile.frame, profile.at) ?? undefined : undefined;
  const first: RegionStep = { op: "region", member, face: names(loops[0]), ...(pressed ? { at: pressed } : {}), ...sig };
  const entry = model.addRegion(profile.frame, first);
  const rest: RegionStep[] = loops.slice(1).map((l, k) => ({ op: ops[k], member: memberName(l[0]), face: names(l) }));
  entry.steps.push(...rest);
  model.revision++;
  let out: string;
  try {
    out = make(entry.name);
  } catch (e) {
    model.forgetRegion(entry.name);
    model.revision++;
    throw e;
  }
  if (model.journalling) {
    model.journal.splice(at, 0, { op: "region", args: [member, profile.frame, first.face, pressed ?? null, sig] },
      ...rest.map((s) => ({ op: s.op, args: [entry.name, s.member, s.face, []] })));
  }
  return out;
}

/**
 * For each loop after a profile's first, the region operation that gives it
 * the even-odd meaning the profile has: `subtract` for a hole (an odd number
 * of loops below the outline), `add` for an island (even) — read off the
 * drawing as it stands, each loop found by its members. One the drawing
 * cannot answer for is a hole, as most are. What a new feature given its
 * loops and an older file's feature with holes become (persist.ts).
 */
export function innerOps(model: Model, loops: readonly ProfileMember[][]): Exclude<RegionOp, "region">[] {
  const ops: Exclude<RegionOp, "region">[] = loops.slice(1).map(() => "subtract");
  if (loops.length < 2) return ops;
  let all: Loop[];
  try {
    all = cellsOf(model);
  } catch {
    return ops;
  }
  const find = (l: readonly ProfileMember[]) => {
    const want = new Set(l.map(memberName));
    const hits = all.map((_, i) => i).filter((i) => {
      const has = faceNames(all[i]);
      return has.length === want.size && has.every((n) => want.has(n));
    });
    return hits.length === 1 ? hits[0] : null;
  };
  const outline = find(loops[0]);
  if (outline === null) return ops;
  const inner = loops.slice(1).map(find);
  const tree = faceTree(model, all, [outline, ...inner.filter((i): i is number => i !== null)]);
  return inner.map((i) => {
    const d = i === null ? 1 : treeDepth(tree, i, outline);
    return d > 0 && d % 2 === 0 ? "add" : "subtract";
  });
}

// --- a region's membership: hole and unhole -------------------------------------

/**
 * The loop of `all` that `hole(f, member)` would add — the loop `member` is in,
 * parallel to `f`'s sketch frame, inside its outline, and not a hole of it
 * already — or the refusal that says what would work. Asks nothing of the
 * model but loops: the menu asks it of every feature to offer *Add as hole*.
 */
export function holeLoop(model: Model, f: FeatureEntry, member: string, r: FeatureRegion): number {
  const e = typeof member === "string" ? model.entities.get(member) : undefined;
  if (!e || !isProfileKind(e.kind)) {
    throw new Error(`${JSON.stringify(member)} is not ${PROFILE_KINDS} — hole names a member of the loop to cut through ${f.name}`);
  }
  if (model.isConstruction(member)) throw new Error(constructionBoundsNothing(member, "hole"));
  const { all, outline } = r;
  const outlineText = loopLabel(f.loops[0]);
  const withIt = all.map((_, i) => i).filter((i) => all[i].members.some((m) => m.name === member));
  if (!withIt.length) {
    throw new Error(`${member} is in no closed loop — loops() lists the loops there are. A loop's ends join only at a `
      + "shared point or a coin (never by touching), and lie in one plane");
  }
  const n = planeAxes(model, f.frame)!.n;
  const level = withIt.filter((i) => parallel(all[i].plane.normal, n));
  if (!level.length) {
    throw new Error(`${member}'s loop is not parallel to ${f.name}'s profile frame ${f.frame} — a hole lies in the plane `
      + `of the outline it is cut through: draw it on ${f.frame}, or extrude it on its own`);
  }
  const others = level.filter((i) => i !== outline);
  if (!others.length) throw new Error(`${member} is part of ${f.name}'s outline ${outlineText} — a hole is a loop inside it`);
  const inside = others.filter((i) => within(model, all, i, outline));
  if (!inside.length) {
    throw new Error(`${member} is not inside ${f.name}'s outline ${outlineText} — move it in, or extrude it on its own`);
  }
  const fresh = inside.filter((i) => !r.holes.includes(i));
  if (!fresh.length) throw new Error(`${member} is already a hole of ${f.name}`);
  if (fresh.length > 1) {
    throw new Error(`${member} is in ${fresh.length} loops inside ${f.name}'s outline — `
      + `${fresh.map((i) => describeLoop(all[i], all)).join("; ")}. Name a member only one of them has`);
  }
  return fresh[0];
}

/**
 * Which of `f`'s recorded inner loops `unhole(f, member)` would take out, as an
 * index into `f.loops` (1 or more) — the hole whose loop `member` is in now,
 * or whose record names it — or the refusal, which says which holes there are.
 */
export function holeIndex(model: Model, f: FeatureEntry, member: string, r: FeatureRegion): number {
  for (let k = 1; k < f.loops.length; k++) {
    const at = r.holes[k - 1];
    if (at !== null && r.all[at].members.some((m) => m.name === member)) return k;
  }
  for (let k = 1; k < f.loops.length; k++) if (f.loops[k].some((m) => memberName(m) === member)) return k;
  const holes = f.loops.slice(1).map(loopLabel);
  throw new Error(`${JSON.stringify(member) ?? String(member)} is not a hole of ${f.name} — `
    + (holes.length ? `its ${holes.length === 1 ? "hole is" : "holes are"} ${holes.join(", ")}` : `${f.name} has no holes`));
}

/**
 * The shortest member to type `hole(f, member)` with for the loop at `index`:
 * one whose loop `holeLoop` finds to be that very loop — a whole member if one
 * will do, the loop's own first member otherwise. Null when no member names it
 * alone (what the edit dialog then says rather than types).
 */
export function holeNaming(model: Model, f: FeatureEntry, r: FeatureRegion, index: number): string | null {
  const names = [...new Set(r.all[index].members.map((m) => m.name))];
  for (const n of names) {
    try {
      if (holeLoop(model, f, n, r) === index) return n;
    } catch {
      // not this one
    }
  }
  return null;
}

/** `holeNaming` for `unhole`: a member that names the recorded hole `k` (an index into `f.loops`). */
export function unholeNaming(model: Model, f: FeatureEntry, r: FeatureRegion, k: number): string | null {
  const at = r.holes[k - 1];
  const names = [...new Set([...(at === null ? [] : r.all[at].members.map((m) => m.name)), ...f.loops[k].map(memberName)])];
  for (const n of names) {
    try {
      if (holeIndex(model, f, n, r) === k) return n;
    } catch {
      // not this one
    }
  }
  return null;
}

/**
 * **Cuts the loop `member` is in through the feature** — `hole("e1", "c1")` —
 * adding it to the record, and regenerating: a twin and walls for it as the
 * expansion makes them, everything else kept. Returns the feature's name.
 *
 * The record is the region's membership (`featureRegion`): its outline, then
 * the loops the user confirmed — at the creating click, which proposes every
 * loop inside, or here. Nothing else adds to it: not drawing a circle inside,
 * not `regen`, not clearing a construction flag. A loop inside a hole is an
 * island, and even-odd makes it solid, so `hole` on a circle inside a hole is
 * how an island is put back. A revolve takes it the same way: turned, a hole
 * is a tunnel round the axis.
 *
 * Refuses, saying what would work, a member that is no line, arc or circle,
 * construction, in no closed loop, in a loop not parallel to the feature's
 * sketch frame, part of the outline, not inside it ("move it in, or extrude it
 * on its own"), or already a hole — before anything changes.
 *
 * An operation: it re-points a feature's structure. **Journalled as the call
 * with what it rebuilt resolved**, as `regen` is — `hole("e1", "c1", [["e1",
 * [[…], […]]]])` — and for `regen`'s reason: a replay handed the list walks
 * the profiles by their joins and finds nothing. It regenerates as `regen`
 * does, so a recorded hole since gone is filled on the way (`notes`).
 */
export function hole(model: Model, feature: string, member: string, regenerated?: unknown, notes: string[] = []): string {
  return membership(model, "hole", feature, member, regenerated, notes);
}

/**
 * **Fills a hole** — `unhole("e1", "c1")`: the recorded inner loop `member` is
 * in (or that names it) taken out of the record, and every recorded loop inside
 * it with it, since an island has no hole to be an island in once the hole is
 * filled. Then a regeneration, as `hole`'s. Refuses a member that is no hole of
 * the feature, naming the holes it has. Journalled as `hole` is.
 */
export function unhole(model: Model, feature: string, member: string, regenerated?: unknown, notes: string[] = []): string {
  return membership(model, "unhole", feature, member, regenerated, notes);
}

function membership(model: Model, op: "hole" | "unhole", feature: string, member: string,
                    regenerated: unknown, notes: string[]): string {
  checkFeatureName(model, feature, op);
  if (regenerated != null) {
    const given = givenRegenerated(regenerated, op);
    return model.asOperation(op, [feature, member, given], () => { regenerateGiven(model, given); return feature; });
  }
  const f = model.featureOf(feature);
  const r = featureRegion(model, f);
  if (f.region !== undefined && model.regions.has(f.region)) {
    // **An alias, now** (docs/plans/regions-as-operations.md): the feature's
    // region gets the step that gives the loop the meaning `hole` and
    // `unhole` always gave it by even-odd — a loop whose cell the region
    // holds is subtracted, one it does not (a hole's island, a hole being
    // filled) is added back — and the step regenerates every feature on the
    // region. Journalled as that step, in today's vocabulary.
    const at = op === "hole" ? holeLoop(model, f, member, r) : r.holes[holeIndex(model, f, member, r) - 1];
    if (at === null) {
      throw new Error(`${member}'s loop is gone — regen("${feature}") fills the hole it was`);
    }
    const v0 = regionValue(model, f.region, r.all);
    // Taken out where the region holds the loop's cell now, put back where it does not.
    const step = v0.cells.has(at) ? "subtract" : "add";
    const face = faceNames(r.all[at]);
    regionStep(model, step, f.region, face.includes(member) ? member : face[0], face, undefined, notes);
    return feature;
  }
  const said: string[] = [];
  let loops: number[];
  if (op === "hole") {
    const add = holeLoop(model, f, member, r);
    loops = [r.outline, ...r.holes.filter((i): i is number => i !== null), add];
  } else {
    const k = holeIndex(model, f, member, r);
    const at = r.holes[k - 1];
    loops = [r.outline, ...r.holes.filter((i, j): i is number => i !== null && j !== k - 1
      && (at === null || depthBelow(r.all, i, at) === 0))];
  }
  f.loops.slice(1).forEach((rec, k) => {
    if (r.holes[k] === null) said.push(`${f.name}: hole ${loopLabel(rec)} is gone, filled`);
  });
  const profile = profileOfLoops(model, r.all, loops, f.frame, f.kind === "extrude" ? EXTRUDE : REVOLVE);
  if (f.kind === "revolve") checkRevolve(model, profile, f.axis);
  const plan = planRegen(model, f, profile);
  let out: Regenerated[] = [];
  const done = model.asOperation(op, () => [feature, member, out], () => {
    out = regenerateFound(model, [feature], plan, said);
    return feature;
  });
  notes.push(...said);
  return done;
}

/**
 * **A recorded hole's loop going away fills the hole**, whichever way it goes:
 * its circle deleted (`del`), or one of its members made construction
 * (`construction`), which is the same thing as far as regions go. Each feature
 * that names one of `names` only in its holes — never its outline, never
 * anything it made, never its frame — has those holes taken out of its record,
 * every recorded loop inside them with them, and is rebuilt from the record
 * that is left. A feature that names one elsewhere is left to the caller: the
 * cascade takes its record, as deleting an outline member always has.
 *
 * The record's own loops are rebuilt, not loops found again: this is the
 * hole's going, not a regeneration. Each feature's rebuild is an `unhole`
 * entry in the journal — `unhole("e1", "c1", [["e1", loops]])`, the hole named
 * by its first member — journalled before what the caller journals next, so a
 * replay fills the hole and then deletes or flags as the call did. Planned in
 * full first and only then run, so a caller that must refuse before it changes
 * anything can. Returns, per feature, a function that runs it and answers the
 * names its rebuild removed.
 */
function holesGoing(model: Model, names: ReadonlySet<string>, flagging: boolean): (() => string[])[] {
  const loopNames = (l: ProfileMember[]) => l.flatMap((m) => (typeof m === "string" ? [m] : [m.name, m.from, m.to].filter((n): n is string => n !== null)));
  const runs: (() => string[])[] = [];
  for (const f of model.features.values()) {
    // A feature on a region is the region's to rebuild (`regionsLosing`).
    if (f.region !== undefined && model.regions.has(f.region)) continue;
    const hit = f.names.filter((n) => names.has(n));
    if (!hit.length) continue;
    const holed = f.loops.map((_, i) => i).filter((i) => i > 0 && loopNames(f.loops[i]).some((n) => names.has(n)));
    if (!holed.length) continue;
    // What the holes' own expansion is — their twins, and the walls standing
    // at their corners — goes with them anyway, so a deletion reaching it (a
    // hole's corner takes its wall) is still only the hole going.
    const corners = (l: ProfileMember[]) => l.flatMap((m) => {
      const e = model.entities.get(memberName(m));
      return e?.kind === "line" ? [...e.refs] : e?.kind === "arc" ? [e.start, e.end] : e ? entityKind(e.kind)?.ends?.(e) ?? [] : [];
    });
    const kept = f.loops.filter((_, i) => !holed.includes(i));
    const keptCorners = new Set(kept.flatMap(corners));
    const holeCorners = new Set(holed.flatMap((i) => corners(f.loops[i])).filter((p) => !keptCorners.has(p)));
    const holeMade = new Set([
      ...holed.flatMap((i) => f.twins[i] ?? []),
      ...(f.kind === "extrude" ? f.walls.filter((w) => holeCorners.has(model.line(w).refs[0])) : []),
    ]);
    const holeNames = new Set([...holed.flatMap((i) => loopNames(f.loops[i])), ...holeMade]);
    const elsewhere = new Set([
      ...kept.flatMap(loopNames),
      ...planeNames(model, f.frame), ...(f.kind === "revolve" ? planeNames(model, f.axis) : []),
      // A flag never reaches what the feature made (construction refuses an
      // owned twin of a profile no more than it does any curve); a deletion does.
      ...(flagging ? [] : f.owns.filter((n) => !holeMade.has(n))),
    ]);
    if (hit.some((n) => elsewhere.has(n) || !holeNames.has(n))) continue;
    // The loops inside a hole going go with it — read off the drawing while
    // the hole is still in it. A region that cannot be read leaves them.
    const drop = new Set(holed);
    try {
      const r = featureRegion(model, f);
      for (let k = 1; k < f.loops.length; k++) {
        const at = r.holes[k - 1];
        if (at === null) continue;
        if (holed.some((h) => r.holes[h - 1] !== null && depthBelow(r.all, at, r.holes[h - 1]!) > 0)) drop.add(k);
      }
    } catch {
      // only the holes named
    }
    const left = f.loops.filter((_, i) => !drop.has(i));
    const plan = planSweep(model, givenProfile(model, f.member, f.frame, left, f.kind === "extrude" ? EXTRUDE : REVOLVE));
    const name = f.name;
    const first = memberName(f.loops[holed[0]][0]);
    runs.push(() => {
      const had = [...model.featureOf(name).owns];
      model.asOperation("unhole", () => [name, first, [[name, resolvedLoops(model, plan)]]],
        () => rebuildFeature(model, model.featureOf(name), plan));
      return had.filter((n) => !model.has(n));
    });
  }
  return runs;
}

// --- construction geometry --------------------------------------------------

/**
 * `construction(...names)` flags things as **construction** — reference:
 * still constrained, solved, picked, snapped to and dimensioned, and left out
 * of what is built from them — and `construction(...names, false)` clears it.
 * The owner: *"anything can be construction. Lines, points, planes, bodies.
 * Anything is fair game."* (docs/plans/fillets-one-thing.md; what the flag
 * means on each kind is `Model.isConstruction`.) One word with a value rather
 * than a pair of words (`real(…)`), because the flag is a value: it is what a
 * drawing tool's `construction` option sets, and `{ construction: false }`
 * and `construction("c1", false)` should read alike.
 *
 * **What a name stands for.** A curve, a point or a frame is itself. **A
 * feature is its body**: `construction("e1")` — or any feature, fillet or
 * chamfer of that body — flags the body, on its first feature. (It used to
 * flag each line the feature had made, which is what a group is for.) **A
 * group expands at the call, and the journal says what it expanded to.** The
 * owner, on why the flag is per entity: *"if it is a group based inherited
 * thing, then geometry could be both construction geometry and not
 * construction geometry simultaneously"*. So `construction("g1")` flags each
 * of g1's members now, and nothing g1 does later changes any entity's flag.
 * Relations among the names (a box-selected batch) are passed over, and only
 * a call that names nothing that can carry the flag is refused.
 *
 * **A linked profile's entity is flagged with its partner** (twins.ts): the
 * two profiles of an extrude are one thing edited from either end, so a line
 * made reference on the base is reference on the lid. The entry lists both —
 * `construction("l1", "l5")`, what changed, resolved — so a replay flags
 * exactly those.
 *
 * **What follows from a curve bounding nothing.** A member of an extrude's
 * outline flagged leaves the extrude **open** (`unsweep`, journalled ahead of
 * this call's entry, as a deleted edge's is): the record stays, the walls of
 * the edges still real are swept, and clearing the flag closes it again
 * (`relinkOpen`) — the line was never gone. It used to be refused. A revolve
 * cannot stand open, so its outline is still refused, by name. **A hole's
 * member fills the hole** (`holesGoing`, as `del` of the circle does), the
 * fill journalled as the `unhole` it is, before this call's own entry.
 * **Clearing adds no hole**: a circle made real inside an outline is not part
 * of the region until `hole("e1", "c1")` says so. A point that a record's
 * profile is cut at is refused: it is a vertex of that profile.
 *
 * **`{ alone: true }`, last, is a file's from before format 22** (persist.ts
 * writes it into every older entry): the names given and nothing else — no
 * partner — as that build flagged them. Never typed.
 *
 * A call that changes nothing journals nothing, so it is no undo step — `hide`'s
 * rule. Returns the names whose flag changed.
 */
export function construction(model: Model, ...args: unknown[]): string[] {
  let alone = false;
  const last = args.at(-1);
  if (last !== null && typeof last === "object" && !Array.isArray(last)) {
    args.pop();
    alone = (last as { alone?: unknown }).alone === true;
  }
  const on = typeof args.at(-1) === "boolean" ? (args.pop() as boolean) : true;
  for (const a of args) {
    if (typeof a !== "string") {
      throw new Error(`construction takes names, then true or false — and ${JSON.stringify(a) ?? String(a)} is neither`);
    }
  }
  const given = args as string[];
  if (!given.length) throw new Error("construction needs a name — of a line, a point, a plane, a body, or a group of them");
  const named = new Set<string>();
  for (const n of given) {
    if (model.groups.has(n)) {
      for (const m of model.groupOf(n).members) if (model.entities.has(m) && model.takesConstruction(m)) named.add(m);
    } else if (model.features.has(n) || model.blends.has(n)) {
      // An open extrude is in no chain, and is still the thing a person points at.
      const body = bodyNameOf(model, n) ?? (model.features.has(n) ? n : null);
      if (body === null || !model.features.has(body)) throw new Error(`"${n}" is in no body now — there is no body of its to be construction`);
      named.add(body);
    } else if (model.entities.has(n)) {
      if (model.takesConstruction(n)) named.add(n);
    } else if (n === ORIGIN && model.isFrame(ORIGIN)) {
      throw new Error("the origin is every model's own datum — reference already, and part of no body. A plane you made can be construction");
    } else if (model.surfaces.has(n) || model.regions.has(n)) {
      throw new Error(`"${n}" is a ${model.surfaces.has(n) ? "surface" : "region"} — a curve, a point, a plane or a body can be construction; `
        + `${model.surfaces.has(n) ? "a surface cannot yet" : "a region is what its curves bound, so flag the curves"}`);
    } else if (!model.relations.has(n)) {
      throw new Error(`construction: "${n}" is not an entity, a relation, a group or a feature`);
    }
  }
  if (!named.size) {
    const list = given.map((n) => `"${n}"`).join(", ");
    throw new Error(`${list} ${given.length === 1 ? "has" : "have"} nothing in ${given.length === 1 ? "it" : "them"} that can be construction — `
      + "a line, arc or circle, a point, a plane or a body can");
  }
  // The partner of each across a link: the two profiles are edited as one.
  if (!alone) {
    const links = linksOf(model);
    for (const n of [...named]) for (const { partner } of partnersOf(model, n, links)) if (model.takesConstruction(partner)) named.add(partner);
  }
  const changed = [...named].filter((n) => model.isConstruction(n) !== on);
  if (!changed.length) return [];
  let fills: (() => string[])[] = [];
  if (on) {
    const curves = changed.filter((n) => isCurveKind(model.entities.get(n)?.kind));
    const going = new Set(curves);
    for (const f of featuresOnProfile(model, curves)) {
      const held = curves.filter((n) => f.loops[0].some((m) => memberName(m) === n));
      if (!held.length || (!alone && f.kind === "extrude" && canUnsweep(model, f.name, going))) continue;
      throw new Error(`"${held[0]}" is part of ${f.name}'s outline — ${f.kind === "extrude" ? "its extrude cannot lose it and stand" : "a revolve cannot stand open"}. `
        + `del("${f.name}") keeps the profile and removes the solid; then it can be construction`);
    }
    for (const pt of changed.filter((n) => model.entities.get(n)?.kind === "point")) {
      const cuts = (m: ProfileMember) => typeof m !== "string" && (m.from === pt || m.to === pt);
      const f = [...model.features.values()].find((x) => x.loops.some((l) => l.some(cuts)));
      const rg = [...model.regions.values()].find((x) => x.steps.some((st) => st.face.some(cuts)));
      if (f || rg) {
        throw new Error(`"${pt}" is where ${(f ?? rg)!.name}'s profile is cut — a vertex of it — and a construction point cuts nothing`);
      }
    }
    fills = [...regionsLosing(model, going), ...holesGoing(model, going, true)];
    for (const fill of fills) fill();
    // An extrude whose outline loses an edge stays, open — the edge is still there, reference.
    if (!alone) unsweepGoing(model, new Set(curves.filter((n) => model.entities.has(n))));
  }
  const now = changed.filter((n) => model.has(n));
  return model.asOperation("construction", [...now, ...(on ? [] : [false]), ...(alone ? [{ alone: true }] : [])], () => {
    for (const n of now) model.setConstruction(n, on);
    // An edge an extrude just stopped sweeping for this flag is no longer on
    // its way anywhere (`ExtrudeFeature.shed`): it is there, reference, and
    // is taken back as an edge drawn again the moment the flag is cleared.
    if (on) {
      for (const f of model.features.values()) {
        if (f.kind === "extrude" && f.shed?.some((n) => now.includes(n))) f.shed = f.shed.filter((n) => !now.includes(n));
      }
    }
    return now;
  });
}

// --- editing a dimension ----------------------------------------------------

/**
 * How each dimension is re-run from its recorded arguments. One line per op,
 * and deliberately not a lookup into `replenv`'s table or `persist`'s: both of
 * those sit *above* this file, and a dimension has to be rebuildable by the
 * layer that owns operations.
 */
const REBUILD: Record<string, (model: Model, args: unknown[]) => void> = {
  dist: (m, a) => void dist(m, a[0] as string, a[1] as string, a[2] as number),
  radius: (m, a) => void radius(m, a[0] as string, a[1] as number),
  diameter: (m, a) => void diameter(m, a[0] as string, a[1] as number),
  angle: (m, a) => void angle(m, a[0] as string, a[1] as string, a[2] as number),
  // An extrude's depth: the whole lid, one value. Without this line `set` on
  // one throws — `test/dimensions.test.ts` drives every dimension through here.
  extrusion: (m, a) => void extrusion(m, a[0] as string, a[1] as number, ...(a.slice(2) as string[])),
  // A revolve's angle: the whole end face, one value — and the refusals across
  // the full/partial line live in the relation, so a `set` meets them here.
  revolution: (m, a) => void revolution(m, a[0] as string, a[1] as number, ...(a.slice(2) as string[])),
};

/**
 * How a module's dimension is re-run (../modules.ts): the relation's own
 * function over its recorded arguments, which is all every row above is.
 */
export function defineRebuild(op: string, rebuild: (model: Model, args: unknown[]) => void): void {
  REBUILD[op] = rebuild;
}

/**
 * The half of every "that has no value" message that says what does. Written
 * in the *short* names, because those are what the user typed to make one —
 * being told about `radius` after typing `rad` is a small riddle to no purpose.
 */
const onlyDims = `only dist, rad, dia, ang, an ellipse's major and minor, an extrude's depth and a revolve's angle have a .${SETTABLE_PROPERTY}`;

/**
 * Changes a dimension's value: `set("d4.value", 60)`.
 *
 * This is the owner's answer to how a dimension is edited, and the shape of it
 * follows from his words — *"a `set(d4.value, 60)` where d4 is the dimension"*.
 * There is no parameter table anywhere: the dimension **is** the named
 * value-holder, which is why `dist`, `rad` and `ang` claim `d` names in the
 * first place (see `DIMENSION_OPS`).
 *
 * **An operation, not a relation.** It does not add an equation — it replaces
 * one, taking the relation's residual blocks out of the problem and putting
 * fresh ones in. That is structure-adjacent bookkeeping of exactly the kind
 * `operations.ts` exists to hold apart, and it is reviewable on the operation's
 * terms: it can leave the drawing over- or under-constrained (so can any
 * dimension), and it must not be able to leave it malformed. `rebuildRelation`
 * is where that last guarantee lives — a body that throws leaves the old blocks
 * in place, so a rejected value costs nothing.
 *
 * **In place, under the same name.** `d4` is still `d4` afterwards, still in
 * the same position in the registry, with its `args` updated — so `rels()`, the
 * glyph's label and `del`'s reference scan all tell the truth about it without
 * being told anything. That is the whole point of the dimension being named.
 *
 * **The unit is what the relation stores**, which for `ang` means radians. The
 * label on the drawing reads degrees, and that seam is documented rather than
 * papered over here: guessing at the caller's intent from the size of the
 * number would be worse than one honest unit. See `glyphs.ts`'s `labelFor`.
 *
 * Journalled as the one call the user made, so a replay re-runs `set` rather
 * than the relation it rebuilt — which keeps a saved file a transcript of what
 * was typed. One user action, so one undo step; the host re-solves afterwards
 * (see `replenv.ts`), for the reason `del` does: an edit whose entire purpose
 * is to change the answer must not leave a stale verdict on the header.
 *
 * Returns the dimension's name, unchanged — that being the claim worth making.
 */
export function set(model: Model, path: string, value: number, turning = false): string {
  const { name } = parseValueRef(path);
  // One sentence for "there is nothing here to set", whatever the reason —
  // wrong kind of thing, or nothing of that name at all. What the reader needs
  // either way is which relations *do* have a value.
  if (!model.relations.has(name)) {
    const what = model.entities.has(name) ? `is an entity, not a dimension` : `is not a relation`;
    throw new Error(`"${name}" ${what} — ${onlyDims}`);
  }
  const entry = model.relationOf(name);
  const at = valueArgIndex(entry.op);
  if (at === null) {
    throw new Error(`"${name}" is a ${entry.op}, not a dimension — ${onlyDims}`);
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    // Radians named in the message rather than only in the docs: this is the
    // throw a user reaches while holding the wrong unit in their head.
    const unit = entry.op === "angle" || entry.op === "revolution"
      ? " of radians (the label reads degrees; the relation stores radians)" : "";
    throw new Error(`set needs a number${unit}, got ${JSON.stringify(value)}`);
  }
  const args = entry.args.slice();
  args[at] = value;
  const rebuild = REBUILD[entry.op];
  if (!rebuild) throw new Error(`"${entry.op}" cannot be rebuilt`); // unreachable: DIMENSION_OPS and REBUILD agree
  // **The depth of an extrude whose end is held says only which way it goes**
  // (docs/plans/through-all-relation.md): the relation holds the lid, and the
  // number is the depth it has when set back to blind. Turned round — a set
  // across zero — a through-all end's far side is the other one, chosen again
  // below; an up-to-face end's face is on one side only, so that is refused.
  const live = model.journalling;
  const ended = entry.op === "extrusion" ? extrudeOfDepth(model, name) : null;
  const turned = ended !== null && value !== 0 && Math.sign(value) !== Math.sign(entry.args[1] as number);
  if (live && turned && !turning && ended.extent === "upto" && endRelation(model, ended)) {
    throw new Error(`${name} only says which way ${ended.name} goes — it ends on ${ended.upto}, which is on this side of its profile. `
      + `setEnd("${ended.name}", "blind") first, or end it on a face the other way`);
  }
  const out = model.asOperation("set", [path, value], () => {
    const reachWas = entry.op === "extrusion" ? lidReach(model, name, entry.args[1] as number) : 0;
    model.rebuildRelation(name, entry.op, args, () => rebuild(model, args));
    // **A linked pair shares one value** (docs/plans/linked-profiles.md): the
    // dimension's twin on the other profile is the same dimension, so setting
    // either sets both — the lid's 40 drives the base as the base's drives the
    // lid — inside this one entry, as a replay does it.
    for (const other of model.linkedRelations(name)) {
      const o = model.relationOf(other);
      if (other === name || o.op !== entry.op) continue;
      const twinned = o.args.slice();
      twinned[at] = value;
      model.rebuildRelation(other, o.op, twinned, () => rebuild(model, twinned));
    }
    if (entry.op === "extrusion") reseatLid(model, name, reachWas);
    // And a revolve's end face, for the same reason (relations/revolution.ts).
    if (entry.op === "revolution") seatTurned(model, name);
    // And every lid a relation holds on something this may just have moved — a
    // cut through a plate, from the side the plate's depth grows on (`seatEnds`).
    seatEnds(model);
    return name;
  });
  // The far side, on the side it now goes: found at the call, journalled as the `setEnd` it is.
  if (live && turned && !turning && ended.extent === "through") setEnd(model, ended.name, "through");
  return out;
}

// --- deletion ---------------------------------------------------------------

/**
 * Deletes an entity, a relation or a feature by name, taking with it whatever
 * could not survive without it. Returns the names it removed, deletion order
 * first.
 *
 * The cascade is Onshape's, and deliberately so — people arrive knowing it:
 *
 * - a **relation** takes nothing else. Removing a constraint is the one
 *   deletion that cannot break anything: the drawing is simply freer.
 * - a **point** takes everything that references it — a line's endpoint, a
 *   circle's centre, an arc's centre/start/end — recursively, and then every
 *   relation naming any of them. The alternative is a line whose endpoint
 *   does not exist, which is not an over-constrained model the solver can
 *   complain about but a model that throws the next time it is drawn.
 * - a **line, circle or arc** takes the relations naming it and nothing more.
 *   Its points were the user's points first, and are usually still wanted.
 * - a **feature** takes what it made and never what it was built on; and
 *   anything a feature's record names takes the record with it — see
 *   `delOne`. Both are the same inward rule, read from the record's side.
 *
 * **The confirmation is undo, not a prompt.** `del` is one user action, so a
 * cascade that took more than was meant is one Ctrl+Z from harmless — the
 * pattern `open()` already set. That is also why the removed names are
 * returned rather than merely logged: "what did that just take with it" is a
 * question worth being able to answer afterwards.
 *
 * **Variables are tombstoned, not compacted.** A deleted point's variables
 * stay in the flat vector, referenced by nothing; the damped solve leaves
 * orphans exactly where they are, so they cost memory and not correctness.
 * Compaction means remapping every captured index list inside every closure —
 * real work with real risk, and the boring design ships first. The leak is
 * bounded by how much a session deletes, and a save/reopen does not shed it
 * either: replay re-runs the same creates and the same deletes.
 *
 * This is an *operation*, not a relation: it changes structure rather than
 * adding equations, and it can leave the model malformed if the cascade is
 * wrong. It is journalled as its **expansion** — one `deleteEntity` or
 * `deleteRelation` per name — rather than as the single `del` call, so a
 * replay removes exactly what was removed rather than recomputing a cascade
 * against a model that may since have been built differently.
 *
 * **Several names at once are one call and one cascade each, in order.**
 * `del("p1", "l5", …)` is what a box select naturally produces. Every name is
 * checked before anything is removed — a typo in the middle of a batch costs
 * nothing rather than half the batch — and a name an earlier cascade already
 * took is skipped silently: handing over a point and the line that depends on
 * it is the normal shape of a box-selected batch, not a mistake.
 *
 * **A group named is ungrouped** — the grouping goes, its members stay, since
 * a group owns nothing (groups.ts). A group the cascade empties stays, empty
 * (docs/plans/organiser.md), so it is not among the names returned.
 */
export function del(model: Model, ...names: string[]): string[] {
  if (names.length === 0) throw new Error("del needs at least one name");
  // Validate every name before removing anything: a typo in the middle of a
  // box-selected batch should cost nothing, not leave half the batch gone.
  // (Undo would recover it, but an error that edits is still an error that
  // edits.)
  for (const n of names) {
    if (!model.has(n)) throw new Error(`"${n}" is not an entity or a relation (or a feature, or a group)`);
    // The origin answers to its name (`ORIGIN`) and is part of every model.
    if (n === ORIGIN) throw new Error("the origin is part of every model — it cannot be deleted");
  }
  const removed: string[] = [];
  for (const n of names) {
    // An earlier name's cascade may already have taken this one — a box
    // select hands over a point *and* the line on it, and deleting the point
    // deletes the line. Already-gone is the cascade working, not an error.
    if (!model.has(n)) continue;
    if (model.groups.has(n)) {
      ungroup(model, n);
      removed.push(n);
      continue;
    }
    // The relation holding an extrude's end: the extrude is blind where it stood (`releaseEnd`).
    const ends = model.relations.has(n) ? extrudeOfEnd(model, n) : null;
    if (ends) {
      releaseEnd(model, ends);
      removed.push(n);
      continue;
    }
    removed.push(...delOne(model, n));
  }
  return removed;
}

/**
 * One name's cascade. A **feature** follows the same two rules, read the way a
 * relation reads them:
 *
 * - its record names everything it was built on and made (see `FeatureEntry`),
 *   so deleting any of those — a profile member, a twin, a wall, the depth —
 *   takes the **record**, exactly as deleting a point takes a relation naming
 *   it, and takes nothing else beyond the ordinary cascade. The lid, the walls
 *   and the depth are ordinary geometry and relations and stay as they are,
 *   drawn without faces; undo is the confirmation if that was not the intent.
 * - `del("e1")` takes the record **and what the feature made** — its twins,
 *   walls, depth (and an old file's lid frame), with whatever needs those — and never the
 *   profile it was built on, which was the user's sketch before the feature
 *   existed. Onshape's rule: deleting an extrude keeps its sketch.
 */
function delOne(model: Model, name: string, linked = true): string[] {
  // A region named goes with the features standing on it — each as del("e1")
  // takes it, the sketch kept — since a feature on no region has nothing to
  // regenerate from.
  if (model.regions.has(name)) {
    const out: string[] = [];
    for (const f of model.featuresOnRegion(name)) if (model.features.has(f.name)) out.push(...cascade(model, f.name));
    model.deleteRegion(name);
    return [...out, name];
  }
  // A hole's circle deleted fills the hole; it never takes the solid. Done
  // first, so the record that is left names none of what goes next. On a
  // region, the region loses the face (`regionsLosing`).
  const filled: string[] = [];
  let going = new Set<string>();
  const record = model.features.has(name) || model.blends.has(name) || model.surfaces.has(name);
  if (!record) {
    // **An edit to one linked profile is an edit to both** (`linkedClosure`):
    // the partner of everything going goes with it.
    going = !model.entities.has(name) ? new Set<string>() : linked ? linkedClosure(model, [name]) : entityClosure(model, [name]);
    for (const run of regionsLosing(model, going)) filled.push(...run());
    for (const run of holesGoing(model, going, false)) filled.push(...run());
    // An extrude losing an edge stays, open (`unsweep`): journalled ahead of
    // the deletions, so the record names none of what goes next.
    if (linked) unsweepGoing(model, going);
  }
  // What is still to go: a hole's regeneration may have taken the name itself
  // (a lid's rim), and its partner on the other profile is still there.
  const left = [...going].filter((n) => n !== name && model.entities.has(n));
  const rest = model.has(name) ? cascade(model, name, left) : left.length ? cascade(model, left[0], left.slice(1)) : [];
  // A region whose first face went goes too, once nothing stands on it.
  const regions = going.size ? regionsGone(model, new Set([...going, ...rest])) : [];
  return [...filled, ...rest, ...regions];
}

/**
 * The entities that cannot outlive `names` **on either linked profile**
 * (docs/plans/linked-profiles.md): `entityClosure`, and then the partner of
 * each across every link (`linksOf` — an extrude's or an edge extrude's two
 * profiles), and what cannot outlive those, until nothing is added. The
 * owner: *"Deleting a line would break it obviously. The other side of an
 * extrude profile is an identically linked profile/sketch entities. If you
 * change one the other follows automatically."* So a base line takes its lid
 * line, a lid corner its base corner — and, both ends of it going, the wall
 * between them.
 */
function linkedClosure(model: Model, names: string[]): Set<string> {
  let found = entityClosure(model, names);
  const links = linksOf(model);
  if (!links.length) return found;
  for (let grew = true; grew;) {
    grew = false;
    const more: string[] = [];
    for (const n of found) for (const { partner } of partnersOf(model, n, links)) if (!found.has(partner)) more.push(partner);
    if (more.length) {
      found = entityClosure(model, [...found, ...more]);
      grew = true;
    }
  }
  return found;
}

/** The relation that **is** a record, beside the record: an extrude's depth, a revolve's angle, a blend's or a surface's size. */
function dimensionOf(f: FeatureEntry | ModifierFeature | SurfaceEntry): string | undefined {
  if (f.kind === "extrude" && "depth" in f) return f.depth;
  if (f.kind === "revolve" && "angle" in f) return f.angle;
  return (f as BlendFeature | SurfaceEntry).size;
}

/**
 * Whether an extrude (or an edge extrude) can lose `gone` and stay, as
 * `unsweep` leaves it: its extrusion still there with a chord left to hold,
 * and nothing going that it is laid out by — its sketch frame, an old file's
 * lid frame.
 */
function canUnsweep(model: Model, record: string, gone: ReadonlySet<string>): boolean {
  const f = model.features.get(record);
  const s = model.surfaces.get(record);
  const depth = f?.kind === "extrude" ? f.depth : s?.kind === "extrude" ? s.size : undefined;
  const dim = depth === undefined ? undefined : model.relations.get(depth);
  if (!dim || dim.op !== "extrusion") return false;
  const frame = (f ?? s)!.frame;
  if (frame === undefined || planeNames(model, frame).some((n) => gone.has(n))) return false;
  if (f?.kind === "extrude" && f.top !== undefined) {
    if (gone.has(f.top) || model.refsOf(model.frame(f.top)).some((p) => gone.has(p))) return false;
  }
  const pairs = dim.args.slice(2) as string[];
  const kept: string[] = [];
  for (let i = 0; i + 1 < pairs.length; i += 2) if (!gone.has(pairs[i]) && !gone.has(pairs[i + 1])) kept.push(pairs[i], pairs[i + 1]);
  return chordPair(model, frame, kept) !== null;
}

/**
 * **An extrude stops sweeping what is about to be deleted, and stays** —
 * `unsweep("e1", ["l1", "l5"])` (docs/plans/linked-profiles.md). The owner's
 * answer, that deleting a line of one profile *"would break it obviously"*,
 * read with twins editing together: the line and its twin both go, and the
 * extrude is then **open** — the record kept, its `loops` what is left of the
 * profile, the walls of the edges that survive still swept and drawn (an edge
 * extrude is the fundamental feature), no base or lid face, the organiser's
 * row saying *open* — until the missing edge is drawn again (`relinkOpen`).
 * Rejected: taking the record on the first missing line, which turns a slip
 * of the finger into the loss of the feature.
 *
 * What it does, and all it does: the members named (and a member whose twin,
 * or whose portion's end, is named) leave `loops` and `twins`; a wall named
 * leaves `walls`; a pair with a point named leaves the `extrusion`, rebuilt
 * in place over the pairs left, and the chord's perpendicular is made again
 * on the new chord when the old chord's points are going; the record names
 * none of them any more. An edge extrude loses its curves the same way.
 * Nothing is deleted here: `del` journals this ahead of the deletions it then
 * makes, as it journals a hole's filling, so a replay opens the record and
 * then removes what the call removed. Never typed.
 */
export function unsweep(model: Model, record: string, names: unknown): string {
  if (!Array.isArray(names) || names.some((n) => typeof n !== "string")) {
    throw new Error("unsweep takes a record and the names it stops sweeping — what a deletion journals ahead of itself");
  }
  const gone = new Set(names as string[]);
  if (!canUnsweep(model, record, gone)) {
    throw new Error(`"${record}" is no extrude that can lose ${[...gone].join(", ")} and stand — its extrusion, its chord or its plane would go`);
  }
  return model.asOperation("unsweep", [record, [...gone]], () => {
    const f = model.features.get(record);
    const s = model.surfaces.get(record);
    const depth = (f?.kind === "extrude" ? f.depth : s!.size)!;
    const frame = (f ?? s)!.frame!;
    const dim = model.relationOf(depth);
    const pairs = dim.args.slice(2) as string[];
    const kept: string[] = [];
    for (let i = 0; i + 1 < pairs.length; i += 2) if (!gone.has(pairs[i]) && !gone.has(pairs[i + 1])) kept.push(pairs[i], pairs[i + 1]);
    if (kept.length !== pairs.length) {
      const args = [dim.args[0], dim.args[1], ...kept];
      model.rebuildRelation(depth, "extrusion", args, () => REBUILD.extrusion(model, args));
      // The perpendicular stands on the chord's own two points: the old chord
      // going, it is made again on the new one, under its name.
      const perp = model.relations.get(perpName(record));
      if (perp && perp.args.some((a) => typeof a === "string" && gone.has(a))) {
        model.deleteRelation(perp.name);
        const chord = chordPair(model, frame, kept)!;
        model.namedRelation(perp.name, () => perpendicular(model, chord.base, chord.twin, record));
      }
    }
    const stays = (n: string) => !gone.has(n);
    if (f?.kind === "extrude") {
      let opened = false;
      const loops: ProfileMember[][] = [];
      const twins: (string | null)[][] = [];
      // A crossing's end, and a member with no twin there, are no name to lose.
      const stillThere = (n: string | null) => n === null || stays(n);
      f.loops.forEach((loop, i) => {
        const l: ProfileMember[] = [];
        const t: (string | null)[] = [];
        loop.forEach((m, j) => {
          const whole = stays(memberName(m)) && stillThere(f.twins[i][j]) && (typeof m === "string" || (stillThere(m.from) && stillThere(m.to)));
          if (whole) { l.push(m); t.push(f.twins[i][j]); } else opened = true;
        });
        // The outline's place is kept even empty — every reader asks for loop 0 — and a hole with nothing left is no loop.
        if (l.length || i === 0) { loops.push(l); twins.push(t); }
      });
      const { name, ...draft } = f;
      const member = stays(f.member) ? f.member : loops.flat().map(memberName)[0] ?? f.member;
      model.rewriteFeature(name, {
        ...draft, member, loops, twins, walls: f.walls.filter(stays), names: f.names.filter(stays), owns: f.owns.filter(stays),
        ...(f.aside ? { aside: f.aside.filter(stays) } : {}),
        ...(opened || f.open ? { open: true as const } : {}),
        shed: [...(f.shed ?? []).filter((n) => model.entities.has(n)), ...gone],
      });
    } else if (s) {
      s.curves = (s.curves ?? []).filter(stays);
      s.loops = (s.loops ?? []).map((l) => l.filter((m) => stays(memberName(m)) && (typeof m === "string" || (m.from === null || stays(m.from)) && (m.to === null || stays(m.to)))));
      s.names = s.names.filter(stays);
      s.owns = s.owns.filter(stays);
    }
    return record;
  });
}

/**
 * Every extrude and edge extrude whose record names something of `going`,
 * opened (`unsweep`) where it can lose it and stand. One that cannot — its
 * sketch frame going, its last pair — is left to the cascade, which takes the
 * record with the relation that is the extrude and leaves the rest.
 */
function unsweepGoing(model: Model, going: ReadonlySet<string>): void {
  if (!going.size) return;
  const records = [
    ...[...model.features.values()].filter((f) => f.kind === "extrude"),
    ...[...model.surfaces.values()].filter((s) => s.kind === "extrude" && s.size !== undefined && model.relations.get(s.size)?.op === "extrusion"),
  ];
  for (const f of records) {
    const hit = f.names.filter((n) => going.has(n));
    if (!hit.length || !canUnsweep(model, f.name, going)) continue;
    // An edge extrude with no curve left sweeps nothing: the cascade's.
    if (!("walls" in f) && !(f.curves ?? []).some((c) => !going.has(c))) continue;
    unsweep(model, f.name, hit);
  }
}

/**
 * `delOne` once any hole it fills is filled and any extrude it opens is
 * open: the inward rule, for records, relations and entities — `extra` more
 * entities going in the same deletion (a linked profile's partners).
 *
 * **A record asked for takes the relation that is the feature and no
 * entity** (docs/plans/linked-profiles.md, the register's item 4: *features
 * relate, they do not own*). The owner: *"i don't like the idea of anything
 * being 'consumed' as this implies unidirectional hierarchy"*, and of
 * deleting an extrude leaving both profiles and the chords as plain geometry:
 * *"Yes."* So `del("e1")` removes the record, its `extrusion` (the link: the
 * twins made across it are ordinary relations from then on, each profile
 * keeping its own) and the relations that read the record (`e1_perp`, a
 * dimension to one of its faces) — and the lid, the walls and every point
 * stay, as deleting a `sym` leaves both halves. A revolve leaves its end
 * face, a fillet or a surface nothing but what it was made on.
 */
function cascade(model: Model, name: string, extra: readonly string[] = []): string[] {
  const feature = model.features.get(name) ?? model.blends.get(name) ?? model.surfaces.get(name);
  const seeds = feature ? [] : [...new Set([...(model.entities.has(name) ? [name] : []), ...extra])];
  const own = feature ? dimensionOf(feature) : undefined;
  const asked = new Set(feature ? (own !== undefined && model.relations.has(own) ? [own] : []) : model.relations.has(name) ? [name] : []);

  const doomed = entityClosure(model, seeds);
  // Every relation that names anything on the way out, plus the relations
  // asked for. "Names" goes through `referentsOf`, so a frame referenced only by
  // an axis (`par("l1","f.x")`) still takes that relation with it, and so
  // does a face's `"p1.p2.p3"` any of its three points — see
  // `Model.relationsNaming`.
  //
  // **A relation among many loses a member and stays** (among.ts,
  // docs/plans/review-relations.md): `par("l1", "l2", "l3", "l4")` with `l1`
  // on its way out is `par("l2", "l3", "l4")` afterwards, under its name —
  // whichever member it was, so the first one picked is no more load-bearing
  // than the last. Down to two; with one left it goes like any other. Its
  // twin on a linked profile loses the partner member in the same deletion
  // (`linkedClosure` dooms both), by the same rule, and so is its twin still.
  const shrinking = new Map<string, string[]>();
  const relations: string[] = [];
  for (const r of model.relations.values()) {
    if (!asked.has(r.name) && !r.args.some((a) => referentsOf(a).some((n) => doomed.has(n)))) continue;
    const leaving = asked.has(r.name) ? null : shrinkFor(model, r, doomed);
    if (leaving) shrinking.set(r.name, leaving);
    else relations.push(r.name);
  }
  // **A twin is its partner's to keep** (twins.ts). Where the relation it is
  // the twin of stays — shrunk here, or untouched — the twin is neither
  // shrunk nor deleted on its own account: it is forgotten, and the pass that
  // follows the partner's `leave` makes it again from what the partner then
  // says. So no `leave` is journalled for a twin, as no entry is for its
  // making, and a replay — which makes the twin again after the partner's
  // `leave`, before this deletion's entities go — reads the same. One a
  // person made that was adopted as a twin is their relation, and is treated
  // as any other.
  const stale: string[] = [];
  for (const r of model.relations.values()) {
    if (!r.twin || r.twin.adopted || asked.has(r.name)) continue;
    if (!shrinking.has(r.name) && !relations.includes(r.name)) continue;
    if (relations.includes(r.twin.of) || !model.relations.has(r.twin.of)) continue; // the pair goes as one
    shrinking.delete(r.name);
    if (relations.includes(r.name)) relations.splice(relations.indexOf(r.name), 1);
    stale.push(r.name);
  }
  // Every record naming an **entity** on the way out — the inward rule — plus
  // the record asked for. Not a relation: one a record names going leaves the
  // record, unbuilt and saying why (`Model.deleteRelation`).
  const features = [...model.features.values(), ...model.blends.values()]
    .filter((f) => f.name === name || f.names.some((n) => doomed.has(n)))
    .map((f) => f.name);
  // Surfaces naming anything on the way out — a curve swept, a feature a face
  // was taken from, a surface trimmed by or knitted — and the records changing
  // those, transitively.
  const gone = new Set([...doomed, ...features]);
  for (let grew = true; grew;) {
    grew = false;
    for (const sf of model.surfaces.values()) {
      if (gone.has(sf.name)) continue;
      if (sf.name === name || sf.names.some((n) => gone.has(n)) || (sf.into !== undefined && gone.has(sf.into))) {
        gone.add(sf.name);
        features.push(sf.name);
        // Its own size goes with it — a value nothing else reads — but not an
        // edge extrude's extrusion, which still holds the copies to their curves.
        for (const d of sf.owns) {
          if (model.relations.has(d) && model.relationOf(d).op !== "extrusion" && !relations.includes(d)) relations.push(d);
        }
        grew = true;
      }
    }
  }
  // A record that goes because something it stood on went — not asked for —
  // leaves its dimension, as it always did: the two profiles are still one
  // translated pair, still linked, with nothing making a body of them.

  // A relation naming a going record's face or edge — `fdist("e1.lid", …)`,
  // `measure("length", "e1.lid|e1.m0")` (docs/plans/smart-dimension.md) —
  // goes with the record: the name reads the record (`referentOf` is "e1"),
  // and a record gone leaves it reading nothing. First, a point held on one
  // of its flat faces is re-held on the geometry that remains (`reholdFaces`).
  const records = new Set(features);
  reholdFaces(model, records);
  for (const r of model.relations.values()) {
    if (relations.includes(r.name)) continue;
    if (r.args.some((a) => typeof a === "string" && a.split("|").some((part) => records.has(referentOf(part) ?? "")))) relations.push(r.name);
  }

  const removed: string[] = [];
  // A relation holding an extrude's end that is going with what it names —
  // the far vertex deleted — while its extrude stays: the extrude is blind
  // where it stood, journalled ahead of the deletion (`releaseEnd`).
  for (const r of relations) {
    const g = model.relations.has(r) ? extrudeOfEnd(model, r) : null;
    if (!g || features.includes(g.name)) continue;
    releaseEnd(model, g);
    removed.push(r);
  }
  // Records first, since they name relations and entities alike and the
  // primitives refuse while one does; then relations, since an entity cannot go
  // while something still constrains it.
  for (const f of features) {
    model.deleteFeature(f);
    removed.push(f);
  }
  for (const r of relations) {
    // A linked pair goes as one (`Model.deleteRelation`): the twin may be gone already.
    if (!model.relations.has(r)) continue;
    const pair = model.linkedRelations(r);
    model.deleteRelation(r);
    removed.push(...pair);
  }
  // The members going leave the relations that stay — journalled as a `leave`
  // each, ahead of the deletions, so a replay leaves them the same way. A
  // twin of one is forgotten first and made again by the pass that follows
  // its partner's `leave` (see `stale`).
  for (const t of stale) if (model.relations.has(t)) model.forgetRelation(t);
  for (const [r, leaving] of shrinking) if (model.relations.has(r)) leaveFor(model, r, leaving);
  // Then entities, dependents before the things they depend on. A pass at a
  // time rather than a hand-written order, so this stays right if an entity
  // kind that references another entity is ever added.
  const left = new Set(doomed);
  while (left.size) {
    const ready = [...left].filter((n) => model.dependents(n).length === 0);
    if (!ready.length) throw new Error(`cannot untangle the references around "${name}"`);
    for (const n of ready) {
      model.deleteEntity(n);
      removed.push(n);
      left.delete(n);
    }
  }
  return removed;
}

/**
 * The entities that cannot outlive `names`: themselves, whatever references
 * them, whatever references those, and so on. Several at once because a
 * feature's deletion starts from everything it made. In creation order, so the answer — and
 * therefore the journal a replay reads — does not depend on Set iteration
 * order of a worklist.
 *
 * Note the asymmetry that makes the cascade Onshape's rather than merely
 * transitive: it follows *references inward* (who needs me) and never outward
 * (what do I need). Deleting a line therefore reaches nothing, while deleting
 * one of its endpoints reaches the line.
 */
function entityClosure(model: Model, names: string[]): Set<string> {
  const found = new Set<string>();
  const queue = [...names];
  while (queue.length) {
    const n = queue.shift()!;
    if (found.has(n)) continue;
    found.add(n);
    for (const d of model.dependents(n)) queue.push(d.name);
  }
  const ordered = new Set<string>();
  for (const e of model.entities.values() as Iterable<Entity>) if (found.has(e.name)) ordered.add(e.name);
  return ordered;
}

// --- linked profiles: the upkeep an operation needs --------------------------

/**
 * Before a regeneration deletes what has left a profile's expansion: the
 * relations naming it are **unpaired first**, so the cascade that takes them
 * takes them alone. A twin (made for the link) is forgotten — its partner on
 * the profile that stayed is twinned afresh, onto the piece made in its
 * place, by the pass that follows the operation. A relation a person put on
 * the piece going, whose twin is on what stays, is forgotten too and its twin
 * left an ordinary relation: the statement survives on the profile that
 * still has something to say it of, and is twinned back across.
 */
function releaseTwins(model: Model, leaving: ReadonlySet<string>): void {
  if (!leaving.size) return;
  const names = (r: { args: unknown[] }) => r.args.some((a) => referentsOf(a).some((n) => leaving.has(n)));
  for (const r of [...model.relations.values()]) {
    if (!model.relations.has(r.name) || !names(r)) continue;
    if (r.twin) {
      if (r.twin.adopted) model.setTwin(r.name, null);
      else model.forgetRelation(r.name);
    } else if ([...model.relations.values()].some((d) => d.twin?.of === r.name && !names(d))) {
      model.forgetRelation(r.name);
    }
  }
}

/** Three of `points` that span a plane as they stand — the three making the largest triangle — or null. */
function spanning(model: Model, points: readonly string[]): [string, string, string] | null {
  let best: [string, string, string] | null = null, area = 1e-9;
  for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) for (let k = j + 1; k < points.length; k++) {
    const [a, b, c] = [points[i], points[j], points[k]].map((p) => lift3(model.coords(p)));
    const n = cross3(sub3(b, a), sub3(c, a));
    const size = Math.hypot(...n);
    if (size > area) { area = size; best = [points[i], points[j], points[k]]; }
  }
  return best;
}

/**
 * **A point held on a flat face of a record that is going is re-held on the
 * geometry that remains** (docs/plans/linked-profiles.md, item 4: a relation
 * that named a feature's face goes with the feature only where the face
 * itself is gone). `onplane(p, "e1.lid")` reads the record; the lid's points
 * stay when the extrude is deleted, and the lid's plane is theirs — so the
 * relation becomes `coplanar(p, a, b, c)` over three of them (a wall: its
 * line's two ends and one's partner), **under its own name**, both ways as it
 * was. Journalled as `rehold`, ahead of the deletion. A round wall has no
 * three points that are its surface, and a face dimension (`fdist`) has no
 * relation between entities that says the same: those go with the record.
 */
function reholdFaces(model: Model, records: ReadonlySet<string>): void {
  if (!records.size) return;
  for (const r of [...model.relations.values()]) {
    if (r.op !== "onPlane" || typeof r.args[1] !== "string") continue;
    const face = parseFaceName(r.args[1]);
    if (!face || !records.has(face.feature)) continue;
    const s = faceSource(model, r.args[1]);
    let points: string[] = [];
    if (s?.kind === "cap") points = capPoints(model, s.feature, s.which);
    else if (s?.kind === "wall" && s.shape === "plane" && s.whole) {
      const refs = model.line(s.entity).refs;
      const link = linksOf(model).find((l) => l.record === face.feature);
      const across = link?.fwd.get(refs[0]) ?? link?.fwd.get(refs[1]);
      points = across === undefined ? [] : [...refs, across];
    }
    const three = spanning(model, points.filter((p) => model.entities.get(p)?.kind === "point" && p !== r.args[0]));
    if (three) rehold(model, r.name, three);
  }
}

/**
 * Re-holds a point's `onplane` as `coplanar` over three points —
 * `rehold("r7", ["p5", "p6", "p7"])` — in place, under its name. What a
 * deletion journals ahead of itself for a point held on a face of the record
 * going (`reholdFaces`), with the three resolved; never typed.
 */
export function rehold(model: Model, relation: string, points: unknown): string {
  const r = model.relationOf(relation);
  const ok = Array.isArray(points) && points.length === 3 && points.every((p) => typeof p === "string" && model.entities.get(p)?.kind === "point");
  if (r.op !== "onPlane" || !ok) throw new Error("rehold moves a point's onplane onto three points — what a deletion journals for a face going");
  const [a, b, c] = points as string[];
  const p = r.args[0] as string;
  return model.asOperation("rehold", [relation, [a, b, c]], () => {
    model.rebuildRelation(relation, "coplanar", [p, a, b, c], () => void coplanar(model, p, a, b, c));
    return relation;
  });
}

/** A profile member's two ends, as a chain is walked by — a crossing's null among them — or null for one closed on itself. */
function chainEnds(model: Model, m: ProfileMember): [string | null, string | null] | null {
  if (typeof m !== "string") return [m.from, m.to];
  const e = model.entities.get(m);
  if (!e) return null;
  if (e.kind === "line") return [e.refs[0], e.refs[1]];
  if (e.kind === "arc") return [e.start, e.end];
  if (e.kind === "spline" && !e.closed) return [e.points[0], e.points[e.points.length - 1]];
  const ends = entityKind(e.kind)?.ends?.(e);
  return ends ? [ends[0], ends[1]] : null;
}

/**
 * **An open extrude takes back an edge drawn again, and closes**
 * (docs/plans/linked-profiles.md): *"Closing the loop again (drawing the
 * missing line on either profile, which twins at once) makes it a solid
 * again."* For each open extrude:
 *
 * - a line (not construction) between two points of one of its profiles that
 *   is no part of it yet **joins it**, with its partner on the other profile —
 *   the line already there between the partner points, or one made now. So a
 *   line drawn on the lid is drawn on the base in the same step, and the
 *   other way;
 * - then, if what the profile has walks closed again by its joins — every
 *   member in a loop — the feature is rebuilt on it (`rebuildFeature`: the
 *   walls and twins that stand kept, by name) and is a solid once more.
 *
 * Decided by names and joins, never positions, and run where the twins are
 * (the model's follower): after a relation or an outermost operation, and
 * after an entity is made — so a replay closes it at the same step, under the
 * same names, with no entry of its own. A profile that forks (two edges
 * leaving one corner) is not closed until one of them goes. Lines only: an
 * arc drawn back needs its centre's partner, which a regeneration makes
 * (`regen`), not this.
 */
export function relinkOpen(model: Model): boolean {
  let changed = false;
  for (const f of [...model.features.values()]) {
    if (f.kind !== "extrude" || !f.open || !model.relations.has(f.depth)) continue;
    try {
      if (model.withoutRecording(() => relinkOne(model, f.name))) changed = true;
    } catch {
      // not closed yet: it stays open, and says so
      changed = true;
    }
  }
  return changed;
}

/** One open extrude: its new edges taken in, and closed if it walks closed. Whether anything changed. */
function relinkOne(model: Model, name: string): boolean {
  let f = model.featureOf(name, "extrude");
  const link = linksOf(model).find((l) => l.record === name);
  if (!link) return false;
  const isPoint = (n: string) => model.entities.get(n)?.kind === "point";
  // Its own already, or on its way out (`shed`): neither is an edge drawn again.
  const mine = new Set([...f.loops.flat().map(memberName), ...f.twins.flat(), ...f.walls, ...(f.shed ?? [])]);
  const added: [string, string][] = [];
  // A profile's points by their joined class: the line tool joins a new line's
  // ends to the corners it snapped to by `coin`, so its ends are *joined to*
  // two profile points rather than being them.
  const joins = joinClasses(model);
  const at = (way: ReadonlyMap<string, string>) => {
    const out = new Map<number | string, string>();
    for (const p of way.keys()) if (isPoint(p) && !out.has(classKey(joins, p))) out.set(classKey(joins, p), p);
    return out;
  };
  const [onBase, onLid] = [at(link.fwd), at(link.back)];
  for (const e of [...model.entities.values()]) {
    if (e.kind !== "line" || mine.has(e.name) || model.isConstruction(e.name)) continue;
    const [a, b] = e.refs.map((p) => classKey(joins, p));
    if (a === b) continue;
    const [side, way] = onBase.has(a) && onBase.has(b) ? [onBase, link.fwd] : onLid.has(a) && onLid.has(b) ? [onLid, link.back] : [null, null];
    if (!side || !way) continue;
    const partner = way.get(e.name) ?? model.addLine(way.get(side.get(a)!)!, way.get(side.get(b)!)!).name;
    if (mine.has(partner)) continue;
    added.push(way === link.fwd ? [e.name, partner] : [partner, e.name]);
    mine.add(e.name);
    mine.add(partner);
  }
  if (added.length) {
    const { name: _, ...draft } = f;
    const loops = f.loops.map((l) => [...l]);
    const twins = f.twins.map((t) => [...t]);
    for (const [base, twin] of added) { loops[0].push(base); twins[0].push(twin); }
    f = model.rewriteFeature(name, {
      ...draft, loops, twins, names: [...new Set([...f.names, ...added.flat()])], owns: [...new Set([...f.owns, ...added.map(([, t]) => t)])],
    }) as typeof f;
  }

  // Walked by its joins: closed only when every member is in a loop.
  const classOf = joinClasses(model);
  const cls = (p: string) => classKey(classOf, p);
  const unused = new Set(f.loops.flat());
  if (!unused.size) return added.length > 0;
  const loops: ProfileMember[][] = [];
  while (unused.size) {
    const first = unused.values().next().value as ProfileMember;
    unused.delete(first);
    const ends = chainEnds(model, first);
    if (!ends) { loops.push([first]); continue; }
    const loop = [first];
    // A member running to a crossing has no joined end there to walk on from: the chain is not closed by it.
    if (ends.some((p) => p === null)) return added.length > 0;
    const home = cls(ends[0]!);
    let at = cls(ends[1]!);
    while (at !== home) {
      const next = [...unused].filter((m) => chainEnds(model, m)?.some((p) => p !== null && cls(p) === at));
      if (next.length !== 1) return added.length > 0;
      unused.delete(next[0]);
      loop.push(next[0]);
      const [x, y] = chainEnds(model, next[0])!;
      if (x === null || y === null) return added.length > 0;
      at = cls(x) === at ? cls(y) : cls(x);
    }
    loops.push(loop);
  }
  // The outline first: the loop keeping the most of what the outline was.
  const was = new Set(f.loops[0].map(memberName));
  const kept = (l: ProfileMember[]) => l.filter((m) => was.has(memberName(m))).length;
  loops.sort((a, b) => kept(b) - kept(a));
  const plan = planSweep(model, { frame: f.frame, loops });
  const member = loops[0].some((m) => memberName(m) === f.member) ? f.member : memberName(loops[0][0]);
  if (member !== f.member) {
    const { name: _, ...draft } = f;
    f = model.rewriteFeature(name, { ...draft, member }) as typeof f;
  }
  rebuildFeature(model, f, plan);
  // Its region's first face is the outline as it is again, where it named what went.
  const region = f.region === undefined ? undefined : model.regions.get(f.region);
  if (region) {
    const face = [...new Set(loops[0].map(memberName))];
    const first = region.steps[0];
    if (!model.entities.has(first.member) || first.face.some((m) => !model.entities.has(memberName(m)))) {
      first.member = face.includes(first.member) ? first.member : face[0];
      first.face = face;
    }
  }
  return true;
}

// Closing first — it makes a line's partner — then the twins, which read it.
followWith(relinkOpen);

// ---- shell (docs/plans/shell.md) ------------------------------------------------------
//
// `shell("e1", 2, ["e1.lid"])`: a body hollowed inward to a wall 2 thick, the
// lid left open — a tray; with no faces, a closed hollow. **An operation,
// because it makes structure**: a record in the model's registry of the
// chain's modifiers (`ShellFeature`, beside the fillets) and the dimension
// that holds its wall. It makes no entity and no equation of shape — the
// hollow body is the solid kernel's (src/solids/evaluate.ts), derived from
// the chain every rebuild — so it cannot over- or under-constrain anything,
// and the one way it could leave the model malformed (a record naming a face
// no name could be) is refused here. The owner: *nothing is consumed* — the
// body's features stay what they were, and deleting the shell leaves the
// solid as it was.
//
// **Faces are written names, checked for shape and never for presence**,
// as a blend's edges are: a cap `e1.lid`, a wall by the line it is swept
// from `e1:l2` (a wall given by its place, `e1.m3` — the kernel's tag a pick
// carries — becomes the wall of the line now there, `faceRef`), a face only
// the kernel knows (`e3.f0`). Whether the body has it is the kernel's to say,
// and asynchronously: a face no longer there is said in the log and left out
// (bodies.ts), and a shell none of whose faces is left is refused there.

/** A face's written name, or null: no `|` (that is an edge), a dot or a colon after the feature (a cap, a wall, a kernel face). */
const FACE_SHAPE = /^e\d+(\.[A-Za-z]\w*'?|:[^.:|\s]+)$/;

function checkOpen(op: string, open: unknown): string[] {
  if (open === undefined) return [];
  if (!Array.isArray(open)) throw new Error(`${op} takes the faces to leave open as a list, like ["e1.lid"] — or none, for a closed hollow`);
  const out: string[] = [];
  for (const f of open) {
    if (typeof f !== "string" || !FACE_SHAPE.test(f)) {
      throw new Error(`${op}: ${JSON.stringify(f) ?? String(f)} is not a face's name — a face is e1.lid, e1.base, or e1:l2 for the wall swept from l2`);
    }
    if (!out.includes(f)) out.push(f);
  }
  return out;
}

/** The body a feature is part of, for a shell to hollow: refused, in words, for anything else. */
function bodyToShell(model: Model, op: string, feature: unknown): string {
  if (model.dim !== 3) throw new Error(`${op} hollows a solid, and a ${model.dim}D model has no solid`);
  if (typeof feature !== "string" || !(model.features.has(feature) || model.blends.has(feature))) {
    throw new Error(`${op} takes the body first — a feature of it, as ls() lists them (e1, e2, …) — got ${JSON.stringify(feature) ?? String(feature)}`);
  }
  const body = bodyNameOf(model, feature);
  if (body === null) throw new Error(`"${feature}" is in no body now — it was left out of its own`);
  return body;
}

/**
 * Hollows a body: `shell("e1", 2, ["e1.lid"])` — a feature (`e3`) after
 * everything the body was made of so far, its wall a dimension
 * (`set("d4.value", 3)`), the faces named left open; none, a closed hollow.
 * Returns the feature's name.
 */
export function shell(model: Model, feature: string, thickness: number, open?: string[]): string {
  const body = bodyToShell(model, "shell", feature);
  const faces = checkOpen("shell", open).map((f) => faceRef(model, f));
  return model.asOperation("shell", [feature, thickness, faces], () => {
    const d = shellThickness(model, thickness);
    return model.addBlend<ShellFeature>({ kind: "shell", into: body, open: faces, size: d, names: [d], owns: [d] }).name;
  });
}

/**
 * A shell's open faces, replaced: `setOpen("e3", ["e1.lid", "e1:l2"])` — what
 * the shell dialog's ✓ types when faces were picked in or out. In place, under
 * the same name, so the thickness and every reference to `e3` stay.
 */
export function setOpen(model: Model, feature: string, open: string[]): string {
  if (typeof feature !== "string" || !model.blends.has(feature) || !isShellFeature(model.blends.get(feature)!)) {
    throw new Error(`setOpen takes a shell first, got ${JSON.stringify(feature) ?? String(feature)}`);
  }
  const was = model.shellOf(feature);
  const faces = checkOpen("setOpen", open).map((f) => faceRef(model, f));
  return model.asOperation("setOpen", [feature, faces], () => {
    model.rewriteBlend<ShellFeature>(feature, { kind: "shell", into: was.into, open: faces, size: was.size, names: was.names, owns: was.owns });
    return feature;
  });
}

/** A modifier's one number — a blend's size, a shell's wall — as its dimension holds it now. */
export function modifierSize(model: Model, f: ModifierFeature): number {
  const v = model.relations.get(f.size)?.args[0];
  return typeof v === "number" ? v : NaN;
}

/**
 * **The kernel's names, this build, of a shell's open face** — what the
 * program and the tool's preview hand the kernel for a written name
 * (docs/plans/shell.md). A cap is itself; a wall by its line is every place
 * the line bounds the profile in (`faceKernelNames`); and a wall whose line a
 * profile fillet set aside is the wall of the shorter line standing in for it
 * (`standsFor`, docs/plans/fillets-one-thing.md) — the same plane, trimmed, so
 * the face a person opened stays the open one when its corner is rounded. A
 * name that resolves to no place now (a line that left the profile) goes as
 * it is, so the kernel says it is missing and the log names it.
 */
export function openFaceNames(model: Model, written: string): string[] {
  const p = parseFaceName(written);
  const face = p?.entity !== undefined ? wallName(p.feature, standsFor(model, p.entity)) : written;
  const names = faceKernelNames(model, face);
  return names.length ? names : [written];
}

/** One line for a shell — what `ls()` prints and the organiser's menu heads: `e3  shell of e1, wall d4 = 2, open e1.lid`. */
export function describeShell(model: Model, s: ShellFeature): string {
  const v = modifierSize(model, s);
  return `${s.name}  shell of ${s.into}, wall ${s.size}${Number.isFinite(v) ? ` = ${Math.round(v * 1000) / 1000}` : ""}`
    + `, ${s.open.length ? `open ${s.open.join(" ")}` : "closed"}`;
}
