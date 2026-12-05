// The **sketch** module (docs/plans/workbenches.md): the curves — circle, arc
// and the ellipse — and the composites drawn of them (rectangle, polygon,
// slot); the relations that read a curve's rim (`rad oncircle conc eqrad tan
// arcends`, and the ellipse's); the fillet; the dimension and constrain tools;
// regions — faces combined by named operations, `region`, `subtract`, `add`,
// `intersect`, and the region tool (docs/plans/regions-as-operations.md) —
// with the explicit regions' `hole` and `unhole` their aliases. With core it is the sketch
// workbench; with solids and step, the part workbench.

import { EARC_STRUCTURE, ELLIPSE_STRUCTURE, addEllipse, addEllipticArc, checkEllipse, ellipseOf, semiAxes, type EllipticArcEntity } from "../kinds/ellipse.ts";
import { BSPLINE_STRUCTURE, SPLINE_STRUCTURE, addBSpline, controlCurve, bsplineOf, splineCurve, splineOf } from "../kinds/spline.ts";
import { addSpline, onSpline } from "../relations/spline.ts";
import { addThrough, removeThrough } from "../splineedit.ts";
import { defineModule, type EntityDecl } from "../modules.ts";
import type { Entity, Model } from "../model.ts";
import { ellipseFrame, ellipticArcFrame, type ArcFrame } from "../arcgeom.ts";
import { cross3, lift3, unit3 } from "../vec3.ts";
import { spanOf, unitOf } from "../model.ts";
import { slots } from "../clauses.ts";
import * as geom from "../relations/geometry.ts";
import { add, deleteRegionSteps, fillet, hole, intersect, region, subtract, unhole } from "../operations.ts";
import { chamfer, circular, extend, linear, mirror, offset, trim } from "../sketchedit.ts";
import * as pattern from "../relations/pattern.ts";
import { amongEntry } from "../among.ts";
import * as shapes from "../tools/shapes.ts";
import { svg } from "../tools/icons.ts";
import { RectangleTool } from "../tools/rectangle.ts";
import { PolygonTool } from "../tools/polygon.ts";
import { SlotTool } from "../tools/slot.ts";
import { CircleTool } from "../tools/circle.ts";
import { ArcTool } from "../tools/arc.ts";
import { EllipseTool } from "../tools/ellipse.ts";
import { SplineTool } from "../tools/spline.ts";
import { FilletTool } from "../tools/fillet.ts";
import { DimensionTool } from "../tools/dimension.ts";
import { ConstrainTool } from "../tools/constrain.ts";
import { RegionTool } from "../tools/regiontool.ts";
import { BevelTool } from "../tools/bevel.ts";
import { TrimTool } from "../tools/trim.ts";
import { ExtendTool } from "../tools/extend.ts";
import { OffsetTool } from "../tools/offset.ts";
import { MirrorTool } from "../tools/mirror.ts";
import { PatternTool } from "../tools/pattern.ts";

/** A model method, as a replay entry. */
const bound = (name: string) => (model: Model) => {
  const m = model as unknown as Record<string, (...a: unknown[]) => unknown>;
  return (...args: unknown[]) => m[name](...args);
};

/**
 * An ellipse laid out in its plane (arcgeom.ts's `ellipseFrame`): from its
 * major end round toward its minor axis — counter-clockwise about its
 * straightened normal in 3D (`Model.normalOf`), about +z in 2D. Null for an
 * ellipse whose major end sits on its centre, which has no axis to lay out
 * along. What curveplane.ts's `curveFrame` answers for one, so everything that
 * draws, boxes, loops, shades and picks through a frame takes it as it takes
 * a circle — with the frame's second radius (`rv`) saying it is not one.
 */
function ellipseFrameOf(model: Model, e: Entity): ArcFrame | null {
  const el = ellipseOf(model, e.name);
  const c = lift3(model.coords(el.center));
  const u = unit3(lift3(model.coords(el.major)).map((x, i) => x - c[i]));
  if (!u) return null;
  const n = el.normal === undefined ? [0, 0, 1] : model.normalOf(e.name);
  const v = unit3(cross3(n, u)) ?? [-u[1], u[0], 0];
  const { a, b } = semiAxes(model, e.name);
  return ellipseFrame(c, a, Math.abs(b), u, v);
}

/**
 * **The ellipse, through the entity extension point** (docs/plans/
 * workbenches.md) — the proof the point is real: model.ts, loops.ts, faces.ts,
 * picking.ts and step.ts no longer name it. Its structure (kinds/ellipse.ts),
 * its constructor as the journal op a file replays, the frame it is drawn,
 * boxed, looped and picked by, its hover line, and its Part 42 spelling.
 */
const ELLIPSE: EntityDecl = {
  ...ELLIPSE_STRUCTURE,
  add: { op: "addEllipse", fn: addEllipse },
  frame: ellipseFrameOf,
  describe: (model, name, n) => {
    const { a, b } = semiAxes(model, name);
    const facing = ellipseOf(model, name).normal === undefined ? "" : `  facing ${model.normalOf(name).map(n).join(", ")}`;
    return `${name}  a ${n(a)}  b ${n(b)}${facing}`;
  },
  // Part 42's ELLIPSE: placed at its centre, its first semi-axis along the
  // placement's reference (docs/plans/sketch-shapes.md) — a lid's edge, a
  // loose sketch curve, and the directrix of an elliptic wall's
  // SURFACE_OF_LINEAR_EXTRUSION.
  step: (w, c, name, { real, str, ref }) => {
    const e = c as unknown as { center: number[]; normal: number[]; ref: number[]; a: number; b: number };
    return w.add(`ELLIPSE(${str(name)},${ref(w.placement(e.center, e.normal, e.ref))},${real(e.a)},${real(e.b)})`);
  },
};

/**
 * **The elliptical arc** (docs/plans/trim-everything.md): the piece of an
 * ellipse a trim leaves, laid out by the ellipse's own frame from its start's
 * eccentric anomaly (`ArcFrame.t0`) round to its end's — so everything that
 * draws, boxes, loops, shades and picks an arc by its frame takes it, and its
 * edge in a solid or a STEP file is an ellipse's, between two vertices.
 */
const EARC: EntityDecl = {
  ...EARC_STRUCTURE,
  add: { op: "addEllipticArc", fn: addEllipticArc },
  frame: (model, e) => {
    const whole = ellipseFrameOf(model, e);
    const a = e as EllipticArcEntity;
    return whole ? ellipticArcFrame(whole, model.coords(a.start), model.coords(a.end)) : null;
  },
  describe: (model, name, n) => {
    const { a, b } = semiAxes(model, name);
    const e = ellipseOf(model, name) as EllipticArcEntity;
    return `${name}  elliptical arc  ${e.start}→${e.end}  a ${n(a)}  b ${n(b)}`;
  },
};

/**
 * **The spline, through the same extension point** (docs/plans/spline.md):
 * its structure (kinds/spline.ts), its constructor — the entity and the
 * equations it owns, relations/spline.ts — and the exact B-spline it is,
 * which is what it is drawn, picked, looped, swept and written to STEP by
 * (curveplane.ts's `curvePath`). Like the ellipse, named nowhere in
 * model.ts, loops.ts, faces.ts, picking.ts or step.ts (a test greps them).
 */
const SPLINE: EntityDecl = {
  ...SPLINE_STRUCTURE,
  add: { op: "addSpline", fn: addSpline },
  path: (model, e) => {
    const c = splineCurve(model, e.name);
    return { curve: { degree: c.degree, knots: c.knots, ctrl: c.ctrl }, closed: c.closed };
  },
  describe: (model, name) => {
    const s = splineOf(model, name);
    const shown = s.points.length > 6 ? [...s.points.slice(0, 3), "…", ...s.points.slice(-2)] : s.points;
    return `${name}  spline through ${shown.join(" ")}${s.closed ? "  closed" : ""}`;
  },
};

/**
 * **The piece of a spline** (docs/plans/trim-everything.md): a spline of
 * control points — ordinary points and fixed knots — laid out by the exact
 * B-spline it is (curveplane.ts's `curvePath`), so it is drawn, picked,
 * looped, extruded and written to STEP as a spline is.
 */
const BSPLINE: EntityDecl = {
  ...BSPLINE_STRUCTURE,
  add: { op: "addBSpline", fn: addBSpline },
  path: (model, e) => ({ curve: controlCurve(model, e.name), closed: false }),
  describe: (model, name) => {
    const s = bsplineOf(model, name);
    const shown = s.points.length > 6 ? [...s.points.slice(0, 3), "…", ...s.points.slice(-2)] : s.points;
    return `${name}  spline, control points ${shown.join(" ")}`;
  },
};

defineModule("sketch", {
  label: "Drawing: curves, shapes, the curve relations and the fillet",
  // In the tray's order: the shapes group's members after the rectangle, whose
  // button they share; the curves group after the arc, so its button stands
  // where the table puts it (docs/plans/toolbar-groups.md, As built).
  tools: {
    rectangle: RectangleTool,
    polygon: PolygonTool,
    slot: SlotTool,
    // A region of faces (docs/plans/regions-as-operations.md): under the
    // shapes button, after the shapes it is made of.
    region: RegionTool,
    circle: CircleTool,
    arc: ArcTool,
    ellipse: EllipseTool,
    // Under the curves button, after the ellipse (docs/plans/spline.md).
    spline: SplineTool,
    fillet: FilletTool,
    // Sketch editing (docs/plans/sketch-edit.md), on the modify button after
    // the fillet. `bevel` is the sketch's chamfer: `chamfer` is the solid's
    // edge tool, on the same button.
    bevel: BevelTool,
    trim: TrimTool,
    extend: ExtendTool,
    offset: OffsetTool,
    mirror: MirrorTool,
    pattern: PatternTool,
    dimension: DimensionTool,
    constrain: ConstrainTool,
  },
  // A group's members are in its button's order, the default first. A name no
  // module registers yet (spline, chamfer, …) is simply not on the button, and
  // a group none of whose members is registered shows no button at all.
  // Yours to overrule (TODO.md).
  groups: {
    shapes: ["rectangle", "polygon", "slot", "region"],
    curves: ["ellipse", "spline"],
    // The sketch's edits first, then (from the solids module) the solid's
    // round and chamfer: one family per half of the flyout
    // (docs/plans/sketch-edit.md). `bevel` is the sketch's two-line chamfer.
    // **Trim first** (docs/plans/trim-everything.md): the owner asked for trim
    // while it was there, behind the fillet's face — the button's face is its
    // first member until another is armed, and trim is the edit a sketch is
    // cleaned up with most (SolidWorks and Onshape put it on the bar). Yours to overrule.
    modify: ["trim", "fillet", "bevel", "extend", "offset", "mirror", "pattern"],
    // Dimension and constrain share a button (docs/plans/sketch-relations.md
    // gave each its own): both make relations, and as the fourteenth button
    // the second ran an iPhone 13's column one pixel onto the command line at
    // the phone's 100 %, which sent the line to the right of the tray and put
    // its strip's hit box under the last button (measured, 2026-11-05). At
    // thirteen the column ends above the line, as it did when the relations
    // package passed its own gate. Yours to overrule (TODO.md).
    relate: ["dimension", "constrain"],
  },
  icons: {
    rectangle: svg("rectangle", `<rect x="2.5" y="4" width="11" height="8" rx="1"/>`),
    // A hexagon, the polygon tool's default — pointed left and right, so its
    // flat top and bottom sit level with the rectangle's beside it in the flyout.
    polygon: svg("polygon", `<path d="M13.5 8 10.75 12.75H5.25L2.5 8 5.25 3.25h5.5z"/>`),
    // A stadium: two straight sides and two round ends, as wide as the rectangle.
    slot: svg("slot", `<path d="M5.5 5h5a3 3 0 0 1 0 6h-5a3 3 0 0 1 0-6z"/>`),
    // A face with a face subtracted from it: an outline, and a circle inside
    // it drawn dashed — a face taken away, not a negative one.
    region: svg("region", `<rect x="2.5" y="3.5" width="11" height="9" rx="1"/><circle cx="8" cy="8" r="2.4" stroke-dasharray="1.6 1.2"/>`),
    circle: svg("circle", `<circle cx="8" cy="8" r="5.5"/>`),
    // Wider than tall by the circle's own width, so it is read as a circle's
    // cousin and not as a squashed slot.
    ellipse: svg("ellipse", `<ellipse cx="8" cy="8" rx="6" ry="3.75"/>`),
    // A curve through three dots: the points you click, and the smooth curve
    // through them — what makes it a spline and not a polyline.
    spline: svg("spline", `<path d="M2 12.5C4.5 2.5 8.5 3 9.5 8S13 11.5 14 3.5"/><circle cx="2.5" cy="11.5" r="1"/><circle cx="9.3" cy="7.4" r="1"/><circle cx="13.8" cy="4.2" r="1"/>`),
    // Half a turn, opening downward: anything shallower reads at 16 px as a bent
    // line. (The 3-point circle's and arc's dotted glyphs went with their buttons:
    // one circle tool and one arc tool, docs/plans/one-circle-one-arc.md.)
    arc: svg("arc", `<path d="M2.5 12A5.5 5.5 0 0 1 13.5 12"/>`),
    // Two edges meeting at a corner, the corner itself replaced by a quarter
    // circle on its inside — what a fillet does to the corner it is given.
    fillet: svg("fillet", `<path d="M3 13.5V8.5A5.5 5.5 0 0 1 8.5 3H13.5"/>`),
    // The sketch edits (docs/plans/sketch-edit.md). The bevel is the fillet's
    // corner cut straight; trim and extend are a line meeting a wall, the
    // piece past it gone (dotted) or the gap to it bridged (dotted, arrowed).
    bevel: svg("bevel", `<path d="M3 13.5V7.5L7.5 3H13.5"/>`),
    // Trim's piece past the wall is struck out, not dotted: as the modify
    // button's face (docs/plans/trim-everything.md) the dotted arm read as a
    // plus sign on the iPhone (looked at, picture 369).
    trim: svg("trim", `<path d="M8.5 2.5v11M2.5 8h6"/><path d="M10.8 6.4l3.2 3.2M14 6.4l-3.2 3.2"/>`),
    extend: svg("extend", `<path d="M13.5 2.5v11M2.5 8H7"/><path d="M7 8h4.5" stroke-dasharray="1.2 1.6"/><path d="M9.8 6.2 11.6 8 9.8 9.8"/>`),
    // A corner and its parallel copy inside it, dotted: what an offset adds.
    offset: svg("offset", `<path d="M2.5 13.5V6.5a4 4 0 0 1 4-4h7"/><path d="M5.5 13.5V8a2.5 2.5 0 0 1 2.5-2.5h5.5" stroke-dasharray="1.4 1.3"/>`),
    // Two halves either side of a dotted axis, each the other's mirror image.
    mirror: svg("mirror", `<path d="M8 1.5v13" stroke-dasharray="1.4 1.4"/><path d="M6 4 2.5 12H6zM10 4l3.5 8H10z"/>`),
    // A seed and its copies in a row.
    pattern: svg("pattern", `<rect x="1.8" y="5.5" width="3.4" height="5" rx=".6"/><rect x="6.3" y="5.5" width="3.4" height="5" rx=".6"/><rect x="10.8" y="5.5" width="3.4" height="5" rx=".6"/>`),
    // A draughtsman's dimension: two witness lines and the arrowed line between
    // them — what the tool puts on the drawing (docs/plans/sketch-relations.md).
    dimension: svg("dimension", `<path d="M2.5 3.5v9M13.5 3.5v9M2.5 8h11"/><path d="M5 6.2 2.5 8 5 9.8M11 6.2 13.5 8 11 9.8"/>`),
    // Two edges at a right angle with the square drawn in their corner: a
    // relation between two things, the commonest one there is.
    constrain: svg("constrain", `<path d="M3 13.5h10.5M3 13.5V2.5"/><path d="M3 9.5h4v4"/>`),
  },
  // The ellipse (docs/plans/sketch-shapes.md, format 15): an entity kind of
  // this module's, declared above.
  entities: [ELLIPSE, SPLINE, EARC, BSPLINE],
  replay: {
    addCircle: bound("addCircle"),
    addArc: bound("addArc"),
    // A region's record going: a primitive of `del`'s expansion, as
    // `deleteFeature` is a feature's (docs/plans/regions-as-operations.md).
    deleteRegion: bound("deleteRegion"),
    // The trim's structure (docs/plans/sketch-edit.md): an arc's end
    // re-pointed, a circle made an arc under its name and back. Journalled
    // only where called outside an operation — a trim is its own entry.
    retargetArc: bound("retargetArc"),
    circleToArc: bound("circleToArc"),
    arcToCircle: bound("arcToCircle"),
  },
  relations: {
    radius: { names: ["rad", "radius"], slots: slots("circle", "#radius"), fn: geom.radius, twin: "shape" },
    onCircle: { names: ["oncircle", "onCircle"], slots: slots("point", "circle"), fn: geom.onCircle, twin: "shape" },
    concentric: { names: ["conc", "concentric"], slots: slots("circle", "circle"), ...amongEntry("concentric"), twin: "shape" },
    // One circle: concentric and equal, one relation (docs/plans/relations-complete.md).
    coradial: { names: ["corad", "coradial"], slots: slots("circle", "circle"), ...amongEntry("coradial"), twin: "shape" },
    equalRadius: { names: ["eqrad", "equalRadius"], slots: slots("circle", "circle"), ...amongEntry("equalRadius"), twin: "shape" },
    tangent: { names: ["tan", "tangent"], slots: slots("line", "circle"), fn: geom.tangent, twin: "shape" },
    arcEndpoints: { names: ["arcends", "arcEndpoints"], slots: slots("arc"), fn: geom.arcEndpoints, twin: "shape" },
    intersection: { names: ["intersection"], slots: slots("point", "curve", "curve"), fn: geom.intersection, twin: "shape" },
    pierce: { names: ["pierce"], slots: slots("point", "curve", "plane"), fn: geom.pierce },
    diameter: { names: ["dia", "diameter"], slots: slots("circle", "#diameter"), fn: geom.diameter, twin: "shape" },
    // The ellipse's (docs/plans/sketch-shapes.md). `tan` and `conc` take one
    // under their own names; `major` and `minor` are its semi-axes, dimensions
    // as `rad` is.
    onEllipse: { names: ["onellipse", "onEllipse"], slots: slots("point", "ellipse"), fn: geom.onEllipse, twin: "shape" },
    majorAxis: { names: ["major", "majorAxis"], slots: slots("ellipse", "#semi-axis"), fn: geom.majorAxis, dimension: 1, twin: "shape" },
    minorAxis: { names: ["minor", "minorAxis"], slots: slots("ellipse", "#semi-axis"), fn: geom.minorAxis, dimension: 1, twin: "shape" },
    // The spline's (docs/plans/spline.md): a point on the curve, by a parameter
    // of the relation's own. `tan` takes a spline at an end under its own name.
    onSpline: { names: ["onspline", "onSpline"], slots: slots("point", "spline"), fn: onSpline },
    // What a pattern is held by (docs/plans/sketch-edit.md, relations/
    // pattern.ts): a copy is its seed moved as the first copy is. `rotation`
    // is a circular pattern's one dimension, the step's angle.
    translated: { names: ["translated"], slots: slots("point", "point", "point", "point"), fn: pattern.translated },
    rotated: { names: ["rotated"], slots: slots("point", "point", "point", "point", "point"), fn: pattern.rotated },
    rotation: { names: ["rotation"], slots: slots("point", "point", "point", "#angle"), fn: pattern.rotation, dimension: 3 },
  },
  operations: {
    fillet,
    // A region's membership changed by name (docs/plans/explicit-regions.md),
    // journalled as `regen` is: the call, and the profiles it rebuilt resolved.
    // `unhole` is also what a deletion's or a flag's expansion writes when the
    // loop of a recorded hole goes, ahead of the deletion or the flag itself.
    hole,
    unhole,
    // Regions as operations (docs/plans/regions-as-operations.md): a region is
    // a face combined with others by named operations, each journalled with
    // its face resolved and what it rebuilt. `hole`/`unhole` above are their
    // aliases now — kept as typed names, and replayed for a file that has
    // them — and `deleteRegionSteps` is what a deletion of a face a region
    // names journals ahead of itself.
    region,
    subtract,
    add,
    intersect,
    deleteRegionSteps,
    // Sketch editing (docs/plans/sketch-edit.md): each an operation, journalled
    // as its typed call with what it read off positions resolved beside it.
    // `chamfer` is the sketch's two-line chamfer; a solid's edges are
    // `chamferEdges` (the solids module), and the typed `chamfer` tells them
    // apart by its second argument, as `fillet` does.
    trim,
    extend,
    offset,
    mirror,
    chamfer,
    linear,
    circular,
    // A spline's points (docs/plans/spline.md): one added where the curve was
    // clicked, or one taken out — each journalled with what it resolved.
    addThrough,
    removeThrough,
  },
  menu: [
    { label: "Rectangle", tool: "rectangle" },
    // One circle and one arc: the gesture says which way (docs/plans/
    // one-circle-one-arc.md), and `circle3`/`arc3` are typed names, not tools.
    { label: "Circle", tool: "circle" },
    { label: "Arc", tool: "arc" },
    // The first curve that is not a circle (docs/plans/sketch-shapes.md): offered
    // where the circle and arc are, as the shapes group's polygon and slot are
    // under the rectangle's heading.
    { label: "Ellipse", tool: "ellipse" },
    { label: "Spline", tool: "spline" },
    { label: "Fillet", tool: "fillet" },
  ],
  commands: (kit) => ({
    // Sketch editing (docs/plans/sketch-edit.md). Each forwards every argument,
    // so a line copied out of a journal — its resolved part included — types.
    trim: (curve: string, near: unknown, resolved?: unknown, regenerated?: unknown) => {
      const notes: string[] = [];
      const out = trim(kit.model, curve, near, resolved, regenerated, notes);
      for (const n of notes) kit.log?.(n);
      return out;
    },
    extend: (curve: string, end: unknown, to?: string | null, at?: unknown) => extend(kit.model, curve, end, to, at),
    offset: (chain: string | string[], d: number, options?: { construction?: boolean } | null, resolved?: unknown) =>
      offset(kit.model, chain, d, options, resolved),
    mirror: (names: string | string[], line: string, resolved?: unknown) => mirror(kit.model, names, line, resolved),
    addThrough: (spline: string, at: unknown, resolved?: unknown) => addThrough(kit.model, spline, at, resolved),
    removeThrough: (spline: string, point: unknown) => removeThrough(kit.model, spline, point),
    linear: (names: string | string[], dx: number, dy: number, n: number, resolved?: unknown) =>
      linear(kit.model, names, dx, dy, n, resolved),
    circular: (names: string | string[], centre: string, angle?: number | null, n?: number, resolved?: unknown) =>
      circular(kit.model, names, centre, angle, n, resolved),
    // An ellipse by its centre, its major end — a point, or a number: the
    // semi-major along the drawing plane's first direction — and the minor
    // semi-axis, every one optional and none a constraint, as `circ`'s. A
    // plane named holds it there, as a circle's does.
    ellipse: kit.clauses("ellipse", (center?: string | null, major?: string | number | null, minor?: number | null,
      plane?: string | number[] | null) => {
      const model = kit.model;
      checkEllipse(model, center, typeof major === "string" ? major : null, minor);
      if (major != null && typeof major !== "string" && !(typeof major === "number" && major > 0)) {
        throw new Error(`ellipse: the major end is a point's name or a positive semi-axis, got ${JSON.stringify(major)}`);
      }
      const { seed, hold } = kit.facing(plane);
      model.normalSeed("ellipse", seed);
      const c = center ?? kit.anchor();
      let end: string | null = typeof major === "string" ? major : null;
      if (typeof major === "number") {
        const at = c ? model.coords(c) : new Array<number>(model.dim).fill(0);
        const n = seed ?? model.planeValues(model.drawingPlane())?.n ?? null;
        const u = model.dim === 3 && n ? spanOf(unitOf(n))[0] : [1, 0];
        end = model.addPoint(at.map((v, i) => v + major * (u[i] ?? 0))).name;
      }
      const name = addEllipse(model, c, end, minor ?? null, seed).name;
      if (hold) geom.parallel(model, name, hold);
      return name;
    }),
    // The composites (docs/plans/sketch-shapes.md): the pieces a tool would
    // draw, each journalled as itself, so a file replays them as pieces. They
    // return what they made, by name, and take no clauses — there is no one
    // thing made for `_` to be.
    polygon: (centre?: unknown, vertex?: unknown, n?: unknown, circumscribed?: unknown) => {
      const model = kit.model;
      if (typeof centre !== "string" || typeof vertex !== "string") {
        throw new Error('polygon(centre, vertex, n?, circumscribed?) takes two points\' names — polygon("p1", "p2", 6)');
      }
      if (n != null && typeof n !== "number") throw new Error(`polygon: n is a number of sides, got ${JSON.stringify(n)}`);
      if (circumscribed != null && typeof circumscribed !== "boolean") {
        throw new Error(`polygon: circumscribed is true or false, got ${JSON.stringify(circumscribed)}`);
      }
      return shapes.polygon(model, centre, vertex, n ?? 6, circumscribed ?? true, model.dim === 3 ? model.drawingPlane() : null);
    },
    // A spline through points (docs/plans/spline.md): each a point's name, or
    // its coordinates — a new point there — and `{ closed: true }` last for a
    // closed one. Nothing holds the points: they are the user's to dimension.
    spline: (...args: unknown[]) => {
      const model = kit.model;
      const last = args[args.length - 1];
      const options = last !== null && typeof last === "object" && !Array.isArray(last) ? (args.pop() as { closed?: unknown }) : null;
      if (options && Object.keys(options).some((k) => k !== "closed")) {
        throw new Error(`spline: the options are { closed: true }, got ${JSON.stringify(options)}`);
      }
      const list = args.length === 1 && Array.isArray(args[0]) && args[0].every((a) => typeof a === "string" || Array.isArray(a)) ? args[0] as unknown[] : args;
      for (const a of list) {
        if (typeof a === "string") continue;
        if (!Array.isArray(a) || a.length !== model.dim || a.some((x) => typeof x !== "number" || !Number.isFinite(x))) {
          throw new Error(`spline: a point is a name or ${model.dim} numbers — spline("p1", "p2", [10, 5]), got ${JSON.stringify(a)}`);
        }
      }
      if (options?.closed != null && typeof options.closed !== "boolean") throw new Error(`spline: closed is true or false, got ${JSON.stringify(options.closed)}`);
      const names = list.map((a) => (typeof a === "string" ? a : model.addPoint(a as number[]).name));
      return addSpline(model, names, options?.closed === true);
    },
    slot: (a?: unknown, b?: unknown, width?: unknown) => {
      const model = kit.model;
      if (typeof a !== "string" || typeof b !== "string" || typeof width !== "number") {
        throw new Error('slot(a, b, width) takes its two centres\' names and a width — slot("p1", "p2", 10)');
      }
      return shapes.slot(model, a, b, width, model.dim === 3 ? model.drawingPlane() : null);
    },
  }),
  help: [
    'regions    region("l1") — rg1, a region of the face l1 bounds: a face is a',
    "           closed loop, found, and its whole inside — a loop drawn inside",
    "           it is part of it until an operation names it. Nothing is",
    '           negative: subtract("rg1", "c1") takes c1\'s face out, add("rg1",',
    '           "c3") puts one in, intersect("rg1", "l9") keeps what both cover —',
    "           each one line, one undo step, journalled with its face resolved,",
    "           and every feature on rg1 regenerated. extrude(\"rg1\", 10) and",
    "           revolve take a region; extrude(\"l1\", 10) makes one on the way.",
    '           A member in several loops: region("l6", "origin", null, [36, 0, 10])',
    "           — a point inside the face meant — settles it, and the region",
    "           remembers the point, as one made by a press does.",
    "           The region tool (under shapes): click a face to make a region,",
    "           then faces to Subtract (the default), Add or ∩ — the mode row —",
    "           or New for another; a click inside a region with none in hand",
    "           takes it in hand; Esc puts it down. The organiser lists Regions",
    '           (rg1 = l1–l4 − c1), hideable; edit("rg1") arms the tool on it,',
    '           del("rg1") removes it and the features on it. Deleting a face',
    "           a region subtracts, adds or intersects takes that step out of",
    "           its chain (the region loses it); deleting its first face takes",
    "           the region. hole/unhole are aliases of the step (solids).",
    "           Surfaces are the same shape (see surfaces): trim, extend, knit",
    "           are operations between surfaces, nothing a negative surface.",
    "curves     ellipse(center, major, minor, plane?) — major a point (its major",
    "           end) or a number (the semi-major), minor the semi-minor: an",
    "           entity, centre and major end its points, minor its variable.",
    '           polygon("p1", "p2", n?, circumscribed?) — a regular polygon about',
    "           p1 with p2 a corner: n points and lines (6), each side eq to",
    "           the one before, a construction circle oncircle every corner; inscribed",
    "           (false) adds a second, inside, tan to the first side.",
    '           slot("p1", "p2", width) — two lines and two arcs about p1 and p2,',
    "           eqrad, arcends, each side perp to the radius at its ends (a",
    "           tangency said linearly), a construction line p1–p2 for the",
    "           length. Both leave ordinary pieces and replay as them; the",
    "           polygon, slot and ellipse tools draw them (shapes, curves).",
    "           In 3D a circle or arc carries its own normal, the way it faces —",
    "           solved like its radius. Left out, it faces the drawing plane",
    "           (below) and nothing holds it: free to turn. A plane named — a",
    '           frame, a curve, "p1.p2.p3" — faces it and holds it there with',
    '           par; three numbers are a seed and no more. par("c1", "l1") stands',
    "           a circle square to a line; par/perp/ang read a curve as its normal.",
    "           No frame is ever made for a curve. The circle and arc tools draw",
    "           where you click — on the plane you draw on, else a solid's face",
    "           under the cursor (lit and named before the click), else the",
    "           ground — and on a plane or a flat face hold what they draw with",
    '           onplane on its centre and par on its normal (par("c1", "e1:l2")),',
    "           both deletable; a round face and the ground hold nothing.",
    "           One circle tool and one arc tool; the gesture says how. Circle:",
    "           drag out from the centre (a click, then a drag: the click is the",
    "           centre), or click three points on it; a click along a line or",
    "           circle touches it (tan). Arc: drag end to end, then click its",
    "           bulge — near the smooth way on from a line's end it snaps",
    "           tangent — or click its centre, then both ends. The options panel",
    '           shows what it read, and locks it: arm("circle", { method: "3pt" }).',
    "           circle3 and arc3 typed arm that lock (not remembered). tan takes",
    '           two circles too: tan("c1", "c2"), outside or inside as drawn.',
    "           onellipse(p, e)  major(e, a)  minor(e, b) — an ellipse's: on it,",
    "           and its semi-axes, dimensions like rad (labelled a20, b10).",
    "           tan(line, e) and conc with circles and ellipses take one; tan",
    "           between an ellipse and a circle or another ellipse does not.",
    '           spline("p1", "p2", "p3", { closed: true }?) — sp1, a cubic',
    "           B-spline through the points (a name, or [x, y] for a new one):",
    "           the points are ordinary points, the curve its own control points",
    "           solved to pass through them — natural ends, or a smooth seam",
    "           when closed. The spline tool (curves) clicks them; a double-click",
    "           (a second click on the last), Enter or ✓ ends it open, a click",
    "           on the first closes it. Its menu adds or removes a point:",
    '           addThrough("sp1", [x, y]) — a point on the curve there (the curve',
    '           bends a little anew through it); removeThrough("sp1", "p3") — not',
    "           through p3 any more (which goes, if nothing else uses it).",
    '           onspline("p9", "sp1") — p9 on the curve, sliding along it.',
    '           tan("l1", "sp1") and tan("sp1", "a2") — tangent at the end they',
    '           share; tan("sp1", "sp2") end to end; tan(…, "end") says which.',
    "           fillet(line1, line2, radius) — the arc follows its corner. The",
    "           two lines and their corner stay, as construction, and two",
    "           shorter lines run from their far ends to the arc: nothing is",
    "           deleted or re-pointed, and a dimension to the corner still",
    "           measures the sharp corner. On a profile a solid stands on the",
    "           same happens on the other (linked) profile in the same call,",
    "           and the body is rounded — the very thing fillet(\"e1\", [edge],",
    "           r) of the edge between those two walls does. Either line can",
    "           still be named for the loop (extrude(\"l1\")): it stands for",
    "           the shorter line made in its place.",
    'edit       trim("l1", [x, y]) — the piece of l1 the place is on, between the',
    "           curves that cut it there (or its own end), goes: an end re-pointed",
    "           and held on (on, oncircle, onellipse, onspline) the curve that cut",
    "           it; a middle piece leaves two, held col (an arc's: eqrad); a circle",
    "           becomes an arc, same name. Every curve trims, against every other:",
    "           an ellipse becomes an elliptical arc (ea1 for a second piece; its",
    "           ends onellipse, two pieces eqrad); a spline becomes a spline of",
    "           control points (bs1) — the piece exactly, its control points",
    "           ordinary points to drag; a closed one needs two cuts. A feature on",
    "           it regenerates, or the trim refuses. The trim tool (modify's",
    "           face): click a piece, or drag across pieces — power trim, every",
    "           piece the stroke crosses red, one undo step on release.",
    '           extend("l1", "p2") — that end on to the next curve along l1 (an',
    '           arc or elliptical arc: round its circle or ellipse), held on it;',
    '           extend("l1", "p2", "c3") to c3. A spline is not lengthened.',
    '           offset("l1", 5) or offset(["l1", "a1", "l2"], 5, { construction:',
    "           true }) — a parallel copy of a chain, outward (closed) or to the",
    "           left of the first member (open): par + dist, arcs about the same",
    "           centre, corners joined.",
    '           mirror(["l1", "l2"], "l5") — copies held by sym about l5, or about',
    '           a frame axis ("origin.y"); a point on the line is its own mirror.',
    '           chamfer("l1", "l2", 5) or (…, 5, 3) — the corner cut by a line, its',
    "           ends dist from the corner, which stays, construction, with its",
    "           two lines (as fillet keeps them); on a solid, both profiles.",
    '           linear(names, dx, dy, n) — n instances a step apart (the drawing',
    '           plane\'s axes); circular(names, "p1", angle, n) — n about p1, over',
    "           angle radians (a whole turn: evenly round). Copy k of l1 is l1_k;",
    "           one dimension drives each (a dist, a rotation): set it. Deleting",
    "           the seed deletes no copy. Tools, under modify: trim (click the",
    "           piece), extend (click near an end), offset, mirror, bevel (the",
    "           two-line chamfer: two lines or a corner), pattern.",
    "           Given a surface first (s1), trim, extend, offset, fillet and",
    "           chamfer are the surface's instead — see surfaces.",
  ],
});
