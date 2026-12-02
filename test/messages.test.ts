import { describe, expect, it } from 'vitest';
import { parseRequest } from '../src/messages.js';

describe('parseRequest', () => {
  it.each([{ type: 'get-state' }, { type: 'lock' }, { type: 'activity' }, { type: 'unlock', passphrase: 'p' }])(
    'accepts %o',
    (message) => {
      expect(parseRequest(message)).toEqual(message);
    },
  );

  it('keeps only known fields', () => {
    expect(parseRequest({ type: 'lock', extra: 1 })).toEqual({ type: 'lock' });
  });

  it.each([null, 'get-state', {}, { type: 'unknown' }, { type: 'unlock' }, { type: 'unlock', passphrase: 42 }])(
    'rejects %o',
    (message) => {
      expect(parseRequest(message)).toBeNull();
    },
  );
});
