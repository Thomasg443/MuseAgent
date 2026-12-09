"use client";

import { useEffect, useMemo, useState } from "react";
import type { RunSummary } from "@/lib/visibility/report";
import type { ProbeMode, Rate, VisibilityMetrics } from "@/lib/visibility/types";
import { useAuth } from "../auth";
import { SiteHeader } from "../site-header";

const MODE_LABEL: Record<ProbeMode, string> = { search: "With web search", memory: "From memory" };
const STATUS_LABEL = { pass: "Pass", warn: "Improve", fail: "Fail" } as const;

const pct = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${Math.round(x * 100)}%`);
const runDate = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

type Load = { state: "idle" | "loading" } | { state: "error"; message: string } | { state: "ok"; runs: RunSummary[] };

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="card tile">
      <p className="tile-label">{label}</p>
      <p className="tile-value">{value}</p>
      {note && <p className="muted small">{note}</p>}
    </div>
  );
}

/** Mention rate per run, one line per mode, with each point's likely range shaded. */
function TrendChart({ runs }: { runs: RunSummary[] }) {
  const width = 640;
  const height = 220;
  const m = { top: 16, right: 44, bottom: 28, left: 40 };
  const modes: ProbeMode[] = ["search", "memory"];
  const times = runs.map((r) => new Date(r.ranAt).getTime());
  let [t0, t1] = [Math.min(...times), Math.max(...times)];
  if (t0 === t1) [t0, t1] = [t0 - 3 * 864e5, t1 + 3 * 864e5];
  const x = (t: number) => m.left + ((t - t0) / (t1 - t0)) * (width - m.left - m.right);
  const y = (v: number) => m.top + (1 - v) * (height - m.top - m.bottom);
  const series = modes
    .map((mode) => ({
      mode,
      pts: runs
        .filter((r) => r.metrics.visibility[mode])
        .map((r) => ({ t: new Date(r.ranAt).getTime(), rate: r.metrics.visibility[mode]!.mentionRate })),
    }))
    .filter((s) => s.pts.length);
  const ticks = runs.length > 1 ? runs.map((r) => new Date(r.ranAt).getTime()) : [times[0]];
  const label = series
    .map((s) => `${MODE_LABEL[s.mode]}: ${s.pts.map((p) => pct(p.rate.rate)).join(", ")}`)
    .join("; ");

  return (
    <figure className="trend">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Mention rate by run. ${label}`}>
        {[0, 0.25, 0.5, 0.75, 1].map((v) => (
          <g key={v}>
            <line x1={m.left} x2={width - m.right} y1={y(v)} y2={y(v)} className="grid" />
            <text x={m.left - 8} y={y(v)} dy="0.35em" textAnchor="end" className="axis">{v * 100}%</text>
          </g>
        ))}
        {ticks.map((t) => (
          <text key={t} x={x(t)} y={height - 8} textAnchor="middle" className="axis">
            {new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
          </text>
        ))}
        {series.map((s) => (
          <g key={s.mode} className={`series series-${s.mode}`}>
            <path
              className="band"
              d={`M${s.pts.map((p) => `${x(p.t)},${y(p.rate.high)}`).join("L")}L${[...s.pts].reverse().map((p) => `${x(p.t)},${y(p.rate.low)}`).join("L")}Z`}
            />
            {s.pts.length > 1 && <path className="line" d={`M${s.pts.map((p) => `${x(p.t)},${y(p.rate.rate)}`).join("L")}`} />}
            {s.pts.map((p) => (
              <circle key={p.t} cx={x(p.t)} cy={y(p.rate.rate)} r={5}>
                <title>{`${MODE_LABEL[s.mode]}: ${pct(p.rate.rate)} (range ${pct(p.rate.low)}–${pct(p.rate.high)}, ${p.rate.n} answers)`}</title>
              </circle>
            ))}
            <text x={x(s.pts.at(-1)!.t) + 9} y={y(s.pts.at(-1)!.rate.rate)} dy="0.35em" className="end-label">
              {pct(s.pts.at(-1)!.rate.rate)}
            </text>
          </g>
        ))}
      </svg>
      <figcaption className="legend">
        <span><i className="swatch series-search" /> With web search</span>
        <span><i className="swatch series-memory" /> From memory</span>
      </figcaption>
    </figure>
  );
}

function Bars({ rows, empty }: { rows: { name: string; rate: number; you?: boolean }[]; empty: string }) {
  if (!rows.length) return <p className="muted">{empty}</p>;
  const max = Math.max(...rows.map((r) => r.rate), 0.01);
  return (
    <ul className="bars">
      {rows.map((r) => (
        <li key={r.name} className={r.you ? "you" : undefined}>
          <span className="bar-name" title={r.name}>{r.name}</span>
          <span className="bar-track"><span className="bar-fill" style={{ width: `${(r.rate / max) * 100}%` }} /></span>
          <span className="bar-value">{pct(r.rate)}</span>
        </li>
      ))}
    </ul>
  );
}

function Dots({ hits, n }: { hits: number; n: number }) {
  return (
    <span className="dots" aria-hidden>
      {Array.from({ length: n }, (_, i) => <i key={i} className={i < hits ? "on" : undefined} />)}
    </span>
  );
}

function QuestionsTable({ run }: { run: RunSummary }) {
  const search = run.metrics.visibility.search?.perPrompt ?? [];
  const memory = run.metrics.visibility.memory?.perPrompt ?? [];
  const intent = new Map(run.promptSet.prompts.map((p) => [p.id, p.intent]));
  const ids = [...new Set([...search, ...memory].map((p) => p.promptId))];
  const rows = ids.map((id) => {
    const s = search.find((p) => p.promptId === id);
    const mem = memory.find((p) => p.promptId === id);
    const main: Rate | undefined = s?.mentionRate ?? mem?.mentionRate;
    const share = main && main.n ? main.hits / main.n : 0;
    return {
      id,
      text: (s ?? mem)!.text,
      intent: intent.get(id),
      s,
      mem,
      share,
      status: share === 0 ? "fail" : share < 0.5 ? "warn" : "pass",
    } as const;
  });
  rows.sort((a, b) => a.share - b.share || a.id.localeCompare(b.id));
  const STATUS = { fail: "Missing", warn: "Weak", pass: "Strong" } as const;

  return (
    <div className="table-wrap">
      <table className="questions">
        <thead>
          <tr>
            <th>Status</th>
            <th>Question</th>
            <th>Type</th>
            <th>Mentioned, search</th>
            <th>Mentioned, memory</th>
            <th>Cited</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={`check-${r.status}`}>
              <td><span className="badge">{STATUS[r.status]}</span></td>
              <td className="q">{r.text}</td>
              <td className="muted">{r.intent}</td>
              <td className="n">{r.s ? <>{r.s.mentionRate.hits}<Dots hits={r.s.mentionRate.hits} n={r.s.mentionRate.n} /></> : "—"}</td>
              <td className="n">{r.mem ? <>{r.mem.mentionRate.hits}<Dots hits={r.mem.mentionRate.hits} n={r.mem.mentionRate.n} /></> : "—"}</td>
              <td className="n">{r.s ? `${r.s.citationRate.hits} of ${r.s.citationRate.n}` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RunView({ run, history }: { run: RunSummary; history: RunSummary[] }) {
  const available = run.modes;
  const [mode, setMode] = useState<ProbeMode>(available.includes("search") ? "search" : available[0]);
  const vis: VisibilityMetrics | undefined = run.metrics.visibility[mode];
  const search = run.metrics.visibility.search;
  const memory = run.metrics.visibility.memory;
  const perception = run.metrics.perception.search ?? run.metrics.perception.memory;
  const brand = run.promptSet.brand;
  const site = run.promptSet.domain;
  const totalCost = Object.values(run.costUsd).reduce((a, b) => a + (b ?? 0), 0);
  const failing = run.checks.filter((c) => c.status !== "pass").sort((a, b) => (a.status === "fail" ? -1 : 1) - (b.status === "fail" ? -1 : 1));

  const rivals = vis
    ? [
        ...vis.competitors.slice(0, 10).map((c) => ({ name: c.name, rate: c.rate })),
        { name: brand, rate: vis.mentionRate.rate, you: true },
      ].sort((a, b) => b.rate - a.rate)
    : [];
  const cited = vis
    ? vis.citedDomains.slice(0, 10).map((d) => ({
        name: d.domain,
        rate: d.answers / Math.max(1, vis.answers),
        you: d.domain === site || d.domain.endsWith(`.${site}`),
      }))
    : [];

  return (
    <div className="results">
      <p className="takeaway">
        With web search, Claude mentions <strong>{brand}</strong> in <strong>{pct(search?.mentionRate.rate)}</strong> of answers
        to questions that don’t name it.{" "}
        {memory ? <>From memory alone, it’s <strong>{pct(memory.mentionRate.rate)}</strong>.</> : "Memory mode wasn’t run."}
      </p>

      <section className="tiles" aria-label="Headline figures">
        <Tile label="Mentioned, with web search" value={pct(search?.mentionRate.rate)}
          note={search ? `Likely range ${pct(search.mentionRate.low)}–${pct(search.mentionRate.high)}` : "Not run"} />
        <Tile label="Top recommendation" value={pct(search?.topPickRate.rate)} note="Named first or as the best pick" />
        <Tile label="Site cited as a source" value={pct(search?.citationRate.rate)} note="Answers linking to the site" />
        <Tile label="Mentioned, from memory" value={pct(memory?.mentionRate.rate)} note={memory ? "What Claude learned in training" : "Not run"} />
        <Tile label="Facts stated correctly" value={perception?.accuracy.n ? pct(perception.accuracy.rate) : "—"} note="When asked about the site by name" />
        <Tile label="Technical audit score" value={`${run.auditScore}`} note="Out of 100" />
      </section>

      <section>
        <h2>Mention rate over time</h2>
        <p className="muted">Share of answers that mention the site, for questions that don’t name it. Each run adds a point.</p>
        <TrendChart runs={history} />
      </section>

      <section>
        <h2>Which questions find the site</h2>
        <p className="muted">
          Gaps first. A question where the site is missing even with web search is a good candidate for a page that answers it.
        </p>
        <QuestionsTable run={run} />
      </section>

      <section>
        <div className="section-head">
          <h2>Who gets mentioned, and what Claude cites</h2>
          {available.length > 1 && (
            <div className="segmented" role="group" aria-label="Answer mode">
              {available.map((m) => (
                <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>{MODE_LABEL[m]}</button>
              ))}
            </div>
          )}
        </div>
        <div className="two-col">
          <div className="card">
            <h3>Brands mentioned</h3>
            <Bars rows={rivals} empty="No brands were named." />
          </div>
          <div className="card">
            <h3>Websites cited</h3>
            <Bars rows={cited} empty="No answers in this mode cited a website." />
          </div>
        </div>
      </section>

      <section>
        <h2>Technical fixes</h2>
        {failing.length === 0 ? (
          <p className="muted">Every check passed.</p>
        ) : (
          <ul className="checks card">
            {failing.map((c) => (
              <li key={c.id} className={`check check-${c.status}`}>
                <span className="badge">{STATUS_LABEL[c.status]}</span>
                <div>
                  <p className="check-title">{c.title}</p>
                  <p className="muted">{c.detail}</p>
                  {c.fix && <p className="muted"><strong>Fix:</strong> {c.fix}</p>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="muted small">
        Run of {runDate(run.ranAt)} · {run.samples} answers per question · {run.modes.map((m) => MODE_LABEL[m].toLowerCase()).join(" and ")} · about $
        {totalCost.toFixed(2)} in answer calls (grading not included)
      </p>
    </div>
  );
}

export default function Dashboard() {
  const auth = useAuth();
  const [load, setLoad] = useState<Load>({ state: "idle" });
  const [site, setSite] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);

  useEffect(() => {
    if (!auth.ready) return;
    // `npm run dev` has no sign-in config; its local route serves runs/ directly.
    if (auth.available && !auth.token) return;
    setLoad({ state: "loading" });
    fetch("/api/reports", { headers: auth.token ? { "x-id-token": auth.token } : {} })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? "Couldn’t load your reports.");
        setLoad({ state: "ok", runs: data.runs ?? [] });
      })
      .catch((err) => setLoad({ state: "error", message: err instanceof Error ? err.message : "Couldn’t load your reports." }));
  }, [auth.ready, auth.available, auth.token]);

  const runs = load.state === "ok" ? load.runs : [];
  const sites = useMemo(() => [...new Set(runs.map((r) => r.promptSet.domain))].sort(), [runs]);
  const currentSite = site && sites.includes(site) ? site : (runs.at(-1)?.promptSet.domain ?? null);
  const history = runs.filter((r) => r.promptSet.domain === currentSite);
  const run = history.find((r) => r.id === runId) ?? history.at(-1);

  return (
    <>
      <SiteHeader auth={auth} />
      <main className="dashboard">
        <div className="dashboard-head">
          <div>
            <h1>AI visibility</h1>
            <p className="muted">How Claude answers questions about your sites, from each probe run.</p>
          </div>
          {runs.length > 0 && (
            <div className="pickers">
              <label>
                <span className="muted small">Site</span>
                <select value={currentSite ?? ""} onChange={(e) => { setSite(e.target.value); setRunId(null); }}>
                  {sites.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <label>
                <span className="muted small">Run</span>
                <select value={run?.id ?? ""} onChange={(e) => setRunId(e.target.value)}>
                  {[...history].reverse().map((r) => <option key={r.id} value={r.id}>{runDate(r.ranAt)}</option>)}
                </select>
              </label>
            </div>
          )}
        </div>

        {!auth.ready || load.state === "loading" ? (
          <p className="muted">Loading your reports…</p>
        ) : auth.available && !auth.user ? (
          <div className="card empty">
            <p>Sign in to see the probe runs on your account.</p>
            <button type="button" className="primary" onClick={auth.signIn}>Sign in</button>
          </div>
        ) : load.state === "error" ? (
          <p className="error" role="alert">{load.message}</p>
        ) : !run ? (
          <div className="card empty">
            <p>No runs on your account yet.</p>
            <p className="muted">
              Run a probe with <code>--owner {auth.user?.email ?? "you@example.com"}</code>, or upload earlier runs with{" "}
              <code>npx tsx scripts/upload-run.ts --owner {auth.user?.email ?? "you@example.com"}</code>.
            </p>
          </div>
        ) : (
          <RunView key={run.id} run={run} history={history} />
        )}
      </main>
    </>
  );
}
