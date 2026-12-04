# Plan: the kernel answers the plane

**Status: spec** (2026-12-04). The owner, 2026-12-04, on the side-of-line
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
