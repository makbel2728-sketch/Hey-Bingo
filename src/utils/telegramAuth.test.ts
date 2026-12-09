import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  extractVerifiedTelegramContact,
  extractVerifiedTelegramUser,
  formatTelegramDisplayName,
  normalizePhoneNumber,
} from './telegramAuth';

function signWebAppPayload(
  fields: Record<string, string>,
  botToken: string
): string {
  const entries = Object.entries(fields).sort(([a], [b]) => a.localeCompare(b));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();
  const hash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  const params = new URLSearchParams(fields);
  params.set('hash', hash);
  return params.toString();
}

test('formatTelegramDisplayName and normalizePhoneNumber format cleanly', () => {
  assert.equal(
    formatTelegramDisplayName({ first_name: 'Makbel', last_name: 'Maregu' }),
    'Makbel Maregu'
  );
  assert.equal(
    formatTelegramDisplayName({ username: 'makbel27' }),
    'makbel27'
  );
  assert.equal(normalizePhoneNumber('+251 910-961-881'), '+251910961881');
  assert.equal(normalizePhoneNumber('0910 961 881'), '0910961881');
});

test('extractVerifiedTelegramUser verifies HMAC and rejects tampered initData', () => {
  const token = '123456:TEST_BOT_TOKEN';
  const signed = signWebAppPayload(
    {
      auth_date: '1764680000',
      user: JSON.stringify({
        id: 778899,
        first_name: 'Abebe',
        last_name: 'Kebede',
        username: 'abebe_k',
      }),
    },
    token
  );

  const ok = extractVerifiedTelegramUser(signed, token);
  assert.deepEqual(ok, {
    id: '778899',
    name: 'Abebe Kebede',
    username: 'abebe_k',
  });

  const tampered = signed.replace('Abebe', 'Hacker');
  assert.equal(extractVerifiedTelegramUser(tampered, token), null);
});

test('extractVerifiedTelegramContact verifies contact phone and userId', () => {
  const token = '123456:TEST_BOT_TOKEN';
  const signedContact = signWebAppPayload(
    {
      auth_date: '1764680001',
      contact: JSON.stringify({
        user_id: 778899,
        phone_number: '+251910961881',
        first_name: 'Abebe',
        last_name: 'Kebede',
      }),
    },
    token
  );

  const contact = extractVerifiedTelegramContact(signedContact, token);
  assert.deepEqual(contact, {
    userId: '778899',
    phone: '+251910961881',
    name: 'Abebe Kebede',
  });
});
