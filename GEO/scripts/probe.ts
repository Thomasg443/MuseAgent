/**
 * Phase 1 experiment: measure how Claude talks about one site.
 *
 *   npm run probe -- --url https://example.com --brand "Example" [--samples 5] [--modes memory,search]
 *                    [--prompts runs/example.com-prompts.json] [--aliases "Product A,Product B"]
 *                    [--generate-only] [--max-prompts 2] [--owner you@example.com]
 *
 * The first run generates a prompt set and saves it to runs/<domain>-prompts.json. Review/edit it, then pass it
 * with --prompts on later runs so every run asks the same questions.
 *
 * API key: ANTHROPIC_API_KEY (env or GEO/.env), otherwise read from the Secrets Manager secret in
 * ANTHROPIC_SECRET_ARN (defaults to the one the deployed site uses) with your local AWS credentials.
 *
 * --owner uploads the finished run to that account's dashboard on the site (see scripts/upload-run.ts).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { auditSite, scoreChecks } from "../lib/audit";
import { hostOf } from "../lib/visibility/brand";
import { runMetrics } from "../lib/visibility/metrics";
import { generatePromptSet } from "../lib/visibility/prompts";
import { PRICE } from "../lib/visibility/report";
import { runVisibility } from "../lib/visibility/run";
import type { GradedProbe, ProbeMode, PromptSet, Rate, RunMetrics } from "../lib/visibility/types";
import { uploadRun } from "./upload-run";

const DEFAULT_SECRET_ARN = "arn:aws:secretsmanager:us-east-1:995367742737:secret:edmtrack/anthropic-api-key-AbtOhg";
const RUNS_DIR = "runs";

async function loadApiKey(): Promise<void> {
  try {
    process.loadEnvFile(".env");
  } catch {
    // No .env file; fall through.
  }
  if (process.env.ANTHROPIC_API_KEY) return;
  const secretId = process.env.ANTHROPIC_SECRET_ARN ?? DEFAULT_SECRET_ARN;
  const region = secretId.split(":")[3];
  const res = await new SecretsManagerClient({ region }).send(new GetSecretValueCommand({ SecretId: secretId }));
  const key = res.SecretString?.trim();
  if (!key?.startsWith("sk-ant-")) throw new Error(`Secret ${secretId} doesn't hold an Anthropic API key.`);
  process.env.ANTHROPIC_API_KEY = key;
}

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const fmtRate = (r: Rate) => (r.n ? `${pct(r.rate)}  (${pct(r.low)}–${pct(r.high)}, n=${r.n})` : "n/a");

function printSummary(set: PromptSet, auditScore: number, metrics: RunMetrics, probes: GradedProbe[]): void {
  const usage = probes.reduce(
    (u, p) => ({
      input: u.input + p.usage.inputTokens,
      output: u.output + p.usage.outputTokens,
      searches: u.searches + p.usage.webSearches,
    }),
    { input: 0, output: 0, searches: 0 },
  );
  const cost =
    (usage.input / 1e6) * PRICE.inputPerM + (usage.output / 1e6) * PRICE.outputPerM + usage.searches * PRICE.perSearch;

  console.log(`\n=== ${set.brand} (${set.domain}) — ${set.category}, for ${set.audience}`);
  console.log(`Audit score: ${auditScore}/100   Errors: ${metrics.errors}/${probes.length}`);
  console.log(
    `Probe usage: ${usage.input.toLocaleString()} in / ${usage.output.toLocaleString()} out tokens, ` +
      `${usage.searches} searches ≈ $${cost.toFixed(2)} (grading not included)`,
  );

  for (const [mode, v] of Object.entries(metrics.visibility)) {
    console.log(`\n--- Visibility, ${mode} mode (${v.answers} answers to unbranded questions)`);
    console.log(`Mention rate      ${fmtRate(v.mentionRate)}`);
    console.log(`Top-pick rate     ${fmtRate(v.topPickRate)}`);
    console.log(`Avg position      ${v.avgPosition?.toFixed(1) ?? "n/a"}`);
    console.log(`Share of voice    ${v.shareOfVoice === null ? "n/a" : pct(v.shareOfVoice)}`);
    if (mode === "search") console.log(`Citation rate     ${fmtRate(v.citationRate)}`);
    console.log(`Consistency       ${v.consistency === null ? "n/a" : pct(v.consistency)}`);
    console.log(`Grader/string agreement  ${v.graderStringAgreement === null ? "n/a" : pct(v.graderStringAgreement)}`);
    console.log(`Top competitors   ${v.competitors.slice(0, 8).map((c) => `${c.name} ${pct(c.rate)}`).join(", ") || "none"}`);
    if (mode === "search") {
      console.log(`Cited domains     ${v.citedDomains.slice(0, 8).map((d) => `${d.domain} (${d.answers})`).join(", ") || "none"}`);
      console.log(`Your cited pages  ${v.ownCitedPages.map((p) => `${p.url} (${p.answers})`).join(", ") || "none"}`);
    }
    console.log("Per prompt (mention rate):");
    for (const p of v.perPrompt) console.log(`  ${p.promptId} ${pct(p.mentionRate.rate).padStart(4)}  ${p.text}`);
  }

  for (const [mode, p] of Object.entries(metrics.perception)) {
    console.log(`\n--- Perception, ${mode} mode (${p.answers} answers to branded questions)`);
    console.log(`Accuracy          ${fmtRate(p.accuracy)}`);
    console.log(`"Don't know" rate ${fmtRate(p.unknownRate)}`);
    console.log(`Sentiment         +${p.sentiment.positive} / =${p.sentiment.neutral} / -${p.sentiment.negative}`);
    if (p.contradictedClaims.length) {
      console.log("Contradicted claims:");
      for (const c of p.contradictedClaims.slice(0, 8)) console.log(`  - ${c}`);
    }
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      url: { type: "string" },
      brand: { type: "string" },
      samples: { type: "string", default: "5" },
      modes: { type: "string", default: "memory,search" },
      prompts: { type: "string" },
      /** Comma-separated product names that count as the brand (added to any the generator finds). */
      aliases: { type: "string" },
      "generate-only": { type: "boolean", default: false },
      concurrency: { type: "string", default: "5" },
      /** Use only the first N unbranded and N branded prompts (cheap smoke test). */
      "max-prompts": { type: "string" },
      /** Email of the site account whose dashboard gets this run. */
      owner: { type: "string" },
    },
  });
  if (!values.url || !values.brand) {
    console.error('Usage: npm run probe -- --url <site> --brand "<name>" [--samples 5] [--modes memory,search] [--prompts file]');
    process.exit(1);
  }
  const modes = values.modes.split(",").map((m) => m.trim()) as ProbeMode[];
  if (modes.some((m) => m !== "memory" && m !== "search")) throw new Error("--modes takes memory, search, or both.");

  await loadApiKey();
  const client = new Anthropic({ maxRetries: 4 });
  mkdirSync(RUNS_DIR, { recursive: true });

  console.log(`Auditing ${values.url}...`);
  const audit = await auditSite(values.url);
  const domain = hostOf(audit.finalUrl);
  const snap = audit.snapshot;
  const siteFacts = [
    `Title: ${snap.title}`,
    `Description: ${snap.description}`,
    `Headings: ${snap.headings.map((h) => h.text).join(" | ")}`,
    snap.textExcerpt,
  ].join("\n");

  let set: PromptSet;
  if (values.prompts) {
    set = JSON.parse(readFileSync(values.prompts, "utf8")) as PromptSet;
  } else {
    console.log("Generating prompt set...");
    set = await generatePromptSet(client, snap, values.brand, {
      aliases: values.aliases?.split(",").map((a) => a.trim()).filter(Boolean),
    });
    const file = join(RUNS_DIR, `${domain}-prompts.json`);
    writeFileSync(file, JSON.stringify(set, null, 2));
    console.log(`Saved ${set.prompts.length} prompts to ${file}. Review/edit it, then reuse it with --prompts ${file}`);
    console.log(`Aliases counted as the brand: ${set.aliases.join(", ") || "(none)"}`);
    for (const p of set.prompts) console.log(`  ${p.id} [${p.intent}] ${p.text}`);
  }
  if (values["generate-only"]) return;
  if (values["max-prompts"]) {
    const max = Number(values["max-prompts"]);
    const firstOfKind = (kind: string) => set.prompts.filter((p) => p.kind === kind).slice(0, max);
    set = { ...set, prompts: [...firstOfKind("unbranded"), ...firstOfKind("branded")] };
  }

  const samples = Number(values.samples);
  const total = set.prompts.length * samples * modes.length;
  console.log(`\nRunning ${total} probes (${set.prompts.length} prompts × ${samples} samples × ${modes.join("+")})...`);
  const probes = await runVisibility(client, set, {
    samples,
    modes,
    siteFacts,
    concurrency: Number(values.concurrency),
    onProgress: (done, all) => {
      if (done % 10 === 0 || done === all) process.stdout.write(`  ${done}/${all}\n`);
    },
  });

  const metrics = runMetrics(probes, set);
  const auditScore = scoreChecks(audit.checks);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const reportFile = join(RUNS_DIR, `${domain}-${stamp}.json`);
  writeFileSync(
    reportFile,
    JSON.stringify({ ranAt: new Date().toISOString(), samples, modes, auditScore, checks: audit.checks, promptSet: set, metrics, probes }, null, 2),
  );

  printSummary(set, auditScore, metrics, probes);
  const firstError = probes.find((p) => p.error)?.error;
  if (firstError) console.log(`\nFirst error: ${firstError}`);
  console.log(`\nFull report (raw answers + grades): ${reportFile}`);
  if (values.owner) {
    await uploadRun(reportFile, values.owner);
    console.log(`Uploaded to ${values.owner}'s dashboard.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
