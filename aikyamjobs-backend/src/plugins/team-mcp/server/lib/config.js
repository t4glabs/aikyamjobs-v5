'use strict';

/**
 * All connector settings come from env (aikyamjobs-backend/.env). Nothing
 * here is ever derived from request headers: the public URL, issuer and
 * resource id are fixed strings, so a forged Host / X-Forwarded-* header
 * can't change where codes are sent or what tokens are valid for.
 *
 *   MCP_PUBLIC_URL        Base URL the connector is served at, no trailing
 *                         slash. Prod: https://mcp.aikyamjobs.org (nginx maps
 *                         that host's / to /api/team-mcp/). Local:
 *                         http://localhost:1337/api/team-mcp
 *   MCP_ALLOWED_EMAILS    Comma-separated. A person must be on this list AND
 *                         be an active, unblocked Strapi admin user.
 *   MCP_MAX_JOBS_PER_CHANGE  Default 50.
 *   MCP_MAX_APPLIES_PER_HOUR Default 10 (per person; reverts don't count).
 *   MCP_MAX_JOBS_PER_DAY     Default 300 (per person, jobs changed by applies).
 *   MCP_EXTRA_REDIRECT_URIS  Optional, comma-separated exact URIs allowed
 *                         at client registration besides Claude's own.
 *   MCP_GATEWAY_SECRET    Random string (32+ chars) that the mcp.aikyamjobs.org
 *                         nginx site adds as the X-Team-MCP-Gateway header.
 *                         Requests without it get 404, so the connector is
 *                         only reachable through that nginx site and never
 *                         via the main site's /api proxy, whatever Host a
 *                         client sends. Required when NODE_ENV=production.
 *   MCP_ALLOW_LOOPBACK    "true" also allows http://localhost redirect URIs
 *                         (desktop MCP clients). Off by default: the team
 *                         connects from claude.ai, and loopback redirects
 *                         make "paste me the URL" code phishing possible.
 *   MCP_LOG_LOGIN_CODES   "true" logs sign-in codes for local testing.
 *                         Ignored when NODE_ENV=production.
 *
 * The connector is OFF (every route answers 404) unless MCP_PUBLIC_URL and
 * MCP_ALLOWED_EMAILS are set (plus MCP_GATEWAY_SECRET in production).
 */

const crypto = require('crypto');

const CLAUDE_REDIRECTS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
];

function list(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

let cached;

function getConfig() {
  if (cached) return cached;
  const raw = String(process.env.MCP_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const allowedEmails = list(process.env.MCP_ALLOWED_EMAILS).map((e) => e.toLowerCase());

  let baseUrl = null;
  let host = null;
  if (raw) {
    try {
      const u = new URL(raw);
      const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
      if (u.protocol === 'https:' || (u.protocol === 'http:' && isLocal)) {
        baseUrl = raw;
        host = u.host;
      }
    } catch {
      baseUrl = null;
    }
  }

  const production = process.env.NODE_ENV === 'production';
  const gatewaySecret = String(process.env.MCP_GATEWAY_SECRET || '').trim();
  let offReason = null;
  if (!baseUrl) offReason = 'MCP_PUBLIC_URL is missing or not https';
  else if (!allowedEmails.length) offReason = 'MCP_ALLOWED_EMAILS is empty';
  else if (gatewaySecret && (gatewaySecret.length < 32 || /REPLACE|CHANGE|SECRET|EXAMPLE/i.test(gatewaySecret) || new Set(gatewaySecret).size < 10)) {
    offReason = 'MCP_GATEWAY_SECRET must be a random value of 32+ characters (openssl rand -hex 32), not a placeholder';
  }
  else if (production && !gatewaySecret) offReason = 'MCP_GATEWAY_SECRET is required in production';

  cached = {
    enabled: !offReason,
    offReason,
    gatewaySecret: gatewaySecret || null,
    allowLoopback: process.env.MCP_ALLOW_LOOPBACK === 'true',
    // Keys the stored sign-in code hashes, so a copy of the database alone
    // can't be used to recover a live code. Derived from Strapi's APP_KEYS.
    codeKey: crypto
      .createHash('sha256')
      .update(`team-mcp-code-key:${process.env.APP_KEYS || gatewaySecret || crypto.randomBytes(32).toString('hex')}`)
      .digest(),
    baseUrl,
    host,
    issuer: baseUrl,
    resource: baseUrl ? `${baseUrl}/mcp` : null,
    allowedEmails,
    maxJobsPerChange: int(process.env.MCP_MAX_JOBS_PER_CHANGE, 50),
    maxAppliesPerHour: int(process.env.MCP_MAX_APPLIES_PER_HOUR, 10),
    maxJobsPerDay: int(process.env.MCP_MAX_JOBS_PER_DAY, 300),
    allowedRedirects: [...CLAUDE_REDIRECTS, ...list(process.env.MCP_EXTRA_REDIRECT_URIS)],
    logLoginCodes:
      process.env.MCP_LOG_LOGIN_CODES === 'true' && process.env.NODE_ENV !== 'production',
    accessTtlMs: 60 * 60 * 1000, // 1 hour
    refreshTtlMs: 30 * 24 * 60 * 60 * 1000, // 30 days, rotated on every use
    sessionMaxMs: 90 * 24 * 60 * 60 * 1000, // hard cap: sign in again after 90 days
    loginTtlMs: 15 * 60 * 1000,
    codeTtlMs: 10 * 60 * 1000,
    authCodeTtlMs: 5 * 60 * 1000,
    changeTtlMs: 30 * 60 * 1000,
  };
  return cached;
}

module.exports = { getConfig };
