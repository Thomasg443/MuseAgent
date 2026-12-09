// Local development only: `npm run dev` serves every run in runs/ without sign-in.
// Production builds are a static export, and CloudFront sends /api/reports to the Lambda in lambda/reports.ts.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { NextResponse } from "next/server";
import { isRunFileName, summarizeRun, type RunFile } from "@/lib/visibility/report";

export const runtime = "nodejs";

export async function GET() {
  const dir = join(process.cwd(), "runs");
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter(isRunFileName);
  } catch {
    // No runs/ folder yet.
  }
  const runs = files
    .map((f) => summarizeRun(basename(f, ".json"), JSON.parse(readFileSync(join(dir, f), "utf8")) as RunFile))
    .sort((a, b) => a.ranAt.localeCompare(b.ranAt));
  return NextResponse.json({ runs });
}
