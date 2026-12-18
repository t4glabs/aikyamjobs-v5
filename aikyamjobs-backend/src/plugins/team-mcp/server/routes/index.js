'use strict';

// Mounted by Strapi at /api/team-mcp/... ; in production nginx serves the
// mcp.aikyamjobs.org host's "/" from there (deployment-configs/nginx-mcp.aikyamjobs.org.conf),
// and every handler 404s unless the request came in on that host.
// auth:false because these routes do their own OAuth / bearer-token checks.
const open = { auth: false, policies: [], middlewares: [] };

module.exports = {
  'content-api': {
    type: 'content-api',
    routes: [
      { method: 'GET', path: '/.well-known/oauth-protected-resource', handler: 'oauth.protectedResource', config: open },
      { method: 'GET', path: '/.well-known/oauth-protected-resource/mcp', handler: 'oauth.protectedResource', config: open },
      { method: 'GET', path: '/.well-known/oauth-authorization-server', handler: 'oauth.authServer', config: open },
      { method: 'POST', path: '/register', handler: 'oauth.register', config: open },
      { method: 'GET', path: '/authorize', handler: 'oauth.authorizeGet', config: open },
      { method: 'POST', path: '/authorize', handler: 'oauth.authorizePost', config: open },
      { method: 'POST', path: '/token', handler: 'oauth.token', config: open },
      { method: 'POST', path: '/mcp', handler: 'mcp.handle', config: open },
      { method: 'GET', path: '/mcp', handler: 'mcp.notAllowed', config: open },
      { method: 'DELETE', path: '/mcp', handler: 'mcp.notAllowed', config: open },
    ],
  },
};
