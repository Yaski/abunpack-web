# Scene Viewer

## Purpose

Models and scenes are the main reason to open a bundle. This spec fixes what the viewer shows:
geometry with materials and textures, skeletons and skins, animations with playback controls, and a
camera framing that makes the content visible.

## Requirements

### Requirement: A scene SHALL open in an orbit view

A model or scene SHALL be shown in Three.js with an orbit camera, a grid/axes helper and automatic
framing by the content bounds. Controls SHALL support rotate, zoom and pan.

#### Scenario: Opening a model

- **WHEN** the user opens a root `GameObject`, a prefab or a scene serialized file
- **THEN** the camera frames the whole object at the correct scale

#### Scenario: An empty scene

- **WHEN** the scene holds no geometry (for example only empty nodes)
- **THEN** a message is shown and the camera remains controllable

### Requirement: A mesh SHALL open on its own as a 3D model

A `Mesh` object SHALL open in the same 3D view as a model root: its triangles framed by the content
bounds, drawn with the materials of a renderer in the loaded set that uses it, and with the default
material when no renderer does. A mesh carries no hierarchy, no skins and no animations of its own.

#### Scenario: Opening a mesh

- **WHEN** the user opens a `Mesh` object
- **THEN** the geometry is shown framed by the camera and the header names the mesh

#### Scenario: A mesh used by a renderer

- **WHEN** a renderer in the loaded set uses the mesh, possibly in another bundle
- **THEN** the mesh is drawn with that renderer's materials and their textures

#### Scenario: A mesh no renderer uses

- **WHEN** no renderer in the set uses the mesh
- **THEN** the geometry is drawn with the default material and the view stays usable

#### Scenario: A compressed mesh

- **WHEN** a mesh stores its geometry in `m_CompressedMesh` instead of `m_VertexData`
- **THEN** its vertices, normals, tangents, UVs, colours, skinning and triangles are decoded and shown

#### Scenario: A mesh that cannot be decoded

- **WHEN** the mesh has no triangles, corrupt compressed streams or no supported geometry
- **THEN** the reason is shown in the view instead of an empty stage

### Requirement: Materials and textures SHALL be applied

Geometry SHALL be drawn with the document's materials: base colour, metallic, roughness, base
texture, normal map and alpha mode. Material textures SHALL resolve from any bundle of the set,
including a dependency. A material map SHALL be used at a mip whose longest side stays within a
memory budget, so a very large atlas does not exhaust the tab; the texture viewer still offers every
level.

#### Scenario: A model whose atlas lives in another bundle

- **WHEN** a model references a texture stored in a dependency bundle
- **THEN** the material shows that texture instead of a flat colour

#### Scenario: A huge material map

- **WHEN** a material uses an 8192² base map
- **THEN** the model is drawn with a 2048² mip and the tab does not decode the whole image

#### Scenario: A missing texture

- **WHEN** a material texture is absent or unreadable
- **THEN** the material is drawn from its factors and the report names the missing texture

#### Scenario: Textures arrive after the shape

- **WHEN** the user opens a model
- **THEN** the geometry appears with the material factors and gains its textures when they are
  decoded

#### Scenario: Texture orientation

- **WHEN** a base map has a distinct top and bottom
- **THEN** it appears upright, with Unity's bottom-up UV origin, rather than mirrored

#### Scenario: A tiled texture

- **WHEN** a texture's own settings say Repeat and its UVs run outside 0..1
- **THEN** the texture repeats instead of clamping at the edges

### Requirement: Skinned meshes SHALL render with their skeleton

A mesh with a skeleton SHALL render as skinned: bone nodes, inverse bind matrices and vertex weights
are applied to the geometry. Without a skeleton or weights the mesh SHALL render in its bind pose.

#### Scenario: A skinned character

- **WHEN** the user opens an object with a `SkinnedMeshRenderer`
- **THEN** the model appears in bind pose and stays skinned for animation

#### Scenario: A mesh without weights

- **WHEN** a mesh has no weight or bone-index channels
- **THEN** it renders as static geometry without an interface error

### Requirement: Generic animations SHALL play with a scrubber

Clips the core decodes (generic animations) SHALL be available in the viewer: a clip list, a progress
slider, play/pause buttons, a loop toggle and a time readout. Dragging the slider SHALL put the scene
at that phase immediately.

#### Scenario: Playing a clip

- **WHEN** the user presses play on a clip
- **THEN** the scene animates, the slider and time move, and the clip repeats when looping is on

#### Scenario: Dragging the slider

- **WHEN** the user drags the slider
- **THEN** the scene shows the matching phase without starting playback

### Requirement: Unsupported animation data SHALL be reported

Clips that cannot be decoded (muscle clips, compressed data) MUST NOT break the view: they are listed
with a reason while geometry and materials stay available.

#### Scenario: A muscle clip

- **WHEN** an object carries a humanoid clip stored as muscle data
- **THEN** the clip is marked unsupported and the scene renders in bind pose

### Requirement: View options SHALL help inspect geometry

The viewer SHALL offer grid, axes and wireframe toggles plus a camera reset, and a toggle for the
node overlay: lines between a node and its parent, or an origin cross per node.

#### Scenario: Wireframe

- **WHEN** the user enables wireframe
- **THEN** the geometry is drawn as lines without moving the camera

### Requirement: Leaving a view SHALL not paint the panel white

The teardown of a 3D view MUST NOT show a white frame. The detail panel SHALL be hidden before the
viewer releases its GPU resources, the canvas SHALL leave the page before its WebGL context is lost,
and that release SHALL wait until the catalog has been painted, because freeing a model's textures
and its context in the frame that replaces the view can leave the panel white.

#### Scenario: Going back to the catalog

- **WHEN** the user leaves a model view
- **THEN** the catalog takes its place immediately and the panel never flashes white

### Requirement: Node lines and origins SHALL be inspectable

Every model view SHALL offer a toggle that cycles **off → lines → origins** (an animated object starts
in *lines*). In *lines* mode every node SHALL be drawn as one segment from its own origin to its
parent's origin, so the segment is the distance between the two and it follows the animation. In
*origins* mode every node SHALL be drawn as a red/green/blue axis cross. A cross SHALL keep the same
size on screen at any camera distance. Both overlays SHALL be drawn over the model with a width in
screen pixels. They SHALL be available whether or not the object has a skeleton or animation, because
the node hierarchy is worth seeing on its own; a model with a single node SHALL offer only its origin,
since it has no link to draw.

#### Scenario: A plain model

- **WHEN** the user opens a model with neither a skeleton nor an animation and turns the toggle on
- **THEN** its nodes are drawn, so the objects of the prefab can be told apart

#### Scenario: An animated hierarchy

- **WHEN** the user opens an object with generic animation
- **THEN** the lines are drawn and move with playback

#### Scenario: Origin crosses at any zoom

- **WHEN** the user zooms in or out in origins mode
- **THEN** every cross keeps the same size on screen while the model grows or shrinks

#### Scenario: Turning the overlay off

- **WHEN** the user cycles the toggle to off
- **THEN** the overlay disappears and the model itself is unchanged

### Requirement: Models with LOD groups SHALL offer a LOD slider

When a viewed model contains a `LODGroup` with multiple levels, the detail header controls SHALL
show a `lod` range slider in the same panel as texture mip controls, defaulting to LOD 0 and showing
the current level. Changing it SHALL show only the selected level's renderers. A model without
multiple LOD levels MUST NOT show the slider.

#### Scenario: Opening a model with LODs

- **WHEN** the user opens a `GameObject` hierarchy containing a `LODGroup` with several levels
- **THEN** the header shows a `lod` slider starting at level 0, and only the LOD 0 renderers are drawn

#### Scenario: Switching the LOD level

- **WHEN** the user moves the `lod` slider to another level
- **THEN** the readout updates and only that level's renderers are drawn

#### Scenario: A model without LODs

- **WHEN** the viewed model has no `LODGroup` with multiple levels
- **THEN** no `lod` slider is shown

#### Scenario: Multiple LOD groups

- **WHEN** the hierarchy contains several `LODGroup` components
- **THEN** the slider controls every group, clamping the selected level to each group's last level

#### Scenario: Catalog preview

- **WHEN** a catalog card renders a preview of a model with a `LODGroup`
- **THEN** the preview uses the LOD 0 renderers instead of drawing every level at once
