'use strict';

/**
 * Errors raised by the migration tooling. Messages are written by this code only, never
 * copied from the database driver (driver messages can quote record values), so they are
 * always safe to print.
 */
class MigrationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'MigrationError';
    this.code = code;
    this.details = details;
  }
}

/** A database error reduced to its code: no message text, no SQL, no values. */
function dbFailure(code, err, details = {}) {
  return new MigrationError(code, `Database operation failed (${(err && err.code) || 'unknown'})`, {
    ...details,
    dbCode: (err && err.code) || null,
  });
}

module.exports = { MigrationError, dbFailure };
