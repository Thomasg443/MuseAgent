"use client";

import { useState } from "react";
import type { AnalysisResult, Check, CheckCategory, Recommendation } from "@/lib/types";
import { useAuth } from "./auth";
import { Helix } from "./helix";

const CATEGORY_ORDER: CheckCategory[] = [
  "AI crawler access",
  "Discoverability",
  "Structured data",
  "Content & readability",
  "Trust signals",
];

const STATUS_LABEL = { pass: "Pass", warn: "Improve", fail: "Fail" } as const;

/** CloudFront signs /api requests to the Lambda origin, which requires the payload hash for POSTs. */
async function sha256Hex(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function scoreLabel(score: number) {
  if (score >= 80) return "Well optimized";
  if (score >= 55) return "Partially optimized";
  return "Needs work";
}

function ScoreRing({ score }: { score: number }) {
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const tone = score >= 80 ? "good" : score >= 55 ? "ok" : "bad";
  return (
    <div className={`score score-${tone}`}>
      <svg viewBox="0 0 120 120" aria-hidden>
        <circle cx="60" cy="60" r={radius} className="track" />
        <circle
          cx="60"
          cy="60"
          r={radius}
          className="value"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - score / 100)}
        />
      </svg>
      <div className="score-text">
        <strong>{score}</strong>
        <span>/ 100</span>
      </div>
    </div>
  );
}

function CheckRow({ check }: { check: Check }) {
  return (
    <li className={`check check-${check.status}`}>
      <span className="badge">{STATUS_LABEL[check.status]}</span>
      <div>
        <p className="check-title">{check.title}</p>
        <p className="muted">{check.detail}</p>
      </div>
    </li>
  );
}

function RecommendationCard({ rec, index }: { rec: Recommendation; index: number }) {
  return (
    <article className="rec">
      <header>
        <span className="rec-num">{index + 1}</span>
        <h3>{rec.title}</h3>
        <span className={`priority priority-${rec.priority}`}>{rec.priority}</span>
      </header>
      <p className="muted rec-category">{rec.category}</p>
      <p>{rec.why}</p>
      {rec.steps.length > 0 && (
        <ol className="steps">
          {rec.steps.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      )}
      {rec.example && (
        <details>
          <summary>Example</summary>
          <pre>{rec.example}</pre>
        </details>
      )}
    </article>
  );
}

export default function Home() {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const auth = useAuth();

  async function analyze(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const body = JSON.stringify({ url });
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-amz-content-sha256": await sha256Hex(body) },
        body,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  const counts = result
    ? {
        pass: result.checks.filter((c) => c.status === "pass").length,
        warn: result.checks.filter((c) => c.status === "warn").length,
        fail: result.checks.filter((c) => c.status === "fail").length,
      }
    : null;

  return (
    <>
      <header className="site-header">
        <a href="/" className="wordmark">NeuraLocus</a>
        <nav>
          <a href="#about">About us</a>
          {auth.ready && auth.available && (auth.user ? (
            <>
              <span className="signed-in">{auth.user.email}</span>
              <button type="button" className="nav-button" onClick={auth.signOut}>Sign out</button>
            </>
          ) : (
            <button type="button" className="nav-button" onClick={auth.signIn}>Sign in</button>
          ))}
        </nav>
      </header>

      <section className="hero">
        <div className="hero-inner">
          <div className="hero-copy">
            <h1>Get your site cited by AI search.</h1>
            <p className="lede">
              Paste a URL. We check how ChatGPT, Claude, Perplexity and Google AI Overviews crawl and read it,
              then give you a ranked list of fixes.
            </p>
            <form onSubmit={analyze} className="url-form">
              <input
                type="text"
                inputMode="url"
                placeholder="yourcompany.com"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                required
                disabled={loading}
                aria-label="Website URL"
              />
              <button type="submit" disabled={loading || !url.trim()}>
                {loading ? "Checking…" : "Check my site"}
              </button>
            </form>
            {loading && <p className="status">Crawling the site and writing recommendations. This can take up to a minute.</p>}
            {error && <p className="error" role="alert">{error}</p>}
          </div>
          <div className="helix-slot">
            <Helix />
          </div>
        </div>
      </section>

      <main>
        {result && counts && (
          <div className="results">
            <section className="card overview">
              <ScoreRing score={result.score} />
              <div>
                <p className="score-label">{scoreLabel(result.score)}</p>
                <h2 className="overview-url">{result.url}</h2>
                <p>{result.summary}</p>
                <p className="muted">
                  {counts.pass} passed · {counts.warn} to improve · {counts.fail} failed
                </p>
              </div>
            </section>

            {result.notice && <p className="notice">{result.notice}</p>}

            <section>
              <h2>
                Recommendations{" "}
                <span className="muted small">{result.source === "claude" ? "· written by Claude" : "· rule-based"}</span>
              </h2>
              {result.recommendations.length === 0 ? (
                <p className="muted">Nothing to fix. Nice work.</p>
              ) : (
                <div className="recs">
                  {result.recommendations.map((rec, i) => (
                    <RecommendationCard key={i} rec={rec} index={i} />
                  ))}
                </div>
              )}
            </section>

            <section>
              <h2>Technical checks</h2>
              <div className="check-groups">
                {CATEGORY_ORDER.map((category) => {
                  const items = result.checks.filter((c) => c.category === category);
                  if (items.length === 0) return null;
                  return (
                    <div className="card" key={category}>
                      <h3>{category}</h3>
                      <ul className="checks">
                        {items.map((c) => (
                          <CheckRow key={c.id} check={c} />
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        )}

        <section id="about" className="about">
          <h2>About us</h2>
          <p>
            More and more people ask an AI assistant instead of scrolling through search results. If those assistants can&rsquo;t
            read your site, you don&rsquo;t get mentioned. NeuraLocus shows you what they see and what to change.
          </p>
          <p>
            We&rsquo;re a small team building tools for generative engine optimization. Every check here comes from how
            AI crawlers actually fetch, parse and quote pages, and the plan is written for the people who will make
            the changes.
          </p>
        </section>
      </main>
    </>
  );
}
