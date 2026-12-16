//! Generic animation curves of an `AnimationClip`: the node path, the channel and the keys, with
//! Unity's rotation conventions already applied (quaternion continuity, eulers in degrees).

use crate::doc::Value;
use crate::material::{euler, float_of, quaternion, vec3, vec3_raw};

/// The transform channel a curve drives.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    Translation,
    Rotation,
    /// Euler angles in degrees, converted to quaternions by the consumers' keyframe tracks.
    Euler,
    Scale,
}

impl Channel {
    /// The number of components per key.
    pub fn components(self) -> usize {
        match self {
            Channel::Rotation | Channel::Euler => 4,
            _ => 3,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Channel::Translation => "translation",
            Channel::Rotation => "rotation",
            Channel::Euler => "euler",
            Channel::Scale => "scale",
        }
    }
}

/// One curve of a clip, resolved to its document path.
pub struct Curves {
    pub path: String,
    pub channel: Channel,
    pub times: Vec<f32>,
    pub values: Vec<f32>,
}

/// Whether the clip stores generic (curve) animation rather than muscle data.
pub fn is_generic(body: &Value) -> bool {
    body.get("m_MuscleClipSize")
        .and_then(Value::as_str)
        .and_then(|text| text.trim().parse::<i64>().ok())
        .unwrap_or(0)
        == 0
}

/// Every generic curve of a clip, in the order Unity stores them.
pub fn curves(body: &Value) -> Vec<Curves> {
    let mut out = Vec::new();
    for (key, channel) in [
        ("m_PositionCurves", Channel::Translation),
        ("m_RotationCurves", Channel::Rotation),
        ("m_EulerCurves", Channel::Euler),
        ("m_ScaleCurves", Channel::Scale),
    ] {
        for entry in body.get(key).and_then(Value::as_seq).unwrap_or_default() {
            let path = entry.get("path").and_then(Value::as_str).unwrap_or("");
            let Some(keys) = entry.get("curve").and_then(|curve| curve.get("m_Curve")) else {
                continue;
            };
            let keys = keys.as_seq().unwrap_or_default();
            let mut times = Vec::with_capacity(keys.len());
            let mut values = Vec::with_capacity(keys.len() * channel.components());
            let mut previous: Option<[f32; 4]> = None;
            for key in keys {
                times.push(float_of(key, "time"));
                let value = key.get("value").cloned().unwrap_or(Value::Null);
                match channel {
                    Channel::Translation => values.extend_from_slice(&vec3(&value)),
                    Channel::Scale => values.extend_from_slice(&vec3_raw(&value)),
                    Channel::Rotation => {
                        let mut q = quaternion(&value);
                        // Neighbouring keys on the same hemisphere keep the curve short.
                        if let Some(previous) = previous
                            && previous[0] * q[0]
                                + previous[1] * q[1]
                                + previous[2] * q[2]
                                + previous[3] * q[3]
                                < 0.0
                        {
                            q = q.map(|component| -component);
                        }
                        previous = Some(q);
                        values.extend_from_slice(&q);
                    }
                    Channel::Euler => values.extend_from_slice(&euler(&value)),
                }
            }
            if times.len() < 2 {
                continue;
            }
            out.push(Curves {
                path: path.to_string(),
                channel,
                times,
                values,
            });
        }
    }
    out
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

    fn scalar(value: &str) -> Value {
        Value::Scalar(value.to_string())
    }

    fn curve(path: &str, keys: &[(f32, [f32; 3])]) -> Value {
        let keys = keys
            .iter()
            .map(|(time, value)| {
                map(vec![
                    ("time", scalar(&time.to_string())),
                    (
                        "value",
                        map(vec![
                            ("x", scalar(&value[0].to_string())),
                            ("y", scalar(&value[1].to_string())),
                            ("z", scalar(&value[2].to_string())),
                        ]),
                    ),
                ])
            })
            .collect();
        map(vec![
            ("path", scalar(path)),
            ("curve", map(vec![("m_Curve", Value::Seq(keys))])),
        ])
    }

    #[test]
    fn position_curves_mirror_z_and_keep_their_times() {
        let body = map(vec![(
            "m_PositionCurves",
            Value::Seq(vec![curve(
                "Arm/Hand",
                &[(0.0, [1.0, 2.0, 3.0]), (1.0, [0.0, 1.0, 2.0])],
            )]),
        )]);
        let curves = curves(&body);
        assert_eq!(curves.len(), 1);
        assert_eq!(curves[0].path, "Arm/Hand");
        assert_eq!(curves[0].channel, Channel::Translation);
        assert_eq!(curves[0].times, vec![0.0, 1.0]);
        assert_eq!(curves[0].values, vec![1.0, 2.0, -3.0, 0.0, 1.0, -2.0]);
    }

    #[test]
    fn a_muscle_clip_is_not_generic() {
        let body = map(vec![("m_MuscleClipSize", scalar("12"))]);
        assert!(!is_generic(&body));
        let body = map(vec![("m_MuscleClipSize", scalar("0"))]);
        assert!(is_generic(&body));
    }
}
