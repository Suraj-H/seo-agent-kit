# Metric definitions

| Metric                              | Formula                                                      | Source and level                                        | When it is not available                                               |
| ----------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------- |
| Click loss (`comparison-1`)         | Previous clicks − current clicks                             | Search Console page rows, same import, equal windows    | A row is missing in either window, or the counts contradict each other |
| CTR                                 | Sum of clicks ÷ sum of impressions                           | Same scope and window                                   | Impressions are zero                                                   |
| Property totals                     | Sum of Google's daily totals                                 | A separate request by date, whole property              | The import is a CSV                                                    |
| Google AI clicks                    | As reported in the generativeAi scope                        | A part of overall. Never added to it.                   | The window starts before 18 May 2026, or Google gave no rows           |
| Google organic sessions             | As reported by GA4 for google / organic                      | Landing page, in the property's time zone               | No Analytics connection. Never split across searches.                  |
| Answer coverage                     | Covered ÷ (covered + partly + missing)                       | Latest review of each question                          | No question is reviewed. Unknown is shown apart.                       |
| Brand mention rate (`visibility-1`) | Usable answers that name the brand ÷ usable answers          | One run and provider. Repeats in one answer count once. | No usable answer                                                       |
| Citation rate                       | Usable answers that cite the brand's domain ÷ usable answers | Cited sources only, not pages that were only found      | The mode gives no sources                                              |
| Share of voice                      | A brand's mentions ÷ all tracked brands' mentions            | All usable answers in one run                           | No tracked brand was named                                             |
| Change between runs                 | Difference in mentions                                       | Same prompts, brands, locale, models and usable prompts | Any of these differ. The combined line also needs every provider.      |

An answer is usable when the provider finished, the web search ran where the mode needs one, and the text is not empty. Failed, unclear and left-out answers are shown but never counted as "not mentioned".

Recommendation wording is matched with fixed phrases (`brand-rules-2`). When no phrase matches, or the sentence compares brands ("over", "instead of", "rather than") or names more than one tracked brand, the result is unknown. These rules are English only and have not been checked against human labels.
