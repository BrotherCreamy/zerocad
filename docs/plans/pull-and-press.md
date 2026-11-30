# Plan: a pull keeps what nothing constrains, and a press is remembered

**Status: built** (2026-11-30, `claude/pull-and-press`; see *As built* at
the end for where reality differed). Two things the owner decided on
2026-11-30, both the same principle: *the person's own act decides, not a
heuristic.*

## 1. A circle's radius under a drag of its centre

The owner: *"based on constraints. if there are no other constraints on the
circle, the radius should stay the same."*

Today (TODO, walkthrough-gate's *Left*): dragging the centre of a circle
whose radius nothing dimensions, with two crossing points held `on` it and
`on` the plate's edge, takes the radius from 18 to 20.6 over a 7-unit nudge.
The frame shares the centre's motion between the radius and the crossing
points, and `keptSizes` (src/model.ts) keeps every line's length a direction
row reads but **no radius**.

The change: a circle's or arc's radius is a *kept size* exactly as a line's
length is — pulled back to what it was after the plain solve, released
where a relation changes it (a `rad` dimension, an `eq`, a `tan` that must
grow it, a point held on it that the relations move). Same probe-and-finish
(`keptSizes`' own machinery, docs/plans/solver-cost.md), same `DRIFT`, no new
numbers. The crossing points then slide along the edge and the circle, which
is what a circle of fixed radius moving along an edge does.

Read the register's *a straight move that turns a line stretches it* and
*keptSizes* entries first; the radius joins the list of sizes, it does not
get a list of its own.

Measure: the walkthrough's lens nudge by finger and by mouse — radius 18
before and after to 1e-6, the crossing points still on the edge and on the
circle, the cut still built, release settled exactly. A circle with a `rad`
keeps it anyway; a circle held `tan` to two lines whose angle is changed
grows as it must (the relation wins over the kept size, as for lengths).
Add a unit test in `test/keptsizes.test.ts` (or wherever kept lengths are
tested) and tighten `test/e2e/walkthrough.e2e.ts`'s lens step to assert the
radius; the gate already runs it.

## 2. A region remembers where it was pressed (bug 87)

Bug 87 (TODO, docs/ARCHITECTURE.md, found by the oracle): the region the Cut
tool's press makes on the lens is journalled as `region("l6", "origin",
["l6", "c1"])` — members only — and `faceLoop` (operations.ts), choosing
among the loops by how many of the face's member names they keep, counts a
member split in two portions twice and picks the lid-minus-lens loop (area
5550) over the lens (849). The body is right only because the feature
carries its own loops; `regionAtPoint` says `rg2` everywhere on the plate
but inside the lens, so **a second Cut press anywhere on the plate takes the
lens's region and cuts everything but the lens.** That reaches the app, not
only the command line.

The decision: **a region made by a press remembers the point it was pressed
at**, in the face's own coordinates — the person's act, not an area or a
count. `faceLoop` prefers the loop that holds the point; a region made by
name at the command line with no point keeps today's choice (the owner does
not care about the command line much) but the log says which loop was taken
and that a point would settle it. The file format goes to 25: the region's
face gains the point; a file of 24 or earlier opens with no point and
behaves as today. Format fixtures as `test/persist*.test.ts` keeps them.

Acceptance: the oracle's `box-edge-lens-by-region` passes once the recipe's
press carries its point (the recipe is `cut([36, 0, 10], …)`, which is a
press; the journal it leaves must now carry the point) — so **drop its
`known_failure`** in `expected.json` via `derive.ts`, as the rule says; a
second press on the plate after a lens cut makes a new region of the lid
minus the lens (unit test in `test/regionsops.test.ts`); the owner's file
(test fixture from flat-profile) still opens and builds the same volume
(the oracle's reopened measure already asserts this for its cases).

## Not this package

- Naming a lens at the command line (the owner: not important).
- An area tie-break: rejected, it is a heuristic and two equal cells still tie.

## As built (2026-11-30)

**The radius: the spec's premise did not hold, and the frames do the work.**
The spec said the drift was `keptSizes`' to catch with the same probe and
finish. Measured first (the oracle's lens, its centre pulled six units over
twelve frames as the engine pulls it, then released): the radius goes 18 →
19.02 → 20.18 → 21.46 *in the frames*, and the release's solve moves nothing
(0 iterations) — so a `keptSizes` that compares against the state before
the release sees no drift, and `keptSizes` is not asked of a frame at all
(the register's *a drag's frame is not steered*). Two things were built:

- **`Model.solveFrame` holds every circle's radius** where the frame began
  by a row of a dimension's own weight (`FINISH_WEIGHT`, 1), and where the
  hold was fought — the radius still moved past `DRIFT`, so a relation needs
  it to change — solves the frame again without the holds from where the
  last frame left it, as the collapse rule does. The lens: 18 to 3e-11
  through the frames at 194 kernel iterations against 191 plain, the centre
  under the hand to 9e-9. A circle `tan` to the line under the hand with its
  centre fixed: every frame re-solved (108 iterations against 60), the hand
  exact, the radius 5 → 2 as the tangency needs. A free circle: nothing.
  Rejected, each measured: a weak pull at the hand's weight (0.12) crept —
  470 iterations, the radius 7e-6 off — and lagged the coupled drag by half
  a frame's step (0.127); a tenth of that did not hold at all (20.16; the
  kernel's damping starves weak rows, as solver-cost found). And carrying
  the pre-drag radius into the release's `keptSizes`: exact for the lens,
  but after release the hand is gone and the probe calls free whatever it
  held, so the line a `tan` circle follows would come all the way back —
  the drag undone. The spec's "no new numbers" holds: `FINISH_WEIGHT` and
  `DRIFT` are the only constants read. **Circles only in a frame**: an
  arc's radius is its ends' (`arcends`), which the hand drags, so holding it
  would pay the second solve on every arc drag.
- **`keptSizes` admits radii** — every circle's and arc's the solve moved —
  to its list, same probe and finish, as the spec asked, for every solve
  that is not a frame: a `set` that moves a line crossing a circle, the
  crossings held on both, left the radius 11.39 (10) before and 10 to 1e-11
  now; a `rad` holds as a `dist` does (test/keptsizes.test.ts).

Visible consequence, both hands: the lens moves whole under the finger, the
crossings sliding along the edge, and the release has nothing to pull back;
the walkthrough's lens step asserts the radius before and after to 1e-6 and
the crossings on both to 1e-6.

**The press: the point rides in the plane's coordinates, dropped onto the
face.** `RegionStep.at` is `[u, v]` of the region's frame (`planeAxes`), two
numbers, journalled as the `region` entry's fourth argument. The first
build stored exactly that and still resolved the lens to the plate: the
frame is `origin`, whose plane is z = 0, and the lid is *parallel* to it at
z = 10, so the point rebuilt from `[u, v]` was off the loops' plane and
`insideLoop` refused it. So `faceLoop` drops the point onto each candidate
loop's plane along the shared normal first (the candidates are all parallel
to it) — which also makes the point follow a lid whose depth is later set
deeper (tested: the region is still the lens at z = 20). The limit left in
place: a face that slides *within* its plane away from under its point,
under a frame the face's own points do not make (`origin`), falls back to
the count, where a frame read through the body's points (a sketch plane on
the lid) carries the point with the face. The point is the first step's
only; a later `subtract`, `add` or `intersect` has none and resolves as
before (the region tool's later clicks could carry theirs the same way).

**How the point travels.** `RegionHit.at` → the feature tool's typed call,
as `pressed: [x, y, z]` in its options, only when the call names its face
by its loops (a face one member names needs none) → `peelOptions` →
`pressedOff` moves it onto `Profile.at` so the feature's own entry never
carries it → `onNewRegion` → the region step and its journal entry. The
direct path (a profile through crossings no point marks yet, which the
oracle's `cut(...)` takes) sets `Profile.at` straight from the hit. The
region tool's own press carries it too, and `region(member, frame, face,
at)` takes a world point at the command line, so `region("c1", null, null,
[36, 0, 10])` names the lens that no member alone can — half of the
TODO's *a lens region cannot be named at the command line*. Typed with a
face and no point, the count still decides and the log says which loop was
taken and that a point would settle it, with the call to type.

**The oracle's recipe changed.** `box-edge-lens-by-region` typed the
journal's old spelling, `region("l6", "origin", ["l6", "c1"])`, not the
`cut(...)` the spec remembered; it now types the new spelling with the
point, `region("l6", "origin", ["l6", "c1"], [36, 0, 10])`, which is still
"the Cut tool's press as the journal spells it", and its `known_failure` is
dropped. The point-less spelling is tested as a decision in
test/regionsops.test.ts (today's choice, plus the note), not as an oracle
case.

**Format 25.** A 24 file opens with no point and chooses by the count as
that build did (tested on a 25 file rewritten as 24); the owner's v23 lens
fixture opens to the same volume (test/flatprofile.test.ts, unchanged).

**What the gate found: the finger's lens frames were refused by the kernel —
and the cut's tool now goes past the wall its profile rides.** The first
run of `npm run gate:walkthrough` on the branch was 5/6, the iPhone lens
step red, the mouse's green, twice over. The finger's nudge was read after
every frame (a stepped copy of the test, not committed): the first four of
its twelve steps lie inside `TAP_SLOP`, so the first frame jumps a third of
the way; from the fifth frame on the kernel refused the boolean (`subtract
failed (status 1001)`) and said so until the release, which settled exactly
and built. In those frames the crossings were 1.2–2.2e-6 off the edge `l6`;
the same frames on the branch tip left them 3–9e-7 off, the radius growing
to 20.6, and the kernel never refused — its coincidence window lies between
those two numbers. The frames hit the iteration cap in both builds (the
TODO's *the lens's frames still run to the cap*: the three-point plane is a
datum, read and never pushed, and the free box tilts by 0.3 over 80 under
the drag either way). What the hold changes is where the hand's motion goes:
the radius used to take most of it (one variable, the cheapest in a
least-norm step) and now the free box takes a share (1.8 along the drag)
and the datum lags more. Headless, with the pull exactly in the lid's plane,
the same frames leave the crossings 1e-8 off and nothing is refused;
raising the cap to 240 still leaves the datum's residual at 1e-7, so the cap
is not the lever.

So the fix the TODO had named since bug 85 was built, decided without
asking (say so if you want it otherwise): **`wallMargin`** (solids.ts,
asked for by `kernelSweep(…, { wallMargin: true })`, which only the
kernel's program in bodies.ts asks). For a cut into a body, every straight
member of its profile that is, or is a portion of, an edge of that body as
the cut meets it (the body's earlier sweeps' drawn edges and the lids and
walls they made — not the cut's own profile, not a later feature's) is
pushed outward, away from the profile's inside, by the rule a through cut's
end already uses, `throughPast`: a tenth of the member's length and at
least one unit, so the lens's chord of 29.93 goes 2.99 past the wall. Its
two neighbours are extended to meet it — a line along its own line, an arc
round its own circle (the lens's arc from 56°–304° to 44°–316°, its new ends
on the circle). The kernel lists its members joined end to end by their
endpoints, an arc always counter-clockwise, so the walk round the loop is
found first and the outward side read from its signed area — the first
attempt read the member list as the walk and pushed the owner's tilted
plate's chord inward (the plate 42346 where 40704 is right), caught by
test/flatprofile.test.ts. What the margin takes beyond the drawn edge is
air, so the body is the same body: the oracle holds all fifteen cases to
their bars unchanged, among them `box-edge-lens`, `box-edge-notch`,
`box-edge-lens-by-region` and `cut-that-splits` (whose slot's own sides must
not count as the body's edges — the first attempt pushed them too). No
other reader sees the margin: the insideness the modes ask and the far-side
walk take the profile as drawn, so an interior point is never looked for in
the margin, and nothing drawn or exported changes. Left as drawn: a member
whose neighbour is an ellipse or a spline, one whose shifted line misses
its neighbour's circle, and a revolve's profile riding an edge (no case asks
for it yet).
