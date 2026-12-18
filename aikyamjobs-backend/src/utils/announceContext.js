'use strict';

/**
 * Lets a caller publish jobs without the Telegram channel post that a
 * first publish normally triggers (src/document-middlewares/job.js). Used by
 * the team connector: its reverts never announce, and its applies only
 * announce when the person asked for it. Scoped with AsyncLocalStorage, so
 * it only affects the publish calls made inside the callback.
 */

const { AsyncLocalStorage } = require('node:async_hooks');

const store = new AsyncLocalStorage();

function withoutChannelAnnouncement(fn) {
  return store.run({ suppress: true }, fn);
}

function channelAnnouncementSuppressed() {
  return store.getStore()?.suppress === true;
}

module.exports = { withoutChannelAnnouncement, channelAnnouncementSuppressed };
