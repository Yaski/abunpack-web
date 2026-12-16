# web — the page

The browser side of abunpack-web: a page where bundle files are loaded and inspected — models in
Three.js, textures, audio and text documents. Nothing is downloaded or written to disk; everything
lives in the browser tab's memory.

All files in this folder — UI strings, comments, docs and specs — are written in English.

```
web/
  index.html           toolbar, bundle tree, catalog, detail view, open dialog
  src/main.ts          state, dialog, tree, catalog, detail switching
  src/bridge.ts        the single seam to the core: the Bridge interface, one worker per set
  src/worker.ts        the wasm Session, transferred buffers, progress messages
  src/previews.ts      the sequential preview queue and its pool
  src/texture-view.ts  2D/zoom/pan, mips, layers, cube, HDR exposure
  src/scene-view.ts    Three.js orbit view, geometry, skins, clip controls
  src/scene-package.ts the scene package (JSON + buffer) → Three.js objects
  src/audio-view.ts    WAV playback, loop, honest codec refusal
  src/styles.css       the theme
  package.json         vite + typescript + three
  openspec/            behaviour specs and changes (see below)
  .agents/skills/      what an agent reads: updating the Unbound submodule (the OpenSpec skills
                       come from `npx @fission-ai/openspec init`, not vendored)
```

The core (Rust → wasm) is `crates/abunpack-web`; the UnityFS and SerializedFile readers it calls come
from the `unbound/` submodule. This folder holds no Rust code and loads the `wasm/` package produced by
`wasm-bindgen` (`node ../tools/build-wasm.mjs`, or `npm run build:wasm`).

## Running

```bash
cd web
npm install
npm run dev        # http://localhost:5173 (builds the wasm module first)
npm run build      # wasm + tsc --noEmit + vite build → dist/
npm run build:wasm # just the WebAssembly module → web/wasm/
```

`web/wasm/` holds the `wasm-bindgen --target web` package (`abunpack_wasm.js` + `.wasm`); `worker.ts`
loads it inside the worker.

## OpenSpec

Behaviour is specified in OpenSpec; work is done as changes:

```
openspec/
  config.yaml                 artifact language (en), spec-driven schema
  specs/                      sources of truth per capability
    wasm-bridge/              the module, Session, worker, memory, failures
    asset-catalog/            loading a set, tree, catalog, filtering, kinds
    preview-pipeline/         visible-only previews, queue, pool, eviction
    texture-viewer/           mips, cubemap, arrays/layers, HDR with exposure
    scene-viewer/             Three.js, materials, skins, animations with controls
    audio-player/             WAV (PCM/ADPCM), looping, honest refusal for Vorbis
    text-and-binary-viewer/   selectable text, binary assets are not read
  changes/                    in-flight changes (none at the moment)
  changes/archive/            finished changes
```

Commands (from `web/`):

```bash
npx @fission-ai/openspec list --specs         # capability inventory
npx @fission-ai/openspec show texture-viewer  # requirements and scenarios
npx @fission-ai/openspec validate --all       # check before committing
```

## How the page talks to the core

- **One worker per set.** `Session::open` parses the bundles in a worker; the UI receives metadata
  JSON and transferable `ArrayBuffer`s (pixels, scene buffer, WAV). Opening a set creates a *new*
  worker, so the 4 GB of a 32-bit module belong to that set alone; the previous worker is terminated
  after the new set is ready and kept if the open failed. `close()` drops the worker — the only way to
  give a WebAssembly heap back.
- **Progress, not a freeze.** The module reports `(phase, done, total, detail)` while it unpacks each
  bundle and reads each serialized file; inside one big LZMA block the byte count still moves.
- **Payloads stay in the archive.** A document keeps pixel and vertex bytes as ranges into the
  serialized file, not as hexadecimal text: opening a set never copies or decodes a payload, and a
  viewer reads exactly the level or vertex range it asks for.
- **Nothing is converted at open.** Block-compressed textures stay compressed until a level is shown,
  so a DXT1 atlas costs a quarter of its RGBA copy until decoded.
- **Failures are visible.** A compressed mesh (which Unbound cannot decode yet), an unknown texture
  format or a Vorbis clip shows up in the status and on the card, just like in a desktop tool.

The UI itself — catalog, layouts, filters, previews, the five viewers — is described in
`openspec/specs/` and in the header comments of the modules above.
