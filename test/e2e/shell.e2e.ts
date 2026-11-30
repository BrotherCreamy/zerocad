// The shell tool, in a browser, by finger and by mouse (docs/plans/shell.md):
// the walkthrough's plate — Rectangle, Extrude ✓ — then Shell from the modify
// button's flyout, the lid pressed (its body picked, the lid left open), the
// kernel's preview hollow, ✓: a shell in the body's chain, its wall a
// dimension, the body the closed form; then Edit, a wall pressed too, ✓
// (`setOpen`); the wall set thicker than the plate — refused in words, the row
// says not built, the body stands; set back; saved and opened the same. Every
// reading of the bodies layer waits for the kernel's asynchronous answer.
//
// NEOCAD_E2E_SHOTS keeps the pictures (docs/images/569–576); look at them.
// Skips, saying so, without a kernel build.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { openApp, type AppContext } from "./harness.ts";
import { fingers } from "./fingers.ts";

const built = existsSync(new URL("../../src/solids/smlib-gen/smlib.mjs", import.meta.url));
const skip = built ? false : "no SMLib build — run `npm run build:solids`";

const SHOTS = process.env.NEOCAD_E2E_SHOTS;
/** The plate: 80 × 80, T thick (the walkthrough's), hollowed to a wall t. */
const T = 10, t = 2;
const plateVolume = 80 * 80 * T;
/** The plate hollowed with its lid open: the box less a cavity inset t from each wall and the base. */
const tray = (wall: number) => plateVolume - (80 - 2 * wall) * (80 - 2 * wall) * (T - wall);
/** The same with one side wall open too: the cavity reaches that wall. */
const trayOpenSide = (wall: number) => plateVolume - (80 - 2 * wall) * (80 - wall) * (T - wall);

type Device = "iPhone" | "mouse";

interface Hand {
  button(selector: string): Promise<void>;
  click(world: number[]): Promise<void>;
  drag(from: number[], to: number[]): Promise<void>;
  flyout(group: string, tool: string): Promise<void>;
}

async function middles(a: AppContext, selector: string): Promise<{ page: [number, number]; canvas: [number, number] }> {
  return a.page.$eval(selector, (el) => {
    const r = el.getBoundingClientRect();
    const c = document.getElementById("cv")!.getBoundingClientRect();
    return { page: [r.x + r.width / 2, r.y + r.height / 2] as [number, number], canvas: [r.x + r.width / 2 - c.x, r.y + r.height / 2 - c.y] as [number, number] };
  });
}

const flyoutOpen = (a: AppContext) => a.page.$eval("#flyout", (el) => !(el as HTMLElement).hidden);

async function until(what: () => Promise<boolean>, why: string, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await what()) return;
    await new Promise((r) => setTimeout(r, 60));
  }
  assert.fail(`${why}: not within ${ms} ms`);
}

/** The walkthrough's hand (walkthrough.e2e.ts), the four gestures this needs. */
async function handOf(a: AppContext, device: Device): Promise<Hand> {
  if (device === "mouse") {
    return {
      button: async (sel) => { const [x, y] = (await middles(a, sel)).page; await a.page.mouse.click(x, y); await a.page.waitForTimeout(300); },
      click: async (w) => { const c = await a.at(...await a.screenOf(w)); await a.page.mouse.move(c.x, c.y, { steps: 3 }); await a.page.waitForTimeout(80); await a.page.mouse.click(c.x, c.y); await a.page.waitForTimeout(350); },
      drag: async (from, to) => {
        const p = await a.at(...await a.screenOf(from)), q = await a.at(...await a.screenOf(to));
        await a.page.mouse.move(p.x, p.y, { steps: 3 });
        await a.page.waitForTimeout(80);
        await a.page.mouse.down();
        await a.page.mouse.move(q.x, q.y, { steps: 12 });
        await a.page.mouse.up();
        await a.page.waitForTimeout(600);
      },
      flyout: async (group, tool) => {
        await a.page.mouse.move(700, 400);
        const [x, y] = (await middles(a, `#toolbar button[data-group="${group}"]`)).page;
        await a.page.mouse.move(x, y);
        await until(() => flyoutOpen(a), `the ${group} flyout opens on hover`);
        const [ix, iy] = (await middles(a, `#flyout button[data-tool="${tool}"]`)).page;
        await a.page.mouse.move(ix, iy);
        await a.page.mouse.click(ix, iy);
        await a.page.waitForTimeout(300);
      },
    };
  }
  const f = await fingers(a);
  return {
    button: async (sel) => { const [x, y] = (await middles(a, sel)).canvas; await f.tap(x, y); await a.page.waitForTimeout(500); },
    click: async (w) => { const s = await a.screenOf(w); await a.at(s[0], s[1]); await f.tap(s[0], s[1]); await a.page.waitForTimeout(500); },
    drag: async (from, to) => { const s = await a.screenOf(from), e = await a.screenOf(to); await a.at(s[0], s[1]); await f.drag(s, e, 12); await a.page.waitForTimeout(600); },
    flyout: async (group, tool) => {
      const from = (await middles(a, `#toolbar button[data-group="${group}"]`)).canvas;
      await f.down(from);
      await f.move([from[0] + 12, from[1]]);
      await until(() => flyoutOpen(a), `the ${group} flyout opens under the finger`);
      const to = (await middles(a, `#flyout button[data-tool="${tool}"]`)).canvas;
      await f.glide(6, to);
      await f.up();
      await a.page.waitForTimeout(400);
    },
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

/** The face the app says is drawn under a canvas pixel, by its written name (walkthrough.e2e.ts), or null. */
const faceAt = (a: AppContext, at: [number, number]) => a.page.evaluate(async (at) => {
  const [solidpickPath, solidrefPath] = ["/src/solidpick.ts", "/src/relations/solidref.ts"];
  const { faceUnder } = await import(solidpickPath);
  const { faceRef } = await import(solidrefPath);
  const { engine, model } = (window as never as { __neocad: { engine: { drawnFaces: unknown }; model: unknown } }).__neocad;
  const tag = faceUnder(engine.drawnFaces, at[0], at[1])?.name;
  return tag ? faceRef(model, tag) as string : null;
}, at);

type Neo = {
  __neocad: {
    bodies: {
      settled: boolean;
      views(): { name: string; features: string[]; result: { solid: { volume: number; validity: { manifold: boolean; failures: number }; faces: { name: string }[] } } }[];
      trialAnswer(): { settled: boolean; why: string | null };
      report(): { lines: string[] };
      refusals(): Map<string, string>;
    };
    model: { blends: Map<string, { name: string; kind: string; open?: string[]; size: string; into: string }> };
  };
};

interface Settled { name: string; features: string[]; volume: number; valid: boolean; faces: string[] }

/** The kernel's view of the bodies once it has answered for the model as it is. */
async function settled(a: AppContext): Promise<Settled[]> {
  await a.page.waitForFunction(() => (window as never as Neo).__neocad.bodies.settled, undefined, { timeout: 30_000 });
  return a.page.evaluate(() => (window as never as Neo).__neocad.bodies.views().map((v) => ({
    name: v.name, features: v.features, volume: v.result.solid.volume,
    valid: v.result.solid.validity.manifold && v.result.solid.validity.failures === 0,
    faces: [...new Set(v.result.solid.faces.map((f) => f.name))].sort(),
  })));
}

/** The preview's answer: settled, and the kernel's refusal if it refused. */
async function previewed(a: AppContext): Promise<{ why: string | null; volume: number | null }> {
  await a.page.waitForFunction(() => (window as never as Neo).__neocad.bodies.trialAnswer().settled, undefined, { timeout: 30_000 });
  await a.page.waitForTimeout(100);
  return a.page.evaluate(() => {
    const b = (window as never as Neo).__neocad.bodies;
    return { why: b.trialAnswer().why, volume: b.views()[0]?.result.solid.volume ?? null };
  });
}

const shells = (a: AppContext) => a.page.evaluate(() =>
  [...(window as never as Neo).__neocad.model.blends.values()].filter((b) => b.kind === "shell").map((b) => ({ name: b.name, open: b.open, size: b.size, into: b.into })));

const report = (a: AppContext) => a.page.evaluate(() => (window as never as Neo).__neocad.bodies.report().lines);

const organiser = (a: AppContext) => a.page.$eval("#organiser", (el) => ({
  text: (el.textContent ?? "").replace(/\s+/g, " "),
  warn: Array.from(el.querySelectorAll(".orow")).filter((r) => (r as HTMLElement).dataset.warn !== undefined).map((r) => r.querySelector(".oname")?.textContent ?? ""),
}));

const REFUSALS = ["could not be applied", "cannot be laid out", "not built", "thicker than the body"];

/** A side wall of the plate that is in sight from where the camera is: its middle, and its written name. */
async function visibleWall(a: AppContext): Promise<{ at: number[]; name: string }> {
  for (const at of [[0, -40, T / 2], [40, 0, T / 2], [0, 40, T / 2], [-40, 0, T / 2]]) {
    const name = await faceAt(a, await a.screenOf(at));
    if (name && /^e1:l\d+$/.test(name)) return { at, name };
  }
  assert.fail("no side wall of the plate is in sight");
}

// ---- the test -------------------------------------------------------------------------

for (const device of ["iPhone", "mouse"] as const) {
  const n = device === "iPhone" ? { preview: 569, shelled: 570, edited: 571, refused: 572 } : { preview: 573, shelled: 574, edited: 575, refused: 576 };

  test(`${device}: the plate shelled with its lid open from the modify flyout, previewed and ✓; a wall opened by Edit; a wall too thick refused in words; saved and opened the same`, { skip }, async () => {
    const a = await openApp(device === "mouse" ? {} : { device: "iPhone 13" });
    try {
      await ready(a);
      const h = await handOf(a, device);
      // The walkthrough's plate: Rectangle, Extrude ✓, looked at from a corner.
      await h.button('#toolbar button[data-tool="rectangle"]');
      await h.drag([-40, -40, 0], [40, 40, 0]);
      await h.button('#toolbar button[data-tool="extrude"]');
      await h.click([0, 0, 0]);
      await a.page.click("#options .oact button.ok");
      await a.page.waitForTimeout(700);
      assert.equal((await a.model()).byKind.line, 12, "a box: twelve edges");
      await say(a, "orbit(0, -1.0); orbit(-0.8, 0); zoom(1.1)");
      assert.deepEqual(await settled(a), [], "a body of one feature is faces.ts's: nothing sent to the kernel");

      // Shell, from the modify button's flyout: armed, the kernel builds the one-extrude body so it has faces to pick.
      await h.flyout("modify", "shell");
      assert.equal((await a.model()).activeTool, "shell", "the shell tool armed from the flyout");
      const plain = await settled(a);
      assert.equal(plain.length, 1, "armed, the kernel builds the plate");
      assert.ok(Math.abs(plain[0].volume - plateVolume) < 1e-6);
      // The lid pressed: the body picked, the lid left open — the preview is the kernel's hollow body.
      const centre = await a.screenOf([0, 0, T]);
      assert.equal(await faceAt(a, centre), "e1.lid", "the press is going to land on the lid, and the app says so");
      await h.click([0, 0, T]);
      const p = await previewed(a);
      assert.equal(p.why, null, "the kernel took the shell");
      assert.ok(p.volume !== null && Math.abs(p.volume - tray(t)) < 1e-6, `the preview is the tray: ${p.volume} against ${tray(t)}`);
      assert.match((await a.page.textContent("#mode")) ?? "", /✓ to shell/);
      await shot(a, `${n.preview}-${device.toLowerCase()}-the-shell-previewed`);

      // ✓: one line typed, a shell in the chain, its wall a dimension, the body the closed form.
      await a.page.click("#options .oact button.ok");
      await a.page.waitForTimeout(700);
      const made = await shells(a);
      assert.deepEqual(made, [{ name: "e2", open: ["e1.lid"], size: "d2", into: "e1" }]);
      const log = await a.log();
      assert.ok(log.includes(`shell("e1", ${t}, ["e1.lid"])`), `✓ typed the call: ${log.slice(-400)}`);
      for (const refusal of REFUSALS) assert.ok(!log.includes(refusal), `the log says "${refusal}" — ${log.slice(-500)}`);
      const s = await settled(a);
      assert.equal(s.length, 1);
      assert.deepEqual(s[0].features, ["e1"], "the sweeps alone; the shell is a step of the chain");
      assert.ok(s[0].valid, "a valid solid");
      assert.ok(Math.abs(s[0].volume - tray(t)) < 1e-6, `the tray: ${s[0].volume}`);
      assert.deepEqual(s[0].faces, ["e1.base", "e1.base'", "e1.lid", "e1.m0", "e1.m0'", "e1.m1", "e1.m1'", "e1.m2", "e1.m2'", "e1.m3", "e1.m3'"],
        "five outside, the rim with the lid's name, five inside primed");
      const rels = (await a.repl("rels()")).value as string[];
      assert.ok(rels.some((l) => l.startsWith(`d2  shellThickness ${t}`)), `the wall is a dimension: ${rels.join(" / ")}`);
      let org = await organiser(a);
      assert.match(org.text, /e1\s*⊚\s*e2/, `the body row says e1 ⊚e2: ${org.text}`);
      assert.deepEqual(org.warn, [], "no row in the warning ink");
      assert.deepEqual(await report(a), [], "nothing to say against the bodies");
      assert.match(await a.status(), /SOLVED/);
      await shot(a, `${n.shelled}-${device.toLowerCase()}-the-shell`);

      // Edit: a side wall pressed too — open; ✓ types setOpen, and the cavity reaches that wall.
      await say(a, 'edit("e2")');
      assert.equal((await a.model()).activeTool, "edit shell");
      await previewed(a);
      const wall = await visibleWall(a);
      await h.click(wall.at);
      const q = await previewed(a);
      assert.equal(q.why, null);
      assert.ok(q.volume !== null && Math.abs(q.volume - trayOpenSide(t)) < 1e-6, `the preview reaches the wall: ${q.volume} against ${trayOpenSide(t)}`);
      await a.page.click("#options .oact button.ok");
      await a.page.waitForTimeout(700);
      assert.deepEqual((await shells(a))[0].open, ["e1.lid", wall.name], "the wall by the line it is swept from");
      assert.ok((await a.log()).includes(`setOpen("e2", ["e1.lid","${wall.name}"])`), `✓ typed setOpen: ${(await a.log()).slice(-300)}`);
      const two = await settled(a);
      assert.ok(Math.abs(two[0].volume - trayOpenSide(t)) < 1e-6, `two faces open: ${two[0].volume}`);
      assert.ok(two[0].valid);
      await shot(a, `${n.edited}-${device.toLowerCase()}-the-shell-a-wall-opened`);

      // A wall thicker than the plate: the dimension is set (it is a number), the kernel refuses in words, the row says not built, the body stands as it was — the plate.
      await say(a, `set("d2.value", ${T + 2})`);
      const refused = await settled(a);
      assert.ok(Math.abs(refused[0].volume - plateVolume) < 1e-6, `the shell left out, the plate stands: ${refused[0].volume}`);
      const lines = await report(a);
      assert.equal(lines.length, 1, `one line about it: ${lines}`);
      assert.match(lines[0], /^e2 could not be applied to e1: a wall of 12 is thicker than the body allows/);
      org = await organiser(a);
      assert.deepEqual(org.warn, ["e2"], "the shell's row in the warning ink");
      assert.match(org.text, /e2\s*not built/);
      await shot(a, `${n.refused}-${device.toLowerCase()}-the-shell-refused`);
      await say(a, `set("d2.value", ${t})`);
      const back = await settled(a);
      assert.ok(Math.abs(back[0].volume - trayOpenSide(t)) < 1e-6, "thin enough again, built again");
      assert.deepEqual(await report(a), []);

      // Save and open: the same hollow body, by replay, no kernel asked for the record.
      const saved = await a.repl("save()");
      assert.equal(saved.ok, true, saved.error ?? "");
      await a.repl(`SAVED = ${JSON.stringify(saved.value)}`);
      const opened = await a.repl("open(SAVED)");
      assert.equal(opened.ok, true, opened.error ?? "");
      await say(a, "orbit(0, -1.0); orbit(-0.8, 0); zoom(1.1)");
      const again = await settled(a);
      assert.equal(again.length, 1);
      assert.ok(Math.abs(again[0].volume - trayOpenSide(t)) < 1e-6, `the same body after the round trip: ${again[0].volume}`);
      assert.deepEqual(again[0].faces, two[0].faces);
      assert.deepEqual(await shells(a), [{ name: "e2", open: ["e1.lid", wall.name], size: "d2", into: "e1" }]);
      assert.deepEqual(a.pageErrors, []);
    } finally {
      await a.close();
    }
  });
}
