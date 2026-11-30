// Shell a body: tap the faces to leave open, see it hollowed, ✓.
//
// docs/plans/shell.md. The owner, asked whether a shell is wanted: *"yes."*
// Armed — from the modify button beside the round tool, or typed — a press on
// a face of a solid picks its body and leaves that face open; another face,
// another opening; a face picked again closes it; a press on an edge of a
// solid picks the body with nothing open, a closed hollow. The wall thickness
// is in the options panel. The preview is the kernel's (`SolidsAccess.trial`):
// the body built with the shell in its chain, drawn in the body's place,
// shaded as it will be — so the hollow is seen through the open face before
// ✓, as a fillet is seen rounded. ✓ (or Enter) types one line,
// `shell("e1", 2, ["e1.lid"])`, as one undo step.
//
// **Faces are picked on the body as drawn, the preview included**, and the
// picks are written names (`e1.lid`, `e1:l2` — relations/solidref.ts's
// `faceRef` of the kernel's tag), which is what survives the preview being
// rebuilt under them. In the preview an open face is the rim it left, which
// keeps its name, so a press on the rim closes it again; an inner wall is its
// outer face's offset, named primed (`e1.base'`), and a press on it is a press
// on that face — the floor seen through the open lid opens the base.
//
// The edit dialog (`edit("e3")`, Edit on the organiser row) is the same tool
// opened on a shell that exists: its faces picked, its wall in the panel, the
// preview the shell as edited, ✓ typing `setOpen` and `set` as one step.

import { press, type FeatureDialog, type FeatureStep, type Hand, type PointerInfo, type RenderContext, type How } from "./tool.ts";
import type { OptionSpecs } from "./options.ts";
import { FeatureTool, callText } from "./feature.ts";
import { REGION_GREEN } from "./region.ts";
import { nextFeatureNumber } from "./blend.ts";
import { isShellFeature, type ShellFeature } from "../model.ts";
import { modifierSize, openFaceNames, set, setOpen, shell } from "../operations.ts";
import { PREFIX, type BlendTrial, type BodyView } from "../bodies.ts";
import { edgePoints } from "../kerneledges.ts";
import { faceRef } from "../relations/solidref.ts";

/** A new shell's wall, when nothing was typed or remembered. */
export const DEFAULT_THICKNESS = 2;

const positive = (v: unknown) => ((v as number) > 0 ? null : "must be more than 0");

/** What a press would pick: a body, and the face of it under the hand (its written name) — or the body alone, from an edge. */
interface Hit {
  body: string;
  face: string | null;
  /** The face's index in the body as drawn, to light it. */
  index: number | null;
}

abstract class ShellToolBase extends FeatureTool {
  readonly kernelEdges = true;
  /** The body hollowed — one at a time. */
  protected body: string | null = null;
  /** The faces left open, by written name, in the order picked. */
  protected open: string[] = [];
  private under: Hit | null = null;
  private ui = 1;
  /** The kernel's refusal last said aloud, so it is said once. */
  private toldWhy = "";

  protected thicknessOf(values: Record<string, unknown>): number {
    const v = values.thickness;
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : DEFAULT_THICKNESS;
  }

  /** The feature number the preview runs under. */
  protected abstract trialId(): number;
  /** The shell the trial stands in for (an edit), or none (a new one, appended). */
  protected abstract replaceId(): number | undefined;

  /** The preview to ask for, or null for none: the body with this shell in its chain. */
  protected trialNow(): BlendTrial | null {
    if (this.body === null) return null;
    const replace = this.replaceId();
    const m = this.ctx.model;
    // The kernel's names of this build, as bodies.ts resolves a record's (docs/plans/shell.md).
    const open = this.open.flatMap((n) => openFaceNames(m, n));
    return {
      body: this.body,
      node: { id: this.trialId(), op: "shell", open, thickness: this.thicknessOf(this.values()) },
      ...(replace === undefined ? {} : { replace }),
    };
  }

  /** A drawn face's written name: an inner wall is its outer face's (the prime dropped), a wall its line's. */
  private written(kernelName: string): string {
    return faceRef(this.ctx.model, kernelName.endsWith("'") ? kernelName.slice(0, -1) : kernelName);
  }

  private viewOf(body: string): BodyView | null {
    return this.ctx.solids?.views().find((v) => v.name === body) ?? null;
  }

  /** What a press at `screen` would pick, or null. */
  private hitAt(screen: [number, number]): Hit | null {
    const s = this.ctx.solids;
    if (!s) return null;
    const f = s.faceAt(screen);
    if (f) return { body: f.body, face: this.written(f.name), index: f.face };
    const e = s.edgeAt(screen);
    return e ? { body: e.body, face: null, index: null } : null;
  }

  protected picksKey(): string {
    return `${this.body ?? ""}:${this.open.join(",")}`;
  }

  protected dropPicks(): boolean {
    const had = this.body !== null;
    this.body = null;
    this.open = [];
    this.under = null;
    this.ctx.solids?.trial(null);
    return had;
  }

  protected wanting(): string | null {
    return null;
  }

  protected picking(hand: Hand): string {
    return this.body === null
      ? `${press(hand)} a face of a solid to leave it open, or an edge to hollow it closed`
      : `${press(hand)} more faces to open them (again to close one), set the wall, or ✓`;
  }

  protected get verb(): string {
    return "shell";
  }

  dialog(): FeatureDialog {
    const d = super.dialog();
    const why = this.ctx.solids?.trialAnswer().why ?? null;
    return { ...d, ready: d.ready && why === null };
  }

  confirm(): boolean {
    const why = this.ctx.solids?.trialAnswer().why ?? null;
    if (why !== null && this.body !== null) {
      this.guide(why);
      return true;
    }
    return super.confirm();
  }

  onMove(p: PointerInfo): void {
    const next = this.hitAt(p.screen);
    if (JSON.stringify(next) === JSON.stringify(this.under)) return;
    this.under = next;
    this.ctx.requestRender();
  }

  onDown(p: PointerInfo): void {
    const s = this.ctx.solids;
    if (s && !s.views().length) {
      this.guide("the solid kernel is still building the bodies — a moment, then {tap} a face");
      return;
    }
    const hit = this.hitAt(p.screen);
    if (!hit) {
      this.guide("{tap} a face of a solid to leave it open, or an edge of one to hollow it closed — the face under the hand is lit");
      return;
    }
    if (this.body !== null && hit.body !== this.body) {
      this.guide(`one body at a time — ${this.body} is picked; ✓ it first, or ✗ to start again`);
      return;
    }
    this.body = hit.body;
    if (hit.face !== null) {
      if (this.open.includes(hit.face)) this.open = this.open.filter((n) => n !== hit.face);
      else this.open.push(hit.face);
    }
    this.ctx.requestRender();
  }

  onCancel(): void {
    this.ctx.solids?.trial(null);
    super.onCancel();
  }

  render(r: RenderContext): void {
    this.ui = r.ui ?? 1;
    const s = this.ctx.solids;
    s?.trial(this.trialNow());
    const why = s?.trialAnswer().why ?? null;
    // Recorded before it is said: saying it redraws, and the redraw is this.
    const fresh = why !== null && why !== this.toldWhy && this.body !== null;
    this.toldWhy = why ?? "";
    if (fresh) this.guide(why!);
    const g = r.g;
    const stroke = (pts: number[][], colour: string, width: number) => {
      if (pts.length < 2) return;
      g.strokeStyle = colour;
      g.lineWidth = width * this.ui;
      g.beginPath();
      g.moveTo(...r.worldToScreen(pts[0]));
      for (const q of pts.slice(1)) g.lineTo(...r.worldToScreen(q));
      g.stroke();
    };
    /** Every edge of the shape round the kernel faces `indices` of `v`, stroked. */
    const outline = (v: BodyView, indices: ReadonlySet<number>, colour: string, width: number) => {
      const sol = v.result.solid;
      if (!sol) return;
      sol.edges.forEach((e, i) => {
        if (e.name.endsWith(":seam") || !e.faces.some((f) => indices.has(f))) return;
        stroke(edgePoints(v, i), colour, width);
      });
    };
    g.save();
    g.lineCap = "round";
    g.lineJoin = "round";
    // The faces left open, in the tools' green: in the preview each is the rim it left, so its inner edge shows the wall.
    const v = this.body ? this.viewOf(this.body) : null;
    if (v?.result.solid && this.open.length) {
      const m = this.ctx.model;
      const names = new Set(this.open.flatMap((n) => openFaceNames(m, n)));
      const indices = new Set(v.result.solid.faces.flatMap((f, i) => (names.has(f.name) ? [i] : [])));
      outline(v, indices, REGION_GREEN, 1.8);
    }
    // What a press would take, in the hover's amber: the face under the hand.
    if (this.under?.index !== null && this.under?.index !== undefined) {
      const u = this.viewOf(this.under.body);
      if (u) outline(u, new Set([this.under.index]), "#e8a33d", 2.2);
    }
    g.restore();
  }
}

/** The step a confirm of a new shell types: `shell("e1", 2, ["e1.lid"])`. */
export function shellSteps(body: string, thickness: number, open: readonly string[]): FeatureStep[] {
  const faces = [...open];
  return [(m) => ({ text: callText("shell", [body, thickness, faces]), direct: () => shell(m, body, thickness, faces) })];
}

/**
 * The steps an edit of a shell types: `setOpen` when the faces changed, then
 * `set` on its dimension when the wall did — each asked of the model as the
 * one before left it. Empty when nothing changes.
 */
export function editShellSteps(feature: string, open: readonly string[], thickness: number | null): FeatureStep[] {
  const steps: FeatureStep[] = [];
  steps.push((m) => {
    const s = m.shellOf(feature);
    if (s.open.length === open.length && s.open.every((f, i) => f === open[i])) return null;
    const faces = [...open];
    return { text: callText("setOpen", [feature, faces]), direct: () => setOpen(m, feature, faces) };
  });
  if (thickness !== null) {
    steps.push((m) => {
      const s = m.shellOf(feature);
      if (Math.abs(modifierSize(m, s) - thickness) <= 1e-12 * Math.max(1, thickness)) return null;
      const path = `${s.size}.value`;
      return { text: callText("set", [path, thickness]), direct: () => set(m, path, thickness) };
    });
  }
  return steps;
}

export class ShellTool extends ShellToolBase {
  static readonly options: OptionSpecs = {
    thickness: { default: DEFAULT_THICKNESS, unit: "length", check: positive },
  };
  static readonly summary = "Hollows a solid to a wall: {tap} the faces to leave open, then ✓";
  static readonly how: How = [
    "{Tap} a face of a solid to leave it open; an edge hollows it closed.",
    "Set the wall thickness in the options.",
    "✓ hollows it.",
  ];
  readonly name = "shell";
  /**
   * The number the preview runs under, guessed once per pick set and kept, as
   * the round tool's is (tools/blend.ts): the shell ✓ makes is then most
   * likely that number, so its first answer is the preview's own.
   */
  private frozen: number | null = null;

  protected trialId(): number {
    if (this.frozen === null) this.frozen = nextFeatureNumber(this.ctx.model);
    return this.frozen;
  }

  protected replaceId(): number | undefined {
    return undefined;
  }

  protected dropPicks(): boolean {
    const had = super.dropPicks();
    this.frozen = null;
    return had;
  }

  protected plan(values: Record<string, unknown>): FeatureStep[] | null {
    if (this.body === null) return null;
    return shellSteps(this.body, this.thicknessOf(values), this.open);
  }
}

export class EditShellTool extends ShellToolBase {
  static readonly options: OptionSpecs = {
    thickness: { default: DEFAULT_THICKNESS, unit: "length", check: positive },
  };
  readonly name = "edit shell";
  private started = false;

  protected get verb(): string {
    return "apply";
  }

  private get shell(): ShellFeature | null {
    const t = this.ctx.target;
    const s = t !== undefined ? this.ctx.model.blends.get(t) : undefined;
    return s && isShellFeature(s) ? s : null;
  }

  protected trialId(): number {
    const s = this.shell;
    return s ? Number(s.name.slice(PREFIX.length)) : -1;
  }

  protected replaceId(): number | undefined {
    return this.shell ? this.trialId() : undefined;
  }

  onArmed(): void {
    const s = this.shell;
    if (!s) {
      this.ctx.finish();
      this.guide(`${this.name} opens on a shell: edit("e3"), or Edit on its organiser row`);
      return;
    }
    this.body = s.into;
    this.open = [...s.open];
    this.started = true;
  }

  protected plan(values: Record<string, unknown>): FeatureStep[] | null {
    const s = this.shell;
    if (!s || !this.started) return null;
    return editShellSteps(s.name, this.open, this.thicknessOf(values));
  }

  protected dropPicks(): boolean {
    // ✗ puts the faces back as the record has them; a second ✗ releases the dialog.
    const s = this.shell;
    const changed = !!s && s.open.join() !== this.open.join();
    super.dropPicks();
    if (s && changed) {
      this.body = s.into;
      this.open = [...s.open];
    }
    return changed;
  }
}
