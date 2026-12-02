// The Worker entry imports the HTTP app and its jobs on first use. Load them
// before each file's tests so that import doesn't count against the first
// test's timeout.
const { routes } = await import("../src/app.ts");
await Promise.all([routes.mountAll(), import("../src/jobs.ts")]);
