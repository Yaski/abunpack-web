//! Audio clips: FSB5 banks inside a bundle's `.resource` stream, decoded to 16-bit samples and
//! WAVE bytes.

use crate::doc::Value;
use unbound_bundle::fsb5;

/// A decoded clip: interleaved 16-bit samples, channels and rate.
pub struct Clip {
    pub samples: Vec<i16>,
    pub channels: usize,
    pub rate: u32,
}

/// Decodes a clip's FSB5 bank (`bytes`, sound `subsound`).
pub fn decode(bytes: &[u8], subsound: usize) -> anyhow::Result<Clip> {
    let decoded = fsb5::decode(bytes, subsound)?;
    let samples = decoded.samples.iter().copied().map(quantize).collect();
    Ok(Clip {
        samples,
        channels: decoded.channels,
        rate: decoded.rate,
    })
}

/// FMOD's own 16-bit rounding: the decoder hands out samples already quantized to 16 bits, so
/// this recovers the integers exactly.
fn quantize(sample: f32) -> i16 {
    (sample * 32768.0).clamp(-32768.0, 32767.0).round() as i16
}

/// A 16-bit PCM WAVE file of interleaved samples.
pub fn wav(channels: u16, rate: u32, samples: &[i16]) -> Vec<u8> {
    let data: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
    let block = channels.max(1) * 2;
    let mut out = Vec::with_capacity(44 + data.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // integer PCM
    out.extend_from_slice(&channels.max(1).to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * block as u32).to_le_bytes());
    out.extend_from_slice(&block.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(&data);
    out
}

/// The stream, offset, size and subsound an `AudioClip` document names.
pub struct Resource {
    pub stream: String,
    pub offset: usize,
    pub size: usize,
    pub subsound: usize,
}

impl Resource {
    pub fn of(body: &Value) -> Option<Self> {
        let resource = body.get("m_Resource")?;
        let stream = resource.get("m_Source")?.as_str()?.to_string();
        let number =
            |key: &str| -> Option<usize> { resource.get(key)?.as_str()?.trim().parse().ok() };
        Some(Self {
            stream,
            offset: number("m_Offset")?,
            size: number("m_Size")?,
            subsound: body
                .get("m_SubsoundIndex")
                .and_then(Value::as_str)
                .and_then(|value| value.trim().parse().ok())
                .unwrap_or(0),
        })
    }

    /// The archive file the bank lives in: `archive:/CAB-.../CAB-....resource` -> `CAB-....resource`.
    pub fn stream_file(&self) -> &str {
        self.stream.rsplit('/').next().unwrap_or(&self.stream)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_header_matches_the_riff_layout() {
        let file = wav(2, 48000, &[1, -1, 2, -2]);
        assert_eq!(&file[..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(file[4..8].try_into().unwrap()), 36 + 8);
        assert_eq!(&file[8..12], b"WAVE");
        assert_eq!(u16::from_le_bytes(file[20..22].try_into().unwrap()), 1);
        assert_eq!(u16::from_le_bytes(file[22..24].try_into().unwrap()), 2);
        assert_eq!(u32::from_le_bytes(file[24..28].try_into().unwrap()), 48000);
        assert_eq!(u32::from_le_bytes(file[28..32].try_into().unwrap()), 192000);
        assert_eq!(&file[36..40], b"data");
        assert_eq!(u32::from_le_bytes(file[40..44].try_into().unwrap()), 8);
    }

    #[test]
    fn quantizing_recovers_the_original_sixteen_bit_sample() {
        for sample in [-32768i16, -1, 0, 1, 12345, 32767] {
            assert_eq!(quantize(sample as f32 / 32768.0), sample);
        }
    }
}
