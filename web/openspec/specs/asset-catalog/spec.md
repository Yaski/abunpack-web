# Asset Catalog

## Purpose

The catalog turns bundle contents into the list of assets a user can inspect. This spec covers
loading a set, the bundle/file tree, what the catalog shows, how the tree and the type filter narrow
it, how it can be ordered and laid out, and how asset kinds are classified.

## Requirements

### Requirement: The user SHALL load one or more bundle files

The page SHALL accept several bundle files at once (multiple selection or drag and drop) and load
them as one set. Only bundles SHALL be added: a file named `*.bundle` or carrying no extension (the
default Unity bundle name). A `.manifest`, a `.meta`, an image or any other sidecar MUST be ignored
when selecting, and a file that is not a UnityFS archive MUST NOT break loading: it is skipped with a
message.

#### Scenario: Two related bundles

- **WHEN** two bundle files are selected
- **THEN** the status shows the number of bundles and assets, and references between the bundles
  resolve

#### Scenario: Sidecars in the selection

- **WHEN** the user selects bundles together with a `.manifest` or a `.meta` file
- **THEN** only the bundles are added and the dialog says how many files were ignored

#### Scenario: An unrelated file

- **WHEN** one of the selected files is not a UnityFS archive
- **THEN** it is skipped, the rest is processed, and the status carries a warning

### Requirement: Opening a set SHALL show progress

While a set is being opened the page SHALL show which phase runs (unpacking a bundle, reading the
objects of a serialized file), how many steps are done out of the total and an estimate of the time
left. The bar SHALL move smoothly inside one large bundle: the percentage of the file being unpacked,
weighted by the files' sizes, rather than jumping per bundle. The interface MUST stay responsive: the
work happens in the worker and the dialog stays usable.

#### Scenario: Two bundles

- **WHEN** two bundles are opened
- **THEN** the progress bar moves through unpacking both and through reading their serialized files

#### Scenario: One large bundle

- **WHEN** a bundle takes several seconds to unpack or to read
- **THEN** the dialog names the bundle, shows the percentage unpacked of that file, the estimate of
  the time left shrinks, and the page keeps painting

### Requirement: The opened set SHALL be closable

A close action SHALL release the session and return the page to its empty state, and a new set SHALL
open afterwards without a reload.

#### Scenario: Closing a set

- **WHEN** the user presses "Close"
- **THEN** the viewer, the tree and the catalog are cleared, the status says no bundles are loaded,
  and the session's buffers are released

#### Scenario: Opening after closing

- **WHEN** the user opens another set after closing
- **THEN** it opens normally and shows nothing from the previous set

### Requirement: The catalog scroll SHALL survive opening an asset

Opening an asset from the grid and returning SHALL keep the grid's scroll position, together with
the tree selection and the previews.

#### Scenario: Coming back to a scrolled grid

- **WHEN** the user scrolls down, opens a card and presses "back" (or `Esc`)
- **THEN** the grid shows the same offset and the same cards in place

#### Scenario: A filtered grid

- **WHEN** the grid was filtered by a bundle or a file and scrolled
- **THEN** returning restores the offset of that filtered grid

### Requirement: The tree SHALL show bundles and their serialized files

The left panel SHALL show an "All bundles" node, then each bundle and its serialized files
(`CAB-…`, `BuildPlayer-…`) with their asset counts. Streams (`.resS`, `.resource`) MUST NOT appear
as tree nodes: they hold no objects.

#### Scenario: Expanding a bundle

- **WHEN** the user expands a bundle
- **THEN** its serialized files and the number of assets in each are visible

### Requirement: The catalog SHALL list previewable assets of the selection

The catalog SHALL show the assets of the selected node: "All bundles" — everything, a bundle — its
own assets, a file — the assets of that file. Every card SHALL carry a preview and the asset name.

#### Scenario: Selecting a bundle

- **WHEN** the user selects a bundle
- **THEN** the catalog shows only that bundle's assets and the node is highlighted

#### Scenario: Selecting a file

- **WHEN** the user selects a file inside a bundle
- **THEN** the catalog shows only that file's assets and the file row is highlighted

#### Scenario: Empty selection

- **WHEN** the selected file has no previewable assets
- **THEN** the catalog shows a message instead of a card grid

### Requirement: The detail view SHALL replace the catalog

Opening an asset SHALL hide the catalog grid and give its room to the viewer, which SHALL fill the
panel's height. The asset's name and type SHALL appear in the top bar, centred in the space the
controls leave; the viewer's own header SHALL keep the back action, the controls and the summary.
Returning SHALL restore the grid, its scroll offset and the tree selection.

#### Scenario: Opening a card

- **WHEN** the user opens a card
- **THEN** the grid disappears, the viewer takes the panel's height, and the top bar shows the
  asset's name and type centred above it

#### Scenario: Returning

- **WHEN** the user presses "← all assets" or `Esc`
- **THEN** the grid, its scroll offset and the tree selection are back

### Requirement: A card SHALL be the preview itself

A card SHALL be a square filled by its preview: the asset kind at the top left, the size the asset
takes in the bundle at the top right and the asset name centred at the bottom, all drawn over the
preview. A card MUST NOT carry text outside the preview, and the grid SHALL stay compact enough to
show many assets at once.

#### Scenario: A texture

- **WHEN** a card belongs to a texture
- **THEN** the preview fills the square, the badge names the kind, the stored size sits at the top
  right and the name is centred at the bottom

#### Scenario: A model root

- **WHEN** a card belongs to a prefab or scene root
- **THEN** it shows no size, because its own object says nothing about its hierarchy

### Requirement: Cards SHALL show what an asset costs

The size on a card SHALL be the bytes the asset takes in the bundle: its serialized object plus any
stream it reads (a texture's pixels in `.resS`, a mesh's vertices, a clip's bank in `.resource`). The
tooltip SHALL add the decoded size where the core can compute it: the decoded pixels of a texture
(every mip, face and layer as RGBA8, floats as RGBA32F), the geometry bytes of a mesh, the 16-bit
PCM samples of a clip, or the bytes of a text.

#### Scenario: A compressed texture

- **WHEN** a card belongs to a texture whose pixels are in `.resS`
- **THEN** its size includes that stream and the tooltip reports the RGBA size the viewer will hold

#### Scenario: A mesh

- **WHEN** a card belongs to a mesh
- **THEN** the tooltip reports its vertex data and index buffer bytes

### Requirement: Selection SHALL stay in sync with the opened asset

The opened asset SHALL highlight its bundle and file in the tree, and returning from the viewer MUST
NOT lose the selected node.

#### Scenario: Opening an asset from the global catalog

- **WHEN** the user opens an asset while "All bundles" is selected
- **THEN** the tree highlights its bundle and file, and going back restores the same catalog

### Requirement: Asset kinds SHALL be classified consistently

Every asset SHALL get a display kind: texture, model/scene, audio, text, binary, other. The
classification MUST be identical in the catalog, previews and viewers.

#### Scenario: Kind from the document

- **WHEN** an object is a `Texture2D`, `AudioClip`, `TextAsset`, a root `GameObject`, a `Mesh` or a
  scene serialized file
- **THEN** it becomes respectively a texture, audio, text or model asset: a `Mesh` opens in the 3D
  view on its own

#### Scenario: Unknown object

- **WHEN** an object matches none of the known kinds
- **THEN** it is shown as "other" and is not decoded by a viewer

### Requirement: The catalog SHALL be filterable by type

The catalog SHALL offer a type filter as a drop-down whose entries are toggles with a checkmark,
one per category: models, meshes, textures, audio, texts and other. Several categories SHALL be
selectable at once, and the closed drop-down SHALL state briefly what is selected — "All types",
one or two category names, or a name and a "+N" for the rest. The entry count SHALL show the number
of assets matching the selection ("13 of 202") when the filter narrows the list, and assets of the
unselected categories MUST NOT be shown.

A `Mesh` counts as a mesh rather than a model, because both open in the 3D view but only a model is a
hierarchy.

#### Scenario: One category

- **WHEN** the user unchecks every category except textures
- **THEN** only textures are listed, the drop-down reads "Textures" and the count reads
  "<n> of <all>"

#### Scenario: Several categories

- **WHEN** textures and audio stay checked
- **THEN** the drop-down reads "Textures, Audio" and both kinds are listed

#### Scenario: Nothing selected

- **WHEN** the user clears every category
- **THEN** the catalog says that no assets of the selected types are here, and the tree is unchanged

### Requirement: The catalog SHALL be sortable by cheap facts only

The catalog SHALL offer sorting by bundle order, name, type, stored size (both directions), decoded
size, texture size (both directions), mip count, triangle count, bone count, textures used and audio
length, and the direction SHALL be switchable for the field that has one. Every sort key MUST be
available from the catalogue metadata the core delivers with the asset list; no sort may decode
pixels, geometry or audio, and no sort may read additional objects while the user waits.

Assets without the value of a field (a texture has no triangles) MUST come last in both directions
rather than sorting as zero, and the bundle order SHALL stay the stable default.

#### Scenario: Sorting by size

- **WHEN** the user picks "Stored size" and then flips the direction
- **THEN** the largest assets come first, then the smallest, and the arrow changes with the direction

#### Scenario: A field most assets lack

- **WHEN** the user sorts by bones in a set without skeletons
- **THEN** the animated assets that have bones come first and the rest follow in bundle order

#### Scenario: Sorting from a table header

- **WHEN** the user clicks a column header in the table layout
- **THEN** the catalog is sorted by that column, a second click flips the direction, and the sort
  control shows the same field

### Requirement: The catalog SHALL offer four layouts

The user SHALL be able to switch the catalog between large previews, medium previews, a list and a
table. Every layout SHALL keep a preview per asset — large and medium fill the card, the list and the
table use a small one — and every layout SHALL open an asset on click or `Enter`.

The table SHALL show the columns the core can fill without decoding: a preview, the name, the Unity
type, the stored size, the decoded size, the texture size, the mip count, the triangle count, the bone
count, the texture count used and the audio length. Columns with no value for an asset stay empty
rather than showing a placeholder number.

#### Scenario: Large previews

- **WHEN** the user picks "Large"
- **THEN** the grid shows fewer, bigger cards with the same preview and overlays

#### Scenario: A list

- **WHEN** the user picks "List"
- **THEN** every asset is one row with a small preview, its name, its type and its stored size

#### Scenario: A table

- **WHEN** the user picks "Table"
- **THEN** every asset is a row of columns, the header sorts on click, and empty facts are blank

### Requirement: Sort facts SHALL come with the asset list

The core SHALL report, for every asset, the facts the catalog sorts and tabulates — the width,
height, mip count, layers, faces and format of a texture; the vertex and triangle counts of a mesh;
the joint, mesh and distinct texture counts of a model root; the length of an audio clip — in one
pass over the objects it has already parsed. The scan MUST NOT decode pixels, geometry or audio, and
it MUST NOT read any object a second time, so opening a set stays in the same order of magnitude as
reading it.

#### Scenario: The size of a texture

- **WHEN** a texture is listed
- **THEN** its dimensions, mips and format are known before any pixel is decoded

#### Scenario: The cost of the scan

- **WHEN** a set of a few hundred assets is opened
- **THEN** the metadata pass adds a fraction of the time the unpacking already takes

### Requirement: Model cards SHALL distinguish Mesh from GameObject

A catalog card for a `Mesh` asset SHALL show `Mesh` as its kind badge, while a card for a root
`GameObject` model SHALL show `Model`. Other asset kinds keep their existing badge labels.

#### Scenario: A Mesh card

- **WHEN** a catalog card belongs to a `Mesh` asset
- **THEN** its kind badge says `Mesh`

#### Scenario: A GameObject model card

- **WHEN** a catalog card belongs to a root `GameObject` model
- **THEN** its kind badge says `Model`
