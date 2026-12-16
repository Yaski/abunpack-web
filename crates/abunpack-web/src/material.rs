//! What Unity documents say about transforms, materials and channels: the small readers the glTF
//! exporter and the scene package share.

use crate::doc::Value;
use crate::world::Reference;

/// A number field (Unity writes every scalar as text).
pub fn float_of(value: &Value, key: &str) -> f32 {
    value
        .get(key)
        .and_then(Value::as_str)
        .and_then(|text| text.trim().parse().ok())
        .unwrap_or(0.0)
}

pub fn integer_of(value: &Value, key: &str) -> i64 {
    value
        .get(key)
        .and_then(Value::as_str)
        .and_then(|text| text.trim().parse().ok())
        .unwrap_or(0)
}

/// A Unity position, mirrored into the right-handed frame the page draws (`z -> -z`).
pub fn vec3(value: &Value) -> [f32; 3] {
    [
        float_of(value, "x"),
        float_of(value, "y"),
        -float_of(value, "z"),
    ]
}

/// A Unity scale, which is not mirrored.
pub fn vec3_raw(value: &Value) -> [f32; 3] {
    [
        float_of(value, "x"),
        float_of(value, "y"),
        float_of(value, "z"),
    ]
}

/// A Unity rotation mirrored into the right-handed frame (`-x, -y, z, w`).
pub fn quaternion(value: &Value) -> [f32; 4] {
    [
        -float_of(value, "x"),
        -float_of(value, "y"),
        float_of(value, "z"),
        float_of(value, "w"),
    ]
}

/// A Unity euler angle (degrees) as a mirrored quaternion.
pub fn euler(value: &Value) -> [f32; 4] {
    let (x, y, z) = (
        float_of(value, "x").to_radians() * 0.5,
        float_of(value, "y").to_radians() * 0.5,
        float_of(value, "z").to_radians() * 0.5,
    );
    let (sx, cx) = x.sin_cos();
    let (sy, cy) = y.sin_cos();
    let (sz, cz) = z.sin_cos();
    // Unity applies Z, then X, then Y.
    let q = [
        cy * sx * cz + sy * cx * sz,
        sy * cx * cz - cy * sx * sz,
        cy * cx * sz - sy * sx * cz,
        cy * cx * cz + sy * sx * sz,
    ];
    [-q[0], -q[1], q[2], q[3]]
}

/// A texture property of a material: the image, its tiling and its offset.
#[derive(Clone)]
pub struct TexEnv {
    pub reference: Option<Reference>,
    pub scale: [f32; 2],
    pub offset: [f32; 2],
}

/// A material's saved properties (`m_SavedProperties`).
pub struct Properties {
    pub textures: Vec<(String, TexEnv)>,
    pub floats: Vec<(String, f32)>,
    pub colors: Vec<(String, [f32; 4])>,
}

/// The key of a `first`/`second` pair.
pub fn pair_name(value: &Value) -> String {
    value
        .get("first")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

pub fn properties(body: &Value) -> Properties {
    let mut properties = Properties {
        textures: Vec::new(),
        floats: Vec::new(),
        colors: Vec::new(),
    };
    let Some(saved) = body.get("m_SavedProperties") else {
        return properties;
    };
    for entry in saved
        .get("m_TexEnvs")
        .and_then(Value::as_seq)
        .unwrap_or_default()
    {
        let Some(second) = entry.get("second") else {
            continue;
        };
        let reference = second.get("m_Texture").and_then(Reference::of);
        let scale = second
            .get("m_Scale")
            .map(|value| [float_of(value, "x"), float_of(value, "y")])
            .unwrap_or([1.0, 1.0]);
        let offset = second
            .get("m_Offset")
            .map(|value| [float_of(value, "x"), float_of(value, "y")])
            .unwrap_or([0.0, 0.0]);
        properties.textures.push((
            pair_name(entry),
            TexEnv {
                reference,
                scale,
                offset,
            },
        ));
    }
    for entry in saved
        .get("m_Floats")
        .and_then(Value::as_seq)
        .unwrap_or_default()
    {
        let value = entry
            .get("second")
            .and_then(Value::as_str)
            .and_then(|text| text.trim().parse::<f32>().ok());
        if let Some(value) = value {
            properties.floats.push((pair_name(entry), value));
        }
    }
    for entry in saved
        .get("m_Colors")
        .and_then(Value::as_seq)
        .unwrap_or_default()
    {
        let Some(second) = entry.get("second") else {
            continue;
        };
        properties.colors.push((
            pair_name(entry),
            [
                float_of(second, "r"),
                float_of(second, "g"),
                float_of(second, "b"),
                float_of(second, "a"),
            ],
        ));
    }
    properties
}

impl Properties {
    pub fn texture(&self, names: &[&str]) -> Option<&TexEnv> {
        names.iter().find_map(|name| {
            self.textures
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, env)| env)
        })
    }

    /// The first texture whose property name suggests `needles`.
    pub fn texture_like(&self, needles: &[&str]) -> Option<&TexEnv> {
        self.textures.iter().find_map(|(name, env)| {
            let lower = name.to_ascii_lowercase();
            needles
                .iter()
                .any(|needle| lower.contains(needle))
                .then_some(env)
        })
    }

    pub fn float(&self, names: &[&str]) -> Option<f32> {
        names.iter().find_map(|name| {
            self.floats
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| *value)
        })
    }

    pub fn color(&self, names: &[&str]) -> Option<[f32; 4]> {
        names.iter().find_map(|name| {
            self.colors
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| *value)
        })
    }
}
