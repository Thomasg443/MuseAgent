export type CheckStatus = "pass" | "warn" | "fail";

export type CheckCategory =
  | "AI crawler access"
  | "Discoverability"
  | "Structured data"
  | "Content & readability"
  | "Trust signals";

export interface Check {
  id: string;
  category: CheckCategory;
  title: string;
  status: CheckStatus;
  detail: string;
  /** How to fix it, shown when the check doesn't pass. */
  fix?: string;
  /** Relative importance used for scoring (1-3). */
  weight: number;
}

export type Priority = "high" | "medium" | "low";

export interface Recommendation {
  title: string;
  priority: Priority;
  category: string;
  why: string;
  steps: string[];
  example?: string | null;
}

export interface PageSnapshot {
  finalUrl: string;
  title: string;
  description: string;
  headings: { level: number; text: string }[];
  jsonLdTypes: string[];
  wordCount: number;
  textExcerpt: string;
}

export interface AnalysisResult {
  url: string;
  score: number;
  checks: Check[];
  snapshot: PageSnapshot;
  summary: string;
  recommendations: Recommendation[];
  /** "claude" when recommendations were written by the model, "rules" otherwise. */
  source: "claude" | "rules";
  notice?: string;
}
