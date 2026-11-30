# Plan: a pull keeps what nothing constrains, and a press is remembered

**Status: spec** (2026-11-30). Two things the owner decided on 2026-11-30,
both the same principle: *the person's own act decides, not a heuristic.*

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
