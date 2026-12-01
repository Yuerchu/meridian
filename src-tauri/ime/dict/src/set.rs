//! Several dictionaries answering as one.
//!
//! A user has a base dictionary and, usually, a few domain ones, plus the words
//! they taught the engine themselves. Their frequencies are not comparable —
//! rime-ice counts corpus occurrences, some tables write `100` on every row —
//! so every frequency is turned into a log-probability against the total of
//! *all* files together and the sources are merged by text, keeping the best
//! score. One shared denominator rather than one per file: normalised against
//! its own total, a two-hundred-word domain table makes each of its words look
//! commoner than 你好, and the sentence composer then prefers them everywhere.
//! Against the shared total a flat `100` table simply reads as a list of
//! uncommon words, which is the honest reading of a table that says nothing
//! about frequency. A user word is scored as if it had a frequency of
//! [`USER_WEIGHT_SCALE`] per learned count, so one lesson makes it a fairly
//! common word rather than a negligible one.
//!
//! The three lookups mirror `DictFile`'s, and [`DictSet::lookup_pattern`] is
//! the one the engine's lattice calls: a span of syllables each of which is
//! either complete or a prefix still being typed. [`DictSet::lookup_latin`] is
//! the extra path for mixed Chinese/English input: exact on every file,
//! prefix range scan only on [`DictFile::is_latin`] files.

use std::collections::HashMap;

use crate::format::{DictFile, Entry, ToneMatch, ToneQuery};
use crate::syllable::SyllableTable;

/// Which source a hit came from; index into the set's sources.
pub type SourceId = u16;

/// Frequency one learned count of a user word stands for.
pub const USER_WEIGHT_SCALE: f64 = 2000.0;

/// Mild penalty applied to toneless hits when a tone-constrained query also
/// has exact tone-matched hits in the same span.
const TONE_UNSPECIFIED_PENALTY: f64 = 1.5;

/// One text with its merged score.
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub text: String,
    /// Canonical spaced code the text was found under.
    pub code: String,
    pub syllables: u8,
    /// `ln((freq + 1) / shared_total)`; higher is more common, and comparable
    /// across sources because the denominator is shared.
    pub log_prob: f64,
    pub source: SourceId,
    /// `true` when the hit came from the user's own words rather than a file.
    pub user: bool,
    /// Bit-packed word-level tones (`0` = toneless).
    pub tones: u64,
}

/// One syllable slot of a span: the letters typed for it, and whether they are
/// a whole syllable or the start of one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SyllablePattern<'a> {
    pub text: &'a str,
    pub complete: bool,
}

/// Caps on how much a pattern lookup may expand, so a two-letter span cannot
/// pull a whole dictionary through the lattice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LookupLimits {
    /// Codes visited in a prefix range scan.
    pub max_prefix_keys: usize,
    /// Hits returned per pattern, after merging.
    pub max_hits: usize,
}

impl Default for LookupLimits {
    fn default() -> Self {
        Self {
            max_prefix_keys: 256,
            max_hits: 64,
        }
    }
}

/// A word the user taught the engine, kept in memory beside the files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserWord {
    pub code: String,
    pub text: String,
    pub weight: u32,
}

enum Source {
    File(Box<DictFile>),
    User(UserDict),
}

/// In-memory dictionary of user words with the same three lookups.
#[derive(Debug, Default)]
pub struct UserDict {
    by_code: HashMap<String, Vec<(String, u32)>>,
    by_abbr: HashMap<String, Vec<(String, String, u32)>>,
    codes_sorted: Vec<String>,
}

impl UserDict {
    pub fn new(words: &[UserWord], table: &SyllableTable) -> Self {
        let mut d = Self::default();
        for w in words {
            d.by_code
                .entry(w.code.clone())
                .or_default()
                .push((w.text.clone(), w.weight));
            if let Some(key) = table.abbr_key(&w.code) {
                d.by_abbr
                    .entry(key)
                    .or_default()
                    .push((w.code.clone(), w.text.clone(), w.weight));
            }
        }
        for v in d.by_code.values_mut() {
            v.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        }
        d.codes_sorted = d.by_code.keys().cloned().collect();
        d.codes_sorted.sort();
        d
    }

    pub fn is_empty(&self) -> bool {
        self.by_code.is_empty()
    }

    pub fn len(&self) -> usize {
        self.by_code.values().map(Vec::len).sum()
    }
}

/// The engine's view of every dictionary it has.
pub struct DictSet {
    sources: Vec<Source>,
    table: SyllableTable,
    /// Σ (total frequency + code count) over every file; the shared
    /// denominator. At least 1.
    denominator: f64,
}

impl std::fmt::Debug for DictSet {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DictSet").field("sources", &self.sources.len()).finish()
    }
}

impl Default for DictSet {
    fn default() -> Self {
        Self::new()
    }
}

impl DictSet {
    pub fn new() -> Self {
        Self {
            sources: Vec::new(),
            table: SyllableTable::new(),
            denominator: 1.0,
        }
    }

    pub fn table(&self) -> &SyllableTable {
        &self.table
    }

    /// Adds a file; earlier sources are consulted first but every source
    /// contributes. Returns the id the hits will carry.
    pub fn add_file(&mut self, file: DictFile) -> SourceId {
        self.denominator += (file.total_frequency() + file.code_count()) as f64;
        self.sources.push(Source::File(Box::new(file)));
        (self.sources.len() - 1) as SourceId
    }

    /// Adds (or replaces, if one exists) the user's own words.
    pub fn set_user_words(&mut self, words: &[UserWord]) -> SourceId {
        let dict = UserDict::new(words, &self.table);
        if let Some(i) = self.sources.iter().position(|s| matches!(s, Source::User(_))) {
            self.sources[i] = Source::User(dict);
            return i as SourceId;
        }
        self.sources.push(Source::User(dict));
        (self.sources.len() - 1) as SourceId
    }

    /// `true` when there is nothing to look anything up in.
    pub fn is_empty(&self) -> bool {
        self.sources.iter().all(|s| match s {
            Source::File(f) => f.entry_count() == 0,
            Source::User(u) => u.is_empty(),
        })
    }

    pub fn source_count(&self) -> usize {
        self.sources.len()
    }

    /// Hits for exactly this spaced code, best first.
    pub fn lookup(&self, code: &str) -> Vec<Hit> {
        let mut acc = Merger::default();
        let norm = self.denominator;
        for (i, s) in self.sources.iter().enumerate() {
            match s {
                Source::File(f) => {
                    for e in f.lookup(code) {
                        acc.push(hit_of(&e, i as SourceId, norm));
                    }
                }
                Source::User(u) => {
                    if let Some(v) = u.by_code.get(code) {
                        for (text, w) in v {
                            acc.push(user_hit(code, text, *w, norm, i as SourceId));
                        }
                    }
                }
            }
        }
        acc.finish(usize::MAX)
    }

    /// Hits for a span of syllable slots without tone filtering.
    pub fn lookup_pattern(&self, pattern: &[SyllablePattern<'_>], limits: &LookupLimits) -> Vec<Hit> {
        self.lookup_pattern_toned(pattern, ToneQuery::NONE, limits)
    }

    /// Hits for a span of syllable slots, filtering toned dictionaries in place
    /// against `tone_query` before `limits.max_hits` truncation. When strict
    /// tone filtering yields nothing, falls back to toneless lookup so a rare
    /// or mis-toned word still surfaces rather than producing empty candidates.
    pub fn lookup_pattern_toned(
        &self,
        pattern: &[SyllablePattern<'_>],
        tone_query: ToneQuery,
        limits: &LookupLimits,
    ) -> Vec<Hit> {
        if pattern.is_empty() {
            return Vec::new();
        }
        let hits = self.lookup_pattern_inner(pattern, tone_query, limits);
        if hits.is_empty() && tone_query.is_constrained() {
            return self.lookup_pattern_inner(pattern, ToneQuery::NONE, limits);
        }
        hits
    }

    fn lookup_pattern_inner(
        &self,
        pattern: &[SyllablePattern<'_>],
        tone_query: ToneQuery,
        limits: &LookupLimits,
    ) -> Vec<Hit> {
        let all_complete = pattern.iter().all(|p| p.complete);
        let norm = self.denominator;
        let mut acc = Merger::default();
        if all_complete {
            let code = join(pattern);
            for (i, s) in self.sources.iter().enumerate() {
                match s {
                    Source::File(f) => {
                        if f.is_latin() {
                            continue;
                        }
                        let entries = if tone_query.is_constrained() {
                            f.lookup_filtered(&code, tone_query, limits.max_hits)
                        } else {
                            f.lookup(&code)
                        };
                        for e in entries {
                            acc.push(hit_of(&e, i as SourceId, norm));
                        }
                    }
                    Source::User(u) => {
                        if let Some(v) = u.by_code.get(&code) {
                            for (text, w) in v {
                                acc.push(user_hit(&code, text, *w, norm, i as SourceId));
                            }
                        }
                    }
                }
            }
            return finish_toned(acc, tone_query, limits.max_hits);
        }
        let only_last_incomplete = pattern[..pattern.len() - 1].iter().all(|p| p.complete);
        if only_last_incomplete {
            let prefix = join(pattern);
            for (i, s) in self.sources.iter().enumerate() {
                match s {
                    Source::File(f) => {
                        if f.is_latin() {
                            continue;
                        }
                        for e in f.lookup_prefix(&prefix, pattern.len(), limits.max_prefix_keys) {
                            if tone_query.is_constrained() && tone_query.matches(e.tones) == ToneMatch::Mismatch {
                                continue;
                            }
                            acc.push(hit_of(&e, i as SourceId, norm));
                        }
                    }
                    Source::User(u) => {
                        let start = u.codes_sorted.partition_point(|c| c.as_str() < prefix.as_str());
                        for code in u.codes_sorted[start..].iter().take_while(|c| c.starts_with(&prefix)) {
                            if code.split(' ').count() != pattern.len() {
                                continue;
                            }
                            for (text, w) in &u.by_code[code] {
                                acc.push(user_hit(code, text, *w, norm, i as SourceId));
                            }
                        }
                    }
                }
            }
        } else {
            let abbr_key = abbr_key_of(pattern, &self.table);
            for (i, s) in self.sources.iter().enumerate() {
                match s {
                    Source::File(f) => {
                        if f.is_latin() {
                            continue;
                        }
                        let entries = if tone_query.is_constrained() {
                            f.lookup_abbr_filtered(&abbr_key, tone_query)
                        } else {
                            f.lookup_abbr(&abbr_key)
                        };
                        for e in entries {
                            if matches_pattern(e.code, pattern) {
                                acc.push(hit_of(&e, i as SourceId, norm));
                            }
                        }
                    }
                    Source::User(u) => {
                        if let Some(v) = u.by_abbr.get(&abbr_key) {
                            for (code, text, w) in v {
                                if matches_pattern(code, pattern) {
                                    acc.push(user_hit(code, text, *w, norm, i as SourceId));
                                }
                            }
                        }
                    }
                }
            }
        }
        finish_toned(acc, tone_query, limits.max_hits)
    }

    /// Hits whose text is ASCII under this unspaced prefix.
    ///
    /// Exact lookup runs on every source, then a prefix range scan on latin
    /// files only. Scanning a Chinese FST for `e` / `an` / `ex` visits `e …`
    /// and `an jing` first and exhausts [`LookupLimits::max_prefix_keys`]
    /// before `example`. User words with an unspaced ASCII code join both.
    pub fn lookup_latin(&self, prefix: &str, limits: &LookupLimits) -> Vec<Hit> {
        if prefix.is_empty() {
            return Vec::new();
        }
        let mut acc = Merger::default();
        let norm = self.denominator;
        for (i, s) in self.sources.iter().enumerate() {
            match s {
                Source::File(f) => {
                    for e in f.lookup(prefix) {
                        if e.text.is_ascii() {
                            acc.push(hit_of(&e, i as SourceId, norm));
                        }
                    }
                    if f.is_latin() {
                        for e in f.lookup_prefix(prefix, 1, limits.max_prefix_keys) {
                            if e.text.is_ascii() {
                                acc.push(hit_of(&e, i as SourceId, norm));
                            }
                        }
                    }
                }
                Source::User(u) => {
                    if let Some(v) = u.by_code.get(prefix) {
                        for (text, w) in v {
                            if text.is_ascii() {
                                acc.push(user_hit(prefix, text, *w, norm, i as SourceId));
                            }
                        }
                    }
                    let start = u.codes_sorted.partition_point(|c| c.as_str() < prefix);
                    let mut keys = 0;
                    for code in u.codes_sorted[start..].iter().take_while(|c| c.starts_with(prefix)) {
                        keys += 1;
                        if keys > limits.max_prefix_keys {
                            break;
                        }
                        if code.contains(' ') || !code.is_ascii() {
                            continue;
                        }
                        for (text, w) in &u.by_code[code] {
                            if text.is_ascii() {
                                acc.push(user_hit(code, text, *w, norm, i as SourceId));
                            }
                        }
                    }
                }
            }
        }
        acc.finish(limits.max_hits)
    }

    /// The longer words that start with the word `text`, best first, each
    /// scored like any other hit. A file answers only for a `text` that is a
    /// word of that file; the user's own words are searched by prefix, since
    /// there are few of them and the person may have taught 中国队 without
    /// 中国 ever being theirs. `with_user: false` leaves the user's words out,
    /// for a document where what the person taught must not show.
    pub fn continuations(&self, text: &str, max: usize, with_user: bool) -> Vec<Hit> {
        if text.is_empty() {
            return Vec::new();
        }
        let mut acc = Merger::default();
        let norm = self.denominator;
        for (i, s) in self.sources.iter().enumerate() {
            match s {
                Source::File(f) => {
                    for e in f.lookup_continuations(text) {
                        acc.push(hit_of(&e, i as SourceId, norm));
                    }
                }
                Source::User(_) if !with_user => {}
                Source::User(u) => {
                    for (code, words) in &u.by_code {
                        for (t, w) in words {
                            if t.len() > text.len() && t.starts_with(text) {
                                acc.push(user_hit(code, t, *w, norm, i as SourceId));
                            }
                        }
                    }
                }
            }
        }
        acc.finish(max)
    }
}

fn join(pattern: &[SyllablePattern<'_>]) -> String {
    let mut s = String::new();
    for (i, p) in pattern.iter().enumerate() {
        if i > 0 {
            s.push(' ');
        }
        s.push_str(p.text);
    }
    s
}

/// The abbreviation key a pattern selects: the initial of each slot, whether
/// the slot is a whole syllable, a bare initial or a longer prefix.
fn abbr_key_of(pattern: &[SyllablePattern<'_>], table: &SyllableTable) -> String {
    let mut key = String::new();
    for (i, p) in pattern.iter().enumerate() {
        if i > 0 {
            key.push(' ');
        }
        key.push_str(table.initial_of(p.text));
    }
    key
}

/// Slot by slot: a complete slot must equal the syllable, an incomplete one
/// must be its prefix.
fn matches_pattern(code: &str, pattern: &[SyllablePattern<'_>]) -> bool {
    let mut syllables = code.split(' ');
    for p in pattern {
        let Some(s) = syllables.next() else { return false };
        if p.complete {
            if s != p.text {
                return false;
            }
        } else if !s.starts_with(p.text) {
            return false;
        }
    }
    syllables.next().is_none()
}

fn hit_of(e: &Entry<'_>, source: SourceId, denominator: f64) -> Hit {
    Hit {
        text: e.text.to_string(),
        code: e.code.to_string(),
        syllables: e.syllables,
        log_prob: ((e.freq as f64 + 1.0) / denominator).ln(),
        source,
        user: false,
        tones: e.tones,
    }
}

fn user_hit(code: &str, text: &str, weight: u32, denominator: f64, source: SourceId) -> Hit {
    Hit {
        text: text.to_string(),
        code: code.to_string(),
        syllables: code.split(' ').count().min(u8::MAX as usize) as u8,
        log_prob: ((weight as f64 * USER_WEIGHT_SCALE + 1.0) / denominator).ln(),
        source,
        user: true,
        tones: 0,
    }
}

/// Applies mild demotion to toneless hits when a tone-constrained query also
/// produced exact tone-matched hits in the same span.
fn finish_toned(mut acc: Merger, tone_query: ToneQuery, max: usize) -> Vec<Hit> {
    if tone_query.is_constrained() {
        let has_exact = acc.hits.iter().any(|h| tone_query.matches(h.tones) == ToneMatch::Exact);
        if has_exact {
            for h in &mut acc.hits {
                if tone_query.matches(h.tones) != ToneMatch::Exact {
                    h.log_prob -= TONE_UNSPECIFIED_PENALTY;
                }
            }
        }
    }
    acc.finish(max)
}

/// Merges hits by text keeping the best score, then orders best first.
#[derive(Default)]
struct Merger {
    by_text: HashMap<String, usize>,
    hits: Vec<Hit>,
}

impl Merger {
    fn push(&mut self, hit: Hit) {
        match self.by_text.get(&hit.text) {
            Some(&i) => {
                let cur = &mut self.hits[i];
                if hit.log_prob > cur.log_prob || (hit.user && !cur.user) {
                    let user = cur.user || hit.user;
                    *cur = hit;
                    cur.user = user;
                }
            }
            None => {
                self.by_text.insert(hit.text.clone(), self.hits.len());
                self.hits.push(hit);
            }
        }
    }

    fn finish(mut self, max: usize) -> Vec<Hit> {
        self.hits
            .sort_by(|a, b| b.log_prob.partial_cmp(&a.log_prob).unwrap_or(std::cmp::Ordering::Equal));
        self.hits.truncate(max);
        self.hits
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::format::{DictWriter, Metadata};

    fn meta(name: &str) -> Metadata {
        Metadata {
            name: name.into(),
            license: "UNKNOWN".into(),
            generator: "test".into(),
            importer_version: 2,
            ..Metadata::default()
        }
    }

    fn file(dir: &std::path::Path, name: &str, rows: &[(&str, &str, u32)]) -> DictFile {
        let mut w = DictWriter::new();
        for (c, t, f) in rows {
            w.add(c, t, *f);
        }
        let path = dir.join(format!("{name}.mdict"));
        let m = Metadata {
            kind: w.infer_kind(),
            ..meta(name)
        };
        w.write(&path, &m, &SyllableTable::new()).unwrap();
        DictFile::open(&path).unwrap()
    }

    fn texts(hits: &[Hit]) -> Vec<&str> {
        hits.iter().map(|h| h.text.as_str()).collect()
    }

    #[test]
    fn set_merges_by_text_keeping_max_log_prob() {
        let dir = tempfile::tempdir().unwrap();
        let base = file(
            dir.path(),
            "base",
            &[("ni hao", "你好", 900), ("ni hao", "拟好", 10), ("ni", "你", 1000)],
        );
        let domain = file(dir.path(), "domain", &[("ni hao", "你好", 1), ("ni hao", "泥嚎", 100)]);
        let mut set = DictSet::new();
        set.add_file(base);
        set.add_file(domain);
        let hits = set.lookup("ni hao");
        assert_eq!(texts(&hits), vec!["你好", "泥嚎", "拟好"]);
        assert_eq!(hits[0].source, 0, "the better score's source wins");
        assert!(set.lookup("hao ni").is_empty());
        // A small table does not out-rank the base dictionary merely by being small.
        let ni = set.lookup("ni");
        assert!(
            ni[0].log_prob > hits[1].log_prob,
            "你 (1000 of the shared total) beats 泥嚎 (100)"
        );
    }

    #[test]
    fn pattern_lookups() {
        let dir = tempfile::tempdir().unwrap();
        let base = file(
            dir.path(),
            "base",
            &[
                ("ni hao", "你好", 900),
                ("ni hen", "你很", 100),
                ("ni hao ma", "你好吗", 50),
                ("nu hao", "怒号", 5),
                ("ni", "你", 1000),
                ("na", "那", 800),
                ("zhong guo", "中国", 2000),
                ("zhi guo", "智果", 1),
            ],
        );
        let mut set = DictSet::new();
        set.add_file(base);
        let limits = LookupLimits::default();
        let p = |text, complete| SyllablePattern { text, complete };

        assert_eq!(
            texts(&set.lookup_pattern(&[p("ni", true), p("hao", true)], &limits)),
            vec!["你好"]
        );
        assert_eq!(
            texts(&set.lookup_pattern(&[p("ni", true), p("h", false)], &limits)),
            vec!["你好", "你很"]
        );
        assert_eq!(texts(&set.lookup_pattern(&[p("n", false)], &limits)), vec!["你", "那"]);
        assert_eq!(
            texts(&set.lookup_pattern(&[p("n", false), p("h", false)], &limits)),
            vec!["你好", "你很", "怒号"]
        );
        assert_eq!(
            texts(&set.lookup_pattern(&[p("n", false), p("hao", true)], &limits)),
            vec!["你好", "怒号"]
        );
        assert_eq!(
            texts(&set.lookup_pattern(&[p("zh", false), p("g", false)], &limits)),
            vec!["中国", "智果"]
        );
        assert_eq!(
            texts(&set.lookup_pattern(&[p("zh", false), p("guo", true)], &limits)),
            vec!["中国", "智果"]
        );
        assert!(set.lookup_pattern(&[p("ni", true), p("x", false)], &limits).is_empty());
        let capped = set.lookup_pattern(
            &[p("n", false)],
            &LookupLimits {
                max_prefix_keys: 256,
                max_hits: 1,
            },
        );
        assert_eq!(capped.len(), 1);
    }

    #[test]
    fn user_words_join_the_set() {
        let dir = tempfile::tempdir().unwrap();
        let base = file(dir.path(), "base", &[("ni hao", "你好", 900)]);
        let mut set = DictSet::new();
        set.add_file(base);
        assert!(!set.is_empty());
        set.set_user_words(&[UserWord {
            code: "ni hao".into(),
            text: "妮好".into(),
            weight: 3,
        }]);
        let hits = set.lookup("ni hao");
        assert_eq!(
            texts(&hits),
            vec!["妮好", "你好"],
            "a learned word outranks the dictionary"
        );
        assert!(hits[0].user);
        let p = |text, complete| SyllablePattern { text, complete };
        assert_eq!(
            texts(&set.lookup_pattern(&[p("n", false), p("h", false)], &LookupLimits::default())),
            vec!["妮好", "你好"]
        );
        assert_eq!(
            texts(&set.lookup_pattern(&[p("ni", true), p("h", false)], &LookupLimits::default())).len(),
            2
        );
        set.set_user_words(&[]);
        assert_eq!(set.lookup("ni hao").len(), 1, "replacing user words drops the old ones");
        let empty = DictSet::new();
        assert!(empty.is_empty());
        assert!(empty.lookup("ni").is_empty());
    }

    #[test]
    fn continuations_merge_files_and_user_words() {
        let dir = tempfile::tempdir().unwrap();
        let base = file(
            dir.path(),
            "base",
            &[
                ("zhong guo", "中国", 800),
                ("zhong guo ren", "中国人", 300),
                ("zhong guo dui", "中国队", 100),
            ],
        );
        let domain = file(
            dir.path(),
            "domain",
            &[("zhong guo", "中国", 1), ("zhong guo dui", "中国队", 900)],
        );
        let mut set = DictSet::new();
        set.add_file(base);
        set.add_file(domain);
        set.set_user_words(&[UserWord {
            code: "zhong guo feng".into(),
            text: "中国风".into(),
            weight: 1,
        }]);
        let hits = set.continuations("中国", 8, true);
        // One lesson is USER_WEIGHT_SCALE of frequency, so the user's word leads.
        assert_eq!(
            texts(&hits),
            vec!["中国风", "中国队", "中国人"],
            "merged by text, best score kept"
        );
        assert!(hits[0].user);
        assert_eq!(hits[1].source, 1, "中国队 at the domain file's 900, not the base's 100");
        assert_eq!(set.continuations("中国", 1, true).len(), 1);
        assert_eq!(
            texts(&set.continuations("中国", 8, false)),
            vec!["中国队", "中国人"],
            "without the user's words"
        );
        assert!(set.continuations("", 8, true).is_empty());
        assert!(set.continuations("中国队", 8, true).is_empty());
    }

    #[test]
    fn an_empty_set_answers_nothing() {
        let empty = DictSet::new();
        assert!(empty.is_empty());
        assert!(empty.lookup("ni").is_empty());
    }

    #[test]
    fn latin_prefix_scan_skips_chinese_files() {
        let dir = tempfile::tempdir().unwrap();
        let mut e_rows: Vec<(String, String, u32)> = vec![("e".into(), "恶".into(), 1000)];
        for i in 0..300 {
            e_rows.push((format!("e a{i:03}"), format!("恶{i}"), 1));
        }
        e_rows.push(("example".into(), "example".into(), 1));
        let borrowed: Vec<(&str, &str, u32)> = e_rows.iter().map(|(c, t, f)| (c.as_str(), t.as_str(), *f)).collect();
        let mixed = file(dir.path(), "mixed", &borrowed);
        assert!(!mixed.is_latin(), "a file that also holds 恶 is not latin");
        let mut mixed_set = DictSet::new();
        mixed_set.add_file(mixed);
        let limits = LookupLimits::default();
        assert!(
            texts(&mixed_set.lookup_latin("ex", &limits)).is_empty(),
            "prefix scan must not run on a mixed file, or the budget is spent on e …"
        );
        assert_eq!(
            texts(&mixed_set.lookup_latin("example", &limits)),
            vec!["example"],
            "exact lookup still finds the latin word in a mixed file"
        );

        let chinese = file(
            dir.path(),
            "cn",
            &[("e", "恶", 1000), ("e xiang", "恶心", 100), ("xin", "心", 400)],
        );
        let latin = file(
            dir.path(),
            "en",
            &[("example", "example", 10), ("exam", "exam", 8), ("each", "each", 1)],
        );
        assert!(latin.is_latin());
        assert!(!chinese.is_latin());
        let mut set = DictSet::new();
        set.add_file(chinese);
        set.add_file(latin);
        assert_eq!(texts(&set.lookup_latin("example", &limits)), vec!["example"]);
        let ex_hits = set.lookup_latin("ex", &limits);
        let ex = texts(&ex_hits);
        assert!(ex.contains(&"example"), "{ex:?}");
        assert!(ex.contains(&"exam"), "{ex:?}");
        assert!(
            !ex.iter().any(|t| t.contains('恶')),
            "Chinese 恶 must not appear in a latin lookup: {ex:?}"
        );
        let e_hits = set.lookup_latin("e", &limits);
        let e = texts(&e_hits);
        assert!(
            e.contains(&"each") || e.contains(&"example") || e.contains(&"exam"),
            "{e:?}"
        );
        assert!(!e.iter().any(|t| t.contains('恶')), "{e:?}");

        set.set_user_words(&[UserWord {
            code: "examples".into(),
            text: "examples".into(),
            weight: 1,
        }]);
        let ex_user = set.lookup_latin("ex", &limits);
        let ex = texts(&ex_user);
        assert!(
            ex.contains(&"examples"),
            "user latin words join the prefix scan: {ex:?}"
        );
    }
}
