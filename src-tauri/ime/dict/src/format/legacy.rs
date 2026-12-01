//! Readers for formats this build no longer opens, kept only to upgrade them.
//!
//! Each version gets its own module, with its own copy of the constants and
//! record decoding it needs. Nothing here may use `layout`'s current record
//! types: those describe the format being *written*, and the day one of them
//! changes, a reader borrowing it would quietly start misreading the old
//! files it exists for. The header and section table have kept their shape
//! across versions, which is why `reader::container` is shared.

use std::path::Path;

use super::metadata::LegacyMetadataV1V2;
use super::reader::{container, map_file, section};
use super::{DictError, DictKind, Metadata};

/// One entry as stored: `(code, text, frequency)`.
pub type Row = (String, String, u32);

fn infer_kind(rows: &[Row]) -> DictKind {
    if rows.is_empty() {
        return DictKind::Chinese;
    }
    let mut saw_latin = false;
    let mut saw_non_latin = false;
    for (code, text, _) in rows {
        if text.is_ascii() && !code.as_bytes().contains(&b' ') {
            saw_latin = true;
        } else {
            saw_non_latin = true;
        }
        if saw_latin && saw_non_latin {
            return DictKind::Mixed;
        }
    }
    if saw_latin { DictKind::Latin } else { DictKind::Chinese }
}

fn read_v1_or_v2(path: &Path, expected_version: u16) -> Result<(Metadata, Vec<Row>), DictError> {
    const TAG_META: &[u8; 4] = b"META";
    const TAG_POST: &[u8; 4] = b"POST";
    const TAG_ENTR: &[u8; 4] = b"ENTR";
    const TAG_STRS: &[u8; 4] = b"STRS";
    const CODE_REC: usize = 16;
    const ENTRY_REC: usize = 16;

    let u16_at = |b: &[u8], at: usize| u16::from_le_bytes([b[at], b[at + 1]]);
    let u32_at = |b: &[u8], at: usize| u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]]);

    let map = map_file(path)?;
    let bytes: &[u8] = &map;
    let header = container(bytes)?;
    if header.version != expected_version {
        return Err(DictError::UpgradeCheck(format!(
            "expected format version {expected_version}, found {}",
            header.version
        )));
    }
    let meta_range = section(bytes, &header.sections, TAG_META)?;
    let meta_text = std::str::from_utf8(&bytes[meta_range]).map_err(|e| DictError::Metadata(e.to_string()))?;
    let old_meta: LegacyMetadataV1V2 = toml::from_str(meta_text).map_err(|e| DictError::Metadata(e.to_string()))?;

    let post = &bytes[section(bytes, &header.sections, TAG_POST)?];
    let entr = &bytes[section(bytes, &header.sections, TAG_ENTR)?];
    let strs = &bytes[section(bytes, &header.sections, TAG_STRS)?];
    let string = |off: u32, len: u16, what: &str| -> Result<String, DictError> {
        let start = off as usize;
        let slice = strs
            .get(start..start + len as usize)
            .ok_or_else(|| DictError::SectionOutOfBounds(format!("STRS ({what})")))?;
        std::str::from_utf8(slice)
            .map(str::to_string)
            .map_err(|e| DictError::UpgradeCheck(format!("{what} is not UTF-8: {e}")))
    };

    let mut rows = Vec::with_capacity(entr.len() / ENTRY_REC);
    for rec in post.as_chunks::<CODE_REC>().0 {
        let code = string(u32_at(rec, 0), u16_at(rec, 4), "code")?;
        let start = u32_at(rec, 8) as usize;
        let count = u32_at(rec, 12) as usize;
        for id in start..start + count {
            let at = id * ENTRY_REC;
            let e = entr
                .get(at..at + ENTRY_REC)
                .ok_or_else(|| DictError::SectionOutOfBounds("ENTR".into()))?;
            let text = string(u32_at(e, 0), u16_at(e, 4), "text")?;
            rows.push((code.clone(), text, u32_at(e, 8)));
        }
    }
    if old_meta.entries > 0 && rows.len() as u64 != old_meta.entries {
        return Err(DictError::UpgradeCheck(format!(
            "read {} entries, metadata claimed {}",
            rows.len(),
            old_meta.entries
        )));
    }
    let kind = infer_kind(&rows);
    Ok((old_meta.into_v3(kind), rows))
}

/// Version 1, the format before prediction.
pub mod v1 {
    use super::*;

    pub const VERSION: u16 = 1;

    pub fn entries(path: &Path) -> Result<(Metadata, Vec<Row>), DictError> {
        read_v1_or_v2(path, VERSION)
    }
}

/// Version 2, the format before v3 expanded `META` and added `TONE`.
pub mod v2 {
    use super::*;

    pub const VERSION: u16 = 2;

    pub fn entries(path: &Path) -> Result<(Metadata, Vec<Row>), DictError> {
        read_v1_or_v2(path, VERSION)
    }
}
