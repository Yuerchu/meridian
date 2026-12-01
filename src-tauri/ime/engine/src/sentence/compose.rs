//! From lattice to candidates: beam search for whole readings, then the list.
//!
//! The search walks key positions left to right keeping [`BEAM_WIDTH`] states
//! per position. A state is a path of chosen hits; extending it by one span
//! costs the hit's static log-probability blended with the personal n-gram
//! ([`crate::learn::UserNgram::blend`], with the two previous words as
//! context), plus a bonus for how often the person has committed the word,
//! minus [`WORD_COUNT_PENALTY`]. The penalty is what makes 你好 beat 你 + 好
//! when the character frequencies add up higher than the word's: a reading
//! with fewer words is a reading the dictionary vouches for more.
//!
//! The candidate list is then assembled in a fixed order — latin exact /
//! typed / completions when the keys are unpunctuated lowercase ASCII,
//! words covering the whole input, the best sentence readings, then words
//! for a prefix of the input — deduplicated by text, and finally anything
//! the person chose for exactly these keys before is moved to the front.
//! Latin goes first only when Chinese does not already hold the slot: no
//! Chinese word covers the whole input, and complete Chinese spans cover
//! fewer than all-but-one keys. `example` is six 简拼 slots (a sentence of
//! incomplete initials, not a word), so the English word leads; `nihao`
//! has 你好, and `nihaox` still has 你好 covering five of six keys, both of
//! which stay first. A syllable no dictionary knows simply has no span, so
//! an input can have no full-coverage candidate at all; the typed keys
//! themselves are offered as latin when they qualify and Chinese does not
//! hold the slot.
//!
//! A latin dictionary row that matches the whole key string is high
//! confidence: the preedit is those keys as one syllable (`penis`, not
//! `pe ni s`), and the 简拼 sentence / prefix readings are withheld. An
//! unknown spelling still segments, because it may be Chinese the
//! dictionaries have not seen as English.

use std::collections::{HashMap, HashSet};

use meridian_ime_dict::{DictSet, Hit, LookupLimits};
use meridian_ime_proto::{PreeditKind, PreeditSegment};

use crate::lattice::{Lattice, MAX_HITS_PER_INCOMPLETE_SPAN, MAX_HITS_PER_SPAN, SpanCache, build_lattice};
use crate::learn::{Context, Learner, SENTENCE_START};
use crate::query::{Candidate, CandidateSource, Engine, Query, QueryContext};
use crate::scheme::InputScheme;
use crate::sentence::ScoreRequest;

/// Subtracted from a reading's score for every word in it.
pub const WORD_COUNT_PENALTY: f64 = 2.0;
/// States kept per key position.
pub const BEAM_WIDTH: usize = 8;
/// Scale of the personal weight bonus: `WEIGHT_BONUS · ln(1 + min(weight, MAX_COUNTED_WEIGHT))`.
pub const WEIGHT_BONUS: f64 = 0.35;
/// Commits of one word past which the bonus stops growing.
pub const MAX_COUNTED_WEIGHT: u32 = 50;
/// Whole readings offered as sentence candidates.
pub const SENTENCE_READINGS: usize = 3;
/// How much of a reranker's opinion is mixed in.
pub const RERANK_MIX: f64 = 0.5;
/// Whole-input words the reranker is shown, best first: enough to reorder the
/// first page, few enough to stay one small batch.
pub const RERANK_WORDS: usize = 8;
/// Cap on the candidate list.
pub const MAX_CANDIDATES: usize = 200;
/// Completions from a latin prefix scan, after the exact row and the typed keys.
const LATIN_COMPLETIONS: usize = 8;
/// Added to a word of two or more characters that one of the person's memory
/// hints contains. Roughly what a word earns from being committed a dozen
/// times: enough to lift it over a near neighbour, not over a clearly more
/// likely one.
pub const CONTEXT_BONUS: f64 = 1.0;

/// Single characters are not boosted: nearly every hint contains some
/// character, so a single-character match says nothing.
fn context_bonus(text: &str, hints: &[String]) -> f64 {
    if text.chars().nth(1).is_some() && hints.iter().any(|h| h.contains(text)) {
        CONTEXT_BONUS
    } else {
        0.0
    }
}

/// One whole reading of the input.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Reading {
    pub score: f64,
    /// Σ of the raw `hit.log_prob` along the path, what a reranker replaces.
    pub static_sum: f64,
    /// `(text, code)` per word.
    pub words: Vec<(String, String)>,
}

impl Reading {
    fn text(&self) -> String {
        self.words.iter().map(|(t, _)| t.as_str()).collect()
    }
}

pub fn query(
    engine: &Engine,
    keys: &str,
    scheme: InputScheme,
    learner: &dyn Learner,
    cache: &mut SpanCache,
    context: &QueryContext<'_>,
) -> Query {
    if keys.is_empty() {
        return Query::default();
    }
    let parser = scheme.parser(engine.table());
    let dag = parser.build_dag(keys);
    let segmentation = parser.segment(keys);
    let lattice = build_lattice(&dag, engine.dicts(), engine.limits(), cache);
    let mut readings = search(&lattice, learner, WORD_COUNT_PENALTY);
    let mut full = full_words(&lattice, learner, context.hints);
    rerank(engine, scheme, keys, context, &mut readings, &mut full);
    let chinese_holds = chinese_holds_slot(&full, &lattice);
    // Only full-keyboard Pinyin supports mixed Latin lookup: Zhuyin and 注拼
    // lack a complete Latin alphabet (注拼 has no i/u keys) and single-letter
    // tokens there are Chinese initials/finals, never English words.
    let (candidates, has_exact) = if scheme == InputScheme::Pinyin {
        latin_prefix(keys)
            .map(|prefix| latin_group(prefix, lattice.len, engine.dicts(), engine.limits(), !chinese_holds))
            .unwrap_or((Vec::new(), false))
    } else {
        (Vec::new(), false)
    };
    let latin = LatinOffer {
        candidates,
        chinese_holds,
        confident: !chinese_holds && has_exact,
    };
    let preedit = if latin.confident {
        undivided_latin_preedit(keys)
    } else {
        parser.preedit(keys, &segmentation)
    };
    let candidates = assemble(keys, &lattice, &readings, &full, learner, context.hints, latin);
    Query {
        keys: keys.to_string(),
        segmentation,
        preedit,
        candidates,
    }
}

fn weight_bonus(learner: &dyn Learner, text: &str) -> f64 {
    WEIGHT_BONUS * (1.0 + f64::from(learner.weight(text).min(MAX_COUNTED_WEIGHT))).ln()
}

/// Beam search over the lattice. Returns the readings that reach the end of
/// the input, best first; empty when none does.
pub(crate) fn search(lattice: &Lattice, learner: &dyn Learner, penalty: f64) -> Vec<Reading> {
    let n = lattice.len;
    let mut beams: Vec<Vec<Reading>> = (0..=n).map(|_| Vec::new()).collect();
    beams[0].push(Reading {
        score: 0.0,
        static_sum: 0.0,
        words: Vec::new(),
    });
    for pos in 0..n {
        prune(&mut beams[pos]);
        let states = std::mem::take(&mut beams[pos]);
        if states.is_empty() {
            continue;
        }
        for span in &lattice.spans[pos] {
            let cap = if span.incomplete() {
                MAX_HITS_PER_INCOMPLETE_SPAN
            } else {
                MAX_HITS_PER_SPAN
            };
            for hit in span.hits.iter().take(cap) {
                let bonus = weight_bonus(learner, &hit.text);
                for state in &states {
                    let (prev2, prev) = context_of(&state.words);
                    let step =
                        learner.ngram().blend(Context::of(prev2, prev), &hit.text, hit.log_prob) + bonus - penalty;
                    let mut words = state.words.clone();
                    words.push((hit.text.clone(), hit.code.clone()));
                    beams[span.end].push(Reading {
                        score: state.score + step,
                        static_sum: state.static_sum + hit.log_prob,
                        words,
                    });
                }
            }
        }
    }
    prune(&mut beams[n]);
    beams.pop().unwrap_or_default()
}

/// The n-gram context after `words`: the last word (or the sentence start)
/// and the one before it.
fn context_of(words: &[(String, String)]) -> (Option<&str>, &str) {
    match words {
        [] => (None, SENTENCE_START),
        [(last, _)] => (Some(SENTENCE_START), last),
        [.., (prev, _), (last, _)] => (Some(prev.as_str()), last),
    }
}

/// Best first, one state per (last word, previous word), at most `BEAM_WIDTH`.
fn prune(states: &mut Vec<Reading>) {
    states.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    let mut seen: HashSet<(&str, &str)> = HashSet::new();
    let mut keep = Vec::with_capacity(BEAM_WIDTH.min(states.len()));
    for (i, s) in states.iter().enumerate() {
        let (prev2, prev) = context_of(&s.words);
        if seen.insert((prev, prev2.unwrap_or(""))) {
            keep.push(i);
            if keep.len() == BEAM_WIDTH {
                break;
            }
        }
    }
    let mut i = 0;
    states.retain(|_| {
        let kept = keep.contains(&i);
        i += 1;
        kept
    });
}

/// A word covering the whole input, with the score the list ranks it by and
/// the static part of it a reranker replaces.
#[derive(Debug, Clone)]
pub(crate) struct FullWord<'l> {
    pub score: f64,
    pub static_score: f64,
    pub hit: &'l Hit,
}

/// Words covering the whole input, best first.
fn full_words<'l>(lattice: &'l Lattice, learner: &dyn Learner, hints: &[String]) -> Vec<FullWord<'l>> {
    let mut full: Vec<FullWord<'l>> = lattice
        .full_spans()
        .flat_map(|span| {
            span.hits.iter().map(|h| FullWord {
                score: h.log_prob + weight_bonus(learner, &h.text) + context_bonus(&h.text, hints),
                static_score: h.log_prob,
                hit: h,
            })
        })
        .collect();
    full.sort_by(|a, b| by_score_desc(a.score, b.score));
    full
}

/// Mixes the engine's scorer into the readings and into the best
/// whole-input words, in one call, when it answers. The words matter as much
/// as the sentences: for a single syllable they are the whole first page
/// (你 尼 泥), and the beam never produces a reading to reorder them by.
fn rerank(
    engine: &Engine,
    scheme: InputScheme,
    keys: &str,
    context: &QueryContext<'_>,
    readings: &mut [Reading],
    full: &mut [FullWord<'_>],
) {
    let mut texts: Vec<String> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut add = |text: String| {
        if !index.contains_key(&text) {
            index.insert(text.clone(), texts.len());
            texts.push(text);
        }
    };
    for r in readings.iter() {
        add(r.text());
    }
    for w in full.iter().take(RERANK_WORDS) {
        add(w.hit.text.clone());
    }
    if texts.is_empty() {
        return;
    }
    let borrowed: Vec<&str> = texts.iter().map(String::as_str).collect();
    let scores = engine.scorer().score(&ScoreRequest {
        scheme,
        keys,
        left: context.left,
        right: context.right,
        hints: context.hints,
        texts: &borrowed,
    });
    if scores.len() != texts.len() {
        return;
    }
    for r in readings.iter_mut() {
        r.score += RERANK_MIX * (scores[index[&r.text()]] - r.static_sum);
    }
    for w in full.iter_mut().take(RERANK_WORDS) {
        w.score += RERANK_MIX * (scores[index[&w.hit.text]] - w.static_score);
    }
    readings.sort_by(|a, b| by_score_desc(a.score, b.score));
    full.sort_by(|a, b| by_score_desc(a.score, b.score));
}

fn word_candidate(hit: &Hit, score: f64, consumed: usize) -> Candidate {
    Candidate {
        text: hit.text.clone(),
        score,
        source: if hit.user {
            CandidateSource::User
        } else {
            CandidateSource::Dict
        },
        words: vec![(hit.text.clone(), hit.code.clone())],
        consumed,
    }
}

fn push_unique(out: &mut Vec<Candidate>, seen: &mut HashSet<String>, candidate: Candidate) {
    if seen.insert(candidate.text.clone()) {
        out.push(candidate);
    }
}

fn by_score_desc(a: f64, b: f64) -> std::cmp::Ordering {
    b.partial_cmp(&a).unwrap_or(std::cmp::Ordering::Equal)
}

/// How far a path of *complete* Chinese spans reaches from the start.
/// Incomplete spans are 简拼 / a trailing initial (`x` of `nihaox`) and do
/// not count: those are what made `example` look like 恶心啊没跑了.
fn furthest_chinese_complete(lattice: &Lattice) -> usize {
    let n = lattice.len;
    let mut reach = vec![false; n + 1];
    reach[0] = true;
    for start in 0..n {
        if !reach[start] {
            continue;
        }
        for span in &lattice.spans[start] {
            if span.incomplete() {
                continue;
            }
            if span.hits.iter().any(|h| !h.text.is_ascii()) {
                reach[span.end] = true;
            }
        }
    }
    (0..=n).rev().find(|&i| reach[i]).unwrap_or(0)
}

/// Chinese keeps the first slot: a word covers the whole input, or complete
/// Chinese spans cover all but at most one leftover key (`nihaox` → 你好).
/// `example`'s complete cover is the one-key 恶, so latin leads.
fn chinese_holds_slot(full: &[FullWord<'_>], lattice: &Lattice) -> bool {
    if full.iter().any(|w| !w.hit.text.is_ascii()) {
        return true;
    }
    let covered = furthest_chinese_complete(lattice);
    covered >= 2 && covered + 1 >= lattice.len
}

/// Unpunctuated lowercase ASCII of two or more letters: a latin word the
/// person may be typing. An apostrophe is a pinyin syllable boundary
/// (`xi'an` is 西安), and a single letter stays the Chinese syllable (`e` → 恶).
fn latin_prefix(keys: &str) -> Option<&str> {
    if keys.len() < 2 {
        return None;
    }
    if !keys.bytes().all(|b| b.is_ascii_lowercase()) {
        return None;
    }
    if keys.contains('\'') {
        return None;
    }
    Some(keys)
}

fn latin_group(
    prefix: &str,
    consumed: usize,
    dicts: &DictSet,
    limits: &LookupLimits,
    include_raw: bool,
) -> (Vec<Candidate>, bool) {
    let hits = dicts.lookup_latin(prefix, limits);
    let mut exact = Vec::new();
    let mut completions = Vec::new();
    for hit in hits {
        if hit.code == prefix {
            exact.push(hit);
        } else {
            completions.push(hit);
        }
    }
    completions.truncate(LATIN_COMPLETIONS);
    let has_exact = !exact.is_empty();
    let mut out = Vec::new();
    for hit in &exact {
        out.push(word_candidate(hit, hit.log_prob, consumed));
    }
    if include_raw && !has_exact {
        out.push(Candidate {
            text: prefix.to_string(),
            score: 0.0,
            source: CandidateSource::Dict,
            words: vec![(prefix.to_string(), prefix.to_string())],
            consumed,
        });
    }
    for hit in &completions {
        out.push(word_candidate(hit, hit.log_prob, consumed));
    }
    (out, has_exact)
}

/// One undivided syllable: a known English word is not pinyin.
fn undivided_latin_preedit(keys: &str) -> Vec<PreeditSegment> {
    vec![PreeditSegment {
        text: keys.to_string(),
        kind: PreeditKind::Syllable,
    }]
}

/// Latin candidates plus the two ranking flags `assemble` needs.
struct LatinOffer {
    candidates: Vec<Candidate>,
    /// Chinese already occupies the first slot.
    chinese_holds: bool,
    /// Exact latin dict match covering the whole input: skip 分词.
    confident: bool,
}

fn assemble(
    keys: &str,
    lattice: &Lattice,
    readings: &[Reading],
    full: &[FullWord<'_>],
    learner: &dyn Learner,
    hints: &[String],
    latin: LatinOffer,
) -> Vec<Candidate> {
    let len = lattice.len;
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    // a. Latin first when Chinese does not already hold the slot, so
    //    `example` beats the 简拼 sentence 恶心啊没跑了. When it does
    //    (`nihao` → 你好, `nihaox` → 你好, `nihaoma` → 你好吗), latin
    //    follows those words.
    if !latin.chinese_holds {
        for c in latin.candidates {
            push_unique(&mut out, &mut seen, c);
        }
        for w in full {
            push_unique(&mut out, &mut seen, word_candidate(w.hit, w.score, len));
        }
    } else {
        for w in full {
            push_unique(&mut out, &mut seen, word_candidate(w.hit, w.score, len));
        }
        for c in latin.candidates {
            push_unique(&mut out, &mut seen, c);
        }
    }

    // A known English word is not pinyin: skip the 简拼 sentences and the
    // prefix characters those syllables would offer (`pe ni s` → 配额你是).
    if !latin.confident {
        // c. Sentence readings; a one-word reading is that word, already above.
        for r in readings.iter().filter(|r| r.words.len() >= 2).take(SENTENCE_READINGS) {
            let candidate = Candidate {
                text: r.text(),
                score: r.score,
                source: CandidateSource::Sentence,
                words: r.words.clone(),
                consumed: len,
            };
            push_unique(&mut out, &mut seen, candidate);
        }

        // d. Words for a prefix of the input, longest first.
        let mut prefix: Vec<(usize, f64, &Hit)> = lattice
            .prefix_spans()
            .flat_map(|span| {
                span.hits.iter().map(move |h| {
                    (
                        span.end,
                        h.log_prob + weight_bonus(learner, &h.text) + context_bonus(&h.text, hints),
                        h,
                    )
                })
            })
            .collect();
        prefix.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| by_score_desc(a.1, b.1)));
        for (end, score, hit) in prefix {
            push_unique(&mut out, &mut seen, word_candidate(hit, score, end));
        }
    }

    // e. What the person chose for exactly these keys goes first.
    let mut ranked: Vec<(u32, Candidate)> = out
        .into_iter()
        .map(|c| (learner.choice_weight(keys, &c.text), c))
        .collect();
    ranked.sort_by_key(|a| std::cmp::Reverse(a.0));
    ranked.truncate(MAX_CANDIDATES);
    ranked.into_iter().map(|(_, c)| c).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lattice::testutil::{NIHAO_ROWS, engine, engine_files};
    use crate::learn::{MemoryLearner, UserNgram};
    use crate::scheme::{PinyinScheme, SchemeParser};
    use meridian_ime_dict::UserWord;
    use std::collections::HashMap;

    /// 恶/心/啊/没/跑/了 so `example` as 简拼 is a sentence, not a full word.
    const JIANPIN_ROWS: &[(&str, &str, u32)] = &[
        ("e", "恶", 500),
        ("xin", "心", 400),
        ("a", "啊", 300),
        ("mei", "没", 200),
        ("pao", "跑", 150),
        ("le", "了", 600),
        ("xi an", "西安", 800),
        ("can", "惨", 700),
        ("ni", "你", 800),
        ("shi", "是", 700),
        ("shi", "使", 80),
        ("pei", "配", 100),
        ("piao", "票", 60),
        ("ke", "客", 50),
    ];

    const LATIN_ROWS: &[(&str, &str, u32)] = &[
        ("example", "example", 10),
        ("exam", "exam", 8),
        ("examples", "examples", 5),
        ("github", "GitHub", 3),
        ("hello", "hello", 20),
        ("penis", "penis", 4),
        ("can", "can", 1),
        ("canada", "Canada", 1),
    ];

    fn texts(q: &Query) -> Vec<&str> {
        q.candidates.iter().map(|c| c.text.as_str()).collect()
    }

    fn ask(engine: &Engine, keys: &str, learner: &dyn Learner) -> Query {
        engine.query(keys, InputScheme::Pinyin, learner, &mut SpanCache::new())
    }

    #[test]
    fn picks_common_words_over_characters() {
        let (_dir, engine) = engine(NIHAO_ROWS);
        let q = ask(&engine, "nihao", &MemoryLearner::new());
        assert_eq!(texts(&q)[0], "你好");
        assert_eq!(q.candidates[0].source, CandidateSource::Dict);
        assert_eq!(q.candidates[0].consumed, 5);
        assert_eq!(q.candidates[0].words, vec![("你好".to_string(), "ni hao".to_string())]);
        // The prefix word follows, consuming only its own keys.
        let ni = q
            .candidates
            .iter()
            .find(|c| c.text == "你")
            .expect("你 offered as a prefix");
        assert_eq!(ni.consumed, 2);
        assert_eq!(q.preedit.iter().map(|s| s.text.as_str()).collect::<String>(), "ni hao");
    }

    /// Found on the device: the span cache cut every span to the beam's six,
    /// and the list is built from the same spans, so 翔 — tenth under xiang
    /// in rime-ice — could only be typed as 飞翔 with 飞 deleted.
    #[test]
    fn every_character_of_a_syllable_is_offered_not_only_the_beams_few() {
        let chars = ["想", "向", "相", "像", "象", "响", "香", "乡", "享", "翔"];
        let rows: Vec<(&str, &str, u32)> = chars
            .iter()
            .enumerate()
            .map(|(i, c)| ("xiang", *c, 1000 - i as u32 * 10))
            .collect();
        let (_dir, engine) = engine(&rows);
        let q = ask(&engine, "xiang", &MemoryLearner::new());
        let offered = texts(&q);
        for c in chars {
            assert!(offered.contains(&c), "{c} missing from {offered:?}");
        }
        assert!(
            chars.len() > MAX_HITS_PER_SPAN,
            "the case has to go past the beam's bound"
        );
    }

    /// Mutation note: with `WORD_COUNT_PENALTY = 0` the three-character
    /// reading wins on raw frequency, so the second half of this test is the
    /// mutant's failure — the same search with the penalty removed.
    #[test]
    fn word_count_penalty_prefers_fewer_words() {
        let rows = &[
            ("ni hao", "你好", 1000),
            ("ni", "你", 5000),
            ("hao", "号", 5000),
            ("ma", "吗", 5000),
        ];
        let (_dir, engine) = engine(rows);
        let learner = MemoryLearner::new();
        let q = ask(&engine, "nihaoma", &learner);
        assert_eq!(texts(&q)[0], "你好吗", "{:?}", texts(&q));
        assert_eq!(q.candidates[0].source, CandidateSource::Sentence);
        assert!(texts(&q).contains(&"你号吗"));

        let dag = PinyinScheme::new(engine.table()).build_dag("nihaoma");
        let lattice = build_lattice(&dag, engine.dicts(), engine.limits(), &mut SpanCache::new());
        let with = search(&lattice, &learner, WORD_COUNT_PENALTY);
        assert_eq!(with[0].text(), "你好吗");
        let without = search(&lattice, &learner, 0.0);
        assert_eq!(
            without[0].text(),
            "你号吗",
            "without the penalty the characters add up higher"
        );
    }

    #[test]
    fn personal_bigram_flips_near_tie() {
        let rows = &[("wo", "我", 5000), ("xiang", "想", 1000), ("xiang", "相", 1001)];
        let (_dir, engine) = engine(rows);
        let mut learner = MemoryLearner::new();
        let q = ask(&engine, "woxiang", &learner);
        assert_eq!(texts(&q)[0], "我相", "the static tie-break, before any history");
        for _ in 0..4 {
            learner.record_transition(Context::after("我"), "想", 1);
        }
        let q = ask(&engine, "woxiang", &learner);
        assert_eq!(texts(&q)[0], "我想");
        assert_eq!(q.candidates[0].words.len(), 2);
    }

    /// A learner with a choice table; the placeholder `MemoryLearner` has none.
    struct Choosy {
        inner: MemoryLearner,
        choices: HashMap<(String, String), u32>,
    }

    impl Learner for Choosy {
        fn record(&mut self, text: &str) {
            self.inner.record(text)
        }
        fn weight(&self, text: &str) -> u32 {
            self.inner.weight(text)
        }
        fn unrecord(&mut self, text: &str) {
            self.inner.unrecord(text)
        }
        fn record_choice(&mut self, keys: &str, text: &str) {
            *self.choices.entry((keys.into(), text.into())).or_default() += 1;
        }
        fn choice_weight(&self, keys: &str, text: &str) -> u32 {
            self.choices.get(&(keys.into(), text.into())).copied().unwrap_or(0)
        }
        fn unrecord_choice(&mut self, keys: &str, text: &str) {
            self.choices.remove(&(keys.into(), text.into()));
        }
        fn record_transition(&mut self, ctx: Context<'_>, word: &str, times: u32) {
            self.inner.record_transition(ctx, word, times)
        }
        fn unrecord_transition(&mut self, ctx: Context<'_>, word: &str, times: u32) {
            self.inner.unrecord_transition(ctx, word, times)
        }
        fn learn_word(&mut self, text: &str, code: &str) {
            self.inner.learn_word(text, code)
        }
        fn forget_word(&mut self, text: &str, code: &str) {
            self.inner.forget_word(text, code)
        }
        fn user_words(&self) -> Vec<UserWord> {
            self.inner.user_words()
        }
        fn user_words_generation(&self) -> u64 {
            self.inner.user_words_generation()
        }
        fn ngram(&self) -> &UserNgram {
            self.inner.ngram()
        }
        fn erase(&mut self, text: &str) {
            self.inner.erase(text)
        }
        fn erase_all(&mut self) {
            self.inner.erase_all()
        }
        fn flush(&mut self) {
            self.inner.flush()
        }
    }

    #[test]
    fn choice_promotes_previous_selection() {
        let (_dir, engine) = engine(NIHAO_ROWS);
        let mut learner = Choosy {
            inner: MemoryLearner::new(),
            choices: HashMap::new(),
        };
        let q = ask(&engine, "nh", &learner);
        assert_eq!(&texts(&q)[..2], ["你好", "你很"]);
        learner.record_choice("nh", "你很");
        let q = ask(&engine, "nh", &learner);
        assert_eq!(&texts(&q)[..2], ["你很", "你好"]);
        // Another key string is not affected.
        let q = ask(&engine, "nihao", &learner);
        assert_eq!(texts(&q)[0], "你好");
    }

    #[test]
    fn prefix_candidates_when_end_unreachable() {
        let (_dir, engine) = engine(NIHAO_ROWS);
        for keys in ["nihaox", "nihao1"] {
            let q = ask(&engine, keys, &MemoryLearner::new());
            let first = &q.candidates[0];
            assert_eq!(first.text, "你好", "{keys}: {:?}", texts(&q));
            assert_eq!(first.consumed, 5);
        }
        let q = ask(&engine, "nihao1", &MemoryLearner::new());
        assert!(q.segmentation.is_empty());
        assert_eq!(q.preedit.len(), 1);
        assert_eq!(q.preedit[0].text, "nihao1");
        let q = ask(&engine, "hello", &MemoryLearner::new());
        assert_eq!(q.candidates[0].text, "hello", "{:?}", texts(&q));
        assert_eq!(q.candidates[0].consumed, 5, "typed latin consumes the whole input");
        assert!(
            q.preedit.iter().any(|s| s.kind == PreeditKind::Separator),
            "an unknown spelling is still 分词: {:?}",
            q.preedit
        );
        assert!(ask(&engine, "", &MemoryLearner::new()).candidates.is_empty());
    }

    /// Found on the device: `penis` led, but the preedit was still `pe ni s`
    /// and the bar still offered 配额你是. A dictionary exact match covering
    /// the whole input is not pinyin.
    #[test]
    fn a_known_english_word_is_not_segmented_as_pinyin() {
        let (_dir, engine) = engine_files(&[("cn", JIANPIN_ROWS), ("en", LATIN_ROWS)]);
        let learner = MemoryLearner::new();
        for keys in ["example", "penis", "hello", "exam", "github"] {
            let q = ask(&engine, keys, &learner);
            assert!(
                q.candidates[0].text.eq_ignore_ascii_case(keys),
                "{keys}: {:?}",
                texts(&q)
            );
            assert_eq!(q.preedit.len(), 1, "{keys}: {:?}", q.preedit);
            assert_eq!(q.preedit[0].text, keys, "{keys}");
            assert_eq!(q.preedit[0].kind, PreeditKind::Syllable, "{keys}");
            assert!(
                texts(&q).iter().all(|t| t.is_ascii()),
                "{keys} still has Chinese 分词 readings: {:?}",
                texts(&q)
            );
        }
    }

    #[test]
    fn a_full_chinese_word_still_leads_nihao() {
        let (_dir, engine) = engine_files(&[("cn", NIHAO_ROWS), ("en", LATIN_ROWS)]);
        let q = ask(&engine, "nihao", &MemoryLearner::new());
        assert_eq!(texts(&q)[0], "你好", "{:?}", texts(&q));
        assert!(
            !texts(&q).contains(&"nihao"),
            "raw pinyin is not offered after a Chinese word: {:?}",
            texts(&q)
        );
    }

    #[test]
    fn latin_completions_need_a_latin_file() {
        let (_dir, engine) = engine_files(&[("cn", JIANPIN_ROWS), ("en", LATIN_ROWS)]);
        let q = ask(&engine, "exam", &MemoryLearner::new());
        let offered = texts(&q);
        assert_eq!(offered[0], "exam", "{offered:?}");
        assert_eq!(q.preedit[0].text, "exam");
        assert!(offered.contains(&"example"), "completion missing: {offered:?}");
        let q = ask(&engine, "github", &MemoryLearner::new());
        assert_eq!(q.candidates[0].text, "GitHub", "{:?}", texts(&q));
        assert!(
            texts(&q).iter().filter(|t| t.eq_ignore_ascii_case("github")).count() == 1,
            "exact GitHub is not duplicated as github: {:?}",
            texts(&q)
        );
    }

    #[test]
    fn can_keeps_the_chinese_word_then_latin() {
        let (_dir, engine) = engine_files(&[("cn", JIANPIN_ROWS), ("en", LATIN_ROWS)]);
        let q = ask(&engine, "can", &MemoryLearner::new());
        let offered = texts(&q);
        assert_eq!(offered[0], "惨", "{offered:?}");
        assert!(offered.contains(&"can"), "{offered:?}");
        assert!(offered.contains(&"Canada"), "{offered:?}");
    }

    #[test]
    fn apostrophe_is_not_raw_latin() {
        let (_dir, engine) = engine_files(&[("cn", JIANPIN_ROWS), ("en", LATIN_ROWS)]);
        let q = ask(&engine, "xi'an", &MemoryLearner::new());
        assert_eq!(texts(&q)[0], "西安", "{:?}", texts(&q));
        assert!(
            !texts(&q)
                .iter()
                .any(|t| t.contains('\'') || *t == "xian" || *t == "xi'an"),
            "apostrophe keys are 西安, not typed latin: {:?}",
            texts(&q)
        );
    }

    #[test]
    fn sentence_candidates_have_words() {
        let (_dir, engine) = engine(NIHAO_ROWS);
        let q = ask(&engine, "nihaozhongguo", &MemoryLearner::new());
        let sentence = &q.candidates[0];
        assert_eq!(sentence.text, "你好中国");
        assert_eq!(sentence.source, CandidateSource::Sentence);
        assert_eq!(sentence.consumed, 13);
        assert_eq!(
            sentence.words,
            vec![
                ("你好".to_string(), "ni hao".to_string()),
                ("中国".to_string(), "zhong guo".to_string())
            ]
        );
        assert_eq!(sentence.code(), "ni hao zhong guo");
    }

    /// Answers with the dictionary's own number except for one text, which it
    /// prefers by `boost`; records what it was asked.
    struct Prefer {
        text: &'static str,
        boost: f64,
        asked: std::sync::Mutex<Vec<(String, String, Vec<String>)>>,
    }

    impl Prefer {
        fn new(text: &'static str, boost: f64) -> Self {
            Self {
                text,
                boost,
                asked: Default::default(),
            }
        }
    }

    impl crate::sentence::SentenceScorer for Prefer {
        fn score(&self, req: &ScoreRequest<'_>) -> Vec<f64> {
            self.asked.lock().unwrap().push((
                req.left.to_string(),
                req.keys.to_string(),
                req.texts.iter().map(|t| t.to_string()).collect(),
            ));
            req.texts
                .iter()
                .map(|t| if *t == self.text { self.boost } else { -self.boost })
                .collect()
        }
    }

    #[test]
    fn a_scorer_reorders_single_words() {
        let rows = &[("ni", "你", 9000), ("ni", "泥", 400), ("ni", "尼", 500)];
        let (_dir, engine) = engine(rows);
        assert_eq!(texts(&ask(&engine, "ni", &MemoryLearner::new()))[0], "你");
        let engine = engine.with_scorer(Box::new(Prefer::new("泥", 20.0)));
        let q = ask(&engine, "ni", &MemoryLearner::new());
        assert_eq!(texts(&q)[0], "泥", "{:?}", texts(&q));
    }

    #[test]
    fn the_scorer_is_told_the_context_and_the_keys() {
        let (_dir, engine) = engine(NIHAO_ROWS);
        let scorer = std::sync::Arc::new(Prefer::new("你好", 1.0));
        struct Shared(std::sync::Arc<Prefer>);
        impl crate::sentence::SentenceScorer for Shared {
            fn score(&self, req: &ScoreRequest<'_>) -> Vec<f64> {
                self.0.score(req)
            }
        }
        let engine = engine.with_scorer(Box::new(Shared(scorer.clone())));
        let context = QueryContext {
            left: "我说",
            right: "。",
            hints: &[],
        };
        engine.query_with(
            "nihao",
            InputScheme::Pinyin,
            &MemoryLearner::new(),
            &mut SpanCache::new(),
            &context,
        );
        let asked = scorer.asked.lock().unwrap();
        assert_eq!(asked.len(), 1, "one call per query");
        let (left, keys, texts) = &asked[0];
        assert_eq!((left.as_str(), keys.as_str()), ("我说", "nihao"));
        assert!(texts.contains(&"你好".to_string()));
        let unique: HashSet<&String> = texts.iter().collect();
        assert_eq!(unique.len(), texts.len(), "each text is asked about once");
    }

    #[test]
    fn a_scorer_that_does_not_answer_changes_nothing() {
        struct Wrong;
        impl crate::sentence::SentenceScorer for Wrong {
            fn score(&self, _req: &ScoreRequest<'_>) -> Vec<f64> {
                vec![100.0]
            }
        }
        let (_dir, plain) = engine(NIHAO_ROWS);
        let (_dir2, wrong) = engine(NIHAO_ROWS);
        let wrong = wrong.with_scorer(Box::new(Wrong));
        let learner = MemoryLearner::new();
        assert_eq!(
            texts(&ask(&plain, "nihao", &learner)),
            texts(&ask(&wrong, "nihao", &learner))
        );
    }

    #[test]
    fn a_memory_hint_lifts_a_word_it_contains() {
        let rows = &[
            ("xiang cai", "想猜", 200),
            ("xiang cai", "香菜", 100),
            ("xiang", "想", 200),
            ("xiang", "香", 100),
        ];
        let (_dir, engine) = engine(rows);
        let learner = MemoryLearner::new();
        let hints = vec!["我不吃香菜".to_string()];
        let with = |keys: &str| {
            let ctx = QueryContext {
                left: "",
                right: "",
                hints: &hints,
            };
            engine.query_with(keys, InputScheme::Pinyin, &learner, &mut SpanCache::new(), &ctx)
        };
        assert_eq!(texts(&ask(&engine, "xiangcai", &learner))[0], "想猜");
        assert_eq!(texts(&with("xiangcai"))[0], "香菜");
        // One character is in nearly every hint; it earns nothing.
        assert_eq!(texts(&with("xiang"))[0], "想");
    }

    #[test]
    fn zhuyin_query_matches_pinyin_query() {
        let (_dir, engine) = engine(NIHAO_ROWS);
        let learner = MemoryLearner::new();
        let zhuyin = engine.query("su3cl3", InputScheme::Zhuyin, &learner, &mut SpanCache::new());
        let pinyin = ask(&engine, "nihao", &learner);
        assert_eq!(texts(&zhuyin)[0], "你好");
        // Pinyin also reads `nih` + `ao` (你很 for a prefix); the tones make
        // zhuyin unambiguous, so compare what covers the whole input.
        let full = |q: &Query| -> Vec<String> {
            q.candidates
                .iter()
                .filter(|c| c.consumed == q.keys.chars().count())
                .map(|c| c.text.clone())
                .collect()
        };
        assert_eq!(full(&zhuyin), full(&pinyin));
        assert_eq!(
            zhuyin.preedit.iter().map(|s| s.text.as_str()).collect::<String>(),
            "ㄋㄧˇ ㄏㄠˇ"
        );
        assert_eq!(zhuyin.candidates[0].consumed, 6);
    }

    #[test]
    fn grid_and_zhuyin_do_not_pull_latin_completions() {
        let (_dir, engine) = engine_files(&[("cn", NIHAO_ROWS), ("en", LATIN_ROWS)]);
        let learner = MemoryLearner::new();
        // `can` in Grid is `c` + `a` + `n` (which are valid grid keys), never English `can` / `Canada`.
        let grid = engine.query("can", InputScheme::Grid, &learner, &mut SpanCache::new());
        assert!(
            !texts(&grid).contains(&"Canada") && !texts(&grid).contains(&"can"),
            "grid scheme must not mix in Latin completions: {:?}",
            texts(&grid)
        );
    }

    #[test]
    fn grid_tone_filters_toned_mdict_candidates() {
        let dir = tempfile::tempdir().unwrap();
        let table = meridian_ime_dict::SyllableTable::new();
        let mut w = meridian_ime_dict::DictWriter::new();
        // `dun` with higher frequency for tone 4 (顿) than tone 1 (蹲).
        w.add_toned("dun", "顿", meridian_ime_dict::format::pack_tones(&[4]), 9000);
        w.add_toned("dun", "蹲", meridian_ime_dict::format::pack_tones(&[1]), 500);
        let path = dir.path().join("toned.mdict");
        let meta = meridian_ime_dict::format::Metadata {
            name: "toned".into(),
            kind: meridian_ime_dict::format::DictKind::Chinese,
            toned: true,
            ..Default::default()
        };
        w.write(&path, &meta, &table).unwrap();
        let mut set = meridian_ime_dict::DictSet::new();
        set.add_file(meridian_ime_dict::DictFile::open(&path).unwrap());
        let engine = Engine::new(std::sync::Arc::new(set));
        let learner = MemoryLearner::new();

        // In Grid: `d` + `w` (u) + `e` + `-n` (\u{E00C}) or `d` + `w` + `ng` (\u{E005}) = dun,
        // and `\u{02C9}` (ˉ) = tone 1.
        let untoned = engine.query("dw\u{E005}", InputScheme::Grid, &learner, &mut SpanCache::new());
        assert_eq!(texts(&untoned)[0], "顿", "without tone, higher-freq 顿 leads");

        fn full_texts(q: &Query) -> Vec<&str> {
            let n = q.keys.chars().count();
            q.candidates
                .iter()
                .filter(|c| c.consumed == n)
                .map(|c| c.text.as_str())
                .collect()
        }

        let tone1_pinyin_habit = engine.query("dw\u{E005}\u{02C9}", InputScheme::Grid, &learner, &mut SpanCache::new());
        assert_eq!(texts(&tone1_pinyin_habit)[0], "蹲");
        assert_eq!(
            full_texts(&tone1_pinyin_habit),
            vec!["蹲"],
            "explicit tone 1 filters out tone 4 顿 from full-length candidates: {:?}",
            tone1_pinyin_habit.candidates
        );

        let tone1_zhuyin_habit = engine.query(
            "dwe\u{E00C}\u{02C9}",
            InputScheme::Grid,
            &learner,
            &mut SpanCache::new(),
        );
        assert_eq!(texts(&tone1_zhuyin_habit)[0], "蹲");
        assert_eq!(
            full_texts(&tone1_zhuyin_habit),
            vec!["蹲"],
            "zhuyin-habit d w e -n ˉ filters out tone 4 顿 from full-length candidates: {:?}",
            tone1_zhuyin_habit.candidates
        );
    }
}
