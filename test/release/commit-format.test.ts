import { describe, expect, it } from 'vitest';
import { hasNoBase, lintSubject, parseSubject } from '../../scripts/commit-format.mjs';

describe('commit subject format', () => {
  it('parses type, scope, breaking marker and description', () => {
    expect(parseSubject('feat: add key export')).toEqual({
      type: 'feat',
      scope: null,
      breaking: false,
      description: 'add key export',
    });
    expect(parseSubject('fix(session): lock on restart')).toMatchObject({ type: 'fix', scope: 'session' });
    expect(parseSubject('feat(backup)!: change the record layout')).toMatchObject({ breaking: true });
  });

  it('accepts the release bot commit', () => {
    expect(lintSubject('chore(release): 0.0.2 [skip ci]')).toBeNull();
  });

  it('refuses plain sentences, unknown types and malformed separators', () => {
    expect(lintSubject('Add associated-key backups')).not.toBeNull();
    expect(lintSubject('feature: add thing')).not.toBeNull();
    expect(lintSubject('feat:add thing')).not.toBeNull();
    expect(lintSubject('feat: ')).not.toBeNull();
    expect(lintSubject('feat(): add thing')).not.toBeNull();
    expect(lintSubject('Feat: add thing')).not.toBeNull();
  });

  it('lets merge commits and default reverts through', () => {
    expect(lintSubject('Merge pull request #4 from ZenTenApp/x')).toBeNull();
    expect(lintSubject('Revert "feat: add thing"')).toBeNull();
  });

  it('recognises the all-zero base GitHub sends for a new branch', () => {
    expect(hasNoBase('0000000000000000000000000000000000000000..abc123')).toBe(true);
    expect(hasNoBase('af8abf3..ea33b0f')).toBe(false);
  });
});
