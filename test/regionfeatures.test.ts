// Features over split regions: an extrude or revolve of a region a crossing or
// a T cut out of a sketch (docs/plans/regions-split.md, PR 2).
//
// The poster case is the stepped block — one sketch, a plate with a line
// drawn across it, each half extruded to its own depth — and the lens of two
// crossing circles. What has to be true, and is checked here in closed form on
// a frame tipped off every kernel axis:
//
// - a crossing the profile runs through becomes a **real point** held `on`
//   both edges, made by the operation and owned by the feature; the journal
//   names that point, never the crossing's key;
// - the region across the line, extruded second, finds that point held on both
//   edges — a T — and makes nothing more;
// - twins per vertex, a twin line or arc per portion, walls per vertex;
// - extrude's contracts carry over: `set` moves exactly its lid, `del` both
//   ways, the hover tag and `ls()`, and save/open/save byte-identical with a
//   set and a deletion in the history;
// - the faces are drawn between the points — after a drag too, where a span
//   found earlier would have left the cap behind.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ensureKernelLoaded } from "../src/kernel/problem.ts";
import { Model, memberName, type Portion, type ProfileMember } from "../src/model.ts";
import { fix, onPlane } from "../src/relations/basic.ts";
import { onCircle, pointOnLine } from "../src/relations/geometry.ts";
import { axisReader, turnPoint } from "../src/relations/revolution.ts";
import { del, extrude, extrudeProfile, profileOf, region, regionText, regionValue, revolve, set } from "../src/operations.ts";
import { addSpline } from "../src/relations/spline.ts";
import { VERSION, open, save } from "../src/persist.ts";
import { findLoops, describeLoop } from "../src/loops.ts";
import { featureFaces } from "../src/faces.ts";
import { kernelSweep } from "../src/solids.ts";
import { neocadScope } from "../src/replenv.ts";
import { describePick } from "../src/picking.ts";
import { tiltedFrame, type TiltedFrame } from "./frames.ts";
import { baseOf, polygon, ring } from "./profiles.ts";

async function loadKernel() {
  const bytes = await readFile(new URL("../src/kernel/wasm-gen/neocad_kernel_bg.wasm", import.meta.url));
  await ensureKernelLoaded(bytes);
}

const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
const sub = (a: number[], b: number[]) => a.map((x, i) => x - b[i]);
const near = (a: number[], b: number[], tol = 1e-9) => Math.hypot(...sub(a, b)) <= tol;
/** A point's (u, v, w) in the tilted frame. */
const local = (t: TiltedFrame, p: number[]) => [t.ux, t.uy, t.uz].map((ax) => dot(sub(p, t.origin), ax));

/**
 * A 40 × 30 plate on the tilted frame, with a line across it at u = 15 that
 * runs past both long edges, and a point held on the line and on each long
 * edge where they cross — the Ts: two regions, 15 × 30 and 25 × 30, each
 * bounded by parts of the bottom and top edges and of the line, each a loop
 * of real points. (Before bug 88 the line alone split the plate and the
 * extrude made a point at each crossing; a cut keeps no points now, so the
 * Ts are the person's — and left free, the line splits the plate by side
 * instead, the test further down.) Every
 * point is fixed — extrude's lesson: on a sketch nothing defines, a `set` is
 * free to move the base as well as the lid, and "moved exactly the lid" would
 * test nothing. The line's two fixes are returned, for the test that moves it.
 */
function plate() {
  const m = new Model(3);
  const t = tiltedFrame(m);
  const corners: [number, number][] = [[0, 0], [40, 0], [40, 30], [0, 30]];
  const { points, lines } = polygon(m, t, corners);
  points.forEach((p, i) => fix(m, p, [...corners[i], 0], t.name));
  const ends = [t.at(15, -10), t.at(15, 40)].map((w) => m.addPoint(w).name);
  for (const p of ends) onPlane(m, p, t.name);
  const holds = [fix(m, ends[0], [15, -10, 0], t.name), fix(m, ends[1], [15, 40, 0], t.name)];
  const across = m.addLine(ends[0], ends[1]).name;
  const ts = [t.at(15, 0), t.at(15, 30)].map((w, i) => {
    const p = m.addPoint(w).name;
    pointOnLine(m, p, lines[i === 0 ? 0 : 2]);
    pointOnLine(m, p, across);
    return p;
  });
  assert.equal(m.solve().solved, true);
  return { m, t, points, lines, ends, holds, across, ts };
}

/** The points a feature made that are not twins or lid-frame points: the crossings it materialised — none, since bug 88. */
function materialised(m: Model, name: string): string[] {
  const f = m.features.get(name)!;
  const vertices = new Set(f.loops.flat().flatMap((x) => (typeof x === "string" ? [] : [x.from, x.to])));
  return f.owns.filter((n) => vertices.has(n));
}

test("the stepped block: each half of one sketch extruded to its own depth — between the person's Ts, nothing made at them by either", async () => {
  await loadKernel();
  const { m, t, points, lines, across, ts: [x1, x2] } = plate();
  const [l1, l2, l3, l4] = lines;
  const before = { entities: m.entities.size, relations: m.relations.size };

  // The left half's left side is in that half alone, so it names the region.
  assert.equal(extrude(m, l4, 10), "e1");
  const e1 = m.featureOf("e1", "extrude");
  assert.deepEqual(materialised(m, "e1"), [], "a cut keeps no points of its own");
  assert.deepEqual(e1.loops, [[
    { name: l1, from: points[0], to: x1 },
    { name: across, from: x1, to: x2 },
    { name: l3, from: x2, to: points[3] },
    l4,
  ]], "portions in their entities' own direction, between real points");
  for (const x of [x1, x2]) assert.ok(e1.names.includes(x) && !e1.owns.includes(x), `${x} is the person's: named, not owned`);
  // Four twins, four twin lines, four walls, one depth, its chord's
  // perpendicular (profiles-held.md) and its profile held flat
  // (flat-profile.md) — and no lid frame, and nothing at the Ts.
  assert.equal(m.entities.size - before.entities, 4 + 4 + 4);
  assert.equal(m.relations.size - before.relations, 1 + 1 + 1);
  assert.deepEqual((e1.twins[0] as string[]).map((n) => m.entities.get(n)?.kind), ["line", "line", "line", "line"]);
  assert.equal(e1.walls.length, 4);
  // The journal names the points, never a crossing's key. On the half's
  // region, made on the way (regions-as-operations.md), with its signature:
  // inside the left half's loop, outside the right half's, which shares
  // three of its edges (cut-keeps-no-points.md).
  const names = (l: string[]) => [...l].sort();
  assert.deepEqual(m.journal.at(-2), {
    op: "region",
    args: [l4, t.name, [l1, across, l3, l4], null, { inside: [names([l1, across, l3, l4])], outside: [names([l1, l2, l3, across])] }],
  });
  assert.deepEqual(m.journal.at(-1), { op: "extrude", args: ["rg1", 10, t.name, e1.loops] });
  assert.ok(!JSON.stringify(m.journal).includes("×"));

  // The right half, by its right side: the same Ts, and nothing made either.
  assert.equal(extrude(m, l2, 20), "e2");
  const e2 = m.featureOf("e2", "extrude");
  assert.deepEqual(materialised(m, "e2"), []);
  assert.deepEqual(e2.loops, [[
    { name: l1, from: x1, to: points[1] },
    l2,
    { name: l3, from: points[2], to: x2 },
    { name: across, from: x1, to: x2 },
  ]]);
  for (const x of [x1, x2]) {
    assert.ok(e2.names.includes(x) && !e2.owns.includes(x), `${x} is what e2 was built on, and the person's`);
  }

  assert.equal(m.solve().solved, true);
  // Every twin is its base plus its own depth along +z — the frame read here.
  for (const [f, d] of [[e1, 10], [e2, 20]] as const) {
    for (const [twin, base] of baseOf(m, f.depth)) {
      if (m.entities.get(twin)?.kind !== "point") continue;
      assert.ok(near(m.coords(twin), m.coords(base).map((c, i) => c + d * t.uz[i])), `${twin} over ${base} by ${d}`);
    }
  }
  // One sketch, two heights: the lid twins of the same crossing are two points, 10 apart.
  const over = (f: typeof e1, base: string) => [...baseOf(m, f.depth)].find(([, b]) => b === base)![0];
  assert.notEqual(over(e1, x1), over(e2, x1));
  assert.ok(Math.abs(local(t, m.coords(over(e2, x1)))[2] - local(t, m.coords(over(e1, x1)))[2] - 10) < 1e-9);
  assert.ok(near(m.coords(x1), t.at(15, 0)) && near(m.coords(x2), t.at(15, 30)), "the solve left the crossings where they cross");
});

test("set on either depth moves its own lid exactly, and nothing else — not the other step, not the crossings", async () => {
  await loadKernel();
  const { m, t, lines } = plate();
  const e1 = m.featureOf(extrude(m, lines[3], 10), "extrude");
  const e2 = m.featureOf(extrude(m, lines[1], 20), "extrude");
  m.solve();
  const lid1 = [...baseOf(m, e1.depth).keys()].filter((n) => m.entities.get(n)?.kind === "point");
  const all = [...m.entities.values()].filter((e) => e.kind === "point").map((e) => e.name);
  const was = new Map(all.map((n) => [n, m.coords(n)]));
  set(m, `${e1.depth}.value`, 16);
  assert.equal(m.solve().solved, true);
  for (const n of all) {
    const moved = lid1.includes(n) ? 6 : 0;
    const want = was.get(n)!.map((c, i) => c + moved * t.uz[i]);
    assert.ok(near(m.coords(n), want, 1e-8), `${n} moved ${moved}`);
  }
  assert.equal(m.relationOf(e2.depth).args[1], 20);
});

// Each block said what a step *took* until linked profiles
// (docs/plans/linked-profiles.md): a step deleted took what it made, the
// first its crossings and so the second step built on them. A step takes
// nothing now but itself and its extrusion — and makes no point at a T, which
// is the person's (bug 88).
test("del: a step deleted takes itself and its extrusion — the Ts stay, being the person's, and so does the step built on them", async () => {
  await loadKernel();
  {
    const { m, lines, ts: [x1, x2] } = plate();
    extrude(m, lines[3], 10);
    const e2 = m.featureOf(extrude(m, lines[1], 20), "extrude");
    const removed = del(m, "e2");
    assert.deepEqual(removed, ["e2", e2.depth, "e2_perp", "e2_flat"], "the record, its extrusion, its perpendicular and its flat");
    assert.ok(m.features.has("e1") && m.entities.has(x1) && m.entities.has(x2));
    for (const n of e2.owns) if (n !== e2.depth) assert.ok(m.has(n), `${n}, which e2 made, stays`);
  }
  {
    const { m, lines, across, ends, ts: [x1, x2] } = plate();
    const e1 = m.featureOf(extrude(m, lines[3], 10), "extrude");
    const e2 = m.featureOf(extrude(m, lines[1], 20), "extrude");
    const removed = del(m, "e1");
    assert.deepEqual(removed, ["e1", e1.depth, "e1_perp", "e1_flat"]);
    assert.ok(m.features.has("e2"), "e2 stands on the Ts, which are the person's points held on both edges");
    for (const n of [...lines, across, ...ends, x1, x2, ...e2.walls]) assert.ok(m.entities.has(n), `${n} stays`);
    assert.equal(m.solve().solved, true);
  }
  {
    // A T deleted on its own opens every extrude whose profile ran to it.
    const { m, lines, ts: [x1] } = plate();
    extrude(m, lines[3], 10);
    extrude(m, lines[1], 20);
    const removed = del(m, x1);
    assert.ok(!removed.includes("e1") && !removed.includes("e2"));
    assert.equal(m.featureOf("e1", "extrude").open, true);
    assert.equal(m.featureOf("e2", "extrude").open, true);
    assert.equal(m.solve().solved, true);
  }
});

test("the hover tag and ls() name the portions by their points, as loops() now does", async () => {
  await loadKernel();
  const { m, points, lines, across, ts: [x1, x2] } = plate();
  const scope = neocadScope({ model: m });
  const ex = scope.extrude as (member: string, depth?: number) => string;
  assert.equal(ex(lines[3], 10), "e1");
  ex(lines[1], 20);
  const ls = (scope.ls as () => string[])();
  assert.ok(ls.includes(`e1  extrude of ${lines[0]}[${points[0]}→${x1}],${across}[${x1}→${x2}],${lines[2]}[${x2}→${points[3]}],${lines[3]}, `
    + "depth d1 = 10 along t"), ls.join("\n"));
  assert.match(describePick(m, { name: x1, kind: "point", distance: 0 }), /·\s+e1 e2$/);
  // The T's holds are the person's (bug 88), so a hold on it names no feature.
  assert.doesNotMatch(describePick(m, { name: m.relationsNaming(x1)[0].name, kind: "relation", distance: 0 }), /·\s+e1/);
  // loops() reads the sketch's halves through the same points now.
  const listed = (scope.loops as () => string[])();
  assert.ok(listed.some((l) => l.startsWith(`loop of ${lines[0]}[${points[0]}→${x1}],${across}[${x1}→${x2}]`)), listed.join("\n"));
});

test("save, open, save is byte-identical with the stepped block, a set and a deletion in the history — the Ts where they were", async () => {
  await loadKernel();
  const { m, lines, ts } = plate();
  const e1 = m.featureOf(extrude(m, lines[3], 10), "extrude");
  m.solve();
  extrude(m, lines[1], 20);
  m.solve();
  set(m, `${e1.depth}.value`, 14);
  m.solve();
  // A third, deleted: its own lid's region, later gone.
  const e3 = m.featureOf(extrude(m, e1.twins[0][0]!, 3, "t"), "extrude");
  del(m, e3.name);
  m.solve();

  const once = save(m);
  assert.ok(JSON.parse(once).version >= 8, "portions came in with version 8");
  const reopened = open(once);
  assert.equal(save(reopened), once, "byte-identical");
  for (const name of ["e1", "e2"]) {
    const [a, b] = [m.featureOf(name), reopened.featureOf(name)];
    assert.deepEqual(b.loops, a.loops);
    assert.deepEqual(b.owns, a.owns);
    assert.deepEqual(b.names, a.names);
  }
  assert.deepEqual(materialised(m, "e1"), []);
  for (const x of ts) assert.ok(near(reopened.coords(x), m.coords(x)), `${x} where it was saved`);
  assert.equal(reopened.solve().solved, true);
});

test("a version-7 file reads as it always did; one claiming 7 with a portion in it is refused at its step", async () => {
  await loadKernel();
  const m = new Model(3);
  const t = tiltedFrame(m);
  const { lines } = polygon(m, t, [[0, 0], [40, 0], [40, 30], [0, 30]]);
  // As a version-7 build expanded it, its lid frame's points its own — which
  // the entry it wrote does not say, there being only the one expansion then.
  extrude(m, lines[0], 10, null, null, 9);
  m.solve();
  const now = JSON.parse(save(m));
  const unmarked = now.journal.map((e: { op: string; args: unknown[] }) => (e.op === "extrude" ? { ...e, args: e.args.slice(0, 4) } : e));
  const v7 = { ...now, version: 7, journal: unmarked };
  const reopened = open(JSON.stringify(v7));
  assert.deepEqual(reopened.featureOf("e1").loops, [lines]);
  assert.equal(save(reopened), JSON.stringify({ ...now, version: VERSION }, null, 2),
    "re-saved current, every entry as it was but the extrude's expansion, now said");

  const split = plate();
  extrude(split.m, split.lines[3], 10);
  const forged = { ...JSON.parse(save(split.m)), version: 7 };
  const step = forged.journal.findIndex((e: { op: string }) => e.op === "extrude");
  assert.throws(() => open(JSON.stringify(forged)),
    new RegExp(`step ${step + 1}, extrude\\(.*\\): a version-7 file's profiles are whole members`));
});

test("a lens of two crossing circles extrudes: no point at either crossing, no twin of a portion bounded by them, no wall — the caps drawn from the live outline", async () => {
  await loadKernel();
  const m = new Model(3);
  const t = tiltedFrame(m);
  const [c1, c2] = [ring(m, t, 20, 15, 10), ring(m, t, 32, 15, 10)];
  assert.equal(m.solve().solved, true);
  const all = findLoops(m);
  const lens = all.findIndex((l) => l.members.every((x) => x.span !== null) && l.members.length === 2
    && all.filter((o) => o !== l).every((o) => o.area > l.area));
  const before = { entities: m.entities.size, relations: m.relations.size };
  const f = m.featureOf(extrudeProfile(m, profileOf(m, all, lens), 12), "extrude");
  assert.deepEqual(materialised(m, f.name), [], "a cut keeps no points of its own (bug 88)");
  assert.deepEqual(f.loops, [[{ name: c1, from: null, to: null }, { name: c2, from: null, to: null }]].map((l) => l.sort((a, b) => a.name.localeCompare(b.name)))
    .map((l) => l) as never, "the record writes a crossing as null");
  assert.deepEqual(m.relationsNaming(c1).filter((r) => r.op === "onCircle"), [], "nothing is held on either rim");
  // A portion bounded by crossings has no twin to re-point — its far end is
  // drawn where the sweep puts it — and a wall stands only at a real vertex.
  assert.deepEqual(f.twins, [[null, null]]);
  assert.equal(f.walls.length, 0);
  // The two centres' twins — a person's point each, moved by the depth, for
  // the chord to be measured from — and the depth and its chord's
  // perpendicular: nothing else (the profile's flat holds the outline's own
  // points, and a lens has none).
  assert.equal(m.entities.size - before.entities, 2);
  assert.deepEqual([...m.entities.keys()].slice(-2).map((n) => m.entities.get(n)!.kind), ["point", "point"]);
  assert.equal(m.relations.size - before.relations, 2);
  assert.deepEqual([...m.relations.values()].slice(-2).map((r) => r.op), ["extrusion", "perpendicular"]);
  assert.equal(m.solve().solved, true);
  // The caps are the lens: area 200·acos(0.6) − 96, measured flat on the frame.
  const faces = featureFaces(m, f, 2000);
  const area = (o: number[][]) => Math.abs(o.reduce((s, p, i) => {
    const [a, b] = [local(t, p), local(t, o[(i + 1) % o.length])];
    return s + a[0] * b[1] - a[1] * b[0];
  }, 0) / 2);
  const want = 200 * Math.acos(0.6) - 96;
  for (const kind of ["base", "lid"] as const) {
    const cap = faces.find((x) => x.kind === kind)!;
    // Sampled as drawn — a quarter-pixel polyline at 2000 px a unit — so a few thousandths short.
    assert.ok(Math.abs(area(cap.outlines[0]) - want) < 1e-2, `${kind}: ${area(cap.outlines[0])} against ${want}`);
    assert.ok(cap.outlines[0].every((p) => Math.abs(local(t, p)[2] - (kind === "lid" ? 12 : 0)) < 1e-6), `${kind} at its height`);
  }
  assert.ok(faces.filter((x) => x.kind === "wall").length > 0, "walls drawn along the live outline, a facet at a time");

  // A crescent beside it: a region of its own, inside one circle and outside the other.
  const again = findLoops(m);
  const crescent = again.findIndex((l) => l.plane.frame === t.name && l.members.some((x) => x.name === c1 && x.span !== null)
    && Math.abs(l.area - (Math.PI * 100 - want)) < 1e-6);
  const g = m.featureOf(extrudeProfile(m, profileOf(m, again, crescent), 5), "extrude");
  assert.deepEqual(materialised(m, g.name), []);
  const reopened = open(save(m));
  assert.equal(save(reopened), save(m));
  assert.deepEqual(reopened.featureOf(f.name).loops, f.loops);
});

test("a band across a circle, its lines' ends held on the rim, runs along two arcs of it: one entity, two portions, two twin arcs — and the file says so", async () => {
  await loadKernel();
  const m = new Model(3);
  const t = tiltedFrame(m);
  const c = ring(m, t, 20, 15, 10);
  // Each line's ends on the rim (bug 88: a cut keeps no points, so the
  // crossings are the person's; left free, the band would be the region
  // between the two lines' sides instead).
  const across = [10, 20].map((v) => {
    const dx = Math.sqrt(100 - (v - 15) ** 2);
    const ends = [t.at(20 - dx, v), t.at(20 + dx, v)].map((w) => m.addPoint(w).name);
    for (const p of ends) onCircle(m, p, c);
    return m.addLine(ends[0], ends[1]).name;
  });
  assert.equal(m.solve().solved, true);
  const all = findLoops(m);
  const band = all.findIndex((l) => l.members.length === 4 && across.every((a) => l.members.some((x) => x.name === a)));
  assert.ok(band >= 0, all.map((l) => describeLoop(l, all)).join("\n"));
  const f = m.featureOf(extrudeProfile(m, profileOf(m, all, band), 8), "extrude");
  const arcs = f.loops[0].filter((x): x is Portion => typeof x !== "string" && x.name === c);
  assert.equal(arcs.length, 2);
  assert.equal(materialised(m, f.name).length, 0);
  assert.deepEqual((f.twins[0] as string[]).map((n) => m.entities.get(n)!.kind).sort(), ["arc", "arc", "line", "line"]);
  assert.equal(m.solve().solved, true);
  const once = save(m);
  assert.equal(save(open(once)), once);
});

test("a region cut by Ts is extruded between the held points it already had — nothing made, and deleting a T takes the record", async () => {
  await loadKernel();
  const m = new Model(3);
  const t = tiltedFrame(m);
  const { points, lines } = polygon(m, t, [[0, 0], [40, 0], [40, 30], [0, 30]]);
  // A line from a point held on the bottom edge to one held on the top.
  const [a, b] = [t.at(15, 0), t.at(15, 30)].map((w) => m.addPoint(w).name);
  pointOnLine(m, a, lines[0]);
  pointOnLine(m, b, lines[2]);
  for (const p of [a, b]) onPlane(m, p, t.name);
  const stem = m.addLine(a, b).name;
  assert.equal(m.solve().solved, true);
  const relations = m.relations.size;
  const f = m.featureOf(extrude(m, lines[3], 10), "extrude");
  assert.deepEqual(f.loops, [[{ name: lines[0], from: points[0], to: a }, stem, { name: lines[2], from: b, to: points[3] }, lines[3]]]);
  assert.deepEqual(materialised(m, f.name), []);
  assert.equal(m.relations.size, relations + 3, "the depth, the chord's perpendicular (profiles-held.md) and the profile's flat (flat-profile.md), nothing else");
  assert.ok(f.names.includes(a) && f.names.includes(b));
  // Deleting a T took the record until linked profiles; now the edges that
  // ran to it go — from both profiles — and the record stays, open.
  const removed = del(m, a);
  assert.ok(!removed.includes(f.name) && removed.includes(stem));
  const now = m.featureOf(f.name, "extrude");
  assert.equal(now.open, true);
  assert.deepEqual(now.loops, [[{ name: lines[2], from: b, to: points[3] }, lines[3]]], "the two edges that did not end at it");
  assert.equal(m.solve().solved, true);
});

// The owner's words the rule is built on: *"The whole point of this exercise is
// a no assumptions CAD system. No assumptions about user intent."* A line drawn
// across a face with a free end closes no loop, but a straight line has a
// side: the region is "inside the plate, left of the line", read where it
// was pressed, so the halves are two regions with no point made and nothing
// held — and they follow the line. A spline has no side, and a press on a
// cell a spline cuts out is refused in words.
test("a free line across a plate: each half is a region by the side of the line it is on — nothing made, the line free to move, the half following it, the whole face once the line has left it", async () => {
  await loadKernel();
  const m = new Model(3);
  const t = tiltedFrame(m);
  const corners: [number, number][] = [[0, 0], [40, 0], [40, 30], [0, 30]];
  const { points, lines } = polygon(m, t, corners);
  points.forEach((p, i) => fix(m, p, [...corners[i], 0], t.name));
  const ends = [t.at(15, -10), t.at(15, 40)].map((w) => m.addPoint(w).name);
  for (const p of ends) onPlane(m, p, t.name);
  let holds = [fix(m, ends[0], [15, -10, 0], t.name), fix(m, ends[1], [15, 40, 0], t.name)];
  const across = m.addLine(ends[0], ends[1]).name;
  m.solve();
  const before = { entities: m.entities.size, relations: m.relations.size };
  const f = m.featureOf(extrude(m, lines[3], 10), "extrude");
  // The line runs up (+v); the left half, seen down the frame's +z, is the one with the left side l4 in it.
  const step = m.regionEntry(f.region!).steps[0];
  assert.deepEqual(step.sides, [[across, "left"]]);
  assert.deepEqual(step.inside, [[...lines].sort()]);
  assert.deepEqual(materialised(m, f.name), [], "nothing made at the crossings");
  assert.equal(m.entities.size - before.entities, 2 + 1 + 2, "the two real corners' twins, the left side's twin line, two walls there — nothing at the crossings, and no twin of a portion that runs to one");
  assert.deepEqual(f.twins, [[null, null, null, f.twins[0][3]]], "only the whole side has a twin member");
  // The depth and its perpendicular, and no hold on the line. No flat either:
  // the profile's flat holds the outline's own points, and this half has two
  // (the left side's), fewer than a plane needs — as the lens has none.
  assert.equal(m.relations.size - before.relations, 2, "the depth and its perpendicular: no hold on the line");
  assert.deepEqual(f.loops, [[{ name: lines[0], from: points[0], to: null }, { name: across, from: null, to: null }, { name: lines[2], from: null, to: points[3] }, lines[3]]]);
  assert.equal(regionText(m, f.region!), `${f.region} = ${lines[0]}–${lines[3]}, left of ${across}`);
  const corners3 = (kind: "base" | "lid") => featureFaces(m, f, 4).find((x) => x.kind === kind)!.outlines[0]
    .map((p) => local(t, p).map((c) => Math.round(c * 1e6) / 1e6 + 0).join(",")).sort();
  assert.deepEqual(corners3("base"), ["0,0,0", "0,30,0", "15,0,0", "15,30,0"]);
  // The line moved to u = 25: the half follows it, with nothing re-pointed.
  const moveTo = (u: number) => {
    del(m, ...holds);
    holds = [fix(m, ends[0], [u, -10, 0], t.name), fix(m, ends[1], [u, 40, 0], t.name)];
    assert.equal(m.solve().solved, true);
  };
  moveTo(25);
  assert.deepEqual(corners3("base"), ["0,0,0", "0,30,0", "25,0,0", "25,30,0"]);
  assert.deepEqual(corners3("lid"), ["0,0,10", "0,30,10", "25,0,10", "25,30,10"]);
  // Clear of the plate: the half is the whole face, as the lens is the disc once the circle is on the face.
  moveTo(50);
  assert.deepEqual(corners3("base"), ["0,0,0", "0,30,0", "40,0,0", "40,30,0"]);
  assert.deepEqual([...regionValue(m, f.region!).cells].length, 1);
  // Past the other side: the region is empty, and says so.
  moveTo(-5);
  assert.deepEqual(featureFaces(m, f, 4), [], "nothing drawn: the feature cuts nothing");
  assert.throws(() => kernelSweep(m, f), /it cuts nothing: .*empty as the drawing stands/);
  assert.match(regionText(m, f.region!), /empty as the drawing stands$/);
  moveTo(15);
  assert.deepEqual(corners3("base"), ["0,0,0", "0,30,0", "15,0,0", "15,30,0"]);
  // The file carries the side and reopens to it.
  const once = save(m);
  assert.ok(once.includes(`"${across}", "left"`) || once.includes(`"${across}",\n`), "the side in the file");
  const back = open(once);
  assert.deepEqual(back.regionEntry(f.region!).steps[0].sides, [[across, "left"]]);
  assert.equal(save(back), once);
  // The other half, by its right side: right of the line.
  const g = m.featureOf(extrude(m, lines[1], 5), "extrude");
  assert.deepEqual(m.regionEntry(g.region!).steps[0].sides, [[across, "right"]]);
  assert.deepEqual(materialised(m, g.name), []);
});

test("a spline across a plate has no side: a press on either piece is refused in words, and nothing changes", async () => {
  await loadKernel();
  const m = new Model(3);
  const t = tiltedFrame(m);
  const { lines } = polygon(m, t, [[0, 0], [40, 0], [40, 30], [0, 30]]);
  const pts = [[15, -10], [12, 5], [18, 20], [15, 40]].map(([u, v]) => { const p = m.addPoint(t.at(u, v)).name; onPlane(m, p, t.name); return p; });
  const s = addSpline(m, pts);
  m.solve();
  const [entities, relations, journal] = [m.entities.size, m.relations.size, m.journal.length];
  // (The sweep's own walk refuses a part of a spline first; the region by name meets the rule itself.)
  assert.throws(() => region(m, lines[3]), new RegExp(`cannot be told from .* ${s} cuts the face without closing a loop, and a spline has no side`));
  assert.equal(m.regions.size, 0);
  assert.equal(m.entities.size, entities);
  assert.equal(m.relations.size, relations);
  assert.equal(m.journal.length, journal);
  assert.equal(m.features.size, 0);
});

test("the caps and walls are drawn between the points as they are now: drag the line across, and the cap follows its Ts along the edges", async () => {
  await loadKernel();
  const { m, t, points, lines, ends, holds, ts: [x1] } = plate();
  const f = m.featureOf(extrude(m, lines[3], 10), "extrude");
  const corners = (kind: "base" | "lid") => featureFaces(m, f, 4).find((x) => x.kind === kind)!.outlines[0]
    .map((p) => local(t, p).map((c) => Math.round(c * 1e6) / 1e6 + 0).join(",")).sort();
  assert.deepEqual(corners("base"), ["0,0,0", "0,30,0", "15,0,0", "15,30,0"]);
  // Move the line to u = 25 — re-fixed there, as a drag would leave it — and
  // the crossings ride it, and the cap and lid with them.
  del(m, ...holds);
  fix(m, ends[0], [25, -10, 0], t.name);
  fix(m, ends[1], [25, 40, 0], t.name);
  assert.equal(m.solve().solved, true);
  assert.ok(Math.abs(local(t, m.coords(x1))[0] - 25) < 1e-6, `the crossing followed: ${local(t, m.coords(x1))}`);
  assert.deepEqual(corners("base"), ["0,0,0", "0,30,0", "25,0,0", "25,30,0"]);
  assert.deepEqual(corners("lid"), ["0,0,10", "0,30,10", "25,0,10", "25,30,10"]);
  assert.ok(near(m.coords(points[0]), t.at(0, 0)));
  assert.equal(featureFaces(m, f, 4).filter((x) => x.kind === "wall").length, 4);
});

test("a revolve of a split half about the line that cut it: nothing made at the Ts, end twins turned in closed form, set swings them, the file round-trips", async () => {
  await loadKernel();
  const { m, t, lines, across, ts: [x1, x2] } = plate();
  const quarter = Math.PI / 2;
  const f = m.featureOf(revolve(m, lines[1], across, quarter), "revolve");
  assert.deepEqual(materialised(m, f.name), [], "a cut keeps no points of its own");
  assert.deepEqual(f.loops[0].map((x: ProfileMember) => memberName(x)), [lines[0], lines[1], lines[2], across]);
  assert.deepEqual((f.twins[0] as string[]).map((n) => m.entities.get(n)?.kind), ["line", "line", "line", "line"]);
  assert.equal(m.solve().solved, true);
  const ax = axisReader(m, across).read();
  const check = (angle: number) => {
    for (const [twin, base] of baseOf(m, f.angle)) {
      if (m.entities.get(twin)?.kind !== "point") continue;
      assert.ok(near(m.coords(twin), turnPoint(m.coords(base), ax, angle), 1e-8), `${twin} is ${base} turned ${angle}`);
    }
  };
  check(quarter);
  // The crossings are on the axis, so their twins sit where they do.
  for (const x of [x1, x2]) {
    const tw = [...baseOf(m, f.angle)].find(([, b]) => b === x)![0];
    assert.ok(near(m.coords(tw), m.coords(x), 1e-8));
  }
  set(m, `${f.angle}.value`, Math.PI);
  assert.equal(m.solve().solved, true);
  check(Math.PI);
  const once = save(m);
  assert.equal(save(open(once)), once);

  // A whole turn makes nothing at the Ts either — its surface is swept between them.
  const n = plate();
  const g = n.m.featureOf(revolve(n.m, n.lines[1], n.across), "revolve");
  assert.equal(materialised(n.m, g.name).length, 0);
  assert.deepEqual(g.twins, []);
  assert.ok(featureFaces(n.m, g, 4).length > 0);
});

test("refused before anything is made: a split half crossing its axis leaves no point, no hold, no entry", async () => {
  await loadKernel();
  const { m, t, lines, ts } = plate();
  // A short line clear of the plate, above it, whose line runs through the
  // left half at u = 8: it cuts no edge, so the halves are as they were.
  const axis = m.addLine(m.addPoint(t.at(8, 50)).name, m.addPoint(t.at(8, 60)).name).name;
  assert.equal(m.solve().solved, true);
  const [journal, size, rels] = [m.journal.length, m.entities.size, m.relations.size];
  assert.throws(() => revolve(m, lines[3], axis), new RegExp(`the profile ${lines[0]}\\[p1→${ts[0]}\\],.* crosses the axis ${axis}`));
  assert.equal(m.entities.size, size, "no point made at the crossings");
  assert.equal(m.relations.size, rels);
  assert.equal(m.journal.length, journal);
  // About the line that cut it, the same half turns.
  assert.equal(revolve(m, lines[3], "l5"), "e1");
});
