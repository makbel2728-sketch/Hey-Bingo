import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTelebirrTransactionId,
  matchAcceptedTelebirrAccount,
  parseTelebirrReceipt,
  verifyTelebirrReceiptData,
} from './telebirrVerifier';

test('extracts sanitized Telebirr transaction ID from receipt URL, SMS text, or raw ID', () => {
  assert.equal(
    extractTelebirrTransactionId('https://transactioninfo.ethiotelecom.et/receipt/CH82XYZ991'),
    'CH82XYZ991'
  );
  assert.equal(
    extractTelebirrTransactionId(
      'Dear Makbel you have received 50.00 Birr. Your transaction number is CH91AB1234. Link: https://transactioninfo.ethiotelecom.et/receipt/CH91AB1234'
    ),
    'CH91AB1234'
  );
  assert.equal(extractTelebirrTransactionId('ch77test99'), 'CH77TEST99');
  assert.equal(extractTelebirrTransactionId('https://evil.example.com/phish'), null);
});

test('matches accepted Telebirr phone number (0910961881) including masked formats', () => {
  assert.equal(matchAcceptedTelebirrAccount('0910961881'), '0910961881');
  assert.equal(matchAcceptedTelebirrAccount('251910961881'), '0910961881');
  assert.equal(matchAcceptedTelebirrAccount('2519****1881'), '0910961881');
  assert.equal(matchAcceptedTelebirrAccount('0930131443'), null);
  assert.equal(matchAcceptedTelebirrAccount('2519****9999'), null);
  assert.equal(matchAcceptedTelebirrAccount('0911223344'), null);
});

test('parses Telebirr HTML receipt and verifies MAKBEL MAREGU MENGSTIE, status Completed, and duplicate check', () => {
  const sampleHtml = `
    <table>
      <tr><td>Credited Party name</td><td>MAKBEL MAREGU MENGSTIE</td></tr>
      <tr><td>Credited party account no</td><td>2519****1881</td></tr>
      <tr><td>Transaction Status</td><td>Completed</td></tr>
      <tr><td>Settled Amount</td><td>50.00 Birr</td></tr>
      <tr><td>Receipt No</td><td>CH99VALID1</td></tr>
    </table>
  `;
  const parsed = parseTelebirrReceipt(sampleHtml);
  assert.ok(parsed);
  assert.equal(parsed.creditedPartyName, 'MAKBEL MAREGU MENGSTIE');
  assert.equal(parsed.creditedPartyAccount, '2519****1881');
  assert.equal(parsed.transactionStatus, 'Completed');
  assert.equal(parsed.settledAmount, 50);

  const used = new Set<string>();
  const ok = verifyTelebirrReceiptData({
    txId: 'CH99VALID1',
    scrapedData: parsed,
    expectedAmount: 50,
    usedTxIds: used,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.matchedAccount, '0910961881');
    assert.equal(ok.creditAmount, 50);
  }

  // Rejects duplicate tx ID
  used.add('CH99VALID1');
  const dup = verifyTelebirrReceiptData({
    txId: 'CH99VALID1',
    scrapedData: parsed,
    expectedAmount: 50,
    usedTxIds: used,
  });
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.equal(dup.reason, 'duplicate');

  // Rejects wrong receiver name or wrong phone
  const wrongName = verifyTelebirrReceiptData({
    txId: 'CH99OTHER2',
    scrapedData: { ...parsed, creditedPartyName: 'SOMEONE ELSE' },
    expectedAmount: 50,
    usedTxIds: new Set(),
  });
  assert.equal(wrongName.ok, false);

  const wrongPhone = verifyTelebirrReceiptData({
    txId: 'CH99OTHER3',
    scrapedData: { ...parsed, creditedPartyAccount: '2519****9999' },
    expectedAmount: 50,
    usedTxIds: new Set(),
  });
  assert.equal(wrongPhone.ok, false);

  // Rejects pending/uncompleted status
  const notCompleted = verifyTelebirrReceiptData({
    txId: 'CH99OTHER4',
    scrapedData: { ...parsed, transactionStatus: 'Pending' },
    expectedAmount: 50,
    usedTxIds: new Set(),
  });
  assert.equal(notCompleted.ok, false);
});
