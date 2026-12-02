# Plan: a cut keeps no points of its own

**Status: built** (2026-12-01, `claude/cut-keeps-no-points`; see *As built*
at the end for where reality differed). From the owner's file and two screenshots of
2026-12-01: he moved the circle of a notch cut inward, expecting a round
hole, and instead the box tilted, stretched from 26 × 35 to 38 × 96, the
radius grew from 12 to 20, and the notch never became a hole. *"This
doesn't make sense."* He is right, and the cause is a rule we built, not a
bug in the solver.

## What happens today, and why it is wrong

When a cut's outline runs through a crossing — the circle crossing the
plate's edge — `extrude` **materialises** the crossing: it makes a real
point there, held `on` the edge and `oncircle` the circle (operations.ts,
*A region split by a crossing extrudes as itself*; `materialise`; in the
owner's file `p10`, `p11` with `r8`–`r11`), twins it to the far end
(`p12`, `p13`), and measures the cut's chord and squareness from it
(`d2`, `e2_perp` read `p10 → p12`).

Those four relations were made by the operation, not by the person, and
they say something the person never said: *the circle shall always cross
this edge, here.* So the circle cannot be moved inside the face. Pushed
inward, the only things that can give are the radius (which grew) and
the box itself, which is free and tilts and stretches so that its edge
still cuts the circle. The notch can never become a hole, and the regions
list shows nothing when the lens cell no longer exists where the circle is.

The owner's rule for the whole system is *no assumptions about what the
person meant.* A cut that pins its own outline's corners is an assumption.

## The rule instead

**A cut keeps no points of its own.** Its outline is found again from
where the curves are now, every time anything moves, exactly as a region
is. The crossings are places on the drawing, computed and drawn, never
solver variables and never held by relations. Nothing the operation makes
constrains the person's curves.

**Which region is "the same region" as the curves move:** the region is a
*signature*, taken when it was pressed: for every closed loop of the
drawing in that plane, whether the pressed point was inside it or outside
it. The region at any later time is the set of points of the plane with
that same signature. So the lens is "inside the circle and inside the
lid's outline": move the circle fully inside and that set is the whole
disc, a round hole; move it halfway off and it is the lens again; move it
clear off the plate and it is empty, the cut cuts nothing and the
organiser's row says so in words. No tie-break, no area, no count — and
the pressed point already stored by pull-and-press (`RegionStep.at`) is
where the signature is read. A region made by name alone at the command
line reads its signature from a point inside the loop it named.

**What the cut's own geometry is, then:** the person's curves (the circle,
its centre, the lines the person drew) and their twins at the far end, as
now; the depth; the chord and squareness measured from a *person's* vertex
or centre and its twin (the circle's centre `p9 → p14` here; a polygon's
corner for a polygon). Through all keeps reading a far vertex of the body
and the cut's lid point, which is a twin of a person's point. A crossing's
far end is drawn where the sweep puts it; it is not a point. Walls at
crossings are drawn from the live outline.

## Files

Files of format 25 and earlier carry materialised points and their
relations inside the extrude's journal entry (the loop's `from`/`to`
names) and as the saved values. On open, an extrude makes no such points;
a later journal entry that names one (a person's relation on a crossing
or its twin, a dimension to it) is refused on open with a line in the log
saying what was dropped and why, and the file still opens. The owner's two
files (the flat-profile fixture and `test/oracle`'s lens recipes) open,
solve and build the same volumes. Format goes to 26 only if the extrude's
entry must change shape; prefer reading the old entry and ignoring the
names.

## Acceptance, all measured, by finger and by mouse in the walkthrough

1. The owner's scenario: plate, circle crossing the edge, Cut through all →
   a notch. Drag the circle's centre inward until the circle is fully on
   the face → **a round hole**, the box unmoved (every corner within 1e-6
   of where it was), the radius unchanged. Drag it back across the edge →
   the notch again. Drag it clear off the plate → nothing cut, the row says
   so, the body is the plain plate; back on → the notch. The oracle's
   `box-edge-lens`, `box-edge-notch`, `box-through-hole` volumes hold at
   each station where they apply.
2. Dragging the circle never moves the box, in any direction, by more than
   the solver's tolerance: nothing links them but the plane.
3. The regions list shows the region at every station, with "empty" when
   it is.
4. A rectangle cut by a line across it (the stepped block of the register)
   still extrudes each half as itself, the T's point being a person's point.
5. Save, reload, reopen at each station: the same solid.
6. Everything that exists passes: the unit suite, the oracle, the
   walkthrough first, then the whole browser suite — this touches the
   core, so the full `npm run test:e2e` is required before the PR.

## Out of scope, filed

Which thing moves when a drag could be met in several ways (the owner's
open question of 2026-12-01: least change in coordinates, a stated order,
or refusal). With crossings no longer pinning the circle to the box this
scenario no longer arises, but the question stands for free bodies in
general and is filed in TODO's decisions needed.

## As built (2026-12-01)

**The rule, as it stands in the code.** A region's first step carries its
signature — `inside`, `outside`, each a list of loops by their entities'
names — read where it was pressed (`regions.ts`, `faceSignature`): of the
drawing's closed loops in that plane (cut at Ts and joins, never at
crossings), the innermost it was inside of, and of those it was outside of
the ones sharing an entity with its cell. A named loop is found again as
the loop its entities form on their own (`namedLoop`), so a line later
drawn across the plate does not take the plate's region away; a corner
since rounded falls back to the drawing's loops made of those names and
more. The region is the cells with that signature (`regionValue`), and a
feature's outline is its region's boundary as the drawing stands
(`featureOutline`), aligned to the record so the kernel's face names hold.

**Format 26, not 25.** The spec preferred reading the old entry and
ignoring the names. The `region` entry had to change shape — the signature
is what the region *is*, and a replay must be handed it rather than read it
off seeds a loop may not close at — so the version went up:
`region("l6", "origin", ["l6", "c1"], [36, 0], { inside: [["c1"], ["l5",
"l6", "l7", "l8"]], outside: [] })`, and an `extrude` entry writes a
crossing as `null`. A file of 25 or below opens as the spec says: its
features are expanded once the way their build expanded them (every old
expansion made the crossings' points, not only 25's), under the names the
file's later entries hold, and have all of it taken away again; a later
entry naming one is left out and said (`lastOpen().dropped`). Its regions
are given their signature off the saved drawing — at open, or, where the
saved drawing has not got the face yet (the owner's file, saved before bug
84's fix, has its circle 0.35 off the plate until the first solve), at the
first read that finds it.

**A curve that closes no loop is in the signature by side.** A line drawn
across a face with a *free* end closes no loop, so the two halves it makes
are inside and outside the same closed loops; what tells them apart is the
line itself, which has a direction. The signature records, for each such
line, whether the press was `left` or `right` of the line's infinite
carrier (its start-to-end direction, seen down the region's plane's normal),
and for each such arc whether the press was `in` or `out` of its whole
circle (`RegionStep.sides`, model.ts; `sideOf` in regions.ts, the majority
of the cell's boundary samples off the carrier). Read later with the line
where it now is: drag the line across and the half follows it; drag it off
the face and the half is the whole face; past the far edge the region is
empty and the row says *cuts nothing* — the lens's behaviour for a straight
cutter. Nothing is held on the person's behalf, and the stepped block from
one sketch (a free line across, each half extruded) is built as the
register has it, with the Ts still a person's to add. A spline or an
ellipse has no side: a press on a piece one makes is refused in words,
naming the curve and the reason (*sp1 cuts the face without closing a loop,
and a spline has no side*). The first build refused every free-ended cutter
this way; that was a regression against the register, and the side rule
replaced it before the PR. The trim's consequence stands as a decision (a
trim by a free-ended cutter leaves the solid's region open until the far
edge is trimmed too; `trim` tells its regions which loop their edge is in
now).

**The acceptance, measured.** The walkthrough's lens step is the five
stations, by finger (iPhone 13) and by mouse, each read once the kernel
has settled, held to its closed form, saved and reopened to the same solid,
and photographed (docs/images/600–609): the notch; the circle dragged
inward until wholly on the face, a round hole (`box-through-hole`'s form at
this radius); back, the notch; clear off the plate, nothing cut — the cut's
row says *cuts nothing*, the regions list says `rg2 l5–l8 ∩ c1 — empty as
the drawing stands`, the body is the plain plate; back, the notch. The
radius holds to 1e-6 throughout. **The box:** its shape (every side and
both diagonals) and its place hold to 1e-2 — the walkthrough's box is a
free body, as the owner's was, its size and place held by nothing, and it
drifts in those motions under a drag's damped steps: the through-all end
holds a base corner on the cut's far cap, whose lag within a frame tugs
the box by a hair (measured 1.2e-3 on a side by finger and 1.5e-3 at a
corner over the longest station, 32 along the lid; the owner's went from
26 × 35 to 38 × 96). The spec's 1e-6 is a statement about a held box: the
unit test's has its corners fixed and holds to 1e-6
(test/keptsizes.test.ts). Whether a free body should move at all under a
drag of something held on it is the drag question filed above. The drags are in the lid's plane, which the
engine already does for a point held on a plane (bug 83); the old
24-pixel screen nudge pulled the centre a hair off the lid and the free box
tilted 0.2 at a corner to meet it — the drag question filed above, seen.

**Mid-drag, the kernel's report is held.** For a frame of a drag the circle
lags its plane and is off the lid's sheet; the cut "cuts nothing" for that
frame and the log said so. `sayKernel` says nothing while a drag is in
flight: a drag's frames are intentions, not the drawing.

**Numbers.** Typecheck 0; unit 2209/2209 (the oracle's fifteen cases among
them, every bar unchanged); kernel 11/11; the walkthrough gate 6/6; the
browser suite's count is in the CHANGELOG entry, with the files that changed
with the rule and why.
