# Metric definitions

| Metric                              | Formula                                                                                | Source and level                                                                           | When it is not available                                               |
| ----------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Click loss (`comparison-1`)         | Previous clicks − current clicks                                                       | Search Console page rows, same import, equal windows                                       | A row is missing in either window, or the counts contradict each other |
| CTR                                 | Sum of clicks ÷ sum of impressions                                                     | Same scope and window                                                                      | Impressions are zero                                                   |
| Property totals                     | Sum of Google's daily totals                                                           | A separate request by date, whole property                                                 | The import is a CSV                                                    |
| Google AI clicks                    | As reported in the generativeAi scope                                                  | A part of overall. Never added to it.                                                      | The window starts before 18 May 2026, or Google gave no rows           |
| Google organic sessions             | As reported by GA4 for google / organic                                                | Landing page, in the property's time zone                                                  | No Analytics connection. Never split across searches.                  |
| Answer coverage                     | Covered ÷ (covered + partly + missing)                                                 | Latest review of each question                                                             | No question is reviewed. Unknown is shown apart.                       |
| Brand mention rate (`visibility-2`) | Usable answers that name the brand ÷ usable answers                                    | One run and provider. Repeats in one answer count once.                                    | No usable answer                                                       |
| Citation rate                       | Usable answers that cite the brand's domain ÷ usable answers that show their citations | Cited sources only, not pages that were only found                                         | The mode gives no sources                                              |
| Share of voice                      | A brand's mentions ÷ all tracked brands' mentions                                      | Usable answers to neutral prompts in one run                                               | No tracked brand was named                                             |
| Change between runs                 | Difference in mentions                                                                 | Neutral prompts only. Same prompts, brands, locale, models, brand rules and usable prompts | Any of these differ. The combined line also needs every provider.      |

An answer is usable when the provider finished, the web search ran where the mode needs one, and the text is not empty. Failed, unclear and left-out answers are shown but never counted as "not mentioned".

Prompts that name a brand usually get that brand back. Their rates are listed apart, and they are never part of the share of voice or of a change between runs.

Brand names are matched in any script and with any form of apostrophe, hyphen or space (`brand-rules-3`). An opinion counts only when its wording touches the brand, such as "recommend Acme", "avoid Acme" or "Acme is a good choice". A question, a second clause, a comparison, another tracked brand in the sentence or any other negation makes it unknown. The opinion rules are English only and have not been checked against human labels.

## Search windows

A Search Console sync asks for the daily totals first. Both 28-day windows end on the newest day that Google calls final, so a late day cannot look like a loss.

## The result of an edit

| Part          | Rule                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Measure       | Clicks or CTR for the edited page, fixed when the edit is approved                                                                                            |
| After         | The current window of the follow-up import. It must start after the publication date in the source's time zone.                                               |
| Before        | The follow-up's own earlier window when that ends before the publication. Otherwise the window that was reviewed, if source, filters and length are the same. |
| Direction     | "Improved" and "declined" are refused when the measure did not move that way                                                                                  |
| Not available | A row is missing in either window. Only "insufficient evidence" can be recorded, and the edit stays on the list.                                              |

The comparison pages are shown for the same two windows. None of this proves that the edit caused the change.

## Finished pages

A page is finished when its end date is before the last day of the current window. The date comes from the customer's file. The click loss of a finished page is calculated like any other, but the page is counted and listed apart, and it gets no suggestions. A page without a date is unknown, never finished. A page whose address differs from the file, for example by a query string, has no date. Calculated only in `app.review_pages`.
