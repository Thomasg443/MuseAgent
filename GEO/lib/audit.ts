import * as cheerio from "cheerio";
import { safeFetch, tryFetch, type FetchedResource } from "./safe-fetch";
import type { Check, PageSnapshot } from "./types";

/** AI crawlers worth allowing, split by what blocking them costs you. */
const AI_BOTS = [
  { agent: "OAI-SearchBot", owner: "ChatGPT search", search: true },
  { agent: "ChatGPT-User", owner: "ChatGPT browsing", search: true },
  { agent: "Claude-SearchBot", owner: "Claude search", search: true },
  { agent: "Claude-User", owner: "Claude browsing", search: true },
  { agent: "PerplexityBot", owner: "Perplexity", search: true },
  { agent: "Bingbot", owner: "Bing / Copilot", search: true },
  { agent: "Googlebot", owner: "Google AI Overviews", search: true },
  { agent: "GPTBot", owner: "OpenAI training", search: false },
  { agent: "ClaudeBot", owner: "Anthropic training", search: false },
  { agent: "Google-Extended", owner: "Gemini training", search: false },
  { agent: "Applebot-Extended", owner: "Apple Intelligence", search: false },
  { agent: "CCBot", owner: "Common Crawl", search: false },
];

interface RobotsGroup {
  agents: string[];
  rules: { allow: boolean; path: string }[];
}

function parseRobots(text: string): { groups: RobotsGroup[]; sitemaps: string[] } {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && current) {
      if (value) current.rules.push({ allow: key === "allow", path: value });
      lastWasAgent = false;
    } else if (key === "sitemap") {
      sitemaps.push(value);
    }
  }
  return { groups, sitemaps };
}

/** True when the agent is barred from the site root under robots.txt matching rules. */
function isBlocked(groups: RobotsGroup[], agent: string): boolean {
  const name = agent.toLowerCase();
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && name.includes(a)));
  const applicable = specific.length > 0 ? specific : groups.filter((g) => g.agents.includes("*"));
  const rules = applicable.flatMap((g) => g.rules).filter((r) => "/".startsWith(r.path.replace(/\*$/, "")) || r.path === "/*");
  if (rules.length === 0) return false;
  const longest = Math.max(...rules.map((r) => r.path.length));
  return !rules.filter((r) => r.path.length === longest).some((r) => r.allow);
}

function looksLikeText(res: FetchedResource | null): res is FetchedResource {
  if (!res) return false;
  const type = res.headers.get("content-type") ?? "";
  return !type.includes("text/html") && !/^\s*</.test(res.body) && res.body.trim().length > 0;
}

export interface AuditOutput {
  finalUrl: string;
  checks: Check[];
  snapshot: PageSnapshot;
}

export async function auditSite(inputUrl: string): Promise<AuditOutput> {
  const page = await safeFetch(inputUrl);
  if (page.status === 401 || page.status === 403 || page.status === 429) {
    throw new Error(
      `The site refused our request (HTTP ${page.status}). It likely blocks automated visitors, which may also block AI crawlers. Check your CDN or firewall bot settings.`,
    );
  }
  if (page.status >= 400) {
    throw new Error(`The site responded with HTTP ${page.status}.`);
  }
  const origin = new URL(page.url).origin;
  const [robotsRes, llmsRes, sitemapRes] = await Promise.all([
    tryFetch(`${origin}/robots.txt`),
    tryFetch(`${origin}/llms.txt`),
    tryFetch(`${origin}/sitemap.xml`),
  ]);

  const $ = cheerio.load(page.body);
  const checks: Check[] = [];

  // --- AI crawler access -------------------------------------------------
  const robots = looksLikeText(robotsRes) ? parseRobots(robotsRes.body) : { groups: [], sitemaps: [] };
  const blocked = AI_BOTS.filter((b) => isBlocked(robots.groups, b.agent));
  const blockedSearch = blocked.filter((b) => b.search);
  const blockedTraining = blocked.filter((b) => !b.search);
  checks.push({
    id: "robots-search-bots",
    category: "AI crawler access",
    title: "AI search & answer engines can crawl the site",
    status: blockedSearch.length === 0 ? "pass" : "fail",
    detail:
      blockedSearch.length === 0
        ? "robots.txt doesn't block the crawlers that power ChatGPT search, Claude, Perplexity, Copilot or Google AI Overviews."
        : `robots.txt blocks: ${blockedSearch.map((b) => `${b.agent} (${b.owner})`).join(", ")}.`,
    fix: "Add explicit `User-agent: <bot>` / `Allow: /` groups for these crawlers in robots.txt, and check your CDN/WAF (e.g. Cloudflare bot rules) isn't blocking them too.",
    weight: 3,
  });
  checks.push({
    id: "robots-training-bots",
    category: "AI crawler access",
    title: "AI training crawlers",
    status: blockedTraining.length === 0 ? "pass" : "warn",
    detail:
      blockedTraining.length === 0
        ? "Training crawlers (GPTBot, ClaudeBot, Google-Extended, …) are allowed, so your brand can be learned by future models."
        : `Blocked: ${blockedTraining.map((b) => b.agent).join(", ")}. This is a business choice, but it limits how well future models know your brand.`,
    fix: "If brand visibility matters more than content licensing, allow GPTBot, ClaudeBot and Google-Extended.",
    weight: 1,
  });

  // --- Discoverability ---------------------------------------------------
  checks.push({
    id: "llms-txt",
    category: "Discoverability",
    title: "llms.txt file",
    status: looksLikeText(llmsRes) ? "pass" : "warn",
    detail: looksLikeText(llmsRes)
      ? `Found /llms.txt (${llmsRes.body.length.toLocaleString()} characters).`
      : "No /llms.txt found. It's an emerging convention that gives LLMs a curated Markdown map of your most important pages.",
    fix: "Publish /llms.txt: an H1 with your brand name, a one-paragraph summary, then Markdown link lists to your key product, pricing, docs and FAQ pages.",
    weight: 1,
  });
  const hasSitemap =
    robots.sitemaps.length > 0 || (!!sitemapRes && /<(urlset|sitemapindex)/i.test(sitemapRes.body));
  checks.push({
    id: "sitemap",
    category: "Discoverability",
    title: "XML sitemap",
    status: hasSitemap ? "pass" : "fail",
    detail: hasSitemap ? "A sitemap is available to crawlers." : "No sitemap at /sitemap.xml or in robots.txt.",
    fix: "Generate an XML sitemap with accurate <lastmod> dates and reference it from robots.txt with a `Sitemap:` line.",
    weight: 2,
  });
  const metaRobots = ($('meta[name="robots"]').attr("content") ?? "").toLowerCase();
  const xRobots = (page.headers.get("x-robots-tag") ?? "").toLowerCase();
  const directives = `${metaRobots} ${xRobots}`;
  const restrictive = ["noindex", "nosnippet", "noai", "noimageai"].filter((d) => directives.includes(d));
  checks.push({
    id: "meta-robots",
    category: "Discoverability",
    title: "No indexing or snippet restrictions",
    status: restrictive.length === 0 ? "pass" : "fail",
    detail:
      restrictive.length === 0
        ? "No noindex / nosnippet directives on the page."
        : `Page sends restrictive directives: ${restrictive.join(", ")}. AI engines may not quote or cite it.`,
    fix: "Remove noindex/nosnippet from pages you want cited; use `data-nosnippet` only on specific elements.",
    weight: 3,
  });
  checks.push({
    id: "https",
    category: "Discoverability",
    title: "Served over HTTPS",
    status: page.url.startsWith("https://") ? "pass" : "fail",
    detail: page.url.startsWith("https://") ? "The final URL uses HTTPS." : "The page is served over plain HTTP.",
    fix: "Serve the site over HTTPS and redirect HTTP to it.",
    weight: 2,
  });

  // --- Structured data ---------------------------------------------------
  const jsonLdTypes = new Set<string>();
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const collect = (node: unknown): void => {
        if (Array.isArray(node)) return node.forEach(collect);
        if (node && typeof node === "object") {
          const obj = node as Record<string, unknown>;
          const t = obj["@type"];
          (Array.isArray(t) ? t : [t]).forEach((x) => typeof x === "string" && jsonLdTypes.add(x));
          if (obj["@graph"]) collect(obj["@graph"]);
        }
      };
      collect(JSON.parse($(el).text()));
    } catch {
      // Malformed JSON-LD is reported below as missing.
    }
  });
  const types = [...jsonLdTypes];
  const hasOrg = types.some((t) => /Organization|LocalBusiness|Corporation|Person/i.test(t));
  checks.push({
    id: "schema-org",
    category: "Structured data",
    title: "Organization / entity schema",
    status: hasOrg ? "pass" : "fail",
    detail: hasOrg
      ? `Entity markup found (${types.join(", ")}).`
      : types.length
        ? `JSON-LD found (${types.join(", ")}) but no Organization entity.`
        : "No JSON-LD structured data on the page.",
    fix: "Add Organization JSON-LD with name, url, logo, description and `sameAs` links to LinkedIn, Wikipedia, Crunchbase, etc. so models can resolve your brand as one entity.",
    weight: 2,
  });
  const hasRich = types.some((t) => /FAQPage|Product|Article|BlogPosting|HowTo|Service|SoftwareApplication|Review/i.test(t));
  checks.push({
    id: "schema-content",
    category: "Structured data",
    title: "Content-level schema (FAQ, Product, Article…)",
    status: hasRich ? "pass" : "warn",
    detail: hasRich ? "Content schema present." : "No FAQPage, Product, Article, Service or similar markup.",
    fix: "Mark up the page's main content with the matching schema type (Product with offers, FAQPage for Q&A, Article with author and datePublished).",
    weight: 1,
  });

  // --- Content & readability ---------------------------------------------
  const title = $("title").first().text().trim();
  const description = ($('meta[name="description"]').attr("content") ?? "").trim();
  checks.push({
    id: "title-description",
    category: "Content & readability",
    title: "Title and meta description",
    status: title && description.length >= 50 ? "pass" : title ? "warn" : "fail",
    detail: `Title: ${title ? `"${title}"` : "missing"}. Description: ${description ? `${description.length} characters` : "missing"}.`,
    fix: "Write a specific title and a 120–160 character description that states plainly what you do and for whom: models often reuse this as the summary of your page.",
    weight: 2,
  });

  const headings: PageSnapshot["headings"] = [];
  $("h1, h2, h3").each((_, el) => {
    const text = $(el).text().replace(/\s+/g, " ").trim();
    if (text) headings.push({ level: Number(el.tagName.slice(1)), text: text.slice(0, 140) });
  });
  const h1Count = headings.filter((h) => h.level === 1).length;
  const h2Count = headings.filter((h) => h.level === 2).length;
  checks.push({
    id: "headings",
    category: "Content & readability",
    title: "Clear heading structure",
    status: h1Count === 1 && h2Count >= 2 ? "pass" : h1Count === 0 ? "fail" : "warn",
    detail: `${h1Count} H1, ${h2Count} H2 headings.`,
    fix: "Use exactly one H1 naming what the page is about and descriptive H2s for each section, so models can chunk and quote sections cleanly.",
    weight: 2,
  });
  const questionHeadings = headings.filter((h) => h.text.endsWith("?")).length;
  checks.push({
    id: "question-headings",
    category: "Content & readability",
    title: "Answers to real questions",
    status: questionHeadings >= 2 ? "pass" : "warn",
    detail: `${questionHeadings} question-style headings found.`,
    fix: "Add sections phrased as the questions buyers ask (\"How much does X cost?\") followed by a direct one or two sentence answer.",
    weight: 1,
  });

  const scriptCount = $("script").length;
  $("script, style, noscript, svg, template, iframe").remove();
  const text = $("body").text().replace(/\s+/g, " ").trim();
  const wordCount = text ? text.split(" ").length : 0;
  checks.push({
    id: "server-rendered",
    category: "Content & readability",
    title: "Content visible without JavaScript",
    status: wordCount >= 300 ? "pass" : wordCount >= 100 ? "warn" : "fail",
    detail: `${wordCount.toLocaleString()} words in the raw HTML (${scriptCount} script tags). Most AI crawlers don't run JavaScript.`,
    fix: "Server-render or pre-render your main content (SSR/SSG) so it's present in the initial HTML response.",
    weight: 3,
  });
  const hasStructuredContent = $("ul li, ol li").length >= 3 || $("table").length > 0;
  checks.push({
    id: "lists-tables",
    category: "Content & readability",
    title: "Scannable lists or tables",
    status: hasStructuredContent ? "pass" : "warn",
    detail: hasStructuredContent ? "Page uses lists or tables." : "No meaningful lists or tables found.",
    fix: "Present features, specs, pricing and comparisons as lists or HTML tables; models extract these far more reliably than prose.",
    weight: 1,
  });

  // --- Trust signals -----------------------------------------------------
  const links = $("a[href]")
    .map((_, el) => `${$(el).attr("href")} ${$(el).text()}`.toLowerCase())
    .get();
  const hasAbout = links.some((l) => /about|company|team/.test(l));
  const hasContact = links.some((l) => /contact|mailto:/.test(l));
  checks.push({
    id: "about-contact",
    category: "Trust signals",
    title: "About and contact pages linked",
    status: hasAbout && hasContact ? "pass" : "warn",
    detail: `About page: ${hasAbout ? "yes" : "not found"}. Contact: ${hasContact ? "yes" : "not found"}.`,
    fix: "Link an About page (who you are, history, leadership) and a Contact page from the main navigation or footer.",
    weight: 1,
  });
  const hasFreshness =
    $('meta[property="article:modified_time"], meta[property="article:published_time"], time[datetime]').length > 0 ||
    /dateModified|datePublished/.test(page.body);
  checks.push({
    id: "freshness",
    category: "Trust signals",
    title: "Publish / update dates",
    status: hasFreshness ? "pass" : "warn",
    detail: hasFreshness ? "Dates are exposed to crawlers." : "No machine-readable publish or update date.",
    fix: "Expose dates via `<time datetime>` and `dateModified` in schema, and keep key pages genuinely updated; AI engines favour fresh sources.",
    weight: 1,
  });
  const hasOg = $('meta[property="og:title"]').length > 0 && $('meta[property="og:description"]').length > 0;
  const hasCanonical = $('link[rel="canonical"]').length > 0;
  checks.push({
    id: "canonical-og",
    category: "Trust signals",
    title: "Canonical URL and Open Graph tags",
    status: hasOg && hasCanonical ? "pass" : "warn",
    detail: `Canonical: ${hasCanonical ? "yes" : "missing"}. Open Graph: ${hasOg ? "yes" : "missing"}.`,
    fix: "Add a self-referencing canonical link and og:title / og:description / og:image tags.",
    weight: 1,
  });

  return {
    finalUrl: page.url,
    checks,
    snapshot: {
      finalUrl: page.url,
      title,
      description,
      headings: headings.slice(0, 40),
      jsonLdTypes: types,
      wordCount,
      textExcerpt: text.slice(0, 8000),
    },
  };
}

export function scoreChecks(checks: Check[]): number {
  const total = checks.reduce((sum, c) => sum + c.weight, 0);
  const earned = checks.reduce((sum, c) => sum + c.weight * (c.status === "pass" ? 1 : c.status === "warn" ? 0.5 : 0), 0);
  return Math.round((earned / total) * 100);
}
