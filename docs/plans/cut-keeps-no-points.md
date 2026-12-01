# Plan: a cut keeps no points of its own

**Status: spec** (2026-12-01). From the owner's file and two screenshots of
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
