// Closed loops: which regions a drawing has, and which one a click is inside.
//
// The fifth of the pure "question about the drawing" modules, beside
// `picking.ts`, `snapping.ts`, `glyphs.ts` and `boxselect.ts`: a function of
// the model (and, for `loopAt`, a view and a pixel), with no canvas, no pointer
// and no state. It answers two questions — **what regions does this drawing
// bound?** and **which one is under this click?** — the second asked by the
// extrude, revolve and sketch tools and the context menu. A click inside a
// region with nothing armed still picks nothing (box select and the menu depend
// on empty-canvas presses), and a loop is drawn only by a tool previewing it: it
// is a *question*, not an entity. Finding loops journals nothing, claims no
// names and moves nothing.
//
// **The geometry is the solid kernel's to answer** (docs/plans/
// kernel-answers-the-plane.md; the owner: *"Surely the brep kernel … has these
// abilities built in. Why are you reinventing the wheel?"*). Where two curves
// cross, what faces a plane's curves bound, whether a point is inside a face,
// a face's area: every one is asked of SMLib (src/solids/plane.ts), the same
// kernel the solids are built with, loaded in the page. This file keeps what
// is ours — which entity is which curve, what the relations join, the names
// of things, the order loops are listed in — and the rules below about what
// counts as joined, cut and crossing. It computes no intersection, orders no
// edges round a vertex, walks no face, counts no winding and sums no area.
//
// **Joined means held, never near.** This is the module's honesty line. Two
// curve ends are joined when they are the *same point entity*, or two point
// entities a `coin` (coincident) relation holds together — directly, or through
// a chain of them. Proximity alone joins nothing: two endpoints that merely sit
// on the same spot are not joined, because nothing holds them there, and the
// next drag is free to pull them apart. A drawing made with the tools joins by
// coincidence inference (a click on a vertex makes a new point and a `coin`),
// so reading the relation registry is not optional — ignoring `coin` would make
// most real sketches undetectable.
//
// **A T is held, so it splits.** An end held *on* an edge is not proximity
// either: a relation keeps it there and the next drag cannot pull it off. So
// the edge is **cut at that point**, into the pieces either side, and the
// point's whole joined class is the vertex there — chains through `coin` count
// exactly as they do for a join. Three relations hold a point on a curve:
// `on` (`pointOnLine`) on a line, `oncircle` (`onCircle`) on an arc or circle,
// and the line form of `mid` (`midpoint(m, l)`), which holds it at the line's
// middle — what a midpoint snap infers. Each cuts only where the point lies
// *within* the edge: `on` holds a point on a line's infinite extension and
// `oncircle` on an arc's whole circle, and a point out there cuts nothing. The
// point-pair form of `mid` names two points, not an edge, and cuts nothing;
// nor does `tan`, which holds no point at all. An arc's own `arcends` are its
// ends, not cuts. Two held points of different classes on one spot of an edge
// cut it once, at the first: nothing holds them together, so the second's
// edges do not meet the first's there.
//
// **A crossing is geometry, not a join — and regions are a question asked of
// the geometry.** Nothing holds two edges where they pass through each other,
// so a crossing joins nothing: no class changes, and a profile that must keep
// it has to *materialise* it — a real point held `on` both edges, which is what
// `pt(on(_, "l1"), on(_, "l2"))` makes. Never this module: it journals nothing
// and makes nothing, and a crossing's key is a place along an edge that the
// next drag can renumber, so no feature may keep one. But the regions a
// drawing bounds are read off where its edges are now, as the region under a
// click is, and a crossing bounds regions just as Onshape says. So two
// coplanar edges that cross in both their interiors — the kernel's curve
// intersector says where, for any two curves — are cut there at a **virtual
// vertex**: a vertex that is no entity, named by the edges through it. A
// tangency is not a crossing (the kernel reports one meeting, and the
// tangents there agree), nor is an end resting on the other edge (that is a T
// if held, and nothing if not), nor two edges lying along each other (the
// kernel reports an overlap: joined to each other nowhere, the two loops
// simply overlap; in one connected piece of the drawing, the stretch they
// share is the earlier edge's and the later is cut where it parts from it).
// A crossing within tolerance of a
// held cut on either edge *is* that held point — a crossing already
// materialised is one vertex, not two — and crossings at one spot (three lines
// through a point) are one vertex.
//
// **A virtual vertex's key** is the names of the edges through it, in creation
// order, joined by `×`: `l1×l5`. When the same edges cross more than once (a
// line through a circle, two circles) the crossings are numbered along the
// first-named edge in its own direction: `c1×c2#1`, `c1×c2#2`. The model
// reserves only the dot (for `f1.x`), so `×` is a legal name character; a key
// that is already a name in the model gets a prime (′) until it is not. So a
// loop's vertex names a point entity exactly when the model has a point by
// that name, and is a crossing otherwise (`isVirtual`).
//
// **A member walks a portion of its entity.** `from` and `to` are the vertices
// it runs between and `span` the part of the entity walked, as fractions of it
// in its own direction — a line from its first point, an arc from its start, a
// circle from its frame's +x — with `span[0] < span[1]`, the second past 1 when
// a circle's portion runs across its seam. `span` is null when the member is
// the whole entity. **A member is as long as the loop lets it be**: consecutive
// pieces of one entity walked the same way are one member, so a cut that is no
// corner of the loop — a point held on an edge with nothing else there, a T
// whose stem leads nowhere, a crossing by a stray line on no cycle — is not
// listed, and a loop of whole entities reads exactly as it would if nothing had
// been cut.
//
// **A loop** is a cycle of those members in one plane, or a whole circle on its
// own. **One plane** means every line's ends, and every arc's centre and ends,
// lie in it — to `liesOn`'s tolerance, a millionth of the distance from the
// plane's origin — and every arc's *frame* agrees with it: the frame's +z
// parallel to the plane's normal (either way up), to within a sine of a
// millionth (`PARALLEL_SINE`, fillet's in-plane rule). An arc whose points
// happen to lie in a plane its frame does not is not in that plane: its frame
// says it is drawn in another, and its rim would be.
//
// **The cells are the kernel's faces.** The plane's drawing, cut at every T
// and crossing into pieces, is handed to the kernel piece by piece, each an
// edge between two vertices (`PlaneKernel.cells`): the kernel finds the sector
// each piece leaves its vertices by, splits the face it crosses and keeps every
// loop, and hands back its faces — the bounded ones are the regions the drawing
// shows: a rectangle with a line across it is two loops, a bow-tie its two
// lobes, two crossing circles two crescents and a lens. A figure-eight is two
// loops, two rectangles sharing an edge are two (the edge in both, and the
// six-edge outline in neither), and an outline with an island is two. Pieces
// on no cycle (a stray line, a bridge between two loops, a stub poking past a
// crossing) are left out first — a spur bounds nothing — and a face whose
// outer boundary visits a vertex twice (an annulus whose island touches its
// outline at a point) is read as the simple cycles it is made of. A cycle
// enclosing no area (two lines between the same two points) is no face to the
// kernel, so it is not a loop.
//
// **Holes are not classified here**; containment is reported. Every loop
// carries `parent` — the smallest coplanar loop that wholly contains it — and
// `children`, so a feature can say "a loop containing another is a face with a
// hole" without asking the geometry again. Within one connected piece of the
// drawing the kernel's own holes say it; between pieces that do not touch, a
// point inside the one is classified against the other's face.
//
// **A loop's plane** is a frame's when one lies in it (the default first, then
// the earliest): its origin and its +x, +y and +z. Failing that, the first arc
// or circle in it lends its frame's orientation, and failing that the plane's
// normal is the one whose largest component is positive and its +u runs along
// the first line. Members are listed **counter-clockwise about that normal**,
// from the earliest-made member (its earliest portion, if it has several), so
// `area` — the kernel's area of the face the members bound, read on first use
// — comes out positive.
//
// **`loopAt` is the click-inside test.** The pixel's ray meets each loop's
// plane; the hit is inside or not by the kernel's classification of the point
// against the loop's face. Among the loops hit, **the innermost wins**: a loop
// that contains another hit loop is dropped, so a click on an island picks the
// island and not the outline around it — nearest-wins could not say this,
// because coplanar loops tie on depth exactly. Of what remains the **nearest
// wins** (the plane met nearest the camera), then the smaller area, then the
// earlier loop. The one screen-space tolerance is for the degenerate case: a
// loop seen so nearly edge-on that it is less than `EDGE_ON_PX` thick on
// screen offers no inside, and is skipped.
//
// **Construction geometry is not there at all.** A line, arc or circle flagged
// construction (`Model.setConstruction`; the owner: *"construction geometry
// should be a per entity flag"*) is no edge of any loop: it bounds no region,
// a point held on it cuts nothing, and where it crosses a real edge there is no
// crossing — a construction line across a rectangle leaves one region, a
// construction circle inside it no hole. It is an ordinary entity everywhere
// else (solved, picked, snapped to); only this question leaves it out.
//
// **The drawing is handed over at one size.** The kernel's tolerances are
// fixed numbers of model units (a hundred-thousandth for its topology), so the
// plane's drawing is scaled to a hundred units across before it is handed
// over and the answers scaled back — the tolerance is then a fraction of the
// drawing, as it must be for a drawing that may be millimetres or metres
// across. Two meetings closer than `MEET` of the drawing are one; a crossing
// within that of an end is a touch at the end.
//
// Loops live in a 2D or a 3D model; anything else has no planes to put them in.

import { ORIGIN, entityKind, isClosedEntity, spanOf, type Entity, type Model } from "./model.ts";
import { arcPoint, arcSegments, eccentricAnomaly, frameReach, type ArcFrame } from "./arcgeom.ts";
import { curveFrame, curvePath, curvePlaneOf, framePlaneAxes, hasCurvePath, type CurvePath } from "./curveplane.ts";
import { domain, nurbsOf, pointAt as pathPoint, sampleParams, subCurve, type BSpline } from "./bspline.ts";
import { frameBasis } from "./relations/refs.ts";
import { depth, liesOn, screenToPlane, viewAxes, worldToScreen, type Plane, type View } from "./view.ts";
import { cross3, dot3, lift3, sub3, unit3 } from "./vec3.ts";
import { planeKernel, type Loaded, type LoopFace, type Piece as KernelPiece, type PieceUse } from "./solids/plane.ts";
import { KernelError, type Member, type V2 } from "./solids/kernel.ts";
import { conicMember } from "./solids/profile.ts";

/** The plane a loop lies in. `u × v = normal`, all unit length, three coordinates each. */
export interface LoopPlane {
  origin: number[];
  u: number[];
  v: number[];
  /** The side the loop's members run counter-clockwise about. */
  normal: number[];
  /** The frame whose plane this is, if one is — see the top of the file. */
  frame: string | null;
}

/** One line, arc or circle of a loop — or the part of one the loop runs along — as the loop walks it. */
export interface LoopMember {
  name: string;
  /**
   * Walked against its own direction: a line from its second point to its
   * first, an arc from its end to its start, a circle clockwise about its own
   * frame's +z.
   */
  reversed: boolean;
  /**
   * The vertices this member is walked from and to: a point entity's name, or
   * a crossing's key (`l1×l2` — see the top of the file and `isVirtual`).
   * Null for a whole circle.
   */
  from: string | null;
  to: string | null;
  /**
   * The part of the entity walked, as fractions of it in its own direction
   * (`span[0] < span[1]`; past 1 across a circle's seam), whichever way it is
   * walked — or null for the whole entity.
   */
  span: [number, number] | null;
}

export interface Loop {
  /** Counter-clockwise about `plane.normal`, starting from the earliest-made member. */
  members: LoopMember[];
  plane: LoopPlane;
  /**
   * The area the members bound, about `plane.normal` — positive as listed. The
   * kernel's, to a part in a million million, read on first use (`makeLoop`):
   * an integration the kernel does once per loop, not once per frame — so a
   * tolerance is never scaled by it; that is what `extent` is for.
   */
  area: number;
  /** The span of what bounds the loop — its box's diagonal — for a tolerance to be a fraction of. Cheap. */
  extent: number;
  /**
   * The smallest coplanar loop that wholly contains this one, as an index into
   * the array `findLoops` returned, or null. Touching at a point still counts
   * as contained; sharing an edge never can (two faces sharing an edge are
   * side by side).
   */
  parent: number | null;
  /** The loops whose `parent` this is. */
  children: number[];
}

/** Two normals agree when the sine between them is at most this — fillet's `IN_PLANE_SINE`. */
export const PARALLEL_SINE = 1e-6;

/** A loop less than this many pixels thick on screen is edge-on, and has no inside to click. */
export const EDGE_ON_PX = 1;

/**
 * The drawing is handed to the kernel this many units across (its box's
 * diagonal), whatever its size in the model: the kernel's topology holds two
 * points a hundred-thousandth of a unit apart to be one, which is then a
 * ten-millionth of the drawing.
 */
const KERNEL_SIZE = 100;

/**
 * Two meetings closer than this fraction of the drawing are a touch, not a
 * crossing (`Loaded.crossings`: a circle over a line by a billionth of the
 * drawing touches it, by a thousandth it crosses twice), a crossing this
 * near an end is a touch at that end, and two cuts this close on one edge
 * are one cut — a hundred-thousandth.
 */
const MEET = 1e-5;

/** The relative accuracy the kernel's area is asked to — a part in a million million, the most it gives. */
const AREA_ACCURACY = 1e-12;

/** What joins a crossing key's edge names. */
const CROSSING = "×";

const TAU = Math.PI * 2;
const mod = (x: number, m: number): number => ((x % m) + m) % m;
const dist2 = (a: V2, b: V2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * Whether a loop vertex is a crossing rather than a point entity — see the top
 * of the file for why the two can never be confused.
 */
export function isVirtual(model: Model, vertex: string): boolean {
  return model.entities.get(vertex)?.kind !== "point";
}

/** Whether a member is only part of its entity, or runs to or from a crossing. */
export function isPortion(model: Model, m: LoopMember): boolean {
  return m.span !== null || (m.from !== null && isVirtual(model, m.from)) || (m.to !== null && isVirtual(model, m.to));
}

/**
 * A member as `loops()` prints it: its name, and for a portion the vertices it
 * runs between **in the entity's own direction** — `l3[l3×l5→p4]`, whichever
 * way the loop walks it. Own direction because two vertices on a circle bound
 * two arcs of it, and only the direction says which: the crescents either side
 * of a lens both run along a circle between the same two crossings. So the
 * label names one part of one entity, and is also what a region is compared
 * by between two hovers (`regionKey`).
 */
export function memberLabel(m: LoopMember): string {
  if (m.span === null) return m.name;
  const [a, b] = m.reversed ? [m.to, m.from] : [m.from, m.to];
  return `${m.name}[${a}→${b}]`;
}

// --- the edges, and what joins them ------------------------------------------

/** A line or arc that can be part of a loop: its two ends, and which joined class each is in. */
interface Edge {
  name: string;
  /** `path`: a declared curve laid out by an exact B-spline (curveplane.ts's `curvePath`), open, with two ends. */
  kind: "line" | "arc" | "path";
  /** Creation order — what "earliest" means everywhere below. */
  order: number;
  /** Point names in the entity's own direction: a line's refs, an arc's start and end. */
  ends: [string, string];
  /** Each end's joined class. Never equal: an edge whose own ends are joined encloses nothing. */
  at: [number, number];
}

interface CircleRef {
  name: string;
  order: number;
}

/**
 * Every point's joined class — the honesty line, in code. Points are classed
 * together only by `coin` relations (a union over the registry), never by
 * where they are. Classes are numbered in the order their first point was
 * made, so everything downstream is deterministic.
 *
 * Exported for `extrude`, which gives each joined class one twin on the lid —
 * so the lid's corners are joined exactly where the profile's were, by the
 * same definition, and the top cap is itself a loop. It reads relations, never
 * positions, which is also what lets a replay ask it before anything is solved.
 */
export function joinClasses(model: Model): Map<string, number> {
  const up = new Map<string, string>();
  const find = (p: string): string => {
    let r = p;
    while (up.has(r)) r = up.get(r)!;
    // Path compression, so a long coin chain is not walked twice.
    let q = p;
    while (up.has(q)) { const next = up.get(q)!; if (next !== r) up.set(q, r); q = next; }
    return r;
  };
  const isPoint = (a: unknown): a is string => typeof a === "string" && model.entities.get(a)?.kind === "point";
  for (const rel of model.relations.values()) {
    if (rel.op !== "coincident") continue;
    // Two points, or one relation among many (relations/among.ts): all one class.
    const [a, ...rest] = rel.args;
    if (!isPoint(a)) continue;
    for (const b of rest) {
      if (!isPoint(b)) continue;
      const [ra, rb] = [find(a), find(b)];
      if (ra !== rb) up.set(rb, ra);
    }
  }
  const ids = new Map<string, number>();
  const classOf = new Map<string, number>();
  for (const e of model.entities.values()) {
    if (e.kind !== "point") continue;
    const root = find(e.name);
    if (!ids.has(root)) ids.set(root, ids.size);
    classOf.set(e.name, ids.get(root)!);
  }
  return classOf;
}

/** The lines and arcs that could be part of a loop, and the circles that are one each. */
function collect(model: Model, classOf: Map<string, number>, only?: ReadonlySet<string>): { edges: Edge[]; circles: CircleRef[] } {
  const edges: Edge[] = [];
  const circles: CircleRef[] = [];
  let order = 0;
  for (const e of model.entities.values()) {
    order++;
    if (only && !only.has(e.name)) continue;
    // Construction geometry is left out here, at the one door every edge
    // comes in by, so it bounds nothing, cuts nothing and crosses nothing —
    // and every consumer of regions follows without being told.
    if (model.isConstruction(e.name)) continue;
    if (e.kind === "line") {
      const at: [number, number] = [classOf.get(e.refs[0])!, classOf.get(e.refs[1])!];
      if (at[0] !== at[1]) edges.push({ name: e.name, kind: "line", order, ends: [e.refs[0], e.refs[1]], at });
    } else if (e.kind === "arc") {
      // An arc that draws nothing — an end on its centre, or no sweep at all
      // (see `arcFrame`) — bounds nothing either.
      const f = curveFrame(model, e);
      const at: [number, number] = [classOf.get(e.start)!, classOf.get(e.end)!];
      if (f && f.sweep > 1e-12 && f.r > 0 && at[0] !== at[1]) {
        edges.push({ name: e.name, kind: "arc", order, ends: [e.start, e.end], at });
      }
    } else if (e.kind === "circle") {
      if (model.radius(e.name) > 0) circles.push({ name: e.name, order });
    } else {
      // A declared closed curve (model.ts's `EntityKindSpec`) is a closed
      // member like a circle: a loop on its own, cut by what is held on it or
      // crosses it — when it bounds anything as it stands, and is laid out by a
      // frame or an exact B-spline (curveplane.ts) the kernel can take. A
      // declared open one with a B-spline is an edge between its two ends.
      const k = entityKind(e.kind);
      if (!k?.curve || !(k.bounds?.(model, e.name) ?? true)) continue;
      const laid = curveFrame(model, e) !== null || curvePath(model, e) !== null;
      if (isClosedEntity(e)) {
        if (laid) circles.push({ name: e.name, order });
      } else if (hasCurvePath(e.kind) && laid) {
        const ends = k.ends?.(e);
        if (!ends) continue;
        const at: [number, number] = [classOf.get(ends[0])!, classOf.get(ends[1])!];
        if (at[0] !== at[1]) edges.push({ name: e.name, kind: "path", order, ends: [ends[0], ends[1]], at });
      } else if (laid) {
        // A declared open curve laid out by a frame — an elliptical arc
        // (docs/plans/trim-everything.md) — is an edge between its two ends,
        // handed over as an arc is, when it sweeps anything.
        const ends = k.ends?.(e);
        const f = curveFrame(model, e);
        if (!ends || !f || !(f.sweep > 1e-12)) continue;
        const at: [number, number] = [classOf.get(ends[0])!, classOf.get(ends[1])!];
        if (at[0] !== at[1]) edges.push({ name: e.name, kind: "arc", order, ends: [ends[0], ends[1]], at });
      }
    }
  }
  return { edges, circles };
}

// --- planes -------------------------------------------------------------------

/** A plane through `origin` with unit normal `n`, as `view.ts`'s Plane, for `liesOn`. */
function planeThrough(origin: number[], n: number[]): Plane {
  // Any in-plane pair will do for `liesOn`; take the kernel axis least along n.
  const axis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].reduce((best, a) =>
    Math.abs(dot3(a, n)) < Math.abs(dot3(best, n)) ? a : best);
  const along = dot3(axis, n);
  const u = unit3([axis[0] - along * n[0], axis[1] - along * n[1], axis[2] - along * n[2]])!;
  return { origin, u, v: cross3(n, u) };
}

/** Whether two unit directions agree, either way up, to `PARALLEL_SINE`. */
export function parallel(a: number[], b: number[]): boolean {
  return Math.hypot(...cross3(a, b)) <= PARALLEL_SINE;
}

interface Group {
  normal: number[];
  plane: Plane;
}

/**
 * Every plane a loop could lie in: each arc's and circle's own (its frame's
 * orientation through its centre), and the plane of every pair of lines that
 * meet at a joined vertex and are not parallel — a closed polygon with any area
 * has at least one such corner — or that are coplanar and whose boxes overlap
 * (three lines crossing one another bound a triangle with no joined corner at
 * all; whether a pair really crosses is the kernel's question, asked once the
 * plane is in hand). Coplanar candidates are one plane.
 */
function candidatePlanes(model: Model, edges: Edge[], circles: CircleRef[]): Group[] {
  const groups: Group[] = [];
  const add = (origin: number[], n: number[]) => {
    for (const g of groups) if (parallel(g.normal, n) && liesOn(g.plane, origin)) return;
    groups.push({ normal: n, plane: planeThrough(origin, n) });
  };
  // A curve laid out by a B-spline offers the plane its control points span,
  // when they span one (a straight one does not, and takes the plane of what
  // it joins).
  const pathPlane = (name: string) => {
    const path = curvePath(model, model.entities.get(name)!);
    const n = path ? polygonNormal(path.curve.ctrl) : null;
    if (path && n) add(path.curve.ctrl[0], n);
  };
  for (const c of circles) {
    if (hasCurvePath(model.entities.get(c.name)!.kind)) { pathPlane(c.name); continue; }
    add(lift3(model.coords(model.oriented(c.name).center)), curvePlaneOf(model, c.name).n);
  }
  for (const e of edges) {
    if (e.kind === "arc") add(lift3(model.coords(model.oriented(e.name).center)), curvePlaneOf(model, e.name).n);
    if (e.kind === "path") pathPlane(e.name);
  }
  const incident = new Map<number, { at: number[]; dir: number[] }[]>();
  for (const e of edges) {
    if (e.kind !== "line") continue;
    const [a, b] = e.ends.map((p) => lift3(model.coords(p)));
    for (const [k, from, to] of [[0, a, b], [1, b, a]] as const) {
      const list = incident.get(e.at[k]) ?? [];
      list.push({ at: from, dir: sub3(to, from) });
      incident.set(e.at[k], list);
    }
  }
  for (const list of incident.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const n = cross3(list[i].dir, list[j].dir);
        const len = Math.hypot(...n);
        const scale = Math.hypot(...list[i].dir) * Math.hypot(...list[j].dir);
        if (len > PARALLEL_SINE * scale) add(list[i].at, n.map((x) => x / len));
      }
    }
  }
  // Asked on every hover move, so the pairs are swept along x and boxed, and a
  // plane is offered only for a coplanar pair whose boxes overlap.
  const segs = edges.filter((e) => e.kind === "line").map((e) => {
    const [a, b] = e.ends.map((p) => lift3(model.coords(p)));
    return { a, b, lo: a.map((x, i) => Math.min(x, b[i])), hi: a.map((x, i) => Math.max(x, b[i])) };
  });
  segs.sort((p, q) => p.lo[0] - q.lo[0]);
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length && segs[j].lo[0] <= segs[i].hi[0]; j++) {
      const [p, q] = [segs[i], segs[j]];
      if (p.lo[1] > q.hi[1] || q.lo[1] > p.hi[1] || p.lo[2] > q.hi[2] || q.lo[2] > p.hi[2]) continue;
      const u = sub3(p.b, p.a), w = sub3(q.b, q.a);
      const n = cross3(u, w);
      const len = Math.hypot(...n);
      if (!(len > PARALLEL_SINE * Math.hypot(...u) * Math.hypot(...w))) continue;
      const unit = n.map((x) => x / len);
      const plane = planeThrough(p.a, unit);
      if (liesOn(plane, q.a) && liesOn(plane, q.b)) add(p.a, unit);
    }
  }
  return groups;
}

/**
 * The unit normal of the plane a polygon's points span — Newell's sum about
 * the first, so a nearly straight run of points still gives the plane its
 * bend does — or null for points on a line.
 */
function polygonNormal(pts: number[][]): number[] | null {
  let n = [0, 0, 0];
  for (let i = 1; i + 1 < pts.length; i++) n = n.map((c, k) => c + cross3(sub3(pts[i], pts[0]), sub3(pts[i + 1], pts[0]))[k]);
  const len = Math.hypot(...n);
  const size = Math.max(...pts.map((p) => Math.hypot(...sub3(p, pts[0]))));
  return len > PARALLEL_SINE * size * size ? n.map((c) => c / len) : null;
}

/** Whether a line, arc or circle lies in a candidate plane. See the top of the file. */
function inPlane(model: Model, g: Group, name: string): boolean {
  const e = model.entities.get(name)!;
  const on = (p: string) => liesOn(g.plane, lift3(model.coords(p)));
  // A curve laid out by a B-spline: every point it runs through and every
  // control point it is solved for (the curve is in their hull).
  if (hasCurvePath(e.kind)) {
    const path = curvePath(model, e);
    return !!path && model.refsOf(e).every(on) && path.curve.ctrl.every((c) => liesOn(g.plane, c));
  }
  if (e.kind === "line") return on(e.refs[0]) && on(e.refs[1]);
  if (e.kind === "arc") return parallel(curvePlaneOf(model, name).n, g.normal) && on(e.center) && on(e.start) && on(e.end);
  if (e.kind === "circle") return parallel(curvePlaneOf(model, name).n, g.normal) && on(e.center);
  // A declared kind that carries a plane: its plane, and every point it is built of.
  if (entityKind(e.kind)?.plane) return parallel(curvePlaneOf(model, name).n, g.normal) && model.refsOf(e).every(on);
  return false;
}

/**
 * The frames to try as a plane's own, the default first and then in creation
 * order — and in 3D the origin last, so a loop drawn on the origin's plane
 * reports it (`in origin`) when no frame of the user's is there first. Not in
 * 2D, where every frame's plane is the drawing and a loop names a frame only
 * when the user made one, as it always did.
 */
function framesByPreference(model: Model): string[] {
  const all = model.frameNames().filter((f) => f !== ORIGIN);
  const d = model.defaultFrame;
  const mine = d != null && all.includes(d) ? [d, ...all.filter((f) => f !== d)] : all;
  return model.dim === 3 ? [...mine, ORIGIN] : mine;
}

/** The plane a group's loops are reported in, and measured in. See the top of the file. */
function orientPlane(model: Model, g: Group, lines: Edge[], curves: string[]): LoopPlane {
  if (model.dim === 2) {
    // Every 2D frame's plane is the drawing; the default (else the earliest)
    // names it. With none, the drawing's own x and y, as curveplane.ts reads a
    // 2D circle.
    const f = framesByPreference(model)[0];
    if (f === undefined) return { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1], frame: null };
    const { origin, ux, uy } = frameBasis(model, f)();
    return { origin: lift3(origin), u: lift3(ux), v: lift3(uy), normal: [0, 0, 1], frame: f };
  }
  for (const f of framesByPreference(model)) {
    const axes = framePlaneAxes(model, f);
    if (!axes || !parallel(axes.n, g.normal)) continue;
    const origin = lift3(frameBasis(model, f)().origin);
    if (liesOn(g.plane, origin)) return { origin, u: axes.u, v: axes.v, normal: axes.n, frame: f };
  }
  if (curves.length) {
    const { u, v, n } = curvePlaneOf(model, curves[0]);
    return { origin: lift3(model.coords(model.oriented(curves[0]).center)), u, v, normal: n, frame: null };
  }
  if (!lines.length) {
    // Curves laid out by B-splines alone, and no frame: the plane's normal the
    // way its largest component is positive, as for lines, from the plane's
    // own point, its first direction the one `spanOf` gives.
    const big = g.normal.reduce((k, x, i) => (Math.abs(x) > Math.abs(g.normal[k]) + 1e-12 ? i : k), 0);
    const normal = g.normal[big] < 0 ? g.normal.map((x) => -x) : g.normal.slice();
    const [u, v] = spanOf(normal);
    return { origin: g.plane.origin, u, v, normal, frame: null };
  }
  // Lines only, and no frame to ask: the normal whose largest component is
  // positive (+z for anything drawn level), +u along the first line.
  const big = g.normal.reduce((k, x, i) => (Math.abs(x) > Math.abs(g.normal[k]) + 1e-12 ? i : k), 0);
  const normal = g.normal[big] < 0 ? g.normal.map((x) => -x) : g.normal.slice();
  const [a, b] = lines[0].ends.map((p) => lift3(model.coords(p)));
  const d = sub3(b, a);
  const along = dot3(d, normal);
  const u = unit3([d[0] - along * normal[0], d[1] - along * normal[1], d[2] - along * normal[2]])!;
  return { origin: a, u, v: cross3(normal, u), normal, frame: null };
}

// --- the drawing in the kernel's coordinates ------------------------------------------

/**
 * A plane's drawing as the kernel sees it: the plane's (u, v) about the
 * drawing's own centre, scaled to `KERNEL_SIZE` across — see the top of the
 * file — and back.
 */
interface Sheet {
  plane: LoopPlane;
  centre: V2;
  scale: number;
  /** `MEET` of the drawing, in the kernel's units. */
  tol: number;
  local(world: number[]): V2;
  world(p: V2): number[];
}

/** World → the plane's (u, v), measured from its origin. */
function toPlane(plane: LoopPlane, world: number[]): V2 {
  const d = sub3(lift3(world), plane.origin);
  return [dot3(d, plane.u), dot3(d, plane.v)];
}

/** A sheet about the (u, v) points the drawing reaches: `KERNEL_SIZE` across its box's diagonal. */
function sheetOf(plane: LoopPlane, reach: readonly V2[]): Sheet {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of reach) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  if (!reach.length) { x0 = y0 = -1; x1 = y1 = 1; }
  const size = Math.max(Math.hypot(x1 - x0, y1 - y0), 1e-9);
  const centre: V2 = [(x0 + x1) / 2, (y0 + y1) / 2];
  const scale = KERNEL_SIZE / size;
  return {
    plane, centre, scale, tol: MEET * KERNEL_SIZE,
    local(world) { const [u, v] = toPlane(plane, world); return [(u - centre[0]) * scale, (v - centre[1]) * scale]; },
    world([x, y]) {
      const u = x / scale + centre[0], v = y / scale + centre[1];
      return [0, 1, 2].map((i) => plane.origin[i] + u * plane.u[i] + v * plane.v[i]);
    },
  };
}

/**
 * How an entity is laid out for the kernel, in its own direction: the world
 * point a fraction of the way along it (a line from its first point, an arc
 * from its start, a circle from its frame's +x, a B-spline along its
 * parameter), the fraction a world point on it is at, and the kernel curve
 * for a part of it between two fractions. The definitions are the entities'
 * own (arcgeom.ts, bspline.ts); the kernel is asked everything about them.
 */
interface Layout {
  closed: boolean;
  point(f: number): number[];
  /** The fraction a world point on it is at; absent for a B-spline, whose parameter is the kernel's to find (`Loaded.nearest`). */
  fraction?(world: number[]): number;
  /**
   * The part from `f0` to `f1` (own direction, `f1` past 1 round a closed
   * one's seam) as a kernel curve in the sheet's coordinates, and whether that
   * curve runs the other way from the entity (an arc drawn clockwise about the
   * plane's normal: the kernel's arc is counter-clockwise).
   */
  piece(sheet: Sheet, f0: number, f1: number): { member: Member; flip: boolean } | null;
  /** The (u, v) the entity reaches, for the sheet's size. */
  reach(plane: LoopPlane): V2[];
}

function layoutOf(model: Model, e: Entity): Layout | null {
  if (e.kind === "line") {
    const [a, b] = [lift3(model.coords(e.refs[0])), lift3(model.coords(e.refs[1]))];
    const d = sub3(b, a);
    const len2 = dot3(d, d);
    return {
      closed: false,
      point: (f) => a.map((x, i) => x + f * d[i]),
      fraction: (w) => (len2 > 0 ? dot3(sub3(lift3(w), a), d) / len2 : 0),
      piece: (sheet, f0, f1) => {
        const from = sheet.local(a.map((x, i) => x + f0 * d[i])), to = sheet.local(a.map((x, i) => x + f1 * d[i]));
        return dist2(from, to) > sheet.tol ? { member: { kind: "line", from, to }, flip: false } : null;
      },
      reach: (plane) => [toPlane(plane, a), toPlane(plane, b)],
    };
  }
  const path = curvePath(model, e);
  if (path) return pathLayout(path);
  const f = curveFrame(model, e);
  if (!f) return null;
  return frameLayout(f, isClosedEntity(e));
}

/** A curve laid out by a frame — a circle, an arc, a conic with a second radius or a part of one: its frame's own parameter, the angle (a conic's eccentric anomaly) from its start. */
function frameLayout(f: ArcFrame, closed: boolean): Layout {
  const sweep = closed ? TAU : f.sweep;
  const t0 = f.t0 ?? 0;
  const conic = f.rv !== undefined && f.rv !== f.r;
  return {
    closed,
    point: (fr) => arcPoint(f, fr * sweep),
    fraction: (w) => {
      // The angle from the start, into [0, 1) — a closed curve's is taken round.
      const t = mod(eccentricAnomaly(f, w) - t0, TAU);
      return closed ? t / TAU : Math.min(1, t / sweep);
    },
    piece: (sheet, f0, f1) => {
      const c = sheet.local(f.center);
      // The frame's axes as unit directions in the sheet (a similarity keeps them square and equal).
      const dir = (axis: number[]): V2 => {
        const q = sheet.local(f.center.map((x, i) => x + axis[i]));
        const [x, y] = [q[0] - c[0], q[1] - c[1]];
        const len = Math.hypot(x, y) || 1;
        return [x / len, y / len];
      };
      const [dx, dy] = dir(f.u);
      const vy = dir(f.v);
      // Which way the entity turns in the plane: its own normal's side of the plane's.
      const side = dot3(f.normal, sheet.plane.normal) < 0 ? -1 : 1;
      if (conic) {
        // The exact rational pieces of the conic between the two anomalies,
        // run the entity's own way, its axes as they land in the plane.
        const a = f.r * sheet.scale, b = f.rv! * sheet.scale;
        const member = conicMember(c, [dx, dy], vy, a, b, t0 + f0 * sweep, t0 + f1 * sweep);
        return { member, flip: false };
      }
      const r = f.r * sheet.scale;
      if (r <= sheet.tol) return null;
      // A whole turn is the kernel's own circle (an arc of 360° it refuses);
      // its direction is no one's, so only the questions asked of whole
      // curves — a box, a meeting — take it.
      if (closed && f0 === 0 && f1 === 1) return { member: { kind: "circle", centre: c, radius: r }, flip: false };
      const deg = 180 / Math.PI;
      const start = Math.atan2(dy, dx) * deg;
      // The kernel's arc runs counter-clockwise from `start` to `end`: the
      // entity's own way when its normal is the plane's, else the reverse —
      // and its angles within a turn of zero, which is all it takes: the
      // start brought into (−360, 0], the end at most a turn past it.
      let [a0, a1] = side > 0 ? [start + (t0 + f0 * sweep) * deg, start + (t0 + f1 * sweep) * deg]
        : [start - (t0 + f1 * sweep) * deg, start - (t0 + f0 * sweep) * deg];
      const turn = Math.ceil(a0 / 360) * 360;
      [a0, a1] = [a0 - turn, a1 - turn];
      return { member: { kind: "arc", centre: c, radius: r, start: a0, end: a1 }, flip: side < 0 };
    },
    reach: (plane) => {
      const c = toPlane(plane, f.center);
      const r = frameReach(f);
      return [[c[0] - r, c[1] - r], [c[0] + r, c[1] + r]];
    },
  };
}

/** A curve laid out by an exact B-spline: its own parameter, as a fraction of its range. */
function pathLayout(path: CurvePath): Layout {
  const curve = path.curve;
  const [lo, hi] = domain(curve);
  const L = hi - lo;
  return {
    closed: path.closed,
    point: (f) => pathPoint(curve, lo + mod(f, 1 + 1e-15) * L),
    piece: (sheet, f0, f1) => {
      // The part as a clamped sub-curve of the same B-spline, its control
      // points laid flat in the sheet (a B-spline's points are affine in its
      // control points, and the sheet is a similarity).
      const flat: BSpline = { ...curve, ctrl: curve.ctrl.map((c) => sheet.local(c)) };
      // Never past the seam: a wrapped span is handed over in two (`memberCurves`).
      const [a, b] = [lo + Math.min(f0, 1) * L, lo + Math.min(f1, 1) * L];
      if (!(b > a)) return null;
      const n = nurbsOf(subCurve(flat, a, b));
      return { member: { kind: "nurbs", degree: n.degree, knots: n.knots, mults: n.mults, points: n.points.map((p): [number, number, number] => [p[0], p[1], 1]) }, flip: false };
    },
    reach: (plane) => curve.ctrl.map((c) => toPlane(plane, c)),
  };
}

// --- cutting at Ts and crossings ---------------------------------------------------

/** A point a relation holds on a curve — see the top of the file for which relations those are. */
export interface Held {
  point: string;
  curve: string;
}

/**
 * Every point held on a line, arc or circle, read off the relation registry —
 * what cuts an edge at a T here, and what a feature's profile checks a
 * portion's ends against (operations.ts), so the two cannot disagree about
 * which points are on which edges.
 */
export function heldOnCurves(model: Model): Held[] {
  const out: Held[] = [];
  for (const rel of model.relations.values()) {
    const [point, curve] = rel.args;
    if (typeof point !== "string" || typeof curve !== "string") continue;
    if (model.entities.get(point)?.kind !== "point") continue;
    const kind = model.entities.get(curve)?.kind;
    // `midpoint` with two arguments is the line form; with three it names two
    // points and no edge.
    const onLine = (rel.op === "pointOnLine" || (rel.op === "midpoint" && rel.args.length === 2)) && kind === "line";
    const onRim = (rel.op === "onCircle" && (kind === "arc" || kind === "circle")) || (entityKind(kind)?.heldBy?.includes(rel.op) ?? false);
    if (onLine || onRim) out.push({ point, curve });
  }
  // A curve's own points on it (`EntityKindSpec.through`): a chord drawn
  // between two of a closed spline's points split nothing until they were
  // read here — no relation says they are on it; its definition does.
  for (const e of model.entities.values()) {
    for (const point of entityKind(e.kind)?.through?.(e) ?? []) out.push({ point, curve: e.name });
  }
  return out;
}

/** A line, arc or circle of one plane's drawing, and where it is cut. */
interface Source {
  name: string;
  /** Creation order — what "earliest" means everywhere below. */
  order: number;
  layout: Layout;
  /** Its index among the whole curves loaded into the kernel. */
  curve: number;
  /** A line's or arc's two ends: their names, and their joined classes. Null for a closed curve. */
  ends: [string, string] | null;
  at: [number, number] | null;
  cuts: Cut[];
  /** How many parts the cuts make of it — what says a run of them is the whole entity. */
  parts: number;
  /**
   * The stretches of it that lie along an earlier curve (the kernel reports
   * an overlap), as fractions: no part of the drawing's faces, since the
   * earlier curve is already there. It is cut where each stretch ends.
   */
  dropped: [number, number][];
}

/** Where a source is cut. */
interface Cut {
  /** How far along the source, as a fraction of it in its own direction. */
  t: number;
  /** The source's own point there, in the sheet. */
  x: V2;
  /** The vertex: a joined class, or a crossing, numbered from the first number no class has. */
  v: number;
  /** The held point's name; a crossing's key, once every crossing is known; null for a closed curve's own seam. */
  name: string | null;
}

/** One part of a source, between consecutive cuts or its ends: an edge of the cut drawing. */
interface Part {
  src: Source;
  /** Which part, counting along the source's own direction — from its start, or a closed curve's first cut. */
  k: number;
  /** From and to, as fractions of the source; `t1` passes 1 on the part of a closed curve across its seam. */
  t0: number;
  t1: number;
  /** The vertices it runs between, in the source's direction, and their names. */
  at: [number, number];
  names: [string | null, string | null];
  /** Its two ends in the sheet. */
  x0: V2;
  x1: V2;
}

/**
 * The plane's drawing cut at every held point and every crossing — see the
 * top of the file — as its parts. An uncut line or arc is one part; a closed
 * curve is cut at its seam and halfway round besides, since the kernel takes
 * no edge that is a whole turn, and a run of its parts is still read as the
 * whole entity.
 */
function cutDrawing(model: Model, sheet: Sheet, sources: Source[], held: Held[], classOf: Map<string, number>,
                    loaded: Loaded, cutCrossings: boolean): Part[] {
  const tol = sheet.tol;
  const byName = new Map(sources.map((s) => [s.name, s]));
  const near = (s: Source, x: V2) => s.cuts.find((c) => dist2(c.x, x) <= tol);
  const endOf = (s: Source, k: 0 | 1): V2 => sheet.local(s.layout.point(k));
  const nearEnd = (s: Source, x: V2) => !s.layout.closed && (dist2(x, endOf(s, 0)) <= tol || dist2(x, endOf(s, 1)) <= tol);
  /** The fraction of `s` a sheet point on it is at: a B-spline's by the kernel's parameter, the rest by their own frames. */
  const fractionAt = (s: Source, x: V2): number => {
    if (!s.layout.fraction) {
      const { t } = loaded.nearest(s.curve, x);
      const [lo, hi] = loaded.interval(s.curve);
      return hi > lo ? Math.min(1, Math.max(0, (t - lo) / (hi - lo))) : 0;
    }
    return s.layout.fraction(sheet.world(x));
  };

  // A vertex at a joined class is named by the point held there, else by the
  // class's first point: a class a cut lands on without a relation holding a
  // point on the curve — where a later curve parts from one it lay along.
  const pointOfClass = new Map<number, string>();
  for (const [point, v] of classOf) if (!pointOfClass.has(v)) pointOfClass.set(v, point);
  // Ts first, so a crossing at a held point finds it there.
  const heldName = new Map<number, string>();
  for (const { point, curve } of held) {
    const s = byName.get(curve);
    const v = classOf.get(point);
    if (!s || v === undefined || s.at?.includes(v)) continue;
    const x = sheet.local(model.coords(point));
    // On the curve, within the edge: the kernel's nearest point says both.
    const { d } = loaded.nearest(s.curve, x);
    if (d > tol) continue;
    const t = fractionAt(s, x);
    if (nearEnd(s, x) || near(s, x)) continue;
    s.cuts.push({ t, x, v, name: point });
    if (!heldName.has(v)) heldName.set(v, point);
  }

  // Crossings. A vertex number below `base` is a joined class (classes number
  // the points, so there are fewer of them); one at or above it is a crossing.
  // Crossings at one spot are one vertex, and a crossing at a held point is
  // that point — but two held points of different classes are never made one:
  // nothing holds them together.
  const base = classOf.size;
  let next = base;
  const up = new Map<number, number>();
  const find = (v: number): number => { while (up.has(v)) v = up.get(v)!; return v; };
  const union = (a: number, b: number) => {
    const [ra, rb] = [find(a), find(b)];
    if (ra === rb || (ra < base && rb < base)) return;
    if (ra < base) up.set(rb, ra);
    else up.set(ra, rb);
  };
  // The class of either curve's end at `x`, or null: what a cut where two
  // curves part — one leaving the stretch it shared with the other — is a vertex of.
  const endClassAt = (a: Source, b: Source, x: V2): number | null => {
    for (const s of [a, b]) {
      if (s.layout.closed) continue;
      for (const k of [0, 1] as const) if (dist2(x, endOf(s, k)) <= tol) return s.at![k];
    }
    return null;
  };
  // Swept along u, so only pairs whose boxes overlap are asked of the kernel.
  // Every pair is asked where it lies along the other; where it crosses only
  // for the drawing's cells — the drawing's closed loops (`closedLoops`) are
  // not cut at a crossing: there, the only vertices are the joins and the Ts.
  const boxes = sources.map((s) => loaded.box(s.curve));
  const lying: { a: Source; b: Source; overlaps: { from: [number, number]; to: [number, number] }[] }[] = [];
  const byU = sources.map((_, i) => i).sort((i, j) => boxes[i][0][0] - boxes[j][0][0] || i - j);
  for (let k = 0; k < byU.length; k++) {
    for (let l = k + 1; l < byU.length && boxes[byU[l]][0][0] <= boxes[byU[k]][1][0] + tol; l++) {
      const [i, j] = byU[k] < byU[l] ? [byU[k], byU[l]] : [byU[l], byU[k]];
      const [bi, bj] = [boxes[i], boxes[j]];
      if (bi[0][1] > bj[1][1] + tol || bj[0][1] > bi[1][1] + tol) continue;
      const [a, b] = [sources[i], sources[j]];
      const { points, overlaps } = loaded.crossings(a.curve, b.curve, tol);
      if (overlaps.length) {
        lying.push({ a, b, overlaps });
        continue;
      }
      if (!cutCrossings) continue;
      // An end of either on the other is a touch: a T if held, nothing if not.
      for (const x of points) {
        if (nearEnd(a, x) || nearEnd(b, x)) continue;
        const [ca, cb] = [near(a, x), near(b, x)];
        if (ca && cb) { union(ca.v, cb.v); continue; }
        const v = ca?.v ?? cb?.v ?? next++;
        const name = ca?.name ?? cb?.name ?? null;
        if (!ca) a.cuts.push({ t: fractionAt(a, x), x, v, name });
        if (!cb) b.cuts.push({ t: fractionAt(b, x), x, v, name });
      }
    }
  }

  // Two curves lying along each other. In separate connected pieces of the
  // drawing — a square's twin landing along a plate's edge, joined to it
  // nowhere — nothing is cut: each piece is handed to the kernel on its own,
  // and the two loops overlap as they always did. In one piece (two lines of
  // a stepped block sharing a corner, one running on past the other) the
  // kernel would be given two edges in one place, which it refuses; so there
  // the stretch they share is the earlier's, and the later is cut where it
  // parts from the earlier — at the class of whichever end lies there, else
  // at a vertex of its own — and so is the earlier, where the later's end
  // rests on it. A loop that turns at such a vertex runs between points
  // nothing holds there, and no feature is built on it (operations.ts).
  const piece = new Map<Source, Source>();
  const root = (s: Source): Source => { while (piece.has(s)) s = piece.get(s)!; return s; };
  const touching = new Map<number, Source>();
  for (const s of sources) {
    const vs = [...(s.at ?? []), ...s.cuts.map((c) => find(c.v))];
    for (const v of vs) {
      const other = touching.get(v);
      if (!other) touching.set(v, s);
      else if (root(other) !== root(s)) piece.set(root(s), root(other));
    }
  }
  for (const { a, b, overlaps } of lying) {
    if (root(a) !== root(b)) continue;
    const [first, later] = a.order < b.order ? [a, b] : [b, a];
    const laterIsB = later === b;
    for (const o of overlaps) {
      const ends = [o.from, o.to].map((t) => loaded.at(later.curve, laterIsB ? t[1] : t[0]).p);
      const fr = ends.map((x) => fractionAt(later, x)).sort((p, q) => p - q) as [number, number];
      later.dropped.push(fr);
      for (const x of ends) {
        const have = near(first, x) ?? near(later, x);
        const v = have?.v ?? endClassAt(first, later, x) ?? next++;
        const name = have?.name ?? null;
        for (const s of [first, later]) {
          if (nearEnd(s, x) || near(s, x)) continue;
          s.cuts.push({ t: fractionAt(s, x), x, v, name });
        }
      }
    }
  }

  // Each cut's vertex as it finally is, and each crossing's sources.
  const through = new Map<number, { src: Source; t: number }[]>();
  for (const s of sources) {
    for (const c of s.cuts) {
      c.v = find(c.v);
      if (c.v < base) c.name ??= heldName.get(c.v) ?? pointOfClass.get(c.v) ?? null;
      else through.set(c.v, [...(through.get(c.v) ?? []), { src: s, t: c.t }]);
    }
  }
  // Crossings named by the edges through them, numbered along the first when
  // the same edges cross more than once, and primed past any name the model has.
  const sameEdges = new Map<string, { v: number; t: number }[]>();
  for (const [v, list] of through) {
    const srcs = [...new Set(list.map((c) => c.src))].sort((p, q) => p.order - q.order);
    const key = srcs.map((s) => s.name).join(CROSSING);
    sameEdges.set(key, [...(sameEdges.get(key) ?? []), { v, t: list.find((c) => c.src === srcs[0])!.t }]);
  }
  const keyOf = new Map<number, string>();
  for (const [key, list] of sameEdges) {
    list.sort((a, b) => a.t - b.t);
    list.forEach(({ v }, i) => {
      let name = list.length > 1 ? `${key}#${i + 1}` : key;
      while (model.has(name)) name += "′";
      keyOf.set(v, name);
    });
  }

  const parts: Part[] = [];
  const dropped = (s: Source, t0: number, t1: number) => s.dropped.some(([a, b]) => t0 >= a - 1e-9 && t1 <= b + 1e-9);
  for (const s of sources) {
    // One cut per vertex, and none at a line's or arc's own end class — either
    // can follow from two vertices having been found to be one.
    s.cuts = s.cuts.sort((a, b) => a.t - b.t)
      .filter((c, i, all) => all.findIndex((d) => d.v === c.v) === i && !s.at?.includes(c.v));
    for (const c of s.cuts) if (c.v >= base) c.name = keyOf.get(c.v)!;
    if (s.layout.closed) {
      // Its seam, and the point halfway round, are vertices of their own
      // where nothing cuts there: the kernel takes no edge that is a whole
      // turn, and two half turns read as the whole entity (`runsOf`). A cut
      // within tolerance of the seam is the seam, so no part runs past it.
      for (const t of [0, 0.5]) {
        const x = sheet.local(s.layout.point(t));
        const there = near(s, x);
        if (!there) s.cuts.push({ t, x, v: next++, name: null });
        else if (t === 0) there.t = 0;
      }
      s.cuts.sort((a, b) => a.t - b.t);
      const cuts = s.cuts;
      s.parts = cuts.length;
      cuts.forEach((c, k) => {
        const d = cuts[(k + 1) % cuts.length];
        const t1 = k + 1 < cuts.length ? d.t : d.t + 1;
        if (!dropped(s, c.t, t1)) parts.push({ src: s, k, t0: c.t, t1, at: [c.v, d.v], names: [c.name, d.name], x0: c.x, x1: d.x });
      });
      continue;
    }
    const stops = [
      { t: 0, v: s.at![0], name: s.ends![0] as string | null, x: endOf(s, 0) },
      ...s.cuts.map((c) => ({ t: c.t, v: c.v, name: c.name, x: c.x })),
      { t: 1, v: s.at![1], name: s.ends![1] as string | null, x: endOf(s, 1) },
    ];
    s.parts = stops.length - 1;
    for (let k = 0; k + 1 < stops.length; k++) {
      const [a, b] = [stops[k], stops[k + 1]];
      if (!dropped(s, a.t, b.t)) parts.push({ src: s, k, t0: a.t, t1: b.t, at: [a.v, b.v], names: [a.name, b.name], x0: a.x, x1: b.x });
    }
  }
  return parts;
}

// --- the graph: what is on a cycle, and what hangs together -------------------------

/**
 * The parts that lie on no cycle — bridges, with every dangling tree among
 * them — by Tarjan's low-link, written for a multigraph: only the part just
 * come along is skipped, so two parts between the same two vertices are a
 * cycle, as a line and an arc between two points are, and a circle's two
 * halves are a cycle on their own.
 */
function bridges(parts: Part[]): Set<number> {
  const adj = new Map<number, { id: number; to: number }[]>();
  parts.forEach(({ at }, id) => {
    for (const [a, b] of [[at[0], at[1]], [at[1], at[0]]]) {
      const list = adj.get(a) ?? [];
      list.push({ id, to: b });
      adj.set(a, list);
    }
  });
  const disc = new Map<number, number>(), low = new Map<number, number>();
  const out = new Set<number>();
  let time = 0;
  const visit = (v: number, via: number) => {
    disc.set(v, time); low.set(v, time); time++;
    for (const { id, to } of adj.get(v)!) {
      if (id === via) continue;
      if (!disc.has(to)) {
        visit(to, id);
        low.set(v, Math.min(low.get(v)!, low.get(to)!));
        if (low.get(to)! > disc.get(v)!) out.add(id);
      } else {
        low.set(v, Math.min(low.get(v)!, disc.get(to)!));
      }
    }
  };
  for (const v of adj.keys()) if (!disc.has(v)) visit(v, -1);
  return out;
}

/**
 * The connected pieces of a plane's cut drawing, each as its parts **in the
 * order the kernel takes them**: a spanning tree's parts first, found breadth
 * first from the earliest part, then those that close cycles — so every part
 * after the first leaves a vertex already placed, and the first of all is
 * placed in the one face there is.
 */
function components(parts: Part[]): Part[][] {
  const adj = new Map<number, { id: number; to: number }[]>();
  parts.forEach(({ at }, id) => {
    for (const [a, b] of [[at[0], at[1]], [at[1], at[0]]]) {
      const list = adj.get(a) ?? [];
      list.push({ id, to: b });
      adj.set(a, list);
    }
  });
  const used = new Set<number>();
  const out: Part[][] = [];
  for (let start = 0; start < parts.length; start++) {
    if (used.has(start)) continue;
    const tree: Part[] = [], closers: Part[] = [];
    const seen = new Set<number>([parts[start].at[0]]);
    const queue = [parts[start].at[0]];
    while (queue.length) {
      const v = queue.shift()!;
      for (const { id, to } of adj.get(v) ?? []) {
        if (used.has(id)) continue;
        used.add(id);
        if (seen.has(to)) closers.push(parts[id]);
        else { seen.add(to); queue.push(to); tree.push(parts[id]); }
      }
    }
    out.push([...tree, ...closers]);
  }
  return out;
}

// --- members -------------------------------------------------------------------------

/** One step of a face's walk: a part, the way it is walked. */
interface Step {
  part: Part;
  back: boolean;
}

const stepFrom = (s: Step): number => s.part.at[s.back ? 1 : 0];
const stepTo = (s: Step): number => s.part.at[s.back ? 0 : 1];

/** Consecutive parts of one source, walked one way: one member. */
interface Run {
  src: Source;
  back: boolean;
  /** The first and last part walked, and how many. */
  first: number;
  last: number;
  count: number;
  /** The part of the source covered, as fractions of it — `lo < hi`, unwrapped across a closed curve's seam. */
  lo: number;
  hi: number;
  /** The vertices it is walked from and to, by name. */
  from: string | null;
  to: string | null;
}

/** Whether part `k` is the one walked straight after part `last` of `src`, going the way `back` says. */
function follows(src: Source, back: boolean, last: number, k: number): boolean {
  const step = back ? -1 : 1;
  return src.layout.closed ? k === mod(last + step, src.parts) : k === last + step;
}

/** A cycle of steps as its members: each the longest run of one entity the cycle walks. */
function runsOf(cycle: Step[]): Run[] {
  const runs: Run[] = [];
  for (const { part, back } of cycle) {
    const len = part.t1 - part.t0;
    const run = runs.at(-1);
    if (run && run.src === part.src && run.back === back && run.count < part.src.parts && follows(part.src, back, run.last, part.k)) {
      run.last = part.k;
      run.count++;
      if (back) run.lo -= len;
      else run.hi += len;
      run.to = part.names[back ? 0 : 1];
      continue;
    }
    runs.push({
      src: part.src, back, first: part.k, last: part.k, count: 1, lo: part.t0, hi: part.t1,
      from: part.names[back ? 1 : 0], to: part.names[back ? 0 : 1],
    });
  }
  // The walk may have started partway along a run, leaving its two halves at
  // the two ends of the list: they are one member.
  const [head, tail] = [runs[0], runs.at(-1)!];
  if (runs.length > 1 && tail.src === head.src && tail.back === head.back
      && tail.count + head.count <= head.src.parts && follows(head.src, head.back, tail.last, head.first)) {
    const len = (tail.hi - tail.lo) + (head.hi - head.lo);
    if (head.back) { head.hi = tail.hi; head.lo = tail.hi - len; }
    else { head.lo = tail.lo; head.hi = tail.lo + len; }
    head.first = tail.first;
    head.count += tail.count;
    head.from = tail.from;
    runs.pop();
  }
  return runs;
}

/** Whether a run is its whole entity. */
const wholeRun = (run: Run): boolean => run.count === run.src.parts;

/** A run as the loop lists it. */
function memberOf(run: Run): LoopMember {
  const { src, back } = run;
  if (wholeRun(run)) {
    if (src.layout.closed) return { name: src.name, reversed: back, from: null, to: null, span: null };
    return { name: src.name, reversed: back, from: src.ends![back ? 1 : 0], to: src.ends![back ? 0 : 1], span: null };
  }
  // Sums of parts drift by an ulp or two; a cut is where it is, and a line's
  // ends are exactly 0 and 1.
  const snap = (x: number) => (Math.abs(x - Math.round(x)) < 1e-12 ? Math.round(x) : x);
  const shift = src.layout.closed ? Math.floor(snap(run.lo)) : 0;
  return { name: src.name, reversed: back, from: run.from, to: run.to, span: [snap(run.lo - shift), snap(run.hi - shift)] };
}

/** A counter-clockwise cycle's runs, started from the earliest-made member, at its earliest portion. */
function rotateToEarliest(runs: Run[]): Run[] {
  const rank = (r: Run) => [r.src.order, wholeRun(r) ? -1 : mod(r.lo, 1)];
  let k = 0;
  runs.forEach((r, i) => { if (before(rank(r), rank(runs[k]))) k = i; });
  return [...runs.slice(k), ...runs.slice(0, k)];
}

/** Lexicographic order on number lists, a shorter prefix first. */
function before(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] < b[i];
  return a.length < b.length;
}

/**
 * A face's loop as the simple cycles it is made of: the parts it walks out and
 * straight back along (a spur — a stray line, a bridge to an island) left out,
 * and the walk split wherever it comes back to a vertex (an island touching
 * the outline at a point is walked as part of the annulus round it).
 */
function simpleCycles(walk: Step[]): Step[][] {
  // A part used both ways by one loop bounds nothing: a spur, or a tree of them.
  const uses = new Map<Part, number>();
  for (const s of walk) uses.set(s.part, (uses.get(s.part) ?? 0) + 1);
  const kept = walk.filter((s) => uses.get(s.part) === 1);
  const out: Step[][] = [];
  const path: Step[] = [];
  const at = new Map<number, number>();
  for (const s of kept) {
    // A gap in the walk (a spur removed between two cycles) starts afresh:
    // what came before has closed already, or closes nothing.
    if (path.length && stepTo(path[path.length - 1]) !== stepFrom(s)) {
      path.length = 0;
      at.clear();
    }
    if (!at.has(stepFrom(s))) at.set(stepFrom(s), path.length);
    path.push(s);
    const v = stepTo(s);
    const k = at.get(v);
    if (k === undefined) { at.set(v, path.length); continue; }
    const cycle = path.splice(k);
    for (const g of cycle) if (stepTo(g) !== v) at.delete(stepTo(g));
    at.delete(v);
    if (cycle.length) out.push(cycle);
  }
  return out;
}

// --- a loop's own face, and what is asked of it ----------------------------------------

/**
 * What the kernel holds for a loop: the face its members bound, in a sheet of
 * its own, and what has been read off it. Built on first use (`geoOf`) and
 * let go when the drawing changes (`Cache`), whoever still holds the `Loop`.
 */
interface Geo {
  sheet: Sheet;
  /** The kernel's face for the loop, built on first need (`faceOf`). */
  face?: LoopFace;
  interior?: V2;
  area?: number;
}

/** What one model's drawing has been asked, kept until anything it read could have changed. */
interface Cache {
  key: string;
  loops: Map<string, Loop[]>;
  geos: Map<Loop, Geo>;
}

const caches = new WeakMap<Model, Cache>();

/** The model's structure and every value of its problem — what the loops are a function of. */
function stateKey(model: Model): string {
  let sum = 0;
  const n = model.problem.varCount;
  for (let i = 0; i < n; i++) sum += (i + 1) * model.problem.getVar(i);
  return `${model.revision}|${n}|${sum}`;
}

/**
 * The cache for the model as it stands. A change frees every face the kernel
 * held for the state before, so what the kernel keeps is bounded by one
 * drawing's worth; a `Loop` from before that is asked again has its face
 * built again from its members.
 */
function cacheOf(model: Model): Cache {
  const key = stateKey(model);
  let c = caches.get(model);
  if (!c || c.key !== key) {
    if (c) for (const g of c.geos.values()) if (g.face !== undefined) planeKernel().free(g.face);
    c = { key, loops: new Map(), geos: new Map() };
    caches.set(model, c);
  }
  return c;
}

/**
 * The kernel curves of a loop's members, in a sheet about them, head to
 * tail as the loop walks them — a closed chain the kernel makes a face of.
 */
function memberCurves(model: Model, loop: Loop, sheet: Sheet = sheetFor(model, loop)): { sheet: Sheet; members: Member[] } {
  const layouts = loop.members.map((m) => ({ m, layout: layoutOf(model, model.entities.get(m.name)!) }));
  const members: Member[] = [];
  for (const { m, layout } of layouts) {
    if (!layout) throw new Error(`"${m.name}" cannot be laid out as it stands, so no face can be made of it`);
    const [f0, f1] = m.span ?? [0, 1];
    // A whole turn is two half turns to the kernel; a part across a closed
    // curve's seam is one piece to the seam and one from it; a part is itself.
    const stops = m.span === null && layout.closed ? [[0, 0.5], [0.5, 1]] : f1 > 1 ? [[f0, 1], [0, f1 - 1]] : [[f0, f1]];
    for (const [a, b] of stops) {
      const piece = layout.piece(sheet, a, b);
      if (piece) members.push(piece.member);
    }
  }
  return { sheet, members };
}

/** What the kernel holds for a loop, kept with the drawing's state. */
function geoOf(model: Model, loop: Loop): Geo {
  const c = cacheOf(model);
  let g = c.geos.get(loop);
  if (!g) {
    g = { sheet: sheetFor(model, loop) };
    c.geos.set(loop, g);
  }
  return g;
}

/**
 * The kernel's face for a loop, built on first need: the face its members
 * bound, in its own sheet. A chain that crosses itself — a bow-tie among the
 * closed loops, which are not cut at a crossing — bounds no one face, and
 * the kernel refuses it (`SM_ERR_FAILED`, 1001); its inside is then the
 * faces of its own arrangement, cut where it crosses (`lobeFaces`).
 */
function faceOf(model: Model, loop: Loop): Geo & { face: LoopFace } {
  const g = geoOf(model, loop);
  if (g.face === undefined) {
    const { members } = memberCurves(model, loop, g.sheet);
    try {
      g.face = planeKernel().face(members);
    } catch (e) {
      if (!(e instanceof KernelError) || e.status !== 1001) throw e;
      g.face = lobeFaces(model, loop, g.sheet);
    }
  }
  return g as Geo & { face: LoopFace };
}

/**
 * The faces a self-crossing closed chain bounds: its members, cut where the
 * kernel finds them crossing, as the edges of one plane, and every face of
 * it but the outside. The vertices are the members' ends, matched to each
 * other, and the crossings; each cut's place along a member is the member's
 * own fraction (`Layout.fraction`), a B-spline's the kernel's parameter.
 */
function lobeFaces(model: Model, loop: Loop, sheet: Sheet): LoopFace {
  const K = planeKernel();
  interface Stretch { layout: Layout; f0: number; f1: number; curve: number; cuts: { f: number; x: V2; v: number }[] }
  const stretches: Stretch[] = [];
  const members: Member[] = [];
  for (const m of loop.members) {
    const layout = layoutOf(model, model.entities.get(m.name)!);
    if (!layout) throw new Error(`"${m.name}" cannot be laid out as it stands, so no face can be made of it`);
    const [f0, f1] = m.span ?? [0, 1];
    const stops = m.span === null && layout.closed ? [[0, 0.5], [0.5, 1]] : f1 > 1 ? [[f0, 1], [0, f1 - 1]] : [[f0, f1]];
    for (const [a, b] of stops) {
      const piece = layout.piece(sheet, a, b);
      if (!piece) continue;
      stretches.push({ layout, f0: a, f1: b, curve: members.length, cuts: [] });
      members.push(piece.member);
    }
  }
  const loaded = K.load(members);
  // Vertices: the stretches' ends, those within the sheet's tolerance one vertex.
  const verts: V2[] = [];
  const vertexAt = (x: V2): number => {
    const i = verts.findIndex((v) => dist2(v, x) <= sheet.tol);
    if (i >= 0) return i;
    verts.push(x);
    return verts.length - 1;
  };
  const ends = stretches.map((s) => [sheet.local(s.layout.point(s.f0)), sheet.local(s.layout.point(s.f1))] as [V2, V2]);
  const endVertices = ends.map(([a, b]) => [vertexAt(a), vertexAt(b)] as [number, number]);
  const fractionAt = (s: Stretch, x: V2, t: number): number => {
    if (s.layout.fraction) return s.layout.fraction(sheet.world(x));
    const [lo, hi] = loaded.interval(s.curve);
    return hi > lo ? s.f0 + (s.f1 - s.f0) * Math.min(1, Math.max(0, (t - lo) / (hi - lo))) : s.f0;
  };
  // Crossings, each a vertex; one at a stretch's end is a touch, which the ends already make.
  for (let i = 0; i < stretches.length; i++) {
    for (let j = i + 1; j < stretches.length; j++) {
      const { points, t } = loaded.crossings(stretches[i].curve, stretches[j].curve, sheet.tol);
      points.forEach((x, k) => {
        if (ends[i].some((e) => dist2(e, x) <= sheet.tol) || ends[j].some((e) => dist2(e, x) <= sheet.tol)) return;
        const v = vertexAt(x);
        for (const [s, tt] of [[stretches[i], t[k][0]], [stretches[j], t[k][1]]] as const) {
          if (!s.cuts.some((c) => c.v === v)) s.cuts.push({ f: fractionAt(s, x, tt), x, v });
        }
      });
    }
  }
  // The pieces: each stretch between consecutive cuts, the kernel's way round.
  const pieceMembers: Member[] = [];
  const pieces: KernelPiece[] = [];
  stretches.forEach((s, i) => {
    const stops = [{ f: s.f0, x: ends[i][0], v: endVertices[i][0] }, ...s.cuts.sort((a, b) => a.f - b.f), { f: s.f1, x: ends[i][1], v: endVertices[i][1] }];
    for (let k = 0; k + 1 < stops.length; k++) {
      const [a, b] = [stops[k], stops[k + 1]];
      const piece = s.layout.piece(sheet, a.f, b.f);
      if (!piece) continue;
      pieces.push(piece.flip
        ? { curve: pieceMembers.length, v0: b.v, at0: b.x, v1: a.v, at1: a.x }
        : { curve: pieceMembers.length, v0: a.v, at0: a.x, v1: b.v, at1: b.x });
      pieceMembers.push(piece.member);
    }
  });
  return K.load(pieceMembers).cellsKept(pieces, KERNEL_SIZE).face;
}

/**
 * A loop with its `area` read off its kernel face on first use, and its
 * `extent` off its members' reach — the one way a `Loop` is made here and in
 * regions.ts, so the two cannot disagree on what an area is.
 */
export function makeLoop(model: Model, members: LoopMember[], plane: LoopPlane): Loop {
  const loop = { members, plane, parent: null, children: [] } as unknown as Loop;
  Object.defineProperty(loop, "area", {
    enumerable: true,
    get: () => {
      const g = faceOf(model, loop);
      g.area ??= planeKernel().area(g.face, AREA_ACCURACY) / (g.sheet.scale * g.sheet.scale);
      return g.area;
    },
  });
  let extent: number | null = null;
  Object.defineProperty(loop, "extent", {
    enumerable: true,
    get: () => (extent ??= KERNEL_SIZE / sheetFor(model, loop).scale),
  });
  return loop;
}

/** The sheet a loop's members are measured in: about the (u, v) they reach, `KERNEL_SIZE` across. No kernel. */
function sheetFor(model: Model, loop: Loop): Sheet {
  const reach = loop.members.flatMap((m) => layoutOf(model, model.entities.get(m.name)!)?.reach(loop.plane) ?? []);
  return sheetOf(loop.plane, reach);
}

/**
 * The world points a loop's members run between — a line's ends, an arc's,
 * the places along an entity a portion runs from and to; a whole closed
 * curve has none.
 */
function loopVertices(model: Model, loop: Loop): number[][] {
  const out: number[][] = [];
  for (const m of loop.members) {
    const layout = layoutOf(model, model.entities.get(m.name)!);
    if (!layout || (m.span === null && layout.closed)) continue;
    const [f0, f1] = m.span ?? [0, 1];
    out.push(layout.point(f0), layout.point(f1));
  }
  return out;
}

/**
 * **Whether `inner` lies wholly inside `outer`**: a point inside `inner` is
 * inside `outer`, and every vertex of `inner` is inside or on it — the
 * second because the first alone cannot tell a loop inside another from one
 * lying partly over it along a shared edge (a square's twin landing along a
 * plate's edge, joined to it nowhere), while two loops that cross nowhere
 * are nested, apart, or just that. Touching at a point still counts as
 * inside. Both are the kernel's classification.
 */
export function withinLoop(model: Model, inner: Loop, outer: Loop): boolean {
  if (!insideLoop(model, outer, interiorPoint(model, inner))) return false;
  const g = faceOf(model, outer);
  const K = planeKernel();
  return loopVertices(model, inner).every((p) => K.contains(g.face, g.sheet.local(p)) !== 0);
}

/** A world point strictly inside the loop — the kernel's own, read once: the arrangement's where the loop is a cell of it, else its own face's. */
export function interiorPoint(model: Model, loop: Loop): number[] {
  const g = geoOf(model, loop);
  if (!g.interior) g.interior = planeKernel().interior(faceOf(model, loop).face);
  return g.sheet.world(g.interior);
}

/** Whether a world point lies within the loop's plane, to a millionth of the loop's extent. */
function onPlaneOf(loop: Loop, world: number[]): boolean {
  const off = Math.abs(dot3(sub3(lift3(world), loop.plane.origin), loop.plane.normal));
  return off <= 1e-6 * Math.max(1, loop.extent);
}

/**
 * Whether a world point lies inside `loop` — in its plane, to a millionth of
 * the loop's size, and strictly within its outline by the kernel's
 * classification. `loopAround`'s test for one loop, which the containment
 * tree cannot always answer: a loop inside an outline that a third loop
 * overlaps has that third loop, not the outline, as its smallest container,
 * or none at all (operations.ts's `featureRegion`).
 */
export function insideLoop(model: Model, loop: Loop, world: number[]): boolean {
  if (!onPlaneOf(loop, world)) return false;
  const g = faceOf(model, loop);
  return planeKernel().contains(g.face, g.sheet.local(world)) === 1;
}

// --- finding them -------------------------------------------------------------------

/** A loop as it is being found: the public data, plus where it came from. */
interface Found {
  loop: Loop;
  /** The plane group and the connected piece of its drawing it was read from, and the kernel's face there. */
  group: number;
  component: number;
  face: number;
  /** The parts its outline runs along. */
  parts: Set<Part>;
  /**
   * Its members' creation orders, each followed by where along its entity it
   * starts (−1 whole), ascending — what sorts the listing.
   */
  rank: number[];
  /** The box round it in the sheet — a prefilter for containment. */
  box: [V2, V2];
}

/**
 * Every closed loop in the drawing — see the top of the file for what counts.
 * In the order of their earliest-made members. Reads the model and nothing
 * else: journals nothing, names nothing, moves nothing. `crossings: false`
 * cuts nothing where two curves merely cross — the loops of real points only,
 * which a region's signature is read against (regions.ts). `only` reads the
 * drawing as if it had those entities and no others: what "the loop these
 * entities form" means, however the rest of the drawing has changed round it.
 * The answer is kept until the drawing changes, so a frame that asks many
 * times asks the kernel once.
 */
export function findLoops(model: Model, how: { crossings?: boolean; only?: ReadonlySet<string> } = {}): Loop[] {
  const crossings = how.crossings ?? true;
  if (model.dim !== 2 && model.dim !== 3) {
    throw new Error(`loops lie in a plane, in a 2D or 3D model — this one is ${model.dim}D`);
  }
  const c = cacheOf(model);
  const key = `${crossings ? "x" : "-"}|${how.only ? [...how.only].sort().join(",") : "*"}`;
  let loops = c.loops.get(key);
  if (!loops) {
    loops = find(model, crossings, how.only);
    c.loops.set(key, loops);
  }
  return loops;
}

function find(model: Model, cutCrossings: boolean, only?: ReadonlySet<string>): Loop[] {
  const K = planeKernel();
  const classOf = joinClasses(model);
  const { edges, circles } = collect(model, classOf, only);
  const groups = candidatePlanes(model, edges, circles);
  // A construction point cuts no edge it is held on (`Model.isConstruction`): reference, and no vertex of a region.
  const held = heldOnCurves(model).filter((h) => !model.isConstruction(h.point));

  const found: Found[] = [];
  const keys = new Set<string>();
  const rankOf = (list: [number, number][]) => list.sort((a, b) => a[0] - b[0] || a[1] - b[1]).flat();
  groups.forEach((g, gi) => {
    const lines = edges.filter((e) => inPlane(model, g, e.name));
    const rings = circles.filter((c) => inPlane(model, g, c.name));
    if (!lines.length && !rings.length) return;
    // The curves a plane can be oriented by: those laid out by a frame. A
    // B-spline has no centre or normal of its own to offer.
    const framed = rings.filter((c) => !hasCurvePath(model.entities.get(c.name)!.kind));
    const curves = [...lines.filter((e) => e.kind === "arc"), ...framed].sort((a, b) => a.order - b.order).map((c) => c.name);
    const plane = orientPlane(model, g, lines.filter((e) => e.kind === "line"), curves);

    // Every entity of the plane, laid out, and the sheet about them all.
    const laid = [
      ...lines.map((e) => ({ name: e.name, order: e.order, ends: e.ends as [string, string] | null, at: e.at as [number, number] | null })),
      ...rings.map((c) => ({ name: c.name, order: c.order, ends: null, at: null })),
    ].flatMap((e) => {
      const layout = layoutOf(model, model.entities.get(e.name)!);
      return layout ? [{ ...e, layout }] : [];
    });
    const sheet = sheetOf(plane, laid.flatMap((e) => e.layout.reach(plane)));
    // The whole curves, into the kernel, for the questions asked of whole
    // curves: their boxes, where they meet, where a held point is along them.
    // A curve the kernel cannot take (one shorter than its tolerance) bounds nothing.
    const sources: Source[] = [];
    const members: Member[] = [];
    for (const e of laid) {
      const whole = e.layout.piece(sheet, 0, 1);
      if (!whole) continue;
      sources.push({ name: e.name, order: e.order, layout: e.layout, curve: members.length, ends: e.ends, at: e.at, cuts: [], parts: 0, dropped: [] });
      members.push(whole.member);
    }
    if (!sources.length) return;
    const loaded = K.load(members);
    const boxes = sources.map((s) => loaded.box(s.curve));
    const parts = cutDrawing(model, sheet, sources, held, classOf, loaded, cutCrossings);
    const cut = bridges(parts);
    const kept = parts.filter((_, i) => !cut.has(i));
    components(kept).forEach((comp, ci) => {
      // The pieces of this connected part of the drawing, each a kernel
      // curve between its two vertices, the kernel's way round.
      const pieceMembers: Member[] = [];
      const pieces: KernelPiece[] = [];
      const byPiece: { part: Part; flip: boolean }[] = [];
      for (const p of comp) {
        const piece = p.src.layout.piece(sheet, p.t0, p.t1);
        if (!piece) continue;
        pieces.push(piece.flip
          ? { curve: pieceMembers.length, v0: p.at[1], at0: p.x1, v1: p.at[0], at1: p.x0 }
          : { curve: pieceMembers.length, v0: p.at[0], at0: p.x0, v1: p.at[1], at1: p.x1 });
        pieceMembers.push(piece.member);
        byPiece.push({ part: p, flip: piece.flip });
      }
      if (!pieces.length) return;
      let faces;
      try {
        faces = K.load(pieceMembers).cells(pieces, KERNEL_SIZE);
      } catch (e) {
        const names = [...new Set(comp.map((p) => p.src.name))].join(", ");
        throw new Error(`the kernel could not make faces of ${names}: ${e instanceof Error ? e.message : String(e)}`);
      }
      // A step of a face's walk: the piece's part, walked against its own
      // direction when the kernel runs the piece backwards and the piece ran
      // the part forwards, or the other way about.
      const stepsOf = (uses: PieceUse[]): Step[] =>
        uses.filter((u) => u.piece >= 0).map((u) => ({ part: byPiece[u.piece].part, back: u.forward === byPiece[u.piece].flip }));
      const make = (steps: Step[], face: number): Found | null => {
        const runs = rotateToEarliest(runsOf(steps));
        const loopMembers = runs.map(memberOf);
        const key = loopMembers.map((m) => (m.span ? `${m.name}@${m.span[0].toFixed(9)}` : m.name)).sort().join(",");
        if (keys.has(key)) return null;
        keys.add(key);
        const own = new Set(steps.map((s) => s.part));
        const loop = makeLoop(model, loopMembers, plane);
        // The kernel's point inside the face is the loop's, where the loop is
        // the face's own outline — read off the arrangement, so a cell asked
        // where it lies needs no face of its own.
        const inside = faces[face].interior;
        if (inside && !walks[face].some((cycles) => cycles.length > 1)) cacheOf(model).geos.set(loop, { sheet, interior: inside });
        const f: Found = {
          loop, group: gi, component: ci, face, parts: own,
          rank: rankOf(runs.map((r): [number, number] => [r.src.order, wholeRun(r) ? -1 : mod(r.lo, 1)])),
          box: boxOf([...own].flatMap((p) => boxes[sources.indexOf(p.src)])),
        };
        found.push(f);
        return f;
      };
      // Each face's outer loop as its simple cycles. A face whose walk is one
      // cycle is read first, so an island touched by its outline is listed
      // from its own face, the right way round; the walks with a pinch or a
      // spur come after, and a cycle already listed is an island of theirs.
      const walks = faces.map((face) => (face.outside ? [] : face.loops.filter((l) => l.outer).map((l) => simpleCycles(stepsOf(l.uses)))));
      const own = new Map<number, Found>();
      const within = new Map<number, Set<Part>[]>();
      const note = (fi: number, parts: Set<Part>) => within.set(fi, [...(within.get(fi) ?? []), parts]);
      for (const pass of [0, 1]) {
        faces.forEach((face, fi) => {
          if (face.outside) return;
          for (const cycles of walks[fi]) {
            if ((cycles.length === 1) !== (pass === 0)) continue;
            for (const steps of cycles) {
              const f = make(steps, fi);
              if (f) own.set(fi, f);
              else note(fi, new Set(steps.map((s) => s.part)));
            }
          }
          if (pass === 1) {
            for (const l of face.loops) if (!l.outer) for (const steps of simpleCycles(stepsOf(l.uses))) note(fi, new Set(steps.map((s) => s.part)));
          }
        });
      }
      // Within the piece, the kernel's own holes and pinches say what is
      // inside what: a cell whose outline runs along a hole of a face, or
      // along a loop the face's walk goes round, lies in that face.
      for (const [fi, sets] of within) {
        const parent = own.get(fi);
        if (!parent) continue;
        for (const set of sets) {
          for (const child of own.values()) {
            if (child === parent || child.loop.parent !== null) continue;
            if ([...set].some((p) => child.parts.has(p))) child.loop.parent = found.indexOf(parent);
          }
        }
      }
    });
  });

  // The listing's order, and parents as indices into it.
  const order = found.map((_, i) => i).sort((a, b) => (before(found[a].rank, found[b].rank) ? -1 : before(found[b].rank, found[a].rank) ? 1 : 0));
  const place = new Map(order.map((old, i) => [old, i]));
  const sorted = order.map((i) => found[i]);
  for (const f of sorted) if (f.loop.parent !== null) f.loop.parent = place.get(f.loop.parent)!;
  relateAcross(model, sorted);
  sorted.forEach((f, i) => { if (f.loop.parent !== null) sorted[f.loop.parent].loop.children.push(i); });
  return sorted.map((f) => f.loop);
}

function boxOf(pts: V2[]): [V2, V2] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [[x0, y0], [x1, y1]];
}

/**
 * Containment between connected pieces of one plane's drawing that touch
 * nowhere — a circle inside a plate — which the kernel's holes cannot say,
 * since each piece was asked about on its own: a loop with no container among
 * its own piece has, for its parent, the smallest loop of another piece whose
 * face holds a point inside it (boxes first, the kernel's classification
 * then; the smallest is the one the others all hold).
 */
function relateAcross(model: Model, found: Found[]): void {
  for (let i = 0; i < found.length; i++) {
    const a = found[i];
    if (a.loop.parent !== null) continue;
    const candidates: number[] = [];
    for (let j = 0; j < found.length; j++) {
      const b = found[j];
      if (i === j || a.group !== b.group || a.component === b.component) continue;
      const ab = a.box, bb = b.box;
      if (ab[0][0] < bb[0][0] - 1e-6 || ab[0][1] < bb[0][1] - 1e-6 || ab[1][0] > bb[1][0] + 1e-6 || ab[1][1] > bb[1][1] + 1e-6) continue;
      if (withinLoop(model, a.loop, b.loop)) candidates.push(j);
    }
    if (!candidates.length) continue;
    // The smallest container is inside every other.
    let best = candidates[0];
    for (const j of candidates.slice(1)) {
      if (withinLoop(model, found[j].loop, found[best].loop)) best = j;
    }
    a.loop.parent = best;
  }
}

/**
 * **The closed loops of the drawing** (docs/plans/cut-keeps-no-points.md): the
 * loops found when a crossing cuts nothing — only a join or a T is a vertex.
 * So a circle across a plate's edge is two loops here, the circle and the
 * plate's outline, where `findLoops` gives three cells (the lens and the two
 * pieces either side of it); and a free line across a face, which is on no
 * cycle, bounds nothing. These are the loops a region's *signature* is read
 * against — "inside these loops, outside those" — because each is a thing of
 * the drawing with a stable name (`loopKey`), where a cell between two
 * crossings has none that the next drag cannot change. A component whose own
 * edges cross one another (a bow-tie) is cut where it crosses, by the kernel
 * that finds its faces: two lobes of one key, which a region names and the
 * drawing cannot tell apart — said so, in words, by regions.ts.
 */
export function closedLoops(model: Model): Loop[] {
  return findLoops(model, { crossings: false });
}

/**
 * A closed loop's name, as a region's signature records it: the names of its
 * members, each once, sorted and joined — `c1`, or `l5,l6,l7,l8`. Two cycles
 * of one drawing share a key only where they run along exactly the same
 * entities, which no two faces of a drawing cut at its joins do.
 */
export function loopKey(loop: Pick<Loop, "members">): string {
  return [...new Set(loop.members.map((m) => m.name))].sort().join(",");
}

// --- the click ------------------------------------------------------------------------

/**
 * The loop a click at (sx, sy) is inside, or null — see the top of the file
 * for the rule. `loops` is what `findLoops` returned, when the caller already
 * has it; the answer is one of its elements, so its `parent` and `children`
 * index that same array.
 */
export function loopAt(model: Model, view: View, sx: number, sy: number, loops: Loop[] = findLoops(model)): Loop | null {
  const hits: { i: number; depth: number }[] = [];
  loops.forEach((loop, i) => {
    if (edgeOn(model, view, loop)) return;
    const { origin, u, v } = loop.plane;
    const w = screenToPlane(view, sx, sy, { origin, u, v });
    if (!w || !insideLoop(model, loop, w)) return;
    hits.push({ i, depth: depth(view, w) });
  });
  // Innermost first: a loop around another hit loop is not what was clicked.
  const holdsAHit = (i: number) => hits.some((h) => {
    for (let p = loops[h.i].parent; p !== null; p = loops[p].parent) if (p === i) return true;
    return false;
  });
  const left = hits.filter((h) => !holdsAHit(h.i));
  left.sort((a, b) => {
    const tie = 1e-9 * Math.max(1, Math.abs(a.depth), Math.abs(b.depth));
    if (Math.abs(a.depth - b.depth) > tie) return b.depth - a.depth;
    return (loops[a.i].area - loops[b.i].area) || a.i - b.i;
  });
  return left.length ? loops[left[0].i] : null;
}

/**
 * Points along a member, as it is drawn: a line's two ends, an arc's as finely
 * as the renderer draws it at this scale (a quarter-pixel polyline,
 * `arcSegments`), a B-spline's by `sampleParams`.
 */
function memberSamples(model: Model, m: LoopMember, scale: number): number[][] {
  const e = model.entities.get(m.name)!;
  const [f0, f1] = m.span ?? [0, 1];
  if (e.kind === "line") {
    const [a, b] = [model.coords(e.refs[0]), model.coords(e.refs[1])];
    return [f0, f1].map((f) => lift3(a.map((x, i) => x + f * (b[i] - x))));
  }
  const path = curvePath(model, e);
  if (path) {
    const [lo, hi] = domain(path.curve);
    return sampleParams(path.curve, 0.25 / scale).filter((u) => u >= lo + f0 * (hi - lo) - 1e-12 && u <= lo + f1 * (hi - lo) + 1e-12).map((u) => pathPoint(path.curve, u));
  }
  const f = curveFrame(model, e)!;
  const sweep = (isClosedEntity(e) ? TAU : f.sweep) * (f1 - f0);
  const n = arcSegments(Math.abs(sweep), frameReach(f) * scale);
  const start = (isClosedEntity(e) ? TAU : f.sweep) * f0;
  return Array.from({ length: n + 1 }, (_, k) => arcPoint(f, start + (sweep * k) / n));
}

/**
 * Whether the loop is too nearly edge-on to have an inside on screen: thinner
 * than `EDGE_ON_PX` across the line its plane is seen as. The one screen-space
 * tolerance in this file, over the points the loop is drawn with; a plane
 * seen square-on has no thin direction at all.
 */
function edgeOn(model: Model, view: View, loop: Loop): boolean {
  const { right, up } = viewAxes(view);
  // The screen direction the plane is foreshortened along: its normal, seen.
  const m = [dot3(loop.plane.normal, right), -dot3(loop.plane.normal, up)];
  const len = Math.hypot(m[0], m[1]);
  if (len < 1e-12) return false;
  let lo = Infinity, hi = -Infinity;
  for (const member of loop.members) {
    for (const p of memberSamples(model, member, view.scale)) {
      const [x, y] = worldToScreen(view, p);
      const s = (x * m[0] + y * m[1]) / len;
      lo = Math.min(lo, s); hi = Math.max(hi, s);
    }
  }
  return hi - lo < EDGE_ON_PX;
}

// --- the listing ------------------------------------------------------------------------

/**
 * One line of `loops()`: `loop of l1,l4,l3,l2 in f1, area 1200`, and where it
 * lies inside another, `…, inside l5,l6,l7,l8` — a loop is named by its
 * members, since it has no name of its own. A member that is part of its
 * entity reads with the vertices it runs between, in the entity's own
 * direction (`memberLabel`): a rectangle with a line across it is
 * `loop of l1[p1→l1×l5],l5[l1×l5→l3×l5],l3[l3×l5→p4],l4 in f1, area 450` and
 * `loop of l1[l1×l5→p2],l2,l3[p3→l3×l5],l5[l1×l5→l3×l5] in f1, area 750`.
 */
export function describeLoop(loop: Loop, all: Loop[]): string {
  const names = (l: Loop) => l.members.map(memberLabel).join(",");
  const round = (x: number) => Number(x.toFixed(3)) + 0; // + 0 turns -0 into 0
  const where = loop.plane.frame !== null
    ? ` in ${loop.plane.frame}`
    : ` in the plane facing (${loop.plane.normal.map(round).join(", ")})`;
  const within = loop.parent === null ? "" : `, inside ${names(all[loop.parent])}`;
  return `loop of ${names(loop)}${where}, area ${round(loop.area)}${within}`;
}

/**
 * The loop a world point lies inside, or null: the innermost coplanar loop
 * whose face holds `world` — `loopAt`'s question asked of a point rather
 * than a pixel. What a region picked earlier is found again by after the
 * drawing has changed under it: a feature tool keeps where each region was
 * clicked (`RegionHit.at`), and a loop found afresh has new indices, and after
 * a neighbour's extrude made its crossings points, new member labels too — a
 * key cannot follow that, a point inside it can. Coplanar to a millionth of
 * the loop's own size, so a lid straight above is not the same region.
 */
export function loopAround(model: Model, world: number[], loops: Loop[] = findLoops(model)): Loop | null {
  const hits: number[] = [];
  loops.forEach((loop, i) => { if (insideLoop(model, loop, world)) hits.push(i); });
  const holdsAHit = (i: number) => hits.some((h) => {
    for (let p = loops[h].parent; p !== null; p = loops[p].parent) if (p === i) return true;
    return false;
  });
  const left = hits.filter((h) => !holdsAHit(h)).sort((a, b) => loops[a].area - loops[b].area || a - b);
  return left.length ? loops[left[0]] : null;
}
