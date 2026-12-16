# Wasm Bridge

## Purpose

The unpacking core (UnityFS, `SerializedFile`, documents, textures, scenes, audio) runs as
WebAssembly and talks to the page through one typed interface. This spec fixes that interface: what
the UI may call, how data arrives, how failures are reported, and which browser memory constraints
hold.

## Requirements

### Requirement: The core SHALL be a pure-Rust WebAssembly module

The module SHALL build for `wasm32-unknown-unknown` without C dependencies, without a filesystem and
without threads; building it MUST NOT require `wasi-sdk` or Emscripten. All input and output SHALL
be bytes and strings passed through `wasm-bindgen`.

#### Scenario: Building without a C toolchain

- **WHEN** the core is compiled for the wasm target
- **THEN** the dependency graph contains no C crates (`libvorbis`, `libz-sys`, `liblzma`,
  `lz4-sys`), and the `.wasm` stays below 3 MB after `wasm-opt -Oz`

#### Scenario: No filesystem access

- **WHEN** the module receives a bundle
- **THEN** it works on the passed bytes in memory and never touches paths, directories or disks

### Requirement: A session SHALL own every opened bundle

`Session::open` SHALL accept the names and bytes of every selected file at once, so that
`bundle:CAB-…` references resolve across the set. The session SHALL expose metadata, the object
inventory, documents, texture pixels, scenes and audio on demand.

#### Scenario: Opening a set with a dependency

- **WHEN** two bundles are passed and one depends on the other
- **THEN** objects in the dependent bundle resolve references into the second bundle, and the
  metadata lists the dependency

#### Scenario: Closing a session

- **WHEN** the user closes the set
- **THEN** every buffer of the session is released and further calls report an error

### Requirement: Opening SHALL report its phases

`Session::open` SHALL accept a progress callback and call it for each opening phase — unpacking a
bundle, then reading the objects of a serialized file — with the number of steps done and the total.
Unpacking SHALL also report the bytes decoded so far, so a single large block (an LZMA bundle is one
block) moves the page's progress bar instead of staying still for seconds.

#### Scenario: A large set

- **WHEN** a 60 MB set is opened in the worker
- **THEN** the callback reports both phases with their counts while the page never blocks

#### Scenario: One big block

- **WHEN** a bundle's LZMA block expands to 89 MB
- **THEN** the callback reports the decoded bytes in steps (about every 4 MB), so the page can show a
  moving percentage of that file

#### Scenario: No callback

- **WHEN** the caller passes no callback
- **THEN** opening behaves exactly as before

### Requirement: The bridge SHALL report failures instead of hiding them

Read errors SHALL come back structured (problem and object). A file that does not read MUST NOT
abort the whole session or hide the rest of the set.

#### Scenario: One file fails to parse

- **WHEN** one serialized file cannot be decoded
- **THEN** the session still opens, the other files stay available, and the error is reported with
  the file name and the reason

#### Scenario: Compressed mesh

- **WHEN** a mesh keeps its data in `m_CompressedMesh`
- **THEN** the model is shown without geometry and the report names Mesh Compression with its level

### Requirement: The core SHALL run in a Web Worker

Parsing bundles and building payloads SHALL happen in a Web Worker, and the page MUST NOT block
while a session opens or a heavy asset is prepared. Large buffers SHALL be transferred, not copied.

#### Scenario: A 50 MB bundle

- **WHEN** the user loads a 50 MB bundle
- **THEN** the page stays responsive, progress is visible, and payloads arrive without an extra copy

### Requirement: Opening SHALL not copy or decode payloads

Building the inventory SHALL read only the fields that classify an object (its class, name and
references) and MUST NOT copy, decode or hexadecimal-encode pixel and vertex payloads. A payload
SHALL stay in the archive as a byte range and SHALL be read when a viewer asks for a level, a mesh
or a stream.

#### Scenario: A bundle with inline atlases

- **WHEN** a bundle stores 2048² and 4096² atlases inside its serialized objects
- **THEN** opening lists its assets without decoding or hex-encoding the pixels, and viewing an atlas
  reads only the level on screen

#### Scenario: A mesh in a stream

- **WHEN** a mesh keeps its vertices in a `.resS` stream
- **THEN** the range is read when the model opens, and the asset list never touches it

#### Scenario: A texture that is block-compressed

- **WHEN** a texture is stored as DXT/BC/ETC/ASTC
- **THEN** the level selected in the viewer is the only one decoded, at the size the viewer shows

### Requirement: A scene SHALL arrive in two passes

The session SHALL deliver a model's geometry without its textures, and then its textures alone, so
the page can draw the shape while the pixels are still being decoded. The texture pass MUST NOT
rebuild the meshes.

#### Scenario: Geometry first

- **WHEN** the page asks for a scene without images
- **THEN** the package holds nodes, meshes and material factors, and no images

#### Scenario: Textures second

- **WHEN** the page asks for the same scene's images
- **THEN** it receives the image descriptors with their bytes, and no meshes are built

### Requirement: Memory limits SHALL be respected

The session SHALL deliver heavy data on demand and SHALL allow releasing it; the total size of
retained pixels and scene buffers SHALL be bounded by a setting and stay within a safe wasm32
footprint.

#### Scenario: Thirteen 2048² atlases

- **WHEN** a bundle with 13 atlases is open and the user views them one by one
- **THEN** only visible and recent textures remain in memory, while releases never re-parse the
  archive

#### Scenario: Exceeding the limit

- **WHEN** more data is requested than the limit allows
- **THEN** the oldest heavy payloads are dropped and the request still completes
