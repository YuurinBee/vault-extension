import { describe, expect, it } from 'vitest';
import { parseRequest } from '../src/messages.js';

describe('parseRequest', () => {
  it.each([
    { type: 'get-state' },
    { type: 'lock' },
    { type: 'activity' },
    { type: 'list-keys' },
    { type: 'create-key', keyName: 'Work key', passphrase: 'p' },
    { type: 'unlock', passphrase: 'p' },
    { type: 'import-vault-key', keyText: 'k', passphrase: 'p' },
    // Range and checksum are the worker's check, so any 24 integers parse.
    { type: 'recover-vault-key', combinations: Array<number>(24).fill(5000), passphrase: 'p' },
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
    { type: 'recover-vault-key', combinations: Array<number>(23).fill(1), passphrase: 'p' },
    { type: 'recover-vault-key', combinations: Array<number>(25).fill(1), passphrase: 'p' },
    { type: 'recover-vault-key', combinations: [...Array<number>(23).fill(1), 1.5], passphrase: 'p' },
    { type: 'recover-vault-key', combinations: [...Array<number>(23).fill(1), '1'], passphrase: 'p' },
    { type: 'recover-vault-key', combinations: Array<number>(24).fill(1) },
    { type: 'recover-vault-key', combinations: 'abandon', passphrase: 'p' },
    { type: 'create-key', passphrase: 'p' },
    { type: 'create-key', keyName: 'Work key' },
    { type: 'create-key', keyName: 7, passphrase: 'p' },
  ])(
    'rejects %o',
    (message) => {
      expect(parseRequest(message)).toBeNull();
    },
  );
});
