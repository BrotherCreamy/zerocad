// Loads the solid kernel for the plane's questions before any test runs:
// `npm test` passes this to Node with `--import`, so `findLoops` and
// everything over it (regions, features, picking a region) have the kernel
// synchronously, as the page does after main.ts awaits it. A test file run on
// its own needs the same flag:
//
//   node --experimental-strip-types --import ./test/solids/preload.ts --test test/loops.test.ts
//
// Without a kernel build (npm run build:solids) this says so and the suite
// stops: the drawing's regions are the kernel's to find, so nothing above
// loops.ts can be tested without it (docs/plans/kernel-answers-the-plane.md).

import { ensurePlaneKernel } from "../../src/solids/plane.ts";
import { noKernel, smlibFactory } from "./load.ts";

if (noKernel) {
  throw new Error(`${noKernel} — the drawing's regions are the solid kernel's to find, so the suite needs it`);
}
await ensurePlaneKernel(async () => (await smlibFactory())());
