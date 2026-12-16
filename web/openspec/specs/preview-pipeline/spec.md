# Preview Pipeline

## Purpose

Every asset needs a preview, but previews are expensive: a 2048² texture is 16 MB of pixels and a
model thumbnail needs a WebGL frame. This spec fixes the lazy scheme: small previews for everything,
expensive ones only for what the user sees, with a queue, a pool and eviction.

## Requirements

### Requirement: Only visible cards SHALL be computed eagerly

An expensive preview (full texture decode, model frame render) SHALL be produced only for cards the
user can see. Scrolling SHALL enqueue newly visible cards, and cards that leave the viewport MUST NOT
keep holding resources. A card that was removed from the grid — the catalog was rebuilt, or a detail
view hid it — is not a card that scrolled away: its preview SHALL stay cached and a pending texture
pass SHALL keep its scene, so coming back shows the same cards instead of starting over from the flat
frame.

#### Scenario: Scrolling the catalog

- **WHEN** the user scrolls to new cards
- **THEN** their previews are computed in turn and appear as they become ready

#### Scenario: A card leaves the viewport

- **WHEN** a card scrolls out of view before its preview is ready
- **THEN** its job is cancelled and enqueued again if the card returns

#### Scenario: Back from a detail view

- **WHEN** the user opens an asset full screen and returns to the catalog
- **THEN** every card shows the preview it had, without going back to a flat model frame

### Requirement: Model previews SHALL be produced before any textures

The pipeline SHALL produce a frame of every visible model with the material factors first. Only when
that queue is empty SHALL the textures of those models be read, from a separate list, and each
preview replaced by its textured frame. The flat frames MUST be painted before the texture phase
starts; a failed texture pass leaves the flat frame.

#### Scenario: A grid of models

- **WHEN** several model cards are visible
- **THEN** all of them show their shape first, and the textures arrive afterwards, model by model

#### Scenario: A card leaves before its textures

- **WHEN** a model card scrolls away while its textures still wait in the list
- **THEN** its scene is released and its preview dropped, so returning rebuilds it

#### Scenario: The texture pass fails

- **WHEN** a model's textures cannot be read
- **THEN** its flat frame stays and the other previews continue

### Requirement: The pipeline SHALL be sequential and non-blocking

Previews SHALL be computed one at a time, without blocking the interface and without competing for
the WebGL context. While the detail viewer is open the preview queue SHALL pause.

#### Scenario: A model is open

- **WHEN** the user opens a model full screen
- **THEN** the preview queue starts no new jobs, so the viewer keeps the GPU

#### Scenario: Back to the catalog

- **WHEN** the user returns to the catalog
- **THEN** the queue resumes where it stopped

### Requirement: Every asset SHALL have a small preview

Each asset SHALL have a compact preview (downscaled copy for a texture, 256×256 frame for a model,
an icon with duration for audio, the first lines for text, an icon with size for binary). Small
previews SHALL be cached in a bounded pool.

#### Scenario: The pool is full

- **WHEN** the number of retained small previews reaches the pool limit
- **THEN** the oldest are freed and recomputed from the already-open session without re-parsing the
  bundles

#### Scenario: A text asset

- **WHEN** the card belongs to a text asset
- **THEN** its preview is the first lines of the text, with no WebGL resources created

### Requirement: Previews SHALL not keep full-resolution data

Full pixels MUST be released once a preview exists; the viewer requests them again when an asset is
opened. For models only the preview image SHALL be kept, never the scene.

#### Scenario: A texture after its preview

- **WHEN** a texture preview is built and the card leaves the viewport
- **THEN** the full RGBA data of that texture is no longer retained

### Requirement: The user SHALL see progress and failures

The status SHALL show how many previews are done out of the queued ones, and a failed preview MUST
show its reason (unsupported format, read error) without stopping the queue.

#### Scenario: Unsupported texture format

- **WHEN** a texture uses a format the core cannot convert
- **THEN** its card shows the kind and the reason, and other previews keep computing
