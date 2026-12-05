// The rest of the sketch relation vocabulary, past the point/distance
// starter set in basic.ts. Same shape as everything there: each function
// takes the model plus some entity names, and adds one residual block whose
// value is zero exactly when the relation holds. Nothing here is privileged
// over a relation someone writes at the REPL — these are just the ones worth
// shipping in the box.
//
// Most of these are dimension-generic, and not by accident: written in terms
// of `dot` and `wedge` (see vec.ts) the definitions that people think of as
// 2D turn out to hold unchanged in any dimension. "Parallel" is "the wedge
// vanishes" whether that wedge has one component or three. Where a relation
// is genuinely 2D-only it says so and throws, rather than pretending. The
// frame-axis references below follow the frame they name: `"f1.x"` and
// `"f1.y"` in 2D or 3D, `"f1.z"` only in 3D, since a 2D frame has no z — while
// the relations taking them are generic, with the wedge simply growing from one
// component to three.

import { addEllipse, checkEllipse, ellipseOf, isConic, semiAxes } from "../kinds/ellipse.ts";
import { parseAxisRef, type Model } from "../model.ts";
import { Dual } from "../kernel/dual.ts";
import { angleBetween, dot, norm, turnFactor, turnToParallel, turnToSquare, unit, vecSub, wedge, wedgeNorm } from "./vec.ts";
import { chunk, curveNormal, directionOf, directionOfPoints, ellipseAxes, fadeUnder, frameBasis, joinVars, lengthBefore, linesOf, lineVars, rowLength, unitDuals, unitSides, type DirectionRef } from "./refs.ts";
import { coincident, onPlane } from "./basic.ts";
import { angleToProfile, leanOffNormal, profileMembers, squareToProfile } from "./profilesquare.ts";
import { isPathCurve, onSpline, tangentSpline } from "./spline.ts";
import { faceDirection, faceRef } from "./solidref.ts";

// --- the direction relations -----------------------------------------------
//
// `par`, `perp` and `ang` are the relations that read their arguments for a
// *direction* and for nothing else, which is exactly the set that can take a
// **frame-axis reference** — `"f1.x"`, `"f1.y"`, and in 3D `"f1.z"` — beside an
// ordinary line.
// That is where `hor` and `ver` went: `par("l1", "f1.y")` is "vertical", and
// nothing in the vocabulary implies a privileged pair of directions any more.
//
// The rule is worth stating as a rule, because it is what settles the ones
// that do *not* take an axis reference. An axis is a direction and no more —
// it has no length and no position — so:
//
//   * `eq` is excluded: an axis has no length to be equal to.
//   * `on` and `sym` are excluded: both need a *located* line, not a
//     direction. "This point lies on the frame's x axis" is a real thing to
//     want, and `fix(p, [t, 0])` already says it against a frame that has an
//     origin; reading `"f1.x"` as a line through the origin here would give
//     one syntax two meanings.
//   * `tan` is excluded for the same reason `on` is — the line side of a
//     tangency is a place, not a heading.
//
// `ang` is *included*, and it is the strongest case of the three: "this edge
// at 30° to the frame" is what a draughtsman means by an angle far more often
// than "30° between these two edges", and the residual reads its second
// argument for a direction and a length that is 1 by construction.

/**
 * Which two directions a call meant, and the argument list to journal for it.
 *
 * One string argument after the subject is ambiguous on its face — second
 * point, or the other side? The model settles it on the subject's *kind*,
 * exactly as `hor`/`ver` used to: only the point form takes a second point, so
 * whatever follows a line name can only be the thing it is relative to.
 */
function directionSides(model: Model, op: string, a: string, b: string, c?: string | null):
  { u: DirectionRef; v: DirectionRef; args: string[] } {
  // A solid's flat face, by name, is a direction too — its normal, read off
  // the feature's record (solidref.ts): `par("c1", "e1:l2")` holds a circle
  // drawn on a wall in the wall (docs/plans/click-on-face.md). A wall given by
  // its place (`"e1.m3"`) is journalled, and read from here on, as the wall
  // of the entity now in that place (`faceRef`, docs/plans/review-relations.md).
  [a, b] = [faceRef(model, a), faceRef(model, b)];
  if (c != null) c = faceRef(model, c);
  const dir = (ref: string) => faceDirection(model, ref) ?? directionOf(model, ref);
  const sides = (): { u: DirectionRef; v: DirectionRef; args: string[] } => {
    if (model.entities.get(a)?.kind === "point") {
      if (b == null || c == null) {
        throw new Error(`"${a}" is a point: give the second point and what the pair is relative to`);
      }
      return { u: directionOfPoints(model, a, b), v: dir(c), args: [a, b, c] };
    }
    if (c != null) throw new Error(`"${a}" is not a point, so this takes two references, not three`);
    return { u: dir(a), v: dir(b), args: [a, b] };
  };
  const made = sides();
  // Two frame axes are two datums, and a datum is read and never pushed — so
  // the residual would declare no variables at all and the solver would have
  // nothing it could move to satisfy it. Refused rather than added as a
  // constraint that silently either holds already or never can.
  if (made.u.frame && made.v.frame) {
    throw new Error(`${op} needs something it can move: "${a}" and "${made.args.at(-1)}" are both datums (a frame's axis, a plane's normal)`);
  }
  return made;
}

/**
 * The shared body of `parallel` and `perpendicular`: read two directions and
 * say how they must relate.
 *
 * Each is **the turn that would make it so, times a length**: of the two
 * unit directions (`unitSides`), the angle between them as undirected lines
 * for parallel (`turnToParallel`) and its difference from a right angle for
 * perpendicular (`turnToSquare`), times how long the longer line was when the
 * solve began — how far that line's end has to travel. Neither is a square,
 * whose gradient would vanish at its own root.
 *
 * Two things the rows of raw `b − a` got wrong (docs/plans/review-solver.md).
 * They were products with the lines' lengths — |u||v|·sin, |u||v|·cos — so a
 * shorter line was a smaller residual: `par` between two free 60-long lines
 * left them 8.8 and 1.2 long, SOLVED. And a sine or a cosine is flat where it
 * is largest: two lines exactly square have no way to turn that lowers their
 * sine, so the only way down was shorter — which is how a `par` across a
 * rectangle's corner folded a side to nothing. An angle has the same slope
 * everywhere, so the relation turns its lines from any position and never
 * scales them.
 */
function directionRelation(
  model: Model, op: string, tag: string,
  a: string, b: string, c: string | null | undefined,
  residual: (u: Dual[], v: Dual[]) => Dual[],
): string {
  // `residual` is handed unit directions and gives the turn; this scales it.
  const { u, v, args } = directionSides(model, tag, a, b, c);
  return model.relation(op, args, () => {
    model.addResidual(joinVars(u.vars, v.vars), (l) => {
      const { du, dv, scaled } = unitSides(model, u, v, l);
      return residual(du, dv).map(scaled);
    }, `${tag}(${args.join(",")})`, linesOf(model, args));
  });
}

/**
 * Two directions point the same way (or exactly opposite): the turn between
 * them as undirected lines vanishes. Each side is a line or a frame axis
 * (`par("l1", "f1.x")`), and the first may instead be a pair of points
 * (`par("p1", "p3", "f1.x")`).
 */
export function parallel(model: Model, l1: string, l2: string, l3?: string | null): string {
  return directionRelation(model, "parallel", "par", l1, l2, l3, turnToParallel);
}

/**
 * Two directions are at a right angle: the angle between them is π/2. Same
 * three forms as `parallel`.
 */
export function perpendicular(model: Model, l1: string, l2: string, l3?: string | null): string {
  // **Square to a profile** (docs/plans/profiles-held.md): `perp(chord, e1)` or
  // `perp(p1, p5, e1)`, the last argument an extrude's (or an edge extrude's)
  // record — what an extrude makes beside its translation, and anyone can
  // delete for an `ang` (relations/profilesquare.ts).
  const last = l3 ?? l2;
  if (typeof last === "string" && profileMembers(model, last)) {
    const chord = l3 != null ? directionOfPoints(model, l1, l2) : directionOf(model, l1);
    if (chord.frame) throw new Error(`perp to a profile takes a chord — a line or two points — and "${l1}" is a frame's axis`);
    const args = l3 != null ? [l1, l2, l3] : [l1, l2];
    return model.relation("perpendicular", args, () => squareToProfile(model, chord, last, `perp(${args.join(",")})`));
  }
  return directionRelation(model, "perpendicular", "perp", l1, l2, l3, (u, v) => [turnToSquare(u, v)]);
}

/**
 * The angle between two directions, in radians. Unsigned — the angle between
 * the two as vectors, in [0, π], because a *signed* angle needs an
 * orientation, which only exists in 2D. The row is that angle less the one
 * asked for, times a length that is no variable, as `par` and `perp` are
 * (`unitSides`, `angleBetween`). It used to be u·v − |u||v|cos θ: a product
 * with both lengths, which could be met by changing them, and a cosine, flat
 * at 0 and π — two lines drawn parallel and then given an angle had no way to
 * turn (docs/plans/review-solver.md). The angle is taken as atan2 of the
 * wedge's length against the dot, smooth everywhere but along one line, where
 * `angleBetween` picks a way to turn.
 *
 * Either side may be a frame axis, which is how "this edge sits at 30° to the
 * frame" is written. There is deliberately **no point-pair form**: the
 * trailing numeric target would have to be told apart from a third name by
 * arity alone, and `hor`/`ver` never offered an angle either — a form nobody
 * has asked for is not worth an ambiguity.
 */
export function angle(model: Model, l1: string, l2: string, radians: number): string {
  // A chord at an angle to a profile: a drafted or oblique extrude, where its
  // `perp(chord, e1)` was (relations/profilesquare.ts).
  if (typeof l2 === "string" && profileMembers(model, l2)) {
    if (typeof radians !== "number" || !Number.isFinite(radians)) throw new Error(`ang needs an angle in radians, got ${JSON.stringify(radians)}`);
    const chord = directionOf(model, l1);
    if (chord.frame) throw new Error(`ang to a profile takes a chord — a line — and "${l1}" is a frame's axis`);
    const made = model.relation("angle", [l1, l2, radians], () => angleToProfile(model, chord, l2, radians, `ang(${l1},${l2})`));
    const ends = model.entities.get(l1)?.kind === "line" ? model.line(l1).refs : null;
    if (ends) leanOffNormal(model, ends[0], ends[1], l2, radians);
    return made;
  }
  const u = directionOf(model, l1), v = directionOf(model, l2);
  if (u.frame && v.frame) {
    throw new Error(`ang needs something it can move: "${l1}" and "${l2}" are both frame axes`);
  }
  return model.relation("angle", [l1, l2, radians], () => {
    // What the cosine form meant by any number of radians: the angle in [0, π] with that cosine.
    const target = Math.acos(Math.max(-1, Math.min(1, Math.cos(radians))));
    model.addResidual(joinVars(u.vars, v.vars), (l) => {
      const { du, dv, scaled } = unitSides(model, u, v, l);
      return [scaled(angleBetween(du, dv).sub(target))];
    }, `ang(${l1},${l2})`, linesOf(model, [l1, l2]));
  });
}

/**
 * A point lies somewhere on the infinite line through a line's two endpoints.
 *
 * The row is how far off the line the point is: (q − a) ∧ û, û the line's
 * **unit** direction (`unit`, vec.ts) — a length, signed in 2D and the three
 * components of the offset's cross product in 3D, never a square. Written
 * with the raw `b − a` it was that distance times the line's length, and a
 * shorter line was a smaller residual: `on` between a point 25 off a free
 * 60-long line left the line 21 long (docs/plans/review-solver.md).
 */
export function pointOnLine(model: Model, pointName: string, lineName: string): string {
  return model.relation("pointOnLine", [pointName, lineName], () => {
    const p = model.point(pointName);
    const dim = model.dim;
    model.addResidual(joinVars(p.varIndices, lineVars(model, lineName)), (l) => {
      const [q, a, b] = chunk(l, dim, 3);
      return wedge(vecSub(q, a), unit(vecSub(b, a), model.lengthFloor()));
    }, `on(${pointName},${lineName})`, [lineName]);
  });
}

/**
 * Two things are the same size: two lines the same length — and, since the
 * sketch-relations package, two circles or arcs (any mix) the same radius,
 * which is `eqrad` under the name a person reaches for, and a line and an arc
 * the same length (the arc's length along its sweep, r·θ). Journalled as
 * `equalLength` whatever it relates, so one name replays every form.
 */
export function equalLength(model: Model, l1: string, l2: string): string {
  const kind = (n: string) => model.entities.get(n)?.kind;
  const curve = (n: string) => kind(n) === "circle" || kind(n) === "arc";
  if (curve(l1) && curve(l2)) {
    return model.relation("equalLength", [l1, l2], () => {
      const a = model.circular(l1), b = model.circular(l2);
      model.addResidual([a.radiusVar, b.radiusVar], (l) => [l[0].sub(l[1])], `eq(${l1},${l2})`);
    });
  }
  if ((kind(l1) === "arc" && kind(l2) === "line") || (kind(l1) === "line" && kind(l2) === "arc")) {
    return equalArcLength(model, l1, l2);
  }
  return model.relation("equalLength", [l1, l2], () => {
    const dim = model.dim;
    model.addResidual(joinVars(lineVars(model, l1), lineVars(model, l2)), (l) => {
      const [a, b, c, d] = chunk(l, dim, 4);
      return [norm(vecSub(b, a)).sub(norm(vecSub(d, c)))];
    }, `eq(${l1},${l2})`);
  });
}

/**
 * A line as long as an arc: |b − a| = r·θ, θ the arc's sweep from its start to
 * its end, counter-clockwise about its normal (arcgeom.ts's convention — about
 * +z in 2D), in (0, 2π].
 *
 * The sweep is `atan2` of the two radii's wedge along the normal against their
 * dot — smooth everywhere but where it wraps, which is an arc of nothing or of
 * a whole turn, neither of which has a length worth equalling. Dimension-
 * generic as far as an arc has an orientation: 2D reads +z, 3D the arc's own
 * normal (declared, so a free arc turns); above 3D there is no "counter-
 * clockwise" and it refuses.
 */
function equalArcLength(model: Model, l1: string, l2: string): string {
  const [lineName, arcName] = model.entities.get(l1)?.kind === "line" ? [l1, l2] : [l2, l1];
  if (model.dim > 3) throw new Error(`eq between a line and an arc needs an orientation, which a ${model.dim}D arc has not`);
  return model.relation("equalLength", [l1, l2], () => {
    const dim = model.dim;
    model.arc(arcName);
    const arcVars = () => {
      const a = model.arc(arcName);
      return [...model.point(a.center).varIndices, ...model.point(a.start).varIndices,
        ...model.point(a.end).varIndices, a.radiusVar, ...(a.normal ?? [])];
    };
    model.addResidual(joinVars(lineVars(model, lineName), arcVars), (l) => {
      const [p, q, c, s, e] = chunk(l, dim, 5);
      const r = l[5 * dim];
      const u = vecSub(s, c), v = vecSub(e, c);
      let across: Dual;
      if (dim === 2) {
        across = wedge(u, v)[0];
      } else {
        const n = unitDuals(l.slice(5 * dim + 1, 5 * dim + 4));
        const x = [u[1].mul(v[2]).sub(u[2].mul(v[1])), u[2].mul(v[0]).sub(u[0].mul(v[2])), u[0].mul(v[1]).sub(u[1].mul(v[0]))];
        across = dot(n, x);
      }
      let sweep = across.atan2(dot(u, v));
      if (sweep.val <= 0) sweep = sweep.add(2 * Math.PI);
      return [norm(vecSub(q, p)).sub(r.mul(sweep))];
    }, `eq(${l1},${l2})`);
  });
}

// --- the sketch relations (docs/plans/sketch-relations.md) ----------------

/**
 * Two lines lie on one infinite line — which is `par` plus an `on`, said as
 * one relation with one glyph. Two blocks, both lazy, so the relation follows
 * an edge a fillet re-points:
 *
 * - `|dir`: the turn between the two **unit** directions, times how long the
 *   longer line was when the solve began — `par`'s own row
 *   (`directionRelation`);
 * - `|mid`: the second line's middle on the first's line, its offset
 *   (m − a) ∧ û₁ — `on`'s row, of the middle.
 *
 * No row is a square, in any dimension, and none can be met by a shorter
 * line. It used to be the wedge of each of the second line's ends against the
 * first's raw `b − a`, which is those two ends' distances off the line times
 * the first line's length: `col` between two free 60-long lines left them
 * 17.5 and 2.9 long (docs/plans/review-solver.md). The middle rather than the
 * two ends, because an end's offset is still lowered by pulling that end in
 * along its own line; the middle does not move when its line changes length.
 */
export function collinear(model: Model, l1: string, l2: string): string {
  if (l1 === l2) throw new Error(`collinear needs two lines: ${l1} twice is one`);
  return model.relation("collinear", [l1, l2], () => {
    const dim = model.dim;
    const [v1, v2] = [lineVars(model, l1), lineVars(model, l2)];
    const vars = joinVars(v1, v2);
    model.addResidual(vars, (l) => {
      const [a, b, c, d] = chunk(l, dim, 4);
      const floor = model.lengthFloor();
      const k = rowLength(lengthBefore(model, v1()), lengthBefore(model, v2()));
      const [u, v] = [vecSub(b, a), vecSub(d, c)];
      return turnToParallel(unit(u, floor), unit(v, floor)).map((r) => fadeUnder(r.mul(k), floor, u, v));
    }, `col(${l1},${l2})|dir`, [l1, l2]);
    model.addResidual(vars, (l) => {
      const [a, b, c, d] = chunk(l, dim, 4);
      const mid = c.map((ci, i) => ci.add(d[i]).div(2));
      return wedge(vecSub(mid, a), unit(vecSub(b, a), model.lengthFloor()));
    }, `col(${l1},${l2})|mid`, [l1, l2]);
  });
}

/**
 * The relation that holds `p` on `curve` — `on` for a line, `oncircle` for a
 * circle or an arc, `onellipse` and `onspline` for the two curves that came
 * after (docs/plans/relations-complete.md) — nested, so `intersection` and
 * `pierce` take every curve the sketch draws. A kind this file has not heard
 * of is refused by name: the relation that holds a point on it is its
 * module's (`EntityKindSpec.heldBy`), which this layer cannot reach.
 */
function onCurve(model: Model, p: string, curve: string): void {
  const k = model.entities.get(curve)?.kind;
  if (k === "line") pointOnLine(model, p, curve);
  else if (k === "circle" || k === "arc") onCircle(model, p, curve);
  else if (k === "ellipse") onEllipse(model, p, curve);
  else if (k === "spline") onSpline(model, p, curve);
  else throw new Error(`"${curve}" is not a line, circle, arc, ellipse or spline`);
}

/**
 * A point held where two curves cross: on both — `on` for a line, `oncircle`
 * for a circle or an arc — as one relation. What the line tool's crossing snap
 * has always applied as two relations, said as one that can be typed, deleted
 * and seen as one glyph; the relation the trim and extend operations lean on.
 * Two curves cross at up to two points; the solve keeps the one the point is
 * nearer, as every relation with branches here does.
 */
export function intersection(model: Model, p: string, c1: string, c2: string): string {
  if (c1 === c2) throw new Error(`intersection needs two curves: ${c1} twice is one`);
  model.point(p);
  return model.relation("intersection", [p, c1, c2], () => {
    onCurve(model, p, c1);
    onCurve(model, p, c2);
  });
}

/**
 * A sketch point where a curve pierces the sketch plane: on the curve, and on
 * the plane (`onplane`) — the drawing plane when none is named, resolved now
 * and journalled resolved, as `onplane` is. 3D only: in 2D every curve lies in
 * the one plane there is, and the relation would be `on` with a lie attached.
 * A line through the plane pierces it once; a circle twice, and the solve
 * keeps the nearer.
 */
export function pierce(model: Model, p: string, curve: string, planeName?: string | null): string {
  if (model.dim !== 3) throw new Error("pierce needs a 3D model — in 2D every curve already lies in the drawing's plane");
  model.point(p);
  const plane = planeName ?? model.drawingPlane();
  model.planeKind(plane);
  return model.relation("pierce", [p, curve, plane], () => {
    onCurve(model, p, curve);
    onPlane(model, p, plane);
  });
}

/**
 * Three or more points evenly spaced: each gap |pᵢ₊₁ − pᵢ| equal to the first.
 * Distances minus distances, never a square; says nothing about the points
 * being in a line — that is `on`, or `collinear` of the lines between them.
 */
export function equalSpacing(model: Model, ...points: string[]): string {
  if (points.length < 3) throw new Error(`equalSpacing needs three points or more, not ${points.length}`);
  if (new Set(points).size !== points.length) throw new Error("equalSpacing needs each point once");
  return model.relation("equalSpacing", points, () => {
    const vars = points.map((p) => model.point(p).varIndices);
    const dim = model.dim;
    for (let i = 1; i + 1 < points.length; i++) {
      model.addResidual([...vars[0], ...vars[1], ...vars[i], ...vars[i + 1]], (l) => {
        const [a, b, c, d] = chunk(l, dim, 4);
        return [norm(vecSub(d, c)).sub(norm(vecSub(b, a)))];
      }, `spacing(${points[i]},${points[i + 1]})`);
    }
  });
}

/** Pins a circle's (or arc's) diameter to a number: 2r = target. A dimension, `d`-named and settable, drawn `⌀24`. */
export function diameter(model: Model, circleName: string, target: number): string {
  return model.relation("diameter", [circleName, target], () => {
    const c = model.circular(circleName);
    model.addResidual([c.radiusVar], (l) => [l[0].mul(2).sub(target)], `dia(${circleName})`);
  });
}

// --- circles and arcs ------------------------------------------------------
// Every one of these reads the entity through model.circular(), so it accepts
// a circle or an arc interchangeably — the two differ only in whether they
// also name a start and end point. In 3D both carry a plane (see
// `CircleEntity`), and the two relations that are claims about the *rim* —
// `onCircle` and `tangent` — read it; the ones about centre and radius alone
// (`rad`, `conc`, `eqrad`) have no reason to.

/** Pins a circle's (or arc's) radius to a number. */
export function radius(model: Model, circleName: string, target: number): string {
  return model.relation("radius", [circleName, target], () => {
    const c = model.circular(circleName);
    model.addResidual([c.radiusVar], (l) => [l[0].sub(target)], `rad(${circleName})`);
  });
}

/**
 * The signed distance of a point off a rim's plane — the plane through the
 * centre square to `n`, the curve's own normal, already normalised
 * (`unitDuals`). All three as Duals: the point, the centre and the normal are
 * all geometry the solver may move. Linear in the point and the centre and
 * scale-free in the normal, and not a square: its gradient is the normal
 * itself all the way down to the root.
 */
function offRim(q: Dual[], ctr: Dual[], n: Dual[]): Dual {
  let acc = q[0].sub(ctr[0]).mul(n[0]);
  for (let k = 1; k < q.length; k++) acc = acc.add(q[k].sub(ctr[k]).mul(n[k]));
  return acc;
}

/**
 * A point sits on a circle's rim: its distance from the center equals the
 * radius — and, in 3D, it lies in the rim's plane.
 *
 * In 3D a circle carries its own normal (see `CircleEntity`), and "on the
 * circle" without it would be "on the sphere": a whole surface where a
 * sketcher means a curve. So a 3D `onCircle` is **two** blocks: the distance,
 * exactly as ever, and the point's signed distance off the plane through the
 * centre square to the circle's normal, `(p − centre) · n̂`. The normal is
 * declared with the rest (`curveNormal`), so a circle nothing holds level
 * turns to meet the point — it used to be read off a frame as a datum, which
 * no circle has any more. The second block is its own block, not a second row
 * of the first, so an offender report names `oncircle(p,c)|plane` when that is
 * what fails.
 *
 * In 2D the second block would be trivially zero, and it is **not emitted**:
 * a 2D `onCircle` is exactly the one block it always was, value for value —
 * the suite pins that by block count.
 */
export function onCircle(model: Model, pointName: string, circleName: string): string {
  return model.relation("onCircle", [pointName, circleName], () => {
    const p = model.point(pointName);
    const c = model.circular(circleName);
    const center = model.point(c.center);
    const dim = model.dim;
    model.addResidual([...p.varIndices, ...center.varIndices, c.radiusVar], (l) => {
      const [q, ctr] = chunk(l, dim, 2);
      return [norm(vecSub(q, ctr)).sub(l[2 * dim])];
    }, `oncircle(${pointName},${circleName})`);
    const normal = curveNormal(model, circleName);
    if (normal) {
      model.addResidual(joinVars(p.varIndices, center.varIndices, normal), (l) => {
        const [q, ctr, n] = chunk(l, dim, 3);
        return [offRim(q, ctr, unitDuals(n))];
      }, `oncircle(${pointName},${circleName})|plane`);
    }
  });
}

/**
 * Two circles/arcs share a center.
 *
 * Defined in terms of `coincident`, and *one* relation all the same: the inner
 * call's blocks join this entry rather than registering separately, so `del`
 * on the concentricity takes exactly what the concentricity added. (It also
 * stops the inner call journalling itself, which used to make a reopened file
 * carry the coincidence twice.)
 */
export function concentric(model: Model, c1: string, c2: string): string {
  // A circle, an arc or an ellipse: anything with a centre (docs/plans/
  // sketch-shapes.md). The ellipse's is a point like a circle's, so this is
  // the same coincidence.
  const centre = (n: string) => model.oriented(n).center;
  centre(c1);
  centre(c2);
  return model.relation("concentric", [c1, c2], () => {
    coincident(model, centre(c1), centre(c2));
  });
}

/**
 * Two circles/arcs have the same radius — or two ellipses (an elliptical arc
 * either) the same semi-axes: what holds the second piece of an elliptical arc
 * a trim cut out of the middle to the first (docs/plans/trim-everything.md),
 * as it holds an arc's. The major is a distance minus a distance and the minor
 * a variable minus a variable, neither a square; two that share their centre
 * and major end share their major already, and only the minor is said.
 */
export function equalRadius(model: Model, c1: string, c2: string): string {
  if (isConic(model, c1) || isConic(model, c2)) {
    const [a, b] = [ellipseOf(model, c1), ellipseOf(model, c2)];
    return model.relation("equalRadius", [c1, c2], () => {
      const label = `eqrad(${c1},${c2})`;
      model.addResidual(() => [ellipseOf(model, c1).minorVar, ellipseOf(model, c2).minorVar], (l) => [l[0].sub(l[1])], label);
      if (a.center === b.center && a.major === b.major) return;
      const dim = model.dim;
      const ends = (n: string) => { const e = ellipseOf(model, n); return [...model.point(e.center).varIndices, ...model.point(e.major).varIndices]; };
      model.addResidual(() => [...ends(c1), ...ends(c2)], (l) => {
        const [p, q, r, s] = chunk(l, dim, 4);
        return [norm(vecSub(q, p)).sub(norm(vecSub(s, r)))];
      }, `${label}|major`);
    });
  }
  return model.relation("equalRadius", [c1, c2], () => {
    const a = model.circular(c1), b = model.circular(c2);
    model.addResidual([a.radiusVar, b.radiusVar], (l) => [l[0].sub(l[1])], `eqrad(${c1},${c2})`);
  });
}

/**
 * **Coradial**: two circles or arcs on one circle — the same centre and the
 * same radius (SolidWorks' Coradial; docs/plans/relations-complete.md). What
 * an arc split by a trim wants, and what `conc` plus `eq` say as two glyphs
 * and two deletions, said as one.
 *
 * The centre is `coincident`'s blocks, nested as `concentric` nests it; the
 * radius a difference of two variables. In 3D one circle is also one plane:
 * the two unit normals parallel — their wedge, as `par` says it — without
 * which two rings of one radius about one centre could cross like a
 * gyroscope's. Every row linear in what it reads, none a square; in 2D the
 * plane block is not emitted, there being one plane.
 */
export function coradial(model: Model, c1: string, c2: string): string {
  if (c1 === c2) throw new Error(`coradial needs two circles: ${c1} twice is one`);
  const a = model.circular(c1), b = model.circular(c2);
  return model.relation("coradial", [c1, c2], () => {
    coincident(model, a.center, b.center);
    model.addResidual([a.radiusVar, b.radiusVar], (l) => [l[0].sub(l[1])], `corad(${c1},${c2})`);
    const na = curveNormal(model, c1), nb = curveNormal(model, c2);
    if (na && nb) {
      model.addResidual(joinVars(na, nb), (l) => wedge(unitDuals(l.slice(0, 3)), unitDuals(l.slice(3, 6))), `corad(${c1},${c2})|plane`);
    }
  });
}

/**
 * Tangency: a line touches a circle, or two circles touch.
 *
 * **A line and a circle** (either order): the perpendicular distance from the
 * center to the infinite line equals the radius. That distance is the wedge
 * norm over the direction length — |(ctr-a) ^ u| / |u| — which is smooth here
 * because a tangent line never passes *through* the center (the wedge only
 * vanishes when the distance is 0, and the radius is positive).
 *
 * **Two circles** (or arcs, or one of each — `model.circular` reads both): the
 * distance between the centres is the sum of the radii when they touch from
 * outside, the difference when one is inside the other. Which of the two is
 * part of what was meant, so it is part of the relation — `side`, `"outside"`
 * or `"inside"` — and when it is left out it is read off the drawing as it
 * stands, whichever the two are nearer, and **journalled as read**: a file
 * replays the side that was chosen, not a fresh guess at a moment the values
 * may not yet be what they were. Both are distances minus distances, linear in
 * the radii and never a square; the difference is taken whole (|r₁ − r₂|), so
 * "inside" does not need to know which circle is the bigger, and is only
 * unsmooth where the two radii are equal — concentric equal circles, where an
 * inside tangency has no meaning to be smooth about.
 *
 * **In 3D a tangent line lies in the circle's plane.** It touches the rim at
 * one point and runs along the rim's own direction there, both of which are in
 * the plane — so a 3D `tangent` adds a second block holding both of the line's
 * ends on the plane through the centre square to the circle's own normal
 * (declared, as for `onCircle`, so a free circle turns with its tangents — a
 * fillet's arc follows its corner this way and needs no plane given). Without it the distance block alone would
 * describe a line tangent to a *sphere*, free to swing round the centre. **Two
 * tangent circles likewise share a plane**: the second's centre on the first's
 * plane, and their normals parallel (the wedge of the two unit normals, as
 * `par` says it) — without which two touching circles could be any two rings
 * that meet at a point, crossed like a gyroscope's. In 2D the plane block is
 * trivially zero and is not emitted; the 2D relation is the one block it always
 * was. The line is still read lazily, so the plane block follows an edge a
 * fillet re-points.
 */
export function tangent(model: Model, a: string, b: string, side?: string | null, end2?: string | null): string {
  const kind = (n: string) => model.entities.get(n)?.kind;
  // At a spline's end (docs/plans/spline.md, relations/spline.ts): the third
  // argument is then which end, and a fourth the second spline's.
  if (isPathCurve(kind(a)) || isPathCurve(kind(b))) return tangentSpline(model, a, b, side, end2);
  if (end2 != null) throw new Error("tan takes a fourth argument only between two splines — the second one's end");
  if (isConic(model, a) || isConic(model, b)) return tangentEllipse(model, a, b, side);
  const isCurve = (n: string) => kind(n) === "circle" || kind(n) === "arc";
  if (isCurve(a) && isCurve(b)) return tangentCircles(model, a, b, side);
  if (side != null) throw new Error(`tan takes a side ("outside" or "inside") only between two circles — ${a} and ${b} are not both`);
  // The line first or second, as typed: `tan("c1", "l1")` is the same relation,
  // journalled as it was called.
  const [lineName, circleName] = kind(a) === "line" || !isCurve(a) ? [a, b] : [b, a];
  return model.relation("tangent", [a, b], () => {
    const c = model.circular(circleName);
    const center = model.point(c.center);
    const dim = model.dim;
    // **Where the line touches the arc**, read at every evaluation (the line
    // can be re-pointed under it): an end of the arc that is one of the
    // line's ends — or one held on the line by an `on` relation, which is how
    // a fillet that keeps its corner lays its tangent point on the line it set
    // aside (docs/plans/fillets-one-thing.md). Null for a line that shares no
    // point with the arc.
    const touch = (): string | null => {
      if (kind(circleName) !== "arc") return null;
      const arc = model.arc(circleName), refs = model.line(lineName).refs;
      const own = [arc.start, arc.end].find((e) => refs.includes(e));
      if (own !== undefined) return own;
      for (const r of model.relations.values()) {
        if (r.op === "pointOnLine" && r.args[1] === lineName && (r.args[0] === arc.start || r.args[0] === arc.end)) return r.args[0] as string;
      }
      return null;
    };
    const vars = () => [...lineVars(model, lineName)(), ...center.varIndices, c.radiusVar, ...model.point(touch() ?? c.center).varIndices];
    model.addResidual(vars, (l) => {
      const [p, q, ctr] = chunk(l, dim, 3);
      const u = vecSub(q, p);
      // **At a touching point, the join**: the radius to that point square to
      // the line, (end − centre) · (q − p) = 0 — a smooth join, Onshape's
      // tangent arc. The distance form below is a *double* root there (the
      // line touches the circle where the arc's own end already holds it to
      // the rim), so its gradient vanishes at its own root: the solve crept to
      // within √tolerance of the join and the rank analysis read the joint
      // as free — and, for an end held on the line rather than the line's
      // own, read the `on` as redundant (measured: `r9` redundant on a
      // sketch-mode profile's fillet). This one crosses zero cleanly. Either
      // way the arc is tangent to the line; which side it leaves on is kept
      // by the seed. As `perp`: the turn that would square the two unit
      // directions, times the longer of the line and the radius as the solve
      // began. The raw product is r·|u|·cos, which a smaller arc or a shorter
      // line lowers (docs/plans/review-solver.md).
      const at = touch();
      if (at !== null) {
        const floor = model.lengthFloor();
        const ends = lineVars(model, lineName)();
        const k = rowLength(lengthBefore(model, ends), lengthBefore(model, [...center.varIndices, ...model.point(at).varIndices]));
        const radius = vecSub(l.slice(3 * dim + 1, 4 * dim + 1), ctr);
        return [fadeUnder(turnToSquare(unit(radius, floor), unit(u, floor)).mul(k), floor, radius, u)];
      }
      return [wedgeNorm(vecSub(ctr, p), u).div(norm(u)).sub(l[3 * dim])];
    }, `tan(${a},${b})`, [lineName]);
    const normal = curveNormal(model, circleName);
    if (normal) {
      model.addResidual(joinVars(lineVars(model, lineName), center.varIndices, normal), (l) => {
        const [p, q, ctr, raw] = chunk(l, dim, 4);
        const n = unitDuals(raw);
        return [offRim(p, ctr, n), offRim(q, ctr, n)];
      }, `tan(${a},${b})|plane`);
    }
  });
}

/** The sides two circles can touch on. */
const SIDES = ["outside", "inside"] as const;

function tangentCircles(model: Model, a: string, b: string, given?: string | null): string {
  if (a === b) throw new Error(`tan needs two circles: ${a} twice is one`);
  const ca = model.circular(a), cb = model.circular(b);
  let side = given;
  if (side == null) {
    // Read off the drawing: whichever way of touching it is nearer now.
    const d = Math.hypot(...model.coords(ca.center).map((v, i) => v - model.coords(cb.center)[i]));
    const ra = model.radius(a), rb = model.radius(b);
    side = Math.abs(d - (ra + rb)) <= Math.abs(d - Math.abs(ra - rb)) ? "outside" : "inside";
  }
  if (!(SIDES as readonly string[]).includes(side)) {
    throw new Error(`tan's side between two circles is "outside" or "inside", not ${JSON.stringify(side)}`);
  }
  const inside = side === "inside";
  return model.relation("tangent", [a, b, side], () => {
    const pa = model.point(ca.center), pb = model.point(cb.center);
    const dim = model.dim;
    // The end two arcs share, read at every evaluation — or null.
    const joint = (): string | null => {
      if (dim > 3) return null;
      const ea = model.entities.get(a), eb = model.entities.get(b);
      if (ea?.kind !== "arc" || eb?.kind !== "arc") return null;
      return [ea.start, ea.end].find((n) => n === eb.start || n === eb.end) ?? null;
    };
    const normalA = curveNormal(model, a);
    const vars = () => {
      const s = joint();
      return [...pa.varIndices, ...pb.varIndices, ca.radiusVar, cb.radiusVar,
        ...model.point(s ?? ca.center).varIndices, ...(normalA ? normalA() : [])];
    };
    model.addResidual(vars, (l) => {
      const [p, q] = chunk(l, dim, 2);
      const ra = l[2 * dim], rb = l[2 * dim + 1];
      // **At a shared end, the join**: the two centres and the end in one line
      // — in 2D their wedge, in 3D its component along the first arc's normal
      // (the |plane block below puts both in one plane). The distance form is
      // a double root there, for `tan(line, arc)`'s reason: with the end
      // already on both rims, |p − q| = ra ± rb is the triangle inequality's
      // boundary, and its gradient vanishes at its own root. `side` is then
      // whichever way the arcs were drawn, held by the seed.
      if (joint() !== null) {
        const s = l.slice(2 * dim + 2, 3 * dim + 2);
        // As `par`: the turn between the radius to the joint and the line of
        // centres, each at unit length, times the longer of them as the
        // solve began. Raw, it is a product with the first arc's radius, and
        // a smaller arc lowers it.
        const floor = model.lengthFloor();
        const scale = rowLength(
          lengthBefore(model, [...pa.varIndices, ...model.point(joint()!).varIndices]),
          lengthBefore(model, [...pa.varIndices, ...pb.varIndices]),
        );
        const [ru, rv] = [vecSub(s, p), vecSub(q, p)];
        const u = unit(ru, floor), v = unit(rv, floor);
        if (dim === 2) return [fadeUnder(turnToParallel(u, v)[0].mul(scale), floor, ru, rv)];
        const n = unitDuals(l.slice(3 * dim + 2, 3 * dim + 5));
        const x = [u[1].mul(v[2]).sub(u[2].mul(v[1])), u[2].mul(v[0]).sub(u[0].mul(v[2])), u[0].mul(v[1]).sub(u[1].mul(v[0]))];
        return [fadeUnder(dot(n, x).mul(turnFactor(x, dot(u, v))).mul(scale), floor, ru, rv)];
      }
      const d = norm(vecSub(p, q));
      return [inside ? d.sub(ra.sub(rb).abs()) : d.sub(ra.add(rb))];
    }, `tan(${a},${b})`);
    const na = curveNormal(model, a), nb = curveNormal(model, b);
    if (na && nb) {
      model.addResidual(joinVars(pa.varIndices, pb.varIndices, na, nb), (l) => {
        const [p, q, rawA, rawB] = chunk(l, dim, 4);
        const ua = unitDuals(rawA), ub = unitDuals(rawB);
        return [offRim(q, p, ua), ...wedge(ua, ub)];
      }, `tan(${a},${b})|plane`);
    }
  });
}

// --- ellipses ---------------------------------------------------------------
//
// The first curve that is not a circle (docs/plans/sketch-shapes.md; see
// `EllipseEntity`). Its centre and major end are points and its minor
// semi-axis a variable, so every relation below reads them as a circle's
// relations read a centre and a radius, and none of them needs the minor
// *direction*: in the ellipse's own frame a point's coordinate along the major
// axis is `(q − c)·û`, and its distance off that axis comes from `|q − c|²`
// less the square of that — `dot` all the way, so each relation holds in 2D
// and 3D alike. In 3D each also says what a circle's says of its rim's plane,
// against the ellipse's straightened normal (`ellipseAxes`).

/** The ellipse's centre, major end, minor variable and — in 3D — normal, as one lazy list. */
function ellipseVars(model: Model, name: string): { vars: () => number[]; dim: number; normal: boolean } {
  ellipseOf(model, name); // fail now, not at the first solve
  const normal = curveNormal(model, name);
  return {
    vars: () => {
      const e = ellipseOf(model, name);
      return [...model.point(e.center).varIndices, ...model.point(e.major).varIndices, e.minorVar, ...(normal ? normal() : [])];
    },
    dim: model.dim,
    normal: normal !== null,
  };
}

/** Splits `ellipseVars`' Duals: centre, major end, minor, raw normal (or null). */
function ellipseParts(l: Dual[], dim: number, normal: boolean): { c: Dual[]; m: Dual[]; b: Dual; raw: Dual[] | null } {
  return { c: l.slice(0, dim), m: l.slice(dim, 2 * dim), b: l[2 * dim], raw: normal ? l.slice(2 * dim + 1, 2 * dim + 4) : null };
}

/**
 * A point lies on an ellipse.
 *
 * In the ellipse's frame the point is at `x` along the major axis and `y` off
 * it, and it is on the ellipse when `(x/a)² + (y/b)² = 1`. That implicit form
 * is not a square of anything, but its value is a pure number whatever the
 * drawing's size, and its gradient shrinks with the ellipse; so the residual
 * is the **distance-like** form instead: squash the major axis by `b/a`, which
 * turns the ellipse into the circle of radius `b`, and ask what `onCircle`
 * asks — `√((x·b/a)² + y²) − b`. A length, exactly the circle's residual when
 * `a = b`, and its gradient on the curve is `(x·b/a², y)/b`, never zero (the
 * suite checks it at a root). `y²` is `|q − c|² − x²` — the distance off the
 * major axis, by `dot` — so the form is the same in any dimension; in 3D a
 * second block holds the point in the ellipse's plane, as a circle's does.
 */
export function onEllipse(model: Model, pointName: string, ellipseName: string): string {
  return model.relation("onEllipse", [pointName, ellipseName], () => {
    const p = model.point(pointName);
    const ev = ellipseVars(model, ellipseName);
    const dim = model.dim;
    model.addResidual(joinVars(p.varIndices, ev.vars), (l) => {
      const q = l.slice(0, dim);
      const { c, m, b, raw } = ellipseParts(l.slice(dim), dim, ev.normal);
      const { u, a } = ellipseAxes(c, m, raw);
      const r = vecSub(q, c);
      const x = dot(r, u);
      // |r|² − x²(1 − b²/a²): the squashed point's distance from the centre, squared.
      const squashed = dot(r, r).sub(x.mul(x).mul(Dual.constant(1).sub(b.mul(b).div(a.mul(a)))));
      return [squashed.sqrt().sub(b)];
    }, `onellipse(${pointName},${ellipseName})`);
    if (ev.normal) {
      model.addResidual(joinVars(p.varIndices, ev.vars), (l) => {
        const q = l.slice(0, dim);
        const { c, m, raw } = ellipseParts(l.slice(dim), dim, true);
        return [offRim(q, c, ellipseAxes(c, m, raw).n!)];
      }, `onellipse(${pointName},${ellipseName})|plane`);
    }
  });
}

/**
 * A line touches an ellipse — either order, `tan("l1", "el1")` or
 * `tan("el1", "l1")`, journalled as typed.
 *
 * The ellipse's **support** in the direction of the line's normal is
 * `√(a² sin²θ + b² cos²θ)`, θ the angle between the line and the major axis,
 * and the line touches when its distance from the centre is that: the
 * discriminant of the line meeting the ellipse, said as a distance minus a
 * distance — `|(c − p) ∧ ŵ| − √(a² − (a² − b²) cos²θ)` — so it is the circle's
 * tangency exactly when `a = b`, a length, and not a square: neither the
 * discriminant nor anything else here is squared to make it vanish. Unsigned,
 * like a circle's: a line touches from either side. `cos θ` is `û·ŵ`, so the
 * form is `dot` throughout and holds in 3D, where a second block keeps the
 * line in the ellipse's plane, as a tangent circle's does.
 *
 * `tan` between an ellipse and a circle, or two ellipses, is **out of scope**
 * (sketch-shapes.md): a quartic with no closed form this relation could be a
 * distance of. Refused by name.
 */
function tangentEllipse(model: Model, a: string, b: string, side?: string | null): string {
  const kind = (n: string) => model.entities.get(n)?.kind;
  const [lineName, ellipseName] = isConic(model, a) ? [b, a] : [a, b];
  if (kind(lineName) !== "line") {
    throw new Error(`tan takes an ellipse with a line — "${lineName}" is ${kind(lineName) ? `a ${kind(lineName)}` : "not there"}; `
      + "an ellipse tangent to a circle or another ellipse is not supported");
  }
  if (side != null) throw new Error(`tan takes a side only between two circles — ${a} and ${b} are a line and an ellipse`);
  return model.relation("tangent", [a, b], () => {
    const ev = ellipseVars(model, ellipseName);
    const dim = model.dim;
    model.addResidual(joinVars(lineVars(model, lineName), ev.vars), (l) => {
      const [p, q] = chunk(l, dim, 2);
      const { c, m, b: minor, raw } = ellipseParts(l.slice(2 * dim), dim, ev.normal);
      const { u, a: major } = ellipseAxes(c, m, raw);
      const w = vecSub(q, p);
      const len = norm(w);
      const cos = dot(u, w).div(len);
      const support = major.mul(major).sub(major.mul(major).sub(minor.mul(minor)).mul(cos.mul(cos))).sqrt();
      return [wedgeNorm(vecSub(c, p), w).div(len).sub(support)];
    }, `tan(${a},${b})`, [lineName]);
    if (ev.normal) {
      model.addResidual(joinVars(lineVars(model, lineName), ev.vars), (l) => {
        const [p, q] = chunk(l, dim, 2);
        const { c, m, raw } = ellipseParts(l.slice(2 * dim), dim, true);
        const n = ellipseAxes(c, m, raw).n!;
        return [offRim(p, c, n), offRim(q, c, n)];
      }, `tan(${a},${b})|plane`);
    }
  });
}

/**
 * An ellipse's major semi-axis — the distance from its centre to its major
 * end — pinned to a number: a **dimension** (`d`-named, `set`-able), the
 * ellipse's `rad`. A distance minus a number, as `dist` is.
 */
export function majorAxis(model: Model, ellipseName: string, target: number): string {
  if (typeof target !== "number" || !(target > 0)) throw new Error(`major takes a positive semi-axis, got ${JSON.stringify(target)}`);
  return model.relation("majorAxis", [ellipseName, target], () => {
    const e = ellipseOf(model, ellipseName);
    const c = model.point(e.center), m = model.point(e.major);
    model.addResidual([...c.varIndices, ...m.varIndices], (l) => {
      const [p, q] = chunk(l, model.dim, 2);
      return [norm(vecSub(q, p)).sub(target)];
    }, `major(${ellipseName})`);
  });
}

/** An ellipse's minor semi-axis pinned to a number: a dimension, its variable minus the number, as `rad` is. */
export function minorAxis(model: Model, ellipseName: string, target: number): string {
  if (typeof target !== "number" || !(target > 0)) throw new Error(`minor takes a positive semi-axis, got ${JSON.stringify(target)}`);
  return model.relation("minorAxis", [ellipseName, target], () => {
    const e = ellipseOf(model, ellipseName);
    model.addResidual([e.minorVar], (l) => [l[0].sub(target)], `minor(${ellipseName})`);
  });
}

// --- symmetry --------------------------------------------------------------

/**
 * Two points are mirror images across a line: their midpoint lies on the
 * line, and the segment joining them is perpendicular to it. Those two
 * conditions together are the mirror in 2D — and in 3D they are exactly a
 * half-turn about the line, which is the same relation one dimension up,
 * so this stays generic rather than being marked 2D-only.
 */
export function symmetric(model: Model, aName: string, bName: string, lineName: string): string {
  // Two lines, circles or arcs (docs/plans/relations-complete.md): the same
  // op, journalled as typed, which replays through this same dispatch.
  const kind = (n: string) => model.entities.get(n)?.kind;
  if (kind(aName) !== "point" || kind(bName) !== "point") return symmetricCurves(model, aName, bName, lineName);
  if (parseAxisRef(lineName)) return symmetricAxis(model, aName, bName, lineName);
  return model.relation("symmetric", [aName, bName, lineName], () => {
    const a = model.point(aName), b = model.point(bName);
    const dim = model.dim;
    const varIndices = joinVars(a.varIndices, b.varIndices, lineVars(model, lineName));

    // Both rows against the mirror line's **unit** direction, so each is a
    // length — how far the pair's middle is off the line, how far apart the
    // two are along it — and neither is lowered by a shorter mirror line
    // (docs/plans/review-solver.md: raw, `sym` of two free points left a
    // 60-long mirror line 37 long). The join `q − p` is left as it is: two
    // points on the line mirror each other with no join at all.
    model.addResidual(varIndices, (l) => {
      const [p, q, s, e] = chunk(l, dim, 4);
      const mid = p.map((pi, i) => pi.add(q[i]).div(2));
      return wedge(vecSub(mid, s), unit(vecSub(e, s), model.lengthFloor()));
    }, `sym(${aName},${bName},${lineName})|mid`, [lineName]);

    model.addResidual(varIndices, (l) => {
      const [p, q, s, e] = chunk(l, dim, 4);
      return [dot(vecSub(q, p), unit(vecSub(e, s), model.lengthFloor()))];
    }, `sym(${aName},${bName},${lineName})|perp`, [lineName]);
  });
}

/**
 * `sym(a, b, "f1.y")`: mirror images across a **frame's axis** — the located
 * line through the frame's origin along that axis, which is what "mirror about
 * the y axis" means (docs/plans/sketch-edit.md: mirror takes the frame's axes
 * by name, as `par` takes them). The same two blocks as the line form, the
 * axis read as a datum (`frameBasis`): never pushed, so the drawing moves to
 * the mirror and the frame stays put.
 *
 * This is the one place an axis reference is read as a *located* line. The
 * direction relations read `"f1.x"` as a heading; `on` still refuses it (a
 * point on an axis is `fix`'s to say, in the frame's coordinates). A mirror
 * needs a place as well as a heading, and a frame's axis has one — its
 * origin — so `sym` takes it. Yours to overrule (TODO.md).
 */
function symmetricAxis(model: Model, aName: string, bName: string, ref: string): string {
  const axis = parseAxisRef(ref)!;
  model.requireAxis(axis.axis, ref);
  const basis = frameBasis(model, axis.frame);
  return model.relation("symmetric", [aName, bName, ref], () => {
    const a = model.point(aName), b = model.point(bName);
    const dim = model.dim;
    const along = () => {
      const f = basis();
      const u = axis.axis === "x" ? f.ux : axis.axis === "y" ? f.uy : f.uz!;
      return { o: f.origin.map((c) => Dual.constant(c)), u: u.map((c) => Dual.constant(c)) };
    };
    const vars = [...a.varIndices, ...b.varIndices];
    model.addResidual(vars, (l) => {
      const [p, q] = chunk(l, dim, 2);
      const { o, u } = along();
      const mid = p.map((pi, i) => pi.add(q[i]).div(2));
      return wedge(vecSub(mid, o), u);
    }, `sym(${aName},${bName},${ref})|mid`);
    model.addResidual(vars, (l) => {
      const [p, q] = chunk(l, dim, 2);
      return [dot(vecSub(q, p), along().u)];
    }, `sym(${aName},${bName},${ref})|perp`);
  });
}

/**
 * The line a mirror is about, as its own variables and a reader of them: a
 * line's two ends, read lazily so the mirror follows an edge a fillet
 * re-points; or a frame's axis — the located line through the frame's origin
 * along it, read as a datum (`frameBasis`, never pushed), `symmetricAxis`'s
 * reading. `at` hands back a point on it and its **unit** direction: every
 * row read against it is then a length, and none is lowered by a shorter
 * mirror line (docs/plans/review-solver.md).
 */
function mirrorLine(model: Model, ref: string): { vars: () => number[]; width: number; at: (own: Dual[]) => { s: Dual[]; u: Dual[] } } {
  const dim = model.dim;
  const axis = parseAxisRef(ref);
  if (!axis) {
    if (model.entities.get(ref)?.kind !== "line") throw new Error(`sym mirrors about a line or a frame's axis — "${ref}" is neither`);
    return {
      vars: lineVars(model, ref), width: 2 * dim,
      at: (own) => ({ s: own.slice(0, dim), u: unit(vecSub(own.slice(dim, 2 * dim), own.slice(0, dim)), model.lengthFloor()) }),
    };
  }
  model.requireAxis(axis.axis, ref);
  const basis = frameBasis(model, axis.frame);
  return {
    vars: () => [],
    width: 0,
    at: () => {
      const f = basis();
      const u = axis.axis === "x" ? f.ux : axis.axis === "y" ? f.uy : f.uz!;
      return { s: f.origin.map((c) => Dual.constant(c)), u: u.map((c) => Dual.constant(c)) };
    },
  };
}

/**
 * `d` mirrored in a line along `u`: 2(d·û)û − d. In 2D the reflection; in 3D
 * the half-turn about the line, which is what `sym` has always meant there
 * (see `symmetric`) — so it turns a direction in the plane through the line
 * the way the 2D mirror does, and one square to that plane round to its
 * opposite.
 */
function mirrored(d: Dual[], u: Dual[]): Dual[] {
  const k = dot(d, u).mul(2).div(dot(u, u));
  return d.map((di, i) => u[i].mul(k).sub(di));
}

/** The two blocks of a mirrored pair of points, `p` and `q`, about the line `s + t·u`: their middle on it, their join square to it. */
function mirrorPair(p: Dual[], q: Dual[], s: Dual[], u: Dual[]): { mid: Dual[]; perp: Dual } {
  const mid = p.map((pi, i) => pi.add(q[i]).div(2));
  return { mid: wedge(vecSub(mid, s), u), perp: dot(vecSub(q, p), u) };
}

/**
 * `sym(l1, l2, line)`, `sym(c1, c2, line)`, `sym(a1, a2, line)`: two **lines,
 * circles or arcs** mirrored about a line or a frame's axis
 * (docs/plans/relations-complete.md) — SolidWorks' and Onshape's Symmetric on
 * anything but two points. Dimension-generic as the point form is: in 3D the
 * mirror is the half-turn about the line.
 *
 * - **Two lines** — four rows in 2D, a segment's freedoms: their middles
 *   mirrored (the point form's two blocks), their directions mirrored
 *   (`wedge` of one's unit direction against the other's mirror, as `par`
 *   reads two directions) and their lengths equal. Said of the *segment*, not its ends,
 *   so it needs no pairing of one line's ends with the other's: either way
 *   round satisfies it, and a line drawn the other way is not refused or
 *   flipped.
 * - **Two circles** — the centres mirrored and the radii equal; in 3D the
 *   two in one plane (their unit normals parallel, as `coradial` says it).
 *   That is the mirror's own answer when the line lies in the circles'
 *   plane, as a sketch's does; a half-turn about a line out of it, which
 *   would tip the second circle over, is not what Symmetric means on a
 *   sketch, and is not offered.
 * - **Two arcs** — the circles', and each end square across the line from
 *   the other arc's matching end: the start of one with the **end** of the
 *   other, because a mirror turns an arc's direction round (in 3D, the same
 *   when the two normals point one way, as two arcs drawn on one plane do;
 *   start with start when they point opposite ways, read when the relation is
 *   made). One row per end, `(q − p)·u`, not the point form's two: the ends
 *   are on their rims already (`arcends`, which every tool-made arc has), and
 *   the row that would put them there again would be redundant.
 *
 * Lines and circles both lazy where they can be: a line or the mirror line
 * read through `lineVars`. No residual is a square.
 */
function symmetricCurves(model: Model, aName: string, bName: string, ref: string): string {
  const kind = (n: string) => model.entities.get(n)?.kind;
  const [ka, kb] = [kind(aName), kind(bName)];
  const circular = (k: string | undefined) => k === "circle" || k === "arc";
  const fits = (ka === "line" && kb === "line") || (circular(ka) && circular(kb) && (ka === kb || ka === "circle" || kb === "circle"));
  if (!fits) {
    throw new Error(`sym takes two points, two lines, two circles or two arcs — "${aName}" is ${ka ? `a ${ka}` : "not there"} and "${bName}" ${kb ? `a ${kb}` : "is not there"}`);
  }
  if (aName === bName) throw new Error(`sym needs two: ${aName} twice is one`);
  const axis = mirrorLine(model, ref);
  const dim = model.dim;
  const tag = `sym(${aName},${bName},${ref})`;
  // The mirror line is read for where it lies and which way it runs, never
  // for how long it is: every block says so (`Model.addResidual`'s `turns`).
  const mirror = linesOf(model, [ref]);
  if (ka === "line") {
    return model.relation("symmetric", [aName, bName, ref], () => {
      const vars = joinVars(lineVars(model, aName), lineVars(model, bName), axis.vars);
      const parts = (l: Dual[]) => {
        const [a1, b1, a2, b2] = chunk(l, dim, 4);
        const { s, u } = axis.at(l.slice(4 * dim));
        return { a1, b1, a2, b2, s, u };
      };
      model.addResidual(vars, (l) => {
        const { a1, b1, a2, b2, s, u } = parts(l);
        const m1 = a1.map((v, i) => v.add(b1[i]).div(2)), m2 = a2.map((v, i) => v.add(b2[i]).div(2));
        const { mid, perp } = mirrorPair(m1, m2, s, u);
        return [...mid, perp];
      }, `${tag}|mid`, mirror);
      model.addResidual(vars, (l) => {
        const { a1, b1, a2, b2, u } = parts(l);
        // As `par`: the turn between one's unit direction and the other's
        // mirror, times the longer line as the solve began.
        const floor = model.lengthFloor();
        const k = rowLength(lengthBefore(model, lineVars(model, aName)()), lengthBefore(model, lineVars(model, bName)()));
        const [d1, d2] = [vecSub(b1, a1), vecSub(b2, a2)];
        return turnToParallel(unit(d2, floor), mirrored(unit(d1, floor), u)).map((r) => fadeUnder(r.mul(k), floor, d1, d2));
      }, `${tag}|dir`, [...mirror, aName, bName]);
      model.addResidual(vars, (l) => {
        const { a1, b1, a2, b2 } = parts(l);
        return [norm(vecSub(b2, a2)).sub(norm(vecSub(b1, a1)))];
      }, `${tag}|len`);
    });
  }
  const ca = model.circular(aName), cb = model.circular(bName);
  const na = curveNormal(model, aName), nb = curveNormal(model, bName);
  // Which end of the second arc is the mirror of the first's start: its end,
  // unless (3D) the two were drawn with opposite normals.
  const arcs = ka === "arc" && kb === "arc";
  let crossed = true;
  if (arcs && dim === 3) {
    const [ea, eb] = [model.entities.get(aName), model.entities.get(bName)];
    if (ea?.kind === "arc" && eb?.kind === "arc" && ea.normal && eb.normal) {
      const [u, v] = [ea.normal.map((i) => model.problem.getVar(i)), eb.normal.map((i) => model.problem.getVar(i))];
      crossed = u.reduce((acc, x, i) => acc + x * v[i], 0) >= 0;
    }
  }
  return model.relation("symmetric", [aName, bName, ref], () => {
    const centres = joinVars(model.point(ca.center).varIndices, model.point(cb.center).varIndices, axis.vars);
    model.addResidual(centres, (l) => {
      const [p, q] = chunk(l, dim, 2);
      const { s, u } = axis.at(l.slice(2 * dim));
      const { mid, perp } = mirrorPair(p, q, s, u);
      return [...mid, perp];
    }, `${tag}|centre`, mirror);
    model.addResidual([ca.radiusVar, cb.radiusVar], (l) => [l[1].sub(l[0])], `${tag}|radius`);
    if (na && nb) {
      // One plane: the normals parallel — `coradial`'s block. The mirror of a
      // normal is its opposite whenever the line lies in the circle's plane,
      // which a sketch's mirror line does; said with the mirror itself
      // (2(n·û)û − n) the block read the line's direction as well, and the
      // rank analysis counted it taking a third freedom where it should take
      // two (measured: 6 against coradial's 5, on a tilted sketch plane).
      model.addResidual(joinVars(na, nb), (l) => wedge(unitDuals(l.slice(0, 3)), unitDuals(l.slice(3, 6))), `${tag}|plane`);
    }
    if (!arcs) return;
    const ends = () => {
      const a = model.arc(aName), b = model.arc(bName);
      return crossed ? [[a.start, b.end], [a.end, b.start]] : [[a.start, b.start], [a.end, b.end]];
    };
    for (const [k, which] of [[0, "start"], [1, "end"]] as const) {
      model.addResidual(() => {
        const [p, q] = ends()[k];
        return [...model.point(p).varIndices, ...model.point(q).varIndices, ...axis.vars()];
      }, (l) => {
        const [p, q] = chunk(l, dim, 2);
        return [dot(vecSub(q, p), axis.at(l.slice(2 * dim)).u)];
      }, `${tag}|${which}`, mirror);
    }
  });
}

// --- arcs ------------------------------------------------------------------

/**
 * What makes an arc's endpoints *its* endpoints: both lie on its circle.
 * Not applied by Model.addArc for the same reason a Line implies no relation
 * of its own — the model holds structure, relations hold equations — so a
 * tool that creates an arc calls this straight after.
 */
export function arcEndpoints(model: Model, arcName: string): string {
  return model.relation("arcEndpoints", [arcName], () => {
    const a = model.arc(arcName);
    onCircle(model, a.start, arcName);
    onCircle(model, a.end, arcName);
  });
}
