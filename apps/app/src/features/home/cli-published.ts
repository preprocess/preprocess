// Whether @preprocess/sdk and @preprocess/cli install from npm (PRE-184).
// While they don't, Home shows no install command, copy prompt or CLI step,
// because each would fail. Flip it the day the packages publish.
export const CLI_PUBLISHED = false;
