import assert from "node:assert/strict";
import { test } from "node:test";
import { brandTerms, isOnDomain, mentionsBrand } from "./brand";
import { perceptionMetrics, visibilityMetrics, wilson } from "./metrics";
import { filterBrandLeaks } from "./prompts";
import type { Grade, GradedProbe, TrackedPrompt } from "./types";

test("wilson interval", () => {
  const r = wilson(5, 10);
  assert.equal(r.rate, 0.5);
  assert.ok(Math.abs(r.low - 0.2366) < 0.001 && Math.abs(r.high - 0.7634) < 0.001);
  assert.deepEqual(wilson(0, 0), { hits: 0, n: 0, rate: 0, low: 0, high: 0 });
  assert.equal(wilson(0, 20).low, 0);
  assert.ok(wilson(0, 20).high > 0.1);
});

test("brand matching", () => {
  const terms = brandTerms("Acme Tools", "https://www.acmetools.com/about");
  assert.ok(mentionsBrand("Try Acme Tools for this", terms));
  assert.ok(mentionsBrand("see acmetools.com", terms));
  assert.ok(mentionsBrand("AcmeTools is great", terms));
  assert.ok(!mentionsBrand("Pinnacle tooling is great", terms));
  // Short domain labels are not used on their own.
  assert.ok(!brandTerms("Go Inc", "go.com").includes("go"));
  assert.ok(!mentionsBrand("I go there", brandTerms("Go Inc", "go.com")));
  assert.ok(mentionsBrand("Claude Code is good", brandTerms("Anthropic", "anthropic.com", ["Claude"])));
});

test("domain matching", () => {
  assert.ok(isOnDomain("https://blog.acme.com/post", "acme.com"));
  assert.ok(isOnDomain("https://www.acme.com", "https://acme.com"));
  assert.ok(!isOnDomain("https://notacme.com", "acme.com"));
});

test("leak filter drops prompts naming the brand or domain", () => {
  const kept = filterBrandLeaks(
    [{ text: "Best CRM for dentists?" }, { text: "Is Acme Tools better than Bosch?" }, { text: "reviews of acmetools.com" }],
    "Acme Tools",
    "acmetools.com",
  );
  assert.deepEqual(kept.map((p) => p.text), ["Best CRM for dentists?"]);
  assert.deepEqual(filterBrandLeaks([{ text: "Is DrillPro worth it?" }], "Acme", "acme.com", ["DrillPro"]), []);
});

const prompt = (id: string, kind: TrackedPrompt["kind"] = "unbranded"): TrackedPrompt => ({ id, kind, text: `q ${id}`, intent: "best-of" });
const grade = (g: Partial<Grade>): Grade => ({
  brandsMentioned: [],
  targetMentioned: false,
  targetPosition: null,
  targetIsTopPick: false,
  targetSentiment: null,
  targetUnknown: false,
  claims: [],
  stringMatch: false,
  targetCited: false,
  ...g,
});
const probe = (p: TrackedPrompt, g: Grade | null, citedUrls: string[] = []): GradedProbe => ({
  promptId: p.id,
  prompt: p,
  mode: "search",
  sample: 1,
  text: "",
  citedUrls,
  searchedUrls: [],
  stopReason: "end_turn",
  usage: { inputTokens: 0, outputTokens: 0, webSearches: 0 },
  grade: g,
});

test("visibility metrics", () => {
  const u1 = prompt("u01");
  const u2 = prompt("u02");
  const hit = grade({
    brandsMentioned: ["Rival", "Acme"],
    targetMentioned: true,
    targetPosition: 2,
    stringMatch: true,
    targetCited: true,
  });
  const top = grade({ brandsMentioned: ["Acme", "rival", "AcmeDrill Pro"], targetMentioned: true, targetPosition: 1, targetIsTopPick: true, stringMatch: true });
  const miss = grade({ brandsMentioned: ["Rival", "Other"] });
  const m = visibilityMetrics(
    [
      probe(u1, hit, ["https://acme.com/pricing", "https://review.site/x"]),
      probe(u1, top),
      probe(u2, miss, ["https://review.site/y"]),
      probe(u2, miss),
      probe(u2, null), // failed grade is excluded
    ],
    { brand: "Acme", domain: "acme.com", aliases: ["AcmeDrill"] },
  );
  assert.equal(m.answers, 4);
  assert.equal(m.mentionRate.rate, 0.5);
  assert.equal(m.topPickRate.rate, 0.25);
  assert.equal(m.avgPosition, 1.5);
  assert.equal(m.shareOfVoice, 2 / 9);
  assert.equal(m.citationRate.rate, 0.25);
  assert.deepEqual(m.competitors[0], { name: "Rival", answers: 4, rate: 1 });
  assert.deepEqual(m.citedDomains[0], { domain: "review.site", answers: 2 });
  assert.deepEqual(m.ownCitedPages, [{ url: "https://acme.com/pricing", answers: 1 }]);
  assert.equal(m.consistency, 1); // u01 always mentions, u02 never does
  assert.equal(m.graderStringAgreement, 1);
});

test("perception metrics", () => {
  const b = prompt("b01", "branded");
  const m = perceptionMetrics([
    probe(b, grade({ targetMentioned: true, targetSentiment: "positive", claims: [{ claim: "Founded 2010", verdict: "supported" }] })),
    probe(b, grade({ targetMentioned: true, targetSentiment: "neutral", claims: [{ claim: "Based in Paris", verdict: "contradicted" }, { claim: "Has an app", verdict: "unverifiable" }] })),
    probe(b, grade({ targetUnknown: true })),
  ]);
  assert.equal(m.accuracy.rate, 0.5);
  assert.deepEqual(m.contradictedClaims, ["Based in Paris"]);
  assert.deepEqual(m.sentiment, { positive: 1, neutral: 1, negative: 0 });
  assert.ok(Math.abs(m.unknownRate.rate - 1 / 3) < 1e-9);
});
