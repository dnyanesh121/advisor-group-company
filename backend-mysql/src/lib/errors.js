'use strict';

class AppError extends Error {
  constructor(status, code, message, { expose = true } = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.expose = expose;
  }
}

module.exports = { AppError };
