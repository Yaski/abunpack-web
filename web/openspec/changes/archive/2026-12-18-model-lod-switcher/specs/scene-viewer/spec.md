# Spec Delta

## ADDED Requirements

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
