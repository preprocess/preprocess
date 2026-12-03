import { createContext } from "react";

// What the page chrome outside the shell's own tree needs: the page's
// Markdown for Copy page, and the status page the footer links.
export const DocsContext = createContext<{
  markdown?: string;
  statusUrl: string | null;
}>({ statusUrl: null });
