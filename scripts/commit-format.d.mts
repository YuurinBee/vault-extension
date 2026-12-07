// Types for commit-format.mjs, so the TypeScript tests can import it under `strict`.
export const COMMIT_TYPES: string[];
export function parseSubject(
  subject: string,
): { type: string; scope: string | null; breaking: boolean; description: string } | null;
export function hasNoBase(range: string): boolean;
export function lintSubject(subject: string): string | null;
