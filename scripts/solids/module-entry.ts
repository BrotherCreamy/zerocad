// The solid kernel's module as a build ships it for the page's own instance
// (docs/plans/kernel-answers-the-plane.md): the drawing's regions are the
// kernel's to find, asked synchronously by every frame and click, so the page
// holds a kernel beside the Worker's (src/solidshost.ts's `planeModule`). The
// bundle is the module's factory, one file — a script beside the PWA's page,
// or the single-file build's text — and the .wasm bytes are handed to it by
// the page, as the Worker's are (worker-entry.ts).

// @ts-expect-error — the build's own output (npm run build:solids), with no types of its own.
import factory from "../../src/solids/smlib-gen/smlib.mjs";

export default factory;
