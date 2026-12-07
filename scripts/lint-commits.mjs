/**
 * Checks that every commit subject in a git range is a Conventional Commit.
 *
 *   node scripts/lint-commits.mjs <base>..<head>
 *
 * CI passes a pull request's base..head, or a push's before..after. A range is
 * required so old history (written before the convention) is never checked.
 */
import { execFileSync } from 'node:child_process';
import { hasNoBase, lintSubject } from './commit-format.mjs';

const range = process.argv[2];
if (!range || !range.includes('..')) {
  console.error('Usage: node scripts/lint-commits.mjs <base>..<head>');
  process.exit(2);
}

// A new branch has no previous commit to start from; say so instead of letting
// `git log` fail on a SHA that does not exist.
if (hasNoBase(range)) {
  console.log(`No base commit in ${range}; nothing to check.`);
  process.exit(0);
}

// `%H` is the hash, `%s` the subject; a tab keeps them apart. `--no-merges` skips
// merge commits (see lintSubject). execFileSync avoids a shell, so the range
// (which comes from CI) is never interpreted as shell syntax.
const log = execFileSync('git', ['log', '--no-merges', '--format=%H%x09%s', range], { encoding: 'utf8' });

const problems = [];
for (const line of log.split('\n').filter(Boolean)) {
  const [hash, ...rest] = line.split('\t');
  const problem = lintSubject(rest.join('\t'));
  if (problem) problems.push(`${hash.slice(0, 7)}: ${problem}`);
}

if (problems.length > 0) {
  console.error(`Commit subjects that are not Conventional Commits (${range}):\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`All commit subjects in ${range} follow the Conventional Commits format.`);
