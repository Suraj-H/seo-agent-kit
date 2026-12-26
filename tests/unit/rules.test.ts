import assert from "node:assert/strict";
import { test } from "node:test";
import { nextPath } from "../../apps/web/src/shared/next-path";
import { fill, recommend, templates } from "../../apps/web/src/shared/recommend";

const none = { aiPrevious: null, aiCurrent: null, missingAnswers: null };
const page = (previous: [number, number], current: [number, number]) => ({
  ...none,
  status: "Review decline",
  loss: previous[0] - current[0],
  previous: { clicks: previous[0], impressions: previous[1] },
  current: { clicks: current[0], impressions: current[1] },
});

test("the rule separates fewer views from a lower click rate", () => {
  assert.equal(recommend(page([100, 1000], [70, 1000]))?.rule, "fewer_clicks_per_view");
  assert.equal(recommend(page([100, 1000], [70, 700]))?.rule, "fewer_views");
  assert.equal(recommend(page([100, 1000], [30, 600]))?.rule, "both_fell");
});
test("the rule never states a change that the counts contradict", () => {
  assert.equal(recommend(page([100, 1000], [95, 950]))?.rule, "fewer_views", "the click rate did not move");
  assert.equal(recommend(page([100, 1000], [95, 1000]))?.rule, "fewer_clicks_per_view");
  assert.equal(recommend(page([100, 1000], [0, 0]))?.rule, "fewer_views", "no views means no click rate");
});
test("no decline gives no suggestion, and unknown data gives a check instead of a loss", () => {
  assert.equal(recommend({ ...page([70, 1000], [100, 1000]), status: "No decline" }), null);
  assert.equal(
    recommend({ ...none, status: "Missing overall comparison", loss: null, previous: null, current: { clicks: 1, impressions: 2 } })?.rule,
    "unmatched_page",
  );
  assert.equal(recommend({ ...page([5, 0], [1, 1]), status: "Check impressions", loss: null })?.rule, "check_data");
});
test("a reviewed gap matters only on a page that lost clicks", () => {
  assert.equal(recommend({ ...page([100, 1000], [70, 1000]), missingAnswers: 2 })?.rule, "answer_gap");
  assert.equal(recommend({ ...page([70, 1000], [100, 1000]), missingAnswers: 2 }), null);
});
test("every template takes its numbers only from recorded facts", () => {
  for (const t of Object.values(templates)) assert.doesNotMatch(t.text.replace(/\{\{\w+\}\}/g, ""), /\d/);
  assert.equal(fill("{{a}} and {{b}}", { a: 1200 }), "1,200 and unknown");
});
test("a sign-in link cannot send a person to another site", () => {
  for (const bad of [
    "//evil.example",
    "https://evil.example",
    "/\\evil.example",
    "javascript:alert(1)",
    "/.//evil.example",
    "/x/..//evil.example",
    undefined,
    ["/a"],
  ])
    assert.equal(nextPath(bad), "/", String(bad));
  assert.equal(nextPath("/invite/abc?x=1"), "/invite/abc?x=1");
});
