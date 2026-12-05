'use strict';

/** UTF-8 byte order mark, so spreadsheet programs detect the encoding (§4.12). */
const BOM = '﻿';

/**
 * One CSV cell (RFC 4180): always quoted, inner quotes doubled.
 * Formula-injection defence (§4.12): a cell beginning with = + - @ tab or CR is prefixed
 * with a single quote so spreadsheet programs treat it as text, never as a formula.
 */
function csvCell(value) {
  if (value === null || value === undefined) return '""';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function csvRow(values) {
  return `${values.map(csvCell).join(',')}\r\n`;
}

module.exports = { BOM, csvCell, csvRow };
