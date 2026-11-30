import { source } from "./source";

type DocsPage = Extract<
  ReturnType<typeof source.getPages>[number],
  { type: "docs" }
>;

const markdownHeaders = {
  "Content-Type": "text/markdown; charset=utf-8",
  "Cache-Control": "public, max-age=300",
  "X-Robots-Tag": "noindex",
};

const plainHeaders = {
  "Content-Type": "text/plain; charset=utf-8",
  "Cache-Control": "public, max-age=300",
  "X-Robots-Tag": "noindex",
};

const docPages = (): DocsPage[] =>
  source.getPages().filter((page): page is DocsPage => page.type === "docs");

const mdPath = (url: string) => (url === "/" ? "/index.md" : `${url}.md`);

const sectionOf = (url: string) => {
  if (url === "/sdk" || url.startsWith("/sdk/")) return "SDK";
  if (url === "/cli" || url.startsWith("/cli/")) return "CLI";
  if (url === "/api" || url.startsWith("/api/")) return "API";
  if (url.startsWith("/deploy-and-operate/")) return "Deploy & self-hosting";
  return "Guides";
};

const sectionOrder = [
  "Guides",
  "SDK",
  "CLI",
  "API",
  "Deploy & self-hosting",
] as const;

let cachedFull: Promise<string> | undefined;

function buildIndex(origin: string): string {
  const grouped = new Map<string, DocsPage[]>();
  for (const page of docPages()) {
    const key = sectionOf(page.url);
    const list = grouped.get(key) ?? [];
    list.push(page);
    grouped.set(key, list);
  }

  const lines: string[] = [
    "# Preprocess Documentation",
    "",
    "> Build, deploy, and supervise TypeScript agents that work cases.",
    "",
    `- Full documentation: ${origin}/llms-full.txt`,
    `- Append \`.md\` to any docs URL to fetch raw Markdown.`,
  ];

  for (const section of sectionOrder) {
    const pages = grouped.get(section);
    if (!pages?.length) continue;
    lines.push("", `## ${section}`, "");
    for (const page of pages) {
      const desc = page.data.description ? `: ${page.data.description}` : "";
      lines.push(`- [${page.data.title}](${origin}${mdPath(page.url)})${desc}`);
    }
  }

  lines.push("");
  return lines.join("\n");
}

async function buildFull(): Promise<string> {
  const parts = await Promise.all(
    docPages().map(async (page) => {
      const body = (await page.data.getText("processed")).trim();
      const desc = page.data.description
        ? `\n\n> ${page.data.description}`
        : "";
      return `# ${page.data.title} (${page.url})${desc}\n\n${body}`;
    }),
  );
  return `${parts.join("\n\n---\n\n")}\n`;
}

export async function handleLlmsRequest(
  request: Request,
): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;

  const url = new URL(request.url);
  const { pathname, origin } = url;

  if (pathname === "/llms.txt") {
    return new Response(buildIndex(origin), { headers: plainHeaders });
  }

  if (pathname === "/llms-full.txt") {
    cachedFull ??= buildFull().catch((error: unknown) => {
      cachedFull = undefined;
      throw error;
    });
    const body = await cachedFull;
    return new Response(body, { headers: plainHeaders });
  }

  if (!pathname.endsWith(".md")) return null;

  const withoutExt = pathname.slice(0, -3);
  const slugs =
    withoutExt === "" || withoutExt === "/index"
      ? []
      : withoutExt.split("/").filter(Boolean);
  const page = source.getPage(slugs);
  if (!page || page.type !== "docs")
    return new Response("Not found\n", { status: 404, headers: plainHeaders });

  const body = (await page.data.getText("processed")).trim();
  const header = page.data.description
    ? `# ${page.data.title}\n\n> ${page.data.description}\n\n`
    : `# ${page.data.title}\n\n`;
  return new Response(`${header}${body}\n`, { headers: markdownHeaders });
}
