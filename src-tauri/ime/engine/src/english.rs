//! English-mode word completion and lightweight edit-distance-1 spell correction.
//!
//! Used by mobile touch keyboards in `Mode::English` (`english_assist = true`),
//! while desktop English mode keeps passthrough untouched. Reuses the same
//! imported Latin dictionaries (`melt_eng`) and personal [`Learner`] weights.

use std::collections::HashSet;

use meridian_ime_dict::Hit;
use meridian_ime_proto::{PreeditKind, PreeditSegment};

use crate::learn::Learner;
use crate::query::{Candidate, CandidateSource, Engine, Query};
use crate::scheme::Segmentation;

/// Most prefix completions shown after exact matches / raw input.
const MAX_COMPLETIONS: usize = 12;
/// Most spell-correction candidates at edit distance 1.
const MAX_CORRECTIONS: usize = 3;
/// Personal weight bonus scale (matches Chinese composer).
const WEIGHT_BONUS: f64 = 0.35;
const MAX_COUNTED_WEIGHT: u32 = 50;

/// Queries Latin dictionaries for completions and typo corrections of `keys`.
pub fn query(engine: &Engine, keys: &str, learner: &dyn Learner) -> Query {
    if keys.is_empty() {
        return Query::default();
    }
    let code = normalize_code(keys);
    let consumed = keys.chars().count();
    let preedit = vec![PreeditSegment {
        text: keys.to_string(),
        kind: PreeditKind::Syllable,
    }];
    if code.is_empty() {
        return Query {
            keys: keys.to_string(),
            segmentation: Segmentation::default(),
            preedit,
            candidates: vec![raw_candidate(keys, &code, consumed)],
        };
    }

    let dicts = engine.dicts();
    let limits = engine.limits();
    let mut exact: Vec<(String, String, f64, bool)> = Vec::new();
    let mut completions: Vec<(String, String, f64, bool)> = Vec::new();

    for hit in dicts.lookup_latin(&code, limits) {
        let text = apply_case(&hit.text, keys);
        let score = score_hit(&hit, &text, learner);
        if hit.code == code {
            exact.push((text, hit.code, score, hit.user));
        } else {
            completions.push((text, hit.code, score, hit.user));
        }
    }
    exact.sort_by(|a, b| b.2.total_cmp(&a.2));
    completions.sort_by(|a, b| b.2.total_cmp(&a.2));
    completions.truncate(MAX_COMPLETIONS);

    // Edit-distance-1 spell correction when there is no exact dictionary hit
    // and the word is at least 3 characters long.
    let corrections = if exact.is_empty() && code.len() >= 3 {
        spell_corrections(engine, &code, keys, learner)
    } else {
        Vec::new()
    };

    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push = |c: Candidate| {
        if seen.insert(c.text.clone()) {
            out.push(c);
        }
    };

    if !exact.is_empty() {
        for (text, hit_code, score, user) in exact {
            push(make_candidate(text, hit_code, score, user, consumed));
        }
        // Keep the typed spelling reachable if it differs in case/punctuation.
        push(raw_candidate(keys, &code, consumed));
        for (text, hit_code, score, user) in completions {
            push(make_candidate(text, hit_code, score, user, consumed));
        }
    } else if completions.is_empty() && !corrections.is_empty() {
        // Unambiguous typo (no exact hit and no prefix completions): put the
        // best correction first so Space autocorrects, with the raw spelling
        // right next to it in slot 2 so the user can always tap verbatim.
        for (text, hit_code, score, user) in corrections {
            push(make_candidate(text, hit_code, score, user, consumed));
        }
        push(raw_candidate(keys, &code, consumed));
    } else {
        // Still typing a valid prefix (`hel` -> `hello`, `help`): keep raw
        // first so intentional short words aren't hijacked on Space, with
        // completions immediately beside it for one-tap selection.
        push(raw_candidate(keys, &code, consumed));
        for (text, hit_code, score, user) in completions {
            push(make_candidate(text, hit_code, score, user, consumed));
        }
        for (text, hit_code, score, user) in corrections {
            push(make_candidate(text, hit_code, score, user, consumed));
        }
    }

    // Honour explicit choices the user previously picked for these exact keys.
    let mut ranked: Vec<(u32, Candidate)> = out
        .into_iter()
        .map(|c| {
            let w = learner
                .choice_weight(&code, &c.text)
                .max(learner.choice_weight(keys, &c.text));
            (w, c)
        })
        .collect();
    ranked.sort_by_key(|a| std::cmp::Reverse(a.0));
    let out = ranked.into_iter().map(|(_, c)| c).collect();

    Query {
        keys: keys.to_string(),
        segmentation: Segmentation::default(),
        preedit,
        candidates: out,
    }
}

fn normalize_code(keys: &str) -> String {
    keys.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn score_hit(hit: &Hit, text: &str, learner: &dyn Learner) -> f64 {
    let w = learner.weight(text).max(learner.weight(&hit.text));
    let bonus = WEIGHT_BONUS * (1.0 + f64::from(w.min(MAX_COUNTED_WEIGHT))).ln();
    hit.log_prob + bonus
}

fn make_candidate(text: String, code: String, score: f64, user: bool, consumed: usize) -> Candidate {
    Candidate {
        words: vec![(text.clone(), code)],
        text,
        score,
        source: if user {
            CandidateSource::User
        } else {
            CandidateSource::Dict
        },
        consumed,
    }
}

fn raw_candidate(keys: &str, code: &str, consumed: usize) -> Candidate {
    Candidate {
        text: keys.to_string(),
        score: -100.0,
        source: CandidateSource::Dict,
        words: vec![(keys.to_string(), code.to_string())],
        consumed,
    }
}

/// Applies the user's capitalisation intent to a dictionary word without
/// destroying canonical mixed-case dictionary words (like `GitHub`, `iPhone`).
fn apply_case(word: &str, typed: &str) -> String {
    let letters: Vec<char> = typed.chars().filter(|c| c.is_ascii_alphabetic()).collect();
    if letters.is_empty() {
        return word.to_string();
    }
    if letters.len() >= 2 && letters.iter().all(|c| c.is_ascii_uppercase()) {
        return word.to_ascii_uppercase();
    }
    if letters[0].is_ascii_uppercase() && letters[1..].iter().all(|c| c.is_ascii_lowercase()) {
        let mut chars = word.chars();
        if let Some(first) = chars.next() {
            let mut out = String::with_capacity(word.len());
            out.push(first.to_ascii_uppercase());
            out.push_str(chars.as_str());
            return out;
        }
    }
    word.to_string()
}

/// QWERTY adjacent keys for realistic touch-typing substitutions.
fn qwerty_neighbors(b: u8) -> &'static [u8] {
    match b {
        b'q' => b"wa",
        b'w' => b"qeas",
        b'e' => b"wrsd",
        b'r' => b"etdf",
        b't' => b"ryfg",
        b'y' => b"tugh",
        b'u' => b"yihj",
        b'i' => b"uojk",
        b'o' => b"ipkl",
        b'p' => b"ol",
        b'a' => b"qwsz",
        b's' => b"awedxz",
        b'd' => b"serfcx",
        b'f' => b"drtgvc",
        b'g' => b"ftyhbv",
        b'h' => b"gyujnb",
        b'j' => b"huikmn",
        b'k' => b"jiolm",
        b'l' => b"kop",
        b'z' => b"asx",
        b'x' => b"zsdc",
        b'c' => b"xdfv",
        b'v' => b"cfgb",
        b'b' => b"vghn",
        b'n' => b"bhjm",
        b'm' => b"njk",
        _ => b"",
    }
}

/// Finds up to [`MAX_CORRECTIONS`] exact ASCII dictionary hits at Damerau-Levenshtein
/// distance 1 from `code` (transposition, single deletion, QWERTY neighbor
/// substitution, or single insertion for short words).
fn spell_corrections(
    engine: &Engine,
    code: &str,
    typed: &str,
    learner: &dyn Learner,
) -> Vec<(String, String, f64, bool)> {
    let bytes = code.as_bytes();
    let n = bytes.len();
    let mut variants: HashSet<String> = HashSet::new();

    // 1. Adjacent transpositions (`teh` -> `the`).
    for i in 0..n.saturating_sub(1) {
        if bytes[i] != bytes[i + 1] {
            let mut v = bytes.to_vec();
            v.swap(i, i + 1);
            if let Ok(s) = String::from_utf8(v) {
                variants.insert(s);
            }
        }
    }
    // 2. Single deletion (`helllo` -> `hello`).
    if n >= 3 {
        for i in 0..n {
            let mut v = Vec::with_capacity(n - 1);
            v.extend_from_slice(&bytes[..i]);
            v.extend_from_slice(&bytes[i + 1..]);
            if let Ok(s) = String::from_utf8(v) {
                variants.insert(s);
            }
        }
    }
    // 3. QWERTY adjacent-key substitution (`yhe` -> `the`).
    for i in 0..n {
        for &nb in qwerty_neighbors(bytes[i]) {
            let mut v = bytes.to_vec();
            v[i] = nb;
            if let Ok(s) = String::from_utf8(v) {
                variants.insert(s);
            }
        }
    }
    // 4. Single insertion for short words (`helo` -> `hello`, `wrod` -> `word`).
    if n <= 6 {
        for i in 0..=n {
            for b in b'a'..=b'z' {
                let mut v = Vec::with_capacity(n + 1);
                v.extend_from_slice(&bytes[..i]);
                v.push(b);
                v.extend_from_slice(&bytes[i..]);
                if let Ok(s) = String::from_utf8(v) {
                    variants.insert(s);
                }
            }
        }
    }
    variants.remove(code);

    let dicts = engine.dicts();
    let mut best: Vec<(String, String, f64, bool)> = Vec::new();
    let mut seen_text: HashSet<String> = HashSet::new();
    for v in variants {
        for hit in dicts.lookup(&v) {
            if !hit.text.is_ascii() {
                continue;
            }
            let text = apply_case(&hit.text, typed);
            if seen_text.insert(text.clone()) {
                let score = score_hit(&hit, &text, learner);
                best.push((text, hit.code, score, hit.user));
            }
        }
    }
    best.sort_by(|a, b| b.2.total_cmp(&a.2));
    best.truncate(MAX_CORRECTIONS);
    best
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lattice::testutil::engine_files;
    use crate::learn::MemoryLearner;

    const EN: &[(&str, &str, u32)] = &[
        ("the", "the", 50000),
        ("hello", "hello", 9000),
        ("help", "help", 6000),
        ("world", "world", 8000),
        ("github", "GitHub", 4000),
        ("dont", "don't", 7000),
        ("im", "I'm", 7500),
        ("in", "in", 20000),
    ];

    #[test]
    fn completes_prefixes_and_preserves_casing() {
        let (_dir, eng) = engine_files(&[("en", EN)]);
        let learner = MemoryLearner::new();

        let q = query(&eng, "hel", &learner);
        let texts: Vec<&str> = q.candidates.iter().map(|c| c.text.as_str()).collect();
        assert_eq!(texts, vec!["hel", "hello", "help"]);

        let q = query(&eng, "Hel", &learner);
        let texts: Vec<&str> = q.candidates.iter().map(|c| c.text.as_str()).collect();
        assert_eq!(texts, vec!["Hel", "Hello", "Help"]);

        let q = query(&eng, "HEL", &learner);
        assert_eq!(q.candidates[1].text, "HELLO");

        let q = query(&eng, "github", &learner);
        assert_eq!(q.candidates[0].text, "GitHub");

        // Single-letter capital "I" title-cases completions ("In", not "IN")
        // and preserves contractions like "I'm".
        let q = query(&eng, "I", &learner);
        let texts: Vec<&str> = q.candidates.iter().map(|c| c.text.as_str()).collect();
        assert!(
            texts.contains(&"In"),
            "single capital I should title-case, not ALL-CAPS: {texts:?}"
        );
        assert!(!texts.contains(&"IN"), "single capital I must not all-caps: {texts:?}");

        let q = query(&eng, "Im", &learner);
        assert_eq!(q.candidates[0].text, "I'm");
    }

    #[test]
    fn corrects_transposition_and_missing_or_neighbor_letter() {
        let (_dir, eng) = engine_files(&[("en", EN)]);
        let learner = MemoryLearner::new();

        // Transposition: teh -> the
        let q = query(&eng, "teh", &learner);
        assert_eq!(q.candidates[0].text, "the");
        assert_eq!(q.candidates[1].text, "teh", "raw kept as fallback");

        // Missing letter: helo -> hello
        let q = query(&eng, "helo", &learner);
        assert_eq!(q.candidates[0].text, "hello");

        // QWERTY neighbor typo: yhe -> the
        let q = query(&eng, "yhe", &learner);
        assert_eq!(q.candidates[0].text, "the");
    }
}
