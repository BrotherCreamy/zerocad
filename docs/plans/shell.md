# Plan: shell — a solid hollowed to a wall thickness, with faces left open

**Status: spec** (2026-11-30). The owner, asked whether a shell feature is
wanted (the kernel has it, the app has no command): *"yes."*

## What exists

`scripts/solids/glue.cpp` exports `sm_shell(h, idx[], n, dist)` over
`SmApiShellBrepFull`, and `SolidKernel.shell(s, open, thickness)` is on the
interface (src/solids/kernel.ts) — nothing above the kernel calls it. The
oracle's case 11 (`shell`, docs/plans/oracle.md) is derived in TODO and not
built because there is no command.

## What to build

- **The operation** (`operations.ts`): `shell(feature, thickness, open)` —
  `feature` a body's feature name, `thickness` a dimension in the `d`
  namespace like a depth (so `set(d3.value, 2)` changes it and it is a
  relation like any dimension), `open` zero or more faces by their names
  (`e1.lid`, `e1:l2`, a cap or a wall; resolved lazily as `fdist`'s faces
  are, so a re-pointed wall is still the open one). Journalled as one op;
  replays on open; listed in the organiser as a feature row under the body
  (`e1 ∘ s1` or whatever the organiser's grammar for a modifier is — follow
  how a fillet row reads today, and say in the PR which).
- **The build** (src/solids.ts, src/solids/evaluate.ts): a step in the
  body's program after the features it modifies, as `fillet` is placed; the
  kernel's refusal (a thickness larger than the body allows, a face that
  cannot be opened) reaches the organiser row and the log in words, as a
  refused cut does ("not built", the reason on hover).
- **The tool**: a Shell tool on the solids workbench beside the round tool:
  pick a body (or a face of it, which is then the open face), thickness
  typed or the tool's default, more faces may be picked to open them, ✓
  builds. Finger and mouse. Preview as the round tool previews (the kernel's
  result on a copy) if that is cheap; otherwise the outline. Guidance text
  through `{tap}` as every tool's is.
- **The oracle case** `shell`: the plate shelled 2 inward with the lid open,
  derivation in TODO already written — put it in `derive.ts`, build it, and
  it passes or names its bug.
- **Save/open**: format bump only if the journal entry needs one (it should
  not; a new op is a new op).

## Rules the kernel already states

A shell is a modifier of one body: nothing is consumed, the body's features
stay what they were (the owner: *nothing is consumed*). Deleting the shell
leaves the solid as it was. A thickness is a dimension and pulls like one.

## Measure and gate

Unit tests for the op (journal, replay, delete, `set` of the thickness,
refusal in words), the oracle case, the walkthrough gate green, and
`test/e2e/shell.e2e.ts`: the plate shelled with its lid open by finger and
by mouse, the picture looked at (pictures from 569; say which numbers you
took). The kernel's time for a shelled plate in the PR.
