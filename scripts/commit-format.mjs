/**
 * Conventional Commit subject rules, shared by `scripts/lint-commits.mjs` (the CI
 * check) and its unit test. The same format drives releases: `semantic-release`
 * reads these subjects to pick the next version (see `release/.releaserc.json`).
 *
 * Format: `type(optional-scope)!: description`, where `!` marks a breaking change.
 */

/** Types we accept. Only feat, fix and perf (and breaking changes) cut a release. */
export const COMMIT_TYPES = [
  'feat',
  'fix',
  'perf',
  'docs',
  'chore',
  'test',
  'refactor',
  'ci',
  'build',
  'style',
  'revert',
];

// type, optional (scope), optional !, colon, one space, then the description.
const SUBJECT = /^([a-z]+)(?:\(([^()\s][^()]*)\))?(!)?: (\S.*)$/;

/**
 * Parses one commit subject line.
 * Returns `null` when it does not follow the format or uses an unknown type.
 */
export function parseSubject(subject) {
  const match = SUBJECT.exec(subject);
  if (!match || !COMMIT_TYPES.includes(match[1])) return null;
  return { type: match[1], scope: match[2] ?? null, breaking: match[3] === '!', description: match[4] };
}

/**
 * True when a `base..head` range starts at git's all-zero "no commit" SHA, which
 * GitHub sends as a push's `before` when a branch or tag is new. There is nothing
 * to compare against, so the lint has no range to check.
 */
export function hasNoBase(range) {
  return /^0+\.\./.test(range);
}

/** Returns a human-readable problem with `subject`, or `null` when it is fine. */
export function lintSubject(subject) {
  // Merge commits are made by GitHub or by git itself, not written by people, and
  // a revert's default subject (`Revert "…"`) is accepted for the same reason.
  if (/^Merge /.test(subject) || /^Revert "/.test(subject)) return null;
  if (!parseSubject(subject)) {
    return `"${subject}" is not "type(scope): description" with type one of ${COMMIT_TYPES.join(', ')}`;
  }
  return null;
}
