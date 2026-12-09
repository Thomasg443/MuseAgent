/**
 * Double helix that holds the hero's right column, drifting upward in a seamless loop.
 * Each rung marks where a review will attach.
 */

const HEIGHT = 560;
const WIDTH = 240;
const AMPLITUDE = 78;
const TURNS = 2.25;
const RUNGS = 18;
// One full turn. The strand is drawn one turn taller than the viewport and slides up by exactly
// this much, so the last frame matches the first. RUNGS / TURNS must be a whole number.
const PERIOD = HEIGHT / TURNS;
const DRAWN = HEIGHT + PERIOD;

function offsetAt(y: number, phase = 0) {
  return AMPLITUDE * Math.sin((y / HEIGHT) * TURNS * 2 * Math.PI + phase);
}

function strandPath(phase: number) {
  const points: string[] = [];
  for (let y = 0; y <= DRAWN; y += 4) {
    const x = WIDTH / 2 + offsetAt(y, phase);
    points.push(`${points.length ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  return points.join(" ");
}

export function Helix() {
  const spacing = HEIGHT / RUNGS;
  const rungs = Array.from({ length: Math.ceil(DRAWN / spacing) }, (_, i) => {
    const y = (i + 0.5) * spacing;
    const offset = offsetAt(y);
    return { y, x1: WIDTH / 2 + offset, x2: WIDTH / 2 - offset };
  });

  return (
    <svg
      className="helix"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      style={{ "--helix-period": `${PERIOD}px` } as React.CSSProperties}
      aria-hidden
    >
      <g className="helix-flow">
        {rungs.map((r) => (
          <line key={r.y} x1={r.x1} y1={r.y} x2={r.x2} y2={r.y} className="helix-rung" />
        ))}
        <path d={strandPath(Math.PI)} className="helix-strand helix-strand-back" />
        <path d={strandPath(0)} className="helix-strand" />
      </g>
    </svg>
  );
}
