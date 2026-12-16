//! The value tree a serialized object reads into.
//!
//! The shape - scalars kept as text, mappings in source order, references as `{fileID, guid}` - is
//! Unbound's `unbound-yaml`, shared with the rest of Unbound so the bundle readers there produce
//! exactly the tree this crate consumes. The one addition this project asks of Unbound is
//! [`unbound_yaml::Value::Blob`]: a payload field (texture pixels, a mesh's vertex stream) stays a
//! range into the serialized file instead of becoming a megabyte-long hexadecimal scalar, so the
//! page can read the bytes it actually shows.

pub use unbound_yaml::{Document, Guid, Map, ObjectRef, Value, parse_float};
