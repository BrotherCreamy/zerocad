// The kernel's answers about a plane (docs/plans/kernel-answers-the-plane.md):
// where two curves meet, what faces a set of curve pieces bound, whether a
// point is inside a face, a face's area and a point inside it. The same SMLib
// module the solids run through, asked directly rather than through the
// Worker, because every question here is asked synchronously — by a click,
// by the renderer, by a unit test — and must be answered before the frame
// goes on. The module is loaded once (`ensurePlaneKernel`) and the one
// instance is reached by `planeKernel()`.
//
// Numbers only, as everything under src/solids/: a curve is a kernel.ts
// `Member` in the plane's own coordinates, a vertex is an id and a point, a
// face is a handle. Nothing here knows a point entity, a name or a model.
//
// **The plane's own work is the kernel's.** A set of pieces is turned into
// faces by the kernel's Euler operators (glue.cpp, `sm_plane_edge`): each
// piece is an edge added between two vertices, and the kernel finds the
// sector it leaves each vertex by, splits the face it crosses and keeps every
// loop. Nothing here orders edges round a vertex, walks a face, counts a
// winding or sums an area; the caller chooses which pieces to hand over and
// in what order (every piece after a part's first with a vertex already
// placed — measured over six hundred random orders, every one closed), and
// reads the faces back.

import { KernelError, type Member, type V2 } from "./kernel.ts";
import { addMember, type SmModule } from "./smlib.ts";

/** Where two curves meet: at a point, or along an overlap (reported by where it starts and ends). */
export interface Meeting {
  kind: "point" | "overlap";
  /** The parameter on each curve, in the kernel's own parameterisation of it. */
  t: [number, number];
  at: V2;
  /** An overlap's end, on each curve. */
  end?: [number, number];
}

/** One edge of a plane's drawing: a loaded curve, whole, from vertex `v0` at its start to `v1` at its end. */
export interface Piece {
  curve: number;
  v0: number;
  v1: number;
  at0: V2;
  at1: V2;
}

/** One use of a piece by a face's loop: which piece, run forward or back, and the vertex it starts from (-1 for the sheet's own corner). */
export interface PieceUse {
  piece: number;
  forward: boolean;
  from: number;
}

/** A face the kernel found: its loops, the outer one first, each listed counter-clockwise about the plane's +z. */
export interface CellFace {
  /** The sheet's own face, round everything — the outside, which bounds no cell. */
  outside: boolean;
  /** A point strictly inside the face, where the kernel has one to give. */
  interior: V2 | null;
  loops: { outer: boolean; uses: PieceUse[] }[];
}

/** Two curves meeting once whose tangents there agree to this sine touch; they do not cross. */
const TANGENT_SINE = 1e-6;

const dist = (a: V2, b: V2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** 0 outside, 1 inside, 2 on an edge, 3 on a vertex. */
export type Where = 0 | 1 | 2 | 3;

/**
 * The curves last loaded into the kernel's profile, asked about by index.
 * Valid until the next `load` or `face` call replaces the profile: the
 * profile is one, so every question about a set of curves is asked before
 * another set is loaded.
 */
export class Loaded {
  private k: PlaneKernel;
  readonly count: number;

  constructor(k: PlaneKernel, count: number) {
    this.k = k;
    this.count = count;
  }

  /** Where curves `i` and `j` meet, two points within `tol` of each other being one. Empty where they do not. */
  intersect(i: number, j: number, tol: number): Meeting[] {
    const cap = 7 * 64;
    return this.k.doubles(cap, (p, v) => {
      const n = this.k.m._sm_profile_intersect(i, j, tol, p, cap);
      if (n < 0) throw new KernelError("intersect", -n - 1);
      const d = v();
      const out: Meeting[] = [];
      for (let s = 0; s < n; s++) {
        const o = s * 7;
        const m: Meeting = { kind: d[o] === 1 ? "overlap" : "point", t: [d[o + 1], d[o + 2]], at: [d[o + 3], d[o + 4]] };
        if (m.kind === "overlap") m.end = [d[o + 5], d[o + 6]];
        out.push(m);
      }
      return out;
    });
  }

  /**
   * **Where curves `i` and `j` cross** — meet and pass through each other —
   * read off their meetings: the kernel is asked to a thousandth of `meet`,
   * so every root it has is a root of its own; a closed curve's seam, which
   * it reports from both its ends, is one point; two roots within `meet` of
   * each other are the curves barely crossing, which is a touch and not a
   * crossing (both are dropped); and a root alone whose tangents agree to a
   * millionth is a tangency. `overlaps`: where the curves lie along each
   * other, each as the parameters on both where the shared stretch starts and
   * ends — curves that overlap cross nowhere a crossing could be named.
   */
  crossings(i: number, j: number, meet: number): { points: V2[]; t: [number, number][]; overlaps: { from: [number, number]; to: [number, number] }[] } {
    const tight = meet * 1e-3;
    const meetings = this.intersect(i, j, tight);
    const overlaps = meetings.filter((m) => m.kind === "overlap").map((m) => ({ from: m.t, to: m.end! }));
    if (overlaps.length) return { points: [], t: [], overlaps };
    const distinct: Meeting[] = [];
    for (const m of meetings) if (!distinct.some((d) => dist(d.at, m.at) <= tight)) distinct.push(m);
    const points: V2[] = [], t: [number, number][] = [];
    for (const m of distinct) {
      if (distinct.some((d) => d !== m && dist(d.at, m.at) <= meet)) continue;
      if (distinct.length === 1) {
        const [ta, tb] = [this.at(i, m.t[0]).tangent, this.at(j, m.t[1]).tangent];
        if (Math.abs(ta[0] * tb[1] - ta[1] * tb[0]) <= TANGENT_SINE * Math.hypot(...ta) * Math.hypot(...tb)) continue;
      }
      points.push(m.at);
      t.push(m.t);
    }
    return { points, t, overlaps: [] };
  }

  /** The parameter of curve `i`'s point nearest `p`, and how far `p` is from it. */
  nearest(i: number, p: V2): { t: number; d: number } {
    return this.k.doubles(2, (ptr, v) => {
      const st = this.k.m._sm_profile_nearest(i, p[0], p[1], ptr);
      if (st !== 0) throw new KernelError("nearest", st);
      const d = v();
      return { t: d[0], d: d[1] };
    });
  }

  /** Curve `i`'s parameter range. */
  interval(i: number): [number, number] {
    return this.k.doubles(2, (ptr, v) => {
      if (this.k.m._sm_profile_interval(i, ptr) !== 0) throw new KernelError("interval", i);
      const d = v();
      return [d[0], d[1]];
    });
  }

  /** Curve `i` at parameter `t`: the point and the tangent there. */
  at(i: number, t: number): { p: V2; tangent: V2 } {
    return this.k.doubles(6, (ptr, v) => {
      if (this.k.m._sm_profile_at(i, t, ptr) !== 0) throw new KernelError("evaluate", i);
      const d = v();
      return { p: [d[0], d[1]], tangent: [d[3], d[4]] };
    });
  }

  /** The box round curve `i`: its lower and upper corners. */
  box(i: number): [V2, V2] {
    return this.k.doubles(4, (ptr, v) => {
      if (this.k.m._sm_profile_box(i, ptr) !== 0) throw new KernelError("box", i);
      const d = v();
      return [[d[0], d[1]], [d[2], d[3]]];
    });
  }

  /**
   * **The faces the pieces bound.** A sheet of one square face `half` either
   * side of the origin, the pieces added as edges in the order given, and the
   * kernel's faces read back. Every piece's curve is one of the loaded curves,
   * whole, and runs from `v0` at the curve's start to `v1` at its end; a
   * closed curve has `v0 === v1`. A piece the kernel cannot place is a
   * refusal with its code: -7 no face round its first vertex takes it (it
   * runs along an edge already there, or out of the sheet), -9 its first
   * vertex, with neither placed yet, lies on an edge or vertex already there.
   */
  cells(pieces: readonly Piece[], half: number): CellFace[] {
    return this.arrange(pieces, half, false).faces;
  }

  /**
   * The same, with the kernel's brep kept as a `LoopFace` of every face but
   * the outside: the inside of a closed chain that crosses itself, which is
   * no one face (`PlaneKernel.face` refuses it) but is the faces its own
   * arrangement bounds. To be `free`d.
   */
  cellsKept(pieces: readonly Piece[], half: number): { faces: CellFace[]; face: LoopFace } {
    const { faces, brep } = this.arrange(pieces, half, true);
    return { faces, face: { brep, faces: faces.flatMap((f, i) => (f.outside ? [] : [i])) } };
  }

  private arrange(pieces: readonly Piece[], half: number, keep: boolean): { faces: CellFace[]; brep: number } {
    const m = this.k.m;
    const h = m._sm_plane_begin(half);
    if (h < 0) throw new KernelError("plane", -h - 1);
    let brep = -1;
    try {
      pieces.forEach((p, tag) => {
        const c = m._sm_plane_edge(h, tag, p.curve, p.v0, p.at0[0], p.at0[1], p.v1, p.at1[0], p.at1[1]);
        if (c !== 0) throw new KernelError(`plane edge ${tag}`, c);
      });
      const n = m._sm_plane_faces(h);
      if (n < 0) throw new KernelError("plane faces", -n);
      const d = new Float64Array(m.HEAPF64.buffer, m._sm_plane_data(), n).slice();
      let at = 0;
      const next = () => d[at++];
      const faces: CellFace[] = [];
      const nf = next();
      for (let i = 0; i < nf; i++) {
        const outside = next() === 1;
        const [ix, iy] = [next(), next()];
        const interior: V2 | null = Number.isFinite(ix) && Number.isFinite(iy) ? [ix, iy] : null;
        const loops: CellFace["loops"] = [];
        const nl = next();
        for (let k = 0; k < nl; k++) {
          const outer = next() === 1;
          const nu = next();
          const uses: PieceUse[] = [];
          for (let j = 0; j < nu; j++) uses.push({ piece: next(), forward: next() === 1, from: next() });
          loops.push({ outer, uses });
        }
        faces.push({ outside, interior, loops });
      }
      if (keep) brep = m._sm_plane_keep(h);
      return { faces, brep };
    } finally {
      if (brep < 0) m._sm_plane_end(h);
    }
  }
}

/** The kernel's face(s) a loop bounds: a brep and the indices of its faces that are the loop's inside — one, or a lobe each for a chain that crosses itself. */
export interface LoopFace {
  brep: number;
  faces: number[];
}

export class PlaneKernel {
  readonly m: SmModule;

  constructor(m: SmModule) {
    this.m = m;
    if (!m._sm_init()) throw new Error("SMLib: no context");
  }

  /** Run `f` with a scratch block of `n` doubles; returns what `f` returns. */
  doubles<T>(n: number, f: (ptr: number, view: () => Float64Array) => T): T {
    const p = this.m._malloc(n * 8);
    try {
      return f(p, () => this.m.HEAPF64.subarray(p >> 3, (p >> 3) + n));
    } finally {
      this.m._free(p);
    }
  }

  /** Loads `members` as the kernel's profile, replacing what was there; the questions are then asked of `Loaded`. */
  load(members: readonly Member[]): Loaded {
    this.m._sm_profile_clear();
    members.forEach((c, i) => {
      const r = addMember(this.m, c);
      if (r < 0) throw new KernelError(`curve ${i} (${c.kind})`, -r - 1);
    });
    return new Loaded(this, members.length);
  }

  /**
   * **A face bounded by one closed chain of curves**, head to tail in either
   * direction (the kernel's `SmApiCreatePlanarFaces`): a handle, to be
   * `free`d. The chain must close and not cross itself — a loop of the
   * drawing, which is cut wherever it would.
   */
  face(members: readonly Member[]): LoopFace {
    this.load(members);
    const h = this.m._sm_loop_face();
    if (h < 0) throw new KernelError("loop face", -h - 1);
    return { brep: h, faces: [0] };
  }

  /** Where `p` lies against the face: inside any of its faces, else on an edge or a vertex of one, else outside. */
  contains(face: LoopFace, p: V2): Where {
    let best: Where = 0;
    for (const i of face.faces) {
      const w = this.m._sm_face_classify(face.brep, i, p[0], p[1], 0);
      if (w < 0) throw new KernelError("classify", face.brep);
      if (w === 1) return 1;
      if (w !== 0) best = w as Where;
    }
    return best;
  }

  /** The face's area, to a relative accuracy of `accuracy` — the sum over its faces. */
  area(face: LoopFace, accuracy: number): number {
    let sum = 0;
    for (const i of face.faces) {
      const a = this.m._sm_face_area(face.brep, i, accuracy);
      if (!Number.isFinite(a)) throw new KernelError("area", face.brep);
      sum += a;
    }
    return sum;
  }

  /** A point strictly inside the face — its first, where it is several. */
  interior(face: LoopFace): V2 {
    return this.doubles(3, (ptr, v) => {
      if (this.m._sm_face_interior(face.brep, face.faces[0] ?? 0, ptr) !== 0) throw new KernelError("interior point", face.brep);
      const d = v();
      return [d[0], d[1]];
    });
  }

  free(face: LoopFace): void {
    this.m._sm_delete(face.brep);
  }

  /** Bytes the kernel's allocator has handed out and not had back. */
  heapInUse(): number { return this.m._sm_heap_in_use(); }
  /** Bytes of linear memory the module holds — what never shrinks. */
  heapReserved(): number { return this.m.HEAPU8.buffer.byteLength; }
}

// ---- the one instance ----------------------------------------------------------

let instance: PlaneKernel | null = null;
let loading: Promise<PlaneKernel> | null = null;

/**
 * Loads the kernel for the plane's questions, once: `load` hands over the
 * module (the page's and the tests' ways of finding it differ — solidshost.ts
 * and test/solids/load.ts). Later calls return the same instance.
 */
export function ensurePlaneKernel(load: () => Promise<SmModule>): Promise<PlaneKernel> {
  if (instance) return Promise.resolve(instance);
  loading ??= load().then((m) => (instance = new PlaneKernel(m)));
  return loading;
}

/** Whether `ensurePlaneKernel` has finished. */
export function planeKernelLoaded(): boolean {
  return instance !== null;
}

/**
 * The kernel, loaded. Throws when it is not: the plane's questions are
 * synchronous, so whoever asks them awaits `ensurePlaneKernel` first — the
 * page at start-up (main.ts), the unit tests by the preload `npm test` runs.
 */
export function planeKernel(): PlaneKernel {
  if (!instance) {
    throw new Error("the solid kernel is not loaded, and the drawing's regions are its to find — await ensurePlaneKernel first "
      + "(npm test preloads it; a test run on its own needs --import ./test/solids/preload.ts)");
  }
  return instance;
}
