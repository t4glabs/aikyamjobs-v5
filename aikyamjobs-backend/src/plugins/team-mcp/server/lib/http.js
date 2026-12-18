'use strict';

const crypto = require('crypto');
const { getConfig } = require('./config');

function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

/**
 * Every connector route calls this first. Returns false (and answers 404)
 * when the connector is switched off or the request didn't come in on the
 * connector's own host -- e.g. https://aikyamjobs.org/api/team-mcp/... via
 * the main site's /api proxy. Uses the raw Host header, never
 * X-Forwarded-Host: nginx picks its server block by Host, so Host is what
 * actually routed the request, while X-Forwarded-Host passes through the
 * main site's /api block from the client untouched.
 */
function guard(ctx) {
  const cfg = getConfig();
  const host = String(ctx.request.header.host || '').toLowerCase();
  // The gateway header is set only by the mcp.aikyamjobs.org nginx site.
  // Host alone isn't enough: a request whose request-line names aikyamjobs.org
  // lands in the main site's /api block, which forwards whatever Host the
  // client sent.
  const gatewayOk = !cfg.gatewaySecret || safeEqual(ctx.request.header['x-team-mcp-gateway'] || '', cfg.gatewaySecret);
  if (!cfg.enabled || !gatewayOk || host !== cfg.host.toLowerCase()) {
    ctx.status = 404;
    ctx.body = 'Not found';
    return false;
  }
  ctx.set('Cache-Control', 'no-store');
  ctx.set('Pragma', 'no-cache');
  ctx.set('X-Content-Type-Options', 'nosniff');
  ctx.set('Referrer-Policy', 'no-referrer');
  return true;
}

function json(ctx, status, body, headers = {}) {
  ctx.status = status;
  for (const [k, v] of Object.entries(headers)) ctx.set(k, v);
  ctx.type = 'application/json';
  ctx.body = JSON.stringify(body);
}

/** OAuth error response (RFC 6749 section 5.2). */
function oauthError(ctx, status, error, description, headers) {
  json(ctx, status, { error, error_description: description }, headers);
}

module.exports = { guard, json, oauthError };
