// The Worker entry imports the HTTP app and its jobs on first use. Load them
// before each file's tests so that import doesn't count against the first
// test's timeout.
await Promise.all([import("../src/app.ts"), import("../src/jobs.ts")]);
