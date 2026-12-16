//! The documents of every input bundle, indexed by file name, so references between the bundles of a
//! set resolve too: a `bundle:CAB-...` reference looks the file up across all of them.

use std::collections::HashMap;
use std::sync::Arc;

use crate::doc::{Document, Value};
use unbound_bundle::bundle::{Archive, NODE_SERIALIZED};
use unbound_bundle::serialized::Payload;

/// One serialized file's documents, indexed by path id.
pub struct FileDocs {
    docs: Vec<Document>,
    by_id: HashMap<i64, usize>,
    /// What each object takes in the serialized file, by path id: a catalog card shows it.
    sizes: HashMap<i64, usize>,
}

impl FileDocs {
    fn new(docs: Vec<Document>, sizes: Vec<(i64, usize)>) -> Self {
        let by_id = docs
            .iter()
            .enumerate()
            .map(|(index, doc)| (doc.file_id, index))
            .collect();
        Self {
            docs,
            by_id,
            sizes: sizes.into_iter().collect(),
        }
    }

    pub fn docs(&self) -> &[Document] {
        &self.docs
    }

    pub fn doc(&self, id: i64) -> Option<&Document> {
        self.by_id.get(&id).map(|index| &self.docs[*index])
    }

    /// The bytes this object takes in the serialized file (without its streams).
    pub fn size(&self, id: i64) -> usize {
        self.sizes.get(&id).copied().unwrap_or(0)
    }
}

/// An input bundle: its files, its metadata and (when it came from bytes) its archive, kept alive
/// so payloads such as texture pixels can be read later without re-parsing.
pub struct BundleEntry {
    pub name: String,
    pub size: u64,
    pub unity_version: String,
    /// Present for bundles opened from bytes (the only path here); `None` until the caller hands
    /// the archive over.
    pub archive: Option<Arc<Archive>>,
    /// Every file of the archive: its path and whether it is a serialized file.
    pub nodes: Vec<(String, bool)>,
    /// The other bundles of the set that this one references (`bundle:CAB-...`).
    pub dependencies: Vec<String>,
    pub errors: Vec<String>,
}

/// The documents of every input bundle, by file name.
pub struct World {
    bundles: Vec<BundleEntry>,
    by_node: HashMap<String, FileDocs>,
    /// Which input bundle each file belongs to.
    bundle_of: HashMap<String, String>,
}

impl World {
    /// Reads the documents of bundles opened from bytes and keeps their archives for later payloads.
    pub fn from_owned(bundles: Vec<(String, Arc<Archive>, u64)>) -> Self {
        Self::from_owned_with(bundles, |_, _| {})
    }

    /// The same as [`World::from_owned`], reporting `(done, total)` after every serialized file that
    /// was read: a set of large bundles takes seconds, and the page shows where it is.
    ///
    /// The documents are raw: no texture/mesh conversion and payload bytes as ranges, because the
    /// browser lists assets long before it opens a payload.
    pub fn from_owned_with(
        bundles: Vec<(String, Arc<Archive>, u64)>,
        mut progress: impl FnMut(usize, usize),
    ) -> Self {
        let entries = bundles
            .iter()
            .map(|(name, archive, size)| (name.clone(), archive.as_ref(), *size))
            .collect();
        let mut world = Self::build(entries, &mut progress);
        for (entry, (_, archive, _)) in world.bundles.iter_mut().zip(bundles) {
            entry.archive = Some(archive);
        }
        world
    }

    fn build(entries: Vec<(String, &Archive, u64)>, progress: &mut dyn FnMut(usize, usize)) -> Self {
        let total: usize = entries
            .iter()
            .map(|(_, archive, _)| {
                archive
                    .nodes
                    .iter()
                    .filter(|node| node.flags & NODE_SERIALIZED != 0)
                    .count()
            })
            .sum();
        let mut done = 0usize;
        let mut bundles = Vec::with_capacity(entries.len());
        let mut by_node = HashMap::new();
        let mut bundle_of = HashMap::new();
        for (name, archive, size) in entries {
            let mut nodes = Vec::with_capacity(archive.nodes.len());
            let mut errors = Vec::new();
            for node in &archive.nodes {
                let serialized = node.flags & NODE_SERIALIZED != 0;
                nodes.push((node.path.clone(), serialized));
                if !serialized {
                    continue;
                }
                let documents = archive.raw_documents(&node.path, Payload::Range);
                match documents {
                    Ok((docs, sizes)) => {
                        by_node.insert(node.path.clone(), FileDocs::new(docs, sizes));
                        bundle_of.insert(node.path.clone(), name.clone());
                    }
                    Err(error) => errors.push(format!("{}: {error:#}", node.path)),
                }
                done += 1;
                progress(done, total);
            }
            bundles.push(BundleEntry {
                name,
                size,
                unity_version: archive.unity_version.clone(),
                archive: None,
                nodes,
                dependencies: Vec::new(),
                errors: Vec::new(),
            });
            // Keep the read errors next to the nodes they belong to.
            let entry = bundles.last_mut().expect("just pushed");
            entry.errors = errors;
        }
        // Dependencies are cross-bundle references: the GUID of a reference names the file.
        for index in 0..bundles.len() {
            let mut guids = std::collections::BTreeSet::new();
            for (path, serialized) in &bundles[index].nodes {
                if !*serialized {
                    continue;
                }
                if let Some(docs) = by_node.get(path) {
                    for doc in docs.docs() {
                        collect_guids(&doc.body, &mut guids);
                    }
                }
            }
            let mut dependencies = Vec::new();
            for guid in guids {
                let Some(file) = guid.strip_prefix("bundle:") else {
                    continue;
                };
                let Some(bundle) = bundle_of.get(file) else {
                    continue;
                };
                if *bundle != bundles[index].name && !dependencies.contains(bundle) {
                    dependencies.push(bundle.clone());
                }
            }
            bundles[index].dependencies = dependencies;
        }
        Self {
            bundles,
            by_node,
            bundle_of,
        }
    }

    /// Reads a stream of the bundle a file belongs to (`.resS`, `.resource`).
    pub fn stream(&self, file: &str, path: &str, offset: usize, size: usize) -> Option<Vec<u8>> {
        let bundle = self.bundle_of(file)?;
        let archive = self
            .bundles
            .iter()
            .find(|entry| entry.name == bundle)
            .and_then(|entry| entry.archive.as_ref())?;
        archive
            .stream(path, offset, size)
            .map(std::borrow::Cow::into_owned)
    }

    pub fn bundles(&self) -> &[BundleEntry] {
        &self.bundles
    }

    pub fn file(&self, node: &str) -> Option<&FileDocs> {
        self.by_node.get(node)
    }

    /// The input bundle a file belongs to (`None` when it is not part of the set).
    pub fn bundle_of(&self, node: &str) -> Option<&str> {
        self.bundle_of.get(node).map(String::as_str)
    }

    /// Resolves a PPtr of `from`'s file: `bundle:<file>` addresses another file of the set.
    pub fn resolve<'a>(&'a self, from: &str, value: &'a Value) -> Option<(String, &'a Document)> {
        self.resolve_ref(from, &Reference::of(value)?)
    }

    /// The document an already-parsed reference names.
    pub fn resolve_ref<'a>(
        &'a self,
        from: &str,
        reference: &Reference,
    ) -> Option<(String, &'a Document)> {
        let file = reference.file.clone().unwrap_or_else(|| from.to_string());
        let docs = self.file(&file)?;
        Some((file, docs.doc(reference.id)?))
    }
}

/// Collects every `guid` of a document, which is how a cross-bundle reference names its file.
fn collect_guids(value: &Value, out: &mut std::collections::BTreeSet<String>) {
    match value {
        Value::Map(map) => {
            if let Some(guid) = map.get("guid").and_then(Value::as_str) {
                out.insert(guid.to_string());
            }
            for (_, child) in map.iter() {
                collect_guids(child, out);
            }
        }
        Value::Seq(items) => {
            for item in items {
                collect_guids(item, out);
            }
        }
        _ => {}
    }
}

/// A `{fileID, guid}` reference; the GUID names another file of the bundle (`bundle:CAB-...`).
#[derive(Clone)]
pub struct Reference {
    pub file: Option<String>,
    pub id: i64,
}

impl Reference {
    pub fn of(value: &Value) -> Option<Self> {
        let map = value.as_map()?;
        let id = map
            .get("fileID")
            .and_then(Value::as_str)?
            .trim()
            .parse()
            .ok()?;
        let guid = map.get("guid").and_then(Value::as_str).unwrap_or_default();
        let file = guid.strip_prefix("bundle:").map(|name| name.to_string());
        Some(Self { file, id })
    }

    pub fn is_null(&self) -> bool {
        self.id == 0
    }
}
