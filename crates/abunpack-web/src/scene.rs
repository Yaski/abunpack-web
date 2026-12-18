//! The scene package: JSON plus one binary buffer that the page turns into Three.js objects.
//!
//! A package holds the node hierarchy of a prefab or scene root, the meshes (positions, normals,
//! tangents, colours, the first UV set, skin joints and weights, indices), the materials with their
//! texture images as RGBA8, the skins with their inverse bind matrices, the generic animation
//! clips with their keys, and the LOD groups mapping levels to renderer nodes. Nothing is written
//! to disk and nothing is glTF: the page reads the offsets and builds `BufferGeometry`,
//! `DataTexture`, `Skeleton` and `AnimationClip` directly.
//!
//! Coordinates are already in the page's right-handed frame (see [`crate::mesh`]): positions and
//! normals mirrored through Z, rotations mirrored, triangle winding reversed here. UVs keep Unity's
//! flipped V so a texture with `flipY = true` lands right side up.

use std::collections::HashMap;

use serde_json::{Map as JsonMap, Value as J, json};

use crate::anim;
use crate::doc::{Document, Value};
use crate::material::{TexEnv, float_of, properties, quaternion, vec3, vec3_raw};
use crate::mesh;
use crate::texture::{self, Decoded, Role};
use crate::world::{Reference, World};

/// The longest side of a material map: enough for a close-up view, small enough that an 8K atlas
/// does not cost 256 MB of decoded pixels.
const MATERIAL_TEXTURE_MAX_SIDE: usize = 2048;

/// A scene package: the JSON description and the buffer its offsets point into.
pub struct Package {
    pub json: String,
    pub bin: Vec<u8>,
}

/// What a package should contain.
///
/// Loading a model twice - geometry first, then only its textures - lets the page draw the shape
/// while the pixels are still being decoded.
#[derive(Clone, Copy, Debug)]
pub struct Mode {
    pub meshes: bool,
    pub images: bool,
    /// The longest side a material map may have: a card needs 128 px, the viewer 2048.
    pub image_max_side: usize,
}

impl Mode {
    /// Everything: geometry, materials and their textures at the viewer's size.
    pub const FULL: Mode = Mode {
        meshes: true,
        images: true,
        image_max_side: MATERIAL_TEXTURE_MAX_SIDE,
    };
    /// Geometry and material factors, without decoding any texture.
    pub const GEOMETRY: Mode = Mode {
        meshes: true,
        images: false,
        image_max_side: MATERIAL_TEXTURE_MAX_SIDE,
    };
    /// Textures only; the meshes are skipped because the page already has them.
    pub const TEXTURES: Mode = Mode {
        meshes: false,
        images: true,
        image_max_side: MATERIAL_TEXTURE_MAX_SIDE,
    };

    /// Textures only, at a size cap (a model preview asks for something much smaller).
    pub fn textures(max_side: usize) -> Mode {
        Mode {
            meshes: false,
            images: true,
            image_max_side: max_side.clamp(16, MATERIAL_TEXTURE_MAX_SIDE),
        }
    }
}

/// Builds the package of the object `root` in `file`: a `GameObject` model root (prefab or scene) or
/// a `Mesh`, which opens as the same 3D view without a hierarchy or animations.
pub fn build(world: &World, file: &str, root: i64) -> Result<Package, String> {
    build_mode(world, file, root, Mode::FULL)
}

/// The same, choosing whether geometry and textures are built.
pub fn build_mode(world: &World, file: &str, root: i64, mode: Mode) -> Result<Package, String> {
    let docs = world.file(file).ok_or_else(|| format!("no file {file}"))?;
    let object = docs
        .doc(root)
        .ok_or_else(|| format!("no object {root} in {file}"))?;
    match object.class_id {
        1 => build_model(world, file, object, mode),
        43 => build_mesh(world, file, root, object, mode),
        _ => Err(format!(
            "{root} is a {}, which has no 3D view",
            object.type_name
        )),
    }
}

/// A prefab or scene root: its Transform hierarchy, geometry, materials, skins and clips.
fn build_model(
    world: &World,
    file: &str,
    game_object: &Document,
    mode: Mode,
) -> Result<Package, String> {
    let transform = transform_of(world, file, game_object)
        .ok_or_else(|| format!("{} has no Transform", game_object.file_id))?;

    let mut builder = Builder::new(world, mode);
    let root_node = builder.node(file, transform, None)?;
    builder.resolve_lods();
    let root_path = builder.paths.get(&root_node).cloned().unwrap_or_default();
    // The clips a model's components name, then every clip of the same file (a scene owns its
    // clips even when no component names them).
    let mut clips = std::mem::take(&mut builder.clips);
    if let Some(docs) = world.file(file) {
        for doc in docs.docs() {
            if doc.class_id == 74 && !clips.iter().any(|(_, id)| *id == doc.file_id) {
                clips.push((file.to_string(), doc.file_id));
            }
        }
    }
    builder.animations(root_node, &root_path, &clips);
    Ok(builder.finish(root_node))
}

/// A `Mesh` on its own: one identity node with the geometry and the materials of a renderer of the
/// set that uses it (a mesh document names no material itself).
fn build_mesh(
    world: &World,
    file: &str,
    id: i64,
    mesh_doc: &Document,
    mode: Mode,
) -> Result<Package, String> {
    let mut builder = Builder::new(world, mode);
    let name = mesh_doc
        .body
        .get("m_Name")
        .and_then(Value::as_str)
        .unwrap_or("mesh")
        .to_string();
    let node = builder.blank_node(&name, None);
    let materials = builder.materials_for_mesh(file, id);
    if let Some(mesh) = builder.mesh(file, id, mesh_doc, false, &materials) {
        builder.nodes[node]["mesh"] = json!(mesh);
    }
    Ok(builder.finish(node))
}

/// The Transform of a GameObject (`m_Component` holds a reference per component).
fn transform_of<'a>(
    world: &'a World,
    file: &str,
    game_object: &'a Document,
) -> Option<&'a Document> {
    for entry in game_object
        .body
        .get("m_Component")
        .and_then(Value::as_seq)
        .unwrap_or_default()
    {
        let component = entry.get("component")?;
        let (_, doc) = world.resolve(file, component)?;
        if matches!(doc.class_id, 4 | 224) {
            return Some(doc);
        }
    }
    None
}

struct PendingLodLevel {
    height: f32,
    renderers: Vec<Reference>,
}

struct PendingLod {
    node: usize,
    file: String,
    levels: Vec<PendingLodLevel>,
}

struct Builder<'a> {
    world: &'a World,
    mode: Mode,
    bin: Vec<u8>,
    nodes: Vec<J>,
    node_index: HashMap<(String, i64), usize>,
    /// The hierarchy path of every node, for animation binding lookup.
    paths: HashMap<usize, String>,
    /// Renderer component `(file, path id)` -> the node whose GameObject owns it.
    renderer_nodes: HashMap<(String, i64), usize>,
    /// LODGroup components found while traversing; resolved once every node exists.
    pending_lods: Vec<PendingLod>,
    /// Resolved LOD groups in the finished package.
    lods: Vec<J>,
    meshes: Vec<J>,
    mesh_cache: HashMap<(String, i64, bool), usize>,
    images: Vec<J>,
    textures: Vec<J>,
    /// Texture index (or `None` for an unreadable image) per document and channel role.
    texture_cache: HashMap<(String, i64, u8), Option<usize>>,
    materials: Vec<J>,
    material_cache: HashMap<(String, i64), usize>,
    skins: Vec<J>,
    animations: Vec<J>,
    /// Animation clips a component names, as `(file, path id)`.
    clips: Vec<(String, i64)>,
    errors: Vec<String>,
}

fn role_key(role: Role) -> u8 {
    match role {
        Role::Color => 0,
        Role::Normal => 1,
        Role::MetallicGloss => 2,
        Role::Mask => 3,
        Role::Occlusion => 4,
        Role::Emissive => 5,
    }
}

/// The RGBA8 form of an image: floats are tone-mapped so an HDR map still shows up.
fn rgba8(image: &Decoded) -> (usize, usize, Vec<u8>) {
    if let Some(pixels) = image.rgba8() {
        return (image.width(), image.height(), pixels.to_vec());
    }
    let Decoded::Rgba32f {
        width,
        height,
        rgba,
    } = image
    else {
        unreachable!("rgba8() returns the 8-bit case")
    };
    let mapped = rgba
        .chunks_exact(4)
        .flat_map(|texel| {
            let map = |value: f32| {
                // Reinhard, then a square root so the highlights stay visible.
                let value = value.max(0.0);
                let mapped = (value / (1.0 + value)).sqrt();
                (mapped.clamp(0.0, 1.0) * 255.0).round() as u8
            };
            [
                map(texel[0]),
                map(texel[1]),
                map(texel[2]),
                (texel[3].clamp(0.0, 1.0) * 255.0).round() as u8,
            ]
        })
        .collect();
    (*width, *height, mapped)
}

/// A texture's wrap modes from its own settings: 0 repeat, 1 clamp, 2 mirror (Unity's numbers).
fn texture_wrap(body: &Value) -> [i64; 2] {
    let settings = body.get("m_TextureSettings");
    let axis = |key: &str| {
        settings
            .and_then(|settings| settings.get(key))
            .and_then(Value::as_str)
            .and_then(|text| text.trim().parse::<i64>().ok())
            .unwrap_or(0)
    };
    [axis("m_WrapU"), axis("m_WrapV")]
}

/// The 16 elements of a Unity `Matrix4x4` field, column-major and mirrored through Z.
fn bind_matrices(body: &Value) -> Vec<f32> {
    let mut out = Vec::new();
    for entry in body
        .get("m_BindPose")
        .and_then(Value::as_seq)
        .unwrap_or_default()
    {
        let element = |row: usize, column: usize| float_of(entry, &format!("e{row}{column}"));
        let sign = [1.0f32, 1.0, -1.0, 1.0];
        for column in 0..4 {
            for row in 0..4 {
                out.push(element(row, column) * sign[row] * sign[column]);
            }
        }
    }
    out
}

impl<'a> Builder<'a> {
    fn new(world: &'a World, mode: Mode) -> Self {
        Self {
            world,
            mode,
            bin: Vec::new(),
            nodes: Vec::new(),
            node_index: HashMap::new(),
            paths: HashMap::new(),
            renderer_nodes: HashMap::new(),
            pending_lods: Vec::new(),
            lods: Vec::new(),
            meshes: Vec::new(),
            mesh_cache: HashMap::new(),
            images: Vec::new(),
            textures: Vec::new(),
            texture_cache: HashMap::new(),
            materials: Vec::new(),
            material_cache: HashMap::new(),
            skins: Vec::new(),
            animations: Vec::new(),
            clips: Vec::new(),
            errors: Vec::new(),
        }
    }

    fn push_bytes(&mut self, bytes: &[u8]) -> (usize, usize) {
        while !self.bin.len().is_multiple_of(4) {
            self.bin.push(0);
        }
        let offset = self.bin.len();
        self.bin.extend_from_slice(bytes);
        (offset, bytes.len())
    }

    fn push_f32(&mut self, values: &[f32]) -> (usize, usize) {
        let bytes: Vec<u8> = values
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect();
        self.push_bytes(&bytes)
    }

    fn push_u32(&mut self, values: &[u32]) -> (usize, usize) {
        let bytes: Vec<u8> = values
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect();
        self.push_bytes(&bytes)
    }

    /// A node without a Transform document, used for a mesh opened on its own.
    fn blank_node(&mut self, name: &str, parent: Option<usize>) -> usize {
        let index = self.nodes.len();
        self.nodes.push(json!({
            "name": name,
            "translation": [0.0, 0.0, 0.0],
            "rotation": [0.0, 0.0, 0.0, 1.0],
            "scale": [1.0, 1.0, 1.0],
        }));
        self.place(index, parent);
        index
    }

    /// The package for a finished hierarchy.
    fn finish(self, root: usize) -> Package {
        let json = json!({
            "roots": [root],
            "nodes": self.nodes,
            "meshes": self.meshes,
            "materials": self.materials,
            "textures": self.textures,
            "images": self.images,
            "skins": self.skins,
            "animations": self.animations,
            "lods": self.lods,
            "errors": self.errors,
        });
        Package {
            json: json.to_string(),
            bin: self.bin,
        }
    }

    /// The materials of the first renderer of the set that uses a mesh: a `Mesh` document names no
    /// material itself, and the same mesh is often shared by several objects.
    ///
    /// A static object keeps the mesh in a `MeshFilter` and the materials in a `MeshRenderer` of the
    /// same `GameObject`, so the renderer is found through the filter.
    fn materials_for_mesh(&mut self, mesh_file: &str, mesh_id: i64) -> Vec<Option<usize>> {
        let found = {
            let mut found: Option<(String, i64)> = None;
            'outer: for bundle in self.world.bundles() {
                for (path, serialized) in &bundle.nodes {
                    if !*serialized {
                        continue;
                    }
                    let Some(docs) = self.world.file(path) else {
                        continue;
                    };
                    for game_object in docs.docs() {
                        if game_object.class_id != 1 {
                            continue;
                        }
                        let mut uses_mesh = false;
                        let mut renderer: Option<(String, i64)> = None;
                        for entry in game_object
                            .body
                            .get("m_Component")
                            .and_then(Value::as_seq)
                            .unwrap_or_default()
                        {
                            let Some(reference) = entry.get("component").and_then(Reference::of)
                            else {
                                continue;
                            };
                            if reference.is_null() {
                                continue;
                            }
                            let Some((component_file, component)) =
                                self.world.resolve_ref(path, &reference)
                            else {
                                continue;
                            };
                            match component.class_id {
                                // MeshFilter: the mesh a static object draws.
                                33 => {
                                    let Some(mesh) =
                                        component.body.get("m_Mesh").and_then(Reference::of)
                                    else {
                                        continue;
                                    };
                                    if mesh.is_null() || mesh.id != mesh_id {
                                        continue;
                                    }
                                    let target = mesh.file.clone().unwrap_or_else(|| path.clone());
                                    uses_mesh = target == mesh_file;
                                }
                                // A renderer: the materials of the object (and, for a skinned one,
                                // the mesh it names itself).
                                23 | 137 => {
                                    if component.class_id == 137
                                        && let Some(mesh) =
                                            component.body.get("m_Mesh").and_then(Reference::of)
                                        && !mesh.is_null()
                                        && mesh.id == mesh_id
                                    {
                                        let target =
                                            mesh.file.clone().unwrap_or_else(|| path.clone());
                                        uses_mesh = target == mesh_file;
                                    }
                                    renderer = Some((component_file, component.file_id));
                                }
                                _ => {}
                            }
                        }
                        if uses_mesh && let Some(renderer) = renderer {
                            found = Some(renderer);
                            break 'outer;
                        }
                    }
                }
            }
            found
        };
        let Some((renderer_file, renderer_id)) = found else {
            return Vec::new();
        };
        let renderer = self
            .world
            .file(&renderer_file)
            .and_then(|docs| docs.doc(renderer_id))
            .cloned();
        match renderer {
            Some(renderer) => self.renderer_materials(&renderer_file, &renderer),
            None => Vec::new(),
        }
    }

    /// The node of a Transform document, with its children.
    fn node(
        &mut self,
        file: &str,
        transform: &Document,
        parent: Option<usize>,
    ) -> Result<usize, String> {
        let key = (file.to_string(), transform.file_id);
        if let Some(index) = self.node_index.get(&key) {
            return Ok(*index);
        }
        let body = &transform.body;
        let game_object = body
            .get("m_GameObject")
            .and_then(|value| self.world.resolve(file, value).map(|(_, doc)| doc));
        let name = game_object
            .and_then(|doc| doc.body.get("m_Name"))
            .and_then(Value::as_str)
            .unwrap_or("GameObject")
            .to_string();
        let index = self.nodes.len();
        self.node_index.insert(key, index);
        self.nodes.push(J::Null);
        let mut node = JsonMap::new();
        node.insert("name".into(), json!(name));
        node.insert(
            "translation".into(),
            json!(
                body.get("m_LocalPosition")
                    .map(vec3)
                    .unwrap_or([0.0, 0.0, 0.0])
            ),
        );
        node.insert(
            "rotation".into(),
            json!(
                body.get("m_LocalRotation")
                    .map(quaternion)
                    .unwrap_or([0.0, 0.0, 0.0, 1.0])
            ),
        );
        node.insert(
            "scale".into(),
            json!(
                body.get("m_LocalScale")
                    .map(vec3_raw)
                    .unwrap_or([1.0, 1.0, 1.0])
            ),
        );
        self.nodes[index] = J::Object(node);
        self.place(index, parent);

        if let Some(game_object) = game_object {
            self.attach_components(file, index, game_object)?;
        }

        let mut children = Vec::new();
        for child in body
            .get("m_Children")
            .and_then(Value::as_seq)
            .unwrap_or_default()
        {
            let Some(reference) = Reference::of(child) else {
                continue;
            };
            if reference.is_null() {
                continue;
            }
            let Some((child_file, child_doc)) = self.world.resolve(file, child) else {
                continue;
            };
            let child_index = self.node(&child_file, child_doc, Some(index))?;
            children.push(child_index);
        }
        if !children.is_empty() {
            self.nodes[index]["children"] = json!(children);
        }
        Ok(index)
    }

    /// Sets a node's path from its parent, once the parent is known.
    fn place(&mut self, index: usize, parent: Option<usize>) {
        let name = self.nodes[index]["name"]
            .as_str()
            .unwrap_or("GameObject")
            .to_string();
        let path = match parent.and_then(|parent| self.paths.get(&parent)) {
            Some(parent) if !parent.is_empty() => format!("{parent}/{name}"),
            _ => name,
        };
        self.paths.insert(index, path);
    }

    /// The renderer components of a GameObject: its mesh, materials and skin.
    fn attach_components(
        &mut self,
        file: &str,
        node: usize,
        game_object: &Document,
    ) -> Result<(), String> {
        let mut filter: Option<(String, i64, &Document)> = None;
        let mut mesh_renderer: Option<&Document> = None;
        let mut skinned: Option<&Document> = None;
        for entry in game_object
            .body
            .get("m_Component")
            .and_then(Value::as_seq)
            .unwrap_or_default()
        {
            let Some(component) = entry.get("component") else {
                continue;
            };
            let Some(reference) = Reference::of(component) else {
                continue;
            };
            if reference.is_null() {
                continue;
            }
            let Some((component_file, doc)) = self.world.resolve(file, component) else {
                continue;
            };
            match doc.class_id {
                33 => {
                    let Some(mesh_value) = doc.body.get("m_Mesh") else {
                        continue;
                    };
                    let Some(mesh_reference) = Reference::of(mesh_value) else {
                        continue;
                    };
                    if mesh_reference.is_null() {
                        continue;
                    }
                    let Some((mesh_file, mesh_doc)) = self.world.resolve(file, mesh_value) else {
                        continue;
                    };
                    filter = Some((mesh_file, mesh_reference.id, mesh_doc));
                }
                23 => {
                    self.renderer_nodes
                        .insert((component_file.clone(), doc.file_id), node);
                    mesh_renderer = Some(doc);
                }
                137 => {
                    self.renderer_nodes
                        .insert((component_file.clone(), doc.file_id), node);
                    skinned = Some(doc);
                }
                205 => {
                    let levels = doc
                        .body
                        .get("m_LODs")
                        .and_then(Value::as_seq)
                        .unwrap_or_default()
                        .iter()
                        .map(|level| PendingLodLevel {
                            height: float_of(level, "screenRelativeHeight"),
                            renderers: level
                                .get("renderers")
                                .and_then(Value::as_seq)
                                .unwrap_or_default()
                                .iter()
                                .filter_map(|entry| entry.get("renderer").and_then(Reference::of))
                                .filter(|reference| !reference.is_null())
                                .collect(),
                        })
                        .collect();
                    self.pending_lods.push(PendingLod {
                        node,
                        file: component_file.clone(),
                        levels,
                    });
                }
                // Animation: the clips it names are what the viewer can play.
                111 => {
                    for key in ["m_Animation", "m_Animations"] {
                        let Some(value) = doc.body.get(key) else {
                            continue;
                        };
                        let entries: Vec<&Value> = match value.as_seq() {
                            Some(entries) => entries.iter().collect(),
                            None => vec![value],
                        };
                        for entry in entries {
                            let Some(clip) = Reference::of(entry) else {
                                continue;
                            };
                            if clip.is_null() {
                                continue;
                            }
                            let Some((clip_file, clip_doc)) =
                                self.world.resolve_ref(&component_file, &clip)
                            else {
                                continue;
                            };
                            if clip_doc.class_id == 74
                                && !self.clips.iter().any(|(_, id)| *id == clip_doc.file_id)
                            {
                                self.clips.push((clip_file, clip_doc.file_id));
                            }
                        }
                    }
                }
                _ => {}
            }
        }

        if let Some(renderer) = skinned {
            let Some(mesh_value) = renderer.body.get("m_Mesh") else {
                return Ok(());
            };
            let Some(mesh_reference) = Reference::of(mesh_value) else {
                return Ok(());
            };
            if mesh_reference.is_null() {
                return Ok(());
            }
            let Some((mesh_file, mesh_doc)) = self.world.resolve(file, mesh_value) else {
                return Ok(());
            };
            let materials = self.renderer_materials(file, renderer);
            if let Some(mesh) = self.mesh(&mesh_file, mesh_reference.id, mesh_doc, true, &materials)
            {
                self.nodes[node]["mesh"] = json!(mesh);
            }
            let mut joints = Vec::new();
            for bone in renderer
                .body
                .get("m_Bones")
                .and_then(Value::as_seq)
                .unwrap_or_default()
            {
                let Some(bone_reference) = Reference::of(bone) else {
                    continue;
                };
                if bone_reference.is_null() {
                    continue;
                }
                let Some((bone_file, bone_doc)) = self.world.resolve(file, bone) else {
                    continue;
                };
                joints.push(self.node(&bone_file, bone_doc, None)?);
            }
            if !joints.is_empty() {
                let matrices = bind_matrices(&mesh_doc.body);
                if matrices.len() < joints.len() * 16 {
                    self.errors.push(format!(
                        "{mesh_file}: {} joints but {} bind matrices",
                        joints.len(),
                        matrices.len() / 16
                    ));
                }
                let (offset, length) = self.push_f32(&matrices);
                self.skins.push(json!({
                    "joints": joints,
                    "inverseBindMatrices": { "offset": offset, "length": length },
                }));
                self.nodes[node]["skin"] = json!(self.skins.len() - 1);
            }
            return Ok(());
        }

        if let Some((mesh_file, mesh_id, mesh_doc)) = filter {
            let materials = match mesh_renderer {
                Some(renderer) => self.renderer_materials(file, renderer),
                None => Vec::new(),
            };
            if let Some(mesh) = self.mesh(&mesh_file, mesh_id, mesh_doc, false, &materials) {
                self.nodes[node]["mesh"] = json!(mesh);
            }
        }
        Ok(())
    }

    /// Resolves each LODGroup's renderer references into node indices now that the whole
    /// hierarchy has been visited. Levels keep Unity's order: index 0 is the highest detail.
    fn resolve_lods(&mut self) {
        let pending = std::mem::take(&mut self.pending_lods);
        for group in pending {
            if group.levels.len() < 2 {
                continue;
            }
            let mut levels = Vec::with_capacity(group.levels.len());
            let mut has_nodes = false;
            for level in group.levels {
                let mut nodes = Vec::new();
                for renderer in level.renderers {
                    let Some((renderer_file, renderer_doc)) =
                        self.world.resolve_ref(&group.file, &renderer)
                    else {
                        continue;
                    };
                    let key = (renderer_file, renderer_doc.file_id);
                    if let Some(&node) = self.renderer_nodes.get(&key)
                        && !nodes.contains(&node)
                    {
                        nodes.push(node);
                    }
                }
                has_nodes |= !nodes.is_empty();
                levels.push(json!({ "height": level.height, "nodes": nodes }));
            }
            if has_nodes {
                self.lods
                    .push(json!({ "node": group.node, "levels": levels }));
            }
        }
    }

    /// The materials a renderer names, as package material indices.
    fn renderer_materials(&mut self, file: &str, renderer: &Document) -> Vec<Option<usize>> {
        let mut materials = Vec::new();
        for entry in renderer
            .body
            .get("m_Materials")
            .and_then(Value::as_seq)
            .unwrap_or_default()
        {
            let reference = Reference::of(entry);
            let resolved = reference.as_ref().filter(|reference| !reference.is_null());
            let Some(reference) = resolved else {
                materials.push(None);
                continue;
            };
            let Some((material_file, material_doc)) = self.world.resolve_ref(file, reference)
            else {
                materials.push(None);
                continue;
            };
            materials.push(Some(self.material(
                &material_file,
                reference.id,
                material_doc,
            )));
        }
        materials
    }

    /// A mesh document as package geometry: one primitive per submesh.
    fn mesh(
        &mut self,
        file: &str,
        id: i64,
        doc: &Document,
        skinned: bool,
        materials: &[Option<usize>],
    ) -> Option<usize> {
        if !self.mode.meshes {
            return None;
        }
        let key = (file.to_string(), id, skinned);
        if let Some(index) = self.mesh_cache.get(&key) {
            return Some(*index);
        }
        let read = |path: &str, offset: usize, size: usize| {
            self.world.stream(file, path, offset, size)
        };
        let source = crate::texture::Source {
            node: file,
            read: &read,
        };
        let vertices = match mesh::decode_from(&doc.body, &source) {
            Ok(vertices) => vertices,
            Err(error) => {
                self.errors.push(format!("{file}: {error:#}"));
                return None;
            }
        };
        let vertex_count = vertices.positions.len() / 3;
        let position = self.push_f32(&vertices.positions);
        let normal = (!vertices.normals.is_empty()).then(|| self.push_f32(&vertices.normals));
        let tangent = (!vertices.tangents.is_empty()).then(|| self.push_f32(&vertices.tangents));
        let color = (!vertices.colors.is_empty()).then(|| self.push_f32(&vertices.colors));
        let uv = (!vertices.uv[0].is_empty()).then(|| self.push_f32(&vertices.uv[0]));
        let joints = (!vertices.joints.is_empty()).then(|| {
            let bytes: Vec<u8> = vertices
                .joints
                .iter()
                .flat_map(|joint| joint.to_le_bytes())
                .collect();
            self.push_bytes(&bytes)
        });
        let weights = (!vertices.weights.is_empty()).then(|| self.push_f32(&vertices.weights));

        let mut primitives = Vec::new();
        for (submesh, (first, count, base)) in vertices.runs.iter().copied().enumerate() {
            let mut indices = Vec::with_capacity(count);
            for triangle in vertices
                .indices
                .get(first..first + count)
                .unwrap_or_default()
                .chunks_exact(3)
            {
                // The handedness conversion mirrors the geometry, so the winding flips.
                for corner in [0usize, 2, 1] {
                    let index = triangle[corner] as i64 + base as i64;
                    if index >= 0 {
                        indices.push(index as u32);
                    }
                }
            }
            if indices.is_empty() {
                continue;
            }
            let (offset, _) = self.push_u32(&indices);
            let mut primitive = JsonMap::new();
            primitive.insert(
                "position".into(),
                json!({ "offset": position.0, "count": vertex_count }),
            );
            for (key, attribute) in [
                ("normal", normal),
                ("tangent", tangent),
                ("color", color),
                ("uv", uv),
                ("joints", joints),
                ("weights", weights),
            ] {
                if let Some((offset, _)) = attribute {
                    primitive.insert(key.into(), json!({ "offset": offset }));
                }
            }
            primitive.insert(
                "indices".into(),
                json!({ "offset": offset, "count": indices.len() }),
            );
            if let Some(Some(material)) = materials.get(submesh).or_else(|| materials.last()) {
                primitive.insert("material".into(), json!(material));
            }
            primitives.push(J::Object(primitive));
        }
        if primitives.is_empty() {
            self.errors.push(format!("{file}: {id} has no triangles"));
            return None;
        }
        let name = doc
            .body
            .get("m_Name")
            .and_then(Value::as_str)
            .unwrap_or("mesh");
        self.meshes
            .push(json!({ "name": name, "primitives": primitives }));
        let index = self.meshes.len() - 1;
        self.mesh_cache.insert(key, index);
        Some(index)
    }

    /// A material document as a package material, with its textures resolved.
    fn material(&mut self, file: &str, id: i64, doc: &Document) -> usize {
        let key = (file.to_string(), id);
        if let Some(index) = self.material_cache.get(&key) {
            return *index;
        }
        let body = &doc.body;
        let name = body
            .get("m_Name")
            .and_then(Value::as_str)
            .unwrap_or("material")
            .to_string();
        let properties = properties(body);

        let base = properties
            .texture(&["_MainTex", "_BaseMap", "_BaseColorMap"])
            .or_else(|| properties.texture_like(&["maintex", "basemap", "albedo", "diffuse"]))
            .cloned();
        let mask = properties.texture(&["_MaskMap"]).cloned();
        let metallic = properties
            .texture(&["_MetallicGlossMap", "_MetallicRoughnessMap"])
            .or_else(|| properties.texture_like(&["metallic", "roughness", "gloss", "smooth"]))
            .cloned();
        let normal = properties
            .texture(&["_BumpMap", "_NormalMap"])
            .or_else(|| properties.texture_like(&["normal", "bump"]))
            .cloned();
        let occlusion = properties
            .texture(&["_OcclusionMap"])
            .or_else(|| properties.texture_like(&["occlusion", "ambientocclusion", "_ao"]))
            .cloned();
        let emission_map = properties
            .texture(&["_EmissionMap"])
            .or_else(|| properties.texture_like(&["emission", "emissive"]))
            .cloned();
        let emission = properties
            .color(&["_EmissionColor", "_EmissiveColor"])
            .unwrap_or([0.0, 0.0, 0.0, 1.0]);
        let mode = properties.float(&["_Mode"]).unwrap_or(0.0);
        let surface = properties.float(&["_Surface"]).unwrap_or(0.0);
        let clip = properties.float(&["_AlphaClip"]).unwrap_or(0.0);

        let mut material = JsonMap::new();
        material.insert("name".into(), json!(name));
        material.insert(
            "baseColor".into(),
            json!(
                properties
                    .color(&["_Color", "_BaseColor"])
                    .unwrap_or([1.0, 1.0, 1.0, 1.0])
            ),
        );
        material.insert(
            "metallic".into(),
            json!(properties.float(&["_Metallic"]).unwrap_or(0.0)),
        );
        material.insert(
            "roughness".into(),
            json!(
                1.0 - properties
                    .float(&["_Glossiness", "_Smoothness"])
                    .unwrap_or(0.5)
            ),
        );
        if let Some(index) = base.and_then(|env| self.texture(file, &env, Role::Color)) {
            material.insert("baseColorTexture".into(), json!(index));
        }
        material.insert(
            "normalScale".into(),
            json!(properties.float(&["_BumpScale"]).unwrap_or(1.0)),
        );
        if let Some(env) = normal
            && let Some(index) = self.texture(file, &env, Role::Normal)
        {
            material.insert("normalTexture".into(), json!(index));
        }
        if let Some(env) = mask {
            // One image carries occlusion in G, roughness in G/B.
            if let Some(index) = self.texture(file, &env, Role::Mask) {
                material.insert("roughnessTexture".into(), json!(index));
                material.insert("metalnessTexture".into(), json!(index));
                material.insert("occlusionTexture".into(), json!(index));
            }
        } else {
            if let Some(env) = metallic
                && let Some(index) = self.texture(file, &env, Role::MetallicGloss)
            {
                material.insert("roughnessTexture".into(), json!(index));
                material.insert("metalnessTexture".into(), json!(index));
            }
            if let Some(env) = occlusion
                && let Some(index) = self.texture(file, &env, Role::Occlusion)
            {
                material.insert("occlusionTexture".into(), json!(index));
                material.insert(
                    "occlusionStrength".into(),
                    json!(properties.float(&["_OcclusionStrength"]).unwrap_or(1.0)),
                );
            }
        }
        if emission[0].max(emission[1]).max(emission[2]) > 0.0 {
            material.insert(
                "emissive".into(),
                json!([emission[0], emission[1], emission[2]]),
            );
            if let Some(env) = emission_map
                && let Some(index) = self.texture(file, &env, Role::Emissive)
            {
                material.insert("emissiveTexture".into(), json!(index));
            }
        }
        let alpha = if mode == 1.0 || clip >= 0.5 {
            ("MASK", properties.float(&["_Cutoff"]).unwrap_or(0.5))
        } else if (2.0..=3.0).contains(&mode) || surface >= 0.5 {
            ("BLEND", 0.5)
        } else {
            ("OPAQUE", 0.5)
        };
        material.insert("alphaMode".into(), json!(alpha.0));
        material.insert("alphaCutoff".into(), json!(alpha.1));
        material.insert(
            "doubleSided".into(),
            json!(properties.float(&["_Cull"]).unwrap_or(2.0) == 0.0),
        );
        self.materials.push(J::Object(material));
        let index = self.materials.len() - 1;
        self.material_cache.insert(key, index);
        index
    }

    /// One material texture, channel-fixed for its role and stored as an RGBA8 image.
    fn texture(&mut self, file: &str, env: &TexEnv, role: Role) -> Option<usize> {
        if !self.mode.images {
            return None;
        }
        let reference = env.reference.as_ref()?;
        if reference.is_null() {
            return None;
        }
        let (texture_file, doc) = self.world.resolve_ref(file, reference)?;
        let key = (texture_file.clone(), reference.id, role_key(role));
        if let Some(cached) = self.texture_cache.get(&key) {
            return *cached;
        }
        let name = doc
            .body
            .get("m_Name")
            .and_then(Value::as_str)
            .unwrap_or("texture")
            .to_string();
        let read = |path: &str, offset: usize, size: usize| {
            self.world.stream(&texture_file, path, offset, size)
        };
        let source = crate::texture::Source {
            node: &texture_file,
            read: &read,
        };
        let decoded = match texture::decode_class_capped(
            doc.class_id,
            &doc.body,
            Some(&source),
            self.mode.image_max_side,
        ) {
            Ok(image) => {
                let fixed = texture::fixup(&image, &doc.body, role);
                let (width, height, rgba) = rgba8(&fixed);
                (width, height, rgba)
            }
            Err(error) => {
                self.errors.push(format!("{texture_file}: {error}"));
                self.texture_cache.insert(key, None);
                return None;
            }
        };
        let (width, height, rgba) = decoded;
        let (offset, length) = self.push_bytes(&rgba);
        self.images.push(json!({
            "name": name,
            "width": width,
            "height": height,
            "offset": offset,
            "length": length,
        }));
        let image = self.images.len() - 1;
        let light = matches!(role, Role::Color | Role::Emissive);
        self.textures.push(json!({
            "image": image,
            "repeat": env.scale,
            "offset": env.offset,
            "wrap": texture_wrap(&doc.body),
            "colorSpace": if light { "srgb" } else { "linear" },
        }));
        let index = self.textures.len() - 1;
        self.texture_cache.insert(key, Some(index));
        Some(index)
    }

    /// Turns the clips into package animations (or a report for the ones it cannot decode).
    fn animations(&mut self, root: usize, root_path: &str, clips: &[(String, i64)]) {
        for (file, id) in clips {
            let Some(doc) = self.world.file(file).and_then(|docs| docs.doc(*id)) else {
                continue;
            };
            let name = doc
                .body
                .get("m_Name")
                .and_then(Value::as_str)
                .unwrap_or("clip")
                .to_string();
            if !anim::is_generic(&doc.body) {
                self.animations.push(json!({
                    "name": name,
                    "unsupported": "stored as muscle data (compressed), which is not decoded",
                }));
                continue;
            }
            let mut tracks = Vec::new();
            let mut duration: f32 = 0.0;
            for curve in anim::curves(&doc.body) {
                let Some(node) = self.resolve_path(root, root_path, &curve.path) else {
                    continue;
                };
                let (times, _) = self.push_f32(&curve.times);
                let (values, _) = self.push_f32(&curve.values);
                duration = duration.max(curve.times.last().copied().unwrap_or(0.0));
                let path = match curve.channel {
                    anim::Channel::Translation => "position",
                    anim::Channel::Scale => "scale",
                    // Eulers are already quaternions (`anim::euler`).
                    anim::Channel::Rotation | anim::Channel::Euler => "quaternion",
                };
                tracks.push(json!({
                    "node": node,
                    "path": path,
                    "times": { "offset": times, "count": curve.times.len() },
                    "values": { "offset": values, "count": curve.times.len() },
                }));
            }
            if tracks.is_empty() {
                self.animations.push(json!({
                    "name": name,
                    "unsupported": "its curves do not resolve into this hierarchy",
                }));
                continue;
            }
            self.animations.push(json!({
                "name": name,
                "duration": duration,
                "tracks": tracks,
            }));
        }
    }

    /// Resolves a curve binding path (`Arm/Hand`) into a node of the package.
    fn resolve_path(&self, root: usize, root_path: &str, path: &str) -> Option<usize> {
        if path.is_empty() {
            return Some(root);
        }
        let wanted = if root_path.is_empty() {
            path.to_string()
        } else {
            format!("{root_path}/{path}")
        };
        if let Some((index, _)) = self.paths.iter().find(|(_, value)| **value == wanted) {
            return Some(*index);
        }
        // A path that names a suffix of a node's path still identifies that node.
        let suffix = format!("/{path}");
        self.paths
            .iter()
            .filter(|(_, value)| value.ends_with(&suffix) || value.as_str() == path)
            .min_by_key(|(_, value)| value.len())
            .map(|(index, _)| *index)
    }
}
