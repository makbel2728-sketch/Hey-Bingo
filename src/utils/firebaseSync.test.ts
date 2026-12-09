import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeFirestoreId } from './firebaseSync';

test('sanitizeFirestoreId enforces Firestore document ID regex and max length', () => {
  assert.equal(sanitizeFirestoreId('client:abc-123_XYZ'), 'client_abc-123_XYZ');
  assert.equal(sanitizeFirestoreId('251910961881'), '251910961881');
  const veryLong = 'a'.repeat(300);
  const sanitized = sanitizeFirestoreId(veryLong);
  assert.ok(sanitized.length <= 110);
  assert.match(sanitized, /^[a-zA-Z0-9_-]+$/);
});
