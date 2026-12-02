// **The walkthrough gate** — the first ten minutes of the app, as the owner
// spends them, by finger on an iPhone and by mouse, from a blank canvas, and
// checked on the body afterwards (docs/plans/walkthrough-gate.md). It runs
// before anything else on every merge: `npm run gate:walkthrough`.
//
// The owner, 2026-11-26, after a hole in a block failed four different ways
// on the build he had: *"this is pretty basic stuff"*. Each of those four
// (bugs 80–84) passed the whole unit suite and was obvious within seconds in
// a browser. So this file is the sequence itself, every step asserted on the
// model and the log, never only on the screen:
//
//   blank canvas → Rectangle (tool) → Extrude (tool, ✓) → a circle drawn by a
//   press straight on the lid, no plane chosen → Cut (the Cut tool, from the
//   Extrude button's flyout) → ✓ → the hole is through: the circle and its
//   twin on the two faces, `extrude · cut` into e1, the log carries no refusal,
//   the kernel's body has the hole → the circle's centre nudged a little: the
//   hole stays, a further solve has nothing to do, the box's base is flat →
//   Undo back to the blank canvas one step at a time, each step's model as it
//   was → Redo to the hole → Save, as a person does it (the app menu) →
//   the page reloaded → New → Open the saved file → the same solids, by the
//   kernel's volume and the twins' places → the hole still nudges.
//
// Beside it, the Extrude button's own Cut mode, chosen before the pick and
// after (bugs 80 and 82's path, which the toolbar puts first), and the owner's
// lens: a circle crossing the plate's edge, Cut through all — the D-shaped
// notch — nudged by finger and by mouse: still built, no boolean failure in
// the log, settled exactly (bug 85: the finger's nudge used to leave the
// release stalled at 3.5e-7 and the kernel refusing a frame).
//
// NEOCAD_E2E_SHOTS keeps the pictures (docs/images/561–568 and 600–609); look at them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openApp, type AppContext } from "./harness.ts";
import { fingers, type Fingers } from "./fingers.ts";

const SHOTS = process.env.NEOCAD_E2E_SHOTS;
/** The box: 80 × 80, T thick. The Cut tool's default depth is 10, which is why T is: a hole right through by ✓ alone, as the owner presses it. */
const T = 10;

type Device = "iPhone" | "mouse";

// ---- the platform's file APIs, stubbed (files.e2e.ts's `platform`) ------------------
//
// Chromium plays both platforms: the desktop keeps its pickers, stubbed so the
// test can read what was written and hand back what is opened; the iPhone has
// no pickers and a share sheet, stubbed to record the file it is handed. The
// person's gesture is the same either way: the app menu's Save and Open….

interface Recorded {
  writes: { file: string; text: string }[];
  shares: { name: string; type: string; text: string }[];
  openWith: string | null;
}

function platform(p: { pickers: "stub" | "none"; share: "stub" | "none" }) {
  const w = window as unknown as Record<string, unknown>;
  const rec = { writes: [] as unknown[], shares: [] as unknown[], openWith: null as string | null };
  w.__files = rec;
  const handle = (name: string) => ({
    kind: "file",
    name,
    async getFile() { return new File([(w.__files as { openWith: string }).openWith ?? ""], name, { type: "application/json" }); },
    async createWritable() {
      let text = "";
      return { async write(t: string) { text += t; }, async close() { rec.writes.push({ file: name, text }); } };
    },
  });
  if (p.pickers === "none") {
    delete w.showSaveFilePicker;
    delete w.showOpenFilePicker;
  } else {
    w.showSaveFilePicker = async (o: { suggestedName?: string }) => handle(o?.suggestedName ?? "picked.zerocad.json");
    w.showOpenFilePicker = async () => [handle("opened.zerocad.json")];
  }
  const nav = navigator as unknown as Record<string, unknown>;
  if (p.share === "none") {
    delete nav.share;
    delete nav.canShare;
  } else {
    Object.defineProperty(navigator, "canShare", { configurable: true, value: (d: { files?: File[] }) => !!d?.files?.length });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (d: { files: File[] }) => { for (const f of d.files) rec.shares.push({ name: f.name, type: f.type, text: await f.text() }); },
    });
  }
}

// ---- a hand ------------------------------------------------------------------------

interface Hand {
  device: Device;
  /** A button of the chrome, pressed where it is. */
  button(selector: string): Promise<void>;
  /** A press at a world point, on the drawing. */
  click(world: number[]): Promise<void>;
  /** A press at one world point dragged to another. */
  drag(from: number[], to: number[]): Promise<void>;
  /** A drag that starts on a world point and moves the hand by pixels — a nudge, wherever the eye is. */
  nudge(from: number[], dx: number, dy: number): Promise<void>;
  /** A tool chosen from a group's flyout: the mouse hovers the group's button, the finger presses and slides. */
  flyout(group: string, tool: string): Promise<void>;
  /** A row of the app menu, by the command it types. */
  menu(command: string): Promise<void>;
  undo(): Promise<void>;
  redo(): Promise<void>;
}

/** A selector's middle, in page pixels (the mouse's) and in canvas pixels (the fingers'). */
async function middles(a: AppContext, selector: string): Promise<{ page: [number, number]; canvas: [number, number] }> {
  return a.page.$eval(selector, (el) => {
    const r = el.getBoundingClientRect();
    const c = document.getElementById("cv")!.getBoundingClientRect();
    return { page: [r.x + r.width / 2, r.y + r.height / 2] as [number, number], canvas: [r.x + r.width / 2 - c.x, r.y + r.height / 2 - c.y] as [number, number] };
  });
}

const flyoutOpen = (a: AppContext) => a.page.$eval("#flyout", (el) => !(el as HTMLElement).hidden);
const menuOpen = (a: AppContext) => a.page.evaluate(() => { const el = document.getElementById("appmenu"); return !!el && !el.hidden; });

async function until(what: () => Promise<boolean>, why: string, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await what()) return;
    await new Promise((r) => setTimeout(r, 60));
  }
  assert.fail(`${why}: not within ${ms} ms`);
}

async function handOf(a: AppContext, device: Device): Promise<Hand> {
  if (device === "mouse") {
    const mouseDrag = async (p: { x: number; y: number }, q: { x: number; y: number }) => {
      await a.page.mouse.move(p.x, p.y, { steps: 3 });
      await a.page.waitForTimeout(80);
      await a.page.mouse.down();
      await a.page.mouse.move(q.x, q.y, { steps: 12 });
      await a.page.mouse.up();
      await a.page.waitForTimeout(600);
    };
    const key = async (combo: string) => { await a.page.keyboard.press(combo); await a.page.waitForTimeout(400); };
    return {
      device,
      button: async (sel) => { const [x, y] = (await middles(a, sel)).page; await a.page.mouse.click(x, y); await a.page.waitForTimeout(300); },
      click: async (w) => { const c = await a.at(...await a.screenOf(w)); await a.page.mouse.move(c.x, c.y, { steps: 3 }); await a.page.waitForTimeout(80); await a.page.mouse.click(c.x, c.y); await a.page.waitForTimeout(350); },
      drag: async (from, to) => mouseDrag(await a.at(...await a.screenOf(from)), await a.at(...await a.screenOf(to))),
      nudge: async (from, dx, dy) => { const p = await a.at(...await a.screenOf(from)); await mouseDrag(p, { x: p.x + dx, y: p.y + dy }); },
      flyout: async (group, tool) => {
        // A hover opens the group's flyout beside the column; a click on its item arms it.
        await a.page.mouse.move(700, 400);
        const [x, y] = (await middles(a, `#toolbar button[data-group="${group}"]`)).page;
        await a.page.mouse.move(x, y);
        await until(() => flyoutOpen(a), `the ${group} flyout opens on hover`);
        const [ix, iy] = (await middles(a, `#flyout button[data-tool="${tool}"]`)).page;
        await a.page.mouse.move(ix, iy);
        await a.page.mouse.click(ix, iy);
        await a.page.waitForTimeout(300);
      },
      menu: async (command) => {
        const [x, y] = (await middles(a, "#logo")).page;
        await a.page.mouse.click(x, y);
        await until(() => menuOpen(a), "the app menu opens");
        const [ix, iy] = (await middles(a, `#appmenu [data-command='${command}']`)).page;
        await a.page.mouse.click(ix, iy);
        await a.page.waitForTimeout(400);
      },
      undo: () => key("Control+z"),
      redo: () => key("Control+Shift+z"),
    };
  }
  const f: Fingers = await fingers(a);
  const tapOn = async (sel: string) => { const [x, y] = (await middles(a, sel)).canvas; await f.tap(x, y); await a.page.waitForTimeout(500); };
  return {
    device,
    button: tapOn,
    click: async (w) => { const s = await a.screenOf(w); await a.at(s[0], s[1]); await f.tap(s[0], s[1]); await a.page.waitForTimeout(500); },
    drag: async (from, to) => { const s = await a.screenOf(from), e = await a.screenOf(to); await a.at(s[0], s[1]); await f.drag(s, e, 12); await a.page.waitForTimeout(600); },
    nudge: async (from, dx, dy) => { const s = await a.screenOf(from); await a.at(s[0], s[1]); await f.drag(s, [s[0] + dx, s[1] + dy], 12); await a.page.waitForTimeout(900); },
    flyout: async (group, tool) => {
      // A press on the group's button slid past the slop opens its flyout under
      // the finger; the finger glides onto the item and lifts (toolbargroups.e2e.ts).
      const from = (await middles(a, `#toolbar button[data-group="${group}"]`)).canvas;
      await f.down(from);
      await f.move([from[0] + 12, from[1]]);
      await until(() => flyoutOpen(a), `the ${group} flyout opens under the finger`);
      const to = (await middles(a, `#flyout button[data-tool="${tool}"]`)).canvas;
      await f.glide(6, to);
      await f.up();
      await a.page.waitForTimeout(400);
    },
    menu: async (command) => {
      await tapOn("#logo");
      await until(() => menuOpen(a), "the app menu opens");
      await tapOn(`#appmenu [data-command='${command}']`);
    },
    // A finger has no Ctrl+Z: the action strip's buttons type undo() and redo().
    undo: () => tapOn('#actions button[data-action="undo"]'),
    redo: () => tapOn('#actions button[data-action="redo"]'),
  };
}

// ---- reading the app -----------------------------------------------------------------

async function shot(a: AppContext, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await a.page.waitForTimeout(500);
  await a.page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

async function say(a: AppContext, source: string): Promise<void> {
  await a.type(source);
  await a.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await a.page.waitForTimeout(250);
}

async function ready(a: AppContext): Promise<void> {
  await a.page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("ready"), null, { timeout: 20_000 });
  await a.page.waitForTimeout(400);
}

/** The whole model as text — what the undo stack stores and a file carries. */
async function snapshot(a: AppContext): Promise<string> {
  const r = await a.repl("save()");
  assert.equal(r.ok, true, r.error ?? "");
  return r.value as string;
}

/** The face the app says is drawn under a canvas pixel, by its written name (clickonface.e2e.ts), or null. */
const faceAt = (a: AppContext, at: [number, number]) => a.page.evaluate(async (at) => {
  const [solidpickPath, solidrefPath] = ["/src/solidpick.ts", "/src/relations/solidref.ts"];
  const { faceUnder } = await import(solidpickPath);
  const { faceRef } = await import(solidrefPath);
  const { engine, model } = (window as never as { __neocad: { engine: { drawnFaces: unknown }; model: unknown } }).__neocad;
  const tag = faceUnder(engine.drawnFaces, at[0], at[1])?.name;
  return tag ? faceRef(model, tag) as string : null;
}, at);

interface Reading {
  features: [string, string | null, string | null][];
  /** The bodies layer's views: `e1[e1+e2]`. */
  views: string[];
  skipped: { feature: string; why: string }[];
  report: string[];
  status: string;
  warnRows: string[];
  /** The circles' centres, by name. */
  circles: Record<string, number[]>;
  radii: Record<string, number>;
  /** How far the base's fourth corner is off the plane of the other three. */
  baseOff: number;
  corners: number[][];
  /** What a further plain solve had to do. */
  settleIterations: number;
  settleMax: number;
  /** The kernel body's volume, when it has one. */
  volume: number | null;
  faces: number | null;
  /** The planes each point is held on by `onplane`, by the plane's name. */
  heldOn: Record<string, string[]>;
  pars: [string, string][];
  byKind: Record<string, number>;
  /** How far the worst point held `on` a circle or a line is off it — nothing of a cut's, since a cut keeps no points (bug 88). */
  crossings: number;
  /** The organiser's rows, each its name and what it says: `e2 cuts nothing`, `rg2 l5–l8 ∩ c1 — empty as the drawing stands`. */
  rows: string[];
}

async function read(a: AppContext): Promise<Reading> {
  return a.page.evaluate(() => {
    const N = (window as unknown as { __neocad: { model: any; bodies: any } }).__neocad; // eslint-disable-line @typescript-eslint/no-explicit-any
    const m = N.model, B = N.bodies;
    const P = (n: string): number[] => m.coords(n);
    const sub = (u: number[], v: number[]) => u.map((x, i) => x - v[i]);
    const cross = (u: number[], v: number[]) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const dot = (u: number[], v: number[]) => u.reduce((s, x, i) => s + x * v[i], 0);
    const unit = (u: number[]) => { const l = Math.hypot(...u); return u.map((x) => x / l); };
    const has = (n: string) => m.entities.has(n);
    const off = (a: string, b: string, c: string, d: string) => (has(a) && has(b) && has(c) && has(d)) ? Math.abs(dot(sub(P(d), P(a)), unit(cross(sub(P(b), P(a)), sub(P(c), P(a)))))) : 0;
    const views = B.views();
    const circles: Record<string, number[]> = {}, radii: Record<string, number> = {}, heldOn: Record<string, string[]> = {}, byKind: Record<string, number> = {};
    for (const e of m.entities.values()) {
      byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
      if (e.kind === "circle") { circles[e.name] = P(e.center); radii[e.name] = m.radius(e.name); }
      if (e.kind === "point") {
        const planes = [...m.relations.values()].filter((r: any) => r.op === "onPlane" && r.args[0] === e.name).map((r: any) => r.args[1]); // eslint-disable-line @typescript-eslint/no-explicit-any
        if (planes.length) heldOn[e.name] = planes;
      }
    }
    const settle = m.problem.solve();
    const solid = views[0]?.result?.solid ?? null;
    const crossings = Math.max(0, ...[...m.relations.values()].map((r: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (r.op === "onCircle") return Math.abs(Math.hypot(...sub(P(r.args[0]), P(m.circular(r.args[1]).center))) - m.radius(r.args[1]));
      if (r.op === "pointOnLine") {
        const [a, b] = m.line(r.args[1]).refs.map(P);
        const d = sub(b, a), w = sub(P(r.args[0]), a), t = dot(w, d) / dot(d, d);
        return Math.hypot(...sub(w, d.map((x: number) => x * t)));
      }
      return 0;
    }));
    return {
      features: [...m.features.values()].map((f: any) => [f.kind, f.mode ?? null, f.into ?? null]), // eslint-disable-line @typescript-eslint/no-explicit-any
      views: views.map((v: any) => `${v.name}[${v.features.join("+")}]`), // eslint-disable-line @typescript-eslint/no-explicit-any
      skipped: B.current?.skipped ?? [], report: B.report().lines,
      status: document.getElementById("status")?.textContent ?? "",
      warnRows: Array.from(document.querySelectorAll("#organiser .orow")).filter((r) => (r as HTMLElement).dataset.warn !== undefined).map((r) => r.querySelector(".oname")?.textContent ?? ""),
      circles, radii,
      baseOff: off("p1", "p2", "p3", "p4"),
      corners: ["p1", "p2", "p3", "p4"].filter(has).map(P),
      settleIterations: settle.iterations, settleMax: settle.maxResidual,
      volume: solid?.volume ?? null, faces: solid?.faces?.length ?? null,
      heldOn,
      pars: [...m.relations.values()].filter((r: any) => r.op === "parallel").map((r: any) => [r.args[0], r.args[1]] as [string, string]), // eslint-disable-line @typescript-eslint/no-explicit-any
      byKind,
      crossings,
      rows: Array.from(document.querySelectorAll("#organiser .orow")).map((r) => `${r.querySelector(".oname")?.textContent ?? ""} ${r.querySelector(".odetail")?.textContent ?? ""}`.trim()),
    };
  });
}

/**
 * The kernel's answer is asynchronous (`Bodies.sync`: one request in flight,
 * the newest waiting), so a reading of the bodies layer right after ✓, an
 * undo or an open can be of the body before. Waits until the first body has a
 * volume that stops changing, then reads.
 */
async function readBuilt(a: AppContext, what: string): Promise<Reading> {
  await kernelVolume(a, what);
  return read(a);
}

/** Waits until the first body has a volume that stops changing, and gives it. */
async function kernelVolume(a: AppContext, what: string): Promise<number> {
  let last: number | null = null;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const v = await a.page.evaluate(() => {
      const B = (window as unknown as { __neocad: { bodies: any } }).__neocad.bodies; // eslint-disable-line @typescript-eslint/no-explicit-any
      return B.views()[0]?.result?.solid?.volume ?? null;
    });
    if (v !== null && last !== null && Math.abs(v - last) < 1e-9) return v;
    last = v;
    await a.page.waitForTimeout(250);
  }
  assert.fail(`${what}: the kernel gave no settled body within 15 s (last ${last})`);
}

const REFUSALS = ["cuts nothing", "does not reach", "nothing of the body would be left", "could not be applied", "subtract failed", "cannot be laid out", "not built"];

/** The cut made a hole right through the box, read off the model, the bodies layer and the log. */
async function assertHole(a: AppContext, r: Reading, what: string, lidZ: number, farZ: number): Promise<void> {
  const log = await a.log();
  for (const refusal of REFUSALS) assert.ok(!log.includes(refusal), `${what}: the log says "${refusal}" — ${log.slice(-500)}`);
  assert.deepEqual(r.features, [["extrude", null, null], ["extrude", "cut", "e1"]], `${what}: the box and a cut into it`);
  const zs = Object.values(r.circles).map((c) => Math.round(c[2] * 1e6) / 1e6 + 0).sort((x, y) => x - y);
  assert.deepEqual(zs, [farZ, lidZ].sort((x, y) => x - y), `${what}: the circle and its twin on the two faces — a hole right through`);
  assert.deepEqual(r.views, ["e1[e1+e2]"], `${what}: the kernel built the box with its cut`);
  assert.deepEqual(r.skipped, [], `${what}: nothing refused`);
  assert.deepEqual(r.report, [], `${what}: nothing to say against the bodies`);
  assert.deepEqual(r.warnRows, [], `${what}: no row in the warning ink`);
  assert.match(r.status, /SOLVED/, `${what}: ${r.status}`);
  const organiser = await a.page.$eval("#organiser", (el) => (el.textContent ?? "").replace(/\s+/g, " "));
  assert.match(organiser, /e1\s*−\s*e2/, `${what}: the body row says e1 − e2`);
}

/** The drawing is settled: a further solve has nothing to do, and the box's base is flat. */
function assertSettled(r: Reading, what: string): void {
  assert.equal(r.settleIterations, 0, `${what}: settled — a further solve has nothing to do (it left ${r.settleMax})`);
  assert.ok(r.baseOff < 1e-6, `${what}: the box's base coplanar to 1e-6: ${r.baseOff}`);
}

/** The closed form of the box less a hole of radius `r`: what the kernel's volume is held to. */
const holeVolume = (r: number) => 80 * 80 * T - Math.PI * r * r * T;

// ---- the steps -------------------------------------------------------------------------

/** The Rectangle tool: 80 × 80 about the origin. */
async function rectangle(a: AppContext, h: Hand): Promise<void> {
  await h.button('#toolbar button[data-tool="rectangle"]');
  await h.drag([-40, -40, 0], [40, 40, 0]);
  const m = await a.model();
  assert.equal(m.byKind.line, 4, `the rectangle: four lines (${JSON.stringify(m.byKind)})`);
  assert.equal(await a.status(), "SOLVED");
}

/** The Extrude tool, a press inside the rectangle, ✓: a box T thick. */
async function extrude(a: AppContext, h: Hand): Promise<void> {
  await h.button('#toolbar button[data-tool="extrude"]');
  await h.click([0, 0, 0]);
  await a.page.click("#options .oact button.ok");
  await a.page.waitForTimeout(700);
  const m = await a.model();
  assert.equal(m.byKind.line, 12, "a box: twelve edges");
  assert.match(await a.log(), /e1\s+extrude of l1,l2,l3,l4, depth d1 = 10/, "the log says what was built");
  // Looked at from a corner, as the owner's screenshots are.
  await say(a, "orbit(0, -1.0); orbit(-0.8, 0); zoom(1.1)");
}

/** The Circle tool with no plane chosen: a press straight on the lid, dragged out to its rim. */
async function circleOnTheLid(a: AppContext, h: Hand): Promise<void> {
  const centre = await a.screenOf([0, 0, T]);
  assert.equal(await faceAt(a, centre), "e1.lid", "the press is going to land on the lid, and the app says so");
  await h.button('#toolbar button[data-tool="circle"]');
  await h.drag([0, 0, T], [12, 0, T]);
  const r = await read(a);
  assert.equal(r.byKind.circle, 1, `one circle (${JSON.stringify(r.byKind)}) — log: ${(await a.log()).slice(-300)}`);
  const [name, c] = Object.entries(r.circles)[0];
  assert.ok(Math.abs(c[2] - T) < 1e-6 && Math.hypot(c[0], c[1]) < 1, `its centre on the lid near its middle (a hand lands on pixels): ${c}`);
  assert.ok(Math.abs(r.radii[name] - 12) < 1.5, `its radius about 12: ${r.radii[name]}`);
  const centrePoint = Object.keys(r.heldOn).find((p) => r.heldOn[p].includes("e1.lid"));
  assert.ok(centrePoint, `the centre is held on the lid by onplane: ${JSON.stringify(r.heldOn)}`);
  assert.ok(r.pars.some(([x, y]) => x === name && y === "e1.lid"), `and the circle's normal par to it: ${JSON.stringify(r.pars)}`);
  assert.match(r.status, /SOLVED/);
}

/** The Cut tool from the Extrude button's flyout, a press inside the circle, ✓. */
async function cutTheHole(a: AppContext, h: Hand): Promise<void> {
  await h.flyout("sweep", "cut");
  assert.equal((await a.model()).activeTool, "cut", "the Cut tool armed from the flyout");
  await h.click([0, 0, T]);
  await a.page.click("#options .oact button.ok");
  await a.page.waitForTimeout(900);
}

// ---- the walkthrough -----------------------------------------------------------------

for (const device of ["iPhone", "mouse"] as const) {
  const open = () => openApp({
    ...(device === "mouse" ? {} : { device: "iPhone 13" }),
    init: { fn: platform, arg: device === "mouse" ? { pickers: "stub", share: "none" } : { pickers: "none", share: "stub" } },
  });
  const n = device === "iPhone" ? { hole: 561, nudged: 562, reopened: 563, lens: 564, station: 600 } : { hole: 565, nudged: 566, reopened: 567, lens: 568, station: 605 };

  test(`${device}: the walkthrough — rectangle, extrude, a circle on the lid, Cut, the hole nudged, undone to blank and redone, saved, reopened the same, nudged again`, async () => {
    const a = await open();
    // New and Open ask before discarding unsaved changes; a person says yes.
    a.page.on("dialog", (d) => void d.accept());
    try {
      await ready(a);
      const h = await handOf(a, device);
      const steps: { label: string; saved: string; points: number; features: number }[] = [];
      const mark = async (label: string) => {
        const r = await read(a);
        const saved = await snapshot(a);
        assert.notEqual(saved, steps.at(-1)?.saved, `${label} changed the drawing`);
        steps.push({ label, saved, points: r.byKind.point ?? 0, features: r.features.length });
      };
      await mark("blank");
      const blank = await read(a);
      assert.equal(blank.byKind.line ?? 0, 0, `a blank canvas: ${JSON.stringify(blank.byKind)}`);

      await rectangle(a, h);
      await mark("rectangle");
      await extrude(a, h);
      await mark("extrude");
      await circleOnTheLid(a, h);
      await mark("circle");
      await cutTheHole(a, h);
      const hole = await readBuilt(a, "the Cut tool from the flyout");
      await assertHole(a, hole, "the Cut tool from the flyout", T, 0);
      const radius = Object.values(hole.radii)[0];
      const volume = await kernelVolume(a, "the hole");
      assert.ok(Math.abs(volume - holeVolume(radius)) / holeVolume(radius) < 1e-3, `the kernel's body has the hole: ${volume} against ${holeVolume(radius)}`);
      await mark("cut");
      await shot(a, `${n.hole}-${device.toLowerCase()}-the-walkthrough-the-hole`);

      // The nudge: forty pixels along, sixteen down, from the centre.
      await h.nudge([0, 0, T], 40, 16);
      const nudged = await readBuilt(a, "after the nudge");
      await assertHole(a, nudged, "after the nudge", T, 0);
      assertSettled(nudged, "after the nudge");
      const slid = Math.hypot(...Object.values(nudged.circles)[0].map((c, i) => c - Object.values(hole.circles)[0][i]));
      assert.ok(slid > 3, `the circle slid ${slid} along the lid`);
      assert.ok(nudged.corners.every((c, i) => Math.hypot(...c.map((x, k) => x - hole.corners[i][k])) < 1e-2), "the box stood still");
      const nudgedVolume = await kernelVolume(a, "after the nudge");
      assert.ok(Math.abs(nudgedVolume - volume) / volume < 1e-3, `the hole is the same hole, moved: ${nudgedVolume} against ${volume}`);
      await mark("nudge");
      await shot(a, `${n.nudged}-${device.toLowerCase()}-the-walkthrough-the-hole-nudged`);

      // Undo, one step at a time, back to the blank canvas: each step's model as it was.
      for (let k = steps.length - 1; k >= 1; k--) {
        await h.undo();
        const r = await read(a);
        const was = steps[k - 1];
        assert.equal(await snapshot(a), was.saved, `undo ${steps.length - k}: back to "${was.label}" exactly`);
        assert.equal(r.byKind.point ?? 0, was.points, `undo to "${was.label}": ${was.points} points`);
        assert.equal(r.features.length, was.features, `undo to "${was.label}": ${was.features} features`);
        assert.match(r.status, /SOLVED|ready/, r.status);
      }
      assert.equal((await read(a)).byKind.line ?? 0, 0, "the blank canvas again");
      // And redo, forward through the same states, to the hole.
      for (let k = 1; k < steps.length; k++) {
        await h.redo();
        assert.equal(await snapshot(a), steps[k].saved, `redo ${k}: forward to "${steps[k].label}" exactly`);
      }
      const redone = await readBuilt(a, "after redo");
      await assertHole(a, redone, "after redo", T, 0);
      assertSettled(redone, "after redo");
      const redoneVolume = await kernelVolume(a, "after redo");
      assert.ok(Math.abs(redoneVolume - nudgedVolume) / volume < 1e-6, `the kernel's body back: ${redoneVolume} against ${nudgedVolume}`);

      // Save, as a person does it: the app menu's Save. The desktop's picker
      // writes the file; the phone's share sheet is handed it.
      const before = { saved: steps.at(-1)!.saved, points: await a.page.evaluate(() => { const m = (window as unknown as { __neocad: { model: any } }).__neocad.model; return Object.fromEntries([...m.entities.values()].filter((e: any) => e.kind === "point").map((e: any) => [e.name, m.coords(e.name)])); }) }; // eslint-disable-line @typescript-eslint/no-explicit-any
      await h.menu("saveFile()");
      await a.page.waitForFunction(() => { const r = (window as unknown as { __files: Recorded }).__files; return r.writes.length + r.shares.length === 1; }, null, { timeout: 5000 });
      const rec = await a.page.evaluate(() => (window as unknown as { __files: Recorded }).__files);
      const file = device === "mouse" ? rec.writes[0] : rec.shares[0];
      assert.ok(file.text.includes('"neocad-model"'), "a model file");
      assert.equal(file.text, before.saved, "the file holds exactly what save() writes");
      assert.match(await a.log(), /saved|downloaded|shared/);

      // The page reloaded — the autosave brings the drawing back, as a phone's
      // app resumes — then New, and Open… of the saved file.
      await a.page.reload({ waitUntil: "networkidle" });
      await ready(a);
      const h2 = await handOf(a, device);
      assert.deepEqual((await read(a)).byKind, redone.byKind, "the drawing survives the reload by autosave");
      await h2.menu("newFile()");
      await a.page.waitForTimeout(400);
      assert.equal((await read(a)).byKind.line ?? 0, 0, `New: a blank canvas (${(await a.log()).slice(-200)})`);
      if (device === "mouse") {
        await a.page.evaluate((text) => { (window as unknown as { __files: Recorded }).__files.openWith = text; }, file.text);
        await h2.menu("openFile()");
      } else {
        const [chooser] = await Promise.all([a.page.waitForEvent("filechooser"), h2.menu("openFile()")]);
        await chooser.setFiles({ name: "walkthrough.zerocad.json", mimeType: "application/json", buffer: Buffer.from(file.text) });
      }
      await a.page.waitForFunction(() => document.getElementById("log")?.textContent?.includes("opened "), null, { timeout: 10_000 });
      await a.page.waitForTimeout(500);
      const reopened = await readBuilt(a, "the file reopened");
      await assertHole(a, reopened, "the file reopened", T, 0);
      assertSettled(reopened, "the file reopened");
      assert.deepEqual(reopened.byKind, redone.byKind, "the same entities, kind for kind");
      const after = await a.page.evaluate(() => { const m = (window as unknown as { __neocad: { model: any } }).__neocad.model; return Object.fromEntries([...m.entities.values()].filter((e: any) => e.kind === "point").map((e: any) => [e.name, m.coords(e.name)])); }); // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const [name, at] of Object.entries(before.points)) {
        assert.ok(after[name], `${name} came back`);
        assert.ok(Math.hypot(...(at as number[]).map((x, i) => x - after[name][i])) < 1e-6, `${name} where it was: ${after[name]} against ${at}`);
      }
      const reopenedVolume = await kernelVolume(a, "the file reopened");
      assert.ok(Math.abs(reopenedVolume - nudgedVolume) / volume < 1e-6, `the same solid, by the kernel's volume: ${reopenedVolume} against ${nudgedVolume}`);
      assert.equal(reopened.faces, redone.faces, "and the same faces");
      await say(a, "orbit(0, -1.0); orbit(-0.8, 0); zoom(1.1)");
      await shot(a, `${n.reopened}-${device.toLowerCase()}-the-walkthrough-reopened-the-same-hole`);

      // And the hole still nudges, in the reopened file.
      const c = Object.values(reopened.circles)[0];
      await h2.nudge(c, -30, -10);
      const again = await readBuilt(a, "nudged after reopening");
      await assertHole(a, again, "nudged after reopening", T, 0);
      assertSettled(again, "nudged after reopening");
      const slid2 = Math.hypot(...Object.values(again.circles)[0].map((x, i) => x - c[i]));
      assert.ok(slid2 > 3, `the circle slid ${slid2} in the reopened file`);
      assert.deepEqual(a.pageErrors, []);
    } finally {
      await a.close();
    }
  });

  test(`${device}: the Extrude button's Cut mode, chosen after the pick and before it — both make the hole (bugs 80 and 82's path)`, async () => {
    const a = await open();
    try {
      await ready(a);
      const h = await handOf(a, device);
      await rectangle(a, h);
      await extrude(a, h);
      await circleOnTheLid(a, h);
      const drawn = await snapshot(a);
      // After the pick.
      await h.button('#toolbar button[data-tool="extrude"]');
      await h.click([0, 0, T]);
      await a.page.click('#options button:has-text("Cut")');
      await a.page.waitForTimeout(400);
      await a.page.click("#options .oact button.ok");
      await a.page.waitForTimeout(900);
      await assertHole(a, await readBuilt(a, "Cut after the pick"), "Cut after the pick", T, 0);
      assert.match(await a.log(), /extrude\("c1", -10, \{"mode":"cut"\}\)/, "the call signs the depth into the material");
      // Undone to the circle, and before the pick.
      await h.undo();
      assert.equal(await snapshot(a), drawn, "undo takes the cut back, nothing more");
      await h.button('#toolbar button[data-tool="extrude"]');
      await a.page.click('#options button:has-text("Cut")');
      await a.page.waitForTimeout(400);
      await h.click([0, 0, T]);
      await a.page.click("#options .oact button.ok");
      await a.page.waitForTimeout(900);
      await assertHole(a, await readBuilt(a, "Cut before the pick"), "Cut before the pick", T, 0);
      assert.deepEqual(a.pageErrors, []);
    } finally {
      await a.close();
    }
  });

  test(`${device}: the owner's lens — a circle across the edge, Cut through all, then dragged by stations: a round hole, the notch, nothing cut, the notch — the box unmoved, the radius kept, each saved and reopened the same (bugs 85, 87, 88)`, async () => {
    const a = await open();
    try {
      await ready(a);
      const h = await handOf(a, device);
      await rectangle(a, h);
      await extrude(a, h);
      // The Plane tool on the lid; the circle's centre 10 in from the edge at
      // x = 40, its rim 18 up, clear of every edge; the Cut tool from the
      // flyout, through all, at a press inside the lens.
      await h.button('#toolbar button[data-tool="plane"]');
      await h.click([-30, 30, T]);
      await h.button('#toolbar button[data-tool="circle"]');
      await h.drag([30, 0, T], [30, 18, T]);
      await h.flyout("sweep", "cut");
      await h.click([36, 0, T]);
      await a.page.selectOption('#options select.obeside[data-option="end"]', "through");
      await a.page.waitForTimeout(300);
      await a.page.click("#options .oact button.ok");
      await a.page.waitForTimeout(900);
      await say(a, "workplane(null)");
      await say(a, "orbit(0, -1.0); orbit(-0.8, 0); zoom(1.1)");
      await say(a, 'arm("select")');
      const made = await readBuilt(a, "the lens cut");
      const log0 = await a.log();
      for (const refusal of REFUSALS) assert.ok(!log0.includes(refusal), `made: the log says "${refusal}"`);
      assert.deepEqual(made.features, [["extrude", null, null], ["extrude", "cut", "e1"]]);
      assert.deepEqual([made.views, made.skipped, made.report], [["e1[e1+e2]"], [], []], "built, nothing refused");
      const r = made.radii.c1, d = 40 - made.circles.c1[0];
      assert.ok(d > 0 && d < r, `the circle crosses the edge: centre ${made.circles.c1}, radius ${r}`);
      assert.ok(Math.abs(r - 18) < 0.5, `drawn 18 up from its centre: ${r}`);
      const notchVolume = (cx: number) => {
        const s = 40 - cx; // the chord's distance from the centre: inside the plate while positive
        const segment = r * r * Math.acos(s / r) - s * Math.sqrt(r * r - s * s);
        return 80 * 80 * T - (Math.PI * r * r - segment) * T;
      };
      const want = notchVolume(made.circles.c1[0]);
      const volume = await kernelVolume(a, "the lens cut");
      assert.ok(Math.abs(volume - want) / want < 1e-3, `the kernel's notch: ${volume}, the closed form ${want}`);
      // A cut keeps no points of its own (bug 88): nothing is held on the circle or the edge.
      assert.equal(made.byKind.point, 10, `the box's eight corners, the circle's centre and its twin — nothing at the crossings: ${JSON.stringify(made.byKind)}`);
      assert.ok(made.rows.includes("rg2 l5–l8 ∩ c1"), `the regions list: inside the lid and inside the circle — ${made.rows.join(" | ")}`);
      await shot(a, `${n.station}-${device.toLowerCase()}-the-notch`);

      // **The owner's scenario, by stations** (docs/plans/cut-keeps-no-points.md):
      // the circle's centre dragged along the lid, the box never touched. Each
      // station is read once the kernel has settled, held to its closed form,
      // saved and reopened to the same solid, and photographed. The drag is
      // in the lid's plane — world point to world point — so nothing asks the
      // box to move: the question of what moves when a drag could be met in
      // several ways is the owner's (TODO.md, decisions needed).
      const KERNEL_FAILURES = ["nothing of the body would be left", "could not be applied", "subtract failed", "not built"];
      // The stations run from x = 18 to x = 62: the view centred between them,
      // clear of the panels a phone keeps at its top left.
      const centre = async (w: number[]) => {
        const [sx, sy] = await a.screenOf(w);
        const [W, H] = await a.page.$eval("#cv", (el) => [el.clientWidth, el.clientHeight]);
        await say(a, `pan(${Math.round(W / 2 - sx)}, ${Math.round(H / 2 - sy)})`);
      };
      await centre([40, 0, T]);
      const station = async (label: string, to: number[], expect: { volume: (cx: number) => number; cut: boolean }, picture: number) => {
        const before = await read(a);
        await h.drag(before.circles.c1, to);
        const now = await readBuilt(a, label);
        const log = await a.log();
        for (const failure of KERNEL_FAILURES) assert.ok(!log.includes(failure), `${label}: the log says "${failure}" — ${log.slice(-400)}`);
        assertSettled(now, label);
        assert.match(now.status, /SOLVED/);
        assert.ok(Math.hypot(...now.circles.c1.map((c, i) => c - to[i])) < 0.5, `${label}: the centre under the hand, ${now.circles.c1} for ${to}`);
        // The radius is dimensioned by nothing, so it stays what it was (pull-and-press.md); the box is linked to the circle by nothing but the plane.
        assert.ok(Math.abs(now.radii.c1 - r) < 1e-6 * r, `${label}: the radius ${now.radii.c1}, drawn ${r}`);
        // The box is a free body — four right angles and nothing else, as the
        // owner drew his, its size and its place held by nothing: both hold
        // to 1e-2 here (every side, both diagonals, every corner). They drift
        // under a drag's damped steps, in the motions nothing holds: the
        // through-all end holds a base corner on the cut's far cap, whose lag
        // within a frame tugs the box by a hair — measured 1.2e-3 on a side
        // by finger and 1.5e-3 at a corner over the longest station (32 along
        // the lid), where the owner's box went from 26 × 35 to 38 × 96 and
        // tilted. With its corners fixed, as the unit test's box is, it holds
        // to 1e-6 (test/keptsizes.test.ts).
        const spans = (c: number[][]) => [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2], [1, 3]].map(([i, j]) => Math.hypot(...c[i].map((x, k) => x - c[j][k])));
        spans(now.corners).forEach((s, i) => assert.ok(Math.abs(s - spans(made.corners)[i]) < 1e-2, `${label}: the box's shape — span ${i} is ${s}, was ${spans(made.corners)[i]}`));
        now.corners.forEach((c, i) => assert.ok(Math.hypot(...c.map((x, k) => x - made.corners[i][k])) < 1e-2, `${label}: corner ${i} moved to ${c} from ${made.corners[i]}`));
        assert.deepEqual(now.features, [["extrude", null, null], ["extrude", "cut", "e1"]], `${label}: the same two features`);
        if (expect.cut) {
          assert.deepEqual([now.views, now.skipped, now.report, now.warnRows], [["e1[e1+e2]"], [], [], []], `${label}: built, nothing refused`);
          assert.ok(now.rows.includes("rg2 l5–l8 ∩ c1"), `${label}: the regions list — ${now.rows.join(" | ")}`);
        } else {
          // Nothing cut: the cut's row says so in those words, the regions list says the region is empty, and the body is the plain plate.
          assert.ok(now.rows.includes("e2 cuts nothing"), `${label}: the cut's row — ${now.rows.join(" | ")}`);
          assert.ok(now.rows.includes("rg2 l5–l8 ∩ c1 — empty as the drawing stands"), `${label}: the regions list — ${now.rows.join(" | ")}`);
          assert.ok(now.report.some((l) => l.includes("cuts nothing")), `${label}: the kernel's report — ${now.report.join(" | ")}`);
        }
        const v = await kernelVolume(a, label);
        const form = expect.volume(now.circles.c1[0]);
        assert.ok(Math.abs(v - form) / form < 1e-3, `${label}: the kernel's body ${v}, the closed form ${form}`);
        await shot(a, `${picture}-${device.toLowerCase()}-${label.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`);
        // Saved and reopened: the same solid, the circle where it was left.
        const file = (await a.repl("save()")).value as string;
        await say(a, `open(${JSON.stringify(file)})`);
        await a.page.waitForTimeout(600);
        const back = await readBuilt(a, `${label}, reopened`);
        assert.ok(Math.hypot(...back.circles.c1.map((c, i) => c - now.circles.c1[i])) < 1e-9, `${label}, reopened: the circle where it was`);
        assert.equal(back.features.length, 2);
        const vBack = await kernelVolume(a, `${label}, reopened`);
        assert.ok(Math.abs(vBack - v) < 1e-6 * Math.max(1, v), `${label}, reopened: the same solid, ${vBack} for ${v}`);
        assert.equal((await a.repl("save()")).value, file, `${label}: the file reopens to itself`);
        await say(a, "orbit(0, -1.0); orbit(-0.8, 0); zoom(1.1)");
        await centre([40, 0, T]);
        await say(a, 'arm("select")');
        return now;
      };
      // Inward until the circle is wholly on the face: a round hole — the
      // station the owner expected and never got (the oracle's `box-through-hole`
      // closed form, at this radius).
      const hole = await station("the circle dragged inward, a round hole", [18, 0, T], { volume: () => 80 * 80 * T - Math.PI * r * r * T, cut: true }, n.station + 1);
      assert.ok(hole.circles.c1[0] + r < 40, `wholly on the face: centre ${hole.circles.c1}, radius ${r}`);
      // Back across the edge: the notch again, at the centre the hand left (`box-edge-lens`'s form).
      await station("back across the edge, the notch again", [30, 0, T], { volume: notchVolume, cut: true }, n.station + 2);
      // Clear off the plate: nothing cut, the row says so, the body is the plain plate (`box`'s form).
      const off = await station("clear off the plate, nothing cut", [62, 0, T], { volume: () => 80 * 80 * T, cut: false }, n.station + 3);
      assert.ok(off.circles.c1[0] - r > 40, `clear of the plate: centre ${off.circles.c1}, radius ${r}`);
      // And back on: the notch.
      const nudged = await station("back on the plate, the notch", [30, 0, T], { volume: notchVolume, cut: true }, n.station + 4);
      assertSettled(nudged, "after the stations");
      await shot(a, `${n.lens}-${device.toLowerCase()}-the-walkthrough-the-lens-nudged`);

      // Bug 87, in the app: a second Cut press on the plate, outside the lens,
      // took the lens's region — resolved to the lid minus the lens by a count
      // of the face's names — and cut everything but the lens. A region made
      // by a press remembers its point now, so the lens is the lens, the plate
      // round it is in no region, and this press makes a new one of the lid
      // minus the lens: 5 deep, typed into the depth.
      const logBeforeSecond = await a.log();
      await centre([0, 0, T]); // the stations left the view on the plate's far half; a phone's canvas is narrow
      await h.flyout("sweep", "cut");
      await h.click([0, 0, T]);
      const depth = (await a.page.$('#options input[data-option="depth"]')) ?? (await a.page.$("#options input"));
      assert.ok(depth, "the depth field");
      await depth!.fill("5");
      await a.page.waitForTimeout(300);
      await a.page.click("#options .oact button.ok");
      await a.page.waitForTimeout(900);
      const second = await readBuilt(a, "the second press");
      const log2 = await a.log();
      // The log keeps the station that cut nothing, said in those words once the
      // hand lifted; what the second press says is what came after it.
      const since = log2.slice(logBeforeSecond.length);
      for (const refusal of REFUSALS) assert.ok(!since.includes(refusal), `the second press: the log says "${refusal}" — ${since.slice(-400)}`);
      assert.deepEqual(second.features, [["extrude", null, null], ["extrude", "cut", "e1"], ["extrude", "cut", "e1"]], "a third feature, a cut into the plate");
      assert.deepEqual([second.views, second.skipped, second.report], [["e1[e1+e2+e3]"], [], []], "built, nothing refused");
      const after = log2.slice(log0.length);
      assert.ok(!/extrude\("rg2"/.test(after), `the press did not take the lens's region: ${after.slice(-300)}`);
      // At the centre the stations left the circle, which is near 30 but a hand's.
      const wantNow = notchVolume(nudged.circles.c1[0]);
      const want2 = wantNow - (80 * 80 - (80 * 80 * T - wantNow) / T) * 5;
      const volume2 = await kernelVolume(a, "the second press");
      assert.ok(Math.abs(volume2 - want2) / want2 < 1e-3, `the plate less the lens, less 5 of the lid round it: ${volume2}, the closed form ${want2} (the lens prism alone, 8494, before)`);
      assert.deepEqual(a.pageErrors, []);
    } finally {
      await a.close();
    }
  });
}
