//! Importing and listing dictionaries from the settings page.
//!
//! The same importer the CLI runs, into the same catalog the host reads. The
//! host notices the catalog changing on its own (it polls the directory);
//! the nudge over the pipe just makes it immediate.

use std::path::Path;

use meridian_ime_config::ImeDirs;
use meridian_ime_dict::catalog::{Catalog, CatalogEntry};
use meridian_ime_dict::rime::{ImportOptions, ImportReport};
use meridian_ime_dict::{DictError, DictFile, SyllableTable};

use super::upgrade::UpgradeProgress;

/// One catalog row plus what the file says about itself.
#[derive(Debug, Clone)]
pub struct DictionarySummary {
    pub file: String,
    pub name: String,
    pub entries: u64,
    /// `None` when the file cannot be read: a catalog row whose file went
    /// missing is still listed (so it can be removed), and 0 bytes would be a
    /// size nobody measured.
    pub size_bytes: Option<u64>,
    pub enabled: bool,
    pub license: String,
    pub source: String,
    /// Whether the keyboard can use it, and if not, why. The engine skips a
    /// file it cannot open, so the page must say which of these it is.
    pub state: DictionaryState,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DictionaryState {
    Ready,
    /// The startup upgrade is rebuilding it now.
    Upgrading,
    /// Written by an older build and not upgraded (yet, or the upgrade
    /// failed); the next start tries again.
    NeedsUpgrade {
        version: u16,
    },
    /// Written by a newer build that said this one cannot read it.
    TooNew {
        version: u16,
    },
    /// Damaged, or not a dictionary at all.
    Unreadable(String),
}

pub fn list(dirs: &ImeDirs, progress: &UpgradeProgress) -> Result<Vec<DictionarySummary>, String> {
    let dicts = dirs.dicts();
    let catalog = Catalog::load(&dicts).map_err(|e| e.to_string())?;
    Ok(catalog
        .entries
        .iter()
        .map(|e| {
            let path = dicts.join(&e.file);
            let size_bytes = std::fs::metadata(&path).map(|m| m.len()).ok();
            // Not even opened while it is being rebuilt: opening maps the
            // file, and on Windows a mapped file cannot be renamed over.
            let opened = if progress.is_upgrading(&e.file) {
                None
            } else {
                Some(DictFile::open(&path))
            };
            let (source, state) = match opened {
                None => (String::new(), DictionaryState::Upgrading),
                Some(Ok(d)) => (d.meta().source.clone(), DictionaryState::Ready),
                Some(Err(err)) => {
                    // The source is still worth showing for a file this build
                    // will not open; its header says where it came from.
                    let source = DictFile::metadata_of(&path).map(|(_, m)| m.source).unwrap_or_default();
                    let state = match err {
                        DictError::NeedsUpgrade(version) => DictionaryState::NeedsUpgrade { version },
                        DictError::TooNew { version, .. } => DictionaryState::TooNew { version },
                        other => DictionaryState::Unreadable(other.to_string()),
                    };
                    (source, state)
                }
            };
            DictionarySummary {
                file: e.file.clone(),
                name: e.name.clone(),
                entries: e.entries,
                size_bytes,
                enabled: e.enabled,
                license: e.license.clone(),
                source,
                state,
            }
        })
        .collect())
}

/// Imports `source` (either a Rime `.dict.yaml` or a prebuilt `.mdict`) and
/// adds it to the catalog, enabled. Blocking (seconds for a large YAML
/// dictionary); call from `spawn_blocking`.
pub fn import(
    dirs: &ImeDirs,
    source: &Path,
    license: Option<String>,
    name: Option<String>,
) -> Result<ImportReport, String> {
    dirs.ensure().map_err(|e| e.to_string())?;
    let dicts = dirs.dicts();
    let table = SyllableTable::new();
    let is_prebuilt = super::archive::is_mdict(source).unwrap_or(false)
        || source.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("mdict"));
    let report = if is_prebuilt {
        install_prebuilt_mdict(source, &dicts, &table)?
    } else {
        let opts = ImportOptions {
            license,
            attribution: None,
            name,
        };
        meridian_ime_dict::rime::import(source, &dicts, &opts, &table).map_err(|e| e.to_string())?
    };
    let file = DictFile::open(&report.output).map_err(|e| e.to_string())?;
    let mut catalog = Catalog::load(&dicts).map_err(|e| e.to_string())?;
    let priority = catalog.next_priority();
    let mut entry = CatalogEntry::from_report(&report, file.meta());
    if let Some(existing) = catalog.get(&entry.file) {
        entry.enabled = existing.enabled;
        entry.priority = existing.priority;
    } else {
        entry.priority = priority;
    }
    catalog.upsert(entry);
    catalog.save(&dicts).map_err(|e| e.to_string())?;
    super::nudge_host();
    Ok(report)
}

/// Validates and copies a prebuilt `.mdict` file directly into `dicts_dir`,
/// skipping YAML parsing and FST building.
fn install_prebuilt_mdict(source: &Path, dicts_dir: &Path, table: &SyllableTable) -> Result<ImportReport, String> {
    let opened = DictFile::open(source).map_err(|e| e.to_string())?;
    let meta = opened.meta().clone();
    if !meta.syllable_table_sha256.is_empty() && meta.syllable_table_sha256 != table.sha256() {
        return Err(format!(
            "dictionary syllable table {} does not match this build's {}",
            meta.syllable_table_sha256,
            table.sha256()
        ));
    }
    let file_name = source
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty() && n.ends_with(".mdict"))
        .unwrap_or_else(|| {
            let raw = if !meta.id.is_empty() {
                meta.id.as_str()
            } else if !meta.name.is_empty() {
                meta.name.as_str()
            } else {
                "imported"
            };
            let slug: String = raw
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            let slug = slug.trim_matches('_');
            format!("{}.mdict", if slug.is_empty() { "imported" } else { slug })
        });
    std::fs::create_dir_all(dicts_dir).map_err(|e| e.to_string())?;
    let dest = dicts_dir.join(&file_name);
    if dest != source {
        let tmp = dicts_dir.join(format!(".{file_name}.tmp-{}", std::process::id()));
        std::fs::copy(source, &tmp).map_err(|e| e.to_string())?;
        if let Err(e) = std::fs::rename(&tmp, &dest) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e.to_string());
        }
    }
    Ok(ImportReport {
        files: Vec::new(),
        accepted: meta.entries,
        duplicates: 0,
        skipped: meridian_ime_dict::SkipCounts::default(),
        output: dest,
        cache_hit: false,
        cache_key: meta.cache_key,
        name: meta.name,
    })
}

pub fn set_enabled(dirs: &ImeDirs, file: &str, enabled: bool) -> Result<(), String> {
    let dicts = dirs.dicts();
    let mut catalog = Catalog::load(&dicts).map_err(|e| e.to_string())?;
    if !catalog.set_enabled(file, enabled) {
        return Err(format!("no dictionary named {file}"));
    }
    catalog.save(&dicts).map_err(|e| e.to_string())?;
    super::nudge_host();
    Ok(())
}

/// Removes the catalog row and deletes the file.
pub fn remove(dirs: &ImeDirs, file: &str) -> Result<(), String> {
    let dicts = dirs.dicts();
    let mut catalog = Catalog::load(&dicts).map_err(|e| e.to_string())?;
    if !catalog.remove(file) {
        return Err(format!("no dictionary named {file}"));
    }
    catalog.save(&dicts).map_err(|e| e.to_string())?;
    // The host may still have it mapped; a delete of a mapped file fails on
    // Windows, so tell the host first and retry briefly.
    super::nudge_host();
    let path = dicts.join(file);
    let mut last = Ok(());
    for _ in 0..10 {
        last = std::fs::remove_file(&path);
        if last.is_ok() || !path.exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    last.map_err(|e| format!("catalog updated but the file could not be deleted: {e}"))
}
