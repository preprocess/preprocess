// Stateless view functions that draw the Fluid look with plain elements:
// icons, badges, the status glyph and the marble avatars. Each is a function
// of `h`, so any component can call it (01_basics/60_view-functions.ts).
import type { Html } from "effect/ui/html";

import {
  assigneesLabel,
  type CaseAssignee,
  type CaseStatus,
} from "../../shared/case";
import * as Glyphs from "./glyphs";
import type { Glyph } from "./glyphs";

// Fluid's type roles (@preprocess/ui lib/type-scale.ts:80-90) and weights
// (lib/font-weight.ts). Literal strings, so Tailwind's scanner emits them.
export const type = {
  body: "text-[length:var(--fs-body,13px)] leading-[var(--lh-body,20px)]",
  caption:
    "text-[length:var(--fs-caption,12px)] leading-[var(--lh-caption,16px)]",
  bodyCompact:
    "text-[length:var(--fs-body-compact,12px)] leading-[var(--lh-body-compact,18px)]",
  captionCompact:
    "text-[length:var(--fs-caption-compact,11px)] leading-[var(--lh-caption-compact,14px)]",
  micro: "text-[length:var(--fs-micro,11px)] leading-[var(--lh-micro,14px)]",
} as const;

export const MEDIUM: Html.Style = {
  fontVariationSettings: "'wght' 500, 'opsz' 16.75",
};

// Fluid badge hues (components/badge.tsx:19-37), the 500 step.
export const HUE = {
  gray: "#a3a3a3",
  amber: "#f59e0b",
  yellow: "#eab308",
  green: "#22c55e",
  blue: "#3b82f6",
} as const;
export type Hue = keyof typeof HUE;

/** A Hugeicons Stroke Rounded glyph, 24-unit box, drawn in currentColor. */
export const Icon = <M>(h: Html.H<M>, glyph: Glyph, className: string) =>
  h.svg
    .class(className)
    .attrs({
      viewBox: "0 0 24 24",
      fill: "none",
      "aria-hidden": "true",
    })
    .children(
      glyph.map(([tag, attrs]) =>
        tag === "circle" ? h.circle.attrs(attrs) : h.path.attrs(attrs),
      ),
    );

/** Fluid's compact solid Badge (components/badge.tsx) under the rounded shape. */
export const Badge = <M>(h: Html.H<M>, hue: Hue, className = "") =>
  h.span
    .class(
      `inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 ${type.captionCompact} ${className}`,
    )
    .style(
      hue === "gray"
        ? { backgroundColor: "var(--accent)", color: "var(--foreground)" }
        : {
            color: "var(--foreground)",
            backgroundColor: `color-mix(in srgb, ${HUE[hue]} 15%, var(--background))`,
          },
    );

const STATUS_GLYPH: Record<CaseStatus, { glyph: Glyph; hue: Hue }> = {
  Waiting: { glyph: Glyphs.Clock, hue: "yellow" },
  Active: { glyph: Glyphs.Loader, hue: "blue" },
  Done: { glyph: Glyphs.CircleCheck, hue: "green" },
};

/** The status glyph that leads case rows and group headers. */
export const StatusIcon = <M>(h: Html.H<M>, status: CaseStatus) =>
  h.span
    .class("inline-flex shrink-0")
    .attr("aria-hidden", "true")
    .style({ color: HUE[STATUS_GLYPH[status].hue] })
    .children(Icon(h, STATUS_GLYPH[status].glyph, "size-3.5"));

// ─── Marble avatars ────────────────────────────────────────────────────────
// boring-avatars 2.0.4 (MIT) "marble", ported: the same hash and layer math
// (dist/index.js, functions m, f, u and N), Fluid's palette and its normal
// blending (components/avatar.tsx AvatarMarble). One shared <defs> holds the
// round mask and the blur, where boring-avatars draws both in every avatar.

export const AVATAR_MARBLE_COLORS = [
  "#14473b",
  "#3a9670",
  "#cbdfd0",
  "#34413b",
  "#91c2aa",
];
const SIZE = 80;

function hashOf(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash << 5) - hash + name.charCodeAt(i);
    hash &= hash;
  }
  return Math.abs(hash);
}
const digit = (value: number, position: number) =>
  Math.floor((value / 10 ** position) % 10);
const unit = (value: number, range: number, position?: number) => {
  const out = value % range;
  return position && digit(value, position) % 2 === 0 ? -out : out;
};

type Layer = {
  color: string;
  tx: number;
  ty: number;
  scale: number;
  rotate: number;
};
const marbles = new Map<string, readonly Layer[]>();

function marbleLayers(name: string): readonly Layer[] {
  const known = marbles.get(name);
  if (known) return known;
  const hash = hashOf(name);
  const layers = Array.from({ length: 3 }, (_, t) => ({
    color: AVATAR_MARBLE_COLORS[(hash + t) % AVATAR_MARBLE_COLORS.length]!,
    tx: unit(hash * (t + 1), SIZE / 10, 1),
    ty: unit(hash * (t + 1), SIZE / 10, 2),
    scale: 1.2 + unit(hash * (t + 1), SIZE / 20) / 10,
    rotate: unit(hash * (t + 1), 360, 1),
  }));
  marbles.set(name, layers);
  return layers;
}

const layerTransform = (layer: Layer, scale: number) =>
  `translate(${layer.tx} ${layer.ty}) rotate(${layer.rotate} ${SIZE / 2} ${SIZE / 2}) scale(${scale})`;

/** The mask and blur every marble uses. Draw once per page. */
export const MarbleDefs = <M>(h: Html.H<M>) =>
  h.svg
    .class("absolute size-0")
    .attrs({ "aria-hidden": "true" })
    .children(
      h.defs.children(
        h.mask
          .attrs({
            id: "marble-mask",
            maskUnits: "userSpaceOnUse",
            x: "0",
            y: "0",
            width: "80",
            height: "80",
          })
          .children(
            h.rect.attrs({
              width: "80",
              height: "80",
              rx: "160",
              fill: "#FFFFFF",
            }),
          ),
        h.filter
          .attrs({
            id: "marble-blur",
            filterUnits: "userSpaceOnUse",
            "color-interpolation-filters": "sRGB",
          })
          .children(h.el("feGaussianBlur").attrs({ stdDeviation: "7" })),
      ),
    );

const Marble = <M>(h: Html.H<M>, name: string) => {
  const [base, mid, top] = marbleLayers(name) as [Layer, Layer, Layer];
  return h.svg
    .class("size-full")
    .attrs({ viewBox: "0 0 80 80", fill: "none", "aria-hidden": "true" })
    .children(
      h.g.attrs({ mask: "url(#marble-mask)" }).children(
        h.rect.attrs({ width: "80", height: "80", fill: base.color }),
        h.path.attrs({
          filter: "url(#marble-blur)",
          d: "M32.414 59.35L50.376 70.5H72.5v-71H33.728L26.5 13.381l19.057 27.08L32.414 59.35z",
          fill: mid.color,
          transform: layerTransform(mid, top.scale),
        }),
        h.path.attrs({
          filter: "url(#marble-blur)",
          d: "M22.216 24L0 46.75l14.108 38.129L78 86l-3.081-59.276-22.378 4.005 12.972 20.186-23.35 27.395L22.215 24z",
          fill: top.color,
          transform: layerTransform(top, top.scale),
        }),
      ),
    );
};

const AVATAR =
  "relative isolate z-0 flex size-6 shrink-0 select-none overflow-hidden rounded-full ring-2 ring-background after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:border after:border-border";

/**
 * A case's assignees as overlapping avatars: up to three, then "+N"
 * (Fluid AvatarGroup, size sm). Nobody assigned shows a muted person glyph.
 */
export const AvatarStack = <M>(
  h: Html.H<M>,
  assignees: readonly CaseAssignee[],
) => {
  const label = assigneesLabel(assignees);
  if (assignees.length === 0) {
    return h.span
      .class(
        "flex size-6 shrink-0 items-center justify-center rounded-full bg-hover text-muted-foreground",
      )
      .attrs({ "aria-label": label, title: label })
      .children(Icon(h, Glyphs.User, "size-3.5"));
  }
  const shown = assignees.length > 3 ? assignees.slice(0, 2) : assignees;
  const hidden = assignees.length - shown.length;
  return h.span
    .class("isolate flex shrink-0 -space-x-2")
    .attrs({ "aria-label": label, title: label })
    .children(
      shown.map((person) =>
        h.span.key(person.id).class(AVATAR).children(Marble(h, person.id)),
      ),
      hidden > 0
        ? h.span
            .class(
              `relative flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground ring-2 ring-background tabular-nums ${type.micro}`,
            )
            .children(`+${hidden}`)
        : null,
    );
};
