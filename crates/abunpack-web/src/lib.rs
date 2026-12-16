//! `abunpack-web` - the WebAssembly session behind the page.
//!
//! Everything that parses Unity files lives in Unbound (`unbound/`, a submodule): `unbound_bundle`
//! reads the archive, the serialized files and the FMOD banks, `unbound_yaml` holds the value tree
//! a serialized object reads into. This crate adds only what a browser tab needs on top:
//!
//! - `doc` - the value tree the readers produce, re-exported under the name the modules below use;
//! - `world` - cross-bundle references (`bundle:CAB-...`) resolved over the whole loaded set;
//! - `texture`, `mesh`, `material`, `anim`, `audio` - turning an object into pixels, vertices,
//!   animation curves and a WAV;
//! - `scene` - the "scene package" (JSON + buffer) the page builds Three.js objects from;
//! - `emit` - a document rendered back to YAML or JSON for the text view;
//! - `wasm` - `Session`, the single object `worker.ts` talks to.
//!
//! There is no filesystem, no C and no threads here: the module runs on bytes the page sends and
//! answers with strings and transferable buffers.

pub mod anim;
pub mod audio;
pub mod doc;
pub mod emit;
pub mod material;
pub mod mesh;
pub mod scene;
pub mod texture;
pub mod wasm;
pub mod world;
