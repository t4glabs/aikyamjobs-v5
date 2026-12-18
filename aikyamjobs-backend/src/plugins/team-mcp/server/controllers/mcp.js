'use strict';

/**
 * MCP over Streamable HTTP, stateless, JSON responses only (no SSE stream,
 * no server-initiated messages). Every request must carry a valid Bearer
 * access token; the person behind it is re-checked against the allowlist
 * and Strapi's admin users on every call.
 */

const { getConfig } = require('../lib/config');
const { guard, json } = require('../lib/http');
const sec = require('../lib/security');
const { TOOLS, INSTRUCTIONS } = require('../mcp/tools');
const { InputError } = require('../mcp/jobs');

const SESSION = 'plugin::team-mcp.mcp-session';
const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const ALLOWED_ORIGINS = ['https://claude.ai', 'https://claude.com'];
const MAX_BODY = 1024 * 1024;

function unauthorized(ctx, error) {
  const cfg = getConfig();
  const params = [`realm="aikyam-jobs"`, `resource_metadata="${cfg.baseUrl}/.well-known/oauth-protected-resource"`];
  if (error) params.push(`error="${error}"`);
  json(ctx, 401, { error: error || 'unauthorized' }, { 'WWW-Authenticate': `Bearer ${params.join(', ')}` });
}

async function authenticate(ctx) {
  const header = String(ctx.request.header.authorization || '');
  if (!/^Bearer\s+/i.test(header)) return { error: null };
  const token = header.replace(/^Bearer\s+/i, '').trim();
  if (!token.startsWith('ajm_at_') || token.length > 200) return { error: 'invalid_token' };
  const now = new Date();
  const session = await strapi.db.query(SESSION).findOne({ where: { accessTokenHash: sec.sha256(token) } });
  if (
    !session ||
    session.revoked ||
    new Date(session.accessExpiresAt) < now ||
    new Date(session.absoluteExpiresAt) < now
  ) {
    return { error: 'invalid_token' };
  }
  const user = await sec.findAllowedUser(session.email);
  if (!user) return { error: 'invalid_token' };
  if (!session.lastUsedAt || now - new Date(session.lastUsedAt) > 5 * 60 * 1000) {
    await strapi.db.query(SESSION).update({ where: { id: session.id }, data: { lastUsedAt: now } });
  }
  return { user };
}

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function callTool(user, params) {
  const tool = TOOLS.find((t) => t.name === params?.name);
  if (!tool) return { error: [-32602, `Unknown tool: ${params?.name}`] };
  const args = params.arguments ?? {};
  if (typeof args !== 'object' || Array.isArray(args)) return { error: [-32602, 'arguments must be an object'] };
  const allowed = Object.keys(tool.inputSchema.properties || {});
  const extra = Object.keys(args).filter((k) => !allowed.includes(k));
  const text = (value) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }] });
  if (extra.length) return { result: { ...text(`Unknown argument(s): ${extra.join(', ')}.`), isError: true } };
  const missing = (tool.inputSchema.required || []).filter((k) => args[k] === undefined);
  if (missing.length) return { result: { ...text(`Missing argument(s): ${missing.join(', ')}.`), isError: true } };

  strapi.log.info(`[team-mcp] ${user.email} -> ${tool.name}`);
  try {
    return { result: text(await tool.run(user, args)) };
  } catch (err) {
    if (err instanceof InputError) return { result: { ...text(err.message), isError: true } };
    const ref = Math.random().toString(36).slice(2, 8);
    strapi.log.error(`[team-mcp] ${tool.name} failed (ref ${ref}): ${err.stack || err}`);
    return { result: { ...text(`Something went wrong on the server (ref ${ref}). If this was apply or revert, use get_change to see which jobs were done.`), isError: true } };
  }
}

module.exports = {
  async notAllowed(ctx) {
    if (!guard(ctx)) return;
    ctx.set('Allow', 'POST');
    json(ctx, 405, { error: 'Use POST. This server does not offer an SSE stream.' });
  },

  async handle(ctx) {
    if (!guard(ctx)) return;
    const origin = ctx.request.header.origin;
    if (origin && !ALLOWED_ORIGINS.includes(origin)) return json(ctx, 403, { error: 'Origin not allowed' });
    if (Number(ctx.request.header['content-length'] || 0) > MAX_BODY) return json(ctx, 413, { error: 'Request too large' });

    const { user, error } = await authenticate(ctx);
    if (!user) return unauthorized(ctx, error);
    if (sec.tooMany(`mcp:${user.email}`, 300, 10 * 60 * 1000)) {
      return json(ctx, 429, rpcError(null, -32000, 'Too many requests. Slow down for a few minutes.'));
    }

    const msg = ctx.request.body;
    if (Array.isArray(msg)) return json(ctx, 400, rpcError(null, -32600, 'Batch requests are not supported.'));
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return json(ctx, 400, rpcError(null, -32600, 'Invalid JSON-RPC request.'));
    }
    const isNotification = msg.id === undefined || msg.id === null;
    if (isNotification) {
      // Body first: Koa turns an empty body into 204 unless the status is set after it.
      ctx.body = null;
      ctx.status = 202;
      return;
    }

    const { id, method, params } = msg;
    if (method === 'initialize') {
      const asked = params?.protocolVersion;
      return json(ctx, 200, rpcResult(id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'aikyam-jobs-team', title: 'aikyam jobs (team)', version: '1.0.0' },
        instructions: INSTRUCTIONS,
      }));
    }
    if (method === 'ping') return json(ctx, 200, rpcResult(id, {}));
    if (method === 'tools/list') {
      return json(ctx, 200, rpcResult(id, {
        tools: TOOLS.map(({ run, ...t }) => t),
      }));
    }
    if (method === 'tools/call') {
      const { result, error: err } = await callTool(user, params);
      return json(ctx, 200, err ? rpcError(id, err[0], err[1]) : rpcResult(id, result));
    }
    return json(ctx, 200, rpcError(id, -32601, `Method not found: ${method}`));
  },
};
