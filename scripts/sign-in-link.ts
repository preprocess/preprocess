// `pnpm sign-in-link`: prints the newest sign-in link from `pnpm dev` and opens
// it in the default browser on macOS.
//
// The local runtime's send_email sink writes each message to a file under
// apps/api/.wrangler/tmp/email, so the newest sign-in link is the newest magic
// link email there. The script reads those files only; no route serves links.

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const sink = path.join(import.meta.dirname, "../apps/api/.wrangler/tmp/email");
const signInLink = /https?:\/\/\S+\/api\/auth\/magic-link\/verify\?\S+/;

const texts = (() => {
  try {
    return readdirSync(sink, { recursive: true })
      .map(String)
      .filter((name) => name.includes("email-text") && name.endsWith(".txt"))
      .map((name) => path.join(sink, name));
  } catch {
    return [];
  }
})();

const newest = texts
  .map((file) => ({
    mtime: statSync(file).mtimeMs,
    text: readFileSync(file, "utf8"),
  }))
  .filter(({ text }) => signInLink.test(text))
  .sort((a, b) => b.mtime - a.mtime)[0];
const url = newest ? signInLink.exec(newest.text)?.[0] : undefined;

if (!url) {
  console.error(
    "No sign-in link found. Start `pnpm dev`, request a sign-in link at https://app.preprocess.localhost, then run this again.",
  );
  process.exit(1);
}

console.log(url);
if (process.platform === "darwin")
  spawnSync("open", [url], { stdio: "inherit" });
