'use strict';

/** Short notes to the staff Telegram group (src/assist/notify.js). Optional: no-op without Telegram. */

const esc = (value) => String(value ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function staffNotify(html, opts) {
  try {
    require('../../../../assist/notify').send(html, opts).catch(() => {});
  } catch {
    /* Telegram is optional */
  }
}

module.exports = { staffNotify, esc };
