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
// - **The signature** is, for every closed loop in the region's plane when
//   it was made, whether the pressed point (or the face named) was inside it
//   or outside it (`cellSignature`). It is journalled with the region and
//   never read again from the drawing.
// - **The region at any time** is the set of points of the plane with that
//   signature now, with each later step (`subtract`, `add`, `intersect`)
//   applied to it as the boolean it is. Computed over the cells `findLoops`
//   gives — the pieces the drawing is cut into, crossings and all — each
//   asked of each loop (`cellInside`), and read off the walk where a cell
//   runs along the loop, so no sample point is ever on an edge.
//
// So the owner's lens is "inside c1 and inside l5–l8": pull the circle onto
// the face and the set is the whole disc, a round hole; pull it halfway off
// and it is the lens again; pull it clear and it is empty, and the row says
// so. A free line across a face, held at neither end, is on no closed loop
// and bounds nothing here — joined means held (loops.ts), and nothing holds
// it there. Held at both ends (what the line tool infers when it starts and
// ends on an edge) it makes two loops, and the halves are regions.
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

import { isClosedEntity, memberName, type FeatureEntry, type Model, type Portion, type ProfileMember, type RegionEntry, type RegionStep } from "./model.ts";
import { closedLoops, findLoops, insideLoop, isVirtual, loopKey, parallel, type Loop, type LoopMember } from "./loops.ts";
import { arcPoint } from "./arcgeom.ts";
import { curveFrame, planeAxes } from "./curveplane.ts";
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
    c = { key, outlines: new Map() };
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
  const f = curveFrame(model, e)!;
  return arcPoint(f, t * f.sweep);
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
export function coplanarLoops(a: Loop, b: Loop): boolean {
  if (!parallel(a.plane.normal, b.plane.normal)) return false;
  const off = Math.abs(dot3(sub3(a.plane.origin, b.plane.origin), b.plane.normal));
  return off <= 1e-6 * Math.max(1, Math.sqrt(Math.abs(a.area)), Math.sqrt(Math.abs(b.area)));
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
  if (!parallel(all[inner].plane.normal, all[outer].plane.normal)) return false;
  return all[inner].members.every((m) =>
    insideLoop(model, all[outer], pointAlong(model, m.name, m.span ? (m.span[0] + m.span[1]) / 2 : 0.5)));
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
  const m = cell.members[0];
  const t = m.span ? (m.span[0] + m.span[1]) / 2 : 0.5;
  return insideLoop(model, loop, pointAlong(model, m.name, t));
}

/** A region's signature, as a step keeps it: the loops it is inside and outside, each as its members' names. */
export interface Signature {
  inside: string[][];
  outside: string[][];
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
}

/** The region's first step, refused without its signature: a file older than 26 whose values are not back yet (persist.ts). */
function signatureOf(r: RegionEntry, first: RegionStep): Signature {
  if (!first.inside || !first.outside) {
    throw new Error(`${r.name} has no signature yet — it is read once its file's saved drawing is back (persist.ts)`);
  }
  return { inside: first.inside, outside: first.outside };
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
  const sig = signatureOf(r, chain[0]);
  const axes = planeAxes(model, r.frame);
  if (!axes) throw new Error(`"${r.frame}" has collapsed — ${r.name} has no plane for its faces to lie in`);
  // Each loop by its key — the one parallel to the region's frame where a
  // key is somehow in several planes, as a free profile turned off its frame
  // is found wherever it now lies (docs/plans/profiles-held.md).
  const find = (names: readonly string[]): Loop | null => {
    const key = keyOf(names);
    const hits = closed.filter((l) => loopKey(l) === key);
    if (hits.length <= 1) return hits[0] ?? null;
    return hits.find((l) => parallel(l.plane.normal, axes.n)) ?? hits[0];
  };
  const ins = sig.inside.map((names) => {
    const l = find(names);
    if (!l) {
      throw new Error(`${r.name}'s loop ${signatureLabel(names)} is gone — ${names[0]} is in no closed loop now. `
        + `Close the loop again, or del("${r.name}")`);
    }
    return l;
  });
  const outs = sig.outside.map(find).filter((l): l is Loop => l !== null);
  const first = ins[0] ?? outs[0] ?? null;
  if (!first) throw new Error(`${r.name}'s signature names no loop of the drawing — ${r.name} lies nowhere`);
  const plane = { origin: first.plane.origin, normal: first.plane.normal };
  // The cells in the region's plane; the nesting findLoops read among them.
  const sheet = all.map((_, i) => i).filter((i) => coplanarLoops(all[i], first));
  const parent = new Map<number, number | null>();
  for (const i of sheet) parent.set(i, all[i].parent !== null && sheet.includes(all[i].parent) ? all[i].parent : null);
  const inside = new Map<Loop, Map<number, boolean>>();
  const isIn = (i: number, loop: Loop): boolean => {
    let m = inside.get(loop);
    if (!m) { m = new Map(); inside.set(loop, m); }
    let v = m.get(i);
    if (v === undefined) { v = cellInside(model, all[i], loop); m.set(i, v); }
    return v;
  };
  let cells = new Set(sheet.filter((i) => ins.every((l) => isIn(i, l)) && outs.every((l) => !isIn(i, l))));
  const loops: (Loop | null)[] = [first];
  for (const step of chain.slice(1)) {
    const l = find(step.face.map(memberName));
    loops.push(l);
    if (!l) continue;
    if (step.op === "subtract") cells = new Set([...cells].filter((i) => !isIn(i, l)));
    else if (step.op === "add") cells = new Set([...cells, ...sheet.filter((i) => isIn(i, l))]);
    else if (step.op === "intersect") cells = new Set([...cells].filter((i) => isIn(i, l)));
  }
  return { all, closed, loops, parent, cells, plane };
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
  return best !== null && v.cells.has(best);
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
      out = regionMembers(model, b.all, b.loops).loops;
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
  const sig = cellSignature(model, closed, cell);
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
  const sig = signatureOf(r, r.steps[0]);
  const byKey = new Map(closed.filter((l) => coplanarLoops(l, cell)).map((l) => [loopKey(l), l]));
  const ins = sig.inside.map((n) => byKey.get(keyOf(n))).filter((l): l is Loop => l !== undefined);
  const outs = sig.outside.map((n) => byKey.get(keyOf(n))).filter((l): l is Loop => l !== undefined);
  const sheet = all.map((_, i) => i).filter((i) => coplanarLoops(all[i], cell));
  const parent = new Map<number, number | null>();
  for (const i of sheet) parent.set(i, all[i].parent !== null && sheet.includes(all[i].parent) ? all[i].parent : null);
  const cells = new Set(sheet.filter((i) => ins.every((l) => cellInside(model, all[i], l)) && outs.every((l) => !cellInside(model, all[i], l))));
  return { all, closed, loops: [ins[0] ?? null], parent, cells, plane: { origin: cell.plane.origin, normal: cell.plane.normal } };
}
