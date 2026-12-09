'use strict';

/** The existing confirmation text, unchanged for every business (D5, backend/server.js). */
function buildAckMessage(name) {
  return `Hi ${name}, thank you for contacting First Advisors Insurance. Our team will get back to you shortly. For help call 1800-890-9195.`;
}

module.exports = { buildAckMessage };
