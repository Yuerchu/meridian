//! The `META` section: what a dictionary is, where it came from, what languages
//! and schemes it serves, and under what licence. It travels with the file
//! because a dictionary is data somebody else owns — an imported Rime table or
//! a prebuilt `.mdict` pack carries its own SPDX identifier and provenance.

use serde::{Deserialize, Serialize};

/// What kind of entries a dictionary carries.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DictKind {
    #[default]
    Chinese,
    Latin,
    Mixed,
    Symbol,
}

/// Written by the importer / builder, read back by `catalog` and the settings page.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Metadata {
    /// Stable package identifier (e.g. `meridian-zh-hans-toned`).
    pub id: String,
    /// Display name: the Rime header's `name`, else the source file stem.
    pub name: String,
    /// Short description of the dictionary.
    pub description: String,
    /// Authors or maintainers.
    pub authors: Vec<String>,
    /// SPDX identifier or expression, or `UNKNOWN` when the source did not say.
    pub license: String,
    /// Project homepage URL, if any.
    pub homepage: String,
    /// Free-form attribution line.
    pub attribution: String,
    /// Upstream repository / commit reference, if any.
    pub upstream: String,
    /// The root source file or download URL as given to the importer.
    pub source: String,
    /// BCP-47 language tags this dictionary serves (e.g. `["zh-Hans"]`, `["en"]`).
    pub languages: Vec<String>,
    /// Entry class (`chinese`, `latin`, `mixed`, `symbol`).
    pub kind: DictKind,
    /// Input schemes this dictionary applies to (e.g. `["pinyin", "zhuyin", "grid"]`).
    pub schemes: Vec<String>,
    /// `true` when this file carries word-level tones in a `TONE` section.
    pub toned: bool,
    /// The importer's cache key over every file that went into this dictionary.
    pub cache_key: String,
    /// The Rime header's `version`, if any.
    pub version: String,
    pub entries: u64,
    pub codes: u64,
    /// Sum of all entry frequencies, for cross-dictionary normalisation.
    pub total_frequency: u64,
    /// Seconds since the Unix epoch.
    pub created_unix: u64,
    pub generator: String,
    pub format_version: u16,
    pub importer_version: u16,
    /// SHA-256 of the syllable table the codes were validated against.
    pub syllable_table_sha256: String,
}

impl Metadata {
    pub fn to_toml(&self) -> Result<String, toml::ser::Error> {
        toml::to_string(self)
    }

    pub fn from_toml(s: &str) -> Result<Self, toml::de::Error> {
        toml::from_str(s)
    }
}

/// Metadata layout written by format versions 1 and 2, kept strictly for
/// reading headers of old files and upgrading them to version 3.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LegacyMetadataV1V2 {
    pub name: String,
    pub license: String,
    pub attribution: String,
    pub source: String,
    pub cache_key: String,
    pub version: String,
    pub entries: u64,
    pub codes: u64,
    pub total_frequency: u64,
    pub created_unix: u64,
    pub generator: String,
    pub format_version: u16,
    pub importer_version: u16,
    pub syllable_table_sha256: String,
}

impl LegacyMetadataV1V2 {
    pub(crate) fn into_v3(self, kind: DictKind) -> Metadata {
        let (languages, schemes) = defaults_for_kind(kind);
        Metadata {
            id: self.name.clone(),
            name: self.name,
            description: String::new(),
            authors: Vec::new(),
            license: self.license,
            homepage: String::new(),
            attribution: self.attribution,
            upstream: String::new(),
            source: self.source,
            languages,
            kind,
            schemes,
            toned: false,
            cache_key: self.cache_key,
            version: self.version,
            entries: self.entries,
            codes: self.codes,
            total_frequency: self.total_frequency,
            created_unix: self.created_unix,
            generator: self.generator,
            format_version: self.format_version,
            importer_version: self.importer_version,
            syllable_table_sha256: self.syllable_table_sha256,
        }
    }
}

/// Default BCP-47 languages and schemes inferred from a dictionary's entry kind
/// when the source header did not declare them explicitly.
pub(crate) fn defaults_for_kind(kind: DictKind) -> (Vec<String>, Vec<String>) {
    match kind {
        DictKind::Chinese => (
            vec!["zh-Hans".into()],
            vec!["pinyin".into(), "zhuyin".into(), "grid".into()],
        ),
        DictKind::Latin => (vec!["en".into()], vec!["pinyin".into(), "english".into()]),
        DictKind::Mixed => (
            vec!["zh-Hans".into(), "en".into()],
            vec!["pinyin".into(), "zhuyin".into(), "grid".into(), "english".into()],
        ),
        DictKind::Symbol => (Vec::new(), Vec::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_through_toml() {
        let m = Metadata {
            id: "rime-ice".into(),
            name: "rime_ice".into(),
            description: "Rime ice dictionary".into(),
            authors: vec!["iDvel".into()],
            license: "GPL-3.0-only".into(),
            homepage: "https://github.com/iDvel/rime-ice".into(),
            attribution: "".into(),
            upstream: "".into(),
            source: "rime_ice.dict.yaml".into(),
            languages: vec!["zh-Hans".into()],
            kind: DictKind::Chinese,
            schemes: vec!["pinyin".into(), "zhuyin".into(), "grid".into()],
            toned: true,
            cache_key: "abc".into(),
            version: "2026-01-26".into(),
            entries: 3,
            codes: 2,
            total_frequency: 300,
            created_unix: 1,
            generator: "meridian-ime-dict 0.1.0".into(),
            format_version: 3,
            importer_version: 2,
            syllable_table_sha256: "ff".into(),
        };
        assert_eq!(Metadata::from_toml(&m.to_toml().unwrap()).unwrap(), m);
        assert!(Metadata::from_toml("name = 1").is_err());
    }
}
