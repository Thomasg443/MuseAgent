import { brandTerms, hostOf, isOnDomain, mentionsBrand } from "./brand";
import type {
  GradedProbe,
  Grade,
  PerceptionMetrics,
  ProbeMode,
  PromptBreakdown,
  PromptSet,
  Rate,
  RunMetrics,
  VisibilityMetrics,
} from "./types";

/** Proportion with a 95% Wilson score interval (well-behaved for small n and rates near 0 or 1). */
export function wilson(hits: number, n: number, z = 1.96): Rate {
  if (n === 0) return { hits, n, rate: 0, low: 0, high: 0 };
  const p = hits / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { hits, n, rate: p, low: Math.max(0, center - margin), high: Math.min(1, center + margin) };
}

function rateOf<T>(items: T[], test: (item: T) => boolean): Rate {
  return wilson(items.filter(test).length, items.length);
}

type Graded = GradedProbe & { grade: Grade };

function graded(probes: GradedProbe[]): Graded[] {
  return probes.filter((p): p is Graded => p.grade !== null && !p.error);
}

/** Counts each key at most once per answer. */
function countPerAnswer(keysPerAnswer: string[][]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const keys of keysPerAnswer) for (const k of new Set(keys)) counts.set(k, (counts.get(k) ?? 0) + 1);
  return counts;
}

function sortedCounts(counts: Map<string, number>, limit: number): [string, number][] {
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
}

type Target = Pick<PromptSet, "brand" | "domain" | "aliases">;

export function visibilityMetrics(probes: GradedProbe[], target: Target): VisibilityMetrics {
  const { domain } = target;
  const terms = brandTerms(target.brand, target.domain, target.aliases);
  const answers = graded(probes);
  const mentioned = answers.filter((a) => a.grade.targetMentioned);

  const positions = mentioned.map((a) => a.grade.targetPosition).filter((p): p is number => p !== null);
  const totalBrandMentions = answers.reduce((sum, a) => sum + a.grade.brandsMentioned.length, 0);

  // Competitors: case-insensitive, keep the first spelling seen, skip the target and its products.
  const displayName = new Map<string, string>();
  const competitorKeys = answers.map((a) => {
    const targetEntry = a.grade.targetPosition !== null ? a.grade.brandsMentioned[a.grade.targetPosition - 1] : undefined;
    return a.grade.brandsMentioned
      .filter((name) => name !== targetEntry && !mentionsBrand(name, terms))
      .map((name) => {
        const key = name.trim().toLowerCase();
        if (!displayName.has(key)) displayName.set(key, name.trim());
        return key;
      });
  });

  const byPrompt = new Map<string, Graded[]>();
  for (const a of answers) byPrompt.set(a.promptId, [...(byPrompt.get(a.promptId) ?? []), a]);
  const perPrompt: PromptBreakdown[] = [...byPrompt].map(([promptId, group]) => ({
    promptId,
    text: group[0].prompt.text,
    mentionRate: rateOf(group, (a) => a.grade.targetMentioned),
    citationRate: rateOf(group, (a) => a.grade.targetCited),
  }));
  const consistency = perPrompt.length
    ? perPrompt.reduce((sum, p) => sum + Math.max(p.mentionRate.hits, p.mentionRate.n - p.mentionRate.hits) / p.mentionRate.n, 0) /
      perPrompt.length
    : null;

  return {
    answers: answers.length,
    mentionRate: wilson(mentioned.length, answers.length),
    topPickRate: rateOf(answers, (a) => a.grade.targetIsTopPick),
    avgPosition: positions.length ? positions.reduce((s, p) => s + p, 0) / positions.length : null,
    shareOfVoice: totalBrandMentions ? mentioned.length / totalBrandMentions : null,
    citationRate: rateOf(answers, (a) => a.grade.targetCited),
    competitors: sortedCounts(countPerAnswer(competitorKeys), 15).map(([key, count]) => ({
      name: displayName.get(key) ?? key,
      answers: count,
      rate: count / answers.length,
    })),
    citedDomains: sortedCounts(countPerAnswer(answers.map((a) => a.citedUrls.map(hostOf).filter(Boolean))), 15).map(
      ([d, count]) => ({ domain: d, answers: count }),
    ),
    ownCitedPages: sortedCounts(countPerAnswer(answers.map((a) => a.citedUrls.filter((u) => isOnDomain(u, domain)))), 15).map(
      ([url, count]) => ({ url, answers: count }),
    ),
    perPrompt,
    consistency,
    graderStringAgreement: answers.length ? rateOf(answers, (a) => a.grade.targetMentioned === a.grade.stringMatch).rate : null,
  };
}

export function perceptionMetrics(probes: GradedProbe[]): PerceptionMetrics {
  const answers = graded(probes);
  const claims = answers.flatMap((a) => a.grade.claims);
  const supported = claims.filter((c) => c.verdict === "supported").length;
  const contradicted = claims.filter((c) => c.verdict === "contradicted");
  const sentiment = { positive: 0, neutral: 0, negative: 0 };
  for (const a of answers) if (a.grade.targetSentiment) sentiment[a.grade.targetSentiment]++;

  return {
    answers: answers.length,
    accuracy: wilson(supported, supported + contradicted.length),
    contradictedClaims: [...new Set(contradicted.map((c) => c.claim))].slice(0, 20),
    sentiment,
    unknownRate: rateOf(answers, (a) => a.grade.targetUnknown),
  };
}

export function runMetrics(probes: GradedProbe[], target: Target): RunMetrics {
  const result: RunMetrics = { visibility: {}, perception: {}, errors: probes.filter((p) => p.error || !p.grade).length };
  for (const mode of ["memory", "search"] as ProbeMode[]) {
    const inMode = probes.filter((p) => p.mode === mode);
    const unbranded = inMode.filter((p) => p.prompt.kind === "unbranded");
    const branded = inMode.filter((p) => p.prompt.kind === "branded");
    if (unbranded.length) result.visibility[mode] = visibilityMetrics(unbranded, target);
    if (branded.length) result.perception[mode] = perceptionMetrics(branded);
  }
  return result;
}
