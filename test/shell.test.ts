// Shells of a body (docs/plans/shell.md), through the app's own path: the
// feature made by the operation, read off the model as a program (bodies.ts),
// evaluated by the real kernel, and checked against closed forms that never
// ask a kernel — then its place in the chain, the naming of what it makes, its
// open faces resolved lazily through a profile fillet, the model's edits of it,
// the kernel's refusals in words, the organiser, the command line and help().
// Skips, saying so, without a kernel build.

import { test } from "node:test";
import assert from "node:assert/strict";
import "../src/modules/builtin.ts";
import { Model } from "../src/model.ts";
import { del, describeShell, extrude, fillet, set, setOpen, shell } from "../src/operations.ts";
import { open, save } from "../src/persist.ts";
import { hide } from "../src/groups.ts";
import { chainsOf } from "../src/modes.ts";
import { Bodies, programOf } from "../src/bodies.ts";
import { openFaceNames } from "../src/operations.ts";
import { organiserSections, rowMenu } from "../src/organiser.ts";
import { labelFor } from "../src/glyphs.ts";
import { neocadScope } from "../src/replenv.ts";
import { Repl } from "../src/repl.ts";
import { OptionMemory } from "../src/tools/options.ts";
import { Evaluator, type BodyResult } from "../src/solids/evaluate.ts";
import { SolidsClient } from "../src/solids/client.ts";
import { L, T, W, circleOn, loadSolver, onTop, plate } from "./solids/scene.ts";
import { inProcessPort, kernel, noKernel as skip, smlibFactory } from "./solids/load.ts";

/** The model's body `name` through the kernel, as the app evaluates it — single sweeps too, with `all`. */
async function evaluate(m: Model, name = "e1", all = false): Promise<BodyResult> {
  const ev = new Evaluator(await kernel());
  const r = ev.run(programOf(m, all).program).bodies.find((b) => b.name === name);
  assert.ok(r, `${name} is a kernel body`);
  return r;
}

function solidOf(r: BodyResult): NonNullable<BodyResult["solid"]> {
  assert.ok(r.solid, `no solid: ${JSON.stringify(r.failed)}`);
  return r.solid;
}

const valid = (r: BodyResult) => assert.deepEqual(solidOf(r).validity, { manifold: true, failures: 0 });
const names = (r: BodyResult) => [...new Set(solidOf(r).faces.map((f) => f.name))].sort();
const close = (a: number, b: number, rel = 1e-12, what = "") => assert.ok(Math.abs(a - b) <= rel * Math.max(1, Math.abs(b)), `${what} ${a} against ${b}`);

/** The plate (L × W × T) hollowed to a wall t with its lid open: the box less a cavity inset t from each wall and the base. */
const tray = (t: number) => L * W * T - (L - 2 * t) * (W - 2 * t) * (T - t);
/** The same with no face open: a closed hollow, the cavity inset t all round. */
const hollow = (t: number) => L * W * T - (L - 2 * t) * (W - 2 * t) * (T - 2 * t);

let factory: Awaited<ReturnType<typeof smlibFactory>> | null = null;

/** A Bodies over an in-process Worker, settled — for what the page's report says. */
async function settledBodies(m: Model): Promise<Bodies> {
  factory ??= await smlibFactory();
  const bodies = new Bodies(new SolidsClient(() => inProcessPort(factory!)), () => {});
  bodies.sync(m);
  for (let i = 0; i < 400 && !bodies.settled; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(bodies.settled, "the kernel answered");
  return bodies;
}

// ---- by volume, against closed forms ------------------------------------------------

test("the plate shelled 2 with its lid open: V = abc − (a − 2t)(b − 2t)(c − t), inner faces primed, the rim keeps the lid's name", { skip }, async () => {
  await loadSolver();
  const m = new Model(3);
  const p = plate(m);
  const e = shell(m, p.feature, 2, ["e1.lid"]);
  assert.equal(e, "e2");
  assert.deepEqual(m.shellOf(e), { kind: "shell", name: "e2", into: "e1", open: ["e1.lid"], size: "d2", names: ["d2"], owns: ["d2"] });
  const r = await evaluate(m);
  valid(r);
  close(solidOf(r).volume, tray(2), 1e-12, "volume");
  // Five outside, the rim (the lid's name), five inside — each inner face the offset of its outer one, primed.
  assert.deepEqual(names(r), ["e1.base", "e1.base'", "e1.lid", "e1.m0", "e1.m0'", "e1.m1", "e1.m1'", "e1.m2", "e1.m2'", "e1.m3", "e1.m3'"]);
  assert.equal(solidOf(r).faces.length, 11);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.missing, []);
  // The rim is the lid less the opening.
  const rim = solidOf(r).faces.find((f) => f.name === "e1.lid")!;
  close(rim.area, L * W - (L - 4) * (W - 4), 1e-9, "the rim's area");
});

test("no face open is a closed hollow; two faces open; a wall by the line it is swept from", { skip }, async () => {
  await loadSolver();
  const m = new Model(3);
  const p = plate(m);
  shell(m, p.feature, 2);
  let r = await evaluate(m);
  valid(r);
  close(solidOf(r).volume, hollow(2), 1e-12, "closed hollow");
  assert.equal(solidOf(r).faces.length, 12);
  // The lid and the wall swept from the first line (y = 0 in the frame): the cavity reaches both.
  setOpen(m, "e2", ["e1.lid", `e1:${p.lines[0]}`]);
  assert.deepEqual(m.shellOf("e2").open, ["e1.lid", `e1:${p.lines[0]}`]);
  assert.deepEqual(programOf(m).program.bodies[0].nodes[1], { id: 2, op: "shell", open: ["e1.lid", "e1.m0"], thickness: 2 });
  r = await evaluate(m);
  valid(r);
  close(solidOf(r).volume, L * W * T - (L - 4) * (W - 2) * (T - 2), 1e-12, "lid and one wall open");
  assert.ok(!names(r).includes("e1.m0'"), `the open wall has no inner wall: ${names(r)}`);
  assert.ok(names(r).includes("e1.m1'"));
});

test("a face given by its place is journalled by its line, and follows the line when a profile fillet moves its place", { skip }, async () => {
  await loadSolver();
  const m = new Model(3);
  const p = plate(m);
  // The wall in place 2 is the third line's: written as that line, from the call on.
  shell(m, p.feature, 2, ["e1.m2"]);
  assert.deepEqual(m.shellOf("e2").open, [`e1:${p.lines[2]}`]);
  assert.deepEqual(openFaceNames(m, `e1:${p.lines[2]}`), ["e1.m2"]);
  // The profile's first corner rounded (docs/plans/fillets-one-thing.md): the
  // first two lines are set aside, construction, shorter lines stand in their
  // places and the arc joins them; the loop is five members, walked afresh,
  // so every wall's place is whatever the regeneration made it (the third
  // line's is 0, as it happens) — and the shell still opens that wall.
  fillet(m, p.lines[0], p.lines[1], 3);
  m.solve();
  assert.ok(m.isConstruction(p.lines[0]) && !m.isConstruction(p.lines[2]), "the corner's lines are set aside, the third stays");
  const place = openFaceNames(m, `e1:${p.lines[2]}`);
  assert.equal(place.length, 1);
  assert.match(place[0], /^e1\.m[0134]$/, `the wall has a place among the five, and not its old one: ${place}`);
  let node = programOf(m).program.bodies[0].nodes.find((n) => n.op === "shell");
  assert.deepEqual(node, { id: 2, op: "shell", open: place, thickness: 2 });
  let r = await evaluate(m);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.missing, []);
  const got = names(r);
  assert.ok(!got.includes(`${place[0]}'`), `the open wall, in its new place, has no inner wall: ${got}`);
  const inner = got.filter((n) => /^e1\.m\d'$/.test(n));
  assert.equal(inner.length, 4, `the other four walls — the arc's among them — are hollowed: ${got}`);
  // The closed form: the rounded plate (a spandrel prism gone from its corner)
  // less the cavity, a box inset t from the base and the three closed walls,
  // reaching the open wall, its corner rounded to r − t.
  const spandrel = (radius: number) => (1 - Math.PI / 4) * radius * radius;
  const t = 2, rounded = L * W * T - spandrel(3) * T, cavity = ((L - 2 * t) * (W - t) - spandrel(3 - t)) * (T - 2 * t);
  close(solidOf(r).volume, rounded - cavity, 1e-9, "the rounded plate less its cavity");
  // Manifold, and the volume exact — but SMLib's own consistency check
  // reports failures (2 here, 1 with the lid open, 0 for a plain tray and 0
  // when the round is a kernel fillet's face) on the offset of the extruded
  // arc's B-spline wall. The app reads `manifold`, never `failures`; what the
  // flag means is filed in TODO (docs/plans/shell.md, As built), not asserted
  // away: the number is recorded here so a change in it is seen.
  assert.equal(solidOf(r).validity.manifold, true);
  assert.ok(solidOf(r).validity.failures <= 2, `the checker's flags on the arc wall's offset: ${solidOf(r).validity.failures}`);
  // A wall the corner's fillet set aside is still named by its line — the
  // shorter line standing for it (`standsFor`) — so it resolves to a place too.
  const aside = openFaceNames(m, `e1:${p.lines[1]}`);
  assert.equal(aside.length, 1);
  assert.match(aside[0], /^e1\.m\d$/);
  assert.notEqual(aside[0], place[0]);
  // **A kernel limitation, kept** (docs/plans/shell.md, As built): SMLib will
  // not leave a wall open where it runs smoothly into the rounded corner's
  // wall — whatever the thickness, and with the arc's wall open too — and
  // says so in words a person can act on. Measured 2026-11-30.
  setOpen(m, "e2", [`e1:${p.lines[1]}`]);
  r = await evaluate(m);
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0].why, /cannot leave a face open where it runs smoothly into a rounded face beside it \(e1\.m\d into e1\.m\d\) — open another face, or leave that corner square/);
  node = programOf(m).program.bodies[0].nodes.find((n) => n.op === "shell");
  assert.deepEqual(node, { id: 2, op: "shell", open: aside, thickness: 2 });
});

// ---- the chain -------------------------------------------------------------------------

test("the shell's place in the chain: after what it hollows, and a cut made after it cuts the hollow body; hidden, it is left out", { skip }, async () => {
  await loadSolver();
  const m = new Model(3);
  const p = plate(m);
  shell(m, p.feature, 2, ["e1.lid"]);
  // A hole through the tray from the lid's plane: only the floor is material there.
  const top = p.lid.slice(0, 3).join(".");
  const hole = extrude(m, circleOn(m, top, onTop(p, 50, 30), 6, p.t.uz), -T, { mode: "cut" });
  m.solve();
  const [chain] = chainsOf(m).bodies;
  assert.deepEqual(chain.steps.map((s) => s.name), ["e1", "e2", hole]);
  assert.deepEqual(chain.features.map((s) => s.name), ["e1", hole], "the sweeps alone");
  let r = await evaluate(m);
  valid(r);
  close(solidOf(r).volume, tray(2) - Math.PI * 36 * 2, 1e-9, "the hole takes the floor's thickness only");
  // Hidden: the body is drawn without it — the plate with a hole right through.
  hide(m, "e2");
  assert.deepEqual(chainsOf(m).bodies[0].steps.map((s) => s.name), ["e1", hole]);
  r = await evaluate(m);
  close(solidOf(r).volume, L * W * T - Math.PI * 36 * T, 1e-9, "unshelled, the hole goes right through");
});

// ---- the dimension, the file, deletion ----------------------------------------------------

test("the thickness is a dimension: set, save and open, undo by replay; del of the dimension leaves it unbuilt; del of the shell leaves the solid as it was", { skip }, async () => {
  await loadSolver();
  const m = new Model(3);
  const p = plate(m);
  const e = shell(m, p.feature, 2, ["e1.lid"]);
  const s = m.shellOf(e);
  assert.equal(s.size, "d2");
  assert.deepEqual(m.relationOf("d2").args, [2]);
  assert.equal(m.relationOf("d2").op, "shellThickness");
  assert.equal(labelFor("shellThickness", [2]), "t2");
  assert.equal(set(m, "d2.value", 3), "d2");
  close(solidOf(await evaluate(m)).volume, tray(3), 1e-12, "set");
  assert.throws(() => set(m, "d2.value", 0), /a shell's thickness is a length more than 0/);
  assert.deepEqual(m.relationOf("d2").args, [3], "a refused set leaves the value");
  // Save and open: the journal replays it, no kernel asked, no format change.
  const text = save(m);
  const journal = JSON.parse(text).journal as { op: string; args: unknown[] }[];
  assert.deepEqual(journal.filter((j) => ["shell", "set"].includes(j.op)), [{ op: "shell", args: ["e1", 2, ["e1.lid"]] }, { op: "set", args: ["d2.value", 3] }]);
  const m2 = open(text, 3);
  assert.deepEqual(m2.shellOf("e2"), m.shellOf("e2"));
  close(solidOf(await evaluate(m2)).volume, tray(3), 1e-12, "reopened");
  // del of the dimension leaves the shell, unbuilt and saying why — a relation
  // a feature made is deletable like any other (docs/plans/linked-profiles.md).
  const m3 = open(text, 3);
  assert.deepEqual(del(m3, "d2"), ["d2"]);
  assert.equal(m3.shellOf("e2").unbuilt, "its thickness d2 is deleted");
  assert.deepEqual(chainsOf(m3).left, [{ feature: "e2", why: "its thickness d2 is deleted" }]);
  assert.deepEqual(chainsOf(m3).bodies.map((c) => c.steps.map((x) => x.name)), [["e1"]], "the body without its shell");
  assert.match(organiserSections(m3).find((x) => x.id === "features")!.rows.find((r) => r.name === "e2")!.detail, /shell · unbuilt/);
  // del of the shell takes its dimension and nothing else: the owner's "nothing is consumed".
  const m4 = open(text, 3);
  const before = [...m4.entities.keys()].sort();
  assert.deepEqual(del(m4, "e2"), ["e2", "d2"]);
  assert.ok(!m4.relations.has("d2") && !m4.blends.has("e2"));
  assert.deepEqual([...m4.entities.keys()].sort(), before, "every entity stays");
  assert.ok(m4.features.has("e1"));
  close(solidOf(await evaluate(m4, "e1", true)).volume, L * W * T, 1e-12, "the solid as it was");
  // A body deleted leaves its shell out, said.
  const m5 = open(text, 3);
  del(m5, "e1");
  assert.deepEqual(chainsOf(m5).left, [{ feature: "e2", why: "it hollows e1, which is no longer there" }]);
});

test("refusals in words, where they are typed", { skip }, async () => {
  await loadSolver();
  const m = new Model(3);
  const p = plate(m);
  assert.throws(() => shell(m, "e9", 2), /takes the body first/);
  assert.throws(() => shell(m, p.feature, 0), /a shell's thickness is a length more than 0/);
  assert.throws(() => shell(m, p.feature, -2), /more than 0/);
  assert.throws(() => shell(m, p.feature, 2, "e1.lid" as never), /as a list/);
  assert.throws(() => shell(m, p.feature, 2, ["e1.lid|e1.m0"]), /is not a face's name/);
  assert.throws(() => shell(m, p.feature, 2, ["l1"]), /is not a face's name/);
  assert.throws(() => shell(new Model(2), "e1", 2), /2D model has no solid/);
  assert.throws(() => setOpen(m, p.feature, []), /takes a shell first/);
  assert.equal(m.blends.size, 0, "a refusal makes nothing");
  assert.equal(m.relations.size, [...m.relations.keys()].length);
});

// ---- the kernel's refusals, as the page says them -----------------------------------------

test("a wall thicker than the body: refused in words, the body stands as it was, the row says not built; a face it has not: said, the rest open; none of them: refused", { skip }, async () => {
  await loadSolver();
  const m = new Model(3);
  const p = plate(m);
  shell(m, p.feature, 12, ["e1.lid"]);
  let r = await evaluate(m);
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].id, 2);
  assert.match(r.failed[0].why, /a wall of 12 is thicker than the body allows/);
  close(solidOf(r).volume, L * W * T, 1e-12, "the chain goes on with the plate as it was");
  const bodies = await settledBodies(m);
  assert.match(bodies.refusals().get("e2") ?? "", /e2 could not be applied to e1: a wall of 12 is thicker than the body allows/);
  const rows = organiserSections(m, [], null, bodies.refusals()).find((x) => x.id === "features")!.rows;
  const row = rows.find((x) => x.name === "e2")!;
  assert.equal(row.detail, "not built");
  assert.match(row.warn ?? "", /thicker than the body allows/);
  assert.match(rowMenu(m, "e2", [], null, bodies.refusals())!.header ?? "", /^e2  shell of e1, open e1\.lid  ·  not built: /);
  // Thin enough again: built, nothing said.
  set(m, "d2.value", 2);
  r = await evaluate(m);
  assert.deepEqual(r.failed, []);
  close(solidOf(r).volume, tray(2));
  // A face the body has not — a wall of a line that is no wall of e1 — is said and left out; the lid is still open.
  setOpen(m, "e2", ["e1.lid", "e1.m7"]);
  r = await evaluate(m);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.missing, [{ node: 1, id: 2, edges: ["e1.m7"] }]);
  close(solidOf(r).volume, tray(2));
  const again = await settledBodies(m);
  assert.match(again.refusals().get("e2") ?? "", /e2 no longer opens e1\.m7 — e1 has no such face now/);
  // None of the faces it names: refused, as a fillet none of whose edges is left is.
  setOpen(m, "e2", ["e1.m7"]);
  r = await evaluate(m);
  assert.match(r.failed[0]?.why ?? "", /none of the faces it opens is on the body now \(e1\.m7\)/);
  close(solidOf(r).volume, L * W * T, 1e-12, "the plate as it was");
});

// ---- the organiser, the command line, help ----------------------------------------------

test("the organiser lists a shell among the features, signs it ⊚ in its body's chain, and its menu names the open faces", async () => {
  await loadSolver();
  const m = new Model(3);
  const p = plate(m);
  shell(m, p.feature, 2, ["e1.lid", `e1:${p.lines[2]}`]);
  const [bodies, , features] = organiserSections(m, []);
  assert.equal(bodies.rows[0].detail, "⊚e2");
  assert.deepEqual(features.rows.map((r) => [r.name, r.detail]), [["e1", "extrude"], ["e2", "shell"]]);
  const menu = rowMenu(m, "e2")!;
  assert.equal(menu.header, `e2  shell of e1, open e1.lid e1:${p.lines[2]}`);
  assert.deepEqual(menu.items.map((i) => i.label), ["Edit e2", "Construction", "Delete"]);
  assert.equal(describeShell(m, m.shellOf("e2")), `e2  shell of e1, wall d2 = 2, open e1.lid e1:${p.lines[2]}`);
  setOpen(m, "e2", []);
  assert.equal(rowMenu(m, "e2")!.header, "e2  shell of e1, closed");
});

test("typed: shell at the command line, ls() and help() say it, edit() opens the shell dialog with the wall", async () => {
  await loadSolver();
  const m = new Model(3);
  const p = plate(m);
  const armed: unknown[] = [];
  const repl = new Repl(neocadScope({ model: m, optionMemory: new OptionMemory(null), arm: (...a: unknown[]) => { armed.push(a); } }));
  const r = await repl.eval(`shell("${p.feature}", 2, ["e1.lid", "e1.m2"])`);
  assert.equal(r.ok, true, r.error?.message ?? "");
  assert.equal(r.value, "e2");
  // A wall given by its place is held as its line.
  assert.deepEqual(m.shellOf("e2").open, ["e1.lid", `e1:${p.lines[2]}`]);
  const ls = (await repl.eval("ls()")).value as string[];
  assert.ok(ls.some((l) => l.includes(`e2  shell of e1, wall d2 = 2, open e1.lid e1:${p.lines[2]}`)), ls.join("\n"));
  const rels = (await repl.eval("rels()")).value as string[];
  assert.ok(rels.some((l) => l.startsWith("d2  shellThickness 2")), rels.join("\n"));
  const help = (await repl.eval("help()")).value as string;
  assert.match(help, /shell\("e1", 2, \["e1\.lid"\]\) hollows a body to a wall 2 thick/);
  assert.match(help, /setOpen\("e3", \[\.\.\.\]\)/);
  const e = await repl.eval('edit("e2")');
  assert.equal(e.ok, true, e.error?.message ?? "");
  assert.deepEqual(armed, [["edit shell", { thickness: 2 }, "e2"]]);
  const so = await repl.eval('setOpen("e2", ["e1.base"])');
  assert.equal(so.ok, true, so.error?.message ?? "");
  assert.deepEqual(m.shellOf("e2").open, ["e1.base"]);
});
