// CSV pod polski Excel (B8): BOM, separator `;`, CRLF, cytowanie pól ze znakami specjalnymi.

const cell = (value) => {
  const s = value === null || value === undefined ? '' : String(value);
  return /[;"\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

export function toCsv(rows, columns) {
  const lines = [columns.map((c) => cell(c.header)), ...rows.map((r) => columns.map((c) => cell(r[c.key])))];
  return `﻿${lines.map((l) => `${l.join(';')}\r\n`).join('')}`;
}

// Liczby całkowite bez zmian, ułamki do 2 miejsc z przecinkiem dziesiętnym.
export function formatNumber(n) {
  const rounded = Math.round(n * 100) / 100;
  return String(rounded).replace('.', ',');
}
