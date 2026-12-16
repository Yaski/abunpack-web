# abunpack-web

A browser viewer for Unity AssetBundles (UnityFS). Drop a few `.bundle` files on the page and walk
what is inside them: models with their materials and textures in a 3D view, every texture with its
mips, cube faces and HDR exposure, audio clips, and text or binary assets. Nothing is uploaded and
nothing is written to disk — the files are read in a Web Worker by a WebAssembly module and stay in
the tab's memory.

**Live:** <https://yaski.github.io/abunpack-web/>

![The catalog of a bundle set](docs/screenshots/catalog.jpeg)

## What it shows

- **A set, not a file.** Several bundles open together and `bundle:CAB-…` references resolve across
  them, so a prefab brings its materials and textures even when they live in another bundle.
- **Models** — Three.js orbit view, camera framed by the content, grid and axes, node lines and
  origin crosses, skins, and an animation panel with a clip list, scrubber and playback.
- **Textures** — a small mip first, then sharpening; wheel zoom and pan; a mip slider; smooth/texel
  toggle; cubemaps with a face row; arrays and 3D textures with a slice slider; HDR/float with
  exposure and tone mapping.
- **Audio** — WAV playback with looping (PCM and IMA ADPCM), and a named refusal for the codecs the
  browser build does not decode (see [Limits](#limits)).
- **Text and binary** — a selectable monospaced view for text assets, name and size for anything
  else; binary assets are never decoded just to be listed.
- **A catalog that does not block** — visible cards only, computed one at a time in the background,
  with filtering, sorting and four layouts (large, medium, list, table).

## Screenshots

All from one sample set (two LZMA bundles, 13.9 MB + 45.5 MB, 202 assets):

| | |
|---|---|
| ![Model](docs/screenshots/model.jpeg) | ![Texture mips](docs/screenshots/texture-mips.jpeg) |
| A house prefab in the 3D view, materials and textures from the set | An atlas, decoded from DXT1, with its mip chain |
| ![Textures](docs/screenshots/textures.jpeg) | ![Table](docs/screenshots/table.jpeg) |
| The texture bundle as a grid — stored size, kind, name | The same assets as a table, sortable by every column |

## How it is built

```
abunpack-web/
  unbound/                  git submodule: the UnityFS / SerializedFile / FSB5 readers (MIT)
  crates/abunpack-web/      this project's Rust: Session, world, previews, scene package
  tools/bootstrap.mjs       submodule + edits, in one command
  tools/build-wasm.mjs      cargo → wasm-bindgen → web/wasm
  tools/unbound_changes.mjs the edits this project makes to the submodule, re-appliable
  .github/workflows/deploy.yml  build + publish to GitHub Pages on every push
  web/                      the page: TypeScript, HTML, CSS, OpenSpec specs, agent skills
  docs/screenshots/         what is above
```

The scripts are plain Node.js, so the same commands work on Windows, macOS and Linux.

**No Unity code is copied into this repository.** The readers come from
[Unbound](https://github.com/ShayperCool/unbound) as a submodule dependency. What Unbound needs in
order to build for a 32-bit wasm target — no C, payload fields kept as byte ranges, opening progress
from inside one big LZMA block, a faster pure-Rust LZMA decoder — is expressed as a named list of
small edits in `tools/unbound_changes.mjs`, applied by `tools/bootstrap.mjs`. They are exact-text
edits, not a patch file, so bumping the submodule either matches or fails loudly instead of
conflicting. The intent behind each one is written down in
[`docs/unbound-edits.md`](docs/unbound-edits.md).

## Requirements

| | Why |
|---|---|
| Rust (stable) + the `wasm32-unknown-unknown` target | the module itself (`rustup target add wasm32-unknown-unknown`) |
| `wasm-bindgen-cli`, **exactly** the version in `Cargo.lock` (0.2.130 today) | the crate and its CLI must match: `cargo install wasm-bindgen-cli --version 0.2.130 --locked` |
| Node.js 20 or newer | the page, the build scripts and the submodule edits |
| Git | the submodule is cloned from GitHub; the repository is large, so the first checkout takes a while |
| `wasm-opt` (Binaryen) | optional; when present the module is shrunk |

On Windows, `cargo`, `rustup` and `wasm-bindgen` usually sit in `%USERPROFILE%\.cargo\bin`; the
scripts add that to `PATH` themselves. On macOS and Linux the same tools are in `~/.cargo/bin`,
which the scripts add the same way. Nothing else is platform specific — no Visual Studio, no
`cmake`, no C toolchain: the WebAssembly build compiles pure Rust only.

## Build

```bash
git clone <this repository> abunpack-web
cd abunpack-web

node tools/bootstrap.mjs     # checkout the Unbound submodule and apply this project's edits to it
node tools/build-wasm.mjs    # cargo → wasm-bindgen → web/wasm

cd web
npm install
npm run dev                  # http://localhost:5173
```

`npm run dev` and `npm run build` call `node tools/build-wasm.mjs` themselves (`predev`/`prebuild`),
so the module is always current. `npm run build` writes the static page to `web/dist/` (module, type
check, bundle) — serve that folder with any static file server; there is no backend.

On a manual checkout the bootstrap step is the same thing spelled out:

```bash
git submodule update --init unbound
node tools/unbound_changes.mjs --apply     # idempotent; --check shows the state instead
```

## Building it with an agent

The repository is written to be worked on by an agent, not only by hand:

- **[`AGENTS.md`](AGENTS.md)** — the short version: how to build, what to run before committing, and
  the rules that keep the submodule unmodified. An agent that reads only one file should read that.
- **`web/.agents/skills/update-unbound/`** - the loop for bumping Unbound: fetch, checkout,
  `unbound_changes.mjs --check`, re-anchor what moved, apply, build, open the page, commit.
- **`web/openspec/`** — the behaviour specs per capability (`wasm-bridge`, `asset-catalog`,
  `preview-pipeline`, `texture-viewer`, `scene-viewer`, `audio-player`, `text-and-binary-viewer`).
- **`docs/unbound-edits.md`** — what this project changes in Unbound and why; the human-readable half
  of `tools/unbound_changes.mjs`.

A session that ends with a warning-free build and a page that still opens a bundle set can be
committed: those are the checks a person runs, and `node tools/unbound_changes.mjs --check` says
whether the submodule is in the state the project expects.

## Limits

- **4 GB.** The module is 32-bit, so a set has to fit in 4 GB of memory. There is no per-file limit
  (the 646 MB bundle opens), but a whole 3 GB Addressables set does not: every LZMA bundle keeps its
  unpacked content in memory. The core says so instead of trapping.
- **Audio codecs.** PCM and IMA ADPCM play. Vorbis is *not* decoded: an FSB5 bank keeps only the
  CRC32 of the Vorbis setup header, so decoding it needs libvorbis' encoder in the build (C), and
  this project deliberately compiles no C for the web. The player names the codec, rate, channels and
  duration instead of playing silence. Opus, XMA, ATRAC9, CELT and the other FMOD codecs are in the
  same position.
- **Mesh compression** (`m_CompressedMesh`) is a limitation of Unbound, not of this page: the archive
  reader does not decode Unity's compressed-mesh bitstreams yet, so such a model shows the reason
  instead of geometry. This bullet goes away once Unbound supports it — the page needs no change for
  that, it already draws whatever geometry the reader returns.
- **Muscle/legacy animation clips** are reported as unsupported.
- Custom shaders, lightmaps and post-processing are not reproduced; materials are drawn as PBR from
  the document's factors and maps.

## Licence

MIT — see [LICENSE](LICENSE). The dependencies are permissive as well (MIT, Apache-2.0, BSD-3-Clause,
ISC, or a choice of those); the ones this project depends on directly are listed in
[THIRD-PARTY.md](THIRD-PARTY.md). Unbound, the archive and serialized-file readers, keeps its own
repository and its own licence; it is checked out as a submodule and is not part of these sources.
