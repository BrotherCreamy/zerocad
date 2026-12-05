// Where the solid kernel's Worker comes from, in each way the app is served —
// host-level, like filehost.ts, and constructed by main.ts alone.
//
// - **The dev server** (vite): the Worker is src/solids/worker.ts, which finds
//   the module beside it in src/solids/smlib-gen/.
// - **A build** (scripts/singlefile.mjs, scripts/pwa.ts): the page says where,
//   before main.ts runs, on `globalThis.__ZEROCAD_SOLIDS` — the PWA a Worker
//   script and a .wasm beside the page (each a file of its own, cached by the
//   service worker and fetched only when a body first needs the kernel), the
//   single file both inlined (the Worker as text, the module as base64),
//   since it has no server to fetch from.
//
// Missing the build (`npm run build:solids` never ran), the Worker's import
// fails, the client says so, and the app draws every body of one feature as
// it always has and says that cuts are not shown.

import { SolidsClient, type Port } from "./solids/client.ts";
import type { SmModule } from "./solids/smlib.ts";

/** What a build tells the page about its kernel. */
export interface SolidsBuild {
  /** The Worker: a URL beside the page, or its whole text. */
  worker: { url: string } | { text: string };
  /**
   * The module itself, for the page's own instance (the plane's questions,
   * docs/plans/kernel-answers-the-plane.md): an ES module beside the page,
   * or its whole text. Absent, the page finds it beside src/solids/.
   */
  module?: { url: string } | { text: string };
  /** The module's bytes: a URL to fetch, base64 in the page, or neither (the Worker finds its own). */
  wasm?: { url: string } | { base64: string };
  /** SMLib's Apache-2.0 LICENSE, which goes with every copy (§4): beside the page, or its text. */
  license?: { url: string } | { text: string };
}

/** Where About links SMLib's licence: the copy this build carries, or the pinned upstream's. */
export function solidsLicence(): string {
  const build = (globalThis as { __ZEROCAD_SOLIDS?: SolidsBuild }).__ZEROCAD_SOLIDS;
  const l = build?.license;
  if (l && "url" in l) return l.url;
  if (l && "text" in l) return URL.createObjectURL(new Blob([l.text], { type: "text/plain" }));
  // The dev server serves the build's own copy beside the module.
  return build ? UPSTREAM_LICENCE : new URL("./solids/smlib-gen/LICENSE", import.meta.url).href;
}

/** The licence at the pinned commit (scripts/solids/build.sh), for a build that carries none. */
export const UPSTREAM_LICENCE = "https://github.com/NVIDIA-Omniverse/usd-brep/blob/3fd5b9548d19aa8c12c29bc9637a96d42a06f8a5/LICENSE";

function fromBuild(build: SolidsBuild): SolidsClient {
  const url = "url" in build.worker ? build.worker.url
    : URL.createObjectURL(new Blob([build.worker.text], { type: "text/javascript" }));
  const wasm = build.wasm;
  return new SolidsClient(() => new Worker(url, { type: "module" }) as unknown as Port, {
    wasm: async () => {
      if (!wasm) return null;
      if ("url" in wasm) return (await fetch(wasm.url)).arrayBuffer();
      return Uint8Array.from(atob(wasm.base64), (c) => c.charCodeAt(0)).buffer;
    },
  });
}

type Factory = (opts?: { wasmBinary?: ArrayBuffer; locateFile?: (p: string) => string }) => Promise<SmModule>;

/**
 * The module for the page's own kernel instance — the plane's questions are
 * asked synchronously, so the page holds a kernel beside the Worker's
 * (src/solids/plane.ts). Found as the Worker finds its own: beside
 * src/solids/ on the dev server, or where the build says.
 */
export async function planeModule(): Promise<SmModule> {
  const build = (globalThis as { __ZEROCAD_SOLIDS?: SolidsBuild }).__ZEROCAD_SOLIDS;
  const mod = build?.module;
  // A computed URL, so neither the type checker nor a bundler insists on a
  // file the checkout may not have built yet.
  const url = !mod ? new URL("./solids/smlib-gen/smlib.mjs", import.meta.url).href
    : "url" in mod ? mod.url
      : URL.createObjectURL(new Blob([mod.text], { type: "text/javascript" }));
  const factory = (await import(/* @vite-ignore */ url)).default as Factory;
  const wasm = build?.wasm;
  if (!wasm) return factory();
  const bytes = "url" in wasm ? await (await fetch(wasm.url)).arrayBuffer() : Uint8Array.from(atob(wasm.base64), (c) => c.charCodeAt(0)).buffer;
  // `locateFile`, though the bytes are given: Emscripten's loader resolves the
  // .wasm's URL against its own whether it fetches it or not, and against a
  // blob: URL that throws.
  return factory({ wasmBinary: bytes, locateFile: (p) => p });
}

/** The kernel's client for this page, or null where Workers do not exist. */
export function solidsClient(): SolidsClient | null {
  if (typeof Worker === "undefined") return null;
  const build = (globalThis as { __ZEROCAD_SOLIDS?: SolidsBuild }).__ZEROCAD_SOLIDS;
  if (build) return fromBuild(build);
  return new SolidsClient(() => new Worker(new URL("./solids/worker.ts", import.meta.url), { type: "module" }) as unknown as Port);
}
