//! Writing a field tree out: YAML in Unity's own style or plain JSON, with long byte blobs peeled
//! into separate files so a texture or a mesh does not turn a document into megabytes of hex.

use std::fmt::Write as _;

use crate::doc::{Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Yaml,
    Json,
}

impl Format {
    pub fn extension(self) -> &'static str {
        match self {
            Format::Yaml => "yaml",
            Format::Json => "json",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct EmitOptions {
    pub format: Format,
    /// Keep long hexadecimal scalars inline instead of writing them next to the document.
    pub inline_hex: bool,
    /// A hexadecimal scalar at least this long (characters) becomes a `.bin` blob file.
    pub blob_threshold: usize,
}

impl Default for EmitOptions {
    fn default() -> Self {
        Self {
            format: Format::Yaml,
            inline_hex: false,
            blob_threshold: 1024,
        }
    }
}

/// A byte array peeled out of a document.
#[derive(Debug)]
pub struct Blob {
    /// File name inside the document's `blobs/` folder.
    pub name: String,
    pub bytes: Vec<u8>,
}

/// Renders `body` and returns the text plus the blobs it references by `<blob_ref><name>`.
pub fn render(body: &Value, options: &EmitOptions, blob_ref: &str) -> (String, Vec<Blob>) {
    let mut value = body.clone();
    let mut blobs = Vec::new();
    if !options.inline_hex {
        peel_hex(&mut value, &mut Vec::new(), options, blob_ref, &mut blobs);
    }
    let mut out = String::new();
    match options.format {
        Format::Yaml => yaml(&value, 0, &mut out),
        Format::Json => {
            json(&value, 0, &mut out);
            out.push('\n');
        }
    }
    (out, blobs)
}

/// Parses an even-length hexadecimal scalar, or nothing when the text is not one.
pub fn hex_bytes(text: &str) -> Option<Vec<u8>> {
    if text.is_empty() || !text.len().is_multiple_of(2) || !text.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let mut out = Vec::with_capacity(text.len() / 2);
    let raw = text.as_bytes();
    for pair in raw.chunks_exact(2) {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out.push((hi << 4 | lo) as u8);
    }
    Some(out)
}

fn peel_hex(
    value: &mut Value,
    path: &mut Vec<String>,
    options: &EmitOptions,
    blob_ref: &str,
    blobs: &mut Vec<Blob>,
) {
    match value {
        Value::Scalar(text) => {
            let long_enough = text.len() >= options.blob_threshold;
            if !long_enough {
                return;
            }
            let Some(bytes) = hex_bytes(text) else { return };
            let last = path.last().map(String::as_str).unwrap_or("data");
            let name = format!(
                "blob-{:03}-{}.bin",
                blobs.len() + 1,
                sanitize_file_name(last)
            );
            let mut map = Map::default();
            map.insert(
                "_blob",
                Value::Scalar(format!("{blob_ref}{name}")),
            );
            map.insert("_bytes", Value::Scalar(bytes.len().to_string()));
            *text = String::new();
            *value = Value::Map(map);
            blobs.push(Blob { name, bytes });
        }
        Value::Seq(items) => {
            for (index, item) in items.iter_mut().enumerate() {
                path.push(index.to_string());
                peel_hex(item, path, options, blob_ref, blobs);
                path.pop();
            }
        }
        Value::Map(map) => {
            for (key, item) in map.0.iter_mut() {
                path.push(key.clone());
                peel_hex(item, path, options, blob_ref, blobs);
                path.pop();
            }
        }
        // A payload kept as a range is not in the document; nothing to peel.
        Value::Blob { .. } | Value::Null => {}
    }
}

/// A name usable as one path component on every platform.
pub fn sanitize_file_name(name: &str) -> String {
    let mut out: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if out.is_empty() || out == "." || out == ".." {
        out = "unnamed".to_string();
    }
    if out.len() > 80 {
        out.truncate(80);
    }
    out
}

fn is_plain_scalar(text: &str) -> bool {
    if text.is_empty() {
        return false;
    }
    let trimmed = text.trim();
    if trimmed != text {
        return false;
    }
    if matches!(trimmed, "null" | "~" | "true" | "false" | "True" | "False" | "NULL") {
        return false;
    }
    let first = trimmed.chars().next().unwrap_or(' ');
    if matches!(
        first,
        '#' | '&' | '*' | '!' | '|' | '>' | '\'' | '"' | '%' | '@' | '`'
    ) {
        return false;
    }
    if matches!(first, '{' | '}' | '[' | ']' | ',') {
        return false;
    }
    if trimmed.starts_with("- ") || trimmed.starts_with("? ") || trimmed.starts_with(": ") {
        return false;
    }
    !trimmed.contains(": ")
        && !trimmed.contains(" #")
        && !trimmed.contains('\n')
        && !trimmed.contains('\r')
        && !trimmed.ends_with(':')
}

fn yaml_scalar(text: &str) -> String {
    if is_plain_scalar(text) {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\x{:02x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn is_flow(value: &Value) -> bool {
    match value {
        Value::Null | Value::Scalar(_) | Value::Blob { .. } => true,
        // Lists read as blocks (Unity's style); an empty one stays `[]`.
        Value::Seq(items) => items.is_empty(),
        // Small reference-like mappings stay on one line: `{fileID: 12}`.
        Value::Map(map) => {
            map.0.len() <= 4
                && map
                    .0
                    .iter()
                    .all(|(_, v)| matches!(v, Value::Scalar(_) | Value::Null))
        }
    }
}

fn yaml_flow(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Scalar(text) => out.push_str(&yaml_scalar(text)),
        Value::Blob { offset, length } => {
            out.push_str(&format!("{{_inline: {{offset: {offset}, length: {length}}}}}"));
        }
        Value::Seq(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push_str(", ");
                }
                yaml_flow(item, out);
            }
            out.push(']');
        }
        Value::Map(map) => {
            out.push('{');
            for (index, (key, item)) in map.0.iter().enumerate() {
                if index > 0 {
                    out.push_str(", ");
                }
                out.push_str(key);
                out.push_str(": ");
                yaml_flow(item, out);
            }
            out.push('}');
        }
    }
}

fn indent_to(out: &mut String, indent: usize) {
    for _ in 0..indent {
        out.push(' ');
    }
}

fn yaml_map(map: &Map, indent: usize, out: &mut String, first_inline: bool) {
    for (index, (key, item)) in map.iter().enumerate() {
        if index == 0 && first_inline {
            out.push_str(key);
        } else {
            indent_to(out, indent);
            out.push_str(key);
        }
        out.push(':');
        if is_flow(item) {
            out.push(' ');
            yaml_flow(item, out);
            out.push('\n');
        } else {
            out.push('\n');
            yaml(item, indent + 2, out);
        }
    }
}

fn yaml(value: &Value, indent: usize, out: &mut String) {
    match value {
        Value::Scalar(_) | Value::Blob { .. } | Value::Null => {
            indent_to(out, indent);
            yaml_flow(value, out);
            out.push('\n');
        }
        Value::Seq(items) => {
            for item in items {
                indent_to(out, indent);
                out.push('-');
                match item {
                    // A block mapping starts on the dash line, as Unity writes it.
                    Value::Map(map) if !map.0.is_empty() && !is_flow(item) => {
                        out.push(' ');
                        yaml_map(map, indent + 2, out, true);
                        continue;
                    }
                    _ if is_flow(item) => {
                        out.push(' ');
                        yaml_flow(item, out);
                        out.push('\n');
                        continue;
                    }
                    _ => {
                        out.push('\n');
                        yaml(item, indent + 2, out);
                    }
                }
            }
        }
        Value::Map(map) => yaml_map(map, indent, out, false),
    }
}

fn json_string(text: &str, out: &mut String) {
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn json_scalar(text: &str, out: &mut String) {
    // Unity's tree keeps numbers as text; JSON gets them as numbers when they read as one, and
    // booleans as booleans (the type-tree reader writes `true`/`false` for a `bool` leaf).
    if text == "true" || text == "false" {
        out.push_str(text);
    } else if let Ok(number) = text.parse::<i64>() {
        let _ = write!(out, "{number}");
    } else if let Ok(number) = text.parse::<f64>()
        && number.is_finite()
        && text.trim() == text
        && !text.is_empty()
    {
        let _ = write!(out, "{number}");
    } else {
        json_string(text, out);
    }
}

fn json(value: &Value, indent: usize, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Scalar(text) => json_scalar(text, out),
        Value::Blob { offset, length } => {
            out.push_str(&format!(
                "{{\"_inline_offset\": {offset}, \"_inline_length\": {length}}}"
            ));
        }
        Value::Seq(items) if items.is_empty() => out.push_str("[]"),
        Value::Map(map) if map.0.is_empty() => out.push_str("{}"),
        Value::Seq(items) => {
            out.push_str("[\n");
            for (index, item) in items.iter().enumerate() {
                indent_to(out, indent + 2);
                json(item, indent + 2, out);
                if index + 1 < items.len() {
                    out.push(',');
                }
                out.push('\n');
            }
            indent_to(out, indent);
            out.push(']');
        }
        Value::Map(map) => {
            out.push_str("{\n");
            for (index, (key, item)) in map.0.iter().enumerate() {
                indent_to(out, indent + 2);
                json_string(key, out);
                out.push_str(": ");
                json(item, indent + 2, out);
                if index + 1 < map.0.len() {
                    out.push(',');
                }
                out.push('\n');
            }
            indent_to(out, indent);
            out.push('}');
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree() -> Value {
        let mut inner = Map::default();
        inner.insert("fileID", Value::Scalar("12".into()));
        let mut body = Map::default();
        body.insert("m_Name", Value::Scalar("Cube".into()));
        body.insert("m_Size", Value::Scalar("0.5".into()));
        body.insert("m_Parent", Value::Map(inner));
        body.insert(
            "m_Children",
            Value::Seq(vec![
                Value::Scalar("1".into()),
                Value::Scalar("two: words".into()),
            ]),
        );
        body.insert("m_Empty", Value::Scalar(String::new()));
        Value::Map(body)
    }

    #[test]
    fn yaml_keeps_unity_style_flow_for_small_maps() {
        let (text, blobs) = render(&tree(), &EmitOptions::default(), "blobs/");
        assert!(blobs.is_empty());
        assert!(text.contains("m_Name: Cube\n"), "{text}");
        assert!(text.contains("m_Parent: {fileID: 12}\n"), "{text}");
        assert!(text.contains("- \"two: words\""), "{text}");
        assert!(text.contains("m_Empty: \"\""), "{text}");
    }

    #[test]
    fn json_writes_numbers_and_strings() {
        let options = EmitOptions {
            format: Format::Json,
            ..EmitOptions::default()
        };
        let (text, _) = render(&tree(), &options, "blobs/");
        assert!(text.contains("\"m_Size\": 0.5"), "{text}");
        assert!(text.contains("\"fileID\": 12"), "{text}");
        assert!(text.contains("\"m_Name\": \"Cube\""), "{text}");
    }

    #[test]
    fn long_hex_becomes_a_blob() {
        let data = "ab".repeat(2048);
        let mut body = Map::default();
        body.insert("image data", Value::Scalar(data));
        let (text, blobs) = render(&Value::Map(body), &EmitOptions::default(), "blobs/");
        assert_eq!(blobs.len(), 1);
        assert_eq!(blobs[0].bytes.len(), 2048);
        assert!(text.contains("_blob: blobs/blob-001-image_data.bin"), "{text}");
        assert!(text.contains("_bytes: 2048"), "{text}");
    }

    #[test]
    fn hex_parsing_rejects_non_hex() {
        assert_eq!(hex_bytes("0aff"), Some(vec![0x0a, 0xff]));
        assert_eq!(hex_bytes("0af"), None);
        assert_eq!(hex_bytes("0azf"), None);
    }
}
