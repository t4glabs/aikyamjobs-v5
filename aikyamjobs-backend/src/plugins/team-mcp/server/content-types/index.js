'use strict';

// Singular names become the UIDs: plugin::team-mcp.mcp-client etc.
module.exports = {
  'mcp-client': require('./client'),
  'mcp-login': require('./login'),
  'mcp-session': require('./session'),
  'mcp-change': require('./change'),
};
