//! The "did you mean" match behind a mistyped name: the candidate nearest
//! to what was typed, when one is near enough to be a typo of it.
//!
//! Shared by `mdopen` (its flags) and `mdopener-mcp` (tool, argument,
//! resource and prompt names), which include this file by `#[path]` (as
//! they do `launch.rs`); it used to be a copy in each binary. It must only
//! use `std`.

/// Edits (inserted, removed or replaced characters) a typo may be from the
/// name it meant.
const MAX_EDITS: usize = 2;

/// The candidate nearest to `wanted` and within [`MAX_EDITS`] edits of it
/// (the earliest one on a tie), or `None` when none is that near.
/// Candidates are compared as `norm` spells them; `wanted` is compared as
/// given, so the caller normalises it first.
pub(crate) fn closest<'a>(
    wanted: &str,
    candidates: &[&'a str],
    norm: impl Fn(&str) -> String,
) -> Option<&'a str> {
    candidates
        .iter()
        .map(|c| (edit_distance(wanted, &norm(c)), *c))
        .filter(|(d, _)| *d <= MAX_EDITS)
        .min_by_key(|(d, _)| *d)
        .map(|(_, c)| c)
}

/// Levenshtein distance between two short strings.
fn edit_distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut cur = vec![i + 1; b.len() + 1];
        for (j, cb) in b.iter().enumerate() {
            let cost = usize::from(ca != *cb);
            cur[j + 1] = (prev[j] + cost).min(prev[j + 1] + 1).min(cur[j] + 1);
        }
        prev = cur;
    }
    prev[b.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_distance_counts_inserts_removals_and_replacements() {
        assert_eq!(edit_distance("", ""), 0);
        assert_eq!(edit_distance("", "abc"), 3);
        assert_eq!(edit_distance("abc", ""), 3);
        assert_eq!(edit_distance("--hook", "--hook"), 0);
        assert_eq!(edit_distance("--hok", "--hook"), 1);
        assert_eq!(edit_distance("--hooks", "--hook"), 1);
        assert_eq!(edit_distance("kitten", "sitting"), 3);
        // Characters, not bytes: one replaced letter is one edit.
        assert_eq!(edit_distance("café", "cafe"), 1);
    }

    #[test]
    fn the_nearest_candidate_within_two_edits_wins() {
        let names = ["--edit", "--read", "--hook"];
        let same = |s: &str| s.to_string();
        assert_eq!(closest("--hok", &names, same), Some("--hook"));
        assert_eq!(closest("--raed", &names, same), Some("--read"));
        // Three edits away from every candidate is not a typo of any.
        assert_eq!(closest("--verbose", &names, same), None);
        assert_eq!(closest("--hook", &[], same), None);
    }

    #[test]
    fn a_tie_goes_to_the_earliest_candidate() {
        let same = |s: &str| s.to_string();
        assert_eq!(closest("ab", &["ax", "ay"], same), Some("ax"));
        assert_eq!(closest("ab", &["ay", "ax"], same), Some("ay"));
    }

    #[test]
    fn candidates_are_compared_as_norm_spells_them() {
        let lower = |s: &str| s.to_ascii_lowercase();
        // The candidate comes back as it was given, not as normalised.
        assert_eq!(
            closest("open_file", &["Open_File"], lower),
            Some("Open_File")
        );
        assert_eq!(
            closest("open_file", &["OPEN_FILE"], |s| s.to_string()),
            None
        );
    }
}
