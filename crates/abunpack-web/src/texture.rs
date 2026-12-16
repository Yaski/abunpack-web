//! Texture documents: layout (mips, faces, layers), pixel conversion to RGBA8 or float, and the
//! channel fixups a material role needs.
//!
//! Block-compressed data (DXT/BC, ETC, EAC, ASTC) is decoded here as well; for textures inside an
//! archive the vendored bundle reader has usually converted them to RGBA32 already, which this
//! module then reads as a plain 2D chain. The PNG/EXR writers are CLI-only (`encode`), so the
//! WebAssembly build gets pixels without any C dependency.

use crate::doc::Value;
use crate::emit::hex_bytes;

/// A decoded image level, rows top-down.
#[derive(Debug, Clone)]
pub enum Decoded {
    Rgba8 {
        width: usize,
        height: usize,
        rgba: Vec<u8>,
    },
    Rgba32f {
        width: usize,
        height: usize,
        rgba: Vec<f32>,
    },
}

impl Decoded {
    pub fn width(&self) -> usize {
        match self {
            Decoded::Rgba8 { width, .. } | Decoded::Rgba32f { width, .. } => *width,
        }
    }

    pub fn height(&self) -> usize {
        match self {
            Decoded::Rgba8 { height, .. } | Decoded::Rgba32f { height, .. } => *height,
        }
    }

    /// The RGBA8 pixels when the image is 8-bit (rows top-down).
    pub fn rgba8(&self) -> Option<&[u8]> {
        match self {
            Decoded::Rgba8 { rgba, .. } => Some(rgba),
            Decoded::Rgba32f { .. } => None,
        }
    }

    /// An 8-bit image of already-converted pixels.
    pub fn from_rgba8(width: usize, height: usize, rgba: Vec<u8>) -> Self {
        Decoded::Rgba8 {
            width,
            height,
            rgba,
        }
    }

    /// A float image of already-converted pixels.
    pub fn from_rgba32f(width: usize, height: usize, rgba: Vec<f32>) -> Self {
        Decoded::Rgba32f {
            width,
            height,
            rgba,
        }
    }
}

/// How a material uses a texture, which decides the channel fixup a copy needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Role {
    Color,
    Normal,
    MetallicGloss,
    /// URP's `_MaskMap`: metallic in R, occlusion in G, smoothness in A.
    Mask,
    Occlusion,
    Emissive,
}

/// Converts an image's channels to what a material role expects.
pub fn fixup(image: &Decoded, body: &Value, role: Role) -> Decoded {
    let Some(pixels) = image.rgba8() else {
        // Float images stay as they are: nothing here has to tone them into bytes.
        return image.clone();
    };
    let mut out = pixels.to_vec();
    match role {
        Role::MetallicGloss => {
            // Unity: metallic in R, smoothness in A. glTF: G = roughness, B = metallic.
            for texel in out.chunks_exact_mut(4) {
                let (metallic, smoothness) = (texel[0], texel[3]);
                texel[0] = 255;
                texel[1] = 255 - smoothness;
                texel[2] = metallic;
            }
        }
        Role::Mask => {
            // URP `_MaskMap`: R = metallic, G = occlusion, A = smoothness.
            for texel in out.chunks_exact_mut(4) {
                let (metallic, occlusion, smoothness) = (texel[0], texel[1], texel[3]);
                texel[0] = occlusion;
                texel[1] = 255 - smoothness;
                texel[2] = metallic;
            }
        }
        Role::Normal => fixup_normal(&mut out, body),
        Role::Color | Role::Emissive | Role::Occlusion => {}
    }
    Decoded::from_rgba8(image.width(), image.height(), out)
}

/// Two-channel normal maps (Unity's DXT5nm and BC5) keep X and Y only: Z is rebuilt.
fn fixup_normal(pixels: &mut [u8], body: &Value) {
    let source = body
        .get("m_SourceTextureFormat")
        .and_then(Value::as_str)
        .and_then(|text| text.trim().parse::<i64>().ok())
        .or_else(|| {
            body.get("m_TextureFormat")
                .and_then(Value::as_str)
                .and_then(|text| text.trim().parse().ok())
        });
    // 12 = DXT5 (Unity's normal maps keep X in A), 27 = BC5 (X in R, Y in G).
    let (x_from, y_from) = match source {
        Some(12) => (3, 1),
        Some(27) => (0, 1),
        _ => return,
    };
    for texel in pixels.chunks_exact_mut(4) {
        let x = texel[x_from] as f32 / 127.5 - 1.0;
        let y = texel[y_from] as f32 / 127.5 - 1.0;
        let z = (1.0 - x * x - y * y).max(0.0).sqrt();
        texel[0] = ((x * 0.5 + 0.5) * 255.0).round() as u8;
        texel[1] = ((y * 0.5 + 0.5) * 255.0).round() as u8;
        texel[2] = ((z * 0.5 + 0.5) * 255.0).round() as u8;
        texel[3] = 255;
    }
}

/// Why a texture cannot be read.
pub fn unsupported(format: i64) -> String {
    format!("texture format {format} is not converted")
}

/// Where a document's bytes live: the serialized file itself for inline payloads, plus the
/// stream files next to it.
pub struct Source<'a> {
    /// The serialized file the document was read from; inline ranges are relative to it.
    pub node: &'a str,
    /// Reads `size` bytes at `offset` of a file of the bundle (the serialized file or its streams).
    pub read: &'a dyn Fn(&str, usize, usize) -> Option<Vec<u8>>,
}

/// A texture's layout: one image size plus how many mips, faces and layers it holds.
#[derive(Debug, Clone, Copy)]
pub struct TextureLayout {
    pub width: usize,
    pub height: usize,
    /// Layer count for `Texture2DArray`, `Texture3D` and `CubemapArray` (1 otherwise).
    pub depth: usize,
    /// 6 for cubemaps and cubemap arrays, 1 otherwise.
    pub faces: usize,
    pub mips: usize,
    pub format: i64,
    /// Unity's `TextureDimension`: 2 = 2D, 3 = 3D, 4 = cube, 5 = 2D array, 6 = cube array.
    pub dimension: i64,
}

impl TextureLayout {
    pub fn hdr(&self) -> bool {
        matches!(self.format, 15..=20)
    }
}

/// One decoded image: a mip of a face of a layer.
#[derive(Debug, Clone)]
pub enum Pixels {
    Rgba(Vec<u8>),
    Float(Vec<f32>),
}

impl Pixels {
    pub fn rgba8(&self) -> Option<&[u8]> {
        match self {
            Pixels::Rgba(pixels) => Some(pixels),
            Pixels::Float(_) => None,
        }
    }

    pub fn floats(&self) -> Option<&[f32]> {
        match self {
            Pixels::Float(pixels) => Some(pixels),
            Pixels::Rgba(_) => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct TextureLevel {
    pub mip: usize,
    pub face: usize,
    pub slice: usize,
    pub width: usize,
    pub height: usize,
    pub pixels: Pixels,
}

/// A texture's levels in storage order.
#[derive(Debug, Clone)]
pub struct TextureData {
    pub layout: TextureLayout,
    pub levels: Vec<TextureLevel>,
}

fn field<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body.get(key)?.as_str()
}

pub fn scalar(body: &Value, key: &str) -> i64 {
    field(body, key)
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0)
}

/// The texture's layout from its document fields.
///
/// The dimension comes from `m_TextureDimension`; a document without one (the array and 3D
/// classes) is a plain 2D chain and is read by [`layout_of_class`] instead.
pub fn layout_of(body: &Value) -> TextureLayout {
    let dimension = match scalar(body, "m_TextureDimension") {
        0 => 2,
        declared => declared,
    };
    layout_with(body, dimension)
}

/// The layout of a texture of a known class: `Texture3D`, `Texture2DArray` and `CubemapArray`
/// keep their kind in the class rather than in a `m_TextureDimension` field.
pub fn layout_of_class(class_id: i32, body: &Value) -> TextureLayout {
    let dimension = match class_id {
        117 => 3,
        187 => 5,
        188 => 6,
        89 => 4,
        _ => match scalar(body, "m_TextureDimension") {
            0 => 2,
            declared => declared,
        },
    };
    layout_with(body, dimension)
}

fn layout_with(body: &Value, dimension: i64) -> TextureLayout {
    let width = scalar(body, "m_Width").max(0) as usize;
    let height = scalar(body, "m_Height").max(0) as usize;
    let depth = scalar(body, "m_Depth").max(1) as usize;
    let faces = if matches!(dimension, 4 | 6) { 6 } else { 1 };
    let mips = scalar(body, "m_MipCount").max(1) as usize;
    // Texture2D and Cubemap store Unity's `TextureFormat`; the array and 3D classes store a
    // `GraphicsFormat`, which is a different numbering.
    let format = if body.get("m_TextureFormat").is_some() {
        scalar(body, "m_TextureFormat")
    } else {
        graphics_format(scalar(body, "m_Format"))
    };
    TextureLayout {
        width,
        height,
        depth,
        faces,
        mips,
        format,
        dimension,
    }
}

/// The `TextureFormat` number of a `GraphicsFormat`, for the formats this build converts.
fn graphics_format(format: i64) -> i64 {
    match format {
        1 | 5 => 63,   // R8
        2 | 6 => 62,   // R8G8
        3 | 7 => 3,    // R8G8B8
        4 | 8 => 4,    // R8G8B8A8
        33 | 41 => 18, // R16/R32 float
        34 | 42 => 19, // RG float
        36 | 44 => 20, // RGBA float
        other => other,
    }
}

/// Bytes per pixel of an uncompressed format, or `None` for a block-compressed one.
fn bytes_per_pixel(format: i64) -> Option<usize> {
    Some(match format {
        1 | 63 => 1,         // Alpha8, R8
        2 | 7 | 9 | 13 => 2, // ARGB4444, RGB565, R16, RGBA4444
        3 => 3,              // RGB24
        4 | 5 | 14 => 4,     // RGBA32, ARGB32, BGRA32
        62 => 4,             // RG16
        73 => 6,             // RGB48
        74 => 8,             // RGBA64
        15 => 2,             // RHalf
        16 | 18 => 4,        // RGHalf, RFloat
        17 | 19 => 8,        // RGBAHalf, RGFloat
        20 => 16,            // RGBAFloat
        other if compressed_mip_size(other, 1, 1).is_some() => return None,
        _ => return None,
    })
}

/// The compressed size of a level, including the padding of sub-block sizes; `None` when the
/// format is not block-compressed.
fn compressed_mip_size(format: i64, width: usize, height: usize) -> Option<usize> {
    let (block, bytes) = match format {
        10 | 26 | 34 | 41 | 45 | 46 => (4, 8),
        12 | 24 | 25 | 27 | 43 | 47 => (4, 16),
        48 | 66 => (4, 16),
        49 | 67 => (5, 16),
        50 | 68 => (6, 16),
        51 | 69 => (8, 16),
        52 | 70 => (10, 16),
        53 | 71 => (12, 16),
        _ => return None,
    };
    let blocks = width.div_ceil(block).max(1) * height.div_ceil(block).max(1);
    Some(blocks * bytes)
}

fn level_bytes(format: i64, width: usize, height: usize) -> Result<usize, String> {
    if let Some(size) = compressed_mip_size(format, width, height) {
        return Ok(size);
    }
    let bpp = bytes_per_pixel(format).ok_or_else(|| unsupported(format))?;
    width
        .checked_mul(height)
        .and_then(|texels| texels.checked_mul(bpp))
        .ok_or_else(|| "texture size overflow".to_string())
}

/// The order in which Unity stores levels: mips for a 2D texture, face then mip for a cubemap,
/// layer then mip for a 2D array, layer then face then mip for a cubemap array, and depth slices
/// inside every mip for a 3D texture.
fn level_order(layout: TextureLayout) -> Vec<(usize, usize, usize)> {
    let mut order = Vec::with_capacity(layout.depth * layout.faces * layout.mips);
    match layout.dimension {
        4 => {
            for face in 0..layout.faces {
                for mip in 0..layout.mips {
                    order.push((0, face, mip));
                }
            }
        }
        5 | 6 => {
            for slice in 0..layout.depth {
                for face in 0..layout.faces.max(1) {
                    for mip in 0..layout.mips {
                        order.push((slice, face, mip));
                    }
                }
            }
        }
        3 => {
            for mip in 0..layout.mips {
                for slice in 0..layout.depth {
                    order.push((slice, 0, mip));
                }
            }
        }
        _ => {
            for mip in 0..layout.mips {
                for slice in 0..layout.depth {
                    order.push((slice, 0, mip));
                }
            }
        }
    }
    order
}

/// Reads a texture's pixels: from its stream (`.resS`) when it has one, else inline.
fn read_pixels(body: &Value, source: Option<&Source>) -> Result<Vec<u8>, String> {
    if let Some(Value::Map(data)) = body.get("m_StreamData") {
        let path = data.get("path").and_then(Value::as_str).unwrap_or("");
        let offset = data
            .get("offset")
            .and_then(Value::as_str)
            .and_then(|text| text.trim().parse::<usize>().ok())
            .unwrap_or(0);
        let size = data
            .get("size")
            .and_then(Value::as_str)
            .and_then(|text| text.trim().parse::<usize>().ok())
            .unwrap_or(0);
        if !path.is_empty() && size > 0 {
            let source =
                source.ok_or_else(|| format!("its stream {path} needs the bundle's bytes"))?;
            return (source.read)(path, offset, size)
                .ok_or_else(|| format!("its stream {path} is not in the bundle"));
        }
    }
    match body.get("image data") {
        Some(Value::Blob { offset, length }) => {
            let source = source.ok_or_else(|| "inline pixels need the bundle's bytes".to_string())?;
            (source.read)(source.node, *offset, *length)
                .ok_or_else(|| "its inline pixels are not in the file".to_string())
        }
        Some(Value::Scalar(text)) => {
            hex_bytes(text).ok_or_else(|| "a texture without pixel data".to_string())
        }
        _ => Err("a texture without pixel data".to_string()),
    }
}

/// Every level of a texture, in storage order, converted to RGBA8 or float.
pub fn decode_levels(
    body: &Value,
    source: Option<&Source>,
) -> Result<TextureData, String> {
    let layout = layout_of(body);
    if layout.width == 0 || layout.height == 0 {
        return Err("a texture without a size".to_string());
    }
    let pixels = read_pixels(body, source)?;
    let mut levels = Vec::new();
    let mut offset = 0usize;
    for (slice, face, mip) in level_order(layout) {
        let width = (layout.width >> mip).max(1);
        let height = (layout.height >> mip).max(1);
        let size = level_bytes(layout.format, width, height)?;
        let chunk = pixels
            .get(offset..offset + size)
            .ok_or_else(|| format!("texture data ends before mip {mip} of {width}x{height}"))?;
        offset += size;
        levels.push(TextureLevel {
            mip,
            face,
            slice,
            width,
            height,
            pixels: decode_level(layout.format, chunk, width, height)?,
        });
    }
    Ok(TextureData { layout, levels })
}

/// One image level from its stored bytes.
fn decode_level(format: i64, bytes: &[u8], width: usize, height: usize) -> Result<Pixels, String> {
    if compressed_mip_size(format, width, height).is_some() {
        let rgba = unbound_bundle::bundle::decode_unity_blocks_to_rgba8(
            format as i32,
            bytes,
            width,
            height,
        )
        .ok_or_else(|| unsupported(format))?;
        return Ok(Pixels::Rgba(flip8(&rgba, width, height)));
    }
    let texels = width * height;
    match format {
        15 => float_level(bytes, texels, 2, width, height, |b| {
            vec![half(u16::from_le_bytes([b[0], b[1]])), 0.0, 0.0, 1.0]
        }),
        16 => float_level(bytes, texels, 4, width, height, |b| {
            vec![
                half(u16::from_le_bytes([b[0], b[1]])),
                half(u16::from_le_bytes([b[2], b[3]])),
                0.0,
                1.0,
            ]
        }),
        17 => float_level(bytes, texels, 8, width, height, |b| {
            vec![
                half(u16::from_le_bytes([b[0], b[1]])),
                half(u16::from_le_bytes([b[2], b[3]])),
                half(u16::from_le_bytes([b[4], b[5]])),
                half(u16::from_le_bytes([b[6], b[7]])),
            ]
        }),
        18 => float_level(bytes, texels, 4, width, height, |b| {
            vec![f32_at(b, 0), 0.0, 0.0, 1.0]
        }),
        19 => float_level(bytes, texels, 8, width, height, |b| {
            vec![f32_at(b, 0), f32_at(b, 1), 0.0, 1.0]
        }),
        20 => float_level(bytes, texels, 16, width, height, |b| {
            vec![f32_at(b, 0), f32_at(b, 1), f32_at(b, 2), f32_at(b, 3)]
        }),
        other => {
            let size = bytes_per_pixel(other).ok_or_else(|| unsupported(other))?;
            let rgba = match other {
                1 => convert(bytes, texels, size, |b, _| [0, 0, 0, b[0]]),
                2 => convert16(bytes, texels, |v| {
                    [nibble(v, 8), nibble(v, 4), nibble(v, 0), nibble(v, 12)]
                }),
                3 => convert(bytes, texels, size, |b, _| [b[0], b[1], b[2], 255]),
                4 => convert(bytes, texels, size, |b, _| [b[0], b[1], b[2], b[3]]),
                5 => convert(bytes, texels, size, |b, _| [b[2], b[1], b[0], b[3]]),
                7 => convert16(bytes, texels, |v| {
                    let r = ((v >> 11) & 0x1f) as u32 * 255 / 31;
                    let g = ((v >> 5) & 0x3f) as u32 * 255 / 63;
                    let b = (v & 0x1f) as u32 * 255 / 31;
                    [r as u8, g as u8, b as u8, 255]
                }),
                9 => convert(bytes, texels, size, |b, _| {
                    let v = u16::from_le_bytes([b[0], b[1]]);
                    let g = (v as u32 * 255 / 65535) as u8;
                    [g, g, g, 255]
                }),
                13 => convert16(bytes, texels, |v| {
                    [nibble(v, 12), nibble(v, 8), nibble(v, 4), nibble(v, 0)]
                }),
                14 => convert(bytes, texels, size, |b, _| [b[2], b[1], b[0], b[3]]),
                62 => convert(bytes, texels, size, |b, _| {
                    let r = u16::from_le_bytes([b[0], b[1]]);
                    let g = u16::from_le_bytes([b[2], b[3]]);
                    [
                        (r as u32 * 255 / 65535) as u8,
                        (g as u32 * 255 / 65535) as u8,
                        0,
                        255,
                    ]
                }),
                63 => convert(bytes, texels, size, |b, _| [b[0], b[0], b[0], 255]),
                73 => convert(bytes, texels, size, |b, _| {
                    [
                        (u16::from_le_bytes([b[0], b[1]]) as u32 * 255 / 65535) as u8,
                        (u16::from_le_bytes([b[2], b[3]]) as u32 * 255 / 65535) as u8,
                        (u16::from_le_bytes([b[4], b[5]]) as u32 * 255 / 65535) as u8,
                        255,
                    ]
                }),
                74 => convert(bytes, texels, size, |b, _| {
                    [
                        (u16::from_le_bytes([b[0], b[1]]) as u32 * 255 / 65535) as u8,
                        (u16::from_le_bytes([b[2], b[3]]) as u32 * 255 / 65535) as u8,
                        (u16::from_le_bytes([b[4], b[5]]) as u32 * 255 / 65535) as u8,
                        (u16::from_le_bytes([b[6], b[7]]) as u32 * 255 / 65535) as u8,
                    ]
                }),
                _ => return Err(unsupported(other)),
            };
            Ok(Pixels::Rgba(flip8(&rgba, width, height)))
        }
    }
}

/// The first level of a texture as an image.
pub fn decode(body: &Value) -> Result<Decoded, String> {
    let data = decode_levels(body, None)?;
    let first = data
        .levels
        .first()
        .ok_or_else(|| "a texture without pixel data".to_string())?;
    Ok(match &first.pixels {
        Pixels::Rgba(rgba) => Decoded::from_rgba8(first.width, first.height, rgba.clone()),
        Pixels::Float(rgba) => Decoded::from_rgba32f(first.width, first.height, rgba.clone()),
    })
}

/// The first level of a texture of a known class (material maps: an array's first layer).
pub fn decode_class(
    class_id: i32,
    body: &Value,
    source: Option<&Source>,
) -> Result<Decoded, String> {
    let (_, level) = decode_one(class_id, body, source, 0, 0, 0)?;
    Ok(match &level.pixels {
        Pixels::Rgba(rgba) => Decoded::from_rgba8(level.width, level.height, rgba.clone()),
        Pixels::Float(rgba) => Decoded::from_rgba32f(level.width, level.height, rgba.clone()),
    })
}

/// The same, at the smallest mip whose longest side fits `max_side`: a material map of an 8K
/// texture does not need 256 MB of pixels to look right on screen.
pub fn decode_class_capped(
    class_id: i32,
    body: &Value,
    source: Option<&Source>,
    max_side: usize,
) -> Result<Decoded, String> {
    let layout = layout_of_class(class_id, body);
    if layout.width == 0 || layout.height == 0 {
        return Err("a texture without a size".to_string());
    }
    let longest = layout.width.max(layout.height);
    let mut mip = 0;
    while mip + 1 < layout.mips && (longest >> mip) > max_side {
        mip += 1;
    }
    let (_, level) = decode_one(class_id, body, source, mip, 0, 0)?;
    Ok(match &level.pixels {
        Pixels::Rgba(rgba) => Decoded::from_rgba8(level.width, level.height, rgba.clone()),
        Pixels::Float(rgba) => Decoded::from_rgba32f(level.width, level.height, rgba.clone()),
    })
}

/// The value of a 4-bit channel of a 16-bit texel, scaled to 8 bits.
fn nibble(value: u32, shift: u32) -> u8 {
    ((value >> shift) & 0xf) as u8 * 17
}

fn convert(
    pixels: &[u8],
    texels: usize,
    size: usize,
    texel: impl Fn(&[u8], usize) -> [u8; 4],
) -> Vec<u8> {
    let mut out = Vec::with_capacity(texels * 4);
    for index in 0..texels {
        let at = index * size;
        let Some(chunk) = pixels.get(at..at + size) else {
            out.extend_from_slice(&[0, 0, 0, 255]);
            continue;
        };
        out.extend_from_slice(&texel(chunk, index));
    }
    out
}

fn convert16(pixels: &[u8], texels: usize, texel: impl Fn(u32) -> [u8; 4]) -> Vec<u8> {
    convert(pixels, texels, 2, move |b, _| {
        texel(u16::from_le_bytes([b[0], b[1]]) as u32)
    })
}

fn f32_at(bytes: &[u8], index: usize) -> f32 {
    let at = index * 4;
    bytes
        .get(at..at + 4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .unwrap_or(0.0)
}

fn float_level(
    bytes: &[u8],
    texels: usize,
    size: usize,
    width: usize,
    height: usize,
    texel: impl Fn(&[u8]) -> Vec<f32>,
) -> Result<Pixels, String> {
    let mut rgba = Vec::with_capacity(texels * 4);
    for index in 0..texels {
        let at = index * size;
        match bytes.get(at..at + size) {
            Some(chunk) => rgba.extend_from_slice(&texel(chunk)),
            None => rgba.extend_from_slice(&[0.0, 0.0, 0.0, 1.0]),
        }
    }
    flip32(&mut rgba, width, height);
    Ok(Pixels::Float(rgba))
}

/// IEEE 754 binary16 to `f32`.
pub(crate) fn half(bits: u16) -> f32 {
    let sign = if bits & 0x8000 != 0 { -1.0 } else { 1.0 };
    let exponent = ((bits >> 10) & 0x1f) as i32;
    let mantissa = (bits & 0x3ff) as f32;
    match exponent {
        0 => sign * mantissa * 2f32.powi(-24),
        31 if mantissa == 0.0 => sign * f32::INFINITY,
        31 => f32::NAN,
        e => sign * (1.0 + mantissa / 1024.0) * 2f32.powi(e - 15),
    }
}

fn flip8(pixels: &[u8], width: usize, height: usize) -> Vec<u8> {
    let row = width * 4;
    let mut out = Vec::with_capacity(row * height);
    for y in (0..height).rev() {
        out.extend_from_slice(&pixels[y * row..(y + 1) * row]);
    }
    out
}

fn flip32(pixels: &mut [f32], width: usize, height: usize) {
    let row = width * 4;
    for y in 0..height / 2 {
        let (top, bottom) = (y * row, (height - 1 - y) * row);
        for x in 0..row {
            pixels.swap(top + x, bottom + x);
        }
    }
}

/// Reads only a byte range of a texture's stored pixels, from its stream when it has one.
fn read_range(
    body: &Value,
    source: Option<&Source>,
    offset: usize,
    size: usize,
) -> Result<Vec<u8>, String> {
    if let Some(Value::Map(data)) = body.get("m_StreamData") {
        let path = data.get("path").and_then(Value::as_str).unwrap_or("");
        let base = data
            .get("offset")
            .and_then(Value::as_str)
            .and_then(|text| text.trim().parse::<usize>().ok())
            .unwrap_or(0);
        let total = data
            .get("size")
            .and_then(Value::as_str)
            .and_then(|text| text.trim().parse::<usize>().ok())
            .unwrap_or(0);
        if !path.is_empty() && total > 0 {
            let start = base
                .checked_add(offset)
                .ok_or_else(|| "texture offset overflow".to_string())?;
            let source =
                source.ok_or_else(|| format!("its stream {path} needs the bundle's bytes"))?;
            return (source.read)(path, start, size)
                .ok_or_else(|| format!("its stream {path} does not hold this level"));
        }
    }
    match body.get("image data") {
        Some(Value::Blob { offset: start, .. }) => {
            let source =
                source.ok_or_else(|| "inline pixels need the bundle's bytes".to_string())?;
            let from = start
                .checked_add(offset)
                .ok_or_else(|| "texture offset overflow".to_string())?;
            (source.read)(source.node, from, size)
                .ok_or_else(|| "texture data ends before this level".to_string())
        }
        Some(Value::Scalar(text)) => {
            let all = hex_bytes(text).ok_or_else(|| "a texture without pixel data".to_string())?;
            all.get(offset..offset + size)
                .map(<[u8]>::to_vec)
                .ok_or_else(|| "texture data ends before this level".to_string())
        }
        _ => Err("a texture without pixel data".to_string()),
    }
}

/// The byte range of one level in the stored pixels, plus the level's own size.
fn level_range(
    layout: TextureLayout,
    mip: usize,
    layer: usize,
    face: usize,
) -> (usize, usize, usize, usize) {
    let mut offset = 0usize;
    for (slice, level_face, level_mip) in level_order(layout) {
        let width = (layout.width >> level_mip).max(1);
        let height = (layout.height >> level_mip).max(1);
        let size = level_bytes(layout.format, width, height).unwrap_or(0);
        if slice == layer && level_face == face && level_mip == mip {
            return (offset, size, width, height);
        }
        offset += size;
    }
    (offset, 0, 0, 0)
}

/// The bytes a texture takes once decoded: every level as RGBA8 (or RGBA floats for HDR).
///
/// This is what a viewer needs to hold, which is often far more than the stored, compressed size.
pub fn decoded_bytes(class_id: i32, body: &Value) -> Option<usize> {
    let layout = layout_of_class(class_id, body);
    if layout.width == 0 || layout.height == 0 {
        return None;
    }
    let texel = if layout.hdr() { 16 } else { 4 };
    let mut total = 0usize;
    for (_, _, mip) in level_order(layout) {
        let width = (layout.width >> mip).max(1);
        let height = (layout.height >> mip).max(1);
        total = total
            .checked_add(width.checked_mul(height)?.checked_mul(texel)?)?;
    }
    Some(total)
}

/// One level of a texture: a mip of a face of a layer, decoded on its own.
///
/// Only the bytes of that level are read, so a 2048^2 texture with thirteen mips costs the size of
/// the level the viewer asked for, not the whole chain.
pub fn decode_one(
    class_id: i32,
    body: &Value,
    source: Option<&Source>,
    mip: usize,
    layer: usize,
    face: usize,
) -> Result<(TextureLayout, TextureLevel), String> {
    let layout = layout_of_class(class_id, body);
    if layout.width == 0 || layout.height == 0 {
        return Err("a texture without a size".to_string());
    }
    if mip >= layout.mips {
        return Err(format!("no mip {mip}: the texture has {}", layout.mips));
    }
    if layer >= layout.depth {
        return Err(format!(
            "no layer {layer}: the texture has {}",
            layout.depth
        ));
    }
    if face >= layout.faces {
        return Err(format!("no face {face}: the texture has {}", layout.faces));
    }
    let (offset, size, width, height) = level_range(layout, mip, layer, face);
    if size == 0 {
        return Err(format!("mip {mip} of a {width}x{height} level is empty"));
    }
    let bytes = read_range(body, source, offset, size)?;
    let pixels = decode_level(layout.format, &bytes, width, height)?;
    Ok((
        layout,
        TextureLevel {
            mip,
            face,
            slice: layer,
            width,
            height,
            pixels,
        },
    ))
}

/// A small RGBA8 image of a texture, at most `max_side` texels on its longest side.
pub struct Preview {
    pub width: usize,
    pub height: usize,
    pub rgba: Vec<u8>,
}

/// A downscaled RGBA8 copy of a texture: the cheapest mip that fits is decoded, then box-filtered.
///
/// Float (HDR) data is tone-mapped so a card shows the content instead of a white or black square.
pub fn preview(
    class_id: i32,
    body: &Value,
    source: Option<&Source>,
    max_side: usize,
) -> Result<(TextureLayout, Preview), String> {
    let layout = layout_of_class(class_id, body);
    let longest = layout.width.max(layout.height);
    let mut mip = 0;
    while (longest >> mip) > max_side && mip + 1 < layout.mips {
        mip += 1;
    }
    let (_, level) = decode_one(class_id, body, source, mip, 0, 0)?;
    let (width, height, rgba) = match &level.pixels {
        Pixels::Rgba(pixels) => (level.width, level.height, pixels.clone()),
        Pixels::Float(pixels) => (level.width, level.height, tone_map(pixels)),
    };
    if width.max(height) <= max_side {
        return Ok((
            layout,
            Preview {
                width,
                height,
                rgba,
            },
        ));
    }
    let scale = max_side as f32 / width.max(height) as f32;
    let out_width = ((width as f32 * scale).round() as usize).max(1);
    let out_height = ((height as f32 * scale).round() as usize).max(1);
    Ok((
        layout,
        Preview {
            width: out_width,
            height: out_height,
            rgba: downsample(width, height, &rgba, out_width, out_height),
        },
    ))
}

/// Reinhard tone mapping with a gamma-ish curve: HDR values stay distinguishable.
fn tone_map(pixels: &[f32]) -> Vec<u8> {
    pixels
        .chunks_exact(4)
        .flat_map(|texel| {
            let map = |value: f32| {
                let value = if value.is_finite() {
                    value.max(0.0)
                } else {
                    0.0
                };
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
        .collect()
}

/// Box-filter average of an RGBA8 image into `out_width` x `out_height`.
pub fn downsample(
    width: usize,
    height: usize,
    rgba: &[u8],
    out_width: usize,
    out_height: usize,
) -> Vec<u8> {
    let mut out = vec![0u8; out_width * out_height * 4];
    for y in 0..out_height {
        let y0 = y * height / out_height;
        let y1 = (((y + 1) * height + out_height - 1) / out_height).max(y0 + 1);
        for x in 0..out_width {
            let x0 = x * width / out_width;
            let x1 = (((x + 1) * width + out_width - 1) / out_width).max(x0 + 1);
            let mut sum = [0u32; 4];
            let mut count = 0u32;
            for sy in y0..y1.min(height) {
                for sx in x0..x1.min(width) {
                    let at = (sy * width + sx) * 4;
                    if let Some(texel) = rgba.get(at..at + 4) {
                        for channel in 0..4 {
                            sum[channel] += texel[channel] as u32;
                        }
                        count += 1;
                    }
                }
            }
            let at = (y * out_width + x) * 4;
            for channel in 0..4 {
                out[at + channel] = if count == 0 {
                    0
                } else {
                    (sum[channel] / count) as u8
                };
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::Map;

    fn texture(format: i64, width: i64, height: i64, pixels: &[u8]) -> Value {
        let mut body = Map::default();
        body.insert("m_Width", Value::Scalar(width.to_string()));
        body.insert("m_Height", Value::Scalar(height.to_string()));
        body.insert("m_TextureFormat", Value::Scalar(format.to_string()));
        let hex: String = pixels.iter().map(|b| format!("{b:02x}")).collect();
        body.insert("image data", Value::Scalar(hex));
        Value::Map(body)
    }

    #[test]
    fn rgba32_rows_are_flipped_top_down() {
        // Two rows of one texel each: bottom row first, as Unity stores them.
        let body = texture(4, 1, 2, &[10, 0, 0, 255, 20, 0, 0, 255]);
        let Decoded::Rgba8 { rgba, .. } = decode(&body).unwrap() else {
            panic!("not 8-bit")
        };
        assert_eq!(rgba, vec![20, 0, 0, 255, 10, 0, 0, 255]);
    }

    #[test]
    fn rgb24_and_argb32_convert() {
        let Decoded::Rgba8 { rgba, .. } = decode(&texture(3, 1, 1, &[1, 2, 3])).unwrap() else {
            panic!("not 8-bit")
        };
        assert_eq!(rgba, vec![1, 2, 3, 255]);
        // ARGB32 stores B, G, R, A in memory.
        let Decoded::Rgba8 { rgba, .. } = decode(&texture(5, 1, 1, &[30, 20, 10, 40])).unwrap()
        else {
            panic!("not 8-bit")
        };
        assert_eq!(rgba, vec![10, 20, 30, 40]);
    }

    #[test]
    fn rgb565_and_4444_formats() {
        let Decoded::Rgba8 { rgba, .. } = decode(&texture(7, 1, 1, &[0x00, 0xf8])).unwrap() else {
            panic!("not 8-bit")
        };
        assert_eq!(rgba, vec![255, 0, 0, 255]);
        let Decoded::Rgba8 { rgba, .. } = decode(&texture(13, 1, 1, &[0x4f, 0x8f])).unwrap() else {
            panic!("not 8-bit")
        };
        assert_eq!(rgba, vec![0x88, 0xff, 0x44, 0xff]);
    }

    #[test]
    fn half_float_textures_become_exr() {
        // Two texels of RGBAHalf: (1.0, 0.5, 0.25, 1.0) and (0, 0, 0, 1).
        let half_bits = |v: f32| -> u16 {
            if v == 0.0 {
                return 0;
            }
            let bits = v.to_bits();
            let sign = ((bits >> 16) & 0x8000) as u16;
            let exp = ((bits >> 23) & 0xff) as i32 - 127 + 15;
            let man = ((bits >> 13) & 0x3ff) as u16;
            sign | ((exp as u16) << 10) | man
        };
        let mut pixels = Vec::new();
        for v in [1.0f32, 0.5, 0.25, 1.0, 0.0, 0.0, 0.0, 1.0] {
            pixels.extend_from_slice(&half_bits(v).to_le_bytes());
        }
        let image = decode(&texture(17, 2, 1, &pixels)).unwrap();
        assert_eq!(image.extension(), "exr");
        let Decoded::Rgba32f { rgba, .. } = &image else {
            panic!("not float")
        };
        assert_eq!(rgba, &vec![1.0, 0.5, 0.25, 1.0, 0.0, 0.0, 0.0, 1.0]);
        let exr = image.encode();
        assert_eq!(&exr[..4], [0x76, 0x2f, 0x31, 0x01]);
    }

    #[test]
    fn unknown_formats_fail_loudly() {
        assert!(
            decode(&texture(30, 1, 1, &[0, 0, 0, 0]))
                .unwrap_err()
                .contains("30")
        );
    }

    #[test]
    fn a_cubemap_keeps_six_faces() {
        let mut body = Map::default();
        body.insert("m_Width", Value::Scalar("2".into()));
        body.insert("m_Height", Value::Scalar("2".into()));
        body.insert("m_TextureFormat", Value::Scalar("4".into()));
        body.insert("m_TextureDimension", Value::Scalar("4".into()));
        body.insert("m_MipCount", Value::Scalar("1".into()));
        let mut pixels = Vec::new();
        for face in 0..6u8 {
            for _ in 0..4 {
                pixels.extend_from_slice(&[face, 0, 0, 255]);
            }
        }
        let hex: String = pixels.iter().map(|b| format!("{b:02x}")).collect();
        body.insert("image data", Value::Scalar(hex));
        let data = decode_levels(&Value::Map(body), None).unwrap();
        assert_eq!(data.layout.faces, 6);
        assert_eq!(data.levels.len(), 6);
        for (face, level) in data.levels.iter().enumerate() {
            assert_eq!(level.face, face);
            assert_eq!(level.pixels.rgba8().unwrap()[0], face as u8);
        }
    }

    #[test]
    fn one_level_is_read_without_the_rest_of_the_chain() {
        let mut body = Map::default();
        body.insert("m_Width", Value::Scalar("4".into()));
        body.insert("m_Height", Value::Scalar("4".into()));
        body.insert("m_TextureFormat", Value::Scalar("4".into()));
        body.insert("m_TextureDimension", Value::Scalar("2".into()));
        body.insert("m_MipCount", Value::Scalar("2".into()));
        // Level 0 is four times the texels of level 1, so the colours tell them apart.
        let mut pixels = Vec::new();
        for (texels, value) in [(16usize, 7u8), (4, 9)] {
            for _ in 0..texels {
                pixels.extend_from_slice(&[value, 0, 0, 255]);
            }
        }
        let hex: String = pixels.iter().map(|b| format!("{b:02x}")).collect();
        body.insert("image data", Value::Scalar(hex));
        let (layout, level) = decode_one(28, &Value::Map(body), None, 1, 0, 0).unwrap();
        assert_eq!((level.width, level.height), (2, 2));
        assert_eq!(layout.mips, 2);
        assert_eq!(level.pixels.rgba8().unwrap()[0], 9);
    }

    #[test]
    fn array_documents_take_their_kind_from_the_class() {
        let mut body = Map::default();
        body.insert("m_Width", Value::Scalar("4".into()));
        body.insert("m_Height", Value::Scalar("4".into()));
        body.insert("m_Depth", Value::Scalar("2".into()));
        body.insert("m_MipCount", Value::Scalar("1".into()));
        // Texture2DArray stores a GraphicsFormat (8 = R8G8B8A8_UNorm), not a TextureFormat.
        body.insert("m_Format", Value::Scalar("8".into()));
        let array = layout_of_class(187, &Value::Map(body.clone()));
        assert_eq!((array.dimension, array.depth, array.format), (5, 2, 4));
        let volume = layout_of_class(117, &Value::Map(body));
        assert_eq!(volume.dimension, 3);
    }

    #[test]
    fn a_preview_uses_the_mip_that_fits() {
        // 8x8 with four mips, each level a different colour: level 2 is the 2x2 blue one.
        let mut body = Map::default();
        body.insert("m_Width", Value::Scalar("8".into()));
        body.insert("m_Height", Value::Scalar("8".into()));
        body.insert("m_TextureFormat", Value::Scalar("4".into()));
        body.insert("m_TextureDimension", Value::Scalar("2".into()));
        body.insert("m_MipCount", Value::Scalar("4".into()));
        let mut pixels = Vec::new();
        for (texels, colour) in [
            (64usize, [255u8, 0, 0]),
            (16, [0, 255, 0]),
            (4, [0, 0, 255]),
            (1, [255, 255, 255]),
        ] {
            for _ in 0..texels {
                pixels.extend_from_slice(&[colour[0], colour[1], colour[2], 255]);
            }
        }
        let hex: String = pixels.iter().map(|b| format!("{b:02x}")).collect();
        body.insert("image data", Value::Scalar(hex));
        let (_, preview) = preview(28, &Value::Map(body), None, 2).unwrap();
        assert_eq!((preview.width, preview.height), (2, 2));
        assert_eq!(&preview.rgba[..4], &[0, 0, 255, 255]);
    }

    #[test]
    fn an_array_keeps_its_layers_and_mips() {
        let mut body = Map::default();
        body.insert("m_Width", Value::Scalar("4".into()));
        body.insert("m_Height", Value::Scalar("4".into()));
        body.insert("m_Depth", Value::Scalar("2".into()));
        body.insert("m_TextureDimension", Value::Scalar("5".into()));
        body.insert("m_TextureFormat", Value::Scalar("4".into()));
        body.insert("m_MipCount", Value::Scalar("2".into()));
        // Layer 0: 4x4 then 2x2; layer 1: 4x4 then 2x2.
        let mut pixels = Vec::new();
        for layer in 0..2u8 {
            for texels in [16usize, 4] {
                for _ in 0..texels {
                    pixels.extend_from_slice(&[layer, 0, 0, 255]);
                }
            }
        }
        let hex: String = pixels.iter().map(|b| format!("{b:02x}")).collect();
        body.insert("image data", Value::Scalar(hex));
        let data = decode_levels(&Value::Map(body), None).unwrap();
        assert_eq!(data.levels.len(), 4);
        let order: Vec<(usize, usize)> = data
            .levels
            .iter()
            .map(|level| (level.slice, level.mip))
            .collect();
        assert_eq!(order, vec![(0, 0), (0, 1), (1, 0), (1, 1)]);
        assert_eq!(data.levels[3].width, 2);
        assert_eq!(data.levels[3].pixels.rgba8().unwrap()[0], 1);
    }
}
