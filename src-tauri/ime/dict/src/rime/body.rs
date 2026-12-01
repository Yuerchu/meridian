//! The TSV body: one row at a time, judged against the syllable table.

use crate::format::pack_tones;
use crate::syllable::{SyllableTable, normalize_syllable};

/// Where text, code and weight sit in a row, from the header's `columns`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Columns {
    pub text: usize,
    pub code: usize,
    /// `None` when the table declares no weight column; every row then weighs 1.
    pub weight: Option<usize>,
}

impl Columns {
    /// `None` when there is no code or no text column: nothing in such a
    /// file can be keyed, so the file is skipped whole.
    pub fn resolve(columns: &[String]) -> Option<Self> {
        let find = |name: &str| columns.iter().position(|c| c == name);
        Some(Self {
            text: find("text")?,
            code: find("code")?,
            weight: find("weight"),
        })
    }
}

/// Why one row was dropped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Skip {
    Malformed,
    EmptyText,
    /// ASCII that is not a latin word: rime-ice's `A A` capital dumps (text A, code A)
    /// would file "A" under the syllable `a`, and a row whose code has fewer than two
    /// letters or digits after stripping punctuation (`C++` → `c`) is the same class.
    AsciiText,
    InvalidSyllable,
    UnspacedCode,
}

/// One data row, read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Row<'a> {
    Entry {
        text: &'a str,
        /// Normalised, space-separated, every token a toneless syllable (or latin code).
        code: String,
        /// Packed per-syllable tones (`0` when the row carried no tone digits).
        tones: u64,
        weight: u32,
        /// The weight column was present and unparsable; `weight` is 0.
        bad_weight: bool,
    },
    Skip(Skip),
}

/// `true` for a line the body parser does not count: blank, or a `#` comment
/// (rime-ice's `# +_+` markers and commented-out rows).
pub fn is_comment(line: &str) -> bool {
    let t = line.trim();
    t.is_empty() || t.starts_with('#')
}

/// Parses a Chinese code whose syllables may each end with an optional tone
/// digit `1..=5` (e.g. `ni3 hao3`, `dun1`, `zhi1 dao5`). Returns the
/// normalised toneless code and the bit-packed tones (`0` when toneless).
fn parse_chinese_code(raw: &str) -> (String, u64) {
    let mut syllables = Vec::new();
    let mut tones = Vec::new();
    let mut any_tone = false;
    for tok in raw.split_whitespace() {
        let (base, tone) = match tok.as_bytes().last() {
            Some(b @ b'1'..=b'5') if tok.len() > 1 => (&tok[..tok.len() - 1], b - b'0'),
            _ => (tok, 0),
        };
        let norm = normalize_syllable(base);
        if norm.is_empty() {
            continue;
        }
        if tone != 0 {
            any_tone = true;
        }
        syllables.push(norm);
        tones.push(tone);
    }
    let code = syllables.join(" ");
    let packed = if any_tone { pack_tones(&tones) } else { 0 };
    (code, packed)
}

/// Reads one data row. Callers skip [`is_comment`] lines first.
pub fn parse_row<'a>(line: &'a str, cols: &Columns, table: &SyllableTable) -> Row<'a> {
    let fields: Vec<&str> = line.split('\t').collect();
    let (Some(text), Some(code)) = (fields.get(cols.text), fields.get(cols.code)) else {
        return Row::Skip(Skip::Malformed);
    };
    let text = text.trim();
    if text.is_empty() {
        return Row::Skip(Skip::EmptyText);
    }
    if text.is_ascii() {
        if is_single_ascii_letter(text) {
            return Row::Skip(Skip::AsciiText);
        }
        let Some(code) = normalize_latin_code(code) else {
            return Row::Skip(Skip::AsciiText);
        };
        let (weight, bad_weight) = parse_row_weight(cols, &fields);
        return Row::Entry {
            text,
            code,
            tones: 0,
            weight,
            bad_weight,
        };
    }
    let (code, tones) = parse_chinese_code(code);
    if code.is_empty() {
        return Row::Skip(Skip::Malformed);
    }
    if !table.is_valid_code(&code) {
        let single = !code.contains(' ');
        return Row::Skip(if single && table.is_fully_segmentable(&code) {
            Skip::UnspacedCode
        } else {
            Skip::InvalidSyllable
        });
    }
    let (weight, bad_weight) = parse_row_weight(cols, &fields);
    Row::Entry {
        text,
        code,
        tones,
        weight,
        bad_weight,
    }
}

fn parse_row_weight(cols: &Columns, fields: &[&str]) -> (u32, bool) {
    match cols.weight.and_then(|i| fields.get(i)) {
        None => (1, false),
        Some(raw) => match parse_weight(raw.trim()) {
            Some(w) => (w, false),
            None => (0, true),
        },
    }
}

/// rime-ice's `A A` rows: one Latin letter, which would otherwise land under
/// the pinyin syllable of the same name.
fn is_single_ascii_letter(text: &str) -> bool {
    let mut chars = text.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic()) && chars.next().is_none()
}

/// Lowercased letters and digits of `code`, punctuation dropped. Shorter than
/// two characters is not a word (`C++` → `c`).
fn normalize_latin_code(code: &str) -> Option<String> {
    let mut out = String::with_capacity(code.len());
    for c in code.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        }
    }
    (out.len() >= 2).then_some(out)
}

/// A weight as Rime writes it: an integer usually, occasionally a float.
/// Rounded and clamped into `u32`. An empty field weighs 1, like a missing one.
fn parse_weight(raw: &str) -> Option<u32> {
    if raw.is_empty() {
        return Some(1);
    }
    let w: f64 = raw.parse().ok()?;
    if w.is_nan() {
        return None;
    }
    Some(w.round().clamp(0.0, u32::MAX as f64) as u32)
}
