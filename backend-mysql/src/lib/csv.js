'use strict';

/** UTF-8 byte order mark, so spreadsheet programs detect the encoding (§4.12). */
const BOM = '﻿';

/** Characters a spreadsheet may read as the start of a formula: = + - @ and their full-width forms. */
const FORMULA_START = /[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/u;

/**
 * Leading characters some spreadsheet programs or import settings trim before reading a formula:
 * whitespace (including NBSP and other Unicode spaces), C0/C1 control characters (tab, CR, LF ...)
 * and zero-width or bidi-format characters.
 */
const IGNORABLE_LEAD = /^[\s\u0000-\u001F\u007F-\u009F\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]+/u;

/** True when a spreadsheet could treat the value as a formula. */
function looksLikeFormula(text) {
  if (/^[\t\r\n]/.test(text)) return true;
  const rest = text.replace(IGNORABLE_LEAD, '');
  return rest.length > 0 && FORMULA_START.test(rest[0]);
}

/**
 * One CSV cell (RFC 4180): always quoted, inner quotes doubled.
 * Formula-injection defence (§4.12): a cell that starts with tab, CR or LF, or whose first
 * visible character (after any leading whitespace, control or zero-width characters) is
 * = + - @ or a full-width ＝ ＋ － ＠, is prefixed with a single quote so spreadsheet programs
 * treat it as text, never as a formula. The original text is otherwise kept unchanged.
 */
function csvCell(value) {
  if (value === null || value === undefined) return '""';
  let text = String(value);
  if (looksLikeFormula(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function csvRow(values) {
  return `${values.map(csvCell).join(',')}\r\n`;
}

module.exports = { BOM, csvCell, csvRow, looksLikeFormula };
