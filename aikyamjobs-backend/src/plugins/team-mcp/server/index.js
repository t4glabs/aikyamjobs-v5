'use strict';

const contentTypes = require('./content-types');
const controllers = require('./controllers');
const routes = require('./routes');
const { getConfig } = require('./lib/config');

module.exports = () => ({
  contentTypes,
  controllers,
  routes,
  bootstrap({ strapi }) {
    const cfg = getConfig();
    if (cfg.enabled) {
      strapi.log.info(`[team-mcp] connector on at ${cfg.resource} for ${cfg.allowedEmails.length} allowed email(s)`);
    } else {
      strapi.log.info(`[team-mcp] connector off: ${cfg.offReason}`);
    }
  },
});
