//! Mesh documents: Unity's vertex streams (m_VertexData) and index buffer, decoded into
//! positions, normals, tangents, colours, UV sets, skin weights and indices.
//!
//! The result is already in the page's right-handed frame: positions and normals are mirrored
//! through Z, the bitangent sign flips and triangle winding is reversed by the caller when it
//! writes indices. The UV origin is chosen by the caller: glTF wants v measured from the top of the
//! image, while the page draws with Unity's own bottom-up v and `flipY = true` on a top-down image.

use anyhow::{Context, Result};

use crate::doc::Value;
use crate::material::integer_of;
use crate::texture::Source;

/// Where v = 0 of a UV is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UvOrigin {
    /// The top of the image (glTF, whose textures are uploaded unflipped).
    TopLeft,
    /// The bottom of the image (Unity; the page uploads textures with `flipY`).
    BottomLeft,
}

#[derive(Debug)]
pub struct Vertices {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub tangents: Vec<f32>,
    pub colors: Vec<f32>,
    pub uv: [Vec<f32>; 4],
    pub joints: Vec<u16>,
    pub weights: Vec<f32>,
    pub indices: Vec<u32>,
    /// Per submesh: first index, count, base vertex.
    pub runs: Vec<(usize, usize, i32)>,
}

impl Vertices {
    pub fn position_bounds(&self) -> ([f32; 3], [f32; 3]) {
        let mut min = [f32::INFINITY; 3];
        let mut max = [f32::NEG_INFINITY; 3];
        for position in self.positions.chunks_exact(3) {
            for axis in 0..3 {
                min[axis] = min[axis].min(position[axis]);
                max[axis] = max[axis].max(position[axis]);
            }
        }
        if !min[0].is_finite() {
            min = [0.0; 3];
            max = [0.0; 3];
        }
        (min, max)
    }

    pub fn index_runs(&self) -> impl Iterator<Item = (usize, usize, i32)> + '_ {
        self.runs.iter().copied()
    }
}

fn size_of_format(format: i64) -> usize {
    match format {
        0 | 10 | 11 => 4,
        1 | 4 | 5 | 8 | 9 => 2,
        _ => 1,
    }
}

fn read_component(format: i64, bytes: &[u8]) -> f32 {
    match format {
        0 => f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
        1 => crate::texture::half(u16::from_le_bytes([bytes[0], bytes[1]])),
        2 => bytes[0] as f32 / 255.0,
        3 => (bytes[0] as i8 as f32 / 127.0).max(-1.0),
        4 => u16::from_le_bytes([bytes[0], bytes[1]]) as f32 / 65535.0,
        5 => (i16::from_le_bytes([bytes[0], bytes[1]]) as f32 / 32767.0).max(-1.0),
        6 => bytes[0] as f32,
        7 => bytes[0] as i8 as f32,
        8 => u16::from_le_bytes([bytes[0], bytes[1]]) as f32,
        9 => i16::from_le_bytes([bytes[0], bytes[1]]) as f32,
        10 => u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f32,
        _ => i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f32,
    }
}

fn hex(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len() / 2);
    let raw = text.as_bytes();
    for pair in raw.chunks_exact(2) {
        let hi = (pair[0] as char).to_digit(16).unwrap_or(0) as u8;
        let lo = (pair[1] as char).to_digit(16).unwrap_or(0) as u8;
        out.push(hi << 4 | lo);
    }
    out
}

/// A document field that holds bytes: hexadecimal text, or a range into the serialized file.
fn payload(value: Option<&Value>, source: Option<&Source>, what: &str) -> Result<Vec<u8>> {
    match value {
        Some(Value::Blob { offset, length }) => {
            let source = source.with_context(|| format!("{what} needs the bundle's bytes"))?;
            (source.read)(source.node, *offset, *length)
                .with_context(|| format!("{what} is not in the serialized file"))
        }
        Some(Value::Scalar(text)) => Ok(hex(text)),
        _ => Ok(Vec::new()),
    }
}

/// The bytes a mesh's geometry takes: vertex data plus the index buffer, inline or streamed.
///
/// `None` for a compressed mesh (whose decoded size is not known from the header alone) and for a
/// document whose bytes are not available.
pub fn storage_bytes(body: &Value) -> Option<usize> {
    if integer_of(body, "m_MeshCompression") != 0 {
        return None;
    }
    let vertex_data = body.get("m_VertexData")?;
    let mut bytes = payload_len(vertex_data.get("_typelessdata"));
    if bytes == 0 {
        bytes = payload_len(vertex_data.get("m_DataSize"));
    }
    if bytes == 0 {
        let stream = body
            .get("m_StreamData")
            .or_else(|| vertex_data.get("m_StreamData"))
            .and_then(Value::as_map);
        if let Some(stream) = stream {
            bytes = stream
                .get("size")
                .and_then(Value::as_str)
                .and_then(|text| text.trim().parse::<usize>().ok())
                .unwrap_or(0);
        }
    }
    bytes += payload_len(body.get("m_IndexBuffer"));
    (bytes > 0).then_some(bytes)
}

/// The bytes of a payload field: a range's length, or half of a hexadecimal scalar.
fn payload_len(value: Option<&Value>) -> usize {
    match value {
        Some(Value::Blob { length, .. }) => *length,
        Some(Value::Scalar(text)) => text.len() / 2,
        Some(Value::Map(map)) => map
            .get("_bytes")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            .max(0) as usize,
        _ => 0,
    }
}

/// A mesh document read in full (vertex bytes inline, as a document exported from a bundle), with
/// Unity's UV origin.
pub fn decode(body: &Value) -> Result<Vertices> {
    decode_with(body, None, UvOrigin::TopLeft)
}

/// A mesh document whose payloads may be ranges into the serialized file (the browser's documents),
/// with Unity's own UV origin so the page's flipped textures line up.
pub fn decode_from(body: &Value, source: &Source) -> Result<Vertices> {
    decode_with(body, Some(source), UvOrigin::BottomLeft)
}

fn encode_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        out.push(DIGITS[(byte >> 4) as usize] as char);
        out.push(DIGITS[(byte & 0x0f) as usize] as char);
    }
    out
}

/// Replaces every `Value::Blob` with the hexadecimal scalar Unbound's mesh decoder expects.
fn materialize_blobs(value: &mut Value, source: Option<&Source>) -> Result<()> {
    match value {
        Value::Blob { offset, length } => {
            let bytes = if *length == 0 {
                Vec::new()
            } else {
                let source =
                    source.context("a compressed mesh payload needs the bundle's bytes")?;
                (source.read)(source.node, *offset, *length)
                    .context("a compressed mesh payload is not in the serialized file")?
            };
            *value = Value::Scalar(encode_hex(&bytes));
        }
        Value::Seq(items) => {
            for item in items {
                materialize_blobs(item, source)?;
            }
        }
        Value::Map(map) => {
            for (_, item) in &mut map.0 {
                materialize_blobs(item, source)?;
            }
        }
        Value::Null | Value::Scalar(_) => {}
    }
    Ok(())
}

/// A mesh whose Model Importer "Mesh Compression" stores vertices as quantized bitstreams in
/// `m_CompressedMesh`; `m_VertexData` is then empty. Unbound decodes the packed streams; this
/// translates the result into the page's frame and vertex layout.
fn decode_compressed(
    body: &Value,
    source: Option<&Source>,
    uv_origin: UvOrigin,
) -> Result<Vertices> {
    let mut materialized = body.clone();
    materialize_blobs(&mut materialized, source)?;
    let mesh = unbound_assets::serialized_mesh::read_mesh(&materialized)
        .context("decoding Unity's compressed mesh streams")?;
    let mut vertices = Vertices {
        positions: Vec::new(),
        normals: Vec::new(),
        tangents: Vec::new(),
        colors: Vec::new(),
        uv: std::array::from_fn(|_| Vec::new()),
        joints: Vec::new(),
        weights: Vec::new(),
        indices: mesh.indices,
        runs: Vec::new(),
    };
    for position in &mesh.positions {
        vertices
            .positions
            .extend_from_slice(&[position[0], position[1], -position[2]]);
    }
    for normal in &mesh.normals {
        vertices
            .normals
            .extend_from_slice(&[normal[0], normal[1], -normal[2]]);
    }
    for tangent in &mesh.tangents {
        vertices.tangents.extend_from_slice(&[
            tangent[0],
            tangent[1],
            -tangent[2],
            -tangent[3],
        ]);
    }
    for color in &mesh.colors {
        vertices.colors.extend_from_slice(color);
    }
    for (channel, uvs) in mesh.uvs.iter().take(4).enumerate() {
        for value in uvs {
            let v = match uv_origin {
                UvOrigin::TopLeft => 1.0 - value[1],
                UvOrigin::BottomLeft => value[1],
            };
            vertices.uv[channel].extend_from_slice(&[value[0], v]);
        }
    }
    for (weights, bones) in mesh.bone_weights.iter().zip(&mesh.bone_indices) {
        vertices.weights.extend_from_slice(weights);
        vertices.joints.extend_from_slice(&[
            bones[0] as u16,
            bones[1] as u16,
            bones[2] as u16,
            bones[3] as u16,
        ]);
    }
    for [first, count, base, topology] in mesh.submeshes {
        if topology != 0 {
            continue;
        }
        let first = first.max(0) as usize;
        let first = first.min(vertices.indices.len());
        let count = (count.max(0) as usize).min(vertices.indices.len() - first) / 3 * 3;
        if count == 0 {
            continue;
        }
        vertices.runs.push((first, count, base));
    }
    if vertices.runs.is_empty() && !vertices.indices.is_empty() {
        let count = vertices.indices.len() / 3 * 3;
        vertices.runs.push((0, count, 0));
    }
    Ok(vertices)
}

fn decode_with(body: &Value, source: Option<&Source>, uv_origin: UvOrigin) -> Result<Vertices> {
    if integer_of(body, "m_MeshCompression") != 0 {
        return decode_compressed(body, source, uv_origin);
    }
    let vertex_data = body
        .get("m_VertexData")
        .context("a mesh without vertex data")?;
    let count = integer_of(vertex_data, "m_VertexCount").max(0) as usize;
    let mut data = payload(vertex_data.get("_typelessdata"), source, "vertex data")?;
    if data.is_empty()
        && let Some(value) = vertex_data.get("m_DataSize")
        && value.as_blob().is_some()
    {
        // A raw document keeps the vertex bytes in `m_DataSize`; an exported one renames them to
        // `_typelessdata` and leaves the size there.
        data = payload(Some(value), source, "vertex data")?;
    }
    if data.is_empty() {
        // A mesh whose vertex data lives in a `.resS` stream: the `StreamingInfo` sits on the mesh
        // body (some versions keep it inside `m_VertexData`).
        let stream = body
            .get("m_StreamData")
            .or_else(|| vertex_data.get("m_StreamData"))
            .and_then(Value::as_map);
        if let Some(stream) = stream {
            let path = stream.get("path").and_then(Value::as_str).unwrap_or("");
            let offset = stream
                .get("offset")
                .and_then(Value::as_str)
                .and_then(|text| text.trim().parse::<usize>().ok())
                .unwrap_or(0);
            let size = stream
                .get("size")
                .and_then(Value::as_str)
                .and_then(|text| text.trim().parse::<usize>().ok())
                .unwrap_or(0);
            if !path.is_empty() && size > 0 {
                let source =
                    source.with_context(|| format!("its stream {path} needs the bundle's bytes"))?;
                data = (source.read)(path, offset, size)
                    .with_context(|| format!("its stream {path} is not in the bundle"))?;
            }
        }
    }
    let channels: Vec<(usize, usize, i64, usize)> = vertex_data
        .get("m_Channels")
        .and_then(Value::as_seq)
        .unwrap_or_default()
        .iter()
        .map(|channel| {
            (
                integer_of(channel, "stream") as usize,
                integer_of(channel, "offset") as usize,
                integer_of(channel, "format"),
                (integer_of(channel, "dimension") & 0xf) as usize,
            )
        })
        .collect();
    let streams = channels
        .iter()
        .map(|channel| channel.0 + 1)
        .max()
        .unwrap_or(0);
    let mut stride = vec![0usize; streams];
    for &(stream, offset, format, dimension) in &channels {
        if dimension > 0 {
            stride[stream] = stride[stream].max(offset + size_of_format(format) * dimension);
        }
    }
    let mut start = vec![0usize; streams];
    let mut at = 0usize;
    for stream in 0..streams {
        start[stream] = at;
        at += stride[stream] * count;
        at = at.div_ceil(16) * 16;
    }

    let read = |channel: usize| -> Option<Vec<[f32; 4]>> {
        let &(stream, offset, format, dimension) = channels.get(channel)?;
        if dimension == 0 {
            return None;
        }
        let size = size_of_format(format);
        let mut values = Vec::with_capacity(count);
        for vertex in 0..count {
            let base = start[stream] + vertex * stride[stream] + offset;
            let mut value = [0.0f32; 4];
            for (slot, item) in value.iter_mut().enumerate().take(dimension.min(4)) {
                let from = base + slot * size;
                let Some(bytes) = data.get(from..from + size) else {
                    continue;
                };
                *item = read_component(format, bytes);
            }
            values.push(value);
        }
        Some(values)
    };

    let mut vertices = Vertices {
        positions: Vec::new(),
        normals: Vec::new(),
        tangents: Vec::new(),
        colors: Vec::new(),
        uv: std::array::from_fn(|_| Vec::new()),
        joints: Vec::new(),
        weights: Vec::new(),
        indices: Vec::new(),
        runs: Vec::new(),
    };
    if let Some(positions) = read(0) {
        for position in positions {
            vertices
                .positions
                .extend_from_slice(&[position[0], position[1], -position[2]]);
        }
    }
    if let Some(normals) = read(1) {
        for normal in normals {
            vertices
                .normals
                .extend_from_slice(&[normal[0], normal[1], -normal[2]]);
        }
    }
    if let Some(tangents) = read(2) {
        for tangent in tangents {
            // The bitangent sign flips with the handedness conversion.
            vertices.tangents.extend_from_slice(&[
                tangent[0],
                tangent[1],
                -tangent[2],
                -tangent[3],
            ]);
        }
    }
    if let Some(colors) = read(3) {
        for color in colors {
            vertices.colors.extend_from_slice(&color);
        }
    }
    for channel in 0..4 {
        if let Some(uv) = read(4 + channel) {
            for value in uv {
                let v = match uv_origin {
                    UvOrigin::TopLeft => 1.0 - value[1],
                    UvOrigin::BottomLeft => value[1],
                };
                vertices.uv[channel].extend_from_slice(&[value[0], v]);
            }
        }
    }
    if let Some(indices) = read(13) {
        for joint in indices {
            vertices.joints.extend_from_slice(&[
                joint[0] as u16,
                joint[1] as u16,
                joint[2] as u16,
                joint[3] as u16,
            ]);
        }
    }
    if let Some(weights) = read(12) {
        for weight in weights {
            vertices.weights.extend_from_slice(&weight);
        }
    }

    let index_bytes = payload(body.get("m_IndexBuffer"), source, "the index buffer")?;
    let wide = integer_of(body, "m_IndexFormat") == 1;
    vertices.indices = if wide {
        index_bytes
            .chunks_exact(4)
            .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
            .collect()
    } else {
        index_bytes
            .chunks_exact(2)
            .map(|b| u16::from_le_bytes([b[0], b[1]]) as u32)
            .collect()
    };
    let index_size = if wide { 4 } else { 2 };
    for submesh in body
        .get("m_SubMeshes")
        .and_then(Value::as_seq)
        .unwrap_or_default()
    {
        let topology = integer_of(submesh, "topology");
        if topology != 0 {
            // Only triangles are exported (glTF has no quads).
            continue;
        }
        let first = (integer_of(submesh, "firstByte").max(0) as usize / index_size)
            .min(vertices.indices.len());
        let count = (integer_of(submesh, "indexCount").max(0) as usize)
            .min(vertices.indices.len() - first)
            / 3
            * 3;
        let base = integer_of(submesh, "baseVertex") as i32;
        if count == 0 {
            continue;
        }
        vertices.runs.push((first, count, base));
    }
    if vertices.runs.is_empty() && !vertices.indices.is_empty() {
        let count = vertices.indices.len() / 3 * 3;
        vertices.runs.push((0, count, 0));
    }
    Ok(vertices)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::Map;

    fn map(entries: Vec<(&str, Value)>) -> Value {
        let mut map = Map::default();
        for (key, value) in entries {
            map.insert(key, value);
        }
        Value::Map(map)
    }

    fn scalar(text: &str) -> Value {
        Value::Scalar(text.to_string())
    }

    /// One vertex at (0.5, 1, -2) with UV (0.25, 0.75), no indices.
    fn one_vertex() -> Value {
        let mut data = Vec::new();
        for value in [0.5f32, 1.0, -2.0, 0.25, 0.75] {
            data.extend_from_slice(&value.to_le_bytes());
        }
        let hex: String = data.iter().map(|byte| format!("{byte:02x}")).collect();
        let channels: Vec<Value> = (0..14)
            .map(|channel| {
                let (offset, dimension) = match channel {
                    0 => (0, 3),
                    4 => (12, 2),
                    _ => (0, 0),
                };
                map(vec![
                    ("stream", scalar("0")),
                    ("offset", scalar(&offset.to_string())),
                    ("format", scalar("0")),
                    ("dimension", scalar(&dimension.to_string())),
                ])
            })
            .collect();
        map(vec![
            (
                "m_VertexData",
                map(vec![
                    ("m_VertexCount", scalar("1")),
                    ("m_Channels", Value::Seq(channels)),
                    ("_typelessdata", Value::Scalar(hex)),
                ]),
            ),
            ("m_IndexBuffer", scalar("")),
            ("m_SubMeshes", Value::Seq(Vec::new())),
        ])
    }

    #[test]
    fn uvs_keep_unitys_origin_for_the_page_and_flip_for_gltf() {
        let body = one_vertex();
        let read = |_: &str, _: usize, _: usize| None;
        let source = Source {
            node: "mesh",
            read: &read,
        };
        // The page uploads a top-down image with flipY, so it wants Unity's v as it is.
        let page = decode_from(&body, &source).unwrap();
        assert_eq!(page.uv[0], vec![0.25, 0.75]);
        // glTF measures v from the top of an unflipped image.
        let gltf = decode(&body).unwrap();
        assert_eq!(gltf.uv[0], vec![0.25, 0.25]);
    }

    #[test]
    fn compressed_mesh_decodes_blob_payloads() {
        // Three vertices (-1,-1,-1), (1,-1,-1), (-1,1,-1) packed as 8-bit coordinates, and the
        // triangle [0, 1, 2] packed as three 2-bit indices (0x24).
        let bytes = vec![0, 0, 0, 255, 0, 0, 0, 255, 0, 0x24];
        let body = map(vec![
            ("m_Name", scalar("CompressedTri")),
            ("m_MeshCompression", scalar("2")),
            ("m_IsReadable", scalar("1")),
            ("m_IndexFormat", scalar("0")),
            ("m_IndexBuffer", Value::Scalar(String::new())),
            (
                "m_SubMeshes",
                Value::Seq(vec![map(vec![
                    ("firstByte", scalar("0")),
                    ("indexCount", scalar("3")),
                    ("baseVertex", scalar("0")),
                    ("topology", scalar("0")),
                ])]),
            ),
            (
                "m_CompressedMesh",
                map(vec![
                    (
                        "m_Vertices",
                        map(vec![
                            ("m_NumItems", scalar("9")),
                            ("m_Range", scalar("2")),
                            ("m_Start", scalar("-1")),
                            ("m_Data", Value::Blob { offset: 0, length: 9 }),
                            ("m_BitSize", scalar("8")),
                        ]),
                    ),
                    (
                        "m_Triangles",
                        map(vec![
                            ("m_NumItems", scalar("3")),
                            ("m_Data", Value::Blob { offset: 9, length: 1 }),
                            ("m_BitSize", scalar("2")),
                        ]),
                    ),
                ]),
            ),
        ]);
        let read = |_: &str, offset: usize, size: usize| {
            Some(bytes.get(offset..offset + size)?.to_vec())
        };
        let source = Source {
            node: "mesh",
            read: &read,
        };
        let page = decode_from(&body, &source).unwrap();
        assert_eq!(
            page.positions,
            vec![-1.0, -1.0, 1.0, 1.0, -1.0, 1.0, -1.0, 1.0, 1.0]
        );
        assert_eq!(page.indices, vec![0, 1, 2]);
        assert_eq!(page.runs, vec![(0, 3, 0)]);
    }
}
