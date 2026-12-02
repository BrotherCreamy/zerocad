// A region as the drawing stands (docs/plans/cut-keeps-no-points.md).
//
// **A region is "inside these loops, outside those", read where it was
// pressed.** The owner, 2026-12-01, moving the circle of a notch cut inward
// and getting a tilted, stretched box instead of a round hole: *"This
// doesn't make sense."* It did not. The cut had pinned its outline's two
// crossings onto both the circle and the plate's edge with points and
// relations nobody asked for, and the circle could never leave the edge.
// So a region keeps no cell, no count, no area and no point of its own:
//
// - **The drawing's closed loops** (loops.ts's `closedLoops`) are the loops
//   found when nothing is cut at a crossing — a circle, a plate's outline,
//   the two halves a line held at both ends makes of a face. Each has a
//   stable name, its members' (`loopKey`). A cell between two crossings, the
//   lens where a circle overlaps the plate, has none: the next drag can move
//   or remove it.
// - **The signature** is, of the closed loops in the region's plane when it
//   was made, the innermost the pressed point (or the face named) was inside
//   of and those sharing an edge with its cell that it was outside of
//   (`faceSignature`) — and, for each open curve that cut the face without
//   closing a loop, **which side** of it the face is on: a line's left or
//   right of its own direction seen down the plane's normal, an arc's in or
//   out of its whole circle (`sideOf`). It is journalled with the region and
//   never read again from the drawing.
// - **The region at any time** is the set of points of the plane with that
//   signature now, with each later step (`subtract`, `add`, `intersect`)
//   applied to it as the boolean it is. Computed over the cells `findLoops`
//   gives — the pieces the drawing is cut into, crossings and all — each
//   asked of each loop (`cellInside`) and of each cutting curve (`onSide`),
//   read off the walk where a cell runs along the loop, else by the
//   majority of its boundary points off the curve, so no sample point on an
//   edge ever decides. A named loop is found again as the loop its entities
//   form on their own (`namedLoop`), so a line later drawn across the plate
//   does not take the plate's region away.
//
// So the owner's lens is "inside c1 and inside l5–l8": pull the circle onto
// the face and the set is the whole disc, a round hole; pull it halfway off
// and it is the lens again; pull it clear and it is empty, and the row says
// so. A free line across a plate, held at neither end, closes no loop, but
// a straight line has a side: the left half is "inside l1–l4, left of l5",
// the right half is right of it, and both follow the line as it moves — the
// stepped block of the register, with no point made at the crossings and
// nothing holding the line there. A spline or an ellipse has no side, and
// a press on a cell one of those cuts out is refused in words (`alike`).
//
// **What a feature is drawn and built from** is this, every time
// (`featureOutline`): the region's boundary as the drawing stands, with the
// crossings as places on it. The record keeps the structure the feature was
// made with (model.ts's `ExtrudeFeature.loops`), never the places.
//
// Pure: a function of the model. Below operations.ts (which makes regions
// and journals them) and below solids.ts and faces.ts (which read the
// outline), above loops.ts and model.ts. Nothing here journals, names or
// moves anything.

import { isClosedEntity, memberName, type FeatureEntry, type Model, type Portion, type ProfileMember, type RegionEntry, type RegionSide, type RegionStep } from "./model.ts";
import { closedLoops, findLoops, insideLoop, isVirtual, loopKey, onLoop, parallel, type Loop, type LoopMember } from "./loops.ts";
import { arcPoint } from "./arcgeom.ts";
import { curveFrame, curvePath, planeAxes } from "./curveplane.ts";
import { domain, pointAt } from "./bspline.ts";
import { dot3, lift3, sub3 } from "./vec3.ts";

// ---- what the drawing is, cached for a frame ------------------------------------------

/**
 * The loops are asked for many times a frame — every feature's outline, the
 * organiser's rows, a hover — of a drawing that has not changed between the
 * asks. So both findings are kept per model until anything they read could
 * have changed: the model's structure (`Model.revision`) or any value of the
 * problem (summed, position-weighted, so a swap registers too). Nothing is
 * read from the cache that a change could have made stale; at worst the
 * sum collides, which a change of one value by one part in 1e15 could do.
 */
interface Cached {
  key: string;
  cells?: Loop[];
  closed?: Loop[];
  outlines: Map<string, ProfileMember[][]>;
  /** The loop a signature's named entities form on their own (`namedLoop`), by key; null where they form none, or several. */
  named: Map<string, Loop | null>;
}

const cache = new WeakMap<Model, Cached>();

function stateKey(model: Model): string {
  let sum = 0;
  const n = model.problem.varCount;
  for (let i = 0; i < n; i++) sum += (i + 1) * model.problem.getVar(i);
  return `${model.revision}|${n}|${sum}`;
}

function cached(model: Model): Cached {
  const key = stateKey(model);
  let c = cache.get(model);
  if (!c || c.key !== key) {
    c = { key, outlines: new Map(), named: new Map() };
    cache.set(model, c);
  }
  return c;
}

/** `findLoops`, for the drawing as it stands — the cells. */
export function cellsOf(model: Model): Loop[] {
  const c = cached(model);
  c.cells ??= findLoops(model);
  return c.cells;
}

/** `closedLoops`, for the drawing as it stands. */
export function closedLoopsOf(model: Model): Loop[] {
  const c = cached(model);
  c.closed ??= closedLoops(model);
  return c.closed;
}

/**
 * **The loop a signature's named entities form on their own** — the drawing
 * read as if it had those entities and no others (`findLoops`'s `only`). A
 * region is inside the loop `l1,l2,l3,l4` *is*, not inside whatever cells the
 * rest of the drawing has since cut it into: a line drawn across the plate
 * from edge to edge splits its face into two cells, and the plate's region is
 * still inside the four lines, which still close. Null where they no longer
 * close (a corner rounded away: the arc is a fifth member, found by
 * `regionValue` among the drawing's loops instead), or close twice over.
 */
export function namedLoop(model: Model, names: readonly string[]): Loop | null {
  const c = cached(model);
  const key = keyOf(names);
  let l = c.named.get(key);
  if (l === undefined) {
    if (names.some((n) => !model.entities.has(n))) l = null;
    else {
      let loops: Loop[];
      try {
        loops = findLoops(model, { crossings: false, only: new Set(names) });
      } catch {
        loops = [];
      }
      const whole = loops.filter((x) => loopKey(x) === key);
      l = whole.length === 1 ? whole[0] : null;
    }
    c.named.set(key, l);
  }
  return l;
}

// ---- small readers shared with operations.ts -------------------------------------------

/**
 * The point a fraction `t` along a line, arc or circle in its own direction —
 * loops.ts's measure of a span (a circle from its frame's +x, past 1 across
 * its seam).
 */
export function pointAlong(model: Model, name: string, t: number): number[] {
  const e = model.entities.get(name)!;
  if (e.kind === "line") {
    const [a, b] = [model.coords(e.refs[0]), model.coords(e.refs[1])];
    return a.map((x, i) => x + t * (b[i] - x));
  }
  const f = curveFrame(model, e);
  if (f) return arcPoint(f, t * f.sweep);
  // A curve laid out by a B-spline: the fraction taken along its parameter
  // range, as loops.ts cuts it.
  const path = curvePath(model, e);
  if (!path) throw new Error(`"${name}" cannot be laid out as it stands, so no point along it can be`);
  const [lo, hi] = domain(path.curve);
  return pointAt(path.curve, lo + t * (hi - lo));
}

/** A face as a step keeps it: the names of the members it runs along, once each. */
export function faceNames(loop: Loop): string[] {
  return [...new Set(loop.members.map((m) => m.name))];
}

/** A portion as `loops()` and the hover print it: `l1[p1→p9]`, in the entity's own direction; a crossing's end is `×`. */
export function memberText(m: ProfileMember): string {
  return typeof m === "string" ? m : `${m.name}[${m.from ?? "×"}→${m.to ?? "×"}]`;
}

/**
 * A loop named for a sentence: its one member (`c1`), or its first and last
 * as walked (`l1–l4`) — enough to find it on the drawing, short enough to
 * read in a refusal.
 */
export function loopLabel(loop: readonly ProfileMember[]): string {
  const names = loop.map(memberText);
  if (names.length === 1) return names[0];
  if (names.length === 2) return names.join(",");
  return `${names[0]}–${names[names.length - 1]}`;
}

/** A closed loop's key as a step spells it: the names, each once, sorted. */
export function keyOf(names: readonly string[]): string {
  return [...new Set(names)].sort().join(",");
}

/** A signature's loop, written for a sentence: `c1`, `l5–l8`. */
export function signatureLabel(names: readonly string[]): string {
  return names.length <= 2 ? names.join(",") : `${names[0]}–${names[names.length - 1]}`;
}

/** Two loops in one plane: parallel, and either's origin on the other's plane — `loopAround`'s tolerance. */
export function coplanarLoops(a: Pick<Loop, "plane"> & { area?: number }, b: Pick<Loop, "plane"> & { area?: number }): boolean {
  if (!parallel(a.plane.normal, b.plane.normal)) return false;
  const off = Math.abs(dot3(sub3(a.plane.origin, b.plane.origin), b.plane.normal));
  return off <= 1e-6 * Math.max(1, Math.sqrt(Math.abs(a.area ?? 0)), Math.sqrt(Math.abs(b.area ?? 0)));
}

/**
 * How many loops down from `outer` the loop `inner` lies — 1 for a child, 2
 * for a child's child — or 0 when it is not inside `outer` at all (itself
 * included). Odd is a hole of `outer`'s region by even-odd, even an island.
 */
export function depthBelow(all: Loop[], inner: number, outer: number): number {
  let d = 0;
  for (let p: number | null = inner; p !== null; p = all[p].parent, d++) if (p === outer) return d;
  return 0;
}

/**
 * Whether the loop at `inner` lies inside the loop at `outer` (and is not it):
 * a descendant in the containment tree, or else every member's midpoint inside
 * `outer`'s outline in its plane. The second, because the tree keeps only the
 * smallest container — a circle in a plate that a revolve's end face overlaps
 * has the end face for its parent, or nothing where their edges cross — and a
 * hole is inside its outline whatever else is drawn on the plane.
 */
export function within(model: Model, all: Loop[], inner: number, outer: number): boolean {
  if (inner === outer) return false;
  if (depthBelow(all, inner, outer) > 0) return true;
  if (!coplanarLoops(all[inner], all[outer])) return false;
  return cellInside(model, all[inner], all[outer]);
}

/**
 * How the cells of one sheet nest, for a region's reading: each cell's
 * smallest container among them — `findLoops`'s own parent where it has one
 * on the sheet, else the smallest cell of the sheet it lies inside
 * (`within`), since the tree keeps only what the arrangement cut: a face
 * that another lies along without crossing it (a revolve's end face laid in
 * the sketch's plane) has no parent there, and what is inside it would count
 * as a piece of its own.
 */
function sheetParents(model: Model, all: Loop[], sheet: readonly number[]): Map<number, number | null> {
  const parent = new Map<number, number | null>();
  for (const i of sheet) {
    const own = all[i].parent;
    if (own !== null && sheet.includes(own)) { parent.set(i, own); continue; }
    const around = sheet.filter((j) => j !== i && Math.abs(all[j].area) > Math.abs(all[i].area) && within(model, all, i, j))
      .sort((a, b) => Math.abs(all[a].area) - Math.abs(all[b].area));
    parent.set(i, around.length ? around[0] : null);
  }
  return parent;
}

/** How a set of faces nest: each one's smallest container among them. */
export function faceTree(model: Model, all: Loop[], nodes: readonly number[]): Map<number, number | null> {
  const parent = new Map<number, number | null>();
  for (const i of nodes) {
    const around = nodes.filter((j) => j !== i && within(model, all, i, j));
    around.sort((a, b) => Math.abs(all[a].area) - Math.abs(all[b].area) || a - b);
    parent.set(i, around[0] ?? null);
  }
  return parent;
}

/** How many faces of a tree down from `outer` the face `inner` is — 0 when it is not inside it. */
export function treeDepth(parent: ReadonlyMap<number, number | null>, inner: number, outer: number): number {
  let d = 0;
  for (let p: number | null = inner; p !== null; p = parent.get(p) ?? null, d++) if (p === outer) return d;
  return 0;
}

// ---- a cell against a closed loop -------------------------------------------------------

/**
 * Whether a cell's member runs along a loop's member of the same entity: the
 * cell's span within the loop's. Cells are cut everywhere closed loops are
 * (at every T) and at every crossing besides, so a cell's piece of an entity
 * is either within one piece of the loop's or on an entity the loop has not
 * got; it never straddles a loop's vertex.
 */
function along(model: Model, m: LoopMember, c: LoopMember): boolean {
  if (m.name !== c.name) return false;
  if (c.span === null) return true;
  if (m.span === null) return false;
  const TOL = 1e-7;
  const e = model.entities.get(m.name);
  // A closed entity's spans wrap past 1 across its seam, so a piece may be within the loop's a turn either way.
  const turns = e && isClosedEntity(e) ? [-1, 0, 1] : [0];
  return turns.some((k) => m.span![0] + k >= c.span![0] - TOL && m.span![1] + k <= c.span![1] + TOL);
}

/**
 * **Whether a cell lies inside a closed loop.** Where the cell runs along the
 * loop — one of its members is a piece of one of the loop's — the answer is
 * read off the two walks: both are counter-clockwise about their plane's
 * normal with their inside on the left, so the cell is inside exactly when it
 * walks the shared piece the way the loop does (the other way, when the two
 * planes' normals point opposite ways). Where it does not, the midpoint of
 * the cell's first member is strictly inside or strictly outside the loop,
 * since a cell's edge meets another entity only at a vertex, and `insideLoop`
 * says which. No sample ever lies on the loop, so no tolerance decides.
 */
export function cellInside(model: Model, cell: Loop, loop: Loop): boolean {
  const same = dot3(cell.plane.normal, loop.plane.normal) > 0;
  for (const m of cell.members) {
    const c = loop.members.find((x) => along(model, m, x));
    if (c) return (m.reversed === c.reversed) === same;
  }
  // No shared entity: the points of the cell's boundary decide — those not on
  // the loop's own outline, where a square drawn along a plate's edge has its
  // whole side (`onLoop`). Two loops of one drawing that share no entity and
  // no crossing are one inside the other or apart, and every point agrees;
  // the majority is for the degenerate case of a loop that touches another
  // tangentially and pokes out past it, which the drawing cuts nowhere.
  let ins = 0, outs = 0;
  let first: number[] | null = null;
  for (const p of samplesOf(model, cell)) {
    first ??= p;
    if (onLoop(model, loop, p)) continue;
    if (insideLoop(model, loop, p)) ins++;
    else outs++;
  }
  if (ins + outs === 0) return insideLoop(model, loop, first!);
  return ins > outs;
}

/**
 * A cell as one of `findLoops`'s lists has it: the same members over the same
 * spans — what tells "the same cell" across two readings of the drawing (a
 * profile found by one `findLoops` call, the cached cells of another).
 */
export function cellIndex(all: readonly Loop[], cell: Loop): number {
  const own = all.indexOf(cell);
  if (own >= 0) return own;
  const key = (l: Loop) => l.members.map((m) => (m.span ? `${m.name}@${m.span[0].toFixed(9)}-${m.span[1].toFixed(9)}` : m.name)).sort().join(",");
  const want = key(cell);
  return all.findIndex((l) => coplanarLoops(l, cell) && key(l) === want);
}

/**
 * A region's signature, as a step keeps it: the loops it is inside and
 * outside, each as its members' names, and the side of each open curve that
 * cut its face (`sides`, model.ts's `RegionStep`).
 */
export interface Signature {
  inside: string[][];
  outside: string[][];
  sides?: [string, RegionSide][];
}

/**
 * **Which side of an open curve a cell lies**, seen down `normal`: a line's
 * `left` or `right` of its own direction, an arc's `in` or `out` of its whole
 * circle — by the majority of the cell's boundary points off the curve's
 * own carrier, as `cellInside` judges a loop. Null for a curve with no side
 * (a spline, an ellipse), or one that is gone.
 */
export function sideOf(model: Model, cell: Loop, name: string, normal: readonly number[]): RegionSide | null {
  const e = model.entities.get(name);
  if (!e) return null;
  let test: ((p: number[]) => number) | null = null;
  if (e.kind === "line") {
    const [a, b] = e.refs.map((p) => lift3(model.coords(p)));
    const d = sub3(b, a);
    const len = Math.hypot(...d);
    if (len === 0) return null;
    test = (p) => {
      const w = sub3(lift3(p), a);
      const c = [d[1] * w[2] - d[2] * w[1], d[2] * w[0] - d[0] * w[2], d[0] * w[1] - d[1] * w[0]];
      return dot3(c, [...normal]) / len;
    };
  } else if (e.kind === "arc" || e.kind === "circle") {
    const f = curveFrame(model, e);
    if (!f) return null;
    test = (p) => f.r - Math.hypot(...sub3(lift3(p), f.center));
  } else {
    return null;
  }
  const tol = 1e-6 * Math.max(1, Math.sqrt(Math.abs(cell.area)));
  let pos = 0, neg = 0;
  for (const p of samplesOf(model, cell)) {
    const v = test(p);
    if (Math.abs(v) <= tol) continue;
    if (v > 0) pos++;
    else neg++;
  }
  if (pos === neg) return null;
  if (e.kind === "line") return pos > neg ? "left" : "right";
  return pos > neg ? "in" : "out";
}

/** Whether a cell lies on `side` of the open curve `name` — or the curve is gone, which constrains nothing. */
export function onSide(model: Model, cell: Loop, name: string, side: RegionSide, normal: readonly number[]): boolean {
  if (!model.entities.has(name)) return true;
  const now = sideOf(model, cell, name, normal);
  return now === null || now === side;
}

/**
 * The open curves that cut a cell without closing a loop — bounding it at a
 * crossing and in no closed loop of the drawing (`closed`): a plate's edge
 * that a free line crosses is in the plate's loop, and is not one. Those
 * with a side first, and those with none (a spline, an ellipse).
 */
function cutters(model: Model, cell: Loop, closed: readonly Loop[]): { sided: string[]; sideless: string[] } {
  const sided: string[] = [], sideless: string[] = [];
  const looped = new Set(closed.flatMap((l) => l.members.map((m) => m.name)));
  for (const m of cell.members) {
    const cut = (v: string | null) => v !== null && isVirtual(model, v);
    if (!cut(m.from) && !cut(m.to)) continue;
    const e = model.entities.get(m.name);
    if (!e || isClosedEntity(e) || looped.has(m.name)) continue;
    const list = e.kind === "line" || e.kind === "arc" ? sided : sideless;
    if (!list.includes(m.name)) list.push(m.name);
  }
  return { sided, sideless };
}

/**
 * **The signature of a cell**: of the closed loops in its plane, which it is
 * inside and which outside. What a press records (operations.ts, `region`),
 * read off the cell the press landed in — so the owner's lens is inside `c1`
 * and inside `l5,l6,l7,l8`, and the plate round it is inside the one and
 * outside the other. `closed` is every closed loop of the drawing; those in
 * other planes are left out.
 */
export function cellSignature(model: Model, closed: readonly Loop[], cell: Loop): Signature {
  const sig: Signature = { inside: [], outside: [] };
  for (const loop of closed) {
    if (!coplanarLoops(loop, cell)) continue;
    (cellInside(model, cell, loop) ? sig.inside : sig.outside).push(sortedNames(loop));
  }
  return sig;
}

function sortedNames(loop: Loop): string[] {
  return [...new Set(loop.members.map((m) => m.name))].sort();
}

/**
 * **The signature of a face**: the cell's (`cellSignature`), kept to the loops
 * that bound it.
 *
 * - *Inside*: of the loops the cell is inside of, the innermost — those with
 *   no other of them inside. The lens is inside the circle and inside the
 *   plate's outline, and neither is inside the other, so both stay; a border
 *   drawn round the whole sheet holds everything inside the plate already,
 *   says nothing more, and would make the region's life hang on it.
 * - *Outside*: of the loops the cell is outside of, those that share an entity
 *   with the cell's boundary — a loop that crosses the face's outline, since
 *   what is outside it is part of what the face is. One nested wholly inside
 *   the face shares none: a face is a loop's whole area until a step names
 *   what is inside it (operations.ts, `region`). One elsewhere on the sheet
 *   shares none either, and has nothing to do with this face.
 */
export function faceSignature(model: Model, closed: readonly Loop[], cell: Loop, normal: readonly number[] = cell.plane.normal): Signature {
  const sheet = closed.filter((l) => coplanarLoops(l, cell));
  const containing = sheet.filter((l) => cellInside(model, cell, l));
  // One containing loop wholly inside another: they share no entity, no cell
  // of the drawing runs along both (two loops that cross do, where they
  // cross — the lens runs along the circle and the plate's edge, and
  // neither of those is inside the other), and a point of the one is inside
  // the other.
  const all = cellsOf(model);
  const namesOf = (l: Loop) => new Set(l.members.map((m) => m.name));
  const touch = (p: Set<string>, q: Set<string>) => [...p].some((n) => q.has(n))
    || all.some((c) => c.members.some((m) => p.has(m.name)) && c.members.some((m) => q.has(m.name)));
  const wholly = (inner: Loop, outer: Loop) => !touch(namesOf(inner), namesOf(outer)) && cellInside(model, inner, outer);
  const innermost = containing.filter((l) => !containing.some((o) => o !== l && wholly(o, l)));
  const names = new Set(cell.members.map((m) => m.name));
  const outside = sheet.filter((l) => !containing.includes(l) && l.members.some((m) => names.has(m.name)));
  // The open curves that cut the face without closing a loop — a line drawn
  // across it with a free end, an arc through it — and which side of each
  // the face is on: what tells the two halves of a split face apart, and
  // follows the line as it moves.
  const sides: [string, RegionSide][] = [];
  for (const n of cutters(model, cell, closed).sided) {
    const s = sideOf(model, cell, n, normal);
    if (s !== null) sides.push([n, s]);
  }
  return { inside: innermost.map(sortedNames), outside: outside.map(sortedNames), ...(sides.length ? { sides } : {}) };
}

/** A few points along each member of a loop — what a sampling question about it is asked of. */
function samplesOf(model: Model, loop: Loop): number[][] {
  const out: number[][] = [];
  for (const m of loop.members) {
    for (const f of [0.5, 0.25, 0.75, 0.1, 0.9]) {
      out.push(pointAlong(model, m.name, m.span ? m.span[0] + f * (m.span[1] - m.span[0]) : f));
    }
  }
  return out;
}

/**
 * **The signature of a closed loop given whole** where it is no one cell of
 * the drawing — a circle drawn across a lid's edge and typed as the profile
 * `[["c5"]]`, which the edge splits into two cells: inside the loop itself
 * and the loops wholly round it (a loop it crosses is neither round it nor
 * inside it), outside nothing. Its cells are every cell inside it, so the
 * whole circle is cut, as typed.
 */
export function loopSignature(model: Model, closed: readonly Loop[], loop: Loop): Signature {
  const sheet = closed.filter((l) => l !== loop && coplanarLoops(l, loop));
  const all = cellsOf(model);
  const namesOf = (l: Loop) => new Set(l.members.map((m) => m.name));
  const touch = (p: Set<string>, q: Set<string>) => [...p].some((n) => q.has(n))
    || all.some((c) => c.members.some((m) => p.has(m.name)) && c.members.some((m) => q.has(m.name)));
  const round = sheet.filter((l) => !touch(namesOf(loop), namesOf(l)) && cellInside(model, loop, l));
  const innermost = round.filter((l) => !round.some((o) => o !== l && !touch(namesOf(o), namesOf(l)) && cellInside(model, o, l)));
  return { inside: [sortedNames(loop), ...innermost.map(sortedNames)], outside: [] };
}

/**
 * **The cells a signature picks out**, among `all`: those in the plane of its
 * loops, inside every loop it is inside and outside every one it is outside —
 * each loop the one its names form (`namedLoop`), or else the loops of the
 * drawing made of those names and more (a corner since rounded). Null where
 * a loop it is inside of cannot be found, so the caller says so by name.
 */
export function signatureCells(model: Model, all: readonly Loop[], closed: readonly Loop[], sig: Signature,
                               plane?: Loop["plane"], normal?: readonly number[]): { cells: number[]; loops: Loop[] } | null {
  const loops: Loop[] = [];
  const ins: Loop[][] = [];
  for (const names of sig.inside) {
    const found = findNamed(model, closed, names);
    if (!found.length) return null;
    ins.push(found);
    loops.push(...found);
  }
  const outs = sig.outside.flatMap((names) => findNamed(model, closed, names));
  loops.push(...outs);
  const first = plane ?? loops[0]?.plane;
  if (!first) return null;
  const n = normal ?? first.normal;
  const cells = all.map((_, i) => i).filter((i) => coplanarLoops(all[i], { plane: first })
    && ins.every((found) => found.some((l) => cellInside(model, all[i], l))) && outs.every((l) => !cellInside(model, all[i], l))
    && (sig.sides ?? []).every(([c, s]) => onSide(model, all[i], c, s, n)));
  return { cells, loops };
}

/**
 * **The cells a press cannot be told from**: those its signature picks out
 * besides the pressed cell and the cells inside it. A face cut by a curve
 * with no side — a spline, an ellipse — gives the cells either side of it
 * one signature between them; a region made of either would be both, and a
 * press there is refused in these words rather than made of the wrong thing
 * (`region`, operations.ts).
 */
export function alike(model: Model, all: Loop[], closed: readonly Loop[], index: number, sig: Signature, normal?: readonly number[]): number[] {
  const picked = signatureCells(model, all, closed, sig, all[index].plane, normal);
  if (!picked) return [];
  return picked.cells.filter((i) => i !== index && !within(model, all, i, index));
}

/** The refusal for a press the drawing cannot tell from `others` (`alike`). */
export function alikeRefusal(model: Model, all: Loop[], index: number, others: readonly number[]): string {
  const name = (i: number) => loopLabel(all[i].members.map((m) => m.name));
  const { sideless } = cutters(model, all[index], closedLoopsOf(model));
  const why = sideless.length
    ? `${sideless.join(", ")} cuts the face without closing a loop, and a ${sideless.map((n) => model.entities.get(n)?.kind ?? "curve").join("/")} has no side. `
      + "Hold its ends on the edges it crosses, and each piece is a loop of its own"
    : "A region is inside the drawing's closed loops, outside others and on a side of each line or arc across it, and both faces answer alike";
  return `the face ${name(index)} cannot be told from ${others.map(name).join(", ")} — ${why}`;
}

/**
 * A signature's loop as the drawing stands: the loop its names form on their
 * own (`namedLoop`); else the loops of the drawing made of those names **and
 * more** — a corner of it rounded or cut adds an arc or a line to the loop,
 * and a loop with every recorded member in it is that loop grown, not
 * another. Empty where no loop has them all.
 */
export function findNamed(model: Model, closed: readonly Loop[], names: readonly string[]): Loop[] {
  const own = namedLoop(model, names);
  if (own) return [own];
  const key = keyOf(names);
  const exact = closed.filter((l) => loopKey(l) === key);
  if (exact.length) return exact;
  return closed.filter((l) => {
    const has = new Set(l.members.map((m) => m.name));
    return names.every((n) => has.has(n));
  });
}

// ---- the chain evaluated -----------------------------------------------------------------

/**
 * A region as the drawing stands: the cells it covers, how they nest, and
 * where each later step's loop is (null for one gone).
 *
 * **Only the loops a region names are its own.** The first step's signature
 * names every closed loop that was in the plane when it was made; a loop
 * drawn since is in neither list and is part of whatever cell it lies in —
 * which is what "nothing more until an operation names it" means — and each
 * later step names one loop more. The nesting is `findLoops`'s own: a cell
 * whose outline lies wholly inside another's is that one's child.
 */
export interface RegionValue {
  /** The cells, `findLoops`'s. */
  all: Loop[];
  /** The drawing's closed loops. */
  closed: Loop[];
  /** Each step's loop among `closed` — the first step's, its first inside loop — or null for one that is gone. */
  loops: (Loop | null)[];
  /** Each coplanar cell's smallest container among the coplanar cells, or null for an outermost one. */
  parent: Map<number, number | null>;
  cells: Set<number>;
  /** The plane the region lies in now. */
  plane: { origin: number[]; normal: number[] };
  /** The keys (`keyOf`) of every loop the region names — its signature's and its steps' — what a click inside is judged against (`regionHolds`). */
  named: Set<string>;
}

/**
 * The region's first step's signature. A region from a file older than 26 has
 * none until it is read off the saved drawing (`settleSignature`) — tried here
 * when it has not been yet, since a file saved mid-settle (the owner's, before
 * bug 84) can have its circle off its face until the first solve brings it
 * back, and the first read after that is the first that can tell.
 */
function signatureOf(model: Model, r: RegionEntry, first: RegionStep): Signature {
  if (!first.inside || !first.outside) {
    const sig = settleSignature(model, r.name);
    if (!sig) {
      throw new Error(`${r.name} has no signature yet — its first face ${loopLabel(first.face)} is not in the drawing as it stands, `
        + "and a region from a file older than 26 is read off the face its entry names once it is back");
    }
    return sig;
  }
  return { inside: first.inside, outside: first.outside, ...(first.sides ? { sides: first.sides } : {}) };
}

/**
 * **A region from a file older than 26 given its signature**, once the saved
 * drawing is back (persist.ts, or the first read that finds its face): the
 * cell its first step's face names — the innermost holding the point it was
 * pressed at, where it kept one; else, as that build chose, the one made of
 * exactly the outline a feature on it cut, or the one keeping the most of the
 * face's names — read against the drawing's closed loops (`faceSignature`),
 * written into the step and into the `region` entry of the journal that made
 * it, so the file saved next carries it. Null, and the step left as it is,
 * where no such cell can be found (the face is not in the drawing): the region
 * is then refused by name, as that build refused one whose first face was gone.
 */
export function settleSignature(model: Model, name: string): Signature | null {
  const r = model.regionEntry(name);
  const first = r.steps[0];
  if (first.inside && first.outside) return { inside: first.inside, outside: first.outside };
  let all: Loop[];
  try {
    all = cellsOf(model);
  } catch {
    return null;
  }
  const axes = planeAxes(model, r.frame);
  if (!axes) return null;
  // The cells with every name of the face — the face as that build saw it,
  // or the same face with a corner since rounded. A cell with only some of
  // them is not it: the owner's file, saved before its circle had settled
  // onto the plate, has the plate's face but not yet the lens the cut names,
  // and the plate is not the lens.
  const named = first.face.map(memberName);
  const whole = all.map((_, i) => i).filter((i) => {
    const has = new Set(all[i].members.map((m) => m.name));
    return named.every((n) => has.has(n));
  });
  // In the region's plane where any is; a free profile turned off its frame
  // (the owner's plate, tilted 0.9° off the origin's) is found where it lies.
  const level = whole.filter((i) => parallel(all[i].plane.normal, axes.n));
  let mine = level.length ? level : whole;
  if (mine.length > 1 && first.at) {
    // The point as the plane now stands, dropped onto each candidate's sheet
    // (the region's frame may be one the face is only parallel to).
    const world = axes.origin.map((o, i) => o + first.at![0] * axes.u[i] + first.at![1] * axes.v[i]);
    const held = mine.filter((i) => {
      const { origin, normal } = all[i].plane;
      const off = dot3(sub3(lift3(world), origin), normal);
      return insideLoop(model, all[i], lift3(world).map((c, k) => c - off * normal[k]));
    }).sort((a, b) => Math.abs(all[a].area) - Math.abs(all[b].area));
    if (held.length) mine = [held[0]];
  }
  // A feature on the region carries the outline that build cut — the lens
  // itself, where the count would take the plate round it (bug 87's file,
  // which has no point): the cell made of exactly those members is its face.
  // Two cells of the same members (the lens inside the plate and the sliver
  // of circle outside it) are told apart by the region's own first face, the
  // one inside the loop that face was in.
  if (mine.length > 1) {
    const recorded = model.featuresOnRegion(name).map((f) => keyOf(f.loops[0].map(memberName)));
    const same = mine.filter((i) => recorded.includes(keyOf(all[i].members.map((m) => m.name))));
    if (same.length) mine = same;
  }
  if (mine.length > 1) {
    const was = new Set(first.face.map(memberName));
    const kept = (i: number) => all[i].members.filter((m) => was.has(m.name)).length;
    const most = Math.max(...mine.map(kept));
    mine = mine.filter((i) => kept(i) === most);
  }
  if (mine.length > 1) {
    // Still several: the one inside the most closed loops of the sheet — a
    // cut's face lies inside the body's outline, the sliver beyond it does not.
    const closed = closedLoopsOf(model);
    const depth = (i: number) => faceSignature(model, closed, all[i]).inside.length;
    const deepest = Math.max(...mine.map(depth));
    mine = mine.filter((i) => depth(i) === deepest);
  }
  if (mine.length !== 1) return null;
  const sig = faceSignature(model, closedLoopsOf(model), all[mine[0]], axes.n);
  if (!sig.inside.length) return null;
  first.inside = sig.inside;
  first.outside = sig.outside;
  if (sig.sides) first.sides = sig.sides;
  // The entry that made the region, found by what it says — a `region` with
  // this member, plane and face and no signature yet — given the signature.
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const entry = model.journal.find((e) => e.op === "region" && e.args.length < 5 && e.args[0] === first.member && e.args[1] === r.frame
    && same(e.args[2], first.face) && same(e.args[3] ?? null, first.at ?? null));
  if (entry) entry.args = [first.member, r.frame, first.face, first.at ?? null, sig];
  model.revision++;
  return sig;
}

/**
 * Evaluates a region's chain against the drawing as it stands — `steps` in
 * place of its own when a caller asks what the region would be without some.
 * A loop of the first step's `inside` gone is a refusal by name, as a
 * feature's outline gone is; an `outside` loop gone constrains nothing, and
 * a later step whose loop is gone does nothing until it is back.
 */
export function regionValue(model: Model, name: string, all: Loop[] = cellsOf(model), steps?: readonly RegionStep[],
                            closed: Loop[] = closedLoopsOf(model)): RegionValue {
  const r = model.regionEntry(name);
  const chain = steps ?? r.steps;
  const sig = signatureOf(model, r, chain[0]);
  const axes = planeAxes(model, r.frame);
  if (!axes) throw new Error(`"${r.frame}" has collapsed — ${r.name} has no plane for its faces to lie in`);
  // Each loop by its names (`findNamed`). Several loops grown from one name
  // and the region inside of it cannot be told apart, and the region says so
  // rather than choose; a loop it is outside of is outside every one of them.
  // A free profile turned off its frame is found wherever it now lies
  // (docs/plans/profiles-held.md).
  const found = (names: readonly string[]): Loop[] => findNamed(model, closed, names);
  const ins = sig.inside.map((names) => {
    const hits = found(names);
    const level = hits.length > 1 ? hits.filter((l) => parallel(l.plane.normal, axes.n)) : hits;
    const l = (level.length === 1 ? level : hits).length === 1 ? (level.length === 1 ? level : hits)[0] : null;
    if (!l) {
      if (hits.length > 1) {
        throw new Error(`${r.name}'s loop ${signatureLabel(names)} is ${hits.length} loops of the drawing now — `
          + `${hits.map((x) => loopLabel(x.members.map((m) => m.name))).join("; ")} — and ${r.name} cannot tell which it is inside of`);
      }
      throw new Error(`${r.name}'s loop ${signatureLabel(names)} is gone — ${names[0]} is in no closed loop now. `
        + `Close the loop again, or del("${r.name}")`);
    }
    return l;
  });
  const outs = sig.outside.flatMap(found);
  const named = new Set([...sig.inside, ...sig.outside].map(keyOf));
  for (const l of [...ins, ...outs]) named.add(loopKey(l));
  const first = ins[0] ?? outs[0] ?? null;
  if (!first) throw new Error(`${r.name}'s signature names no loop of the drawing — ${r.name} lies nowhere`);
  const plane = { origin: first.plane.origin, normal: first.plane.normal };
  // The cells in the region's plane; the nesting findLoops read among them.
  const sheet = all.map((_, i) => i).filter((i) => coplanarLoops(all[i], first));
  const parent = sheetParents(model, all, sheet);
  const inside = new Map<Loop, Map<number, boolean>>();
  const isIn = (i: number, loop: Loop): boolean => {
    let m = inside.get(loop);
    if (!m) { m = new Map(); inside.set(loop, m); }
    let v = m.get(i);
    if (v === undefined) { v = cellInside(model, all[i], loop); m.set(i, v); }
    return v;
  };
  // Inside every loop it is inside of, outside every one it is outside of,
  // and on the recorded side of each open curve across it — a curve since
  // gone constrains nothing, as a loop it is outside of does.
  let cells = new Set(sheet.filter((i) => ins.every((l) => isIn(i, l)) && outs.every((l) => !isIn(i, l))
    && (sig.sides ?? []).every(([c, s]) => onSide(model, all[i], c, s, axes.n))));
  const loops: (Loop | null)[] = [first];
  for (const step of chain.slice(1)) {
    const names = step.face.map(memberName);
    named.add(keyOf(names));
    const hits = found(names).filter((l) => coplanarLoops(l, first));
    const l = hits.length === 1 ? hits[0] : null;
    loops.push(l);
    if (!l) continue;
    named.add(loopKey(l));
    if (step.op === "subtract") cells = new Set([...cells].filter((i) => !isIn(i, l)));
    else if (step.op === "add") cells = new Set([...cells, ...sheet.filter((i) => isIn(i, l))]);
    else if (step.op === "intersect") cells = new Set([...cells].filter((i) => isIn(i, l)));
  }
  return { all, closed, loops, parent, cells, plane, named };
}

/** The area of a region's cells: each cell's outline less the cells just inside it. */
export function cellsArea(v: Pick<RegionValue, "all" | "parent" | "cells">): number {
  let a = 0;
  for (const c of v.cells) {
    a += Math.abs(v.all[c].area);
    for (const [k, p] of v.parent) if (p === c) a -= Math.abs(v.all[k].area);
  }
  return a;
}

/** A region's area, as the drawing stands. */
export function regionArea(model: Model, name: string): number {
  return cellsArea(regionValue(model, name));
}

/**
 * Whether a world point is in a region — **the innermost loop of the drawing
 * that holds the point decides**, and it must be one of the region's cells.
 * What a click inside asks of a region.
 *
 * Innermost of *every* cell in the region's plane, not only of the region's
 * own: a circle drawn inside a plate's sketch after the plate was made is a
 * cell of its own inside the region and no part of it, and a tap inside
 * that circle means the circle. Judged among the region's cells alone, the
 * region held the tap, the Cut tool took the whole plate's region, and the
 * cut removed the whole plate — which the kernel refused, so the body stood
 * unchanged and "extrude cut doesn't work" (the owner, 2026-11-23,
 * browser-only bug 81).
 */
export function regionHolds(model: Model, v: RegionValue, world: number[]): boolean {
  let best: number | null = null;
  for (let i = 0; i < v.all.length; i++) {
    if (!insideLoop(model, v.all[i], world)) continue;
    if (best === null || Math.abs(v.all[i].area) < Math.abs(v.all[best].area)) best = i;
  }
  if (best === null || !v.cells.has(best)) return false;
  // Inside a closed loop the region does not name — one drawn since — the
  // point means that loop, not the region: the region is part of what is
  // there, but the loop is drawn and nothing more until a step names it.
  for (const l of v.closed) {
    if (!coplanarLoops(l, v.all[best]) || v.named.has(loopKey(l))) continue;
    if (insideLoop(model, l, world)) return false;
  }
  return true;
}

/**
 * The region a world point is in — the latest made whose cells hold the loop
 * around the point — or null. What a feature tool asks of a click: inside a
 * region, the click takes the region; anywhere else, the face. A hidden
 * region is not on screen to be clicked, and one that cannot be found as the
 * drawing stands holds nothing.
 */
export function regionAtPoint(model: Model, world: number[], all: Loop[] = cellsOf(model)): string | null {
  if (!model.regions.size) return null;
  for (const name of [...model.regions.keys()].reverse()) {
    if (model.hidden.has(name)) continue;
    try {
      if (regionHolds(model, regionValue(model, name, all), world)) return name;
    } catch {
      // a region whose loops are gone, or not yet read, holds nothing
    }
  }
  return null;
}

// ---- the boundary ------------------------------------------------------------------------

/** Why a region has no outline to stand a feature on: empty, as the drawing stands. */
export function emptyReason(name: string): string {
  return `${name} is empty as the drawing stands — nothing lies inside every loop it is inside of and outside every loop it is outside of`;
}

/**
 * The loops a region's profile is made of — `all` with any merged outline
 * appended, and the indices into it, the outline first — or the refusal that
 * says why no feature can stand on it: empty, or more than one piece.
 */
export function regionBoundary(model: Model, name: string, v: RegionValue): { all: Loop[]; loops: number[] } {
  const { all, cells, parent } = v;
  if (!cells.size) throw new Error(emptyReason(name));
  const up = (i: number) => parent.get(i) ?? null;
  const inB = (i: number) => cells.has(i) !== (up(i) !== null && cells.has(up(i)!));
  const B = [...parent.keys()].filter(inB).sort((a, b) => a - b);
  const counts = new Map<string, number>();
  for (const i of B) for (const nm of faceNames(all[i])) counts.set(nm, (counts.get(nm) ?? 0) + 1);
  const shared = [...counts.values()].some((k) => k > 1);
  const above = (i: number) => {
    for (let p = up(i); p !== null; p = up(p)) if (B.includes(p)) return true;
    return false;
  };
  const tops = B.filter((i) => !above(i));
  if (!shared && tops.length === 1) return { all, loops: [tops[0], ...B.filter((i) => i !== tops[0])] };
  const pieces = shared ? mergedBoundary(model, all, B, cells) : B.map((i) => ({ loop: all[i], outer: !above(i) }));
  const outers = pieces.filter((m) => m.outer);
  if (outers.length !== 1) {
    const said = outers.map((m) => loopLabel(m.loop.members.map((x) => x.name))).join("; ");
    throw new Error(`${name} is ${outers.length} separate pieces — ${said}. A feature stands on one outline and the loops `
      + "inside it: make a region of each piece, or add the face that joins them");
  }
  const ext = [...all];
  const at = (l: Loop) => {
    const i = all.indexOf(l);
    if (i >= 0) return i;
    ext.push(l);
    return ext.length - 1;
  };
  return { all: ext, loops: [at(outers[0].loop), ...pieces.filter((m) => !m.outer).map((m) => at(m.loop))] };
}

/**
 * The boundary of cells whose loops share edges: every boundary loop's pieces,
 * cut at every vertex any of them has, each walked the way its cell's inside
 * is on its left (a hole's loop backwards) — and a piece walked both ways is
 * an edge between two cells of the region, inside it, and cancels. What is
 * left is walked vertex to vertex into closed loops; counter-clockwise ones
 * are outlines, clockwise ones holes. Each is a `Loop` like findLoops's, its
 * members as long as the walk lets them be, so a profile is made of it as of
 * any other.
 */
function mergedBoundary(model: Model, all: Loop[], B: number[], cells: ReadonlySet<number>): { loop: Loop; outer: boolean }[] {
  const plane = all[B[0]].plane;
  const closed = (name: string) => {
    const e = model.entities.get(name);
    return !!e && isClosedEntity(e);
  };
  const TOL = 1e-7;
  const norm = (name: string, t: number) => (closed(name) ? ((t % 1) + 1) % 1 : t);
  const near = (name: string, a: number, b: number) => {
    const d = Math.abs(norm(name, a) - norm(name, b));
    return d < TOL || (closed(name) && Math.abs(d - 1) < TOL);
  };
  // Every vertex along each entity, by its parameter.
  const marks = new Map<string, { t: number; v: string }[]>();
  const mark = (name: string, t: number, v: string | null) => {
    if (v === null) return;
    const list = marks.get(name) ?? [];
    if (!list.some((x) => near(name, x.t, t))) list.push({ t: norm(name, t), v });
    marks.set(name, list);
  };
  for (const i of B) {
    for (const m of all[i].members) {
      const [a, b] = m.span ?? [0, 1];
      const [start, end] = m.reversed ? [m.to, m.from] : [m.from, m.to];
      mark(m.name, a, start);
      mark(m.name, b, end);
    }
  }
  const vertexAt = (name: string, t: number): string | null => (marks.get(name) ?? []).find((x) => near(name, x.t, t))?.v ?? null;
  // Cut into atomic pieces, and count each piece's walks.
  interface Piece { name: string; t0: number; t1: number; v0: string | null; v1: string | null; n: number }
  const pieces = new Map<string, Piece>();
  for (const i of B) {
    const o = cells.has(i) ? 1 : -1;
    for (const m of all[i].members) {
      let [a, b] = m.span ?? [0, 1];
      const own = marks.get(m.name) ?? [];
      // A whole circle another loop cuts starts at a cut, so its pieces have vertices.
      if (m.span === null && closed(m.name) && own.length) [a, b] = [own[0].t, own[0].t + 1];
      const dir = (m.reversed ? -1 : 1) * o;
      const cuts = own.flatMap((x) => (closed(m.name) ? [x.t - 1, x.t, x.t + 1] : [x.t]))
        .filter((t) => t > a + TOL && t < b - TOL).sort((x, y) => x - y);
      const ts = [a, ...cuts, b];
      for (let k = 0; k + 1 < ts.length; k++) {
        const key = `${m.name}@${norm(m.name, ts[k]).toFixed(6)}`;
        const p = pieces.get(key) ?? { name: m.name, t0: ts[k], t1: ts[k + 1], v0: vertexAt(m.name, ts[k]), v1: vertexAt(m.name, ts[k + 1]), n: 0 };
        p.n += dir;
        pieces.set(key, p);
      }
    }
  }
  // What is left, walked: from its start vertex to its end the way its count says.
  interface Walk { name: string; t0: number; t1: number; dir: 1 | -1; from: string | null; to: string | null }
  const left: Walk[] = [...pieces.values()].filter((p) => p.n !== 0).map((p): Walk => (p.n > 0
    ? { name: p.name, t0: p.t0, t1: p.t1, dir: 1, from: p.v0, to: p.v1 }
    : { name: p.name, t0: p.t0, t1: p.t1, dir: -1, from: p.v1, to: p.v0 }));
  const used = new Set<number>();
  const cycles: Walk[][] = [];
  for (let s = 0; s < left.length; s++) {
    if (used.has(s)) continue;
    used.add(s);
    const cycle = [left[s]];
    if (left[s].from === null) { cycles.push(cycle); continue; } // a whole circle
    let at = left[s].to;
    while (at !== left[s].from) {
      const next = left.findIndex((w, k) => !used.has(k) && w.from === at);
      if (next < 0) throw new Error("a region's merged outline does not close — its faces meet where no vertex joins them");
      used.add(next);
      cycle.push(left[next]);
      at = left[next].to;
    }
    cycles.push(cycle);
  }
  // Consecutive pieces of one entity walked one way are one member.
  const follows = (prev: Walk, w: Walk) => prev.name === w.name && prev.dir === w.dir
    && (w.dir > 0 ? near(w.name, prev.t1, w.t0) : near(w.name, prev.t0, w.t1));
  const join = (prev: Walk, w: Walk) => {
    if (w.dir > 0) prev.t1 += w.t1 - w.t0;
    else prev.t0 -= w.t1 - w.t0;
    prev.to = w.to;
  };
  return cycles.map((cycle) => {
    const runs: Walk[] = [];
    for (const w of cycle) {
      const prev = runs.at(-1);
      if (prev && follows(prev, w)) join(prev, w);
      else runs.push({ ...w });
    }
    if (runs.length > 1 && follows(runs.at(-1)!, runs[0])) {
      const last = runs.pop()!;
      join(last, runs[0]);
      last.to = runs[0].to;
      runs[0] = last;
    }
    const members: LoopMember[] = runs.map((w) => {
      let [t0, t1] = [w.t0, w.t1];
      if (t0 < 0) [t0, t1] = [t0 + 1, t1 + 1];
      const whole = w.from === null || (closed(w.name) ? Math.abs(t1 - t0 - 1) < TOL : Math.abs(t0) < TOL && Math.abs(t1 - 1) < TOL);
      if (whole && closed(w.name)) return { name: w.name, reversed: w.dir < 0, from: null, to: null, span: null };
      return { name: w.name, reversed: w.dir < 0, from: w.from, to: w.to, span: whole ? null : [t0, t1] };
    });
    // Signed area about the plane's normal, from points along the walk.
    const pts: number[][] = [];
    for (const m of members) {
      const [a, b] = m.span ?? [0, 1];
      const k = 24;
      for (let j = 0; j < k; j++) {
        const t = m.reversed ? b - ((b - a) * j) / k : a + ((b - a) * j) / k;
        const d = sub3(lift3(pointAlong(model, m.name, t)), plane.origin);
        pts.push([dot3(d, plane.u), dot3(d, plane.v)]);
      }
    }
    let area = 0;
    for (let j = 0; j < pts.length; j++) {
      const [x0, y0] = pts[j], [x1, y1] = pts[(j + 1) % pts.length];
      area += x0 * y1 - x1 * y0;
    }
    area /= 2;
    return { loop: { members, plane, area, parent: null, children: [] }, outer: area > 0 };
  });
}

// ---- loops as a profile's members ----------------------------------------------------------

/**
 * Loops chosen one by one — `indices` into `all`, the outline first — as a
 * profile's members: a whole member by its name, and a member that is part of
 * its entity as a `Portion` between the vertices it runs between, **in the
 * entity's own direction** (loops.ts's `memberLabel` order), whichever way
 * the loop walks it — with the part of the entity as `span`, for whatever
 * lays the part out. A crossing among those vertices keeps its key here
 * (`isVirtual`), for the walk; `crossings` says where each is now. Neither
 * is ever journalled (model.ts's `Portion`).
 */
export function regionMembers(model: Model, all: Loop[], indices: readonly number[]): { loops: ProfileMember[][]; crossings: Map<string, number[]> } {
  const crossings = new Map<string, number[]>();
  const loops = indices.map((i) => all[i].members.map((m): ProfileMember => {
    if (m.span === null) return m.name;
    const [from, to] = m.reversed ? [m.to!, m.from!] : [m.from!, m.to!];
    [from, to].forEach((v, k) => {
      if (isVirtual(model, v) && !crossings.has(v)) crossings.set(v, pointAlong(model, m.name, m.span![k]));
    });
    const p: Portion = { name: m.name, from, to, span: [m.span[0], m.span[1]] };
    return p;
  }));
  return { loops, crossings };
}

/**
 * A found loop started and walked as the record's loop sharing members with it
 * was — from the first of those members, the same way round — so a rounded
 * corner reads `l1,a1,l2,l3,l4` where the record read `l1,l2,l3,l4`, rather
 * than wherever findLoops happened to begin. Order, not identity: the walk is
 * read off the joins either way. What keeps the kernel's numbering of a
 * feature's walls (`e1.m3`, the third member) the record's, so a face named
 * by its place is the face the record means.
 */
export function alignedTo(loop: ProfileMember[], old: readonly (readonly ProfileMember[])[]): ProfileMember[] {
  const names = loop.map(memberName);
  const ref = old.find((o) => o.some((m) => names.includes(memberName(m))));
  if (!ref) return loop;
  const order = ref.map(memberName).filter((n) => names.includes(n));
  const start = names.indexOf(order[0]);
  const forward = [...loop.slice(start), ...loop.slice(0, start)];
  const back = [forward[0], ...forward.slice(1).reverse()];
  const rising = (l: ProfileMember[]) => {
    const at = order.map((n) => l.findIndex((m) => memberName(m) === n));
    return at.filter((x, i) => i > 0 && x > at[i - 1]).length;
  };
  return rising(back) > rising(forward) ? back : forward;
}

/**
 * Found loops in the record's order: the outline first as found, then each
 * inner loop where the record's loop sharing its members stands, the rest
 * after — each walked as the record walked it (`alignedTo`).
 */
export function alignedLoops(found: ProfileMember[][], record: readonly (readonly ProfileMember[])[]): ProfileMember[][] {
  const place = (l: ProfileMember[]) => {
    const names = new Set(l.map(memberName));
    const k = record.findIndex((o, i) => i > 0 && o.some((m) => names.has(memberName(m))));
    return k < 0 ? record.length + 1 : k;
  };
  const inner = found.slice(1).map((l, i) => ({ l, i })).sort((a, b) => place(a.l) - place(b.l) || a.i - b.i).map((x) => x.l);
  return [found[0], ...inner].map((l) => alignedTo(l, record));
}

/** Whether a profile member is a portion whose end is a crossing — no point, and nothing journalled for it. */
export function atCrossing(model: Model, m: ProfileMember): boolean {
  return typeof m !== "string" && [m.from, m.to].some((v) => v === null || isVirtual(model, v));
}

/**
 * **The outline a feature is drawn and built from**, as the drawing stands:
 * its region's boundary (`regionBoundary`), the outline first and the loops
 * inside it after, each member whole or a portion with its `span` — read
 * afresh whenever anything has changed, so a cut whose circle is pulled
 * across the plate's edge is drawn and built as the lens, the disc or
 * nothing that it now is. **Empty** (no loops) for a region that is empty as
 * the drawing stands: the feature cuts nothing, and says so.
 *
 * A feature on no region (a record built another way) is its own `loops`.
 * One whose region cannot be read as the drawing stands — a loop of it gone,
 * or the signature not yet back from a file — falls back to its record
 * where that is whole, so a box being dragged is never undrawn for a frame
 * its loops did not close in; a record that runs to a crossing has no places
 * of its own to fall back on, and the reason is thrown.
 */
export function featureOutline(model: Model, f: FeatureEntry): ProfileMember[][] {
  if (f.region === undefined || !model.regions.has(f.region)) return f.loops;
  const c = cached(model);
  const had = c.outlines.get(f.name);
  if (had) return had;
  let out: ProfileMember[][];
  try {
    const v = regionValue(model, f.region, cellsOf(model), undefined, closedLoopsOf(model));
    if (!v.cells.size) out = [];
    else {
      const b = regionBoundary(model, f.region, v);
      out = alignedLoops(regionMembers(model, b.all, b.loops).loops, f.loops);
    }
  } catch (e) {
    if (f.loops.flat().some((m) => atCrossing(model, m))) throw e;
    out = f.loops;
  }
  c.outlines.set(f.name, out);
  return out;
}

/**
 * The region a press at a cell would make, as it stands: the cell's
 * signature evaluated over the cells — what the feature tools outline under
 * the hand, so what is shown is what a press makes. Null where the cell is
 * in no region of its own (a loop of none).
 */
export function pressRegion(model: Model, all: Loop[], index: number): { all: Loop[]; loops: number[] } | null {
  const closed = closedLoopsOf(model);
  const cell = all[index];
  const sig = faceSignature(model, closed, cell);
  if (!sig.inside.length) return null;
  const steps: RegionStep[] = [{ op: "region", member: cell.members[0].name, face: faceNames(cell), ...sig }];
  const entry: RegionEntry = { name: "the press", frame: "", steps };
  try {
    const v = evaluateSteps(model, entry, all, closed, cell);
    if (!v.cells.size) return null;
    return regionBoundary(model, entry.name, v);
  } catch {
    return null;
  }
}

/** `regionValue` for a chain that is no region of the model's — a press being previewed — in the plane of `cell`. */
function evaluateSteps(model: Model, r: RegionEntry, all: Loop[], closed: Loop[], cell: Loop): RegionValue {
  const sig = signatureOf(model, r, r.steps[0]);
  const level = closed.filter((l) => coplanarLoops(l, cell));
  const ins = sig.inside.flatMap((n) => findNamed(model, level, n));
  const outs = sig.outside.flatMap((n) => findNamed(model, level, n));
  const sheet = all.map((_, i) => i).filter((i) => coplanarLoops(all[i], cell));
  const parent = sheetParents(model, all, sheet);
  const cells = new Set(sheet.filter((i) => ins.every((l) => cellInside(model, all[i], l)) && outs.every((l) => !cellInside(model, all[i], l))
    && (sig.sides ?? []).every(([c, s]) => onSide(model, all[i], c, s, cell.plane.normal))));
  const named = new Set([...ins, ...outs].map(loopKey));
  return { all, closed, loops: [ins[0] ?? null], parent, cells, plane: { origin: cell.plane.origin, normal: cell.plane.normal }, named };
}
