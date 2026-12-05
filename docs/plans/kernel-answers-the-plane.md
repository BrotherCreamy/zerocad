# Plan: the kernel answers the plane

**Status: built** (2026-12-05, `claude/kernel-answers-the-plane`; see *As
built* at the end). The owner, 2026-12-04, on the side-of-line
test that samples a cell's boundary: *"you need to find GENERAL SOLUTIONS to
these problems. Surely the brep kernel or whatever other toolkits you are
using have these abilities built in. why are you reinventing the wheel?"*
and *"this is like trying to write an inverse jacobian solver for a robotic
arm by hand using arithmetic."* He is right.

## What we hand-wrote, and what the kernel already does

| Ours, today | Lines | The kernel's own (SM_API, `.solids-cache/usd-brep/source/SM_API/inc`) |
|---|---|---|
| `src/loops.ts`: walk curves into loops, find crossings, split members into portions, the cells a plane is cut into | 1952 | `SmApiCreatePlanarFaces`: coplanar curves in, the faces they bound out (`SmApiTrimmedSurfaces.h`); `SmApiFaceGetBoundaryLoops` for each face's loops |
| `src/regions.ts`: a cell's signature (inside/outside each loop, side of each line) by sampling a cell's boundary; which cells a signature picks out | 1181 | `SmApiFaceInternalPoint` (a point strictly inside a face), `SmApiFaceClassifyUV` (is a point in a face), curve classification of a point against a curve |
| `src/intersect.ts`: line–line, line–circle, circle–circle by formula | 228 | `SmApiIntersectCurves` (any two curves, exact, tolerance 1e-3 model units, overlaps reported) |
| `regionArea`, the organiser's areas | | `SmApiFaceComputeArea` |
| `src/arcgeom.ts`, `src/curveplane.ts`: arc points, frames | 527 | kept: these are our own entities' definitions, not geometry questions |

Why it is so: the drawing and its regions were written before the solid
kernel was in the project, and when the kernel came it was put in a Worker
for solids alone. Nobody went back. Every later fix (crossings
materialised, then un-materialised; signatures; side tests) added to the
hand-written pile instead of asking the kernel.

## The rule

**A geometry question is the kernel's to answer.** Where two curves cross,
what faces a plane's curves bound, whether a point is inside a face, a
face's area: asked of SMLib, never computed here. Our code keeps what is
ours: the names of things, which curve is which member, the signature that
says which face a region is (that is bookkeeping over the kernel's faces,
not geometry), relations, the journal.

## What to build, in order, measuring each

1. **Glue exports** (`scripts/solids/glue.cpp`, `exports.txt`,
   `src/solids/smlib.ts`, `SolidKernel`), each a thin pass-through as
   `sm_mass` was: `sm_planar_faces(curves…) → a sheet body of faces with
   their loops as (curve id, portion) lists`, `sm_face_contains(face, point)`,
   `sm_face_point_inside(face)`, `sm_intersect_curves(a, b)`,
   `sm_face_area(face)`. Curves are our lines, arcs, circles, ellipses and
   splines as the glue already builds them for profiles (`_sm_profile_*`).
   Measure each call on the walkthrough's drawing (a plate, a circle, a
   line) and on a drawing with a hundred curves: the times go in the PR.
   `npm run build:solids` relinks from the warm cache in about a minute.
2. **Where the kernel runs for the plane.** The solids go through a Worker
   because a boolean can take hundreds of milliseconds. The plane's
   questions are asked synchronously, every frame, by the renderer, picking
   and the organiser. Decide by the measurement in step 1: if a plane's
   faces for a hundred curves come back in a few milliseconds, instantiate
   the kernel module **in the page** as well (the unit tests already run it
   in-process; `smlibFactory`) and ask it directly, cached per model revision
   as `regions.ts` caches today; if not, ask the Worker and show the last
   answer until the new one arrives, as bodies already do. Say which and
   why with the numbers; memory of a second instance measured too.
3. **`findLoops` becomes the kernel's faces.** `Loop`, cells, crossings,
   portions are read off `sm_planar_faces`' answer and carry our names.
   The region's signature is computed by classifying each face's interior
   point (`sm_face_point_inside`) against each closed loop's face and each
   line's half-plane — the kernel's classification, no sampling, no
   majority. `sideOf` and `samplesOf` go. `intersect.ts` goes, or shrinks to
   a call. Nothing in `src/` computes an intersection or a point-in-polygon
   by hand afterwards: a source test greps for the old function names.
4. **Everything that read the old loops keeps reading the same shape of
   answer**: solids.ts, faces.ts, picking, the organiser, regiontranslation,
   the tools. The unit suite, the oracle (the fifteen cases' volumes are the
   proof the faces are the same faces), the walkthrough and the full browser
   suite must all pass unchanged in expectation, with every test change
   listed with its reason.
5. **Delete what is replaced.** Lines removed is a number for the PR. A
   function kept "just in case" is a bug.

## Not this package

The solver's own geometry (relations' residuals, `dot`, `wedge`) is the
solver's, exact by automatic differentiation, and stays. The renderer's
projection and hidden-line work stays (it is drawing, not modelling).
Replacing the Rust least-squares kernel is not on the table.

## As built (2026-12-05)

**The one call the spec named cannot do it, and the kernel has the general
route anyway.** `SmApiCreatePlanarFaces` takes closed, head-to-tail chains
that do not cross, with every curve end meeting exactly one other (its own
documentation, and `SmSurface::CreatePlaneWith3DCurves` under it): a plate
with a line across it is refused at the three-way corners, a crossing
outright. `SmApiTrimProjectParallel` imprints a curve only where it runs
right across a face ("curves whose end point projects to the interior of a
face is bad news" — SMLib's words). What SMLib does have is its topological
editing layer: `SmBrep::MakeVertexLoop` places a lone vertex in a face,
`SmBrep::MakeEdgeInFace` adds an edge between two vertices, finds the sector
the edge leaves each vertex by (`SmFace::FindVertexSector`), splits the face
when both ends lie on one loop and keeps every loop and hole. That is the
arrangement. `scripts/solids/glue.cpp` wraps it as a *plane*: one square face
(`sm_plane_begin`), pieces added as edges (`sm_plane_edge`), the faces read
back with their loops (`sm_plane_faces`). Beside it: the curve intersector
(`sm_profile_intersect`, over `GlobalCurveIntersect` with the tolerance as an
argument, since the API's own fixes it at 1e-3), nearest point, box and
evaluation on a loaded curve, and one face per closed chain
(`sm_loop_face`, `SmApiCreatePlanarFaces` where it does fit) with
classification (`SmFace::Point3DClassify`), area and an interior point.
`src/solids/plane.ts` is the numbers-only adapter; `PlaneKernel.cells` is
the whole arrangement call.

**What was measured on the way, and what it decided.**

| Question | Measured | Decided |
|---|---|---|
| Edge order for `MakeEdgeInFace` | 600 random orders over four graphs: every one closed once the sector test was *validated*; unvalidated, a third failed where a vertex had two faces (the kernel took the first face's single sector on trust) | pieces in BFS order (a spanning tree, then the closers), sector validated; a piece no sector takes (a fillet's arc tangent to its line at the vertex: the sector has no angle) is placed by classifying its middle |
| Per-piece cost | 13–25 µs on a small sheet; 60–360 µs with `Point3DClassify` per piece on a sheet of a hundred faces | no global classification per piece; one plane per connected piece of the drawing |
| Reading faces back | 0.7 ms per face with `SmApiFaceComputeArea` at 1e-9 and a surface normal per face; 0.02 ms per face as topology only | topology only; area, interior point and classification asked lazily, per loop |
| Area accuracy | at 1e-9 a circle's area is 4.5e-9 off; 1e-12 gives 1e-11 (8 ms per curved face; a polygon's is exact in 60 µs); 1e-13 fails | `AREA_ACCURACY = 1e-12`, read on first use; tolerances scale by a loop's `extent`, never its area |
| Interior point on a split face | fails (the face keeps the sheet's whole UV domain; the search scans it and misses) | the face's domain drawn in to its own trims first; a cell's point comes with the faces |
| Tolerance | the kernel's topology holds points 1e-5 apart to be one; the intersector merges roots within what it is asked | the drawing is handed over scaled to 100 units across; meetings within `MEET` = 1e-5 of the drawing are a touch; the intersector asked at a thousandth of that, exact duplicates (a closed curve's seam, reported from both ends) merged |
| In the page or the Worker | the walkthrough's drawing (plate, circle, line): cells 2–4 ms, closed loops 1.4–3 ms (hand-written: 0.7 / 0.3); a hundred curves as 25 rectangles: 7–10 ms (2.3); as 100 rectangles: 21–28 ms (5); a plate with 96 holes: 69 ms (1.4) — one sheet per connected piece, and 96 of them | **in the page**: the answer must be current for the click and the frame, every unit test asks synchronously, and the Worker's stale-answer route would change every caller's contract; the cost is a few milliseconds at the walkthrough's scale and tens on a drawing of a hundred separate loops, where the hand-written code was faster. The module is 4.4 MB of wasm and 34 MB of linear memory a second time (`heapReserved`); kernel heap in use after a hundred-loop drawing: 1–7 MB, freed when the drawing changes |
| Where the new code is slower | a drawing of many separate loops: a plane per connected piece (~0.4 ms each) and cross-piece containment by classification | left as is, filed in TODO with the two cuts available (share crossing-free pieces between cells and closed loops; classify against the arrangement's own face instead of one built per loop) |

**What is ours, and what the kernel's.** Ours: which entity is which curve
and which way it runs (`Layout`: a line from its first point, an arc from
its start by angle, a conic by eccentric anomaly, a B-spline by its own
parameter), the vertices the relations make (joins by `coin`, Ts by `on`,
`oncircle`, `mid`), the names (`l1×l5`, `#2`, the prime), the graph's bridges
and connected pieces (a spur bounds nothing), the members as runs of parts,
the listing order, the planes a 3D drawing's curves lie in. The kernel's:
where two curves meet, the cells the pieces bound, which face a tangent
piece's middle lies in, whether a point is inside a loop's face, a point
inside a face, a face's area.

**Three decisions the kernel could not take, taken here and yours to overrule:**

1. **Two curves lying along each other** (the intersector reports an
   overlap). In separate connected pieces of the drawing (a revolved
   square's twin landing along a plate's edge, joined to it nowhere) nothing
   is cut and the two loops simply overlap, as before. In one connected piece
   (two lines of a stepped block sharing a corner, one running on past the
   other) the kernel refuses two edges in one place, so the stretch they
   share is the earlier curve's and the later is cut where it parts from
   the earlier — at the class of whichever curve's end lies there, else at a
   vertex of its own. A loop that turns at such a vertex runs between points
   nothing holds there, and operations.ts refuses to build a feature on it
   by its existing rule ("a part of an edge runs between its own points, or
   points held on it").
2. **A cell is inside a closed loop** when a point inside it is, *and* every
   vertex of it is inside or on the loop (`withinLoop`). One point cannot
   tell a loop wholly inside another from one lying partly over it along a
   shared edge, which is the one way two pieces that cross nowhere can
   overlap; the old code's majority of boundary samples saw it by accident.
   The same test gives containment between connected pieces (`parent`).
3. **A tangency at a vertex** — a fillet's arc meeting the line it rounds
   off where the line continues — has no sector to test; the piece's middle
   is classified instead (`Point3DClassify`, the kernel's). A closed curve
   is handed over as two half pieces between a seam vertex and one half-way
   round (the kernel refuses an arc of a full turn), and a run of its parts
   reads as the whole entity.

**A self-crossing closed loop** (a bow-tie) in `closedLoops` is still one
loop of four whole lines, as the old walk gave it (the closed loops are not
cut at a crossing), but the kernel makes no one face of a chain that
crosses itself (`SmApiCreatePlanarFaces` fails, 1001). Its inside is then
the faces of its own arrangement — the members cut where the kernel finds
them crossing, as the edges of one plane, every face but the outside
(`lobeFaces`, `PlaneKernel.cellsKept`, a `LoopFace` of several faces).
A point is inside it when inside any lobe; its `area` is the lobes' sum
(450 for the test's bow-tie; the old shoelace gave the lobes' difference,
0). Nothing tested or drawn depends on the number; filed.

**Tests changed, one line each.** `test/loops.test.ts`: a strict `equal` on
a rectangle's area became `close` — the area is the kernel's integral, exact
to its last few bits, not a sum. `test/intersect.test.ts`: the three closed
forms are gone, so each case calls `intersect` with the same curves; "the
parallel test is scale-free" runs at 1, 10 and 1e4 pixels instead of 1e-3,
1 and 1e4 — the kernel's tolerance is a twentieth of a pixel
(`TANGENT_EPS`), so segments a thousandth of a pixel long lie within it and
are no case a screen can show. A source test now greps `src/` for the old
functions' names.

**Lines.** `src/loops.ts` 1952 → 1910, `src/regions.ts` 1181 → 1139,
`src/intersect.ts` 228 → 141 (the closed forms, the face walk, the winding
and distance tests, the sampled sides gone; the kernel plumbing, the
layouts and the decisions above in their place); `src/solids/plane.ts`
+357, `scripts/solids/glue.cpp` +388. Against the base, 19 files, +1955
−1224.

**The page and the tests.** The module is loaded in the page at start-up
(`main.ts` awaits `ensurePlaneKernel(planeModule)` before the autosave is
read, since a saved drawing's regions are read off it) and ships in the
PWA (`solids/module.js`) and the single file (as text). `npm test` preloads
it (`--import ./test/solids/preload.ts`); a test file run alone needs the
same flag, and `planeKernel()` says so. Without a kernel build the suite
stops at the preload: the drawing's regions are the kernel's to find, so
nothing above loops.ts can be tested without it — "the app still runs
without the solid kernel" is no longer true of regions and features, only
of lines and points.
