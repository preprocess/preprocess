// Product announcements for the sidebar notice stack, newest last. Each
// person can dismiss one; the API keeps the dismissal by id, so an id never
// changes once shipped.

export type Announcement = {
  id: string;
  title: string;
  detail: string;
  /** The docs page it announces, as a path under the docs URL. */
  docs: string;
  date: string;
};

export const ANNOUNCEMENTS: readonly Announcement[] = [
  {
    id: "case-sandboxes",
    title: "Case sandboxes are live",
    detail: "Run agent code in containers",
    docs: "sdk/sandbox",
    date: "2026-11-27",
  },
];
