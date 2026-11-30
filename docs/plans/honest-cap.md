# Plan: no threshold decides whether a body "has turned"

**Status: investigated, kept as is** (2026-11-30, branch
`claude/honest-cap`; *As investigated* at the end has the tables and the
finding). The owner, asked whether the 0.05 lateral bar for reading a cut's
cap as turned should be absolute or relative: *"the way you ask this
question sounds like either way it will produce a clunky outcome. no
arbitrary decisions please."* He is right. This package set out to remove
the bar rather than tune it, and stopped at step 5: measured, the conflict
the datum forbids is not a units fault any row's length could mend — with
an honest normal it is a problem whose residual has **no minimum**, and
any verdict on it would be a new number. The datum and the bar stand, with
what was learned written under them.

## What the bar is, in one paragraph

A cut's lid faces along the cut's chord. Relations on the lid (`e2_through`
= `onplane(farVertex, e2.lid)`, anything `onplane` a cap) read the lid's
normal. The register (TODO, *A cap's normal stays a datum*) decided that
normal is a **datum**: re-read at each evaluation, but no column of the
Jacobian — the solver is not told the row changes when the chord turns.
Bug 85 found the datum moving with the step anyway; its fix (walkthrough-
gate.md) reads the frame's normal instead of the chord while the chord is
within `OFFENDING` (0.05) of square, the chord beyond. That is the bar. It
is arbitrary, and it is a step: a row's value jumps by lever × bar / chord
when a body crosses it.

## Why the datum exists, and why that reason is a different bug

With the normal an honest column of the row (the chord's six variables, or
the face's own plane), the conflict test in `test/throughrelation.test.ts`
("a dimension against it is a conflict that names the through relation": a
`dist` of 15 on a through cut through a plate 10 thick, the circle held
`par` to the plate) came out **SOLVED**: the hole slid 150 along the plate's
top and the cut leaned half a degree against its `par`, *every row under the
offender threshold*. Measured three times (through-all-relation.md,
walkthrough-gate.md). The datum was kept to forbid that lean.

But the lean is not the fault. **A conflict reported as SOLVED is a units
fault**: the `par` row that was violated is a unit-angle row, a half-degree
lean reads 0.0087 against an absolute bar of 0.05, while the thing a person
sees — the hole 150 away from where it was — is enormous. The flat-profile
package already found this for curve direction rows and paid them in a
length (`DirectionRef.scale`, bug 84). The datum is a patch over the same
hole somewhere else. The principled fix is the solver's: **a relation holds
when its violation, measured as a length at the scale of what it holds, is
within the one tolerance** — a `par` of a wall is wrong by (lever × angle),
not by the angle.

## What to do, in order, measuring each

1. **Reproduce** the three-times measurement: the honest column (either of
   the two forms in walkthrough-gate.md's A/C, the scripts are described
   there) on the conflict test. Record exactly which rows were under the
   bar, by how much, and what the geometric violation of each was (the
   hole's slide, the lean's offset at the far vertex). This table is the
   first thing in the PR.
2. **Find the row that lied** — the one whose residual was small while its
   violation was large — and pay it in its lever's length the way bug 84's
   fix pays the curve rows: the length that makes its residual the offset a
   person would measure. No new constant: the length is the entity's own
   (the wall's length, the chord's, the distance to the far vertex).
   If more than one row lies, each gets its own length. If a row has no
   natural length (a `par` of two free lines of no particular relation to a
   body), say so and leave it.
3. **Make the cap's normal honest**: `extrudeNormal` returns the chord's
   direction, always, and `readPlane`'s rows take it as Duals so the
   Jacobian knows. Delete the `OFFENDING` test in `extrudeNormal`. The
   register entry is rewritten with the new measurements, not deleted.
4. **Acceptance, all measured, none optional**:
   - the conflict test reports CONFLICT naming the dimension and the
     through relation, with the rows' numbers in the PR;
   - bug 85's finger-nudged lens settles (the walkthrough gate's lens step,
     unchanged) and its frames no longer run to the cap (report the
     iteration counts before and after);
   - `test/throughrelation.test.ts`, `test/clickonface.test.ts`,
     `test/flatprofile.test.ts`, the whole unit suite, green;
   - the up-to-face case (a body turned whole by `ang`) still follows;
   - the boss pulled up on a free block: report how far the block moves
     (the register's 2.5 vs 1.05). This is a number for the owner, not a
     gate: which split of a free body's motion is "right" is the
     pseudo-inverse's and the owner has said *pull on anything*.
5. **If step 2 cannot make the conflict read as a conflict without a new
   arbitrary number, stop there**: write up the table, keep the datum and
   the bar as they are, file what you learned, and report. Do not ship a
   different threshold. The owner would rather have the finding than a
   second bar.

## Out of scope

`refuseOblique`'s bar (the kernel's own: it refuses to sweep a profile 5%
off square) is a kernel limit, not a solver decision; it stays, documented.
The three-point plane datum of the lens's frames (walkthrough-gate's *Left*)
is the same question one level up; if step 3's mechanism makes it honest
for free, take it, otherwise file it with the measurement.

## As investigated (2026-11-30)

Everything below is `test/honestcap.measure.ts` (`node
--experimental-strip-types test/honestcap.measure.ts`), which builds each
variant itself — the relation's rows taken out of the problem, one of the
script's put in — so it runs the same on either side of any change to
`solidref.ts`, and still runs with the datum kept. Release kernel, 31,789
bytes.

### Step 1 — the conflict test with the honest column

The scene is `test/throughrelation.test.ts`'s: the squared plate on the
tilted frame, 100 × 60 × 10; a circle of radius 5 on its top, its centre
`onplane` the top (the three lid corners, a datum plane) and its normal
`par` to it (paid in the radius, bug 84); the Cut through all, `e2_through`
= `onplane(p1, e2.lid)` on the far corner `p1`; then `dist(p9, p10, 15)` on
the cut's chord. The far corner is 58.3 from the lid point in the plane.

| variant | verdict | iterations | largest row | the rows off zero, largest first | hole slid | chord lean | chord | lid point to far vertex, in-plane | lever × lean |
|---|---|---|---|---|---|---|---|---|---|
| as built: the cap's normal a datum | **CONFLICT**, `d5` against `e2_through`, `e2_perp`, `r8`, `r9` | 29 | 1.4 | `dist(p9,p10)` 5.0 at the start; where the solver stopped `onplane(p9,top)`, `dist`, `onplane(p1,e2.lid)` 1.4 each and the plate's own holds 0.3–1.0 — a fight, put back | 0 | 0° | 10.000 | 58.3 | 0 |
| A: the chord as Duals of every cap row (honest) | **SOLVED** | 113 | 2.8e-2 | `par(c1,top)` 2.8e-2, 2.1e-2, 1.5e-2; `perp(p9,p10,e2)` 1.4e-2, 1.0e-2, 7.7e-3; everything else ≤ 3.6e-4 | **375.9** | 0.543° | 15.000 | 527.3 | **4.996** |
| A + `par(c1,top)` paid in the cut's chord (15) | **SOLVED** | 27 | 3.7e-2 | `par` 3.7e-2 and `perp` 3.7e-2, both paid 15, the lean shared | 351.2 | 0.577° | 14.999 | 495.9 | 4.995 |
| A + `par(c1,top)` paid in the lid point's distance to the far vertex (58) | **CONFLICT**, `d5` against `e2_perp`, `r8` | 80 | 6.5e-2 | `perp(p9,p10,e2)` 6.5e-2 — the lean moved to the row paid least | 327→376 | 0.61° | 14.998 | 467→527 | 4.98 |
| A + `par(c1,top)` paid in the drawing's extent (117) | **CONFLICT**, the same | 73 | 1.1e-1 | `perp(p9,p10,e2)` 1.1e-1 — the same | 203→212 | 0.9° | 14.99 | 311→323 | 4.96 |

The "lever × lean" column is D·sin θ: how far the lid plane, leaning θ,
stands from where a square lid would at the far vertex D away — in every
honest row it is **5.0**, the five units the `dist` of 15 cannot have
through a plate 10 thick. That is the mechanism, exactly: the row
`(p1 − lid) · n̂` is met by turning n̂ a little against a long arm. The
solver stopped where it did not because any row was met but because the
damped step found no way down (eight λ-raises, `Problem.solve`; the kernel
damps by λ·(1 + diag JᵀJ), and the slide's diagonal is sin²θ ≈ 1e-4, so
the "+1" alone flattens it the moment λ grows): solved on by hand, 0
further iterations in A, a few in the others.

### The row that lied — there is none

Step 2 asks for the row whose residual was small while its violation was
large. Read row by row at A's stop:

- `par(c1, top)`, 0.038 over its three components: the circle's rim is
  0.038 off the plate's plane at radius 5 — **that is its violation**, and
  the row says so. Bug 84 already paid it in the radius.
- `perp(p9, p10, e2)`, 0.019: the chord's far end is 0.019 off square at
  15 — the same.
- `onplane(p1, e2.lid)`, 3.6e-4: the far corner is 3.6e-4 off the lid
  plane — met.
- The hole 376 along the top: **no relation holds the hole's place**, so
  nothing is violated. Its centre is `onplane` an infinite plane, and a
  person's drawing dimensions it nowhere; the owner's does not.

So no row is a unit-angle row lying about a length; every row is a length
at the scale of what it holds. The lean is cheap not because it is paid in
too short a length but because the slide that buys the five units is
**free and unbounded**. Paying `par` in longer lengths (the table's last
three rows) moves the lean onto whatever row is paid least — the register
measured this in 2026-11-12 the other way round — and the verdict follows
k × (the lean where LM stalls): 15 → SOLVED at 0.037, 58 → CONFLICT at
0.065, 117 → CONFLICT at 0.11. The CONFLICT/SOLVED line sits at k ≈ 20–50,
between the "natural lengths" on offer. Any choice is the bar in another
coat, and the stall that decides it is the kernel's eight-tries rule and
λ-schedule, not a measurement of the drawing.

### The valley, walked by hand

For every lean θ there is a drawing with every row under about 5θ: the hole
slid D = (15 − 10 cos θ)/sin θ along the top, the chord leaning θ toward the
far corner, the lid on it. Seeded there and solved (A, honest):

| lean θ seeded | slide D seeded | verdict | iterations | largest row after | lean after | lid point to far vertex after |
|---|---|---|---|---|---|---|
| 2° | 143 | SOLVED | 60 (the cap) | 3.4e-2 | 0.627° | 458 |
| 1° | 287 | SOLVED | 60 (the cap) | 3.2e-2 | 0.632° | 453 |
| 0.5° | 573 | SOLVED | 60 (the cap) | 2.3e-2 | 0.451° | 635 |
| 0.2° | 1,432 | SOLVED | 12 | 1.0e-2 | 0.200° | 1,432 |
| 0.1° | 2,865 | SOLVED | 18 | 5.1e-3 | 0.100° | 2,865 |
| 0.05° | 5,730 | SOLVED | 9 | 2.5e-3 | 0.050° | 5,730 |
| 0.02° | 14,324 | SOLVED | 24 | 1.0e-3 | 0.020° | 14,324 |
| 0.01° | 28,648 | SOLVED | 14 | 5.1e-4 | 0.010° | 28,648 |

Seeded above half a degree the solver walks down the valley and stalls near
0.5°; seeded below it, it stays where it is put — the valley floor runs all
the way down. **The infimum of the residual is zero and nothing attains
it**: with an honest normal the dimension against the through cut is not a
conflict of the relations at all, it is a drawing that gets arbitrarily
close to meeting them by leaving the plate. A local least-squares solver
cannot tell that from a solution, and any detector for it — how far is too
far, how slow is stalled — is a new number. The datum formulation is a
different *problem*: the lid faces the way the sketch does, so the through
row reads 10 − 15 = −5 whatever the hole does, the minimum is attained at
the start, and the conflict is named in 29 iterations. That is the honest
account of why the datum works: not a units fault mended by a patch, but a
degree of freedom the drawing does not have in the owner's head (a hole is
*in* the plate) that the equations, without the datum, give it.

### What the honest column still buys, measured — and does not

| | as built (the datum within `OFFENDING`) | A: honest |
|---|---|---|
| bug 85's lens, headless (the owner's file made 10 thick and through; 12 frames of 0.5 in the lid's plane): frames at the cap; the release | 12 of 12 at 1.9e-5–2.1e-4; 5 iterations to 1.1e-10, a further solve 0 | 12 of 12 at 1.9e-5–2.2e-4; 4 to 5.3e-10, a further 0 |
| the same, 12 frames of 6 | 8 of 12 at the cap; 22 to 2.1e-10 | 8 of 12; 20 to 2.6e-10 |
| the boss pulled up 5 on a free block (the up-to-face test): the block's lid corner rose; its tilt; the block's height | **3.31**, 3.18°, 42.000 throughout; 633 frame iterations over 12 frames, the release 3 | **1.05**, 2.96°, 42.000; 74 frame iterations, the release 0 |

The frames at the cap are the three-point plane datum's (walkthrough-
gate.md's *Left*), the same either way: since bug 85's fix the cap's datum
stands still, and the honest column no longer changes the lens's frames or
its release by more than a single iteration. The boss is the register's
2.5 against 1.05 again — the datum takes the block 3.3 of 5 at a cost of
nine times the frame iterations, the honest column 1.05 cheaply, both with
the block whole and the boss's lid on it. Which split of a free body's
motion is "right" is the pseudo-inverse's; the owner has said *pull on
anything*, and this is a number for him, not a gate.

### Decisions

- **Stopped at step 5, as the spec says to.** No code changed. The datum
  and the `OFFENDING` bar stay exactly as walkthrough-gate.md built them.
  The register entry (TODO.md, *A cap's normal stays a datum*) gains what
  was learned; the CHANGELOG carries the tables.
- **Not shipped: `par` of an extruded circle paid in its chord, or in the
  far vertex's distance, or in the extent.** Each reads CONFLICT or SOLVED
  by where the damped step stalls, and the first of them reads SOLVED.
- **Not shipped: "a stall under the bar is not a solution."** The kernel
  does know a solve that stopped for want of a step from one that reached
  its tolerance, and that is no new number — but a drag's frames stop that
  way by design (a kinematic pull against a rigid body is a compromise),
  and the lens's frames would read CONFLICT. A question for the owner, not
  built.
- **The three-point plane datum of the lens's frames** stays filed with its
  numbers: step 3's mechanism was not built, so nothing came for free.

### Questions for the owner

1. The one thing that would make the honest normal honest *and* the
   conflict crisp is a bound on the hole's place: a point held on a *face*
   rather than on the face's infinite plane (inside the lid's outline, not
   merely in its plane). Then the slide that buys the lean runs out at the
   plate's edge, the infimum is attained, and the datum could go. That is a
   new relation (an `onface` with an inside, or `onplane` on a cap reading
   the cap's bounds), not a scale. Is a hole drawn on a face meant to stay
   on it when the equations are pulled?
2. The boss on a free block: 3.3 of 5 with the datum, 1.05 honestly. Which
   is the pull you expect from a boss's lid — the block coming most of the
   way, or the boss's own body leaning to meet it?
