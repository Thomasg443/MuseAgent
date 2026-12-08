# GEO: LLM SEO Auditor

Enter a website URL and get a score plus prioritized recommendations for how to get the site found,
understood and cited by AI search and answer engines (ChatGPT, Claude, Perplexity, Copilot,
Google AI Overviews).

## How it works

1. **Technical checks** (`lib/audit.ts`) fetch the page, `robots.txt`, `llms.txt` and `sitemap.xml`, and
   check AI crawler access, indexing directives, structured data, heading structure, server-rendered
   content, trust signals and more. These produce the 0–100 score.
2. **Recommendations** (`lib/recommend.ts`) send the check results and a content snapshot to Claude
   (`claude-opus-5-5`, structured JSON output) for a tailored action plan. Without an API key, or if the
   call fails, rule-based recommendations are returned instead.

Outbound fetches go through `lib/safe-fetch.ts`, which blocks private/internal addresses (SSRF protection),
caps response size and re-validates every redirect.

## Layout

| Path | What |
| --- | --- |
| `app/` | Next.js UI, built as a static export (`out/`) for S3 |
| `app/api/analyze/route.dev.ts` | API route used only by `npm run dev` |
| `lambda/analyze.ts` | The same API as an AWS Lambda handler (deployed by `infra/`) |
| `lib/` | Shared audit, recommendation and fetch logic |

## Local development

```sh
npm install
cp .env.example .env.local   # optional: add your Anthropic API key
npm run dev                  # http://localhost:3000
```

`npm run build` produces the static site in `out/`. Deploy with the CDK app in [`infra/`](infra).
