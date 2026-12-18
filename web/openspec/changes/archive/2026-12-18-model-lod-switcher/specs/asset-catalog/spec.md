# Spec Delta

## ADDED Requirements

### Requirement: Model cards SHALL distinguish Mesh from GameObject

A catalog card for a `Mesh` asset SHALL show `Mesh` as its kind badge, while a card for a root
`GameObject` model SHALL show `Model`. Other asset kinds keep their existing badge labels.

#### Scenario: A Mesh card

- **WHEN** a catalog card belongs to a `Mesh` asset
- **THEN** its kind badge says `Mesh`

#### Scenario: A GameObject model card

- **WHEN** a catalog card belongs to a root `GameObject` model
- **THEN** its kind badge says `Model`
