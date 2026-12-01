// One small marker per relation, drawn beside the geometry it constrains — and
// for the three dimensioned relations, that marker is the dimension's *value*.
//
// `dist("p1","p2",50)` used to put a ↔ on the drawing and the 50 nowhere. In
// Onshape a dimension *is* its number, so `dist`, `rad` and `ang` draw theirs
// (`50`, `R12`, `45°`) in place of a generic mark. That is a label, not a
// second overlay: it hovers, picks, highlights and switches off through
// `glyphs(false)` exactly as every other mark does, because it *is* one. The
// only thing it needs that a mark did not is a box the width of its text —
// hence `halfW` per glyph. Editing a value *on the canvas* is deliberately not
// part of this: a click drops the relation's name in the command line like any
// other glyph. Editing itself is `set("d1.value", 60)` at the command line (see
// operations.ts), or Set value… on the glyph's right-click menu, which types
// that command and leaves the number to the user.
//
// This is the fuller answer to the question the hover tag only half answers.
// The tag says "something constrains this point, and it is called r7" — but
// only once you have thought to hover the right thing. A glyph says it without
// being asked, which is how a user discovers the constraints inference created
// on their behalf. Onshape draws them; people arrive already knowing what they
// are.
//
// This module computes *placements* and nothing else. It reads the model and
// the view and hands back a list; it does not draw (main.ts does), it does not
// hit-test the pointer (the engine does, through `glyphAt` below), and it holds
// no state at all. That keeps it testable without a canvas — the same reason
// view.ts and picking.ts are shaped this way.
//
// Two rules run through all of it:
//
//   * **Anchors are world-space, offsets are screen-space.** A glyph belongs to
//     a place in the drawing, so the anchor is computed from coordinates and
//     follows the geometry when it moves. How far the glyph sits *from* that
//     place is a constant number of pixels at any zoom — the same convention
//     every tolerance in this codebase uses, and the only one a hand agrees
//     with.
//   * **No layout engine.** Glyphs sharing an anchor stack in a row and that is
//     the whole of the crowding story. A busy drawing will crowd; `glyphs(false)`
//     is the answer to that in v1, deliberately, because a real layout pass is a
//     much larger piece of work with its own failure modes (labels that jump
//     about as the drawing solves being the obvious one).

import { addEllipse, checkEllipse, ellipseOf, semiAxes } from "./kinds/ellipse.ts";
import { endLabel, extrudeOfDepth, extrudeOfEnd, parseAxisRef, referentsOf, type Model, type RelationEntry } from "./model.ts";
import { uiOf, viewAxes, worldToScreen, type View } from "./view.ts";
import { dot3, lift3, sub3 } from "./vec3.ts";
import { curveFrame, curvePath, curvePlaneOf } from "./curveplane.ts";
import { derivs, domain } from "./bspline.ts";
import { arcPoint } from "./arcgeom.ts";
import { axisReader, isFullTurn, turnPoint } from "./relations/revolution.ts";
import { inSight, type Occlusion } from "./occlusion.ts";
import { measured } from "./relations/measure.ts";

// Every size below is at 100 %; `placeGlyphs` multiplies each by the view's
// interface size (view.ts's `uiOf`), so a glyph is drawn — and, its box being
// its hit box, picked — at the size the viewer chose.

/** How far a glyph sits from its anchor, in screen pixels. */
export const GLYPH_OFFSET = 15;
/** How far apart glyphs sharing one anchor sit, in screen pixels. */
export const GLYPH_STEP = 17;
/** Half the glyph's box — its drawn size and its pick region, in pixels. */
export const GLYPH_HALF_W = 9;
export const GLYPH_HALF_H = 8;

/**
 * One character's advance in the 12px monospace the renderer draws glyphs in.
 *
 * This file has no canvas and must not grow one — it is a pure function of
 * (model, view) and that is what lets it be tested without a browser. So a
 * dimension label's box is sized from a constant rather than from
 * `measureText`, which is honest only as long as the constant matches the font
 * main.ts actually sets. An e2e test measures the real advance in the browser
 * and fails if the two drift apart; that is the guard, not a comment.
 */
export const GLYPH_CHAR_W = 7.2;
/** Breathing room either side of a label's text, in pixels. */
const LABEL_PAD = 5;
/** And outside its box, when it shares an anchor with something else. */
const LABEL_MARGIN = 2;

export interface Glyph {
  /** The relation's name, `r5` — what a click drops into the command line. */
  relation: string;
  /** The op the model recorded, e.g. `coincident`. */
  op: string;
  /** The short mark drawn in the box. */
  symbol: string;
  /** Centre of the glyph box, in canvas-relative pixels. */
  screen: [number, number];
  /** The place in the drawing it belongs to, in the same pixels. */
  anchor: [number, number];
  /** The entities it constrains — what lights up when it is hovered. */
  highlights: string[];
  /**
   * Half the box's width and height, in pixels — its drawn size *and* its pick
   * region, which are the same rectangle on purpose. A generic mark is always
   * `GLYPH_HALF_W` × `GLYPH_HALF_H`; a dimension label is as wide as its text,
   * because aiming at `120.5` must not mean aiming at a 18px square that clips
   * it.
   */
  halfW: number;
  halfH: number;
  /** True for the dimensioned relations, which draw their value, not a mark. */
  isLabel: boolean;
  /**
   * The far end of a linked pair (docs/plans/linked-profiles.md): the same
   * relation is also placed at the end nearer the viewer. A far mark is
   * placed — picked and hovered as a quiet mark is — but drawn only while
   * lit: in a conflict, selected, hovered, or its geometry revealed under
   * the hand. A far label is placed only while lit, so is `far` only then.
   */
  far?: boolean;
  /**
   * The entities its anchor is on — the point it sits beside, the edge or rim
   * it is nudged off, the two points of a segment it is placed on. What a glyph
   * follows when geometry is quiet (quiet.ts): a mark on a quiet corner or a
   * solid's quiet edge is quiet with it; one anchored between two things (an
   * angle's corner, a tangency's touch) is drawn while either is.
   */
  about: string[];
  /**
   * For a `dist` label, the two points it measures between, in the same
   * pixels — what the witness and dimension lines are drawn from. Absent for
   * everything else, which is how the renderer knows there is nothing to draw.
   */
  ends?: [[number, number], [number, number]];
}

/**
 * **The relations drawn as a padlock** rather than a character — Fix
 * (docs/plans/relations-complete.md, which asked for the house's lock glyph,
 * or one added where there was none: there was none). `#` stood in for it
 * because the anchor `⚓` mushed at 12px; a padlock is the mark SolidWorks
 * and every phone's settings use for "this does not move", and drawn as a
 * path it is crisp at any interface size and in no font's gift. main.ts
 * draws it in the box, in the mark's own colour; everything else about the
 * glyph — its box, its pick, its hover — is any glyph's.
 */
export const LOCKED: ReadonlySet<string> = new Set(["fix"]);

/**
 * The mark drawn for each relation.
 *
 * Chosen for legibility at 11px in the app's monospace stack, checked in a
 * browser rather than in the source. Where the obvious mathematical symbol was
 * either unavailable or muddy at that size it has been swapped for something
 * plainer — a crisp `#` beats a tofu box, and the hover tag carries the real
 * name anyway. See the CHANGELOG entry for which ones were substituted and why.
 *
 * `coincident` gets the cleanest mark on purpose: it is far and away the most
 * common relation, because it is the one inference produces.
 */
export const GLYPH_SYMBOL: Record<string, string> = {
  coincident: "○",
  // A point lying on something is a filled dot *on* that thing — the hollow
  // ring above is two points sharing one place, which is a different claim.
  pointOnLine: "●",
  onCircle: "●",
  onEllipse: "●",
  onSpline: "●",
  arcEndpoints: "●",
  midpoint: "∴",
  // `—` and `|` went with `horizontal` and `vertical`. A level edge wears the
  // parallel mark now, because that is what it now is: parallel to a frame's
  // axis, with the frame's own marker on the canvas saying which direction.
  //
  // `//` rather than `∥` (U+2225), which is not in the browser's monospace and
  // draws as a tofu slab — measured: every other mark advances 7.2246px in
  // that font and `∥` advances 6, which is the substitution showing. It went
  // unnoticed while `par` was rare; it is the commonest mark in the drawing
  // now. `//` is also what a draughtsman writes, so this is the better mark
  // even where the font has the other one. `test/e2e/glyphs.e2e.ts` measures
  // every symbol in this table against the monospace cell, so the next one
  // cannot rot quietly.
  parallel: "//",
  perpendicular: "⊥",
  angle: "∠",
  equalLength: "=",
  equalRadius: "=",
  concentric: "◎",
  // One circle (docs/plans/relations-complete.md): concentric and equal, said
  // as the two marks it is, at the shared centre — two cells, as `//` is.
  coradial: "◎=",
  tangent: "⌒",
  radius: "r",
  dist: "↔",
  // The character a Fix stands for — measured with the rest, and what the
  // hover tag and the tests read — but drawn as a padlock (`LOCKED`, below).
  fix: "#",
  symmetric: "⇌",
  // A plane drawn the way a plane is always drawn — a parallelogram, a flat
  // thing seen at an angle. Deferred from the model half of 3D phase 1 until
  // there was a 3D drawing to look at it in.
  onPlane: "▱",
  // The point in the plane of three others (profiles-held.md): the same flat thing.
  coplanar: "▱",
  // An extrude's profile flat among its points (flat-profile.md): the same again, at its first point.
  profileFlat: "▱",
  // The sketch relations (docs/plans/sketch-relations.md). A `par` against a
  // frame's x or y axis — what `horizontal` and `vertical` expand to — wears
  // `—` or `|` instead of `//` (see `symbolOf`); these two are here so the
  // e2e suite measures them against the monospace cell like every other mark.
  horizontal: "—",
  vertical: "|",
  collinear: "⋯",
  intersection: "×",
  pierce: "⊕",
  equalSpacing: "≡",
  diameter: "⌀",
  measure: "( )",
  // A pattern's (docs/plans/sketch-edit.md): a copy moved as the first copy
  // is, or turned as it is — arrows, from the block `⇌` is already measured in.
  translated: "⇉",
  rotated: "↻",
};

/**
 * The mark a relation wears: its table entry — except a `par` whose other side
 * is a frame's x or y axis, which is the level or the upright edge
 * `horizontal`/`vertical` typed, and wears `—` or `|` as Onshape draws them.
 * (A `par` to a z axis, or to another line, keeps `//`.)
 */
function symbolOf(r: RelationEntry): string {
  if (r.op === "parallel") {
    const last = r.args.at(-1);
    const axis = typeof last === "string" ? parseAxisRef(last) : null;
    if (axis?.axis === "x") return GLYPH_SYMBOL.horizontal;
    if (axis?.axis === "y") return GLYPH_SYMBOL.vertical;
  }
  return GLYPH_SYMBOL[r.op] ?? fallbackSymbol(r.op);
}

/**
 * A driven dimension's text: what it measures now, written as the dimension
 * it would be would write it, in parentheses — the draughtsman's mark for a
 * reference dimension (SolidWorks', Onshape's). Read off the geometry, so it
 * follows a drag.
 */
export function drivenLabel(model: Model, args: readonly unknown[]): string | null {
  const v = measured(model, args);
  if (!Number.isFinite(v)) return null;
  const kind = args[0];
  const text = kind === "angle" ? `${formatValue((v * 180) / Math.PI)}°`
    : kind === "radius" ? `R${formatValue(v)}` : kind === "diameter" ? `⌀${formatValue(v)}` : formatValue(v);
  return `(${text})`;
}

/**
 * The two places a distance runs between, in the world: two points; a point
 * and its foot on a line; the second line's midpoint and its foot on the
 * first — the very numbers `dist`'s three forms hold equal to their target,
 * so the witness lines are drawn along what is measured.
 */
export function distEnds(model: Model, a: string, b: string): [number[], number[]] {
  const kind = (n: string) => model.entities.get(n)?.kind;
  const foot = (q: number[], line: string): number[] => {
    const l = model.line(line);
    const p = model.coords(l.refs[0]), e = model.coords(l.refs[1]);
    const u = e.map((v, i) => v - p[i]);
    const uu = u.reduce((s, v) => s + v * v, 0);
    const t = uu > 0 ? q.reduce((s, v, i) => s + (v - p[i]) * u[i], 0) / uu : 0;
    return p.map((v, i) => v + t * u[i]);
  };
  if (kind(a) === "line" && kind(b) === "line") {
    const l = model.line(b);
    const q = model.coords(l.refs[0]).map((v, i) => (v + model.coords(l.refs[1])[i]) / 2);
    return [foot(q, a), q];
  }
  if (kind(a) === "line") return [foot(model.coords(b), a), model.coords(b)];
  if (kind(b) === "line") return [model.coords(a), foot(model.coords(a), b)];
  return [model.coords(a), model.coords(b)];
}

/**
 * A mark for a relation this file has never heard of — one authored at the
 * command line, say. Relations are extensible at runtime, so the glyph layer
 * has to be too: a user-defined relation that drew nothing would look like a
 * constraint that does not exist.
 */
function fallbackSymbol(op: string): string {
  return (op[0] ?? "?").toLowerCase();
}

/**
 * A dimension's number, as a draughtsman would write it: `50`, not `50.000`,
 * and `12.347` rather than `12.34657`.
 *
 * Three decimals is the precision the rest of the app already prints at
 * (`ls()`, the hover tag), so a label and the tag under it agree. Trailing
 * zeros go because a dimension reads as a *statement of intent* — someone
 * typed 50 — and `50.000` reads as a measurement.
 */
export function formatValue(v: number): string {
  if (!Number.isFinite(v)) return "?";
  const s = (Math.round(v * 1000) / 1000).toString();
  // Exponential notation for something absurd would be worse than useless in a
  // 30px box, but it is still better than "1e+21" being silently truncated by
  // the box — so it is left alone and the box is sized to it.
  return s;
}

/**
 * The text a dimensioned relation draws instead of its generic mark, or null
 * for every other relation.
 *
 * The value is read straight out of `RelationEntry.args` — the registry keeps
 * the call as it was made — so this is pure UI over data that already exists.
 * A relation whose target argument is not a number (a hand-edited file, a
 * user-defined op that happens to be called `dist`) falls back to the mark
 * rather than drawing `NaN`.
 */
export function labelFor(op: string, args: unknown[]): string | null {
  switch (op) {
    case "dist": {
      const v = args[2];
      return typeof v === "number" ? formatValue(v) : null;
    }
    case "majorAxis":
    case "minorAxis": {
      // An ellipse's semi-axes, `a` and `b` as every textbook writes them —
      // the prefix says which, as `R` says a radius (docs/plans/sketch-shapes.md).
      const v = args[1];
      return typeof v === "number" ? `${op === "majorAxis" ? "a" : "b"}${formatValue(v)}` : null;
    }
    case "radius": {
      const v = args[1];
      // Onshape's prefix. `R12` says which dimension it is without a leader
      // line having to say it.
      return typeof v === "number" ? `R${formatValue(v)}` : null;
    }
    case "diameter": {
      const v = args[1];
      return typeof v === "number" ? `⌀${formatValue(v)}` : null;
    }
    case "angle": {
      const v = args[2];
      // The relation stores radians — `ang(l1,l2,Math.PI/4)` is how it is
      // typed — but a drawing says degrees, because that is what a drawing has
      // always said and what Onshape shows. The mismatch between the label and
      // what you would retype is filed as an owner decision (see TODO.md);
      // drawing radians on a sketch to paper over it would be the wrong fix.
      // `set("d3.value", …)` takes radians for the same reason — a dimension
      // stores what its relation stores, and guessing the caller's unit from
      // the size of the number would be a worse seam than this one.
      return typeof v === "number" ? `${formatValue((v * 180) / Math.PI)}°` : null;
    }
    case "extrusion": {
      // An extrude's depth is a length, written as `dist` writes one — it is
      // drawn beside a wall, with the wall's witness lines, so it needs no
      // prefix to say what it measures.
      const v = args[1];
      return typeof v === "number" ? formatValue(v) : null;
    }
    case "revolution": {
      // A revolve's angle, as `ang`'s is written and for `ang`'s reasons:
      // radians stored, degrees drawn.
      const v = args[1];
      return typeof v === "number" ? `${formatValue((v * 180) / Math.PI)}°` : null;
    }
    // A fillet's radius is a radius, written as `rad`'s; a chamfer's setback
    // the drafting way, `C2` — an equal setback along both faces
    // (docs/plans/solid-fillets.md).
    case "filletRadius": {
      const v = args[0];
      return typeof v === "number" ? `R${formatValue(v)}` : null;
    }
    case "chamferSetback": {
      const v = args[0];
      return typeof v === "number" ? `C${formatValue(v)}` : null;
    }
    // A shell's wall (docs/plans/shell.md): `t2`, the drafting shorthand for a thickness.
    case "shellThickness": {
      const v = args[0];
      return typeof v === "number" ? `t${formatValue(v)}` : null;
    }
    // A circular pattern's step (docs/plans/sketch-edit.md): radians stored,
    // degrees drawn, as `ang`'s.
    case "rotation": {
      const v = args[3];
      return typeof v === "number" ? `${formatValue((v * 180) / Math.PI)}°` : null;
    }
    default:
      return null;
  }
}

/** Where a glyph belongs, and which way it is nudged off that spot. */
interface Anchor {
  /** World coordinates. */
  world: number[];
  /** A *screen*-space unit vector, so the nudge is constant under zoom. */
  dir: [number, number];
  /** The span a dimension line should reach across, in world coordinates. */
  ends?: [number[], number[]];
  /** The entities it is on — see `Glyph.about`. */
  about: string[];
}

const DIAG = Math.SQRT1_2;
/**
 * Down and to the right of a point. Up-right is taken: main.ts draws a point's
 * own name there, and a glyph on top of the name helps nobody.
 */
const DOWN_RIGHT: [number, number] = [DIAG, DIAG];

/**
 * The screen direction from one world point to another, as a unit vector — or
 * the default nudge when the two land on the same pixel (an edge seen end-on,
 * a collapsed one). Measured *on screen*, after projecting both ends, because
 * the nudge is a screen-space thing: in 3D a world direction says nothing about
 * which way a glyph should step off an edge until the camera has had its say.
 * For a view that has never been turned this is the old world direction with y
 * flipped.
 */
function dirBetween(view: View, from: number[], to: number[]): [number, number] {
  const [ax, ay] = worldToScreen(view, from);
  const [bx, by] = worldToScreen(view, to);
  const dx = bx - ax, dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-9)) return DOWN_RIGHT;
  return [dx / len, dy / len];
}

/** A quarter turn, so a glyph on an edge sits beside it rather than on it. */
function perp(d: [number, number]): [number, number] {
  return [d[1], -d[0]];
}

function atPoint(model: Model, name: string): Anchor {
  return { world: model.coords(name), dir: DOWN_RIGHT, about: [name] };
}

/** Midway between two points, nudged off to one side of the segment. */
function atSegmentMid(model: Model, view: View, aName: string, bName: string): Anchor {
  const a = model.coords(aName), b = model.coords(bName);
  return {
    world: a.map((ai, i) => (ai + b[i]) / 2),
    dir: perp(dirBetween(view, a, b)),
    ends: [a, b],
    about: [aName, bName],
  };
}

/**
 * A distance's label: between the two places it measures (`distEnds`) —
 * which for two points is exactly `atSegmentMid` — nudged off to one side.
 */
function atDistance(model: Model, view: View, aName: string, bName: string): Anchor {
  const [a, b] = distEnds(model, aName, bName);
  if (model.entities.get(aName)?.kind === "point" && model.entities.get(bName)?.kind === "point") {
    return atSegmentMid(model, view, aName, bName);
  }
  return {
    world: a.map((ai, i) => (ai + b[i]) / 2),
    dir: perp(dirBetween(view, a, b)),
    ends: [a, b],
    about: [aName, bName],
  };
}

function atLineMid(model: Model, view: View, lineName: string): Anchor {
  const l = model.line(lineName);
  return { ...atSegmentMid(model, view, l.refs[0], l.refs[1]), about: [lineName] };
}

/**
 * A point on a circle's rim that appears `theta` round from the screen's right,
 * nudged outward. The rim is the planar one the circle has (see curveplane.ts),
 * which seen at an angle is an ellipse; the point is the one of the rim whose
 * screen direction from the centre is `theta` — so a mark sits off the
 * upper-right of a tilted circle as it does off a square-on one. For a view that
 * has never been turned and a 2D circle this is the old formula exactly: the
 * rim's two directions are the screen's, and the point is `theta` round.
 *
 * Seen edge-on a rim is a segment on screen and most directions miss it; the
 * mark then goes to the rim's own `theta`, which is on the rim and draws.
 */
function atRim(model: Model, view: View, circleName: string, theta: number): Anchor {
  const e = model.entities.get(circleName);
  const ell = e?.kind === "ellipse" ? curveFrame(model, e) : null;
  const ctr = lift3(model.coords(model.oriented(circleName).center));
  // An ellipse's rim is its frame's (semi-axes `r` along u, `rv` along v); the
  // direction found below is then its parameter, which lands on the rim too.
  const [r, rv] = ell ? [ell.r, ell.rv ?? ell.r] : [model.radius(circleName), model.radius(circleName)];
  const { u, v } = ell ?? curvePlaneOf(model, circleName);
  const { right, up } = viewAxes(view);
  const cos = Math.cos(theta), sin = Math.sin(theta);
  // How the rim's two directions land on screen (world-up convention): solve
  // for the in-plane direction whose projection points along theta.
  const [a, b, cc, d] = [dot3(u, right), dot3(v, right), dot3(u, up), dot3(v, up)];
  const det = a * d - b * cc;
  let [p, q] = [cos, sin];
  if (Math.abs(det) > 1e-9) {
    const [x, y] = [(d * cos - b * sin) / det, (a * sin - cc * cos) / det];
    const len = Math.hypot(x, y);
    [p, q] = [x / len, y / len];
  }
  return {
    world: [0, 1, 2].map((i) => ctr[i] + r * p * u[i] + rv * q * v[i]),
    dir: [cos, -sin],
    about: [circleName],
  };
}

/**
 * Where a line touches an ellipse, or is trying to: the ellipse's **support
 * point** toward the line — the one whose tangent is the line's direction, on
 * the line's side — `(a²Nx, b²Ny)/h` in the ellipse's frame for N the line's
 * unit normal there. Arbitrary rather than NaN when the line runs through the
 * centre, as `atNearestRim`'s is.
 */
function atEllipseTouch(model: Model, view: View, lineName: string, ellipseName: string): Anchor {
  const f = curveFrame(model, ellipseOf(model, ellipseName));
  const l = model.line(lineName);
  if (!f) return { ...atLineMid(model, view, lineName), about: [lineName, ellipseName] };
  const [a, b] = [lift3(model.coords(l.refs[0])), lift3(model.coords(l.refs[1]))];
  const local = (p: number[]) => { const d = sub3(p, f.center); return [dot3(d, f.u), dot3(d, f.v)]; };
  const [pa, pb] = [local(a), local(b)];
  const w = [pb[0] - pa[0], pb[1] - pa[1]];
  const len = Math.hypot(w[0], w[1]);
  let N = len > 1e-12 ? [-w[1] / len, w[0] / len] : [1, 0];
  // Toward the line from the centre.
  if (N[0] * pa[0] + N[1] * pa[1] < 0) N = [-N[0], -N[1]];
  const [ra, rb] = [f.r, f.rv ?? f.r];
  const h = Math.hypot(ra * N[0], rb * N[1]);
  const [x, y] = h > 1e-12 ? [(ra * ra * N[0]) / h, (rb * rb * N[1]) / h] : [ra, 0];
  const world = [0, 1, 2].map((i) => f.center[i] + x * f.u[i] + y * f.v[i]);
  return { world, dir: dirBetween(view, f.center, world), about: [lineName, ellipseName] };
}

/**
 * The rim point nearest a line — where a tangency actually touches, or where it
 * is trying to. Found by dropping a perpendicular from the centre onto the
 * infinite line, in however many dimensions the drawing has; if the centre is
 * *on* the line (nothing tangent about it, but a solve in progress can pass
 * through that state) the direction is arbitrary rather than NaN, because a
 * renderer must not be able to throw.
 */
function atNearestRim(model: Model, view: View, lineName: string, circleName: string): Anchor {
  const c = model.circular(circleName);
  const ctr = model.coords(c.center);
  const l = model.line(lineName);
  const a = model.coords(l.refs[0]), b = model.coords(l.refs[1]);
  const u = b.map((bi, i) => bi - a[i]);
  const len2 = u.reduce((s, ui) => s + ui * ui, 0);
  const t = len2 > 1e-12 ? ctr.reduce((s, ci, i) => s + (ci - a[i]) * u[i], 0) / len2 : 0;
  const out = a.map((ai, i) => ai + t * u[i] - ctr[i]);
  const len = Math.hypot(...out);
  if (!(len > 1e-12)) return atRim(model, view, circleName, 0);
  const r = model.radius(circleName);
  const world = ctr.map((ci, i) => ci + (r * out[i]) / len);
  return { world, dir: dirBetween(view, ctr, world), about: [lineName, circleName] };
}

/**
 * Where two circles touch, or are trying to: on the first one's rim, on the
 * line through both centres — toward the second's centre when that is outside
 * the first, away from it when the second circle holds the first. Like
 * `atNearestRim`, a solve in progress can put the centres together, and then
 * the direction is arbitrary rather than NaN.
 */
function atTouch(model: Model, view: View, aName: string, bName: string): Anchor {
  const ca = model.coords(model.circular(aName).center), cb = model.coords(model.circular(bName).center);
  const out = cb.map((v, i) => v - ca[i]);
  const len = Math.hypot(...out);
  if (!(len > 1e-12)) return { ...atRim(model, view, aName, 0), about: [aName, bName] };
  const ra = model.radius(aName), rb = model.radius(bName);
  // The second circle round the first: they touch on the far side from its centre.
  const sign = rb > ra && len < rb ? -1 : 1;
  const world = ca.map((ci, i) => ci + (sign * ra * out[i]) / len);
  return { world, dir: dirBetween(view, ca, world), about: [aName, bName] };
}

/**
 * Where an angle's value goes: at the corner the two lines make, nudged along
 * the bisector into the wedge between them — which is where a draughtsman
 * writes it and where Onshape puts it.
 *
 * Two lines that share no endpoint still have an angle between them, and it is
 * still worth stating; there is simply no corner to write it at, so the label
 * goes midway between the two edges' middles. That is the honest placement for
 * a claim about two directions rather than about a corner.
 */
function atVertex(model: Model, view: View, l1Name: string, l2Name: string): Anchor {
  const l1 = model.line(l1Name), l2 = model.line(l2Name);
  const shared = l1.refs.find((r) => l2.refs.includes(r));
  if (shared === undefined) {
    const a = atLineMid(model, view, l1Name).world, b = atLineMid(model, view, l2Name).world;
    return { world: a.map((ai, i) => (ai + b[i]) / 2), dir: DOWN_RIGHT, about: [l1Name, l2Name] };
  }
  const v = model.coords(shared);
  const away = (l: { refs: [string, string] }) =>
    dirBetween(view, v, model.coords(l.refs[0] === shared ? l.refs[1] : l.refs[0]));
  const [ax, ay] = away(l1), [bx, by] = away(l2);
  const bis = Math.hypot(ax + bx, ay + by);
  // Anti-parallel lines (a straight angle) have no bisector — the two
  // directions cancel. A perpendicular to one of them is as good an answer as
  // any and, unlike NaN, it draws.
  const dir: [number, number] = bis > 1e-9
    ? [(ax + bx) / bis, (ay + by) / bis]
    : perp([ax, ay]);
  return { world: v, dir, about: [l1Name, l2Name] };
}

/**
 * Where a revolve's angle goes: halfway round the path the first profile
 * corner sweeps — the arc a draughtsman would dimension, though nothing draws
 * it but the faces — nudged outward, away from the axis. A full turn names no
 * corners (it holds nothing; see `revolution`), so its label sits beside the
 * axis it turns about: a frame axis at the frame's origin, a line at its middle.
 */
function atRevolution(model: Model, view: View, axis: string, angle: unknown, first: unknown): Anchor {
  const ax = axisReader(model, axis).read();
  // A whole turn's first "pair" is its profile named by itself (profiles-held.md): its label sits at the axis, as it did.
  if (typeof angle === "number" && !isFullTurn(angle) && typeof first === "string" && model.entities.get(first)?.kind === "point") {
    const p = model.coords(first);
    const world = turnPoint(p, ax, angle / 2);
    const v = sub3(lift3(world), ax.origin);
    const foot = ax.origin.map((o, i) => o + dot3(v, ax.dir) * ax.dir[i]);
    return { world, dir: dirBetween(view, foot, world), about: [first] };
  }
  const ref = parseAxisRef(axis);
  if (ref) return atPoint(model, model.frame(ref.frame).origin);
  return { ...atLineMid(model, view, axis), ends: undefined };
}

/** The one string argument that names something the model still holds. */
function firstNamed(model: Model, r: RelationEntry): string | null {
  for (const a of r.args) if (typeof a === "string" && model.entities.has(a)) return a;
  return null;
}

/** Anchors an entity by its kind, for relations with no rule of their own. */
function atEntity(model: Model, view: View, name: string): Anchor {
  const e = model.entities.get(name)!;
  switch (e.kind) {
    case "point": return atPoint(model, name);
    case "line": return atLineMid(model, view, name);
    case "circle":
    case "arc":
    case "ellipse": return atRim(model, view, name, Math.PI / 4);
    // A frame is its origin, as far as a mark beside it is concerned.
    case "frame": return atPoint(model, e.origin);
    // A spline: halfway along its parameter, nudged off it on screen — and the
    // piece of one a trim leaves, likewise (docs/plans/trim-everything.md).
    case "spline":
    case "bspline": return atPathMiddle(model, view, name);
    // An elliptical arc: halfway round its sweep, which is on it — a fixed
    // angle round its ellipse may be on the piece the trim took.
    case "earc": {
      const f = curveFrame(model, e);
      if (!f) return atPoint(model, e.start);
      const world = arcPoint(f, f.sweep / 2).slice(0, model.dim);
      return { world, dir: DOWN_RIGHT, about: [name] };
    }
  }
}

/** The middle of a curve laid out by a B-spline (curveplane.ts's `curvePath`), its mark off to one side on screen. */
function atPathMiddle(model: Model, view: View, name: string): Anchor {
  const path = curvePath(model, model.entities.get(name)!);
  if (!path) return { world: model.coords(model.refsOf(model.entities.get(name)!)[0]), dir: DOWN_RIGHT, about: [name] };
  const [lo, hi] = domain(path.curve);
  const [c, d] = derivs(path.curve, (lo + hi) / 2, 1);
  const world = c.slice(0, model.dim);
  return { world, dir: perp(dirBetween(view, world, c.map((x, i) => x + d[i]).slice(0, model.dim))), about: [name] };
}

const str = (v: unknown): string => v as string;

/**
 * Whether an argument names something on the canvas, as opposed to a frame
 * axis (`"f1.x"`) or a number.
 *
 * An exact lookup is the whole test and no syntax knowledge is needed for it:
 * a name may not contain a dot (see `Model.claimName`), so an axis reference
 * can never be an entity's name.
 */
function isGeometry(model: Model, arg: unknown): boolean {
  return typeof arg === "string" && model.entities.has(arg);
}

/** That entity's own anchor, or nothing at all for a side with no geometry. */
function anchorIfGeometry(model: Model, view: View, arg: unknown): Anchor[] {
  return isGeometry(model, arg) ? [atEntity(model, view, str(arg))] : [];
}

/** Where a glyph belongs, for an anchor placed from outside (`defineGlyphAnchor`). */
export type GlyphAnchor = Anchor;

const ANCHORS = new Map<string, (model: Model, view: View, r: RelationEntry) => Anchor[]>();

const LABELS = new Map<string, (model: Model, r: RelationEntry) => string | null>();

/**
 * Says what a dimension made by `op` reads on the drawing, for a module's own
 * dimension (docs/plans/smart-dimension.md) — and for a driven one of a kind
 * a module brought, under `measure:<kind>`, whose text is then put in the
 * reference dimension's parentheses here. Null falls back to the mark.
 */
export function defineGlyphLabel(op: string, label: (model: Model, r: RelationEntry) => string | null): void {
  LABELS.set(op, label);
}

/**
 * The text a relation's mark shows — its label (a dimension's value, `50`,
 * `R22`, `30°`) where it has one, else its symbol — so the constraints
 * palette (constraints.ts) shows each relation by the very mark it wears on
 * the drawing, and the two cannot disagree. Throws as `labelOf` does for a
 * relation whose label cannot be read; the caller falls back to the symbol.
 */
export function glyphText(model: Model, r: RelationEntry): string {
  return labelOf(model, r) ?? symbolOf(r);
}

/** A relation's symbol alone, without its label. */
export function glyphSymbol(r: RelationEntry): string {
  return symbolOf(r);
}

/** A relation's label: a module's, else a driven dimension's, else `labelFor`'s. */
function labelOf(model: Model, r: RelationEntry): string | null {
  if (r.op === "measure") {
    const own = LABELS.get(`measure:${String(r.args[0])}`);
    if (own) {
      const text = own(model, r);
      return text === null ? null : `(${text})`;
    }
    return drivenLabel(model, r.args);
  }
  // A depth whose end is through all or up to a face keeps only its sign: its
  // number would be a lie (solid-tools-intuitive.md). The label says how it
  // ends, and whether a relation holds that or it is only placed
  // (docs/plans/through-all-relation.md, `endLabel`).
  if (r.op === "extrusion") {
    const ends = endLabel(model, extrudeOfDepth(model, r.name));
    if (ends !== null) return ends;
  }
  const own = LABELS.get(r.op);
  return own ? own(model, r) : labelFor(r.op, r.args);
}

/**
 * Says where the glyphs of relations made by `op` go, for a relation whose
 * place in the drawing is not the model's to know: a fillet's radius sits on
 * the face the solid kernel made (docs/plans/solid-fillets.md), which only the
 * host, holding the kernel's answer, can find. An empty list places none —
 * a body the kernel has not answered for yet has nowhere to put it.
 */
export function defineGlyphAnchor(op: string, place: (model: Model, view: View, r: RelationEntry) => Anchor[]): void {
  ANCHORS.set(op, place);
}

/**
 * Where a relation's glyphs go — one anchor per glyph, so the relations that
 * are a claim about *two* things (parallel, equal length, symmetric) get a mark
 * on each of them. That is the whole reason `⊥` is worth drawing twice: one
 * mark on one line says a right angle exists somewhere, two marks say which
 * pair.
 */
function anchorsFor(model: Model, view: View, r: RelationEntry): Anchor[] {
  // A driven dimension of a kind a module brought is placed by that module,
  // under `measure:<kind>` (docs/plans/smart-dimension.md).
  const placed = ANCHORS.get(r.op === "measure" ? `measure:${String(r.args[0])}` : r.op) ?? ANCHORS.get(r.op);
  if (placed) return placed(model, view, r);
  const args = r.args;
  switch (r.op) {
    case "coincident":
      return [atPoint(model, str(args[0]))];
    case "fix":
    case "midpoint":
    case "pointOnLine":
    case "onCircle":
    case "onEllipse":
    case "onSpline":
      return [atPoint(model, str(args[0]))];
    case "dist":
      return [atDistance(model, view, str(args[0]), str(args[1]))];
    case "collinear":
      // A mark on each line — two, or every member of one relation among many (relations/among.ts).
      return args.map((a) => atLineMid(model, view, str(a)));
    case "intersection":
    case "pierce":
      return [atPoint(model, str(args[0]))];
    case "equalSpacing":
      return args.map((p) => atPoint(model, str(p)));
    case "diameter":
      return [atRim(model, view, str(args[0]), Math.PI / 4)];
    case "measure": {
      const [kind, a, b] = args.map(str);
      // A solid's face or edge by name (docs/plans/smart-dimension.md): no
      // entity to anchor at, so the module that reads them places it.
      const solid = ANCHORS.get("measure:solid");
      if (solid && !model.entities.has(a)) return solid(model, view, r);
      if (kind === "radius" || kind === "diameter") return [atRim(model, view, a, Math.PI / 4)];
      if (kind === "angle") return [atVertex(model, view, a, b)];
      if (b === undefined) {
        const l = model.line(a);
        return [{ ...atSegmentMid(model, view, l.refs[0], l.refs[1]), about: [a] }];
      }
      return [atDistance(model, view, a, b)];
    }
    case "parallel":
    case "perpendicular": {
      // A mark on each side that is real geometry. Three arguments is the
      // point-pair form (`par("p1","p3","f.x")`), whose first side is a
      // segment rather than an edge.
      //
      // **A frame axis gets no mark of its own**, which is what these two
      // needed over `equalLength` below. There is no second line to put one
      // beside, and inventing a place for it — the frame's origin, say — would
      // be a mark sitting on geometry the relation does not constrain. The
      // frame's own marker is already on the canvas saying where the direction
      // comes from, and hovering the mark on the line highlights it.
      //
      // **One relation among many wears a mark on each member**
      // (relations/among.ts, docs/plans/review-relations.md): every line of
      // `par("l1", "l2", "l3", "l4")` its own `//`, none of them the one the
      // others are parallel *to*; points level with each other, a mark on
      // each segment between neighbours.
      const points = model.entities.get(str(args[0]))?.kind === "point";
      if (points && r.op === "parallel" && args.length > 3) {
        const pts = args.slice(0, -1).map(str);
        return pts.slice(1).map((p, i) => atSegmentMid(model, view, pts[i], p));
      }
      const pointForm = args.length === 3 && (points || r.op === "perpendicular");
      if (pointForm) return [atSegmentMid(model, view, str(args[0]), str(args[1])), ...anchorIfGeometry(model, view, args[2])];
      return args.flatMap((a) => anchorIfGeometry(model, view, a));
    }
    case "equalLength":
      // Each thing said to be equal, wherever it is: a line's middle, a circle's rim.
      return args.flatMap((a) => anchorIfGeometry(model, view, a));
    // One label, not two. `∥` is drawn twice because a single mark would leave
    // "parallel to *what*" unanswered; `45°` written twice is just the same
    // number in two places, and Onshape writes it once, at the corner.
    case "angle": {
      if (isGeometry(model, args[0]) && isGeometry(model, args[1])) {
        return [atVertex(model, view, str(args[0]), str(args[1]))];
      }
      // Against a frame axis there is no corner to write it at: the angle is
      // to a *direction*, and the two never meet. It goes beside the edge.
      return anchorIfGeometry(model, view, isGeometry(model, args[0]) ? args[0] : args[1]);
    }
    case "equalRadius":
      return args.map((a) => atRim(model, view, str(a), Math.PI / 4));
    case "concentric":
    case "coradial":
      return [atPoint(model, model.oriented(str(args[0])).center)];
    case "radius":
      return [atRim(model, view, str(args[0]), Math.PI / 4)];
    // A semi-axis is a length from the centre: the major's drawn along it,
    // centre to major end, with witness lines like a `dist`; the minor's at
    // the end of the minor axis, where a radius's label would sit.
    case "majorAxis": {
      const e = ellipseOf(model, str(args[0]));
      return [{ ...atSegmentMid(model, view, e.center, e.major), about: [e.name] }];
    }
    case "minorAxis":
      return [atRim(model, view, str(args[0]), Math.PI / 2)];
    case "tangent": {
      // A line and a circle, either way round as typed — or two circles,
      // marked where they touch (docs/plans/one-circle-one-arc.md).
      const [a, b] = [str(args[0]), str(args[1])];
      // At a spline's end (docs/plans/spline.md): where the two curves meet,
      // the spline's end point, journalled with the relation.
      const spline = [a, b].find((n) => model.entities.get(n)?.kind === "spline");
      if (spline) {
        const s = model.entities.get(spline);
        if (s?.kind === "spline") return [atPoint(model, args[spline === a ? 2 : 3] === "end" ? s.points[s.points.length - 1] : s.points[0])];
      }
      const line = model.entities.get(a)?.kind === "line" ? a : model.entities.get(b)?.kind === "line" ? b : null;
      const other = line === a ? b : a;
      if (line && model.entities.get(other)?.kind === "ellipse") return [atEllipseTouch(model, view, line, other)];
      if (line) return [atNearestRim(model, view, line, other)];
      return [atTouch(model, view, a, b)];
    }
    case "symmetric":
      // A mark on each mirrored thing: two points, or (relations-complete.md)
      // two lines at their middles, two circles or arcs on their rims.
      return [atEntity(model, view, str(args[0])), atEntity(model, view, str(args[1]))];
    // A pattern's marks sit on the copy each one holds, not on the seed
    // every one of them names (docs/plans/sketch-edit.md).
    case "translated":
    case "rotated":
      return [atPoint(model, str(args[1]))];
    case "rotation":
      return [atPoint(model, str(args[1]))];
    case "arcEndpoints": {
      const a = model.arc(str(args[0]));
      return [atPoint(model, a.start), atPoint(model, a.end)];
    }
    // One label for the whole lid, on the first pair it holds — the first
    // corner's wall, which the expansion lists first — measured base to twin
    // like a `dist`, so the depth reads as the length of an edge you can see.
    case "extrusion":
      return [atSegmentMid(model, view, str(args[2]), str(args[3]))];
    case "revolution":
      return [atRevolution(model, view, str(args[0]), args[1], args[2])];
    case "onPlane": {
      // **A through-all end is marked at both of the things it relates**
      // (docs/plans/through-all-relation.md): on the far vertex it names, as
      // any point on a plane is, and on the cut's own far rim — the lid's
      // first edge, which is where a person looks for what holds the hole's
      // end. One mark on a corner of the plate said nothing about the cut.
      const ends = extrudeOfEnd(model, r.name);
      // The lid's first twin member — a portion running to a crossing has none, and the far vertex alone is marked then.
      const rim = ends?.extent === "through" ? ends.twins[0]?.find((t) => t !== null) ?? undefined : undefined;
      if (rim === undefined || !model.entities.has(rim) || !model.entities.has(str(args[0]))) {
        const name = firstNamed(model, r);
        return name ? [atEntity(model, view, name)] : [];
      }
      return [atPoint(model, str(args[0])), atEntity(model, view, rim)];
    }
    default: {
      const name = firstNamed(model, r);
      return name ? [atEntity(model, view, name)] : [];
    }
  }
}

/**
 * The entities a relation constrains — everything it named that the model still
 * holds. This is what a hovered glyph lights up, and it is the payoff of the
 * whole feature: hover `⊥` and see *which two* lines it means.
 *
 * An axis reference lights up its **frame**, which is what `hor(l1, f1)` did
 * when the frame was an ordinary argument. Hovering the `∥` on a levelled edge
 * should still answer "level with *what*", and the answer is a marker on the
 * canvas that can be highlighted.
 */
export function constrainedBy(model: Model, relationName: string): string[] {
  const r = model.relations.get(relationName);
  if (!r) return [];
  const out: string[] = [];
  // A face's `"p1.p2.p3"` lights its three points.
  for (const a of r.args) {
    for (const name of referentsOf(a)) if (model.entities.has(name) && !out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * Every glyph the drawing should be wearing, in relation order.
 *
 * A relation whose anchor cannot be computed is skipped rather than thrown
 * over. This runs inside the render loop, and the one thing a render loop must
 * never do is take the app down — a constraint naming an entity that is somehow
 * gone should cost its own glyph and nothing else.
 *
 * `occ`, when given, is what a solid hides this frame (occlusion.ts — the
 * answer the draw pass and the pick share): a glyph whose anchor is behind a
 * visible face is left out, so it is neither drawn nor clicked, and a
 * dimension's label takes its witness and dimension lines with it. Asked of
 * the anchor, the place in the drawing a mark is about, rather than of the
 * box, which floats a fixed number of pixels off it and is in front of
 * nothing. Null — no solid, or the hidden and wire modes — places every glyph.
 */
/** No relation lit: what `placeGlyphs` is handed when nothing is selected or in conflict. */
const NONE: ReadonlySet<string> = new Set();

export function placeGlyphs(model: Model, view: View, occ: Occlusion | null = null, lit: ReadonlySet<string> = NONE): Glyph[] {
  const out: Glyph[] = [];
  const k = uiOf(view);
  const [OFFSET, STEP, HALF_W, HALF_H, CHAR_W, PAD, MARGIN] =
    [GLYPH_OFFSET, GLYPH_STEP, GLYPH_HALF_W, GLYPH_HALF_H, GLYPH_CHAR_W, LABEL_PAD, LABEL_MARGIN].map((v) => v * k);
  /**
   * How far along each anchor's row is already spoken for — the right-hand edge
   * of the last box placed there, relative to the first box's centre.
   *
   * An edge rather than a count, because a row can now hold boxes of different
   * widths: a `110` beside the `—` saying that edge is level. Counting would
   * step both by the same 17px and slide the wide one under its neighbour,
   * which is how `— 110` came to read as *minus* 110 in the first drawing this
   * was tried on.
   */
  const taken = new Map<string, number>();

  // **A linked pair is drawn once** (docs/plans/linked-profiles.md): on
  // whichever of the two profiles is nearer the viewer, so the one number is
  // never written twice, one over the other, when a solid is looked at
  // square-on — and, since 2026-11-12, so a block in hidden-line or wire view
  // wears each `⊥` once rather than at both corners of every wall, which on a
  // phone was a thicket (docs/images/490, 500). A right angle is as true of
  // the far profile as of the near one; it is said at the end in view. Which
  // end is decided by the first anchor's depth, and by sight: an end a solid
  // hides gives way. **The far end's mark is still placed, flagged `far`**,
  // and the host draws it only while lit — in a conflict, selected, hovered,
  // or with its geometry revealed under the hand — since a conflict lights
  // both ends and a quiet mark shows when its line is hovered; placed, so it
  // is picked and can be hovered at all, as a quiet mark is (quiet.ts). **The
  // far end's label is placed only while lit** (`lit`, the host's names): an
  // invisible box as wide as a number, over the base's edge, would take picks
  // meant for the edge.
  const far = new Set<string>();
  const { toward } = viewAxes(view);
  const seen = new Set<string>();
  for (const r of model.relations.values()) {
    if (seen.has(r.name) || (!r.twin && ![...model.relations.values()].some((x) => x.twin?.of === r.name))) continue;
    const pair = model.linkedRelations(r.name);
    for (const n of pair) seen.add(n);
    const shown: { name: string; near: number; inSight: boolean }[] = [];
    for (const n of pair) {
      const x = model.relations.get(n)!;
      try {
        if (!shownGlyph(model, n)) continue;
        const [a] = anchorsFor(model, view, x);
        if (a) shown.push({ name: n, near: dot3(lift3(a.world), toward), inSight: inSight(occ, a.world) });
      } catch {
        // an end that cannot be laid out is not a candidate
      }
    }
    if (shown.length < 2) continue;
    const best = shown.reduce((p, c) => (c.inSight !== p.inSight ? (c.inSight ? c : p) : c.near > p.near + 1e-9 ? c : p));
    for (const s of shown) if (s !== best) far.add(s.name);
  }

  for (const r of model.relations.values()) {
    if (!shownGlyph(model, r.name)) continue;
    let anchors: Anchor[];
    try {
      anchors = anchorsFor(model, view, r);
    } catch {
      continue;
    }
    let label: string | null;
    try {
      label = labelOf(model, r);
    } catch {
      continue;
    }
    if (far.has(r.name) && label !== null && !lit.has(r.name)) continue;
    const symbol = label ?? symbolOf(r);
    // Sized to the text, so the box a label is picked by is the box it is drawn
    // in. A generic mark keeps the square it always had.
    const halfW = label
      ? Math.max(HALF_W, ([...label].length * CHAR_W) / 2 + PAD)
      : HALF_W;
    const highlights = constrainedBy(model, r.name);
    for (const a of anchors) {
      if (!inSight(occ, a.world)) continue;
      const anchor = worldToScreen(view, a.world);
      // Rounded to the pixel, and keyed by direction too: two glyphs nudged
      // opposite ways from one spot are not in each other's way and should not
      // be pushed apart as though they were.
      const key = `${Math.round(anchor[0])}:${Math.round(anchor[1])}:${a.dir[0].toFixed(2)}:${a.dir[1].toFixed(2)}`;
      // Where along the row this box's centre goes: hard against what is
      // already there, plus each box's own margin. Marks keep the half-pixel
      // *overlap* they have always had (two of them land GLYPH_STEP apart,
      // narrower than their boxes); a label asks for daylight instead, since a
      // number touching a neighbouring mark reads as one longer number.
      const margin = label ? MARGIN : (STEP - HALF_W * 2) / 2;
      const edge = taken.get(key);
      const along = edge === undefined ? 0 : edge + margin + halfW;
      taken.set(key, along + halfW + margin);
      // A wide label nudged *sideways* has to travel the extra width it has
      // over a mark, or its near edge sits where a mark's centre would — on the
      // geometry. Nudged up or down it does not, because it is no taller.
      const push = OFFSET + (halfW - HALF_W) * Math.abs(a.dir[0]);
      out.push({
        relation: r.name,
        op: r.op,
        symbol,
        highlights,
        anchor,
        halfW,
        halfH: HALF_H,
        isLabel: label !== null,
        ...(far.has(r.name) ? { far: true } : {}),
        about: a.about,
        ...(label !== null && a.ends
          ? { ends: a.ends.map((w) => worldToScreen(view, w)) as [[number, number], [number, number]] }
          : {}),
        screen: [anchor[0] + a.dir[0] * push + along, anchor[1] + a.dir[1] * push],
      });
    }
  }
  return out;
}

/**
 * The glyph under (sx, sy), or null — nearest centre among those whose box
 * contains the cursor.
 *
 * Glyphs are the *top* picking tier, which the engine arranges by asking this
 * first. They are small and deliberate to aim at, and a glyph you cannot click
 * because a point happens to sit near it defeats the whole feature. They stay
 * out of snapping for the opposite reason: they are UI, not geometry, and
 * nothing should ever be placed at one.
 */
/**
 * Whether a relation's mark is drawn, as far as hiding goes: not when the
 * relation is hidden, nor when anything it constrains is — a `∥` on a line
 * that is not drawn would be a note about nothing. A feature's own dimension
 * (an extrude's depth) is the exception: it is the solid's, and goes when the
 * feature is hidden (its depth is among what `hide("e1")` hides), not when its
 * sketch is.
 */
export function shownGlyph(model: Model, relation: string): boolean {
  if (model.hidden.has(relation)) return false;
  if (model.featuresNaming(relation).length) return true;
  return !constrainedBy(model, relation).some((n) => model.hidden.has(n));
}

export function glyphAt(glyphs: Glyph[], sx: number, sy: number): Glyph | null {
  let best: Glyph | null = null;
  let bestD = Infinity;
  for (const gl of glyphs) {
    const dx = sx - gl.screen[0], dy = sy - gl.screen[1];
    if (Math.abs(dx) > gl.halfW || Math.abs(dy) > gl.halfH) continue;
    // Nearest *centre*, still — a wide label whose centre is further away than
    // a mark's loses the overlap, which is the same rule as before and keeps a
    // small mark clickable when a long dimension is drawn over it.
    const d = Math.hypot(dx, dy);
    if (d < bestD) { best = gl; bestD = d; }
  }
  return best;
}
