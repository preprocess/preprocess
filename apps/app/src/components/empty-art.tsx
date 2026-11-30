import {
  createContext,
  useContext,
  useId,
  type CSSProperties,
  type ReactNode,
  type SVGProps,
} from "react";

import { cn } from "@preprocess/ui/lib/utils";

type ArtProps = Readonly<SVGProps<SVGSVGElement>>;

type Tone = "back" | "mid" | "front" | "sheet" | "well";

type BadgeIcon =
  "plus" | "check" | "arrow-up" | "arrow-right" | "play" | "lock" | "key";

const ArtIdContext = createContext<string>("art");

const ART_TOKENS = {
  "--art-base": "var(--surface-1, var(--background))",
  "--art-hi": "var(--surface-8, white)",
  "--art-back-top":
    "light-dark(color-mix(in oklab, var(--foreground) 13%, var(--art-base)), color-mix(in oklab, var(--foreground) 9%, var(--art-base)))",
  "--art-back-bot":
    "light-dark(color-mix(in oklab, var(--foreground) 19%, var(--art-base)), color-mix(in oklab, var(--foreground) 5%, var(--art-base)))",
  "--art-mid-top":
    "light-dark(color-mix(in oklab, var(--foreground) 8%, var(--art-base)), color-mix(in oklab, var(--foreground) 14%, var(--art-base)))",
  "--art-mid-bot":
    "light-dark(color-mix(in oklab, var(--foreground) 14%, var(--art-base)), color-mix(in oklab, var(--foreground) 8%, var(--art-base)))",
  "--art-front-top":
    "light-dark(var(--art-hi), color-mix(in oklab, var(--foreground) 20%, var(--art-base)))",
  "--art-front-bot":
    "light-dark(color-mix(in oklab, var(--foreground) 8%, var(--art-base)), color-mix(in oklab, var(--foreground) 12%, var(--art-base)))",
  "--art-well":
    "light-dark(color-mix(in oklab, var(--foreground) 15%, var(--art-base)), color-mix(in oklab, var(--foreground) 4%, var(--art-base)))",
  "--art-sheet-top":
    "light-dark(var(--art-hi), color-mix(in oklab, var(--foreground) 72%, var(--art-base)))",
  "--art-sheet-bot":
    "light-dark(color-mix(in oklab, var(--foreground) 5%, var(--art-base)), color-mix(in oklab, var(--foreground) 54%, var(--art-base)))",
  "--art-rim-hi":
    "light-dark(color-mix(in oklab, var(--art-hi) 92%, transparent), color-mix(in oklab, var(--foreground) 19%, transparent))",
  "--art-rim-lo":
    "light-dark(color-mix(in oklab, var(--foreground) 16%, transparent), color-mix(in oklab, var(--foreground) 6%, transparent))",
  "--art-glyph":
    "light-dark(color-mix(in oklab, var(--foreground) 66%, var(--art-base)), color-mix(in oklab, var(--foreground) 74%, var(--art-base)))",
  "--art-glyph-muted":
    "light-dark(color-mix(in oklab, var(--foreground) 38%, var(--art-base)), color-mix(in oklab, var(--foreground) 40%, var(--art-base)))",
  "--art-badge-top":
    "light-dark(color-mix(in oklab, var(--foreground) 64%, var(--art-base)), color-mix(in oklab, var(--foreground) 74%, var(--art-base)))",
  "--art-badge-bot":
    "light-dark(color-mix(in oklab, var(--foreground) 78%, var(--art-base)), color-mix(in oklab, var(--foreground) 56%, var(--art-base)))",
  "--art-badge-fg": "var(--art-base)",
  "--art-glass":
    "light-dark(color-mix(in oklab, var(--art-hi) 82%, transparent), color-mix(in oklab, var(--foreground) 19%, color-mix(in oklab, var(--art-base) 82%, transparent)))",
  "--art-dot-ring": "color-mix(in oklab, var(--foreground) 46%, transparent)",
  "--art-shadow":
    "light-dark(color-mix(in oklab, var(--foreground) 11%, transparent), color-mix(in oklab, black 50%, transparent))",
} as CSSProperties;

function artRefs(id: string) {
  return {
    id,
    sh: `url(#${id}-sh)`,
    bsh: `url(#${id}-bsh)`,
    rim: `url(#${id}-rim)`,
    badge: `url(#${id}-badge)`,
    fill: (tone: Tone) =>
      tone === "well" ? "var(--art-well)" : `url(#${id}-${tone})`,
  };
}

function useArtScope() {
  const rawId = useId();
  return artRefs(`ea-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`);
}

function useArt() {
  return artRefs(useContext(ArtIdContext));
}

function Art({
  artId,
  children,
  className,
  style,
  ...props
}: ArtProps & { readonly artId?: string }) {
  const fallback = useArtScope();
  const id = artId ?? fallback.id;
  return (
    <ArtIdContext.Provider value={id}>
      <svg
        aria-hidden="true"
        className={cn("size-[120px] shrink-0 text-foreground", className)}
        fill="none"
        style={{ ...ART_TOKENS, ...style }}
        viewBox="0 0 160 160"
        xmlns="http://www.w3.org/2000/svg"
        {...props}
      >
        <defs>
          <filter height="145%" id={`${id}-sh`} width="140%" x="-20%" y="-15%">
            <feDropShadow
              dx="0"
              dy="6"
              floodColor="var(--art-shadow)"
              stdDeviation="5.5"
            />
          </filter>
          <filter height="155%" id={`${id}-bsh`} width="150%" x="-25%" y="-20%">
            <feDropShadow
              dx="0"
              dy="3"
              floodColor="var(--art-shadow)"
              stdDeviation="3"
            />
          </filter>
          <linearGradient id={`${id}-back`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" style={{ stopColor: "var(--art-back-top)" }} />
            <stop offset="100%" style={{ stopColor: "var(--art-back-bot)" }} />
          </linearGradient>
          <linearGradient id={`${id}-mid`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" style={{ stopColor: "var(--art-mid-top)" }} />
            <stop offset="100%" style={{ stopColor: "var(--art-mid-bot)" }} />
          </linearGradient>
          <linearGradient id={`${id}-front`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" style={{ stopColor: "var(--art-front-top)" }} />
            <stop offset="100%" style={{ stopColor: "var(--art-front-bot)" }} />
          </linearGradient>
          <linearGradient id={`${id}-sheet`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" style={{ stopColor: "var(--art-sheet-top)" }} />
            <stop offset="100%" style={{ stopColor: "var(--art-sheet-bot)" }} />
          </linearGradient>
          <linearGradient id={`${id}-rim`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" style={{ stopColor: "var(--art-rim-hi)" }} />
            <stop offset="100%" style={{ stopColor: "var(--art-rim-lo)" }} />
          </linearGradient>
          <linearGradient id={`${id}-badge`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" style={{ stopColor: "var(--art-badge-top)" }} />
            <stop offset="100%" style={{ stopColor: "var(--art-badge-bot)" }} />
          </linearGradient>
        </defs>
        {children}
      </svg>
    </ArtIdContext.Provider>
  );
}

function ShadowGroup({ children }: { readonly children: ReactNode }) {
  const a = useArt();
  return <g filter={a.sh}>{children}</g>;
}

function CardRect({
  x,
  y,
  w,
  h,
  rx = 10,
  tone = "front",
}: {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly rx?: number;
  readonly tone?: Tone;
}) {
  const a = useArt();
  return (
    <rect
      fill={a.fill(tone)}
      height={h}
      rx={rx}
      stroke={tone === "well" ? "var(--art-rim-lo)" : a.rim}
      strokeWidth={tone === "well" ? 1 : 1.2}
      width={w}
      x={x}
      y={y}
    />
  );
}

function WindowCard({
  x,
  y,
  w,
  h,
  rx = 10,
  tone = "front",
  dots = 3,
  children,
}: {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly rx?: number;
  readonly tone?: Tone;
  readonly dots?: 2 | 3;
  readonly children?: ReactNode;
}) {
  return (
    <g>
      <CardRect h={h} rx={rx} tone={tone} w={w} x={x} y={y} />
      <path
        d={`M${x + 1} ${y + 14}H${x + w - 1}`}
        stroke="var(--art-rim-lo)"
        strokeWidth="1"
      />
      <circle cx={x + 9} cy={y + 7.5} fill="var(--art-glyph-muted)" r="1.8" />
      <circle
        cx={x + 15.5}
        cy={y + 7.5}
        fill="var(--art-glyph-muted)"
        r="1.8"
      />
      {dots === 3 ? (
        <circle
          cx={x + 22}
          cy={y + 7.5}
          fill="var(--art-glyph-muted)"
          r="1.8"
        />
      ) : null}
      {children}
    </g>
  );
}

function DocSheet({
  x,
  y,
  w,
  h,
  rx = 7,
  fold = 15,
  tone = "front",
  rotate,
  dashed = false,
  children,
}: {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly rx?: number;
  readonly fold?: number;
  readonly tone?: Tone;
  readonly rotate?: string;
  readonly dashed?: boolean;
  readonly children?: ReactNode;
}) {
  const a = useArt();
  const x2 = x + w;
  const y2 = y + h;
  const bodyPath = `M${x + rx} ${y}H${x2 - fold}L${x2} ${y + fold}V${y2 - rx}C${x2} ${y2 - rx * 0.45} ${x2 - rx * 0.45} ${y2} ${x2 - rx} ${y2}H${x + rx}C${x + rx * 0.45} ${y2} ${x} ${y2 - rx * 0.45} ${x} ${y2 - rx}V${y + rx}C${x} ${y + rx * 0.45} ${x + rx * 0.45} ${y} ${x + rx} ${y}Z`;
  const flapPath = `M${x2 - fold} ${y}V${y + fold - 3}C${x2 - fold} ${y + fold - 1.3} ${x2 - fold + 1.3} ${y + fold} ${x2 - fold + 3} ${y + fold}H${x2}`;
  return (
    <g transform={rotate}>
      <path
        d={bodyPath}
        fill={dashed ? "var(--art-well)" : a.fill(tone)}
        stroke={dashed ? "var(--art-dot-ring)" : a.rim}
        strokeDasharray={dashed ? "3.2 4.2" : undefined}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={dashed ? 1.4 : 1.2}
      />
      <path
        d={flapPath}
        fill={dashed ? "none" : a.fill("mid")}
        stroke={dashed ? "var(--art-dot-ring)" : "var(--art-rim-lo)"}
        strokeDasharray={dashed ? "2.6 3.6" : undefined}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.1"
      />
      {children}
    </g>
  );
}

function BadgeCircle({
  cx,
  cy,
  r = 20,
  icon,
}: {
  readonly cx: number;
  readonly cy: number;
  readonly r?: number;
  readonly icon: BadgeIcon;
}) {
  const a = useArt();
  return (
    <g filter={a.bsh}>
      <circle cx={cx} cy={cy} fill={a.badge} r={r} />
      {icon === "plus" ? (
        <path
          d={`M${cx - 7.5} ${cy}H${cx + 7.5}M${cx} ${cy - 7.5}V${cy + 7.5}`}
          stroke="var(--art-badge-fg)"
          strokeLinecap="round"
          strokeWidth="2.6"
        />
      ) : null}
      {icon === "check" ? (
        <path
          d={`M${cx - 7.5} ${cy + 0.5}L${cx - 2} ${cy + 6}L${cx + 8} ${cy - 5.5}`}
          stroke="var(--art-badge-fg)"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2.6"
        />
      ) : null}
      {icon === "arrow-up" ? (
        <path
          d={`M${cx} ${cy + 7.5}V${cy - 7}M${cx - 6} ${cy - 1.5}L${cx} ${cy - 7.5}L${cx + 6} ${cy - 1.5}`}
          stroke="var(--art-badge-fg)"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2.6"
        />
      ) : null}
      {icon === "arrow-right" ? (
        <path
          d={`M${cx - 7.5} ${cy}H${cx + 7}M${cx + 1.5} ${cy - 6}L${cx + 7.5} ${cy}L${cx + 1.5} ${cy + 6}`}
          stroke="var(--art-badge-fg)"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2.6"
        />
      ) : null}
      {icon === "play" ? (
        <path
          d={`M${cx - 4.5} ${cy - 7}L${cx + 7.5} ${cy}L${cx - 4.5} ${cy + 7}Z`}
          fill="var(--art-badge-fg)"
          stroke="var(--art-badge-fg)"
          strokeLinejoin="round"
          strokeWidth="1.6"
        />
      ) : null}
      {icon === "lock" ? (
        <g>
          <rect
            fill="var(--art-badge-fg)"
            height="12"
            rx="2.8"
            width="15.5"
            x={cx - 7.75}
            y={cy - 1.5}
          />
          <path
            d={`M${cx - 4.3} ${cy - 1.5}V${cy - 5}C${cx - 4.3} ${cy - 7.4} ${cx - 2.4} ${cy - 9.3} ${cx} ${cy - 9.3}C${cx + 2.4} ${cy - 9.3} ${cx + 4.3} ${cy - 7.4} ${cx + 4.3} ${cy - 5}V${cy - 1.5}`}
            stroke="var(--art-badge-fg)"
            strokeLinecap="round"
            strokeWidth="2.2"
          />
          <circle cx={cx} cy={cy + 3.2} fill={a.badge} r={1.6} />
          <path
            d={`M${cx} ${cy + 4.2}V${cy + 7}`}
            stroke={a.badge}
            strokeLinecap="round"
            strokeWidth="1.7"
          />
        </g>
      ) : null}
      {icon === "key" ? (
        <g transform={`rotate(45 ${cx} ${cy})`}>
          <circle cx={cx} cy={cy - 6} fill="var(--art-badge-fg)" r={5.4} />
          <circle cx={cx} cy={cy - 7} fill={a.badge} r={1.7} />
          <path
            d={`M${cx} ${cy - 1}V${cy + 9}M${cx} ${cy + 4}H${cx + 3.8}M${cx} ${cy + 8}H${cx + 3.4}`}
            stroke="var(--art-badge-fg)"
            strokeLinecap="round"
            strokeWidth="2.4"
          />
        </g>
      ) : null}
    </g>
  );
}

function UserBust({
  cx,
  cy,
  scale = 1,
  muted = false,
}: {
  readonly cx: number;
  readonly cy: number;
  readonly scale?: number;
  readonly muted?: boolean;
}) {
  const fill = muted ? "var(--art-glyph-muted)" : "var(--art-glyph)";
  const rHead = 7.2 * scale;
  const wSh = 14.5 * scale;
  const hSh = 11.5 * scale;
  const ySh = cy + 4 * scale;
  return (
    <g>
      <circle cx={cx} cy={cy - 6.5 * scale} fill={fill} r={rHead} />
      <path
        d={`M${cx - wSh} ${ySh + hSh}C${cx - wSh} ${ySh + 3 * scale} ${cx - 8.5 * scale} ${ySh} ${cx} ${ySh}C${cx + 8.5 * scale} ${ySh} ${cx + wSh} ${ySh + 3 * scale} ${cx + wSh} ${ySh + hSh}Z`}
        fill={fill}
      />
    </g>
  );
}

// ============================================================================
// 1. State Meanings (11 figures)
// ============================================================================

export const NothingCreatedArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={58} rx={10} tone="back" w={76} x={38} y={30} />
      <CardRect h={62} rx={11} tone="mid" w={88} x={32} y={42} />
      <CardRect h={66} rx={12} tone="front" w={100} x={26} y={56} />
      <path
        d="M44 78H92M44 92H76"
        stroke="var(--art-glyph-muted)"
        strokeLinecap="round"
        strokeWidth="2.4"
      />
    </ShadowGroup>
    <BadgeCircle cx={120} cy={114} icon="plus" />
  </Art>
);

export const FillsOnItsOwnArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={104} rx={22} tone="front" w={104} x={28} y={28} />
      {/* Incoming downward arrow */}
      <path
        d="M80 49V76M69 65.5L80 76.5L91 65.5"
        stroke="var(--art-glyph)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="4.6"
      />
      {/* Minimal U-notch tray */}
      <path
        d="M52 84H68L72 91H88L92 84H108V101C108 104.9 104.9 108 101 108H59C55.1 108 52 104.9 52 101V84Z"
        fill="var(--art-glyph)"
      />
      <path
        d="M52 84L57.5 72M108 84L102.5 72"
        stroke="var(--art-glyph)"
        strokeLinecap="round"
        strokeWidth="4.2"
      />
    </ShadowGroup>
  </Art>
);

export const NoResultsArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <g transform="rotate(-12 52 80)">
          <CardRect h={62} rx={8} tone="back" w={52} x={24} y={48} />
          <circle
            cx={35}
            cy={60}
            r={3.5}
            stroke="var(--art-glyph-muted)"
            strokeWidth="1.6"
          />
          <path
            d="M32 72H62M32 80H56M32 88H60"
            stroke="var(--art-glyph-muted)"
            strokeLinecap="round"
            strokeWidth="1.8"
          />
        </g>
        <DocSheet
          fold={12}
          h={64}
          rx={8}
          rotate="rotate(11 112 82)"
          tone="back"
          w={50}
          x={88}
          y={50}
        >
          <path
            d="M96 72H126M96 80H120M96 88H124"
            stroke="var(--art-glyph-muted)"
            strokeLinecap="round"
            strokeWidth="1.8"
          />
        </DocSheet>
        <CardRect h={68} rx={9} tone="mid" w={72} x={42} y={36} />
        <circle
          cx={54}
          cy={49}
          r={4}
          stroke="var(--art-glyph-muted)"
          strokeWidth="1.7"
        />
        <path
          d="M57 52L60 55M50 64H96M50 74H88M50 84H92"
          stroke="var(--art-glyph-muted)"
          strokeLinecap="round"
          strokeWidth="1.8"
        />
      </ShadowGroup>
      <g filter={a.bsh}>
        <path
          d="M104 98L127 121"
          stroke={a.badge}
          strokeLinecap="round"
          strokeWidth="9"
        />
        <path
          d="M98 92L106 100"
          stroke="var(--art-glyph)"
          strokeLinecap="round"
          strokeWidth="4.5"
        />
        <circle
          cx={84}
          cy={78}
          fill="var(--art-glass)"
          r={24}
          stroke={a.badge}
          strokeWidth="5.5"
        />
        <path
          d="M72 68C75 63.5 80.5 61 86 61.5"
          stroke="var(--art-rim-hi)"
          strokeLinecap="round"
          strokeWidth="2"
        />
      </g>
    </Art>
  );
};

export const AllCaughtUpArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={82} rx={10} tone="back" w={72} x={44} y={36} />
      <CardRect h={82} rx={10} tone="mid" w={72} x={39} y={32} />
      <CardRect h={82} rx={10} tone="front" w={74} x={33} y={28} />
      <path
        d="M45 50L49 54L56 46M45 68L49 72L56 64M45 86L49 90L56 82"
        stroke="var(--art-glyph)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2.2"
      />
      <path
        d="M64 50H93M64 68H89M64 86H84"
        stroke="var(--art-glyph-muted)"
        strokeLinecap="round"
        strokeWidth="2.2"
      />
    </ShadowGroup>
    <BadgeCircle cx={112} cy={108} icon="check" r={21} />
  </Art>
);

export const NothingSelectedArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={24} rx={7} tone="mid" w={104} x={28} y={32} />
      <rect
        fill="var(--art-glyph-muted)"
        height="10"
        rx="2.5"
        width="10"
        x="36"
        y="39"
      />
      <path
        d="M54 44H110"
        stroke="var(--art-glyph-muted)"
        strokeLinecap="round"
        strokeWidth="2.4"
      />

      <CardRect h={24} rx={7} tone="mid" w={104} x={28} y={104} />
      <rect
        fill="var(--art-glyph-muted)"
        height="10"
        rx="2.5"
        width="10"
        x="36"
        y="111"
      />
      <path
        d="M54 116H104"
        stroke="var(--art-glyph-muted)"
        strokeLinecap="round"
        strokeWidth="2.4"
      />
    </ShadowGroup>
    <rect
      fill="var(--art-glass)"
      height="28"
      rx="8"
      stroke="var(--art-dot-ring)"
      strokeDasharray="3.2 4"
      strokeWidth="1.5"
      width="110"
      x="25"
      y="66"
    />
    <rect
      height="10"
      rx="2.5"
      stroke="var(--art-glyph)"
      strokeWidth="1.6"
      width="10"
      x="36"
      y="75"
    />
    <path
      d="M54 80H116"
      stroke="var(--art-glyph)"
      strokeLinecap="round"
      strokeWidth="2.4"
    />
  </Art>
);

export const NotDeployedArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <path
          d="M38 40H106L118 56H26L38 40Z"
          fill={a.fill("mid")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
        <CardRect h={62} rx={9} tone="front" w={92} x={26} y={54} />
        <path
          d="M65 40H79V74C79 75.7 77.7 77 76 77H68C66.3 77 65 75.7 65 74V40Z"
          fill={a.fill("sheet")}
          stroke="var(--art-rim-lo)"
          strokeWidth="1"
        />
        <path
          d="M38 96H62M38 104H52"
          stroke="var(--art-glyph-muted)"
          strokeLinecap="round"
          strokeWidth="2.2"
        />
      </ShadowGroup>
      <BadgeCircle cx={116} cy={108} icon="arrow-up" r={21} />
    </Art>
  );
};

export const ComingSoonArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <path
          d="M54 36H106V46C106 60 92 70 84 78V82C92 90 106 100 106 114V124H54V114C54 100 68 90 76 82V78C68 70 54 60 54 46V36Z"
          fill={a.fill("mid")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.3"
        />
        <path
          d="M64 56C69 52 91 55 96 58C93 65 85 71 80 75C75 71 67 65 64 56Z"
          fill={a.fill("sheet")}
        />
        <path
          d="M62 120C65 109 73 101 80 101C87 101 95 109 98 120Z"
          fill={a.fill("sheet")}
        />
        <path
          d="M80 83V96"
          stroke="var(--art-glyph)"
          strokeDasharray="2 4"
          strokeLinecap="round"
          strokeWidth="2.2"
        />
        <CardRect h={9} rx={4.5} tone="front" w={64} x={48} y={29} />
        <CardRect h={9} rx={4.5} tone="front" w={64} x={48} y={122} />
      </ShadowGroup>
    </Art>
  );
};

export const GoneArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <g transform="translate(80 80) rotate(-45)">
          {/* Left broken chain link */}
          <path
            d="M-9 -16H-33A16 16 0 1 0 -33 16H-9A4.25 4.25 0 0 0 -9 7.5H-33A7.5 7.5 0 1 1 -33 -7.5H-9A4.25 4.25 0 0 0 -9 -16Z"
            fill={a.fill("mid")}
            stroke={a.rim}
            strokeLinejoin="round"
            strokeWidth="1.2"
          />
          {/* Right broken chain link */}
          <path
            d="M9 -16H33A16 16 0 1 1 33 16H9A4.25 4.25 0 0 1 9 7.5H33A7.5 7.5 0 1 0 33 -7.5H9A4.25 4.25 0 0 1 9 -16Z"
            fill={a.fill("front")}
            stroke={a.rim}
            strokeLinejoin="round"
            strokeWidth="1.2"
          />
          {/* Subtle separation ticks */}
          <path
            d="M0 -19V-26M-7 -17L-12 -23M0 19V26M7 17L12 23"
            stroke="var(--art-dot-ring)"
            strokeLinecap="round"
            strokeWidth="2"
          />
        </g>
      </ShadowGroup>
    </Art>
  );
};

export const CouldntLoadArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <path
          d="M44 108H116C127 108 135 100 135 89.5C135 80 128 72.3 118.8 71.2C116.2 55.6 102.8 44 86.5 44C72.6 44 60.8 52.6 56.2 64.8C54.3 64.3 52.3 64 50.2 64C36.8 64 26 74.8 26 88C26 99.5 33.8 108 44 108Z"
          fill={a.fill("front")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
      </ShadowGroup>
      {/* Clean cutout gap + diagonal slash */}
      <path
        d="M52 122L108 38"
        stroke="var(--art-base)"
        strokeLinecap="round"
        strokeWidth="10"
      />
      <path
        d="M52 122L108 38"
        stroke={a.badge}
        strokeLinecap="round"
        strokeWidth="5.2"
      />
    </Art>
  );
};

export const NoAccessArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <path
          d="M54 70V50C54 35.6 65.6 24 80 24C94.4 24 106 35.6 106 50V70H94V50C94 42.3 87.7 36 80 36C72.3 36 66 42.3 66 50V70H54Z"
          fill={a.fill("mid")}
          stroke={a.rim}
          strokeWidth="1.2"
        />
        <CardRect h={68} rx={20} tone="front" w={88} x={36} y={66} />
        <path
          d="M80 88C84.2 88 87.6 91.4 87.6 95.6C87.6 98.4 86.1 100.8 83.8 102.1V112C83.8 114.1 82.1 115.8 80 115.8C77.9 115.8 76.2 114.1 76.2 112V102.1C73.9 100.8 72.4 98.4 72.4 95.6C72.4 91.4 75.8 88 80 88Z"
          fill="var(--art-well)"
          stroke="var(--art-rim-lo)"
          strokeLinejoin="round"
          strokeWidth="1"
        />
      </ShadowGroup>
    </Art>
  );
};

export const NothingToPreviewArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <WindowCard h={84} rx={11} tone="front" w={108} x={26} y={38}>
        <rect
          fill="var(--art-well)"
          height="52"
          rx="6"
          stroke="var(--art-dot-ring)"
          strokeDasharray="3 4"
          strokeWidth="1.3"
          width="84"
          x="38"
          y="59"
        />
        <circle cx={56} cy={74} fill="var(--art-glyph-muted)" r={5} />
        <path
          d="M46 103L65 84L79 97L93 82L112 103Z"
          fill="var(--art-mid-bot)"
        />
      </WindowCard>
    </ShadowGroup>
  </Art>
);

// ============================================================================
// 2. Pages (3 figures)
// ============================================================================

export const PageNotFoundArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <CardRect h={110} rx={5} tone="back" w={10} x={75} y={25} />
        {/* Top right-pointing sign: flat left edge at x=46, arrow begins at x=114 */}
        <path
          d="M51 40H114L128 52L114 64H51C48.2 64 46 61.8 46 59V45C46 42.2 48.2 40 51 40Z"
          fill={a.fill("front")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
        {/* Bottom left-pointing sign: flat right edge at x=114, arrow begins at x=46 */}
        <path
          d="M109 76H46L32 88L46 100H109C111.8 100 114 97.8 114 95V81C114 78.2 111.8 76 109 76Z"
          fill={a.fill("mid")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
      </ShadowGroup>
    </Art>
  );
};

export const SomethingWentWrongArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <path
          d="M70.6 32.4C74.8 25.1 85.2 25.1 89.4 32.4L133.2 108.4C137.4 115.7 132.1 124.8 123.8 124.8H36.2C27.9 124.8 22.6 115.7 26.8 108.4L70.6 32.4Z"
          fill={a.fill("front")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.3"
        />
        <rect fill={a.badge} height="32" rx="4.5" width="9" x="75.5" y="56" />
        <circle cx="80" cy="102" fill={a.badge} r="5.2" />
      </ShadowGroup>
    </Art>
  );
};

export const SignedOutArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <CardRect h={96} rx={9} tone="back" w={72} x={38} y={28} />
        <CardRect h={84} rx={5} tone="well" w={58} x={45} y={34} />
        <path
          d="M45 34L84 44V128L45 118V34Z"
          fill={a.fill("front")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
        <circle cx={77} cy={84} fill="var(--art-glyph-muted)" r={2.2} />
      </ShadowGroup>
      <BadgeCircle cx={114} cy={110} icon="arrow-right" r={20} />
    </Art>
  );
};

// ============================================================================
// 3. Make & Connect (19 figures)
// ============================================================================

export const AgentsArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={96} rx={20} tone="front" w={96} x={26} y={28} />
      {/* Minimal sleek bot head pill with subtle side tabs */}
      <rect
        fill="var(--art-glyph)"
        height="13"
        rx="2.5"
        width="5"
        x="42"
        y="70.5"
      />
      <rect
        fill="var(--art-glyph)"
        height="13"
        rx="2.5"
        width="5"
        x="101"
        y="70.5"
      />
      <rect
        height="34"
        rx="17"
        stroke="var(--art-glyph)"
        strokeWidth="4"
        width="54"
        x="47"
        y="60"
      />
      <circle cx={64} cy={77} fill="var(--art-glyph)" r={4.2} />
      <circle cx={84} cy={77} fill="var(--art-glyph)" r={4.2} />
    </ShadowGroup>
    <BadgeCircle cx={116} cy={114} icon="plus" />
  </Art>
);

export const CasesArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <path
          d="M26 48C26 43.6 29.6 40 34 40H58C61.2 40 64 41.6 65.6 44.4L68 48H120C124.4 48 128 51.6 128 56V116C128 120.4 124.4 124 120 124H34C29.6 124 26 120.4 26 116V48Z"
          fill={a.fill("back")}
          stroke={a.rim}
          strokeWidth="1.2"
        />
        <DocSheet fold={13} h={62} rx={7} tone="sheet" w={72} x={41} y={30}>
          <path
            d="M52 46H92M52 54H78"
            stroke="var(--art-glyph-muted)"
            strokeLinecap="round"
            strokeWidth="2"
          />
        </DocSheet>
        <path
          d="M24 68C24 63.6 27.6 60 32 60H122C126.4 60 130 63.6 130 68V116C130 120.4 126.4 124 122 124H32C27.6 124 24 120.4 24 116V68Z"
          fill={a.fill("front")}
          stroke={a.rim}
          strokeWidth="1.2"
        />
        <path
          d="M38 96H72M38 106H56"
          stroke="var(--art-glyph-muted)"
          strokeLinecap="round"
          strokeWidth="2.2"
        />
      </ShadowGroup>
      <BadgeCircle cx={118} cy={114} icon="plus" />
    </Art>
  );
};

export const DeploymentsArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <g transform="rotate(45 76 78)">
          {/* Swept side fins */}
          <path
            d="M55 82L34 100L40 112L58 103Z"
            fill={a.fill("mid")}
            stroke={a.rim}
            strokeLinejoin="round"
            strokeWidth="1.2"
          />
          <path
            d="M97 82L118 100L112 112L94 103Z"
            fill={a.fill("mid")}
            stroke={a.rim}
            strokeLinejoin="round"
            strokeWidth="1.2"
          />
          {/* Rocket fuselage */}
          <path
            d="M76 20C94 37 100 62 97.5 98C97.2 103 93.2 107 88 107H64C58.8 107 54.8 103 54.5 98C52 62 58 37 76 20Z"
            fill={a.fill("front")}
            stroke={a.rim}
            strokeLinejoin="round"
            strokeWidth="1.2"
          />
          {/* Nose-cone seam */}
          <path
            d="M60 46Q76 52 92 46"
            stroke="var(--art-rim-lo)"
            strokeLinecap="round"
            strokeWidth="1.4"
          />
          {/* Porthole window */}
          <circle
            cx={76}
            cy={67}
            fill={a.fill("mid")}
            r={13}
            stroke={a.rim}
            strokeWidth="1.2"
          />
          <circle cx={76} cy={67} fill="var(--art-well)" r={8.5} />
          {/* Dorsal fin spine */}
          <rect
            fill={a.fill("mid")}
            height="26"
            rx="3.5"
            stroke={a.rim}
            strokeWidth="1.1"
            width="7"
            x="72.5"
            y="88"
          />
        </g>
      </ShadowGroup>
      <BadgeCircle cx={118} cy={114} icon="plus" />
    </Art>
  );
};

export const ApiKeysArt = (props: ArtProps) => {
  const a = useArtScope();
  const keyPath =
    "M-6.5 18.9V62L0 68.5L6 63V56.5L2 53L6.5 49.5V43.5L2 40L6.5 36.5V18.9A20 20 0 1 0 -6.5 18.9ZM8.2 -7A5.2 5.2 0 1 0 -2.2 -7A5.2 5.2 0 1 0 8.2 -7Z";
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        {/* Back key */}
        <g transform="translate(94 58) rotate(28)">
          <path
            d={keyPath}
            fill={a.fill("back")}
            fillRule="evenodd"
            stroke={a.rim}
            strokeLinejoin="round"
            strokeWidth="1.2"
          />
          <path
            d="M-2 22V58"
            stroke="var(--art-rim-lo)"
            strokeLinecap="round"
            strokeWidth="1.5"
          />
        </g>
        {/* Keyring loop */}
        <circle
          cx={88}
          cy={38}
          r={13.5}
          stroke="var(--art-glyph-muted)"
          strokeWidth="3.2"
        />
        {/* Front key */}
        <g transform="translate(72 52) rotate(44)">
          <path
            d={keyPath}
            fill={a.fill("front")}
            fillRule="evenodd"
            stroke={a.rim}
            strokeLinejoin="round"
            strokeWidth="1.2"
          />
          <path
            d="M-2 22V58"
            stroke="var(--art-rim-lo)"
            strokeLinecap="round"
            strokeWidth="1.6"
          />
        </g>
      </ShadowGroup>
      <BadgeCircle cx={118} cy={114} icon="plus" />
    </Art>
  );
};

export const WebhooksArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={96} rx={20} tone="front" w={96} x={26} y={28} />
      <g transform="translate(74 78)">
        {[0, 120, 240].map((deg) => (
          <g key={deg} transform={`rotate(${deg})`}>
            <circle cx={15.6} cy={9} fill="var(--art-glyph)" r={4.5} />
            <path
              d="M15.6 9H-4.6A11 11 0 0 1 -15.6 20A11 11 0 0 1 -23.38 1.22"
              stroke="var(--art-glyph)"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="4.2"
            />
          </g>
        ))}
      </g>
    </ShadowGroup>
    <BadgeCircle cx={116} cy={114} icon="plus" />
  </Art>
);

export const SecretsArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={76} rx={11} tone="front" w={100} x={26} y={38} />
      <CardRect h={24} rx={7} tone="well" w={72} x={40} y={64} />
      {[50, 63, 76, 89, 102].map((cx) => (
        <path
          d={`M${cx} 72V80M${cx - 3.5} 74L${cx + 3.5} 78M${cx + 3.5} 74L${cx - 3.5} 78`}
          key={cx}
          stroke="var(--art-glyph)"
          strokeLinecap="round"
          strokeWidth="1.8"
        />
      ))}
    </ShadowGroup>
    <BadgeCircle cx={118} cy={108} icon="lock" r={21} />
  </Art>
);

export const McpServersArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <rect fill="var(--art-well)" height="8" width="76" x="39" y="73" />
      <CardRect h={32} rx={8} tone="mid" w={102} x={26} y={42} />
      <circle cx={39} cy={58} fill="var(--art-glyph)" r={4.2} />
      <circle cx={96} cy={58} fill="var(--art-glyph-muted)" r={2.4} />
      <circle cx={105} cy={58} fill="var(--art-glyph-muted)" r={2.4} />
      <circle cx={114} cy={58} fill="var(--art-glyph-muted)" r={2.4} />

      <CardRect h={32} rx={8} tone="front" w={102} x={26} y={80} />
      <circle cx={39} cy={96} fill="var(--art-glyph)" r={4.2} />
      <circle cx={96} cy={96} fill="var(--art-glyph-muted)" r={2.4} />
      <circle cx={105} cy={96} fill="var(--art-glyph-muted)" r={2.4} />
    </ShadowGroup>
    <BadgeCircle cx={118} cy={112} icon="plus" />
  </Art>
);

export const NetworkRulesArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <path
          d="M76 26L120 42V76C120 103 100 120 76 128C52 120 32 103 32 76V42L76 26Z"
          fill={a.fill("front")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
        <CardRect h={18} rx={9} tone="well" w={44} x={54} y={54} />
        <circle cx={89} cy={63} fill="var(--art-glyph)" r={6.2} />
        <CardRect h={18} rx={9} tone="well" w={44} x={54} y={80} />
        <circle cx={63} cy={89} fill="var(--art-glyph-muted)" r={6.2} />
      </ShadowGroup>
      <BadgeCircle cx={116} cy={112} icon="plus" />
    </Art>
  );
};

export const GroupsArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={76} rx={10} tone="back" w={76} x={28} y={32} />
      <CardRect h={78} rx={11} tone="front" w={80} x={44} y={44} />
      <UserBust cx={96} cy={85} muted scale={0.8} />
      <UserBust cx={73} cy={86} scale={0.98} />
    </ShadowGroup>
    <BadgeCircle cx={118} cy={114} icon="plus" />
  </Art>
);

export const GroupMembersArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        {/* Secondary member silhouette behind */}
        <circle
          cx={92}
          cy={50}
          fill={a.fill("back")}
          r={15.5}
          stroke={a.rim}
          strokeWidth="1.1"
        />
        <path
          d="M66 104C66 88 77 77 93 77C109 77 120 88 120 104C120 106.8 117.8 109 115 109H71C68.2 109 66 106.8 66 104Z"
          fill={a.fill("back")}
          stroke={a.rim}
          strokeWidth="1.1"
        />
        {/* Primary sculptural member bust */}
        <circle
          cx={67}
          cy={51}
          fill={a.fill("front")}
          r={20}
          stroke={a.rim}
          strokeWidth="1.2"
        />
        <path
          d="M29 115C29 94 45 81 67 81C89 81 105 94 105 115C105 118.9 101.9 122 98 122H36C32.1 122 29 118.9 29 115Z"
          fill={a.fill("front")}
          stroke={a.rim}
          strokeWidth="1.2"
        />
      </ShadowGroup>
      <BadgeCircle cx={115} cy={114} icon="plus" />
    </Art>
  );
};

export const GroupAgentAccessArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={96} rx={20} tone="front" w={96} x={26} y={28} />
      <UserBust cx={74} cy={78} scale={1.55} />
    </ShadowGroup>
    <BadgeCircle cx={116} cy={114} icon="key" />
  </Art>
);

export const EvalRunsArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <rect
          fill="var(--art-glyph-muted)"
          height="8"
          width="6"
          x="73"
          y="31"
        />
        <CardRect h={9} rx={3.5} tone="mid" w={22} x={65} y={23} />
        <g transform="rotate(42 109 45)">
          <CardRect h={8} rx={3} tone="mid" w={14} x={102} y={41} />
        </g>
        <circle
          cx={76}
          cy={82}
          fill={a.fill("front")}
          r={45}
          stroke={a.rim}
          strokeWidth="1.2"
        />
        <circle
          cx={76}
          cy={82}
          fill="var(--art-well)"
          r={35}
          stroke="var(--art-rim-lo)"
          strokeWidth="1"
        />
        <path
          d="M76 52V57M76 107V112M46 82H51M101 82H106M55 61L58.5 64.5M93.5 99.5L97 103M55 103L58.5 99.5"
          stroke="var(--art-glyph-muted)"
          strokeLinecap="round"
          strokeWidth="2"
        />
        <path
          d="M76 82L95 63"
          stroke="var(--art-glyph)"
          strokeLinecap="round"
          strokeWidth="3.2"
        />
        <circle
          cx={76}
          cy={82}
          fill="var(--art-well)"
          r={4.5}
          stroke="var(--art-glyph)"
          strokeWidth="2.4"
        />
      </ShadowGroup>
      <BadgeCircle cx={116} cy={114} icon="play" />
    </Art>
  );
};

export const EvalSuiteCasesArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={94} rx={12} tone="back" w={96} x={26} y={30} />
      <CardRect h={30} rx={7} tone="front" w={76} x={36} y={42} />
      <path
        d="M45 57L49 61L56 53"
        stroke="var(--art-glyph)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2.2"
      />
      <path
        d="M64 54H100M64 61H86"
        stroke="var(--art-glyph-muted)"
        strokeLinecap="round"
        strokeWidth="2"
      />
    </ShadowGroup>
    <rect
      fill="var(--art-glass)"
      height="28"
      rx="7"
      stroke="var(--art-dot-ring)"
      strokeDasharray="3 4"
      strokeWidth="1.4"
      width="76"
      x="36"
      y="80"
    />
    <BadgeCircle cx={118} cy={114} icon="plus" />
  </Art>
);

export const DatasetsArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <WindowCard h={64} rx={9} tone="back" w={74} x={24} y={28} />
      <WindowCard h={68} rx={9} tone="mid" w={78} x={36} y={40} />
      <WindowCard h={72} rx={9} tone="front" w={82} x={48} y={52}>
        {[72, 84, 96, 108].map((ry, idx) => (
          <g key={ry}>
            <rect
              fill={idx === 0 ? "var(--art-glyph-muted)" : "var(--art-well)"}
              height="7.5"
              rx="2"
              width="14"
              x="57"
              y={ry}
            />
            <rect
              fill={idx === 0 ? "var(--art-glyph-muted)" : "var(--art-well)"}
              height="7.5"
              rx="2"
              width="27"
              x="75"
              y={ry}
            />
            <rect
              fill={idx === 0 ? "var(--art-glyph-muted)" : "var(--art-well)"}
              height="7.5"
              rx="2"
              width="15"
              x="106"
              y={ry}
            />
          </g>
        ))}
      </WindowCard>
    </ShadowGroup>
    <BadgeCircle cx={120} cy={116} icon="plus" />
  </Art>
);

export const CustomModelsArt = (props: ArtProps) => {
  const a = useArtScope();
  const pins = [48, 64, 80, 96];
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        {pins.map((p) => (
          <g key={p}>
            <rect
              fill="var(--art-glyph-muted)"
              height="9"
              rx="2"
              width="5.5"
              x={p - 2.75}
              y={26}
            />
            <rect
              fill="var(--art-glyph-muted)"
              height="9"
              rx="2"
              width="5.5"
              x={p - 2.75}
              y={113}
            />
            <rect
              fill="var(--art-glyph-muted)"
              height="5.5"
              rx="2"
              width="9"
              x={26}
              y={p - 2.75}
            />
            <rect
              fill="var(--art-glyph-muted)"
              height="5.5"
              rx="2"
              width="9"
              x={113}
              y={p - 2.75}
            />
          </g>
        ))}
        <CardRect h={78} rx={11} tone="front" w={78} x={35} y={35} />
        <CardRect h={52} rx={7} tone="well" w={52} x={48} y={48} />
        <rect
          fill={a.fill("mid")}
          height="40"
          rx="5"
          stroke="var(--art-rim-lo)"
          strokeWidth="1"
          width="40"
          x="54"
          y="54"
        />
      </ShadowGroup>
      <BadgeCircle cx={116} cy={114} icon="plus" />
    </Art>
  );
};

export const SsoIdentityProviderArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={84} rx={10} tone="front" w={74} x={38} y={40} />
      <CardRect h={8} rx={4} tone="well" w={28} x={61} y={47} />
      <CardRect h={27} rx={4} tone="mid" w={14} x={68} y={24} />
      <UserBust cx={75} cy={88} scale={0.95} />
    </ShadowGroup>
    <BadgeCircle cx={114} cy={114} icon="plus" />
  </Art>
);

export const SsoDomainsArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={92} rx={12} tone="front" w={92} x={28} y={32} />
      <circle
        cx={74}
        cy={78}
        r={27}
        stroke="var(--art-glyph)"
        strokeWidth="2.1"
      />
      <ellipse
        cx={74}
        cy={78}
        rx={12.5}
        ry={27}
        stroke="var(--art-glyph)"
        strokeWidth="1.9"
      />
      <path
        d="M74 51V105M47 78H101M50 66C58 70 90 70 98 66M50 90C58 86 90 86 98 90"
        stroke="var(--art-glyph)"
        strokeLinecap="round"
        strokeWidth="1.8"
      />
    </ShadowGroup>
    <BadgeCircle cx={116} cy={114} icon="plus" />
  </Art>
);

export const DirectorySyncArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={104} rx={22} tone="front" w={104} x={28} y={28} />
      {[0, 180].map((deg) => (
        <g key={deg} transform={`rotate(${deg} 80 80)`}>
          <path
            d="M57.5 71A24 24 0 0 1 101 68.5"
            stroke="var(--art-glyph)"
            strokeLinecap="round"
            strokeWidth="5.2"
          />
          <path
            d="M94.5 71.5L105.5 74.5L104.5 62.5Z"
            fill="var(--art-glyph)"
            stroke="var(--art-glyph)"
            strokeLinejoin="round"
            strokeWidth="1.6"
          />
        </g>
      ))}
    </ShadowGroup>
  </Art>
);

export const GithubRepositoriesArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={104} rx={22} tone="front" w={104} x={28} y={28} />
      <path
        d="M66 65V95M66 89C66 77 96 81 96 69"
        stroke="var(--art-glyph)"
        strokeLinecap="round"
        strokeWidth="5"
      />
      <circle
        cx={66}
        cy={57}
        fill="var(--art-well)"
        r={7.5}
        stroke="var(--art-glyph)"
        strokeWidth="4.6"
      />
      <circle
        cx={66}
        cy={103}
        fill="var(--art-well)"
        r={7.5}
        stroke="var(--art-glyph)"
        strokeWidth="4.6"
      />
      <circle
        cx={96}
        cy={61}
        fill="var(--art-well)"
        r={7.5}
        stroke="var(--art-glyph)"
        strokeWidth="4.6"
      />
    </ShadowGroup>
  </Art>
);

// ============================================================================
// 4. Arrives (11 figures — no "+" badge)
// ============================================================================

export const InboxListArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <path
          d="M28 74L42 40H118L132 74V100H28V74Z"
          fill={a.fill("back")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
        <CardRect h={28} rx={5} tone="back" w={52} x={54} y={30} />
        <CardRect h={32} rx={5.5} tone="mid" w={68} x={46} y={42} />
        <CardRect h={34} rx={6} tone="sheet" w={84} x={38} y={54} />
        <path
          d="M64 68H96"
          stroke="var(--art-well)"
          strokeLinecap="round"
          strokeWidth="2.8"
        />
        <path
          d="M24 74H58C61 74 62.6 75.8 63.6 79C64.8 82.8 67.6 85 72 85H88C92.4 85 95.2 82.8 96.4 79C97.4 75.8 99 74 102 74H136V116C136 122.6 130.6 128 124 128H36C29.4 128 24 122.6 24 116V74Z"
          fill={a.fill("front")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
        <path
          d="M98 108H122M98 115H113"
          stroke="var(--art-glyph-muted)"
          strokeLinecap="round"
          strokeWidth="2"
        />
      </ShadowGroup>
    </Art>
  );
};

export const CaseChatArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <path
          d="M32 34H88C93.5 34 98 38.5 98 44V74C98 79.5 93.5 84 88 84H48L36 95V84H32C26.5 84 22 79.5 22 74V44C22 38.5 26.5 34 32 34Z"
          fill={a.fill("mid")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
        <path
          d="M35 49H82M35 59H84M35 69H64"
          stroke="var(--art-glyph)"
          strokeLinecap="round"
          strokeWidth="2.4"
        />

        <path
          d="M72 72H128C133.5 72 138 76.5 138 82V112C138 117.5 133.5 122 128 122H122V133L110 122H72C66.5 122 62 117.5 62 112V82C62 76.5 66.5 72 72 72Z"
          fill={a.fill("front")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
        <path
          d="M76 87H123M76 97H124M76 107H104"
          stroke="var(--art-glyph)"
          strokeLinecap="round"
          strokeWidth="2.4"
        />
      </ShadowGroup>
    </Art>
  );
};

export const ReviewTabArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={104} rx={11} tone="front" w={96} x={32} y={28} />
      <path
        d="M44 43H66"
        stroke="var(--art-glyph-muted)"
        strokeLinecap="round"
        strokeWidth="2"
      />
      <CardRect h={18} rx={5} tone="well" w={72} x={44} y={49} />
      <path
        d="M52 58H96"
        stroke="var(--art-glyph)"
        strokeLinecap="round"
        strokeWidth="2.2"
      />

      <path
        d="M44 76H62"
        stroke="var(--art-glyph-muted)"
        strokeLinecap="round"
        strokeWidth="2"
      />
      <CardRect h={18} rx={5} tone="well" w={72} x={44} y={82} />
      <path
        d="M52 91H86"
        stroke="var(--art-glyph)"
        strokeLinecap="round"
        strokeWidth="2.2"
      />
    </ShadowGroup>
    <rect
      fill="var(--art-glass)"
      height="14"
      rx="4.5"
      stroke="var(--art-dot-ring)"
      strokeDasharray="2.6 3.6"
      strokeWidth="1.3"
      width="72"
      x="44"
      y="108"
    />
  </Art>
);

export const RunTabArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={36} rx={10} tone="front" w={36} x={16} y={62} />
      <path
        d="M30.5 73.5L41 80L30.5 86.5Z"
        fill="var(--art-glyph)"
        stroke="var(--art-glyph)"
        strokeLinejoin="round"
        strokeWidth="1.5"
      />
      <path
        d="M55.5 80H58.5"
        stroke="var(--art-glyph-muted)"
        strokeLinecap="round"
        strokeWidth="2.6"
      />
      <CardRect h={36} rx={10} tone="mid" w={36} x={62} y={62} />
      <circle cx={80} cy={80} fill="var(--art-glyph-muted)" r={4.5} />
      <path
        d="M101.5 80H104.5"
        stroke="var(--art-dot-ring)"
        strokeLinecap="round"
        strokeWidth="2.6"
      />
    </ShadowGroup>
    <rect
      fill="var(--art-glass)"
      height="36"
      rx="10"
      stroke="var(--art-dot-ring)"
      strokeDasharray="2.8 3.8"
      strokeWidth="1.5"
      width="36"
      x="108"
      y="62"
    />
  </Art>
);

export const InputTabArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      {/* Left fanned image card — higher contrast & wider spread */}
      <g transform="rotate(-19 42 80)">
        <CardRect h={58} rx={8} tone="mid" w={54} x={14} y={48} />
        <CardRect h={42} rx={4.5} tone="well" w={42} x={20} y={54} />
        <circle cx={31} cy={65} fill="var(--art-glyph)" r={3.8} />
        <path d="M23 92L36 75L45 84L52 77L59 92Z" fill="var(--art-glyph)" />
      </g>
      {/* Right fanned text sheet — higher contrast & wider spread */}
      <DocSheet
        fold={12}
        h={68}
        rx={7}
        rotate="rotate(19 118 80)"
        tone="mid"
        w={52}
        x={94}
        y={46}
      >
        <path
          d="M103 64H132M103 73H136M103 82H128M103 91H122"
          stroke="var(--art-glyph)"
          strokeLinecap="round"
          strokeWidth="2.1"
        />
      </DocSheet>
      {/* Front upload sheet */}
      <DocSheet fold={14} h={82} rx={8} tone="front" w={64} x={48} y={44}>
        <path
          d="M58 58H78M58 65H70"
          stroke="var(--art-glyph-muted)"
          strokeLinecap="round"
          strokeWidth="2"
        />
      </DocSheet>
    </ShadowGroup>
    <BadgeCircle cx={80} cy={93} icon="arrow-up" r={17} />
  </Art>
);

export const LogsArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <WindowCard h={96} rx={11} tone="front" w={112} x={24} y={32}>
        <path
          d="M40 60L50 69L40 78M55 78H69"
          stroke="var(--art-glyph)"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2.8"
        />
        <path
          d="M40 94H92M100 94H116M40 105H78M86 105H98"
          stroke="var(--art-glyph-muted)"
          strokeLinecap="round"
          strokeWidth="2.6"
        />
        <path
          d="M40 116H90"
          stroke="var(--art-dot-ring)"
          strokeDasharray="2.5 3.8"
          strokeLinecap="round"
          strokeWidth="2.4"
        />
      </WindowCard>
    </ShadowGroup>
  </Art>
);

export const MemoriesArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <path
          d="M30 76L42 44H118L130 76V102H30V76Z"
          fill={a.fill("back")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
        {/* Back note card with left index tab */}
        <path
          d="M48 34H68L71 39H112V68H48V34Z"
          fill={a.fill("back")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.1"
        />
        {/* Middle note card with center index tab */}
        <path
          d="M43 49H70L73 44H93L96 49H117V78H43V49Z"
          fill={a.fill("mid")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.1"
        />
        {/* Front note card with right index tab */}
        <path
          d="M38 61H88L91 56H114L117 61H122V88H38V61Z"
          fill={a.fill("sheet")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.1"
        />
        <CardRect h={50} rx={10} tone="front" w={112} x={24} y={76} />
        <CardRect h={16} rx={4} tone="well" w={42} x={59} y={93} />
        <path
          d="M68 101H92"
          stroke="var(--art-glyph)"
          strokeLinecap="round"
          strokeWidth="2.4"
        />
      </ShadowGroup>
    </Art>
  );
};

export const EvalSuitesArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        <CardRect h={104} rx={9} tone="back" w={90} x={35} y={28} />
        <CardRect h={90} rx={5} tone="mid" w={78} x={41} y={36} />
        {/* Curled front checklist sheet */}
        <path
          d="M41 36H119V84C119 103 101 117 77 117H34C38 107 41 94 41 80V36Z"
          fill={a.fill("front")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
        <path
          d="M119 84C110 87 101 92 97 101C94 108 88 114 77 117C101 117 119 103 119 84Z"
          fill={a.fill("sheet")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.1"
        />
        {/* Checkmarks & lines */}
        <path
          d="M52 55L56 59L63 51M52 73L56 77L63 69M52 91L56 95L63 87"
          stroke="var(--art-glyph)"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2.1"
        />
        <path
          d="M70 53H106M70 59H92M70 71H104M70 77H86M70 89H92M70 95H82"
          stroke="var(--art-glyph-muted)"
          strokeLinecap="round"
          strokeWidth="1.9"
        />
        {/* Top clipboard clip */}
        <path
          d="M62 28C62 25.8 63.8 24 66 24H74C75 20.5 77.2 19 80 19C82.8 19 85 20.5 86 24H94C96.2 24 98 25.8 98 28V35C98 37.2 96.2 39 94 39H66C63.8 39 62 37.2 62 35V28Z"
          fill={a.fill("mid")}
          stroke={a.rim}
          strokeWidth="1.2"
        />
        <circle cx={80} cy={25} fill="var(--art-well)" r={2.2} />
      </ShadowGroup>
    </Art>
  );
};

export const EvalRunCasesArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={86} rx={10} tone="back" w={92} x={34} y={28} />
      <CardRect h={88} rx={11} tone="front" w={104} x={28} y={40} />

      <CardRect h={16} rx={5} tone="well" w={18} x={40} y={52} />
      <path
        d="M45 60L48 63L53.5 57"
        stroke="var(--art-glyph)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <path
        d="M66 57H114M66 63H94"
        stroke="var(--art-glyph-muted)"
        strokeLinecap="round"
        strokeWidth="2"
      />

      <CardRect h={16} rx={5} tone="well" w={18} x={40} y={76} />
      <path
        d="M45 84L48 87L53.5 81"
        stroke="var(--art-glyph)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <path
        d="M66 81H110M66 87H88"
        stroke="var(--art-glyph-muted)"
        strokeLinecap="round"
        strokeWidth="2"
      />
    </ShadowGroup>
    <rect
      fill="var(--art-glass)"
      height="16"
      rx="5"
      stroke="var(--art-dot-ring)"
      strokeDasharray="2.6 3.6"
      strokeWidth="1.3"
      width="80"
      x="40"
      y="100"
    />
  </Art>
);

export const AuditLogArt = (props: ArtProps) => (
  <Art {...props}>
    <ShadowGroup>
      <CardRect h={104} rx={22} tone="front" w={104} x={28} y={28} />
      {/* 270-degree counter-clockwise history arc */}
      <path
        d="M61 62.5A26 26 0 1 1 59.5 96"
        stroke="var(--art-glyph)"
        strokeLinecap="round"
        strokeWidth="5"
      />
      {/* Arrowhead at top-left */}
      <path
        d="M54 53L56 67L69 64Z"
        fill="var(--art-glyph)"
        stroke="var(--art-glyph)"
        strokeLinejoin="round"
        strokeWidth="1.6"
      />
      {/* Clock hands */}
      <path
        d="M80 65V81L90 89"
        stroke="var(--art-glyph)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="4.6"
      />
    </ShadowGroup>
  </Art>
);

export const SandboxesArt = (props: ArtProps) => {
  const a = useArtScope();
  return (
    <Art artId={a.id} {...props}>
      <ShadowGroup>
        {/* Outer isometric hexagonal frame */}
        <path
          d="M80 24L128.5 52V108L80 136L31.5 108V52L80 24ZM80 34.5L40.5 57.2V102.8L80 125.5L119.5 102.8V57.2L80 34.5Z"
          fill={a.fill("mid")}
          fillRule="evenodd"
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
        <path
          d="M80 34.5V56M119.5 102.8L100.8 92M40.5 102.8L59.2 92"
          stroke="var(--art-rim-lo)"
          strokeLinecap="round"
          strokeWidth="1.8"
        />
        {/* Floating inner solid cube */}
        <path
          d="M80 56L101.6 68.5L80 81L58.4 68.5Z"
          fill={a.fill("sheet")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.1"
        />
        <path
          d="M58.4 68.5L80 81V105.5L58.4 93Z"
          fill={a.fill("front")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.1"
        />
        <path
          d="M80 81L101.6 68.5V93L80 105.5Z"
          fill={a.fill("back")}
          stroke={a.rim}
          strokeLinejoin="round"
          strokeWidth="1.1"
        />
      </ShadowGroup>
    </Art>
  );
};
