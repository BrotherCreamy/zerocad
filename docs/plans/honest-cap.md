# Plan: no threshold decides whether a body "has turned"

**Status: spec** (2026-11-30). The owner, asked whether the 0.05 lateral bar
for reading a cut's cap as turned should be absolute or relative: *"the way
you ask this question sounds like either way it will produce a clunky
outcome. no arbitrary decisions please."* He is right. This package removes
the bar rather than tuning it.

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
