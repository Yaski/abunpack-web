# Proposal

## Why

Models with Unity `LODGroup` components contain several renderer variants for the same object at
different detail levels. The viewer currently draws every level at once, so the variants overlap in
the 3D view and there is no way to inspect a specific LOD.

## What Changes

- Include the LOD groups found in the scene hierarchy in the scene package, mapping each level to
  the nodes of its renderers.
- Render only the selected LOD level in the 3D view (and LOD 0 in catalog previews).
- Add a `lod` range slider to the detail header controls, in the same panel as texture mip controls,
  whenever the viewed model has multiple LOD levels.
- Label catalog cards as `Mesh` for a `Mesh` asset and `Model` for a `GameObject` model root.

## Capabilities

### New Capabilities

### Modified Capabilities

- `scene-viewer`: models with LOD groups get a LOD level slider and draw only the selected level.
- `asset-catalog`: catalog cards distinguish `Mesh` assets from `GameObject` model roots.

## Impact

- `crates/abunpack-web/src/scene.rs` (scene package `lods` metadata)
- `web/src/scene-package.ts` (LOD-aware scene building and visibility switching)
- `web/src/scene-view.ts`, `web/src/main.ts` (header slider wiring and card labels)
- `web/src/previews.ts` (previews use LOD 0 through the standard scene builder)
