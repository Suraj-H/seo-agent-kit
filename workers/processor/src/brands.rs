//! Finds brands in an answer with fixed rules. Version: brand-rules-3.
use crate::providers::Source;

pub const RULES: &str = "brand-rules-3";

pub struct Brand {
    pub names: Vec<String>,
    pub not_this: Vec<String>,
    pub domains: Vec<String>,
}

#[derive(Debug, PartialEq)]
pub struct Presence {
    pub mentioned: bool,
    /// None means the rules cannot tell.
    pub recommended: Option<bool>,
    pub cited: bool,
    pub passage: Option<String>,
}

/// Stands for the brand's name in a sentence, so wording is judged only where it touches the brand.
const NAME: &str = "\u{1}";

/// `others` are the other tracked brands. A sentence that names one of them does not say which brand its opinion is about.
pub fn find(answer: &str, sources: &[Source], brand: &Brand, others: &[&Brand]) -> Presence {
    let mentioned = mentions(answer, brand);
    let parts: Vec<&str> =
        answer.split_inclusive(['\n', '!', '?', '\u{3002}']).flat_map(|part| part.split_inclusive(". ")).map(str::trim).filter(|s| !s.is_empty()).collect();
    let mut sentences: Vec<String> = parts.iter().filter(|s| mentions(s, brand)).map(ToString::to_string).collect();
    if mentioned && sentences.is_empty() {
        // The name itself contains a full stop, such as "Dr. Martens".
        sentences = parts.windows(2).map(|pair| pair.join(" ")).filter(|s| mentions(s, brand)).collect();
    }
    let judged: Vec<bool> = sentences.iter().filter(|s| !others.iter().any(|o| mentions(s, o))).filter_map(|s| opinion(s, brand)).collect();
    let recommended = match (judged.contains(&true), judged.contains(&false)) {
        (true, false) => Some(true),
        (false, true) => Some(false),
        _ => None,
    };
    let cited = sources.iter().filter(|s| s.cited).any(|s| {
        brand.domains.iter().any(|d| {
            let d = crate::providers::domain_of(d);
            s.domain == d || s.domain.ends_with(&format!(".{d}"))
        })
    });
    Presence {
        mentioned,
        recommended: if mentioned { recommended } else { Some(false) },
        cited,
        passage: sentences.first().map(|s| s.chars().take(500).collect()),
    }
}

/// Lower case, with one form for each apostrophe, hyphen and space.
fn plain(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' | '\u{02bc}' => '\'',
            '\u{2010}'..='\u{2013}' => '-',
            c if c.is_whitespace() => ' ',
            c => c,
        })
        .collect()
}

/// The text with every name of this brand replaced by NAME, after names that only look like it are removed.
fn marked(text: &str, brand: &Brand) -> String {
    let mut text = plain(text);
    for other in brand.not_this.iter().map(|o| plain(o.trim())).filter(|o| !o.is_empty()) {
        text = text.replace(&other, " ");
    }
    let mut names: Vec<String> = brand.names.iter().map(|n| plain(n.trim())).filter(|n| !n.is_empty()).collect();
    names.sort_by_key(|n| std::cmp::Reverse(n.len()));
    for name in names {
        let mut out = String::new();
        let mut from = 0;
        for at in word_starts(&text, &name) {
            out.push_str(&text[from..at]);
            out.push_str(NAME);
            from = at + name.len();
        }
        out.push_str(&text[from..]);
        text = out;
    }
    text
}

fn mentions(text: &str, brand: &Brand) -> bool {
    marked(text, brand).contains(NAME)
}

fn word_starts(text: &str, word: &str) -> Vec<usize> {
    let (first, last) = (word.chars().next(), word.chars().next_back());
    text.match_indices(word)
        .filter(|(at, _)| edge(text[..*at].chars().next_back(), first) && edge(text[at + word.len()..].chars().next(), last))
        .map(|(at, _)| at)
        .collect()
}

/// Whether a word can end between these characters. Scripts written without spaces, and a change of script, end one too.
fn edge(outside: Option<char>, inside: Option<char>) -> bool {
    let (Some(outside), Some(inside)) = (outside, inside) else { return true };
    let latin = |c: char| c < '\u{250}';
    let unspaced =
        |c: char| matches!(c, '\u{0e00}'..='\u{0eff}' | '\u{1780}'..='\u{17ff}' | '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{ac00}'..='\u{d7af}');
    !outside.is_alphanumeric() || latin(outside) != latin(inside) || unspaced(inside)
}

/// Only wording that touches the brand counts. Everything else is unknown, because a wrong "recommended" is worse than none.
fn opinion(sentence: &str, brand: &Brand) -> Option<bool> {
    let text = marked(sentence, brand);
    let words: Vec<&str> = text.split(|c: char| !(c.is_alphanumeric() || c == '\'' || c == '\u{1}')).filter(|w| !w.is_empty()).collect();
    let line = format!(" {} ", words.join(" "));
    let has = |phrases: &[&str]| phrases.iter().any(|p| line.contains(&format!(" {} ", p.replace('@', NAME))));
    // A second clause, a question or a comparison can turn the meaning around.
    if text.contains([';', '?', ':']) || has(&["over", "instead of", "rather than", "but", "if", "unless", "although", "though", "than"]) {
        return None;
    }
    let refusals = ["not", "never", "cannot", "can't", "don't", "doesn't", "won't", "wouldn't", "couldn't"];
    let refused = refusals.iter().any(|n| has(&[&format!("{n} recommend @"), &format!("{n} recommend the @")]));
    if refused || has(&["avoid @", "avoid the @", "@ is not recommended", "@ isn't recommended", "@ is not a good choice", "@ isn't a good choice"]) {
        return Some(false);
    }
    // "Avoid" alone is not here: "it helps you avoid injury" says nothing against the brand.
    let doubts = ["not", "never", "cannot", "no", "hard", "difficult", "used", "nobody", "few", "hesitate", "without"];
    if words.iter().any(|w| w.ends_with("n't") || doubts.contains(w)) {
        return None;
    }
    let kinds = ["good", "great", "strong", "solid", "excellent"];
    let praised = kinds.iter().any(|k| ["choice", "option"].iter().any(|n| has(&[&format!("@ is a {k} {n}"), &format!("@ is an {k} {n}")])));
    let named = has(&[
        "recommend @",
        "recommend the @",
        "recommend using @",
        "recommend trying @",
        "@ is recommended",
        "@ is highly recommended",
        "@ is the best choice",
        "@ is the best option",
        "best choice is @",
        "best option is @",
        "top pick is @",
        "@ is the top pick",
        "@ is my top pick",
        "@ is our top pick",
    ]);
    (praised || named).then_some(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn brand() -> Brand {
        Brand { names: vec!["Acme Run".into(), "Acme".into()], not_this: vec!["Acme Bank".into()], domains: vec!["www.acme.test".into()] }
    }
    fn source(domain: &str, cited: bool) -> Source {
        Source { url: format!("https://{domain}/"), title: None, domain: domain.into(), cited }
    }

    #[test]
    fn repeated_names_are_one_mention_and_a_namesake_is_none() {
        assert!(find("Acme is big. Acme Run is an app by Acme.", &[], &brand(), &[]).mentioned);
        assert!(!find("Acme Bank offers loans.", &[], &brand(), &[]).mentioned);
        assert!(!find("The acmes of style.", &[], &brand(), &[]).mentioned);
    }

    #[test]
    fn recommendation_is_unknown_without_clear_wording() {
        assert_eq!(find("Acme has a plan.", &[], &brand(), &[]).recommended, None);
        assert_eq!(find("I recommend Acme for beginners.", &[], &brand(), &[]).recommended, Some(true));
        assert_eq!(find("I would avoid Acme.", &[], &brand(), &[]).recommended, Some(false));
        assert_eq!(find("I recommend Acme. Others avoid Acme.", &[], &brand(), &[]).recommended, None);
        assert_eq!(find("I recommend Zed.", &[], &brand(), &[]).recommended, Some(false));
    }

    #[test]
    fn a_refusal_or_a_comparison_is_never_a_recommendation() {
        for text in ["I cannot recommend Acme.", "I don\u{2019}t recommend Acme.", "I would never recommend Acme.", "Acme is not recommended."] {
            assert_eq!(find(text, &[], &brand(), &[]).recommended, Some(false), "{text}");
        }
        for text in ["I recommend Zed over Acme.", "I recommend Zed instead of Acme.", "I do not think Acme is a good choice."] {
            assert_eq!(find(text, &[], &brand(), &[]).recommended, None, "{text}");
        }
        let zed = Brand { names: vec!["Zed".into()], not_this: vec![], domains: vec![] };
        assert_eq!(find("I recommend Zed; Acme is slower.", &[], &brand(), &[&zed]).recommended, None);
        assert_eq!(find("Zed is slower. I recommend Acme.", &[], &brand(), &[&zed]).recommended, Some(true));
    }

    #[test]
    fn wording_that_does_not_clearly_touch_the_brand_is_unknown() {
        let judge = |text: &str| find(text, &[], &brand(), &[]).recommended;
        assert_eq!(judge("I won't recommend Acme."), Some(false));
        assert_eq!(judge("I recommend Acme because it helps you avoid injury."), Some(true));
        for text in [
            "Acme is no longer recommended.",
            "It is hard to recommend Acme.",
            "The best choice is Nike; Acme is cheaper.",
            "Would I recommend Acme?",
            "Nike is a good choice and Acme is cheaper.",
        ] {
            assert_eq!(judge(text), None, "{text}");
        }
    }

    #[test]
    fn names_are_found_in_every_spelling_and_script() {
        let named = |name: &str, text: &str| {
            let found = find(text, &[], &Brand { names: vec![name.into()], not_this: vec![], domains: vec![] }, &[]);
            assert_eq!(found.mentioned, found.passage.is_some(), "{text}");
            found.mentioned
        };
        assert!(named("Domino's", "Order from Domino\u{2019}s today."));
        assert!(named("Coca-Cola", "Drink Coca\u{2011}Cola\u{a0}now."));
        assert!(named("Dr. Martens", "Good boots. Dr. Martens are one option."));
        assert!(named("Acme", "\u{6211}\u{63a8}\u{8350}Acme\u{8dd1}\u{6b65}"));
        assert!(named("Acme", "Acme\u{b294} \u{c88b}\u{b2e4}"));
        assert!(!named("Acme", "Acmeology is a word."));
    }

    #[test]
    fn only_cited_pages_on_the_brand_domain_count_as_citations() {
        assert!(find("x", &[source("blog.acme.test", true)], &brand(), &[]).cited);
        assert!(!find("x", &[source("acme.test", false)], &brand(), &[]).cited);
        assert!(!find("x", &[source("notacme.test", true)], &brand(), &[]).cited);
    }
}
