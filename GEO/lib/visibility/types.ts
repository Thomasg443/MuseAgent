/** "memory": no tools, answers from training data. "search": Claude's web search tool on, answers from the live web. */
export type ProbeMode = "memory" | "search";

/** Unbranded prompts never name the brand (visibility). Branded prompts ask about it directly (perception). */
export type PromptKind = "unbranded" | "branded";

export interface TrackedPrompt {
  id: string;
  kind: PromptKind;
  text: string;
  /** e.g. "best-of", "comparison", "problem", "alternatives", "about" */
  intent: string;
}

/** Frozen set of prompts for one site. Keep it unchanged between runs so results stay comparable. */
export interface PromptSet {
  brand: string;
  /** Product names or other names the brand goes by; mentions of these count as the brand. */
  aliases: string[];
  domain: string;
  category: string;
  audience: string;
  createdAt: string;
  prompts: TrackedPrompt[];
}

export interface ProbeUsage {
  inputTokens: number;
  outputTokens: number;
  webSearches: number;
}

export interface ProbeResult {
  promptId: string;
  mode: ProbeMode;
  sample: number;
  text: string;
  /** URLs Claude cited in its answer (search mode). */
  citedUrls: string[];
  /** URLs returned by its searches, cited or not (search mode). */
  searchedUrls: string[];
  stopReason: string | null;
  usage: ProbeUsage;
  error?: string;
}

export type Sentiment = "positive" | "neutral" | "negative";
export type ClaimVerdict = "supported" | "contradicted" | "unverifiable";

export interface Grade {
  /** Every brand/product/company recommended or named, in order of appearance, including the target. */
  brandsMentioned: string[];
  targetMentioned: boolean;
  /** 1-based position of the target among brandsMentioned, or null. */
  targetPosition: number | null;
  targetIsTopPick: boolean;
  targetSentiment: Sentiment | null;
  /** The answer says it doesn't know or can't find the target. */
  targetUnknown: boolean;
  /** Factual claims about the target, checked against the site (branded prompts only). */
  claims: { claim: string; verdict: ClaimVerdict }[];
  /** Plain string match of brand name / domain in the answer; cross-check for targetMentioned. */
  stringMatch: boolean;
  /** The answer cites a URL on the target's domain. */
  targetCited: boolean;
}

export interface GradedProbe extends ProbeResult {
  prompt: TrackedPrompt;
  grade: Grade | null;
}

/** A proportion with a 95% Wilson score interval. */
export interface Rate {
  hits: number;
  n: number;
  rate: number;
  low: number;
  high: number;
}

export interface PromptBreakdown {
  promptId: string;
  text: string;
  mentionRate: Rate;
  citationRate: Rate;
}

export interface VisibilityMetrics {
  answers: number;
  mentionRate: Rate;
  topPickRate: Rate;
  avgPosition: number | null;
  shareOfVoice: number | null;
  citationRate: Rate;
  competitors: { name: string; answers: number; rate: number }[];
  citedDomains: { domain: string; answers: number }[];
  ownCitedPages: { url: string; answers: number }[];
  perPrompt: PromptBreakdown[];
  /** Mean share of samples per prompt that agree with that prompt's majority outcome (1 = fully stable). */
  consistency: number | null;
  /** Share of answers where the grader and the plain string match agree on "mentioned". */
  graderStringAgreement: number | null;
}

export interface PerceptionMetrics {
  answers: number;
  /** supported ÷ (supported + contradicted) claims. */
  accuracy: Rate;
  contradictedClaims: string[];
  sentiment: Record<Sentiment, number>;
  unknownRate: Rate;
}

export interface RunMetrics {
  visibility: Partial<Record<ProbeMode, VisibilityMetrics>>;
  perception: Partial<Record<ProbeMode, PerceptionMetrics>>;
  errors: number;
}
