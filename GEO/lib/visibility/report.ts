import type { Check } from "../types";
import type { GradedProbe, ProbeMode, PromptSet, RunMetrics } from "./types";

/** A probe run as scripts/probe.ts writes it to runs/<domain>-<timestamp>.json. */
export interface RunFile {
  ranAt: string;
  samples: number;
  modes: ProbeMode[];
  auditScore: number;
  checks: Check[];
  promptSet: PromptSet;
  metrics: RunMetrics;
  probes: GradedProbe[];
}

/** A run without its raw answers: what the dashboard reads. Full runs are over a megabyte, summaries a few KB. */
export interface RunSummary extends Omit<RunFile, "probes"> {
  /** The run's file name without `.json`. */
  id: string;
  /** Cost of the answer calls per mode, in USD. Grading calls aren't counted. */
  costUsd: Partial<Record<ProbeMode, number>>;
}

// Claude Opus 5.5 list prices; web search is billed per search.
export const PRICE = { inputPerM: 4, outputPerM: 20, perSearch: 0.01 };

export function summarizeRun(id: string, run: RunFile): RunSummary {
  const { probes, ...rest } = run;
  const costUsd: RunSummary["costUsd"] = {};
  for (const mode of run.modes) {
    const cost = probes
      .filter((p) => p.mode === mode)
      .reduce(
        (sum, p) =>
          sum +
          (p.usage.inputTokens / 1e6) * PRICE.inputPerM +
          (p.usage.outputTokens / 1e6) * PRICE.outputPerM +
          p.usage.webSearches * PRICE.perSearch,
        0,
      );
    costUsd[mode] = Math.round(cost * 100) / 100;
  }
  return { id, ...rest, costUsd };
}

/** Run files in runs/ are named <domain>-<timestamp>.json; prompt sets end in -prompts.json. */
export const isRunFileName = (name: string) => name.endsWith(".json") && !name.endsWith("-prompts.json");
