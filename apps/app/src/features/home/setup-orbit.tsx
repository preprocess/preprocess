import { useId } from "react";

// The setup meter (PRE-184): the Home hero's orbit with one pearl per setup
// step on the middle ring. Done steps are lit and joined by an arc, the
// current one breathes at the head of the dashed track, and the core
// brightens with progress. Geometry matches Today's orbit (home-orbit.tsx).

const GEOMETRY = {
  desktop: {
    w: 1096,
    h: 300,
    cx: 810,
    cy: 166,
    r0: 62,
    gap: 42,
    ringStart: 150,
    ringGap: 24,
    rFade: 380,
    s: 1,
  },
  mobile: {
    w: 358,
    h: 400,
    cx: 258,
    cy: 164,
    r0: 34,
    gap: 24,
    ringStart: 90,
    ringGap: 14,
    rFade: 205,
    s: 0.7,
  },
} as const;

const LIGHT = "251,247,240";
const START = -105;
const SWEEP = 270;

export function SetupOrbit({
  size,
  total,
  done,
  live,
  className,
}: Readonly<{
  size: keyof typeof GEOMETRY;
  total: number;
  done: number;
  /** The first agent just went live: its pearl is large and glowing. */
  live: boolean;
  className?: string;
}>) {
  const g = GEOMETRY[size];
  const id = useId().replaceAll(":", "") + size;
  const radii = [0, 1, 2].map((i) => g.r0 + i * g.gap);
  const r = radii[1];
  const all = done >= total;
  const progress = total ? Math.min(1, done / total) : 0;
  const core = all ? 0.62 : 0.06 + progress * 0.42;
  const point = (radius: number, deg: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [g.cx + radius * Math.cos(a), g.cy + radius * Math.sin(a)] as const;
  };
  const arc = (radius: number, from: number, to: number) => {
    const [x0, y0] = point(radius, from);
    const [x1, y1] = point(radius, to);
    return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${radius} ${radius} 0 ${to - from > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  };
  const angle = (i: number) =>
    total > 1 ? START + (i * SWEEP) / (total - 1) : START;
  const rings: number[] = [];
  for (let ring = g.ringStart; ring < g.rFade; ring += g.ringGap)
    rings.push(ring);
  const litTo = done > 0 ? angle(Math.min(done, total) - 1) : START;
  const [ax, ay] = point(r, START);
  const [bx, by] = point(r, litTo);
  const ref = (name: string) => `url(#${id}${name})`;
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      height={g.h}
      viewBox={`0 0 ${g.w} ${g.h}`}
      width={g.w}
    >
      <defs>
        <radialGradient cx="38%" cy="32%" id={`${id}pearl`} r="70%">
          <stop offset="0" stopColor="#fff" />
          <stop offset="1" stopColor="#e6e2d8" />
        </radialGradient>
        <radialGradient id={`${id}core`}>
          <stop offset="0" stopColor="#fbf7f0" stopOpacity={core} />
          <stop offset="0.4" stopColor="#fbf7f0" stopOpacity={core * 0.35} />
          <stop offset="1" stopColor="#fbf7f0" stopOpacity="0" />
        </radialGradient>
        <radialGradient
          cx={g.cx}
          cy={g.cy}
          gradientUnits="userSpaceOnUse"
          id={`${id}fade`}
          r={g.rFade}
        >
          <stop offset="0.3" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.42" stopColor="#fff" />
          <stop offset="0.7" stopColor="#fff" stopOpacity="0.5" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <mask id={`${id}mask`}>
          <rect fill={ref("fade")} height={g.h} width={g.w} />
        </mask>
        <filter height="200%" id={`${id}glow`} width="200%" x="-50%" y="-50%">
          <feGaussianBlur stdDeviation={4 * g.s} />
        </filter>
        <filter height="500%" id={`${id}halo`} width="500%" x="-200%" y="-200%">
          <feGaussianBlur stdDeviation={10 * g.s} />
        </filter>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={`${id}arc`}
          x1={ax}
          x2={bx}
          y1={ay}
          y2={by}
        >
          <stop offset="0" stopColor="#fbf7f0" stopOpacity="0.25" />
          <stop offset="1" stopColor="#fbf7f0" stopOpacity="0.95" />
        </linearGradient>
      </defs>
      <g mask={ref("mask")}>
        {rings.map((ring) => (
          <circle
            cx={g.cx}
            cy={g.cy}
            key={ring}
            r={ring}
            stroke={`rgba(${LIGHT},${0.05 + progress * 0.04})`}
          />
        ))}
      </g>
      <circle
        cx={g.cx}
        cy={g.cy}
        fill={ref("core")}
        r={g.r0 * (1.4 + progress * 0.5)}
      />
      {done > 0 ? (
        <circle
          cx={g.cx}
          cy={g.cy}
          fill={ref("pearl")}
          opacity={Math.min(1, 0.45 + core)}
          r={(3 + progress * 2) * g.s}
        />
      ) : null}
      {radii.map((radius) => (
        <circle
          cx={g.cx}
          cy={g.cy}
          key={radius}
          r={radius}
          stroke={`rgba(${LIGHT},${0.045 + progress * 0.03})`}
          strokeWidth={3 * g.s}
        />
      ))}
      {all ? null : (
        <path
          d={arc(r, litTo, START + SWEEP)}
          stroke={`rgba(${LIGHT},0.28)`}
          strokeDasharray={`${2 * g.s} ${7 * g.s}`}
          strokeLinecap="round"
          strokeWidth={1.5 * g.s}
        />
      )}
      {done > 1 ? (
        <>
          <path
            d={arc(r, START, litTo)}
            filter={ref("glow")}
            opacity="0.8"
            stroke={ref("arc")}
            strokeLinecap="round"
            strokeWidth={3 * g.s}
          />
          <path
            d={arc(r, START, litTo)}
            stroke={ref("arc")}
            strokeLinecap="round"
            strokeWidth={2 * g.s}
          />
        </>
      ) : null}
      {Array.from({ length: total }, (_, i) => {
        const [x, y] = point(r, angle(i));
        if (i < done) {
          const big = live && i === 0;
          return (
            <g key={i}>
              <circle
                cx={x}
                cy={y}
                fill="#fbf7f0"
                filter={ref("halo")}
                opacity={big ? 0.5 : 0.28}
                r={(big ? 8 : 5.5) * 2.4 * g.s}
              />
              <circle
                cx={x}
                cy={y}
                fill={ref("pearl")}
                r={(big ? 7.5 : 5.5) * g.s}
              />
            </g>
          );
        }
        if (i === done)
          return (
            <g key={i}>
              <circle
                className="home-orbit-rest"
                cx={x}
                cy={y}
                fill="#fbf7f0"
                filter={ref("halo")}
                opacity={0.22}
                r={6 * 2.4 * g.s}
              />
              <circle cx={x} cy={y} fill={ref("pearl")} r={6 * g.s} />
            </g>
          );
        return (
          <circle
            cx={x}
            cy={y}
            fill={`rgba(${LIGHT},0.32)`}
            key={i}
            r={2.5 * g.s}
          />
        );
      })}
    </svg>
  );
}
