# Text and Binary Viewer

## Purpose

Not everything in a bundle is an image or a model: there are text documents and binary data. This
spec fixes what is shown for those kinds and what is deliberately not read.

## Requirements

### Requirement: Text assets SHALL be shown as selectable text

Text assets (`TextAsset` with text, object documents) SHALL be shown in a monospaced field where the
text can be selected and copied. Large texts SHALL open without freezing the interface.

#### Scenario: Viewing text

- **WHEN** the user opens a `TextAsset` with text
- **THEN** the text is visible, can be selected entirely (`Ctrl+A`) and copied

#### Scenario: A large text

- **WHEN** the text is several megabytes long
- **THEN** it is displayed and the interface stays responsive

### Requirement: Binary assets SHALL be skipped

Binary assets and assets of unknown kind MUST NOT be read or decoded: the viewer SHALL show only the
name, kind and size, centred in the area.

#### Scenario: A binary asset

- **WHEN** the user opens a binary asset
- **THEN** the name and size are shown and the content is not loaded

### Requirement: Documents SHALL be reachable by type

An object document SHALL be available as text when the object has no visual representation of its own
(a material, a script, settings and so on).

#### Scenario: A material

- **WHEN** the user opens a material
- **THEN** its YAML/JSON document is shown, with or without highlighting, and no attempt is made to
  render the material

### Requirement: Copying SHALL not require extra permissions

Selecting and copying text SHALL work without clipboard permissions and without browser prompts.

#### Scenario: Copying

- **WHEN** the user presses `Ctrl+C` after selecting text
- **THEN** the text reaches the clipboard through the browser's own mechanism
