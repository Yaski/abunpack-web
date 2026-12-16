# Texture Viewer

## Purpose

Textures are the most common asset in bundles, and a single image is not enough: they carry mip
levels, cubemaps, arrays and layers, and HDR data cannot be displayed without exposure control. This
spec fixes what the user sees for each texture kind and how they control it.

## Requirements

### Requirement: A 2D texture SHALL be viewed with zoom and pan

A plain texture view SHALL centre the image, support wheel/gesture zoom, drag panning, a "fit"
action, and a caption with the size, format and mip count in the view header (kept out of the stage
so the image gets the height). Its controls SHALL sit in the header bar itself, centred between the
name and the caption, so the stage starts right under the header.

#### Scenario: Opening a texture

- **WHEN** the user opens a `Texture2D`
- **THEN** the image is fitted to the area and the caption shows its size and format

#### Scenario: Zoom and reset

- **WHEN** the user zooms in and presses "fit"
- **THEN** scale and offset return to the initial state

### Requirement: Large textures SHALL appear from a small mip first

Opening a texture SHALL decode a small mip first and show it at once, then refine toward the mip
that covers the view. Mip 0 of a very large texture (8K and above) MUST NOT be decoded unless the
user selects it or zooms in. A level that cannot be decoded SHALL report the reason and keep the
previous image on screen.

#### Scenario: An 8K texture

- **WHEN** the user opens an 8192² texture
- **THEN** a small level appears immediately, larger levels follow, and the full size is decoded
  only when it is selected

#### Scenario: A level that cannot be decoded

- **WHEN** a level is too large for the tab or uses an unsupported format
- **THEN** the previous level stays and the caption says why the new one did not load

### Requirement: Smoothing SHALL be switchable

The view SHALL offer a smoothing toggle for the 2D image and for a cubemap's faces. Turning it off
SHALL show texels sharply (nearest filtering); turning it on SHALL interpolate them.

#### Scenario: A pixel-art texture

- **WHEN** the user turns smoothing off and zooms in
- **THEN** the texels are visible as squares

#### Scenario: A cubemap

- **WHEN** smoothing is turned off while a cube is shown
- **THEN** its faces use nearest filtering too

### Requirement: Mip levels SHALL be switchable when present

When a texture has more than one mip level, the viewer SHALL offer a level selector — a slider that
switches levels while it is dragged — and show the selected level with its own dimensions. Switching MUST NOT reopen the asset, and large
textures SHALL load only the selected level.

#### Scenario: Five mip levels

- **WHEN** a texture has five levels and the user picks level 3
- **THEN** the image of that level and its dimensions (for example 2×2) are shown

#### Scenario: A single level

- **WHEN** a texture has exactly one level
- **THEN** no mip selector is shown

#### Scenario: Switching levels while zoomed

- **WHEN** the user zooms in and picks another level
- **THEN** the same area stays in place at the same zoom, and the caption names the new level's size

### Requirement: Cubemaps SHALL be shown as a cube and as six faces

A cubemap SHALL be shown as a rotatable 3D cube and/or a six-face grid with face selection; the
selected face SHALL be indicated by the face selector itself (no separate caption). A cubemap
without data MUST show a message instead of an empty cube.

#### Scenario: Viewing a cube

- **WHEN** the user opens a `Cubemap`
- **THEN** a rotatable textured cube is shown with a face selector whose highlighted entry names the
  current face

#### Scenario: A missing face

- **WHEN** one face is absent from the archive
- **THEN** that face is reported as missing while the others remain available

### Requirement: Arrays and layered textures SHALL expose a layer switcher

`Texture2DArray`, `Texture3D` and `CubemapArray` SHALL expose layers (depth slices for 3D, faces and
slices for a cubemap array) through a slider — layers switch while it is dragged — and a caption
naming the current layer. Switching a layer SHALL load only that layer.

#### Scenario: An array of eight layers

- **WHEN** the user opens a `Texture2DArray` with eight layers
- **THEN** a layer selector is available and the caption names the selected layer

#### Scenario: A cubemap array

- **WHEN** a `CubemapArray` is open
- **THEN** both a face selector and a layer selector are available and apply together

### Requirement: HDR textures SHALL be clamped with adjustable exposure

For floating-point formats (half/float) the view SHALL apply brightness mapping with an exposure
setting in EV and a selectable mode (for example clamp or tone mapping). Values above the display
range MUST NOT produce a black or blown-out image that the user cannot correct.

#### Scenario: An emissive HDR texture

- **WHEN** the user opens an HDR texture with values above 1
- **THEN** the image is shown at the current exposure, and changing it updates the image immediately

#### Scenario: Resetting exposure

- **WHEN** the user presses "reset"
- **THEN** exposure returns to its default and the mode back to clamping

### Requirement: Unsupported texture formats SHALL fail visibly

When a format is not converted by the core, the viewer SHALL show the type, dimensions and the reason
instead of an empty area.

#### Scenario: Unsupported format

- **WHEN** a texture is stored in a format the core cannot read
- **THEN** a message with the format number is visible and the interface stays usable
