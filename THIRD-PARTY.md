# Third-party software

This repository is MIT (see [LICENSE](LICENSE)). Everything it depends on is permissively licensed
too, so an MIT release is fine. The list below covers what is used directly; each dependency also
brings its own transitive crates and npm packages, all under the same set of permissive licences
(MIT, Apache-2.0, BSD-3-Clause, ISC, Unlicense, or a choice of those).

## Runtime — in the WebAssembly module

| Project | Licence | What it does here |
|---|---|---|
| [Unbound](https://github.com/ShayperCool/unbound) — `unbound-bundle`, `unbound-yaml` | MIT | UnityFS archives, binary serialized files, FSB5 banks, the value tree. Checked out as the `unbound/` submodule, not copied into this repository |
| [wasm-bindgen](https://github.com/rustwasm/wasm-bindgen), `js-sys` | MIT or Apache-2.0 | the JavaScript ↔ WebAssembly bridge |
| [serde_json](https://github.com/serde-rs/json) | MIT or Apache-2.0 | the JSON the session hands to the page |
| [anyhow](https://github.com/dtolnay/anyhow) | MIT or Apache-2.0 | error context in the readers |
| [lzma-rust2](https://github.com/hasenbanck/lzma-rust2) | Apache-2.0 | LZMA blocks of LZMA-compressed bundles |
| [lz4_flex](https://github.com/pseitz/lz4_flex) | MIT | LZ4 blocks of LZ4-compressed bundles |
| [texture2ddecoder](https://github.com/marcussacana/Texture2DDecoder) | MIT | DXT/BCn, ETC, ASTC and friends to RGBA |

## Runtime — in the page

| Project | Licence | What it does here |
|---|---|---|
| [three.js](https://threejs.org) | MIT | the 3D view, the geometry and texture objects, the material previews |

## Build and test only

| Project | Licence | What it does here |
|---|---|---|
| [TypeScript](https://www.typescriptlang.org) | Apache-2.0 | types for the page |
| [Vite](https://vitejs.dev) · [esbuild](https://esbuild.github.io) · [Rollup](https://rollupjs.org) | MIT | the dev server and the production bundle |
| [wasm-bindgen-cli](https://github.com/rustwasm/wasm-bindgen) | MIT or Apache-2.0 | generates the JS bindings around the module |
| [OpenSpec](https://github.com/Fission-AI/OpenSpec) (`npx @fission-ai/openspec`) | MIT | validates the behaviour specs under `web/openspec/` |

## Present in the submodule, not compiled for the web

Unbound vendors libogg and libvorbis 1.3.7 (BSD-3-Clause) for its desktop FSB5 Vorbis decoder, and
liblzma and liblz4-sys (C) behind optional features. The `wasm32-unknown-unknown` build here compiles
none of it: `wasm-build` in `tools/unbound_changes.mjs` makes `build.rs` return before it looks for a
C compiler, and `fsb5-vorbis` compiles the Vorbis path out. Their licences and sources stay in the
submodule.

## The sample set in the screenshots

The screenshots show assets from **Fantasy Kingdom**, Unity's official demo
(<https://unity.com/demos/fantasy-kingdom>), used as a test set while developing the viewer. No asset
data is part of this repository — only the rendered images under `docs/screenshots/`.
