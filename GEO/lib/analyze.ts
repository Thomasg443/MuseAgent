import Anthropic from "@anthropic-ai/sdk";
import { auditSite, scoreChecks } from "./audit";
import { recommendFromRules, recommendWithClaude, RecommendationError } from "./recommend";
import { FetchError } from "./safe-fetch";
import type { AnalysisResult } from "./types";

export interface AnalyzeResponse {
  status: number;
  body: AnalysisResult | { error: string };
}

function normalizeUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const candidate = /^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`;
  try {
    return new URL(candidate).toString();
  } catch {
    return null;
  }
}

/** Runs the full analysis for a request body of shape `{ url }`. Shared by the Lambda and the dev route. */
export async function analyze(body: unknown): Promise<AnalyzeResponse> {
  const url = normalizeUrl((body as { url?: unknown } | null)?.url);
  if (!url) {
    return { status: 400, body: { error: "Enter a valid website URL." } };
  }

  let audit;
  try {
    audit = await auditSite(url);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Couldn't fetch that site.";
    return { status: err instanceof FetchError ? 422 : 502, body: { error: message } };
  }

  let plan = recommendFromRules(audit.checks);
  let source: AnalysisResult["source"] = "rules";
  let notice: string | undefined;

  if (process.env.ANTHROPIC_API_KEY) {
    try {
      plan = await recommendWithClaude(audit.checks, audit.snapshot);
      source = "claude";
    } catch (err) {
      if (err instanceof RecommendationError) {
        notice = `${err.message} Showing rule-based recommendations instead.`;
      } else if (err instanceof Anthropic.RateLimitError) {
        notice = "The AI service is busy right now. Showing rule-based recommendations instead.";
      } else if (err instanceof Anthropic.AuthenticationError) {
        notice = "The Anthropic API key is invalid. Showing rule-based recommendations instead.";
      } else if (err instanceof Anthropic.APIError) {
        console.error("Claude API error", err.status, err.message);
        notice = "AI recommendations failed. Showing rule-based recommendations instead.";
      } else {
        throw err;
      }
    }
  } else {
    notice = "Set ANTHROPIC_API_KEY to get AI-written recommendations tailored to your content.";
  }

  return {
    status: 200,
    body: {
      url: audit.finalUrl,
      score: scoreChecks(audit.checks),
      checks: audit.checks,
      snapshot: audit.snapshot,
      summary: plan.summary,
      recommendations: plan.recommendations,
      source,
      notice,
    },
  };
}
