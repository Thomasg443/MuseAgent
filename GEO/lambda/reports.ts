import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import type { LambdaFunctionURLEvent, LambdaFunctionURLResult } from "aws-lambda";
import { CognitoJwtVerifier } from "aws-jwt-verify";

/**
 * GET /api/reports: the signed-in user's probe run summaries, oldest first.
 * The browser sends its Cognito ID token in `x-id-token` (CloudFront's origin signing owns `Authorization`).
 * Runs live under users/<sub>/summaries/ in the reports bucket, uploaded by scripts/upload-run.ts.
 */

const s3 = new S3Client({});
const BUCKET = process.env.REPORTS_BUCKET ?? "";
const verifier = CognitoJwtVerifier.create({
  userPoolId: process.env.USER_POOL_ID ?? "",
  clientId: process.env.USER_POOL_CLIENT_ID ?? "",
  tokenUse: "id",
});

function json(statusCode: number, body: unknown): LambdaFunctionURLResult {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    body: JSON.stringify(body),
  };
}

async function listKeys(prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix, ContinuationToken: token }));
    for (const o of res.Contents ?? []) if (o.Key?.endsWith(".json")) keys.push(o.Key);
    token = res.NextContinuationToken;
  } while (token);
  return keys;
}

export async function handler(event: LambdaFunctionURLEvent): Promise<LambdaFunctionURLResult> {
  if (event.requestContext.http.method !== "GET") return json(405, { error: "Use GET." });

  let sub: string;
  try {
    sub = (await verifier.verify(event.headers["x-id-token"] ?? "")).sub;
  } catch {
    return json(401, { error: "Sign in to see your reports." });
  }

  try {
    const keys = await listKeys(`users/${sub}/summaries/`);
    const runs = await Promise.all(
      keys.map(async (Key) => {
        const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key }));
        return JSON.parse(await res.Body!.transformToString());
      }),
    );
    runs.sort((a, b) => String(a.ranAt).localeCompare(String(b.ranAt)));
    return json(200, { runs });
  } catch (err) {
    console.error("Couldn't read reports", err);
    return json(500, { error: "Couldn't load your reports. Try again in a minute." });
  }
}
