import { spring } from "@preprocess/ui/lib/springs";
import { motion, useReducedMotion } from "motion/react";
import { useId } from "react";

// Today's orbit (PRE-180): the Home hero art, after Design's hero-orbit.js.
// Hairline rings, three orbits with a lit arc each, a pearl per eight running
// cases and a core that brightens with what finished today. Drawn on the
// sign-in panel's recipe (auth-panel.css: .pp-rings, .pp-track, .pp-arc,
// .pp-bead); the field and grain come from .pp-panel behind it.

type Geometry = {
  readonly w: number;
  readonly h: number;
  readonly cx: number;
  readonly cy: number;
  readonly r0: number;
  readonly gap: number;
  readonly ringStart: number;
  readonly ringGap: number;
  readonly rFade: number;
  readonly s: number;
};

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
} as const satisfies Record<string, Geometry>;

const LIGHT = "251,247,240";
const ENDS = [40, 150, 265] as const;
/** Where pearls sit, by orbit and angle: the arc ends, then behind them. */
const SLOTS = [
  [2, ENDS[2]],
  [1, ENDS[1]],
  [0, ENDS[0]],
  [2, ENDS[2] - 48],
  [1, ENDS[1] - 56],
  [0, ENDS[0] - 64],
] as const;
/** Seconds per revolution, inner orbits a little faster. */
const REVOLUTION = [80, 90, 100] as const;

export type OrbitVariant = "live" | "zero" | "loading";

export function OrbitArt({
  size,
  variant,
  running,
  done,
  className,
}: Readonly<{
  size: keyof typeof GEOMETRY;
  variant: OrbitVariant;
  running: number;
  done: number;
  className?: string;
}>) {
  const g = GEOMETRY[size];
  const id = useId().replaceAll(":", "");
  const reduced = useReducedMotion() ?? false;
  const lit = variant === "live";
  const core = lit ? Math.min(0.6, 0.22 + done / 800) : 0;
  const radii = [0, 1, 2].map((i) => g.r0 + i * g.gap);
  const pearls = lit ? Math.min(6, Math.ceil(running / 8)) : 0;
  const origin = { transformOrigin: `${g.cx}px ${g.cy}px` };

  const point = (r: number, deg: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [g.cx + r * Math.cos(a), g.cy + r * Math.sin(a)] as const;
  };
  const arc = (r: number, from: number, to: number) => {
    const [x0, y0] = point(r, from);
    const [x1, y1] = point(r, to);
    return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  };
  const rings: number[] = [];
  for (let r = g.ringStart; r < g.rFade; r += g.ringGap) rings.push(r);

  const pearl = (
    x: number,
    y: number,
    r: number,
    halo: number,
    rest = false,
  ) => (
    <>
      <circle
        className={rest ? "home-orbit-rest" : undefined}
        cx={x}
        cy={y}
        fill="#fbf7f0"
        filter={`url(#${id}halo)`}
        opacity={halo}
        r={r * 2.4}
      />
      <circle cx={x} cy={y} fill={`url(#${id}pearl)`} r={r} />
    </>
  );

  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      height={g.h}
      pointerEvents="none"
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
          <rect fill={`url(#${id}fade)`} height={g.h} width={g.w} />
        </mask>
        <filter height="200%" id={`${id}glow`} width="200%" x="-50%" y="-50%">
          <feGaussianBlur stdDeviation={4 * g.s} />
        </filter>
        <filter height="500%" id={`${id}halo`} width="500%" x="-200%" y="-200%">
          <feGaussianBlur stdDeviation={10 * g.s} />
        </filter>
        {radii.map((r, i) => {
          const [x1, y1] = point(r, ENDS[i] - 130);
          const [x2, y2] = point(r, ENDS[i]);
          return (
            <linearGradient
              gradientUnits="userSpaceOnUse"
              id={`${id}arc${i}`}
              key={r}
              x1={x1}
              x2={x2}
              y1={y1}
              y2={y2}
            >
              <stop offset="0" stopColor="#fbf7f0" stopOpacity="0" />
              <stop offset="0.55" stopColor="#fbf7f0" stopOpacity="0.2" />
              <stop offset="1" stopColor="#fbf7f0" stopOpacity="0.95" />
            </linearGradient>
          );
        })}
      </defs>
      <g mask={`url(#${id}mask)`}>
        {rings.map((r) => (
          <circle
            cx={g.cx}
            cy={g.cy}
            key={r}
            r={r}
            stroke={`rgba(${LIGHT},${lit ? 0.09 : 0.06})`}
          />
        ))}
      </g>
      {lit ? (
        <motion.g
          animate={{ opacity: 1 }}
          initial={reduced ? false : { opacity: 0 }}
          transition={{ ...spring.slow, delay: reduced ? 0 : 0.3 }}
        >
          <circle cx={g.cx} cy={g.cy} fill={`url(#${id}core)`} r={g.r0 * 1.5} />
          <circle
            cx={g.cx}
            cy={g.cy}
            fill={`url(#${id}pearl)`}
            opacity={Math.min(1, 0.5 + core)}
            r={4 * g.s}
          />
        </motion.g>
      ) : null}
      {radii.map((r) => (
        <circle
          cx={g.cx}
          cy={g.cy}
          key={r}
          r={r}
          stroke={`rgba(${LIGHT},${lit ? 0.07 : 0.045})`}
          strokeWidth={3 * g.s}
        />
      ))}
      {lit
        ? radii.map((r, i) => {
            const d = arc(r, ENDS[i] - 130, ENDS[i]);
            const mine = SLOTS.slice(0, pearls).flatMap(([orbit, angle], j) =>
              orbit === i ? [{ angle, j }] : [],
            );
            return (
              <motion.g
                animate={reduced ? undefined : { rotate: 360 }}
                key={r}
                style={origin}
                transition={{
                  repeat: Infinity,
                  ease: "linear",
                  duration: REVOLUTION[i],
                }}
              >
                <motion.g
                  animate={{ rotate: 0, opacity: 1 }}
                  initial={reduced ? false : { rotate: -40, opacity: 0 }}
                  style={origin}
                  transition={spring.slow}
                >
                  <path
                    d={d}
                    filter={`url(#${id}glow)`}
                    opacity="0.8"
                    stroke={`url(#${id}arc${i})`}
                    strokeLinecap="round"
                    strokeWidth={3 * g.s}
                  />
                  <path
                    d={d}
                    stroke={`url(#${id}arc${i})`}
                    strokeLinecap="round"
                    strokeWidth={2 * g.s}
                  />
                  {mine.map(({ angle, j }) => {
                    const [x, y] = point(r, angle);
                    return (
                      <motion.g
                        animate={{ opacity: 1 }}
                        initial={reduced ? false : { opacity: 0 }}
                        key={j}
                        transition={{ ...spring.slow, delay: j * 0.03 }}
                      >
                        {pearl(x, y, (j < 3 ? 6 : 4.5) * g.s, 0.28)}
                      </motion.g>
                    );
                  })}
                </motion.g>
              </motion.g>
            );
          })
        : null}
      {variant === "zero" ? (
        <>
          <path
            d={arc(radii[1], -105, 25)}
            stroke={`rgba(${LIGHT},0.28)`}
            strokeDasharray={`${2 * g.s} ${7 * g.s}`}
            strokeLinecap="round"
            strokeWidth={1.5 * g.s}
          />
          {pearl(...point(radii[1], -105), 6 * g.s, 0.22, true)}
        </>
      ) : null}
    </svg>
  );
}
