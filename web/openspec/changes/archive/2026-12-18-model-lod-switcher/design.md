# Design

## Context

The scene package is JSON plus a binary buffer built from a root `GameObject` hierarchy. Each node
may own a mesh from a `MeshFilter`/`MeshRenderer` or `SkinnedMeshRenderer`. Unity `LODGroup`
components (class 205) live on a GameObject and reference renderer components per level through
`m_LODs[i].renderers[j].renderer`; the referenced renderers belong to child GameObjects in the same
hierarchy.

## Goals / Non-Goals

**Goals:**

- Send the LOD groups and their renderer node indices to the page.
- Hide non-selected LOD renderer nodes client-side so switching levels is instant.
- Use the same header control area and slider styling as the texture mip controls.

**Non-Goals:**

- Distance-based LOD selection or cross-fade.
- Editing or exporting LOD settings.
- Decoding billboard/impostor LODs specially; they are handled as ordinary renderers if present.

## Decisions

- Resolve LODGroup renderer references after the full hierarchy is built, because a parent
  LODGroup is parsed before its child renderer nodes are visited. Store a map from renderer
  component `(file, path id)` to node index while attaching components, then resolve pending LOD
  groups in `scene::build_model`.
- Represent LOD groups in the package as `lods: [{ node, levels: [{ height, nodes }] }]`, preserving
  Unity's level order (index 0 is LOD0).
- In `buildScene`, expose `lodCount` and `setLod(level)`. Initially apply LOD 0 so previews and the
  viewer never show overlapping LOD levels. Each group uses `min(level, levels.length - 1)` so one
  slider drives all LOD groups in a model.
- The scene viewer takes an optional `controlsHost` (the detail header controls container), like
  the texture viewer, and renders a `range` input labeled `lod` with a numeric readout.
- A card badge uses the asset type to distinguish `Mesh` from `Model` (`GameObject` model roots),
  while keeping the existing kind-based styling and other kind labels.

## Risks / Trade-offs

- Hiding a node also hides its descendants; this matches Unity renderer child GameObjects and is
  harmless for standard LOD hierarchies.
- Bounds for camera framing are still computed from the full hierarchy, so framing stays stable
  when switching levels.
