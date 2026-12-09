import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSafeServerNowIso, sanitizeDocId } from './firestoreRest';

test('sanitizeDocId sanitizes characters and preserves valid identifiers', () => {
  assert.equal(sanitizeDocId('player_7730'), 'player_7730');
  assert.equal(sanitizeDocId('client:7730abc'), 'client_7730abc');
  assert.equal(sanitizeDocId('251910961881'), '251910961881');
  assert.match(sanitizeDocId(''), /^id_\d+$/);
});

test('getSafeServerNowIso applies conservative skew buffer so <= request.time rules succeed', () => {
  const baseMs = 1_700_000_000_000;
  const iso = getSafeServerNowIso(baseMs);
  assert.equal(Date.parse(iso), baseMs - 3000);
});
