import type Anthropic from "@anthropic-ai/sdk";
import type { ProbeMode, ProbeResult } from "./types";

const MAX_CONTINUATIONS = 3;

/**
 * Asks Claude one question the way a user would: a fresh conversation with no system prompt and no hint
 * that it's a test. Refusals are recorded as data rather than retried on another model.
 */
export async function runProbe(
  client: Anthropic,
  question: string,
  mode: ProbeMode,
  model = "claude-opus-5-5",
): Promise<Omit<ProbeResult, "promptId" | "sample">> {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: question }];
  const content: Anthropic.ContentBlock[] = [];
  const usage = { inputTokens: 0, outputTokens: 0, webSearches: 0 };
  let stopReason: string | null = null;

  for (let turn = 0; turn <= MAX_CONTINUATIONS; turn++) {
    const response = await client.messages.create({
      model,
      max_tokens: 16000,
      messages,
      // The basic search tool, not web_search_20260209: with dynamic filtering Claude reads results through code
      // execution and the answer carries no citations, which the citation metrics need.
      ...(mode === "search" ? { tools: [{ type: "web_search_20250305" as const, name: "web_search" as const, max_uses: 5 }] } : {}),
    });
    content.push(...response.content);
    usage.inputTokens += response.usage.input_tokens;
    usage.outputTokens += response.usage.output_tokens;
    usage.webSearches += response.usage.server_tool_use?.web_search_requests ?? 0;
    stopReason = response.stop_reason;
    // The server-side search loop can pause; resend the turn so far and it resumes.
    if (response.stop_reason !== "pause_turn") break;
    messages.splice(1, messages.length - 1, { role: "assistant", content: [...content] });
  }

  const text: string[] = [];
  const cited = new Set<string>();
  const searched = new Set<string>();
  for (const block of content) {
    if (block.type === "text") {
      text.push(block.text);
      for (const c of block.citations ?? []) if (c.type === "web_search_result_location") cited.add(c.url);
    } else if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
      for (const r of block.content) searched.add(r.url);
    }
  }

  const answer = text.join("").trim();
  // Links written into the answer count as citations too (memory-mode answers can include them).
  for (const url of answer.match(/https?:\/\/[^\s)\]>"'`]+/g) ?? []) cited.add(url.replace(/[.,;:!?]+$/, ""));

  return { mode, text: answer, citedUrls: [...cited], searchedUrls: [...searched], stopReason, usage };
}
