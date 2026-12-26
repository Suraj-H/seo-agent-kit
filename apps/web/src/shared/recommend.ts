/** Rules that turn recorded facts into a suggested next step. Pure, so every threshold is tested. */
export const RULE_VERSION = "recommend-2";

export type Facts = Record<string, number>;
export type RuleName = "fewer_clicks_per_view" | "fewer_views" | "both_fell" | "unmatched_page" | "check_data" | "answer_gap";
export type Counts = { clicks: number; impressions: number } | null;
export type Input = {
  status: string;
  loss: number | null;
  previous: Counts;
  current: Counts;
  aiPrevious: Counts;
  aiCurrent: Counts;
  missingAnswers: number | null;
};

/** A ten percent change separates a real shift in views or click rate from normal movement. It is a starting value, not a researched one. */
const SHIFT = 0.1;

export function recommend(input: Input): { rule: RuleName; facts: Facts } | null {
  const { previous, current, aiPrevious, aiCurrent, loss, missingAnswers } = input;
  const facts: Facts = {};
  const put = (name: string, value: Counts) => {
    if (value) {
      facts[`${name}Clicks`] = value.clicks;
      facts[`${name}Impressions`] = value.impressions;
    }
  };
  put("previous", previous);
  put("current", current);
  put("previousAi", aiPrevious);
  put("currentAi", aiCurrent);
  if (input.status === "Missing overall comparison") return { rule: "unmatched_page", facts };
  if (loss === null) return { rule: "check_data", facts };
  if (loss <= 0 || !previous || !current) return null;
  facts.clicksLost = loss;
  if (missingAnswers) return { rule: "answer_gap", facts: { ...facts, missingAnswers } };
  const views = previous.impressions ? current.impressions / previous.impressions : 1;
  // Without views there is no click rate, so nothing can be said about it.
  if (!current.impressions || !previous.impressions) return { rule: "fewer_views", facts };
  const rate = current.clicks / current.impressions / (previous.clicks / previous.impressions);
  if (views < 1 - SHIFT && rate < 1 - SHIFT) return { rule: "both_fell", facts };
  // Clicks are views times rate, so the one that fell further explains more of the loss.
  return { rule: views < rate ? "fewer_views" : "fewer_clicks_per_view", facts };
}

/** Standard wording. Numbers appear only as references to recorded facts. */
export const templates: Record<RuleName, { title: string; text: string; next: string }> = {
  fewer_clicks_per_view: {
    title: "People see this page but click less",
    next: "Compare the title and description with what searchers ask. Then check the query mix before you edit.",
    text: "Clicks moved from {{previousClicks}} to {{currentClicks}}. Impressions moved from {{previousImpressions}} to {{currentImpressions}}. A different mix of searches, a new result layout or a rival page could also explain this.",
  },
  fewer_views: {
    title: "Google shows this page less often",
    next: "Check demand for the topic, the season and the indexing status first. Editing the page may not be the answer.",
    text: "Impressions moved from {{previousImpressions}} to {{currentImpressions}}, and clicks from {{previousClicks}} to {{currentClicks}}. Lower demand, a season or a ranking change could each explain this.",
  },
  both_fell: {
    title: "Fewer views and a lower click rate",
    next: "Look at the lost queries first. They show whether demand, ranking or the result text changed.",
    text: "Impressions moved from {{previousImpressions}} to {{currentImpressions}}, and clicks from {{previousClicks}} to {{currentClicks}}. More than one cause is possible.",
  },
  unmatched_page: {
    title: "This page is in one window only",
    next: "Check for a redirect, a new address or a new page. Do not count this as a loss or a gain yet.",
    text: "The source has rows for only one of the two windows. A missing row means unknown, not zero.",
  },
  check_data: {
    title: "The source rows do not fit together",
    next: "Check the export and its filters, then import a corrected file.",
    text: "The recorded counts cannot all be true for the same scope, so no change is calculated.",
  },
  answer_gap: {
    title: "The page lost clicks and misses an answer",
    next: "Decide whether the missing answer belongs on this page. Then propose one specific edit.",
    text: "Clicks moved from {{previousClicks}} to {{currentClicks}}. A reviewer marked {{missingAnswers}} mapped questions as missing from the page. The two facts may be unrelated.",
  },
};

export function fill(text: string, facts: Facts): string {
  return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => (name in facts ? (facts[name] as number).toLocaleString("en-IN") : "unknown"));
}
