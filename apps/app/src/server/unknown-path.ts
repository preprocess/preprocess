/**
 * True when no route below the root matches the path, such as
 * `/nonsense`. Those render the root's not-found page with a 404 for
 * everyone instead of sending signed-out people to sign-in. A path that
 * matches a real route's prefix (`/settings/nonsense`) is not unknown: its
 * layout's loaders would run, so it stays behind the sign-in gate.
 */
export function isUnknownPath(
  matches: ReadonlyArray<{ globalNotFound?: boolean }>,
) {
  return matches.length === 1 && matches[0]?.globalNotFound === true;
}
