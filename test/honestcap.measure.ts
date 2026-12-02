// The measurements docs/plans/honest-cap.md asks for, step by step: what a
// cap's normal does to the conflict test when it is a column of the row (the
// "honest" normal) instead of a datum, which row of the SOLVED conflict was
// small while its violation was large, and what paying that row in a length
// of the drawing's own does. Then the lens of bug 85 and the boss on a free
// block, the two scenes the register measured the datum against.
//
//   node --experimental-strip-types test/honestcap.measure.ts
//
// Not part of `npm test` (the glob is *.test.ts): it asserts nothing, it
// prints. Every variant is built **here**, by taking the relation's own rows
// out of the problem and adding one of this script's in their place, so the
// script measures the same thing on either side of any change to
// `src/relations/solidref.ts` — and still runs if the datum is kept.

import { readFile } from "node:fs/promises";
import { Dual } from "../src/kernel/dual.ts";
import { OFFENDING, ensureKernelLoaded } from "../src/kernel/problem.ts";
import { Model, endRelation, type ExtrudeFeature } from "../src/model.ts";
import { dist, onPlane } from "../src/relations/basic.ts";
import { parallel, perpendicular } from "../src/relations/geometry.ts";
import { chordPair } from "../src/relations/extrusion.ts";
import { curveNormal, planeBasis, unitDuals } from "../src/relations/refs.ts";
import { capPoints, faceSource } from "../src/relations/solidref.ts";
import { dot, turnToParallel, vecSub } from "../src/relations/vec.ts";
import { del, extrude, set, setEnd } from "../src/operations.ts";
import { open } from "../src/persist.ts";
import { pullTo } from "../src/tools/engine.ts";
import { L, T, W, circleOn, onTop, plate, type Plate } from "./solids/scene.ts";
import { polygon } from "./profiles.ts";
import "../src/modules/builtin.ts";

const wasm = await readFile(new URL("../src/kernel/wasm-gen/neocad_kernel_bg.wasm", import.meta.url));
await ensureKernelLoaded(wasm);
console.log(`kernel: ${wasm.byteLength} bytes (${wasm.byteLength > 100_000 ? "a debug build — time nothing on it" : "a release build"})\n`);

const sub = (a: number[], b: number[]) => a.map((x, i) => x - b[i]);
const dotN = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
const len = (a: number[]) => Math.hypot(...a);
const unitN = (a: number[]) => a.map((x) => x / len(a));
const deg = (rad: number) => (rad * 180) / Math.PI;
const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : String(x));
const e = (x: number) => (x === 0 ? "0" : x.toExponential(1));

/** Every stored row's label and value at the current values — the problem's own evaluation, read for the table. */
function rows(m: Model): { label: string; value: number }[] {
  const ev = (m.problem as unknown as { evaluate(): { r: number[]; labels: (string | undefined)[]; storedRows: number } }).evaluate();
  return ev.r.slice(0, ev.storedRows).map((value, i) => ({ label: ev.labels[i] ?? `r${i}`, value }));
}

/** The rows off zero by more than `tol`, largest first, as `label value` cells. */
function offRows(m: Model, tol = 1e-6, most = 8): string {
  const off = rows(m).filter((r) => Math.abs(r.value) > tol).sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const shown = off.slice(0, most).map((r) => `${r.label} ${e(Math.abs(r.value))}`);
  if (off.length > most) shown.push(`… ${off.length - most} more under ${e(Math.abs(off[most].value))}`);
  return shown.length ? shown.join("; ") : "none";
}

/**
 * **The honest cap**: the relation `name` — an `onplane(point, e.lid|base)` —
 * has its rows taken out of the problem and one of this script's put in,
 * reading the cap's normal as **the chord of its extrude, as Duals** (option
 * A of walkthrough-gate.md): the far point's three, the cap point's three and
 * the chord pair's six variables, (q − p) · unit(twin − base). The relation's
 * entry stays, so `endRelation` still finds it and the extrusion still gives
 * no length row; the conflict search sees the new row as unowned.
 */
function honestCap(m: Model, name: string): void {
  const r = m.relationOf(name);
  const [point, face] = r.args as [string, string];
  const s = faceSource(m, face);
  if (!s || s.kind !== "cap") throw new Error(`${face} is no cap`);
  const feat = s.feature as ExtrudeFeature;
  const d = m.relationOf(feat.depth);
  const pair = chordPair(m, d.args[0] as string, d.args.slice(2) as string[])!;
  for (const b of r.blocks) m.problem.removeBlock(b);
  r.blocks.length = 0;
  const q = m.point(point), p = m.point(capPoints(m, feat, s.which)[0]);
  const b = m.point(pair.base), t = m.point(pair.twin);
  m.problem.addResidual(() => [...q.varIndices, ...p.varIndices, ...b.varIndices, ...t.varIndices], (l) => {
    const n = unitDuals(vecSub(l.slice(9, 12), l.slice(6, 9)));
    return [dot(vecSub(l.slice(0, 3), l.slice(3, 6)), n)];
  }, `${name}:honest(${point},${face})`);
}

/**
 * A `par(curve, plane)` paid in a length of the caller's choosing instead of
 * the curve's radius: its rows out, one of this script's in — the turn between
 * the curve's unit normal and the plane's datum normal (`turnToParallel`, as
 * geometry.ts's `parallel` writes it) times `k()`, read as the solve begins.
 */
function parPaidIn(m: Model, name: string, k: () => number): void {
  const r = m.relationOf(name);
  const [curve, plane] = r.args as [string, string];
  for (const b of r.blocks) m.problem.removeBlock(b);
  r.blocks.length = 0;
  const normal = curveNormal(m, curve)!;
  const basis = planeBasis(m, plane);
  m.problem.addResidual(normal, (l) => {
    const u = unitDuals(l);
    const v = basis().n.map((c) => Dual.constant(c));
    const scale = k();
    return turnToParallel(u, v).map((x) => x.mul(scale));
  }, `${name}:par(${curve},${plane})×k`);
}

// ---- step 1: the conflict test, datum and honest --------------------------------------

/** The conflict test's scene (test/throughrelation.test.ts): the squared plate, a hole through it from the top, held par to the top. */
function conflictScene(): { m: Model; p: Plate; e2: string; circle: string; centre: string; par: string; top: string } {
  const m = new Model(3);
  const p = plate(m);
  for (let i = 0; i < 3; i++) perpendicular(m, p.lines[i], p.lines[i + 1]);
  dist(m, p.base[0], p.base[1], L);
  dist(m, p.base[1], p.base[2], W);
  m.solve();
  const top = p.lid.slice(0, 3).join(".");
  const circle = circleOn(m, top, onTop(p, 50, 30), 5, p.t.uz);
  const centre = (m.entities.get(circle) as { center: string }).center;
  const par = [...m.relations.values()].find((r) => r.op === "parallel" && r.args[0] === circle)!.name;
  const e2 = extrude(m, circle, -1, { mode: "cut", end: "through" });
  if (!m.solve().solved) throw new Error("the hole does not solve");
  return { m, p, e2, circle, centre, par, top };
}

interface Reading {
  solved: boolean; iterations: number; max: number; off: string;
  slide: number; lean: number; chord: number; lateral: number; farD: number; lidOff: number; through: number;
}

/** What the conflict scene looks like now: the hole's slide, the chord's lean and length, and the lever at the far vertex. */
function read(m: Model, p: Plate, e2: string, centre: string, c0: number[], report: { solved: boolean; iterations: number; maxResidual: number }): Reading {
  const feat = m.featureOf(e2, "extrude");
  const d = m.relationOf(feat.depth);
  const pair = chordPair(m, d.args[0] as string, d.args.slice(2) as string[])!;
  const chord = sub(m.coords(pair.twin), m.coords(pair.base));
  const along = dotN(chord, p.t.uz);
  const lateral = Math.sqrt(Math.max(0, len(chord) ** 2 - along * along));
  const lean = Math.atan2(lateral, Math.abs(along));
  const far = m.relationOf(`${e2}_through`).args[0] as string;
  const lid = capPoints(m, feat, "lid")[0];
  const toFar = sub(m.coords(far), m.coords(lid));
  const inPlane = Math.sqrt(Math.max(0, len(toFar) ** 2 - dotN(toFar, p.t.uz) ** 2));
  const n = unitN(chord);
  return {
    solved: report.solved, iterations: report.iterations, max: report.maxResidual, off: offRows(m),
    slide: len(sub(m.coords(centre), c0)), lean, chord: len(chord), lateral, farD: inPlane,
    lidOff: dotN(sub(m.coords(lid), p.t.at(0, 0, 0)), p.t.uz), through: dotN(toFar, n),
  };
}

const header = () => {
  console.log("| variant | solved | iterations | max row | rows off zero (> 1e-6) | hole slid | chord lean | chord length | chord's lateral run | lid point off the base plane | lid point to far vertex, in-plane | lever × lean at the far vertex |");
  console.log("|---|---|---|---|---|---|---|---|---|---|---|---|");
};
const line = (name: string, r: Reading) =>
  console.log(`| ${name} | ${r.solved ? "SOLVED" : "CONFLICT"} | ${r.iterations} | ${e(r.max)} | ${r.off} | ${f(r.slide)} | ${f(deg(r.lean), 3)}° | ${f(r.chord)} | ${f(r.lateral)} | ${f(r.lidOff, 4)} | ${f(r.farD, 1)} | ${f(r.farD * Math.sin(r.lean))} |`);

type Variant = { name: string; prepare: (s: ReturnType<typeof conflictScene>) => void };

/** The conflict test on one variant: the dimension put on, the model's own solve, the reading; then the kernel solved on, to see where the valley leads. */
function conflictRun(v: Variant, onward: number[]): void {
  const s = conflictScene();
  const { m, p, e2, centre } = s;
  v.prepare(s);
  m.solve();
  const c0 = m.coords(centre);
  const feat = m.featureOf(e2, "extrude");
  const pairs = m.relationOf(feat.depth).args.slice(2) as string[];
  const d = dist(m, pairs[0], pairs[1], 15);
  m.searchMs = 60_000;
  const report = m.solve();
  const r = read(m, p, e2, centre, c0, report);
  line(v.name, r);
  if (!report.solved) {
    const said = m.conflicting(report);
    console.log(`|  ↳ named | ${said.conflicts.map((c) => `${c.culprit ?? "—"} against ${c.set.join(", ") || "nothing deletable"}${c.found ? "" : " (not found)"}`).join("; ")} | relations ${said.relations.join(", ")}; unowned ${said.unowned.join(", ") || "none"} | | | | | | | | | |`);
  }
  // A solve that was put back (CONFLICT) stands where it began; one that was not stands at its answer. Either way: solve on, plainly, to see where the rows lead.
  let total = 0;
  for (const more of onward) {
    const k = m.problem.solve({ maxIter: more });
    total += k.iterations;
    line(`  ↳ the kernel solved on, +${more} (${total} in all)`, read(m, p, e2, centre, c0, { solved: k.solved, iterations: k.iterations, maxResidual: k.maxResidual }));
  }
  void d;
}

console.log("## step 1 — the conflict test: a `dist` of 15 on a through cut through a plate 10 thick, the circle held `par` to the top (test/throughrelation.test.ts)");
console.log(`the status's bar: OFFENDING = ${OFFENDING}, absolute. 'lever × lean' is how far the lid plane would be from the far vertex, were the chord square and the lid where it is — the slide a lean of that size buys.\n`);
header();
const variants: Variant[] = [
  { name: "as built: the cap's normal a datum", prepare: () => {} },
  { name: "A: the cap's normal the chord, as Duals (honest)", prepare: (s) => honestCap(s.m, `${s.e2}_through`) },
  {
    name: "A + par(c1, top) paid in the cut's chord length (as it began)",
    prepare: (s) => {
      honestCap(s.m, `${s.e2}_through`);
      const feat = s.m.featureOf(s.e2, "extrude");
      const d = s.m.relationOf(feat.depth);
      const pair = chordPair(s.m, d.args[0] as string, d.args.slice(2) as string[])!;
      const [b, t] = [s.m.point(pair.base).varIndices, s.m.point(pair.twin).varIndices];
      parPaidIn(s.m, s.par, () => Math.max(1, Math.hypot(...[0, 1, 2].map((i) => s.m.valueBefore(t[i]) - s.m.valueBefore(b[i])))));
    },
  },
  {
    name: "A + par(c1, top) paid in the lid point's distance to the far vertex (as it began)",
    prepare: (s) => {
      honestCap(s.m, `${s.e2}_through`);
      const feat = s.m.featureOf(s.e2, "extrude");
      const far = s.m.point(s.m.relationOf(`${s.e2}_through`).args[0] as string).varIndices;
      const lid = s.m.point(capPoints(s.m, feat, "lid")[0]).varIndices;
      parPaidIn(s.m, s.par, () => Math.max(1, Math.hypot(...[0, 1, 2].map((i) => s.m.valueBefore(far[i]) - s.m.valueBefore(lid[i])))));
    },
  },
  {
    name: "A + par(c1, top) paid in the drawing's extent (as it began)",
    prepare: (s) => { honestCap(s.m, `${s.e2}_through`); parPaidIn(s.m, s.par, () => s.m.extent()); },
  },
];
for (const v of variants) conflictRun(v, [60, 240, 600]);

// ---- the valley, walked by hand -------------------------------------------------------------
//
// In the honest formulation every row is met to first order by a lean of θ
// bought with a slide of D = (15 − 10 cos θ) / sin θ along the top, and the
// rows that pay for the lean (the par of the circle, the perp of the chord)
// are θ times their length. So for **every** θ there is a drawing with every
// row under 5θ: the infimum of the residual is zero and nothing attains it.
// Seeded there by hand — the hole slid, the cut leaned toward the far vertex,
// the lid on it — and solved, to read the rows the solver sees at each step
// down the valley. What the solver finds on its own is wherever LM stops.

function valleyWalk(): void {
  console.log("\n## the valley walked by hand (A, honest): the hole seeded D along the top and the cut leaned θ toward the far vertex, then the kernel's solve");
  console.log("| lean θ seeded | slide D seeded (= (15 − 10cosθ)/sinθ) | solved | iterations | max row after | rows over 1e-3 after | lean after | lid point to far vertex after |");
  console.log("|---|---|---|---|---|---|---|---|");
  for (const degrees of [2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01]) {
    const s = conflictScene();
    const { m, p, e2, centre } = s;
    honestCap(m, `${e2}_through`);
    m.solve();
    const c0 = m.coords(centre);
    const feat = m.featureOf(e2, "extrude");
    const d = m.relationOf(feat.depth);
    const pair = chordPair(m, d.args[0] as string, d.args.slice(2) as string[])!;
    dist(m, pair.base, pair.twin, 15);
    const far = m.relationOf(`${e2}_through`).args[0] as string;
    const uz = p.t.uz;
    // The far vertex's foot on the top, and the in-plane way from the hole to it.
    const farTop = sub(m.coords(far), uz.map((c) => c * dotN(sub(m.coords(far), p.t.at(0, 0, T)), uz)));
    const toFar = sub(farTop, c0);
    const sHat = unitN(toFar);
    const theta = (degrees * Math.PI) / 180;
    const D = (15 - 10 * Math.cos(theta)) / Math.sin(theta);
    // The centre D short of the far vertex's foot along the way to it, the chord leaning toward it.
    const c = sub(farTop, sHat.map((x) => x * D));
    const way = [0, 1, 2].map((i) => -Math.cos(theta) * uz[i] + Math.sin(theta) * sHat[i]);
    const twin = c.map((x, i) => x + 15 * way[i]);
    const place = (point: string, at: number[]) => m.point(point).varIndices.forEach((v, i) => m.problem.setVar(v, at[i]));
    place(centre, c);
    place(pair.twin, twin);
    for (const circ of [m.featureOf(e2, "extrude").loops[0][0] as string, m.featureOf(e2, "extrude").twins[0][0]!]) {
      const nv = m.oriented(circ).normal!;
      const sign = Math.sign(dotN(nv.map((v) => m.problem.getVar(v)), uz)) || 1;
      nv.forEach((v, i) => m.problem.setVar(v, -sign * way[i]));
    }
    const k = m.problem.solve();
    const r = read(m, p, e2, centre, c0, { solved: k.solved, iterations: k.iterations, maxResidual: k.maxResidual });
    console.log(`| ${degrees}° | ${f(D, 1)} | ${k.solved ? "SOLVED" : "CONFLICT"} | ${k.iterations} | ${e(k.maxResidual)} | ${offRows(m, 1e-3)} | ${f(deg(r.lean), 3)}° | ${f(r.farD, 1)} |`);
  }
}
valleyWalk();

// ---- the lens of bug 85: twelve small frames, then the release ---------------------------

/**
 * The owner's lens (test/fixtures/owner-lens-cut-v23.neocad.json: a plate, a
 * circle across its edge, the D-shaped notch cut) made the walkthrough's: the
 * plate 10 thick and the cut through all, so `e2_through` holds its lid on a
 * far corner of the plate. Then bug 85's headless reproduction
 * (walkthrough-gate.md): twelve frames of 0.5 in the lid's plane, a release.
 */
async function lensScene(): Promise<{ m: Model; centre: string }> {
  const m = open(await readFile(new URL("./fixtures/owner-lens-cut-v23.neocad.json", import.meta.url), "utf8"));
  set(m, `${m.featureOf("e1", "extrude").depth}.value`, -T);
  m.solve();
  setEnd(m, "e2", "through");
  m.solve();
  if (!endRelation(m, m.featureOf("e2", "extrude"))) throw new Error("the lens cut is not held through");
  return { m, centre: "p9" };
}

function lensRun(name: string, m: Model, centre: string, frames: number, step: number): void {
  const basis = planeBasis(m, "p2.p1.p3")();
  const from = m.coords(centre);
  const its: number[] = [], maxes: number[] = [];
  for (let k = 1; k <= frames; k++) {
    const r = m.solveFrame(pullTo(m, centre, from.map((c, i) => c + basis.u[i] * step * k)));
    its.push(r.iterations); maxes.push(r.maxResidual);
  }
  const rel = m.problem.solve();
  const again = m.problem.solve();
  const atCap = its.filter((i) => i >= 60).length;
  console.log(`| ${name} | ${frames} × ${step} | ${atCap} of ${frames} at the cap; residuals ${e(Math.min(...maxes))}–${e(Math.max(...maxes))} | ${rel.iterations}, ${e(rel.maxResidual)} | ${again.iterations} | ${f(len(sub(m.coords(centre), from)))} | ${offRows(m, 1e-8)} |`);
}

console.log("\n## bug 85's lens, headless: the circle's centre dragged in the lid's plane, then the release (walkthrough-gate.md's reproduction)");
console.log("| variant | frames | frames at the 60-iteration cap; their residuals | the release (kernel): iterations, residual left | a further solve | the centre moved | rows off zero (> 1e-8) after |");
console.log("|---|---|---|---|---|---|---|");
for (const [frames, step] of [[12, 0.5], [12, 6]] as [number, number][]) {
  const a = await lensScene();
  lensRun("as built: datum", a.m, a.centre, frames, step);
  const b = await lensScene();
  honestCap(b.m, "e2_through");
  lensRun("A: honest", b.m, b.centre, frames, step);
}

// ---- the boss on a free block ------------------------------------------------------------

/** The up-to-face test's second half: a boss on the plate up to a free block's lid, the boss's lid pulled 5 along the plate's normal. */
function bossScene(): { m: Model; p: Plate; e3: string; block: string; blockLid: string[]; blockBase: string[] } {
  const m = new Model(3);
  const p = plate(m);
  for (let i = 0; i < 3; i++) perpendicular(m, p.lines[i], p.lines[i + 1]);
  dist(m, p.base[0], p.base[1], L);
  dist(m, p.base[1], p.base[2], W);
  m.solve();
  const top = p.lid.slice(0, 3).join(".");
  const { points: bp, lines: bl } = polygon(m, p.t, [[120, 0], [160, 0], [160, 40], [120, 40]]);
  for (let i = 0; i < 3; i++) perpendicular(m, bl[i], bl[i + 1]);
  dist(m, bp[0], bp[1], 40);
  dist(m, bp[1], bp[2], 40);
  const block = extrude(m, bl[0], 30, { mode: "new" });
  m.solve();
  const e3 = extrude(m, circleOn(m, top, onTop(p, 50, 30), 6, p.t.uz), 5, { end: "upto", face: `${block}.lid` });
  m.solve();
  set(m, `${m.featureOf(block, "extrude").depth}.value`, 42);
  m.solve();
  for (const q of bp) del(m, m.relationsNaming(q).find((x) => x.op === "onPlane")!.name);
  if (!m.solve().solved) throw new Error("the free block does not solve");
  const blockLid = m.featureOf(block, "extrude").twins[0].map((l) => m.line(l!).refs[0]);
  const blockBase = m.featureOf(block, "extrude").loops[0].map((l) => m.line(l as string).refs[0]);
  return { m, p, e3, block, blockLid, blockBase };
}

function bossRun(name: string, s: ReturnType<typeof bossScene>): void {
  const { m, p, e3, blockLid, blockBase } = s;
  const height = (q: string) => dotN(sub(m.coords(q), p.t.at(0, 0, 0)), p.t.uz);
  const lidPoint = capPoints(m, m.featureOf(e3, "extrude"), "lid")[0];
  const was = height(blockLid[0]), bossWas = height(lidPoint);
  const from = m.coords(lidPoint);
  let its = 0;
  for (let k = 1; k <= 12; k++) its += m.solveFrame(pullTo(m, lidPoint, from.map((c, i) => c + (5 * p.t.uz[i] * k) / 12))).iterations;
  const rel = m.solve();
  const tall = blockLid.map((q, i) => len(sub(m.coords(q), m.coords(blockBase[i]))));
  const [A, B, C] = blockLid.map((q) => m.coords(q));
  const n = unitN([sub(B, A)[1] * sub(C, A)[2] - sub(B, A)[2] * sub(C, A)[1], sub(B, A)[2] * sub(C, A)[0] - sub(B, A)[0] * sub(C, A)[2], sub(B, A)[0] * sub(C, A)[1] - sub(B, A)[1] * sub(C, A)[0]]);
  const tilt = deg(Math.acos(Math.min(1, Math.abs(dotN(n, p.t.uz)))));
  console.log(`| ${name} | ${f(height(lidPoint) - bossWas)} of 5 | ${f(height(blockLid[0]) - was)} | ${f(tilt, 2)}° | ${f(Math.min(...tall))}–${f(Math.max(...tall))} | ${its} | ${rel.iterations}, ${rel.solved ? "SOLVED" : "CONFLICT"} | ${offRows(m)} |`);
}

console.log("\n## the boss pulled up on a free block (test/throughrelation.test.ts, up to face): the register's 2.5 against 1.05");
console.log("| variant | the boss's lid rose | the block's lid corner rose | the block tilted | the block's height, corner to corner | frame iterations, 12 frames | the release | rows off zero after |");
console.log("|---|---|---|---|---|---|---|---|");
bossRun("as built: datum", bossScene());
{
  const s = bossScene();
  honestCap(s.m, `${s.e3}_upto`);
  bossRun("A: honest", s);
}
