'use strict';

function notFound(req, res) {
  res.status(404).json({ success: false, message: 'Not found', requestId: req.id });
}

module.exports = { notFound };
