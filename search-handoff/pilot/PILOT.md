# Run one defensible page review

## Inputs

Use a customer-authorised, private local folder outside Git. Keep each property and revision separate. For the demo use the files under demo unchanged. For real work create new files. Do not relabel demo rows as real.

1. Export Search Console Web performance by page for two non-overlapping, equal, final windows with matching starting weekdays. Prefer 28 complete days each. Keep search type, property and filters fixed. Save the two matching Google generative AI page reports if available. Missing AI results are acceptable. Retain a private mapping to the original files. Record any truncation, incomplete coverage or active filters.
2. Create periods.json using demo/periods.json as the template. Use a single exact origin with scheme and host. Times use the Search Console reporting zone. Use ISO dates. Declare AUTHORISED only if permission exists. The program cannot verify permission or the truth of a manifest. Use coverage partial unless completeness is established. The export date must be after the last reporting day.
3. Create UTF-8 pages.csv. This is a **normalised input**, not the raw Google ZIP. Keep only the five fields below in this order. Use one row per scope, exact page URL and period. Use non-negative signed 64-bit integers without separators. Preserve exact paths and query strings where safe. Remove personal data locally. Exclude ambiguous keys, extra hosts and unmatched canonical mappings and keep a private reconciliation log. Do not sum duplicated rows. Preserve explicit zeroes. Omit unavailable rows.
4. Optionally supply one clean customer page snapshot, date, version and question in a separate local file for human review. GA4 is optional and separate. For the selected page, record the matched Google organic landing-page sessions and key events with property time zone and definitions. Do not insert GA4 or query rows into pages.csv.

```csv
window,scope,page,clicks,impressions
previous,overall,https://example.org/guide,100,1000
current,overall,https://example.org/guide,70,1000
previous,generativeAi,https://example.org/guide,20,150
current,generativeAi,https://example.org/guide,25,200
```

Run from the kit root. Replace the paths with actual private paths. Use a new destination filename.

```sh
python3 -B pilot/review.py /private/input /private/review.html
python3 -B pilot/review.py /private/input /private/review.json
```

No network requests. The program reads one manifest and a CSV. It does not parse arbitrary Google export layouts, contact websites, check customer authorisation, infer changes or establish causality. The generated files contain the supplied page URLs and metadata. Treat them as confidential. The report references logical CSV rows including the header. Keep the exact input revision. If the AI subset exceeds overall, the row is held for scope reconciliation. Hold entries where clicks exceed impressions for data review. HTML is static and printable.

## Expected fixture

Five page URLs. The guide loses 30 clicks, CTR moves from 10% to 7%, while AI clicks rise from 20 to 25. The AI subset is already in overall. Pricing loses 8 clicks. FAQs have undefined previous CTR. Old and new URLs have no matched period. They may be related by a redirect. Do not infer a loss until someone checks. Use the stored expected.json as a parity fixture for the Rust importer.

**Example decision from supplied synthetic text.** The guide states a weekly frequency but the supplied text does not give a duration per session. Ask the plan owner to verify the duration and whether the full page already answers it. Do not invent a duration. Hold the edit pending that evidence. Reduced CTR could also reflect the search mix. No publication, customer outcome or commercial commitment has occurred.

## Compare methods

Before showing results, freeze the decision rule in templates/decision.md. Compare one operator's usual workflow and an authorised comparator with the proposed report. Alternate order where possible. Blind the reviewer to method names. Use equivalent inputs and record inaccessible features as untested. Restrict proposals to three per round. Use the same quality rubric.

For each candidate check four items. Is the source accurate? Is there a precise page observation? Is the action or no-change decision justified? Is a follow-up measure defined? Mark one point per item. A fabricated fact, wrong site or misattributed metric is critical regardless of total. Count a no-change decision as supported only if it has evidence.

The scorecard has one row per method and pair. Pair by team, round and comparable task. Keep setup and active review time separate. Compute (baseline minutes − proposed minutes) / baseline minutes for each positive baseline, then take the median across complete pairs. Count missing pairs and show individual results. Do not average percentages across unpaired teams. Confirm later what shipped. Keep notes and screenshots outside Git.

Without authorised data ask once for the date windows, property context, page exports, one page snapshot and a real question. Never request passwords or tokens. In PILOT mode return the completed preparation and mark the comparison blocked. In BUILD LOCAL mode keep building with fixtures.
