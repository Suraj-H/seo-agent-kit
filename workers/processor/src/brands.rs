//! Finds brands in an answer with fixed rules. Version: brand-rules-2.
use crate::providers::Source;

pub const RULES: &str = "brand-rules-2";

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

/// `others` are the other tracked brands. A sentence that names one of them does not say which brand its opinion is about.
pub fn find(answer: &str, sources: &[Source], brand: &Brand, others: &[&Brand]) -> Presence {
    let sentences: Vec<&str> = answer
        .split_inclusive(['\n', '!', '?'])
        .flat_map(|part| part.split_inclusive(". "))
        .map(str::trim)
        .filter(|s| !s.is_empty() && mentions(s, brand))
        .collect();
    let judged: Vec<bool> = sentences.iter().filter(|s| !others.iter().any(|o| mentions(s, o))).filter_map(|s| opinion(s)).collect();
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
        mentioned: !sentences.is_empty(),
        recommended: if sentences.is_empty() { Some(false) } else { recommended },
        cited,
        passage: sentences.first().map(|s| s.chars().take(500).collect()),
    }
}

fn mentions(sentence: &str, brand: &Brand) -> bool {
    let mut text = sentence.to_lowercase();
    for other in brand.not_this.iter().filter(|o| !o.trim().is_empty()) {
        text = text.replace(&other.to_lowercase(), " ");
    }
    brand.names.iter().any(|name| has_word(&text, &name.to_lowercase()))
}

fn has_word(text: &str, word: &str) -> bool {
    !word.trim().is_empty()
        && text.match_indices(word).any(|(at, found)| {
            let edge = |c: Option<char>| c.is_none_or(|c| !c.is_alphanumeric());
            edge(text[..at].chars().next_back()) && edge(text[at + found.len()..].chars().next())
        })
}

fn opinion(sentence: &str) -> Option<bool> {
    let text = sentence.to_lowercase().replace('\u{2019}', "'");
    let any = |words: &[&str]| words.iter().any(|w| has_word(&text, w));
    if any(&["over", "instead of", "rather than"]) {
        return None;
    }
    let negations = ["not", "never", "cannot", "can't", "don't", "doesn't", "wouldn't", "couldn't", "isn't"];
    let refuses = negations.iter().any(|n| has_word(&text, &format!("{n} recommend")) || has_word(&text, &format!("{n} recommended")));
    if refuses || any(&["avoid", "not the best", "not a good choice"]) {
        Some(false)
    } else if any(&negations) {
        None
    } else if any(&["recommend", "recommended", "best choice", "best option", "top pick", "good choice", "great choice", "strong choice"]) {
        Some(true)
    } else {
        None
    }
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
    fn only_cited_pages_on_the_brand_domain_count_as_citations() {
        assert!(find("x", &[source("blog.acme.test", true)], &brand(), &[]).cited);
        assert!(!find("x", &[source("acme.test", false)], &brand(), &[]).cited);
        assert!(!find("x", &[source("notacme.test", true)], &brand(), &[]).cited);
    }
}
