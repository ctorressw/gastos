import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseVisaExcel } from './statementExcel.js';

test('el Excel Visa conserva la tarjeta de cada consumo y separa los movimientos comunes', async () => {
  const file = await readFile(new URL('./fixtures/visa-statement.xlsx', import.meta.url));
  const parsed = await parseVisaExcel(file);

  assert.equal(parsed.statementDate, '2026-12-01');
  assert.equal(parsed.dueDate, '2026-12-12');
  assert.equal(parsed.totalArsCents, 148456);
  assert.equal(parsed.totalUsdCents, 975);
  assert.deepEqual(parsed.cards, [
    { last4: '1234', holder: 'Persona Titular', transactionCount: 1, arsCents: 123456, usdCents: 0 },
    { last4: '0042', holder: 'Persona Adicional', transactionCount: 2, arsCents: 20000, usdCents: 1000 },
  ]);
  assert.deepEqual(parsed.common, { transactionCount: 2, arsCents: 5000, usdCents: -25 });
  assert.equal(parsed.transactions.find((row) => row.receipt === '005678').purchaseDate, '2026-11-30');
  assert.deepEqual(parsed.projectedInstallments.map(({ cardLast4, dueMonth }) => [cardLast4, dueMonth]), [
    ['1234', '2027-01-01'],
    ['1234', '2027-02-01'],
  ]);
});
