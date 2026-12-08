import Anthropic from "@anthropic-ai/sdk";
import { gradeAnswer } from "./grade";
import { runProbe } from "./probe";
import type { GradedProbe, ProbeMode, PromptSet } from "./types";

export interface RunOptions {
  samples: number;
  modes: ProbeMode[];
  /** Reference text from the site, used to grade claims on branded prompts. */
  siteFacts: string;
  concurrency?: number;
  model?: string;
  onProgress?: (done: number, total: number) => void;
}

/** Runs every prompt × sample × mode, then grades each answer. Individual failures are recorded, not thrown. */
export async function runVisibility(client: Anthropic, set: PromptSet, options: RunOptions): Promise<GradedProbe[]> {
  const jobs = options.modes.flatMap((mode) =>
    set.prompts.flatMap((prompt) => Array.from({ length: options.samples }, (_, i) => ({ mode, prompt, sample: i + 1 }))),
  );
  let done = 0;

  return mapPool(jobs, options.concurrency ?? 5, async ({ mode, prompt, sample }): Promise<GradedProbe> => {
    const base = { promptId: prompt.id, prompt, sample, mode };
    try {
      const answer = await runProbe(client, prompt.text, mode, options.model);
      const grade = await gradeAnswer(
        client,
        { brand: set.brand, aliases: set.aliases, domain: set.domain, prompt, answer: answer.text, citedUrls: answer.citedUrls, siteFacts: options.siteFacts },
        options.model,
      );
      return { ...base, ...answer, grade };
    } catch (err) {
      // A bad key fails every job; stop instead of recording hundreds of identical errors.
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) throw err;
      return {
        ...base,
        text: "",
        citedUrls: [],
        searchedUrls: [],
        stopReason: null,
        usage: { inputTokens: 0, outputTokens: 0, webSearches: 0 },
        grade: null,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      options.onProgress?.(++done, jobs.length);
    }
  });
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
