/**
 * Uploads probe runs to the reports bucket so they show on the owner's dashboard.
 *
 *   npx tsx scripts/upload-run.ts --owner you@example.com [runs/<file>.json ...]
 *
 * With no files, uploads every run in runs/. The owner must already have an account on the site. Uses your local
 * AWS credentials and reads the bucket and user pool from the deployed GeoStack's outputs.
 */
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { CognitoIdentityProviderClient, ListUsersCommand } from "@aws-sdk/client-cognito-identity-provider";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { isRunFileName, summarizeRun, type RunFile } from "../lib/visibility/report";

const STACK = "GeoStack";
const REGION = "us-east-1";

async function stackOutputs(): Promise<Record<string, string>> {
  const res = await new CloudFormationClient({ region: REGION }).send(new DescribeStacksCommand({ StackName: STACK }));
  return Object.fromEntries((res.Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey ?? "", o.OutputValue ?? ""]));
}

/** Runs are stored under the owner's Cognito user id, which stays the same if they change their email. */
async function ownerId(userPoolId: string, email: string): Promise<string> {
  if (!/^[^\s"@]+@[^\s"@]+$/.test(email)) throw new Error(`"${email}" isn't an email address.`);
  const res = await new CognitoIdentityProviderClient({ region: REGION }).send(
    new ListUsersCommand({ UserPoolId: userPoolId, Filter: `email = "${email.toLowerCase()}"`, Limit: 2 }),
  );
  const sub = res.Users?.[0]?.Attributes?.find((a) => a.Name === "sub")?.Value;
  if (!sub) throw new Error(`No account for ${email}. Sign up on the site first.`);
  return sub;
}

/** Uploads the full run and its summary, and returns the summary's key. */
export async function uploadRun(file: string, ownerEmail: string): Promise<string> {
  const outputs = await stackOutputs();
  const bucket = outputs.ReportsBucketName;
  if (!bucket || !outputs.UserPoolId) throw new Error(`${STACK} has no reports bucket yet. Deploy the stack first.`);
  const sub = await ownerId(outputs.UserPoolId, ownerEmail);

  const id = basename(file, ".json");
  const text = readFileSync(file, "utf8");
  const summary = summarizeRun(id, JSON.parse(text) as RunFile);
  const s3 = new S3Client({ region: REGION });
  const put = (key: string, body: string) =>
    s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: "application/json" }));
  await put(`users/${sub}/runs/${id}.json`, text);
  const key = `users/${sub}/summaries/${id}.json`;
  await put(key, JSON.stringify(summary));
  return key;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ options: { owner: { type: "string" } }, allowPositionals: true });
  if (!values.owner) throw new Error("Pass --owner <email> of the account the runs belong to.");
  const files = positionals.length
    ? positionals
    : readdirSync("runs").filter(isRunFileName).map((f) => join("runs", f));
  if (!files.length) throw new Error("No runs to upload in runs/.");
  for (const file of files) {
    await uploadRun(file, values.owner);
    console.log(`Uploaded ${file}`);
  }
}

if (process.argv[1] && basename(process.argv[1]).startsWith("upload-run")) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
