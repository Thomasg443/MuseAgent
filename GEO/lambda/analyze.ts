import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import type { LambdaFunctionURLEvent, LambdaFunctionURLResult } from "aws-lambda";
import { analyze } from "../lib/analyze";

const secrets = new SecretsManagerClient({});
let keyLoaded: Promise<void> | null = null;

/** Loads the Anthropic API key from Secrets Manager once per cold start. */
function loadApiKey(): Promise<void> {
  const secretId = process.env.ANTHROPIC_SECRET_ARN;
  if (!secretId || process.env.ANTHROPIC_API_KEY) return Promise.resolve();
  return secrets
    .send(new GetSecretValueCommand({ SecretId: secretId }))
    .then((res) => {
      const value = res.SecretString?.trim();
      // The stack creates the secret with a placeholder; treat that as "not configured".
      if (value && value.startsWith("sk-ant-")) process.env.ANTHROPIC_API_KEY = value;
    })
    .catch((err) => {
      console.error("Couldn't read Anthropic API key secret", err);
      keyLoaded = null;
    });
}

function json(statusCode: number, body: unknown): LambdaFunctionURLResult {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    body: JSON.stringify(body),
  };
}

export async function handler(event: LambdaFunctionURLEvent): Promise<LambdaFunctionURLResult> {
  if (event.requestContext.http.method !== "POST") {
    return json(405, { error: "Use POST." });
  }

  keyLoaded ??= loadApiKey();
  await keyLoaded;

  let body: unknown;
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body ?? "", "base64").toString("utf8") : event.body;
    body = JSON.parse(raw || "{}");
  } catch {
    return json(400, { error: "Request body must be JSON." });
  }

  try {
    const result = await analyze(body);
    return json(result.status, result.body);
  } catch (err) {
    console.error("Unhandled error", err);
    return json(500, { error: "Something went wrong analyzing that site." });
  }
}
