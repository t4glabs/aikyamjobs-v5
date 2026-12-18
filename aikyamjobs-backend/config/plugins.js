module.exports = ({ env }) => ({
  'follow-ups': {
    enabled: true,
    resolve: './src/plugins/follow-ups',
  },
  'application-review': {
    enabled: true,
    resolve: './src/plugins/application-review',
  },
  'plausible-dashboard': {
    enabled: true,
    resolve: './src/plugins/plausible-dashboard',
  },
  // Claude team connector (MCP + OAuth). Off unless MCP_PUBLIC_URL,
  // MCP_ALLOWED_EMAILS and (in production) MCP_GATEWAY_SECRET are set --
  // see src/plugins/team-mcp/README.md.
  'team-mcp': {
    enabled: true,
    resolve: './src/plugins/team-mcp',
  },
  upload: {
    config: {
      provider: 'local',
      sizeLimit: 100000000, // 100MB
      providerOptions: {},
      actionOptions: {
        upload: {},
        uploadStream: {},
        delete: {},
      },
      // This forces Strapi to use the PUBLIC_URL for all upload URLs
      breakpoints: {
        xlarge: 1920,
        large: 1000,
        medium: 750,
        small: 500,
        xsmall: 64,
      },
    },
  },
});
