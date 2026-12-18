#!/usr/bin/env node
// The changes abunpack-web makes to the Unbound submodule, as re-appliable edits.
//
// Why not a diff: `unbound/` is a submodule that gets bumped, and a unified diff stops applying as
// soon as upstream touches a nearby line. Every change below is instead a list of *exact text
// replacements* plus a marker string that says whether it is already in place. Applying is
// idempotent, and each edit is anchored on text that is meaningful to a reader, so a bump either
// still matches or fails loudly naming the change and the anchor it could not find.
//
// What the changes are for: see docs/unbound-edits.md (the same list, explained).
//
// Usage, from the repository root:
//
//   node tools/unbound_changes.mjs --check     what is applied, what is not, what broke
//   node tools/unbound_changes.mjs --apply     apply what is missing
//   node tools/unbound_changes.mjs --list      the ids and titles
//
// A change whose anchor no longer matches stops the run and prints the anchor: that is the signal to
// open the file and re-anchor the edit, not to force it.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const UNBOUND = join(ROOT, "unbound");

/** @type {{id: string, title: string, why: string, marker: string, edits: {path: string, old: string, new: string}[], appends: {path: string, text: string}[]}[]} */
const CHANGES = [
  {
    "id": "wasm-build",
    "title": "the WebAssembly target skips the C build",
    "why": "unbound-bundle compiles libvorbis and libogg with `cc` unconditionally, and a wasm32 target has no C compiler. The browser build leaves Vorbis out (see `fsb5-vorbis`), so the build script returns before it looks for one.",
    "marker": "CARGO_CFG_TARGET_FAMILY",
    "edits": [
      {
        "path": "crates/unbound-bundle/build.rs",
        "old": "fn main() {\n    let root = Path::new(env!(\"CARGO_MANIFEST_DIR\")).join(\"../../native/vorbis\");",
        "new": "fn main() {\n    // abunpack-web: the WebAssembly build links no C (see tools/unbound_changes.mjs).\n    if std::env::var(\"CARGO_CFG_TARGET_FAMILY\").is_ok_and(|family| family == \"wasm\") {\n        return;\n    }\n    let root = Path::new(env!(\"CARGO_MANIFEST_DIR\")).join(\"../../native/vorbis\");"
      }
    ],
    "appends": []
  },
  {
    "id": "fsb5-vorbis",
    "title": "FSB5 Vorbis decoding is left out of the WebAssembly build",
    "why": "The decoder is libvorbis through a C shim. On wasm the symbols do not exist, so the whole Vorbis path is compiled out and `vorbis()` answers with the reason instead: the page names the codec and never plays silence.",
    "marker": "a Vorbis clip is not decoded in the browser build",
    "edits": [
      {
        "path": "crates/unbound-bundle/src/fsb5.rs",
        "old": "unsafe extern \"C\" {",
        "new": "#[cfg(not(target_family = \"wasm\"))]\nunsafe extern \"C\" {"
      },
      {
        "path": "crates/unbound-bundle/src/fsb5.rs",
        "old": "#[derive(Debug)]\nstruct Headers {",
        "new": "#[cfg(not(target_family = \"wasm\"))]\n#[derive(Debug)]\nstruct Headers {"
      },
      {
        "path": "crates/unbound-bundle/src/fsb5.rs",
        "old": "fn headers(channels: usize, rate: u32, quality: f32) -> Option<Headers> {",
        "new": "#[cfg(not(target_family = \"wasm\"))]\nfn headers(channels: usize, rate: u32, quality: f32) -> Option<Headers> {"
      },
      {
        "path": "crates/unbound-bundle/src/fsb5.rs",
        "old": "fn qualities() -> impl Iterator<Item = f32> {",
        "new": "#[cfg(not(target_family = \"wasm\"))]\nfn qualities() -> impl Iterator<Item = f32> {"
      },
      {
        "path": "crates/unbound-bundle/src/fsb5.rs",
        "old": "fn find_headers(channels: usize, rate: u32, crc: u32) -> Result<Arc<Headers>> {",
        "new": "#[cfg(not(target_family = \"wasm\"))]\nfn find_headers(channels: usize, rate: u32, crc: u32) -> Result<Arc<Headers>> {"
      },
      {
        "path": "crates/unbound-bundle/src/fsb5.rs",
        "old": "fn vorbis(sound: &Sound) -> Result<Vec<f32>> {",
        "new": "#[cfg(not(target_family = \"wasm\"))]\nfn vorbis(sound: &Sound) -> Result<Vec<f32>> {"
      }
    ],
    "appends": [
      {
        "path": "crates/unbound-bundle/src/fsb5.rs",
        "text": "\n/// abunpack-web: the browser build links no C, so libvorbis is not there; a Vorbis clip says\n/// why instead of failing to link.\n#[cfg(target_family = \"wasm\")]\nfn vorbis(_sound: &Sound) -> Result<Vec<f32>> {\n    bail!(\"a Vorbis clip is not decoded in the browser build: it needs libvorbis, which is C\")\n}\n"
      }
    ]
  },
  {
    "id": "yaml-blob",
    "title": "`Value::Blob`: a payload stays a range instead of a hexadecimal scalar",
    "why": "A texture's pixels or a mesh's vertex stream is megabytes; the CLI writes it as hex, but a page that lists assets needs the range only, and reads the bytes it shows. The variant is additive: the YAML parser never produces it.",
    "marker": "Blob { offset: usize, length: usize }",
    "edits": [
      {
        "path": "crates/unbound-yaml/src/value.rs",
        "old": "    Seq(Vec<Value>),\n    Map(Map),\n}",
        "new": "    Seq(Vec<Value>),\n    Map(Map),\n    /// Raw bytes kept as their range in the file they were read from instead of a copy.\n    /// Texture pixels and mesh streams are megabytes, and a reader that only lists\n    /// assets does not need them; a viewer reads the range it asks for.\n    Blob { offset: usize, length: usize },\n}"
      },
      {
        "path": "crates/unbound-yaml/src/value.rs",
        "old": "            Value::Null => 0,\n",
        "new": "            Value::Null => 0,\n            Value::Blob { .. } => 0,\n"
      },
      {
        "path": "crates/unbound-yaml/src/value.rs",
        "old": "            Value::Null => {}\n",
        "new": "            Value::Null => {}\n            Value::Blob { .. } => {}\n"
      },
      {
        "path": "crates/unbound-yaml/src/value.rs",
        "old": "    pub fn as_seq(&self) -> Option<&[Value]> {\n        match self {\n            Value::Seq(s) => Some(s),\n            _ => None,\n        }\n    }\n",
        "new": "    pub fn as_seq(&self) -> Option<&[Value]> {\n        match self {\n            Value::Seq(s) => Some(s),\n            _ => None,\n        }\n    }\n\n    /// The range of a payload field, when the reader kept its bytes as a range.\n    pub fn as_blob(&self) -> Option<(usize, usize)> {\n        match self {\n            Value::Blob { offset, length } => Some((*offset, *length)),\n            _ => None,\n        }\n    }\n"
      }
    ],
    "appends": []
  },
  {
    "id": "payload-range",
    "title": "`Payload::Range`: the serialized reader emits Blob ranges on request",
    "why": "`documents_with` keeps byte payloads as hexadecimal, which a page cannot afford. A thread-local carries the mode into the reader instead of a new parameter on every function: upstream keeps its signatures, so a bump does not conflict.",
    "marker": "pub enum Payload",
    "edits": [
      {
        "path": "crates/unbound-bundle/src/serialized.rs",
        "old": "pub const DOCUMENTS_FORMAT_VERSION: u32 = 1;",
        "new": "/// How byte payloads (texture pixels, mesh streams) are kept while an object is read.\n#[derive(Clone, Copy, PartialEq, Eq, Debug)]\npub enum Payload {\n    /// Hexadecimal scalars, as the YAML and JSON exports write them.\n    Hex,\n    /// [`unbound_yaml::Value::Blob`] ranges into the serialized file, read only when\n    /// someone asks for them.\n    Range,\n}\n\nthread_local! {\n    /// The mode the next read uses. The reader functions take no payload argument of\n    /// their own, so upstream keeps its signatures and a bump does not conflict.\n    static PAYLOAD: std::cell::Cell<Payload> = const { std::cell::Cell::new(Payload::Hex) };\n}\n\nfn payload_mode() -> Payload {\n    PAYLOAD.with(std::cell::Cell::get)\n}\n\n/// [`documents_with`], choosing whether payload bytes become hexadecimal or stay as\n/// ranges into the file.\npub fn documents_with_payload(\n    data: &[u8],\n    guid_of: impl Fn(&External) -> String,\n    payload: Payload,\n) -> Result<Vec<unbound_yaml::Document>> {\n    PAYLOAD.with(|mode| mode.set(payload));\n    documents_with(data, guid_of)\n}\n\npub const DOCUMENTS_FORMAT_VERSION: u32 = 1;"
      },
      {
        "path": "crates/unbound-bundle/src/serialized.rs",
        "old": "pub struct Reader<'a> {\n    data: &'a [u8],\n    pub at: usize,\n}",
        "new": "pub struct Reader<'a> {\n    data: &'a [u8],\n    pub at: usize,\n    /// Where this object starts in the serialized file, so a payload range can be\n    /// expressed in the file's own offsets.\n    base: usize,\n}"
      },
      {
        "path": "crates/unbound-bundle/src/serialized.rs",
        "old": "    pub fn new(data: &'a [u8]) -> Self {\n        Reader { data, at: 0 }\n    }\n",
        "new": "    pub fn new(data: &'a [u8]) -> Self {\n        Reader {\n            data,\n            at: 0,\n            base: 0,\n        }\n    }\n\n    fn with(data: &'a [u8], base: usize) -> Self {\n        Reader {\n            data,\n            at: 0,\n            base,\n        }\n    }\n\n    /// Payload bytes just taken by [`Reader::bytes`]: a range, or hexadecimal.\n    fn bytes_payload(&self, bytes: &[u8]) -> Value {\n        match payload_mode() {\n            Payload::Hex => Value::Scalar(encode_hex(bytes)),\n            Payload::Range => Value::Blob {\n                offset: self.base + self.at - bytes.len(),\n                length: bytes.len(),\n            },\n        }\n    }\n\n    /// Takes a payload field of `count` bytes.\n    fn payload(&mut self, count: usize) -> Result<Value> {\n        let bytes = self.bytes(count)?;\n        Ok(self.bytes_payload(bytes))\n    }\n"
      },
      {
        "path": "crates/unbound-bundle/src/serialized.rs",
        "old": "            .context(\"the object lies outside the file\")?;\n        let mut r = Reader::new(slice);",
        "new": "            .context(\"the object lies outside the file\")?;\n        let mut r = Reader::with(slice, o.offset);"
      },
      {
        "path": "crates/unbound-bundle/src/serialized.rs",
        "old": "        Value::Scalar(encode_hex(r.bytes(count)?))",
        "new": "        r.payload(count)?"
      },
      {
        "path": "crates/unbound-bundle/src/serialized.rs",
        "old": "            } else {\n                Value::Scalar(encode_hex(bytes))\n            }",
        "new": "            } else {\n                r.bytes_payload(bytes)\n            }"
      }
    ],
    "appends": []
  },
  {
    "id": "raw-documents",
    "title": "`Archive::raw_documents`: a file's objects without the CLI conversions",
    "why": "`Archive::documents` inlines a texture's pixels and a mesh's streams, which is what the CLI writes to disk and exactly what a page must not do while listing assets.",
    "marker": "abunpack-web: a file's objects as read",
    "edits": [
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "use crate::serialized::{External, SerializedFile, SerializedFileIndex};",
        "new": "use crate::serialized::{External, Payload, SerializedFile, SerializedFileIndex};"
      },
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "    /// Reads only the metadata objects (`AssetBundle` class 142 and `MonoScript` class 115) of a",
        "new": "    /// abunpack-web: a file's objects as read, without the texture/mesh/shader conversions\n    /// `documents` applies, and with payload bytes kept as ranges when `payload` asks for\n    /// them. Listing assets needs names, classes and references, not decoded pixels.\n    ///\n    /// Also the size each object takes in the file, by path id: the catalog shows what an\n    /// asset costs, and that is `o.size` of the object plus whatever stream it points at.\n    pub fn raw_documents(\n        &self,\n        path: &str,\n        payload: Payload,\n    ) -> Result<(Vec<unbound_yaml::Document>, Vec<(i64, usize)>)> {\n        let data = self.file_bytes(path)?;\n        let sizes = crate::serialized::objects(&data)?\n            .into_iter()\n            .map(|(path_id, _, size)| (path_id, size))\n            .collect();\n        let docs =\n            crate::serialized::documents_with_payload(&data, external_reference, payload)?;\n        Ok((docs, sizes))\n    }\n\n    /// Reads only the metadata objects (`AssetBundle` class 142 and `MonoScript` class 115) of a"
      }
    ],
    "appends": []
  },
  {
    "id": "open-progress",
    "title": "`*_with` readers report how much has been decompressed",
    "why": "One LZMA bundle is one block: the page can only show progress from inside it, so the decompressors take a `(done, total)` callback. The plain functions stay and delegate with a no-op, so upstream callers are untouched.",
    "marker": "fn content_from_blocks_with",
    "edits": [
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "#[cfg(feature = \"native-lzma\")]\nfn decompress_lzma_into(data: &[u8], dst: &mut [u8]) -> Result<()> {",
        "new": "#[cfg(feature = \"native-lzma\")]\nfn decompress_lzma_into(\n    data: &[u8],\n    dst: &mut [u8],\n    progress: &mut dyn FnMut(u64, u64),\n) -> Result<()> {"
      },
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "            dst.len()\n        );\n    }\n    Ok(())\n}\n\n/// Pure-Rust LZMA1 UnityFS block fallback",
        "new": "            dst.len()\n        );\n    }\n    progress(dst.len() as u64, dst.len() as u64);\n    Ok(())\n}\n\n/// Pure-Rust LZMA1 UnityFS block fallback"
      },
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "fn decompress_into(data: &[u8], compression: u32, dst: &mut [u8]) -> Result<()> {\n    match compression {",
        "new": "fn decompress_into(data: &[u8], compression: u32, dst: &mut [u8]) -> Result<()> {\n    decompress_into_with(data, compression, dst, &mut |_, _| {})\n}\n\n/// [`decompress_into`], reporting `(done, total)` of the bytes written so far.\nfn decompress_into_with(\n    data: &[u8],\n    compression: u32,\n    dst: &mut [u8],\n    progress: &mut dyn FnMut(u64, u64),\n) -> Result<()> {\n    match compression {"
      },
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "        1 => decompress_lzma_into(data, dst),",
        "new": "        1 => decompress_lzma_into(data, dst, progress),"
      },
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "                    dst.len()\n                );\n            }\n            Ok(())\n        }",
        "new": "                    dst.len()\n                );\n            }\n            progress(dst.len() as u64, dst.len() as u64);\n            Ok(())\n        }"
      },
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "    pub fn content(&self, data: &[u8], crc: u32) -> Result<Vec<u8>> {\n        let blocks_slice = data.get(self.data_start..).context(\"truncated bundle\")?;\n        self.content_from_blocks(blocks_slice, crc)\n    }\n",
        "new": "    pub fn content(&self, data: &[u8], crc: u32) -> Result<Vec<u8>> {\n        self.content_with(data, crc, &mut |_, _| {})\n    }\n\n    /// [`Layout::content`], reporting `(done, total)` of the uncompressed bytes.\n    pub fn content_with(\n        &self,\n        data: &[u8],\n        crc: u32,\n        progress: &mut dyn FnMut(u64, u64),\n    ) -> Result<Vec<u8>> {\n        let blocks_slice = data.get(self.data_start..).context(\"truncated bundle\")?;\n        self.content_from_blocks_with(blocks_slice, crc, progress)\n    }\n"
      },
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "    pub fn content_from_blocks(&self, blocks_data: &[u8], crc: u32) -> Result<Vec<u8>> {\n        let mut total_uncompressed = 0usize;",
        "new": "    pub fn content_from_blocks(&self, blocks_data: &[u8], crc: u32) -> Result<Vec<u8>> {\n        self.content_from_blocks_with(blocks_data, crc, &mut |_, _| {})\n    }\n\n    /// [`Layout::content_from_blocks`], reporting `(done, total)` of the uncompressed\n    /// bytes after every block; a single-block LZMA archive also reports from inside it.\n    pub fn content_from_blocks_with(\n        &self,\n        blocks_data: &[u8],\n        crc: u32,\n        progress: &mut dyn FnMut(u64, u64),\n    ) -> Result<Vec<u8>> {\n        let mut total_uncompressed = 0usize;"
      },
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "                return Ok(stream);",
        "new": "                progress(total_uncompressed as u64, total_uncompressed as u64);\n                return Ok(stream);"
      },
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "            let dst = &mut stream[out_at..out_at + unpacked_len];\n            decompress_into(bytes, (block.flags & 0x3f) as u32, dst)?;",
        "new": "            let dst = &mut stream[out_at..out_at + unpacked_len];\n            decompress_into_with(bytes, (block.flags & 0x3f) as u32, dst, progress)?;"
      },
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "            out_at += unpacked_len;\n        }",
        "new": "            out_at += unpacked_len;\n            progress(out_at as u64, total_uncompressed as u64);\n        }"
      },
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "    /// Opens a UnityFS archive from a borrowed byte slice.",
        "new": "    /// [`Archive::open_bytes`], reporting `(done, total)` of the uncompressed bytes while\n    /// a block (an LZMA bundle is one big block) is decompressed.\n    pub fn open_bytes_with(\n        data: Vec<u8>,\n        crc: u32,\n        progress: &mut dyn FnMut(u64, u64),\n    ) -> Result<Self> {\n        let layout = Layout::read(&data)?;\n        let (_, total_uncompressed) = layout.validate(data.len() as u64)?;\n        let can_lazy = crc == 0\n            && total_uncompressed > LAZY_ARCHIVE_THRESHOLD\n            && layout\n                .blocks\n                .iter()\n                .all(|b| matches!(b.flags & 0x3f, 0 | 2 | 3));\n        if can_lazy {\n            let chunked =\n                ChunkedArchive::new(&layout, total_uncompressed, ChunkSource::Memory(data.into()));\n            // Nothing is decompressed yet: the blocks are read on demand.\n            progress(total_uncompressed, total_uncompressed);\n            return Ok(Self::with_storage(\n                layout.unity_version,\n                layout.nodes,\n                ArchiveStorage::Chunked(chunked),\n            ));\n        }\n        let stream = layout.content_with(&data, crc, progress)?;\n        Ok(Self::with_storage(\n            layout.unity_version,\n            layout.nodes,\n            ArchiveStorage::Eager(stream),\n        ))\n    }\n\n    /// Opens a UnityFS archive from a borrowed byte slice."
      }
    ],
    "appends": []
  },
  {
    "id": "lzma-rust2",
    "title": "LZMA blocks decode through `lzma-rust2`",
    "why": "The pure-Rust fallback upstream uses (`lzma-rs`) is about twice as slow, and it cannot report progress: `lzma-rust2` writes straight into the output slice in chunks, which is what makes a 500 MB bundle's progress bar move. The desktop path (native-lzma) keeps liblzma.",
    "marker": "lzma_rust2::LzmaReader",
    "edits": [
      {
        "path": "crates/unbound-bundle/Cargo.toml",
        "old": "lzma-rs = \"0.3\"",
        "new": "lzma-rs = \"0.3\"\n# abunpack-web: the pure-Rust decoder the browser build uses (see tools/unbound_changes.mjs).\nlzma-rust2 = \"0.26.1\""
      },
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "/// Pure-Rust LZMA1 UnityFS block fallback when `native-lzma` is disabled (lightweight/mobile builds).\n#[cfg(not(feature = \"native-lzma\"))]\nfn decompress_lzma_into(data: &[u8], dst: &mut [u8]) -> Result<()> {\n    let mut out = Vec::with_capacity(dst.len());\n    let options = lzma_rs::decompress::Options {\n        unpacked_size: lzma_rs::decompress::UnpackedSize::UseProvided(Some(dst.len() as u64)),\n        ..Default::default()\n    };\n    lzma_rs::lzma_decompress_with_options(&mut std::io::Cursor::new(data), &mut out, &options)\n        .map_err(|e| anyhow::anyhow!(\"an LZMA block does not decompress: {e}\"))?;\n    if out.len() != dst.len() {\n        bail!(\n            \"an LZMA block does not decompress: expected {} bytes, got {}\",\n            dst.len(),\n            out.len()\n        );\n    }\n    dst.copy_from_slice(&out);\n    Ok(())\n}",
        "new": "/// Pure-Rust LZMA1 UnityFS block when `native-lzma` is disabled (the WebAssembly build):\n/// the first five bytes are the standard `.lzma` properties (lc/lp/pb and the dictionary\n/// size), the rest is the raw stream. `lzma-rust2` writes straight into `dst`.\n#[cfg(not(feature = \"native-lzma\"))]\nfn decompress_lzma_into(\n    data: &[u8],\n    dst: &mut [u8],\n    progress: &mut dyn FnMut(u64, u64),\n) -> Result<()> {\n    use std::io::Read;\n\n    if data.len() < 5 {\n        bail!(\"an LZMA block does not decompress: truncated properties header\");\n    }\n    let props = data[0];\n    let dict_size = u32::from_le_bytes([data[1], data[2], data[3], data[4]]);\n    let mut input = data.get(5..).context(\"an LZMA block without a stream\")?;\n    let mut reader = lzma_rust2::LzmaReader::new_with_props(\n        &mut input,\n        dst.len() as u64,\n        props,\n        dict_size,\n        None,\n    )\n    .map_err(|e| anyhow::anyhow!(\"an LZMA block does not decompress: {e}\"))?;\n    // Read in chunks so a five-second block still moves a progress bar.\n    const CHUNK: usize = 4 * 1024 * 1024;\n    let total = dst.len() as u64;\n    let mut filled = 0usize;\n    while filled < dst.len() {\n        let end = (filled + CHUNK).min(dst.len());\n        reader\n            .read_exact(&mut dst[filled..end])\n            .map_err(|e| anyhow::anyhow!(\"an LZMA block does not decompress: {e}\"))?;\n        filled = end;\n        progress(filled as u64, total);\n    }\n    Ok(())\n}"
      }
    ],
    "appends": []
  },
  {
    "id": "blob-writer",
    "title": "the serialized-file writer accepts a payload range",
    "why": "`Value::Blob` makes the writer's schema inference non-exhaustive. The writer is not used here (a page reads, it does not write), and a range has no bytes to write, so it is described as typeless raw data - the shape the reader produces for those fields.",
    "marker": "FieldSchema::TypelessData,\n        Value::Scalar(_) => match field_name {",
    "edits": [
      {
        "path": "crates/unbound-bundle/src/serialized.rs",
        "old": "        Value::Null => FieldSchema::Null,\n        Value::Scalar(_) => match field_name {",
        "new": "        Value::Null => FieldSchema::Null,\n        // abunpack-web: a payload range is the reader's form of raw bytes.\n        Value::Blob { .. } => FieldSchema::TypelessData,\n        Value::Scalar(_) => match field_name {"
      }
    ],
    "appends": []
  },
  {
    "id": "fsb5-imports",
    "title": "the FSB5 imports the wasm build no longer needs are compiled out with it",
    "why": "Gating the Vorbis decoder leaves `HashMap`, `Arc`, `Mutex` and `OnceLock` unused on wasm; the imports are gated the same way so the build stays warning-free.",
    "marker": "#[cfg(not(target_family = \"wasm\"))]\nuse std::sync::{Arc, Mutex, OnceLock};",
    "edits": [
      {
        "path": "crates/unbound-bundle/src/fsb5.rs",
        "old": "use std::collections::HashMap;",
        "new": "#[cfg(not(target_family = \"wasm\"))]\nuse std::collections::HashMap;"
      },
      {
        "path": "crates/unbound-bundle/src/fsb5.rs",
        "old": "use std::sync::{Arc, Mutex, OnceLock};",
        "new": "#[cfg(not(target_family = \"wasm\"))]\nuse std::sync::{Arc, Mutex, OnceLock};"
      }
    ],
    "appends": []
  },
  {
    "id": "serialized-mesh-bundle",
    "title": "the serialized mesh decoder is available in the bundle build",
    "why": "The browser decodes `m_CompressedMesh` through `unbound_assets::serialized_mesh::read_mesh`, but the module is gated behind `full`, which pulls the desktop C dependencies. Under `bundle` only the `SerializedMeshImporter` wrapper needs `Importer` and `SerializedFile`, so the decoder is exposed for both and the wrapper stays `full`-only.",
    "marker": "#[cfg(any(feature = \"full\", feature = \"bundle\"))]\npub mod serialized_mesh;",
    "edits": [
      {
        "path": "crates/unbound-assets/src/lib.rs",
        "old": "#[cfg(feature = \"full\")]\npub mod serialized_mesh;",
        "new": "#[cfg(any(feature = \"full\", feature = \"bundle\"))]\npub mod serialized_mesh;"
      },
      {
        "path": "crates/unbound-assets/src/serialized_mesh.rs",
        "old": "use crate::{Importer, serialized::SerializedFile};\nuse anyhow::{Context, Result, bail};\nuse serde::{Deserialize, Serialize};\nuse std::path::Path;\nuse unbound_yaml::Value;",
        "new": "#[cfg(feature = \"full\")]\nuse crate::serialized::SerializedFile;\n#[cfg(feature = \"full\")]\nuse crate::Importer;\nuse anyhow::{Context, Result, bail};\nuse serde::{Deserialize, Serialize};\n#[cfg(feature = \"full\")]\nuse std::path::Path;\nuse unbound_yaml::Value;"
      },
      {
        "path": "crates/unbound-assets/src/serialized_mesh.rs",
        "old": "/// The mesh `path_id` of a serialized file.\npub struct SerializedMeshImporter {",
        "new": "/// The mesh `path_id` of a serialized file.\n#[cfg(feature = \"full\")]\npub struct SerializedMeshImporter {"
      },
      {
        "path": "crates/unbound-assets/src/serialized_mesh.rs",
        "old": "impl Importer for SerializedMeshImporter {",
        "new": "#[cfg(feature = \"full\")]\nimpl Importer for SerializedMeshImporter {"
      }
    ],
    "appends": []
  },
  {
    "id": "crc-scratch-warning",
    "title": "the CRC verification scratch buffer does not warn off Unix",
    "why": "`CrcSpanSource::read_span` uses its `scratch` buffer only in the `#[cfg(unix)]` file arm, so the WebAssembly and Windows builds warn that the parameter is unused. Upstream code is left intact; only the lint is allowed on that function.",
    "marker": "// abunpack-web: the WebAssembly build has no Unix file arm",
    "edits": [
      {
        "path": "crates/unbound-bundle/src/bundle.rs",
        "old": "impl CrcSpanSource<'_> {\n    fn read_span<'s>(&'s self, rel: u64, len: usize, scratch: &'s mut Vec<u8>) -> Result<&'s [u8]> {",
        "new": "impl CrcSpanSource<'_> {\n    // abunpack-web: the WebAssembly build has no Unix file arm, so `scratch` is unused there.\n    #[allow(unused_variables)]\n    fn read_span<'s>(&'s self, rel: u64, len: usize, scratch: &'s mut Vec<u8>) -> Result<&'s [u8]> {"
      }
    ],
    "appends": []
  }
];
;

/** Reads a file as LF-only text, remembering the line ending it uses on disk. */
function read(path) {
  const text = readFileSync(join(UNBOUND, path), "utf8");
  return { text: text.replace(/\r\n/g, "\n"), crlf: text.includes("\r\n") };
}

function write(path, text, crlf) {
  writeFileSync(join(UNBOUND, path), crlf ? text.replace(/\n/g, "\r\n") : text, "utf8");
}

function isApplied(change) {
  return change.edits.some((edit) => read(edit.path).text.includes(change.marker));
}

function occurrences(text, needle) {
  let count = 0;
  let at = text.indexOf(needle);
  while (at !== -1) {
    count += 1;
    at = text.indexOf(needle, at + needle.length);
  }
  return count;
}

/** Returns "applied" or "already"; throws an Error naming the anchor that no longer matches. */
function applyChange(change, dryRun) {
  if (isApplied(change)) return "already";

  /** @type {Map<string, {text: string, crlf: boolean}>} */
  const files = new Map();
  for (const edit of change.edits) {
    if (!files.has(edit.path)) files.set(edit.path, read(edit.path));
    const file = files.get(edit.path);
    const count = occurrences(file.text, edit.old);
    if (count !== 1) {
      throw new Error(
        `${change.id}: expected exactly one \`${edit.path}\` anchor, found ${count}:\n` +
          `--- anchor ---\n${edit.old}\n--------------`,
      );
    }
    file.text = file.text.replace(edit.old, () => edit.new);
  }
  for (const addition of change.appends) {
    if (!files.has(addition.path)) files.set(addition.path, read(addition.path));
    const file = files.get(addition.path);
    file.text = `${file.text.replace(/\n+$/, "")}\n${addition.text}`;
  }
  if (!dryRun) {
    for (const [path, file] of files) write(path, file.text, file.crlf);
  }
  return "applied";
}

const USAGE = `usage:
  node tools/unbound_changes.mjs --check     what is applied, what is not, what broke
  node tools/unbound_changes.mjs --apply     apply what is missing
  node tools/unbound_changes.mjs --list      the ids and titles`;

function main(argv) {
  const mode = argv[2] ?? "--check";

  if (mode === "--list") {
    for (const change of CHANGES) {
      console.log(`${change.id.padEnd(16)} ${change.title}`);
    }
    return 0;
  }
  if (mode !== "--check" && mode !== "--apply") {
    console.log(USAGE);
    return 2;
  }
  if (!existsSync(join(UNBOUND, "crates"))) {
    console.error("unbound/ is not checked out: git submodule update --init unbound");
    return 1;
  }

  let failures = 0;
  for (const change of CHANGES) {
    let status;
    try {
      status = applyChange(change, mode === "--check");
    } catch (error) {
      failures += 1;
      console.log(`  FAIL  ${change.id.padEnd(16)} ${error.message}`);
      continue;
    }
    const mark =
      status === "already" ? "already" : mode === "--check" ? "would apply" : "applied";
    console.log(`  ${mark.padEnd(12)} ${change.id.padEnd(16)} ${change.title}`);
  }

  if (failures) {
    console.log(`\n${failures} change(s) could not be anchored; re-read the file and update the edit.`);
    return 1;
  }
  return 0;
}

process.exit(main(process.argv));
