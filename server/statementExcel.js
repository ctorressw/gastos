import { readSheet } from 'read-excel-file/node';
import { buildStatement, categorize, parseArgentineMoney } from './statementParser.js';

const CARD_HEADER = /^(?:tarjeta de|adicional de) (.+?)\s*-\s*visa cr[eé]dito terminada en (\d{4})$/i;
const COMMON_HEADERS = ['pago de tarjeta y devoluciones', 'otros conceptos'];

function text(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}

function excelDate(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
  const match = text(value).match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!match) return null;
  const [, day, month, year] = match.map(Number);
  const fullYear = match[3].length === 2 ? 2000 + year : year;
  const date = new Date(Date.UTC(fullYear, month - 1, day));
  if (date.getUTCFullYear() !== fullYear || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

function excelMoney(value) {
  if (typeof value === 'number') return Math.sign(value) * Math.round(Math.abs(value) * 100);
  return typeof value === 'string' && /\d/.test(value) ? parseArgentineMoney(value) : null;
}

function metadataFromSheet(rows) {
  const dateHeader = rows.findIndex((row) => row.some((cell) => text(cell).toLowerCase() === 'fecha de vencimiento'));
  if (dateHeader < 0) throw new Error('El Excel debe tener el formato del resumen Visa e incluir la fecha de vencimiento.');

  const columns = rows[dateHeader].map((cell) => text(cell).toLowerCase());
  const dates = rows[dateHeader + 1] ?? [];
  const dueDate = excelDate(dates[columns.indexOf('fecha de vencimiento')]);
  if (!dueDate) throw new Error('No se pudo identificar la fecha de vencimiento del resumen.');

  const totalHeader = rows.findIndex((row) => text(row[0]).toLowerCase() === 'total a pagar');
  const totals = totalHeader < 0 ? [] : (rows[totalHeader + 1] ?? []);
  return {
    statementDate: excelDate(dates[columns.indexOf('fecha de cierre')]),
    dueDate,
    totalArsCents: excelMoney(totals[0]) ?? 0,
    totalUsdCents: excelMoney(totals[1]) ?? 0,
  };
}

export async function parseVisaExcel(buffer) {
  let rows;
  try {
    rows = await readSheet(buffer);
  } catch (error) {
    throw new Error('No se pudo leer el Excel. Verificá que sea un archivo .xlsx válido.', { cause: error });
  }
  const metadata = metadataFromSheet(rows);
  const transactions = [];
  let section = null;
  let columns = null;
  let purchaseDate = null;

  for (const row of rows) {
    const title = text(row[0]);
    const card = title.match(CARD_HEADER);
    if (card || COMMON_HEADERS.includes(title.toLowerCase())) {
      section = { cardHolder: card?.[1] ?? null, cardLast4: card?.[2] ?? null };
      columns = null;
      purchaseDate = null;
      continue;
    }
    if (/^(?:sub)?total de visa\b|^aviso importante\b/i.test(title)) {
      section = null;
      continue;
    }
    if (!section) continue;

    const labels = row.map((cell) => text(cell).toLowerCase());
    const descriptionColumn = labels.indexOf('descripción');
    const arsColumn = labels.indexOf('monto en pesos');
    const usdColumn = labels.indexOf('monto en dólares');
    if (descriptionColumn >= 0 && (arsColumn >= 0 || usdColumn >= 0)) {
      columns = {
        description: descriptionColumn,
        ars: arsColumn,
        usd: usdColumn,
        date: labels.indexOf('fecha'),
        installment: labels.indexOf('cuotas'),
        receipt: labels.indexOf('comprobante'),
      };
      continue;
    }
    if (!columns) continue;

    purchaseDate = excelDate(row[columns.date]) ?? purchaseDate;
    const description = text(row[columns.description]);
    if (!description || /^(?:su pago|saldo anterior|subtotal|total)\b/i.test(description)) continue;

    const installment = text(row[columns.installment]).match(/^(\d{1,2})\s+de\s+(\d{1,2})$/i);
    const receipt = text(row[columns.receipt]).match(/^\d{6}/)?.[0] ?? null;
    for (const [currency, column] of [['ARS', columns.ars], ['USD', columns.usd]]) {
      const amount = excelMoney(row[column]);
      if (!amount) continue;
      transactions.push({
        ...section,
        purchaseDate,
        description,
        category: categorize(description),
        receipt,
        type: amount < 0 ? 'income' : 'expense',
        amountCents: Math.abs(amount),
        currency,
        installmentCurrent: installment ? Number(installment[1]) : null,
        installmentTotal: installment ? Number(installment[2]) : null,
      });
    }
  }

  if (!transactions.length) throw new Error('El Excel no contiene consumos reconocibles. Verificá que tenga el formato del resumen Visa.');
  return buildStatement(metadata, transactions);
}
