// Local development only: `npm run dev` serves this route so the UI works without AWS.
// Production builds are a static export, and CloudFront sends /api/* to the Lambda in lambda/analyze.ts.
import { NextResponse } from "next/server";
import { analyze } from "@/lib/analyze";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const result = await analyze(body);
  return NextResponse.json(result.body, { status: result.status });
}
