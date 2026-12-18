# Tasks

## 1. Scene package

- [x] 1.1 Track renderer components and parse `LODGroup` components in the scene builder.
- [x] 1.2 Resolve LOD renderer references to node indices and include `lods` in the package JSON.

## 2. Viewer

- [x] 2.1 Build LOD visibility switching in `scene-package.ts` and default to LOD 0.
- [x] 2.2 Add the `lod` slider to the detail header controls for models with multiple levels.
- [x] 2.3 Wire `controlsHost` from the detail view and clean up controls on dispose.
- [x] 2.4 Label `Mesh` cards as Mesh and `GameObject` model cards as Model.

## 3. Verification

- [x] 3.1 Build the WebAssembly module and page without warnings.
- [x] 3.2 Verify LOD metadata and switching on the Fantasy Kingdom house bundles.
- [x] 3.3 Validate the OpenSpec change.
