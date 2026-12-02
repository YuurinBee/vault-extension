import { describe, expect, it } from 'vitest';
import { parseRequest } from '../src/messages.js';

describe('parseRequest', () => {
  it.each([
    { type: 'get-state' },
    { type: 'lock' },
    { type: 'activity' },
    { type: 'unlock', passphrase: 'p' },
    { type: 'import-vault-key', keyText: 'k', passphrase: 'p' },
  ])(
    'accepts %o',
    (message) => {
      expect(parseRequest(message)).toEqual(message);
    },
  );

  it('keeps only known fields', () => {
    expect(parseRequest({ type: 'lock', extra: 1 })).toEqual({ type: 'lock' });
  });

  it.each([null, 'get-state', {}, { type: 'unknown' }, { type: 'unlock' }, { type: 'unlock', passphrase: 42 },
    { type: 'import-vault-key', passphrase: 'p' },
    { type: 'import-vault-key', keyText: 'k' },
    { type: 'import-vault-key', keyText: 1, passphrase: 'p' },
  ])(
    'rejects %o',
    (message) => {
      expect(parseRequest(message)).toBeNull();
    },
  );
});
