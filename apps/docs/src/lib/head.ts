// Head copy (drafts approved by Writing): keep them here so they are easy to
// swap.
export const brand = "Preprocess Docs";
export const siteName = "Preprocess";
export const notFoundTitle = "Page not found | Preprocess Docs";

// One fallback share card for every page until Design supplies per-page ones.
export const ogImage = {
  path: "/og.png",
  width: 1200,
  height: 630,
  alt: "Preprocess Docs",
};

const sections = [
  { prefix: "/sdk", label: "SDK" },
  { prefix: "/cli", label: "CLI" },
];

export function pageTitle(url: string, title: string, api: boolean) {
  if (url === "/") return brand;
  if (api) return `${title} · API | ${brand}`;
  const section = sections.find(
    ({ prefix }) => url === prefix || url.startsWith(`${prefix}/`),
  );
  if (!section) return `${title} | ${brand}`;
  if (url === section.prefix) return `${section.label} | ${brand}`;
  return `${title} · ${section.label} | ${brand}`;
}

export function apiDescription(method: string, path: string, summary?: string) {
  const route = `${method.toUpperCase()} ${path}`;
  if (!summary) return `API reference for ${route}.`;
  return `${route}: ${summary}${summary.endsWith(".") ? "" : "."}`;
}

export const canonical = (origin: string, url: string) =>
  url === "/" ? `${origin}/` : `${origin}${url}`;
