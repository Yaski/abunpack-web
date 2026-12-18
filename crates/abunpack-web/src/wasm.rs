//! The WebAssembly surface: one [`Session`] over a set of bundles, working on bytes only.
//!
//! The page passes the names and bytes of every selected bundle at once, so `bundle:CAB-...`
//! references resolve across the set. Everything the UI asks for afterwards is a string of JSON, a
//! string of text, or one object holding a JSON description next to transferred bytes; there is no
//! filesystem and no C code in this build.

use std::collections::HashSet;
use std::sync::Arc;

use serde_json::{Value as Json, json};
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;

use crate::doc::Value;
use crate::emit::{EmitOptions, Format};
use unbound_bundle::bundle::Archive;
use crate::world::World;

/// What the catalog shows for one object.
struct Asset {
    bundle: String,
    file: String,
    id: i64,
    name: String,
    /// The Unity type from the type tree (`Texture2D`, `AudioClip`, ...).
    unity_type: String,
    /// The display kind the viewer switches on.
    kind: &'static str,
    /// The bytes the object takes in its serialized file.
    size: usize,
    /// The bytes it takes once decoded (RGBA pixels, geometry, PCM samples, text), when known.
    decoded: Option<usize>,
    /// Cheap facts for sorting and the table view: size, mips and format of a texture, triangles
    /// of a mesh, bones/textures/meshes of a model. Filled from the parsed objects, never by
    /// decoding pixels or geometry.
    meta: Json,
}

/// A set of open bundles.
#[wasm_bindgen]
pub struct Session {
    world: World,
    assets: Vec<Asset>,
}

/// Sets a property of a JS object.
fn set(object: &js_sys::Object, key: &str, value: &JsValue) {
    let _ = js_sys::Reflect::set(object, &JsValue::from_str(key), value);
}

fn number(object: &js_sys::Object, key: &str, value: usize) {
    set(object, key, &JsValue::from_f64(value as f64));
}

fn truth(object: &js_sys::Object, key: &str, value: bool) {
    set(object, key, &JsValue::from_bool(value));
}

#[wasm_bindgen]
impl Session {
    /// Opens every passed bundle. `names` and `blobs` are parallel arrays; a bundle that cannot be
    /// read fails the call (the page reports which one).
    ///
    /// `progress`, when given, is called as `(phase, done, total, detail)` with `phase` `"bundles"`
    /// after every archive is unpacked and `"documents"` after every serialized file is read, so a
    /// large set shows where it is instead of freezing the dialog.
    #[wasm_bindgen(constructor)]
    pub fn open(
        names: Vec<String>,
        blobs: js_sys::Array,
        progress: Option<js_sys::Function>,
    ) -> Result<Session, JsError> {
        if names.len() != blobs.length() as usize {
            return Err(JsError::new("names and blobs must have the same length"));
        }
        let report = |phase: &str, done: usize, total: usize, detail: &str| {
            if let Some(progress) = &progress {
                let _ = progress.call4(
                    &JsValue::NULL,
                    &JsValue::from_str(phase),
                    &JsValue::from_f64(done as f64),
                    &JsValue::from_f64(total as f64),
                    &JsValue::from_str(detail),
                );
            }
        };
        let total = names.len();
        let mut opened = Vec::with_capacity(total);
        for (index, name) in names.into_iter().enumerate() {
            report("bundles", index, total, &name);
            let blob: js_sys::Uint8Array = blobs
                .get(index as u32)
                .dyn_into()
                .map_err(|_| JsError::new("every blob must be a Uint8Array"))?;
            let bytes = blob.to_vec();
            let size = bytes.len() as u64;
            let archive = Archive::open_bytes_with(
                bytes,
                0,
                &mut |done, total_bytes| {
                    report(
                        "unpacking",
                        done as usize,
                        total_bytes as usize,
                        &name,
                    );
                },
            )
            .map_err(|error| JsError::new(&format!("{name}: {error:#}")))?;
            opened.push((name.clone(), Arc::new(archive), size));
            report("bundles", index + 1, total, &name);
        }
        install_panic_hook();
        let world = World::from_owned_with(opened, |done, files| {
            report("documents", done, files, "");
        });
        let assets = collect_assets(&world);
        Ok(Session { world, assets })
    }

    /// Bundle metadata: files, sizes, Unity versions, per-file asset counts, dependencies and read
    /// errors.
    pub fn bundles(&self) -> String {
        let bundles: Vec<Json> = self
            .world
            .bundles()
            .iter()
            .map(|bundle| {
                let files: Vec<Json> = bundle
                    .nodes
                    .iter()
                    .filter(|(_, serialized)| *serialized)
                    .map(|(path, _)| {
                        let count = self
                            .assets
                            .iter()
                            .filter(|asset| asset.bundle == bundle.name && asset.file == *path)
                            .count();
                        json!({ "path": path, "serialized": true, "assets": count })
                    })
                    .collect();
                json!({
                    "name": bundle.name,
                    "size": bundle.size,
                    "unityVersion": bundle.unity_version,
                    "files": files,
                    "dependencies": bundle.dependencies,
                    "errors": bundle.errors,
                })
            })
            .collect();
        Json::Array(bundles).to_string()
    }

    /// The asset inventory of the whole set, in catalog order.
    pub fn assets(&self) -> String {
        let assets: Vec<Json> = self
            .assets
            .iter()
            .map(|asset| {
                json!({
                    "id": format!("{}/{}#{}", asset.bundle, asset.file, asset.id),
                    "bundle": asset.bundle,
                    "file": asset.file,
                    "pathId": asset.id.to_string(),
                    "name": asset.name,
                    "type": asset.unity_type,
                    "kind": asset.kind,
                    "size": asset.size,
                    "decodedSize": asset.decoded,
                    "meta": asset.meta,
                })
            })
            .collect();
        Json::Array(assets).to_string()
    }

    /// One object's fields as text (Unity's YAML shape), for the text viewer.
    pub fn document(&self, bundle: &str, file: &str, id: &str) -> Result<String, JsError> {
        let doc = self.document_of(bundle, file, id)?;
        let options = EmitOptions {
            format: Format::Yaml,
            inline_hex: true,
            ..EmitOptions::default()
        };
        let (text, _) = crate::emit::render(&doc.body, &options, "blobs/");
        Ok(format!(
            "# {} (class {}, path id {})\n{text}",
            doc.type_name, doc.class_id, doc.file_id
        ))
    }

    /// A `TextAsset`'s text, or the document of any other object, for the text viewer.
    pub fn text(&self, bundle: &str, file: &str, id: &str) -> Result<String, JsError> {
        let doc = self.document_of(bundle, file, id)?;
        if doc.class_id == 49
            && let Some(text) = doc.body.get("m_Script").and_then(Value::as_str)
        {
            return Ok(text.to_string());
        }
        self.document(bundle, file, id)
    }

    /// A texture's layout without decoding any pixels: sizes, mips, faces and layers.
    pub fn texture_info(&self, bundle: &str, file: &str, id: &str) -> Result<String, JsError> {
        let doc = self.document_of(bundle, file, id)?;
        let layout = crate::texture::layout_of_class(doc.class_id, &doc.body);
        let info = json!({
            "width": layout.width,
            "height": layout.height,
            "mips": layout.mips,
            "layers": layout.depth,
            "faces": layout.faces,
            "format": layout.format.max(0),
            "formatName": texture_format_name(layout.format),
            "dimension": layout.dimension,
            "kind": match layout.dimension {
                4 => "cube",
                5 => "array",
                3 => "3d",
                6 => "cube-array",
                _ => "2d",
            },
            "hdr": layout.hdr(),
        });
        Ok(info.to_string())
    }

    /// One level of a texture: the layout, the level's own size and its pixels.
    ///
    /// `pixels` is a `Uint8Array` of RGBA8 rows top-down, or a `Float32Array` of RGBA floats for a
    /// half/float (HDR) format, which the page maps to the display range with its exposure control.
    pub fn texture(
        &self,
        bundle: &str,
        file: &str,
        id: &str,
        mip: usize,
        layer: usize,
        face: usize,
    ) -> Result<js_sys::Object, JsError> {
        let doc = self.document_of(bundle, file, id)?;
        let read =
            |path: &str, offset: usize, size: usize| self.world.stream(file, path, offset, size);
        let source = crate::texture::Source { node: file, read: &read };
        let (layout, level) =
            crate::texture::decode_one(doc.class_id, &doc.body, Some(&source), mip, layer, face)
                .map_err(|error| JsError::new(&error))?;
        let object = js_sys::Object::new();
        number(&object, "width", level.width);
        number(&object, "height", level.height);
        number(&object, "mip", level.mip);
        number(&object, "layer", level.slice);
        number(&object, "face", level.face);
        number(&object, "mips", layout.mips);
        number(&object, "layers", layout.depth);
        number(&object, "faces", layout.faces);
        number(&object, "format", layout.format.max(0) as usize);
        number(&object, "dimension", layout.dimension.max(0) as usize);
        truth(&object, "hdr", layout.hdr());
        set(
            &object,
            "formatName",
            &JsValue::from_str(texture_format_name(layout.format)),
        );
        set(
            &object,
            "kind",
            &JsValue::from_str(match layout.dimension {
                4 => "cube",
                5 => "array",
                3 => "3d",
                6 => "cube-array",
                _ => "2d",
            }),
        );
        match &level.pixels {
            crate::texture::Pixels::Rgba(pixels) => set(
                &object,
                "pixels",
                &js_sys::Uint8Array::from(pixels.as_slice()),
            ),
            crate::texture::Pixels::Float(pixels) => set(
                &object,
                "pixels",
                &js_sys::Float32Array::from(pixels.as_slice()),
            ),
        }
        Ok(object)
    }

    /// A small RGBA8 preview of a texture, at most `max` texels on its longest side.
    ///
    /// The cheapest mip is decoded and box-filtered, so a card costs a fraction of the full image.
    pub fn preview(
        &self,
        bundle: &str,
        file: &str,
        id: &str,
        max: usize,
    ) -> Result<js_sys::Object, JsError> {
        let doc = self.document_of(bundle, file, id)?;
        let read =
            |path: &str, offset: usize, size: usize| self.world.stream(file, path, offset, size);
        let source = crate::texture::Source { node: file, read: &read };
        let (layout, preview) =
            crate::texture::preview(doc.class_id, &doc.body, Some(&source), max.max(1))
                .map_err(|error| JsError::new(&error))?;
        let object = js_sys::Object::new();
        number(&object, "width", preview.width);
        number(&object, "height", preview.height);
        number(&object, "mips", layout.mips);
        number(&object, "layers", layout.depth);
        number(&object, "faces", layout.faces);
        number(&object, "format", layout.format.max(0) as usize);
        truth(&object, "hdr", layout.hdr());
        set(
            &object,
            "formatName",
            &JsValue::from_str(texture_format_name(layout.format)),
        );
        set(
            &object,
            "kind",
            &JsValue::from_str(match layout.dimension {
                4 => "cube",
                5 => "array",
                3 => "3d",
                6 => "cube-array",
                _ => "2d",
            }),
        );
        set(
            &object,
            "pixels",
            &js_sys::Uint8Array::from(preview.rgba.as_slice()),
        );
        Ok(object)
    }

    /// A model root as the page's scene package: JSON plus one binary buffer.
    ///
    /// `images` false leaves the textures out, so the page draws the geometry while the pixels are
    /// still being decoded; [`Session::scene_images`] then delivers them.
    pub fn scene(
        &self,
        bundle: &str,
        file: &str,
        id: &str,
        images: bool,
    ) -> Result<js_sys::Object, JsError> {
        let id = parse_id(id)?;
        if self.world.bundle_of(file) != Some(bundle) {
            return Err(JsError::new(&format!("{file} is not part of {bundle}")));
        }
        let mode = if images {
            crate::scene::Mode::FULL
        } else {
            crate::scene::Mode::GEOMETRY
        };
        let package =
            crate::scene::build_mode(&self.world, file, id, mode).map_err(|error| JsError::new(&error))?;
        Ok(scene_object(&package))
    }

    /// The textures of a scene, without its geometry: the images and the texture definitions, ready
    /// for the page to attach to a scene it already built.
    pub fn scene_images(
        &self,
        bundle: &str,
        file: &str,
        id: &str,
        max_side: usize,
    ) -> Result<js_sys::Object, JsError> {
        let id = parse_id(id)?;
        if self.world.bundle_of(file) != Some(bundle) {
            return Err(JsError::new(&format!("{file} is not part of {bundle}")));
        }
        let package =
            crate::scene::build_mode(&self.world, file, id, crate::scene::Mode::textures(max_side))
                .map_err(|error| JsError::new(&error))?;
        Ok(scene_object(&package))
    }

    /// An audio clip as WAV bytes plus its metadata; a codec the build cannot decode comes back as
    /// `error` with the rest of the metadata still filled in.
    pub fn audio(&self, bundle: &str, file: &str, id: &str) -> Result<js_sys::Object, JsError> {
        let doc = self.document_of(bundle, file, id)?;
        let body = &doc.body;
        let name = body
            .get("m_Name")
            .and_then(Value::as_str)
            .unwrap_or("clip")
            .to_string();
        let resource = crate::audio::Resource::of(body)
            .ok_or_else(|| JsError::new("the clip names no FMOD bank"))?;
        let bank = self
            .world
            .stream(file, resource.stream_file(), resource.offset, resource.size)
            .ok_or_else(|| JsError::new("the clip's FMOD bank is not in the bundle"))?;
        let sound = unbound_bundle::fsb5::parse(&bank, resource.subsound)
            .map_err(|error| JsError::new(&format!("{error:#}")))?;
        let object = js_sys::Object::new();
        set(&object, "name", &JsValue::from_str(&name));
        set(&object, "codec", &JsValue::from_str(sound.codec.name()));
        number(&object, "channels", sound.channels);
        number(&object, "rate", sound.rate as usize);
        number(&object, "frames", sound.frames);
        number(
            &object,
            "duration",
            if sound.rate == 0 {
                0
            } else {
                sound.frames / sound.rate as usize
            },
        );
        let loaded = crate::audio::decode(&bank, resource.subsound);
        match loaded {
            Ok(clip) => {
                let wav = crate::audio::wav(clip.channels as u16, clip.rate, &clip.samples);
                set(&object, "wav", &js_sys::Uint8Array::from(wav.as_slice()));
            }
            Err(error) => {
                set(&object, "error", &JsValue::from_str(&format!("{error:#}")));
            }
        }
        Ok(object)
    }
}

impl Session {
    fn document_of(
        &self,
        bundle: &str,
        file: &str,
        id: &str,
    ) -> Result<&crate::doc::Document, JsError> {
        let id = parse_id(id)?;
        if self.world.bundle_of(file) != Some(bundle) {
            return Err(JsError::new(&format!("{file} is not part of {bundle}")));
        }
        let docs = self
            .world
            .file(file)
            .ok_or_else(|| JsError::new(&format!("no file {file}")))?;
        docs.doc(id)
            .ok_or_else(|| JsError::new(&format!("no object {id} in {file}")))
    }
}

/// A scene package as the page receives it: JSON plus the binary buffer it points into.
fn scene_object(package: &crate::scene::Package) -> js_sys::Object {
    let object = js_sys::Object::new();
    set(&object, "json", &JsValue::from_str(&package.json));
    set(
        &object,
        "bin",
        &js_sys::Uint8Array::from(package.bin.as_slice()),
    );
    object
}

fn parse_id(id: &str) -> Result<i64, JsError> {
    id.parse()
        .map_err(|_| JsError::new(&format!("path id {id} is not a number")))
}

/// Unity's `TextureFormat` names for the formats this build converts or reports.
fn texture_format_name(format: i64) -> &'static str {
    match format {
        1 => "Alpha8",
        2 => "ARGB4444",
        3 => "RGB24",
        4 => "RGBA32",
        5 => "ARGB32",
        7 => "RGB565",
        9 => "R16",
        10 => "DXT1",
        12 => "DXT5",
        13 => "RGBA4444",
        14 => "BGRA32",
        15 => "RHalf",
        16 => "RGHalf",
        17 => "RGBAHalf",
        18 => "RFloat",
        19 => "RGFloat",
        20 => "RGBAFloat",
        24 => "BC6H",
        25 => "BC7",
        26 => "BC4",
        27 => "BC5",
        34 => "ETC1",
        41 => "ETC2 RGB+A1",
        45 => "ETC2 RGB",
        46 => "ETC2 RGBA",
        48 => "ASTC 4x4",
        62 => "RG16",
        63 => "R8",
        73 => "RGB48",
        74 => "RGBA64",
        _ => "unknown format",
    }
}

/// Walks every readable file and classifies its objects for the catalog.
fn collect_assets(world: &World) -> Vec<Asset> {
    let mut assets = Vec::new();
    for bundle in world.bundles() {
        for (path, serialized) in &bundle.nodes {
            if !serialized {
                continue;
            }
            let Some(docs) = world.file(path) else {
                continue;
            };
            // GameObjects whose Transform has no parent are the models (prefab and scene roots).
            let mut roots: HashSet<i64> = HashSet::new();
            for doc in docs.docs() {
                if !matches!(doc.class_id, 4 | 224) {
                    continue;
                }
                if reference_id(doc.body.get("m_Father")) != Some(0) {
                    continue;
                }
                if let Some(game_object) = reference_id(doc.body.get("m_GameObject")) {
                    roots.insert(game_object);
                }
            }
            let models = model_counts(world, path, &roots);
            for doc in docs.docs() {
                let Some(kind) = kind_of(doc, &roots) else {
                    continue;
                };
                assets.push(Asset {
                    bundle: bundle.name.clone(),
                    file: path.clone(),
                    id: doc.file_id,
                    name: name_of(doc),
                    unity_type: doc.type_name.clone(),
                    kind,
                    size: stored_size(doc, docs.size(doc.file_id)),
                    decoded: decoded_size(kind, doc),
                    meta: asset_meta(doc, &models),
                });
            }
        }
    }
    assets
}

/// What an asset takes in the bundle: its object plus any stream it reads.
///
/// A texture's pixels usually live in the bundle's `.resS` (by `m_StreamData.size`), a clip's bank
/// in `.resource` (`m_Resource.m_Size`), a mesh's vertices in `.resS` too; the object itself is then
/// only a few hundred bytes and would understate the asset badly.
fn stored_size(doc: &crate::doc::Document, object_size: usize) -> usize {
    let number = |value: Option<&Value>| {
        value
            .and_then(Value::as_str)
            .and_then(|text| text.trim().parse::<usize>().ok())
            .unwrap_or(0)
    };
    let mut size = object_size;
    match doc.class_id {
        // Texture2D, Cubemap, Texture3D, Texture2DArray, CubemapArray, Mesh.
        28 | 89 | 117 | 187 | 188 | 43 => {
            if let Some(stream) = doc.body.get("m_StreamData").and_then(Value::as_map) {
                size += number(stream.get("size"));
            }
        }
        // AudioClip: the FSB5 bank in the `.resource` stream.
        83 => {
            if let Some(resource) = doc.body.get("m_Resource").and_then(Value::as_map) {
                size += number(resource.get("m_Size"));
            }
        }
        _ => {}
    }
    size
}

/// What an asset costs once decoded, when its kind has a meaningful answer.
///
/// A texture is counted as RGBA8 (floats as RGBA32F) for every mip, face and layer; a mesh as its
/// vertex data plus index buffer; audio as 16-bit PCM samples; text as its bytes. A model root and
/// the other kinds have no single answer, so they fall back to the stored size.
fn decoded_size(kind: &str, doc: &crate::doc::Document) -> Option<usize> {
    match kind {
        "texture" => crate::texture::decoded_bytes(doc.class_id, &doc.body),
        "model" if doc.class_id == 43 => crate::mesh::storage_bytes(&doc.body),
        "audio" => audio_bytes(&doc.body),
        "text" => doc
            .body
            .get("m_Script")
            .and_then(Value::as_str)
            .map(str::len),
        _ => None,
    }
}

/// An `AudioClip` as decoded 16-bit PCM: its length in seconds at its sample rate and channels.
fn audio_bytes(body: &Value) -> Option<usize> {
    let number = |key: &str| {
        body.get(key)
            .and_then(Value::as_str)
            .and_then(|text| text.trim().parse::<f64>().ok())
    };
    let seconds = number("m_Length")?;
    let rate = number("m_Frequency")?;
    let channels = number("m_Channels")?;
    if seconds <= 0.0 || rate <= 0.0 || channels <= 0.0 {
        return None;
    }
    Some((seconds * rate * channels * 2.0).round() as usize)
}

/// What a model root holds: joints of its skinned meshes and the textures its materials use.
#[derive(Default)]
struct ModelCounts {
    bones: usize,
    meshes: usize,
    textures: std::collections::HashSet<(String, i64)>,
}

/// The cheap facts of one object, for sorting and the table: never decodes pixels or geometry.
fn asset_meta(
    doc: &crate::doc::Document,
    models: &std::collections::HashMap<i64, ModelCounts>,
) -> Json {
    match doc.class_id {
        // Texture2D, Cubemap, Texture3D, Texture2DArray, CubemapArray.
        28 | 89 | 117 | 187 | 188 => {
            let layout = crate::texture::layout_of_class(doc.class_id, &doc.body);
            json!({
                "width": layout.width,
                "height": layout.height,
                "mips": layout.mips,
                "layers": layout.depth,
                "faces": layout.faces,
                "format": texture_format_name(layout.format),
            })
        }
        // Mesh: counts straight from the header, no vertex or index data is read.
        43 => match mesh_counts(&doc.body) {
            Some((vertices, triangles)) => json!({ "vertices": vertices, "triangles": triangles }),
            None => json!({}),
        },
        83 => match audio_seconds(&doc.body) {
            Some(seconds) => json!({ "seconds": seconds }),
            None => json!({}),
        },
        // Sprite: the rect, the pivot and the physics shape the preview draws.
        213 => match sprite_rect(&doc.body) {
            Some((width, height)) => {
                let number = |value: Option<&Value>, key: &str| {
                    value
                        .and_then(Value::as_map)
                        .and_then(|map| map.get(key))
                        .and_then(Value::as_str)
                        .and_then(|text| text.trim().parse::<f64>().ok())
                        .unwrap_or(0.0)
                };
                let pivot = doc.body.get("m_Pivot");
                let physics: Vec<Json> = doc
                    .body
                    .get("m_PhysicsShape")
                    .and_then(Value::as_seq)
                    .unwrap_or_default()
                    .iter()
                    .map(|polygon| {
                        let points: Vec<Json> = polygon
                            .as_seq()
                            .unwrap_or_default()
                            .iter()
                            .map(|point| json!([number(Some(point), "x"), number(Some(point), "y")]))
                            .collect();
                        Json::Array(points)
                    })
                    .filter(|polygon| matches!(polygon, Json::Array(points) if points.len() > 2))
                    .collect();
                json!({
                    "width": width,
                    "height": height,
                    "pivot": [number(pivot, "x"), number(pivot, "y")],
                    "pixelsPerUnit": number(Some(&doc.body), "m_PixelsToUnits"),
                    "physics": physics,
                })
            }
            None => json!({}),
        },
        1 => match models.get(&doc.file_id) {
            Some(counts) => json!({
                "bones": counts.bones,
                "meshes": counts.meshes,
                "textures": counts.textures.len(),
            }),
            None => json!({}),
        },
        _ => json!({}),
    }
}

/// The on-screen pixel size of a sprite: its `m_Rect`, or the atlas rect it cuts out.
fn sprite_rect(body: &Value) -> Option<(usize, usize)> {
    let read = |value: Option<&Value>, key: &str| {
        value
            .and_then(Value::as_map)
            .and_then(|map| map.get(key))
            .and_then(Value::as_str)
            .and_then(|text| text.trim().parse::<f64>().ok())
            .unwrap_or(0.0)
    };
    let rect = body.get("m_Rect");
    let mut width = read(rect, "width");
    let mut height = read(rect, "height");
    if width <= 0.0 || height <= 0.0 {
        let texture = body.get("m_RD").and_then(|data| data.get("textureRect"));
        width = read(texture, "width");
        height = read(texture, "height");
    }
    (width > 0.0 && height > 0.0).then_some((width.round() as usize, height.round() as usize))
}

/// Vertex and triangle counts of a mesh document, compressed or not.
fn mesh_counts(body: &Value) -> Option<(usize, usize)> {
    let number = |value: Option<&Value>, key: &str| {
        value
            .and_then(Value::as_map)
            .and_then(|map| map.get(key))
            .and_then(Value::as_str)
            .and_then(|text| text.trim().parse::<i64>().ok())
            .unwrap_or(0)
            .max(0) as usize
    };
    let compressed = body.get("m_CompressedMesh");
    let mut vertices = number(body.get("m_VertexData"), "m_VertexCount");
    if vertices == 0 {
        // A compressed mesh stores x, y, z components of every vertex in `m_Vertices`.
        vertices = number(compressed.and_then(|c| c.get("m_Vertices")), "m_NumItems") / 3;
    }
    // A compressed mesh keeps a triangle count in `m_CompressedMesh.m_Triangles.m_NumItems`.
    let mut indices = number(compressed.and_then(|c| c.get("m_Triangles")), "m_NumItems");
    if indices == 0 {
        // Otherwise the submeshes say how many indices they draw (triangles only).
        indices = body
            .get("m_SubMeshes")
            .and_then(Value::as_seq)
            .unwrap_or_default()
            .iter()
            .filter(|sub| {
                sub.get("topology")
                    .and_then(Value::as_str)
                    .and_then(|text| text.trim().parse::<i64>().ok())
                    .unwrap_or(0)
                    == 0
            })
            .map(|sub| {
                sub.get("indexCount")
                    .and_then(Value::as_str)
                    .and_then(|text| text.trim().parse::<i64>().ok())
                    .unwrap_or(0)
                    .max(0) as usize
            })
            .sum();
    }
    if vertices == 0 && indices == 0 {
        return None;
    }
    Some((vertices, indices / 3))
}

/// A clip's length in seconds.
fn audio_seconds(body: &Value) -> Option<f64> {
    let length = body
        .get("m_Length")
        .and_then(Value::as_str)
        .and_then(|text| text.trim().parse::<f64>().ok())?;
    (length > 0.0).then_some(length)
}

/// Per root GameObject of one file: bones, meshes and distinct textures of its renderers.
///
/// Only headers are read: a renderer names its bones and materials, a material names its texture
/// slots. Nothing is decoded, so a whole set costs one pass over the parsed objects.
fn model_counts(
    world: &World,
    file: &str,
    roots: &HashSet<i64>,
) -> std::collections::HashMap<i64, ModelCounts> {
    use std::collections::HashMap;
    let mut counts: HashMap<i64, ModelCounts> = HashMap::new();
    let Some(docs) = world.file(file) else {
        return counts;
    };
    // Transform id -> (its GameObject, its father transform), and GameObject -> its transform.
    let mut transform_of_go: HashMap<i64, i64> = HashMap::new();
    let mut transform: HashMap<i64, (i64, i64)> = HashMap::new();
    for doc in docs.docs() {
        if !matches!(doc.class_id, 4 | 224) {
            continue;
        }
        let Some(go) = reference_id(doc.body.get("m_GameObject")) else {
            continue;
        };
        let father = reference_id(doc.body.get("m_Father")).unwrap_or(0);
        transform_of_go.insert(go, doc.file_id);
        transform.insert(doc.file_id, (go, father));
    }
    for doc in docs.docs() {
        // MeshRenderer, SkinnedMeshRenderer.
        if !matches!(doc.class_id, 23 | 137) {
            continue;
        }
        let Some(go) = reference_id(doc.body.get("m_GameObject")) else {
            continue;
        };
        // Walk up from this renderer's transform to the root of its prefab.
        let mut root = go;
        let mut current = transform_of_go.get(&go).copied().unwrap_or(0);
        for _ in 0..1024 {
            let Some((owner, father)) = transform.get(&current) else {
                break;
            };
            root = *owner;
            if *father == 0 {
                break;
            }
            current = *father;
        }
        if !roots.contains(&root) {
            continue;
        }
        let entry = counts.entry(root).or_default();
        if doc.class_id == 137 {
            entry.bones += doc
                .body
                .get("m_Bones")
                .and_then(Value::as_seq)
                .map(|bones| bones.len())
                .unwrap_or(0);
        } else {
            entry.meshes += 1;
        }
        for material in doc
            .body
            .get("m_Materials")
            .and_then(Value::as_seq)
            .unwrap_or_default()
        {
            let Some((material_file, material)) = world.resolve(file, material) else {
                continue;
            };
            for texture in material_textures(&material.body) {
                entry.textures.insert((material_file.clone(), texture));
            }
        }
    }
    counts
}

/// The texture references a material's saved properties name, one per filled slot.
fn material_textures(body: &Value) -> Vec<i64> {
    let Some(entries) = body
        .get("m_SavedProperties")
        .and_then(|properties| properties.get("m_TexEnvs"))
        .and_then(Value::as_seq)
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries {
        let Some(id) = entry
            .get("second")
            .and_then(|second| reference_id(second.get("m_Texture")))
        else {
            continue;
        };
        if id != 0 {
            out.push(id);
        }
    }
    out
}

/// Turns a Rust panic into a console error: without a hook the page only sees the wasm trap
/// ("RuntimeError: unreachable"), which says nothing about what went wrong.
fn install_panic_hook() {
    std::panic::set_hook(Box::new(|info| {
        let console = js_sys::Reflect::get(&js_sys::global(), &JsValue::from_str("console"))
            .unwrap_or(JsValue::UNDEFINED);
        if let Ok(error) = js_sys::Reflect::get(&console, &JsValue::from_str("error"))
            && let Ok(function) = error.dyn_into::<js_sys::Function>()
        {
            let text = format!("abunpack panic: {info}");
            let _ = function.call1(&console, &JsValue::from_str(&text));
        }
    }));
}

fn reference_id(value: Option<&Value>) -> Option<i64> {
    let map = value?.as_map()?;
    map.get("fileID")?.as_str()?.trim().parse::<i64>().ok()
}

/// The catalog kind of an object, or `None` when it is not worth an entry.
///
/// Components (Transform, renderers, colliders, scripts) and container objects are skipped: the
/// catalog lists assets, not every serialized object. Materials, clips, controllers, fonts and
/// sprites stay as "other", which the text viewer opens as a document; a `Mesh` is a model, because
/// it opens in the 3D view on its own.
fn kind_of(doc: &crate::doc::Document, roots: &HashSet<i64>) -> Option<&'static str> {
    match doc.class_id {
        // Texture2D, Cubemap, Texture3D, Texture2DArray, CubemapArray.
        28 | 89 | 117 | 187 | 188 => Some("texture"),
        83 => Some("audio"),
        49 => Some("text"),
        // A model root (`GameObject`) and a `Mesh`, which opens in the same 3D view.
        1 => roots.contains(&doc.file_id).then_some("model"),
        43 => Some("model"),
        // A Sprite: a shape cut out of a texture, listed and previewed on its own.
        213 => Some("sprite"),
        // Material, AnimationClip, AnimatorController (both forms), state machine parts, Font,
        // SpriteAtlas.
        21 | 74 | 91 | 93 | 1107 | 1102 | 1109 | 206 | 128 | 687078895 => Some("other"),
        _ => None,
    }
}

fn name_of(doc: &crate::doc::Document) -> String {
    doc.body
        .get("m_Name")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| format!("{} {}", doc.type_name, doc.file_id))
}
