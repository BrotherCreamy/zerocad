# Plan: shell — a solid hollowed to a wall thickness, with faces left open

**Status: built** (2026-11-30, branch `claude/shell`; see *As built* at the
end, every deviation marked ⚠). The owner, asked whether a shell feature is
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

## As built (2026-11-30)

Built on `claude/shell`, from `claude/resume-tasks-o7q02e` at `7807490`.
Where it differs from the design above it is marked ⚠; each ⚠ is also in
TODO.md's register, as yours to overrule.

### The operation

- **`shell(feature, thickness, open?)`** (operations.ts, its own block) and
  **`setOpen(feature, open)`**, the dialog's. The body is any feature of it,
  as a fillet takes it; the wall is a number more than 0; the faces are a
  list of written names (`e1.lid`, `e1.base`, `e1:l2`; a wall given by its
  place, `e1.m3` — the kernel's tag a pick carries — becomes the wall of the
  line now there through `faceRef`, from the call on). **No faces is a
  closed hollow**: the kernel builds one (measured: the plate's volume less
  a cavity inset 2 all round, 12 faces, manifold).
- **The record is a `ShellFeature` in `Model.blends`** beside the fillets
  and chamfers — one registry of the chain's modifiers, its type widened to
  `ModifierFeature = BlendFeature | ShellFeature`. Why not a registry of its
  own: `chainsOf`, `del`, `hide`, a deleted dimension leaving the record
  *unbuilt*, the organiser's rows and the numbering are written once against
  that map; a second map would have been a second copy of each. Its one
  number is `size`, as a blend's is, so every reader of a modifier's
  dimension (`dimensionOf`, `deleteRelation`, `blendsNaming`) read it
  unchanged; `tsc` made every reader of a blend's `edges` say what a shell
  means there. `blendOf` still answers only a fillet or a chamfer;
  `shellOf` is the shell's.
- **The wall is `shellThickness`**, a dimension with no equation beside
  `filletRadius` (relations/blend.ts), `d`-named, `set` re-runs it, undone
  like any; its glyph reads `t2` and sits on the rim of the first open face.
- **Journalled as `shell` and `setOpen`**, module operations of `solids`;
  no format change. Deleting the shell takes its dimension and nothing
  else — every entity stays and the body is the solid it was (tested).
  Deleting the dimension leaves the record, *its thickness d2 is deleted*.
- **`ls()`** says `e2  shell of e1, wall d2 = 2, open e1.lid`; `help()` has
  the paragraph; `edit("e2")` arms `edit shell` with the wall.

### The build

- **`ShellNode { op: "shell", open, thickness }`** in the program; the
  evaluator's `shell` step finds every face answering to a name (the pieces
  of a split face share it), shells a copy, and names the inner faces by
  `tagOffsets`: the kernel copies each face's tag onto its offset, and the
  copy is primed — `e1.base'`, `e1.m0'`, and a blend's `e3.f0'` (naming.ts
  primes a blend's offset now too). **The rim an open face leaves keeps that
  face's tag**, so the rim is `e1.lid` (measured). A name no face answers to
  is said (*e2 no longer opens e1.m7 — e1 has no such face now*) and left
  out; a shell none of whose named faces is left is refused, as a fillet
  none of whose edges is left is.
- **Open faces resolve at every build** through `openFaceNames`
  (operations.ts): `faceKernelNames` for the places a line bounds, and
  `standsFor` first, so a wall whose line a profile fillet set aside is the
  shorter line's wall. Measured: the plate's third wall opened, then its
  first corner rounded — the wall's place moves from 2 to 0 and the kernel
  builds the tray with that wall open, its volume the rounded-rectangle
  closed form to 1e-9.
- **The kernel's answer is checked.** Asked for a wall of 12 in a plate of
  10, SMLib answers a shape that is not manifold, has no volume and raises
  no error; the evaluator refuses it — *a wall of 12 is thicker than the
  body allows — nothing would be left inside, or a round beside it is
  smaller than the wall; try a thinner wall* — and the body stands as it
  was, the row saying *not built*, the reason on hover, the log the same
  line (`bodies.ts`'s rule for a refused blend extended to a shell).
- **The preview is the kernel's**: `BlendTrial.node` takes a `ShellNode`,
  appended for a new shell or in place of the record for an edit, and the
  answer is drawn in the body's place until ✓. Cheap: 9 ms warm.
- `programOf`'s **`shells`** — cuts whose body never began — **is `unbegun`**
  now: a field named shells in the file that builds shells was a trap.

### The tool

- **`shell` on the modify button after chamfer** (modules/solids.ts), the
  modify flyout's tenth; `kernelEdges`, so a body of one extrude is the
  kernel's while it is armed and has faces to pick. A face pressed picks its
  body and leaves it open; the same face pressed again closes it; an edge
  pressed picks the body with nothing open. **In the preview an inner face is
  its outer face** — the floor seen through the open lid opens the base —
  and the rim keeps the face's name, so a press on it closes the face again.
  Picks are written names (`faceRef` of the kernel's tag, the prime dropped).
  The open faces' edges are lit in the tools' green (in the preview, a rim's
  inner edge shows the wall), the face under the hand in the hover's amber.
  Guidance through `{tap}`: *tap a face of a solid to leave it open, or an
  edge to hollow it closed*; *✓ to shell*.
- ⚠ **The wall is the options panel's field; there is no label to drag on
  the drawing.** The round tool's R label sits on the face the fillet made;
  a shell's wall is seen only at the rim an open face leaves, and a closed
  hollow shows nothing of it. The spec said *thickness typed or the tool's
  default*, which this is; the drag is filed in TODO.
- **`edit shell`** (`edit("e2")`, Edit on the organiser row): the record's
  faces picked, its wall in the panel, the preview the record as edited, ✓
  typing `setOpen` and `set` as one step; ✗ puts the faces back.
- **The organiser**: the row says *shell* (or *shell · unbuilt*, or *not
  built* in the warning ink); the body row signs it **⊚** (`e1 ⊚e2`) beside
  ⌒ and ⌔; its menu heads `e2  shell of e1, open e1.lid` (or *closed*), with
  Edit, Construction and Delete. ⚠ The spec's *`e1 ∘ s1` or whatever the
  organiser's grammar for a modifier is*: the organiser has no grammar for a
  modifier beyond the step's sign, so a shell has a sign.

### The oracle

`test/oracle/shell`: the plate hollowed 2 with its lid open, recipe fifteen
command lines, the derivation the TODO's — V = abc − (a − 2t)(b − 2t)(c − t)
= 17792, A = 9600 + 8208 + 624 = 18432, 11 faces, centroid (0, 0, 2.4029).
Measured: volume 2e-16 off, area 0, box 0, centroid 0, built and reopened;
bars the box's (1e-12). Fifteen cases now, the spec's twelve all built.

### Measured (the plate 80 × 80 × 10, wall 2, lid open, Node)

| | |
|---|---|
| `SmApiShellBrepFull` | 33 ms cold, 8.9–9.3 ms warm over five runs |
| volume | 17792.000000000004 against 17792 |
| area | 18432 against 18432 (exact) |
| faces | 11: `e1.base e1.lid e1.m0–m3 e1.base' e1.m0'–m3'`; untagged 0, shared 0, ambiguous 0 |
| the rim | 624 = 6400 − 76², tag 1001 (`e1.lid`) |
| lid and one wall open | 16576, manifold |
| closed hollow | 29344, 12 faces, manifold |
| wall 6 of 10 | 45504, manifold (68 × 68 × 4 removed) |
| wall 12 of 10 | not manifold, volume 0, no error — refused by the evaluator |
| the e2e's round trip | the kernel's time per shelled plate in the browser is in CHANGELOG |

### Kept, and filed (TODO.md)

- **A wall tangent to a rounded profile corner cannot be left open**:
  SMLib fails (status 1001) at every thickness, with the arc's wall open too,
  and rounding the corner after the shell goes through the profile's own
  fillet (a fillet is one thing), so no route round it exists in the app.
  Refused in words — *the kernel cannot leave a face open where it runs
  smoothly into a rounded face beside it (e1.m4 into e1.m3) — open another
  face, or leave that corner square* — and pinned in test/shell.test.ts, as
  the fillet-into-fillet refusal is.
- **The kernel's consistency check flags the offset of an extruded arc's
  wall** (1–2 failures, the body manifold, the volume exact); the app never
  reads `failures`. Not understood; filed.
- Hiding a shell suppresses it (the body drawn solid), as hiding a fillet
  does; a shell whose body is deleted is left out and says *it hollows e1,
  which is no longer there*.

### Pictures 569–576

The shell previewed with the lid open, the shell made, a wall opened by
Edit, and the shell refused at a wall of 12 (*not built*) — iPhone 13 by
finger (569–572), then mouse (573–576). Each looked at.

### Tests

`test/shell.test.ts` (nine, the kernel's), `test/oracle.test.ts`'s `shell`,
`test/dimensions.test.ts` (the dimension through `set`), the tool lists in
`modules`, `toolbargroups`, `menu`, `toolhowto`, `sketchmode`, `tooltips`,
`nosketch`; `test/e2e/shell.e2e.ts` by finger and by mouse.
