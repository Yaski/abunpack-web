# The edits this project makes to Unbound

`unbound/` is a git submodule pinned to a commit of
[ShayperCool/unbound](https://github.com/ShayperCool/unbound). It is never committed with local
changes: what this project needs on top of upstream lives in `tools/unbound_changes.mjs` and is
applied to the submodule's working tree by `tools/bootstrap.mjs`. `git -C unbound diff` is therefore
always exactly this project's delta against upstream — which is also how to see whether a bump broke
something.

## Why edits and not a patch file

A unified diff applies only to the exact bytes it was made against. The submodule is bumped
regularly (upstream is active), and any upstream change near one of our hunks turns the patch into a
merge conflict in a file we do not own.

Every change is instead:

- **a marker** — a string that exists only after the change is in place (`"Memory(Vec<u8>)"`);
- **one or more exact-text replacements**, each required to match exactly once, anchored on code a
  reader recognises rather than on line numbers.

Applying is idempotent (`--check` reports `already`), and a bump produces one of two outcomes: the
anchor still matches and the change applies, or the anchor is gone and the tool prints it, so the
edit can be re-anchored in minutes. The tool never forces a change.

## The changes

| id | file | what and why |
|---|---|---|
| `wasm-build` | `unbound-bundle/build.rs` | Return before `cc` runs when the target family is `wasm`: the vendored libvorbis has no wasm toolchain. |
| `fsb5-vorbis` | `unbound-bundle/src/fsb5.rs` | Compile the C-backed Vorbis decoder out and add a `vorbis()` that answers with the reason. The page names the codec instead of playing silence, as the `audio-player` spec says. |
| `yaml-blob` | `unbound-yaml/src/value.rs` | `Value::Blob { offset, length }` plus `as_blob()`, `heap_size`/`shrink_to_fit` arms. A payload field stays a range into the file: 89 MB of texture pixels must not become 178 MB of hexadecimal text. Additive: the YAML parser never produces it. |
| `payload-range` | `unbound-bundle/src/serialized.rs` | `Payload::{Hex, Range}` and `documents_with_payload`. The mode travels in a thread-local instead of a new parameter on every reader function, so upstream keeps its signatures. `Reader` gains the object's base offset and turns payload bytes into a `Blob`. |
| `raw-documents` | `unbound-bundle/src/bundle.rs` | `Archive::raw_documents(path, Payload)` returning the documents and each object's stored size: the same read without the CLI's texture/mesh inlining, which would copy hundreds of megabytes into a listing. |
| `open-progress` | `unbound-bundle/src/bundle.rs` | `Layout::content_with`, `content_from_blocks_with`, `decompress_into_with`, `Archive::open_bytes_with`: the same readers reporting `(done, total)`. One LZMA bundle is one block, so the callback also fires from inside it (the progress bar). The plain functions delegate with a no-op, so upstream callers are untouched. |
| `lzma-rust2` | `unbound-bundle/src/bundle.rs`, `Cargo.toml` | The pure-Rust LZMA path decodes with `lzma-rust2` straight into the output slice: twice as fast as `lzma-rs`, and it can report progress every 4 MB. The desktop path (`native-lzma`, static liblzma) is untouched. |
| `blob-writer` | `unbound-bundle/src/serialized.rs` | `Blob` makes the writer's schema inference non-exhaustive; a range is described as typeless raw data. The writer is not used by a page. |
| `fsb5-imports` | `unbound-bundle/src/fsb5.rs` | Gate the imports the compiled-out Vorbis code leaves behind, so the build has no warnings. |
| `crc-scratch-warning` | `unbound-bundle/src/bundle.rs` | Allow the unused `scratch` parameter on `CrcSpanSource::read_span`: the file arm that uses it is `#[cfg(unix)]`, so the WebAssembly and Windows builds would otherwise warn. |
| `serialized-mesh-bundle` | `unbound-assets/src/lib.rs`, `serialized_mesh.rs` | Expose `unbound_assets::serialized_mesh::read_mesh` in the lightweight `bundle` build so the browser can decode `m_CompressedMesh` without pulling the desktop `full` C dependencies; the `SerializedMeshImporter` wrapper stays `full`-only. |

`node tools/unbound_changes.mjs --list` prints the same list from the script itself; the script is
the source of truth, this table is the intent.

## Updating the submodule

```bash
git -C unbound fetch origin
git -C unbound log --oneline -5 origin/main
git -C unbound checkout <new pinned commit>
node tools/unbound_changes.mjs --check     # already / would apply / FAIL with the lost anchor
```

A `FAIL` names the change and prints the anchor it could not find: open the file, find the code the
change describes, adjust the edit in `tools/unbound_changes.mjs`, run `--apply`, then build and open
the page:

1. `node tools/build-wasm.mjs` — the module builds with no warnings.
2. `npm run build` in `web/` — types and page build.
3. Open the page, load a bundle set, walk a texture, a model and a clip.

Then commit the new submodule commit (`git add unbound`) together with any edit that had to be
re-anchored. The step-by-step version for an agent is
[`web/.agents/skills/update-unbound/SKILL.md`](../web/.agents/skills/update-unbound/SKILL.md).

## Why the payload mode is a thread-local

`documents_with` is upstream API called from upstream code; threading a `Payload` argument through
`read` → `read_with_tables` → `read_node` → `read_referenced` would rewrite signatures we do not
own and conflict on every bump. The module is single-threaded by construction (wasm32 with no
threads), and the mode is set immediately before the upstream call:

```rust
PAYLOAD.with(|mode| mode.set(payload));
documents_with(data, guid_of)
```

The cost is one cell read per payload field; the benefit is that upstream's reader stays
byte-for-byte upstream.
