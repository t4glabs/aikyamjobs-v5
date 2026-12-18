'use strict';

/**
 * A deliberately small OAuth 2.1 authorization server for the team
 * connector, the shape Claude's custom connectors expect (MCP authorization
 * spec): protected-resource + authorization-server metadata, dynamic client
 * registration, authorization code + PKCE (S256 only), rotating refresh
 * tokens. Sign-in is a 6-digit code emailed to an allowlisted address and
 * typed into the same page, so the code only ever completes the sign-in
 * that was started in the browser it's typed into.
 *
 * Security choices worth knowing:
 *  - Client registration only accepts Claude's own callback URLs (plus
 *    anything in MCP_EXTRA_REDIRECT_URIS, and loopback only when
 *    MCP_ALLOW_LOOPBACK=true). So nobody can register a client that would
 *    send codes to their own server, or to a localhost URL they then talk
 *    someone into pasting.
 *  - Before client_id + redirect_uri are validated, errors are shown as a
 *    page, never redirected (no open redirect).
 *  - Only hashes of codes and tokens are stored. Codes are single-use;
 *    replaying an authorization code or an old refresh token revokes the
 *    session it produced.
 *  - The same page for allowed and not-allowed emails (no account
 *    enumeration); codes are rate-limited per request and per email.
 *  - The staff Telegram group hears about every new sign-in, every replayed
 *    code or refresh token, and any email hitting its code limits.
 */

const { getConfig } = require('../lib/config');
const { guard, json, oauthError } = require('../lib/http');
const sec = require('../lib/security');
const pages = require('../lib/pages');
const { sendEmail } = require('../../../../utils/mailer');
const { staffNotify, esc } = require('../lib/notify');

const CLIENT = 'plugin::team-mcp.mcp-client';
const LOGIN = 'plugin::team-mcp.mcp-login';
const SESSION = 'plugin::team-mcp.mcp-session';
const HOUR = 60 * 60 * 1000;

const str = (v, max) => (typeof v === 'string' && v.length <= max ? v : null);
const ip = (ctx) => ctx.request.ip || 'unknown';

// Per-email limits, kept in the database and counted across every sign-in
// attempt (per-IP limits alone can't hold guessing back: addresses are
// cheap). Six digits, 10 wrong tries a day: about 1 in 270 over a whole year
// of nonstop guessing, and every attempt also emails the real person a code
// they didn't ask for, and alerts the staff group at the limits.
const MAX_FAILED_CODES_PER_DAY = 10;
const MAX_CODES_PER_HOUR = 5;
const MAX_CODES_PER_DAY = 15;
async function emailTotals(email, windowMs) {
  if (!email) return { sent: 0, failed: 0 };
  const rows = await strapi.db.query(LOGIN).findMany({
    where: { email, createdAt: { $gt: new Date(Date.now() - windowMs) } },
    select: ['codesSent', 'failedCodes'],
  });
  return rows.reduce((t, r) => ({ sent: t.sent + (r.codesSent || 0), failed: t.failed + (r.failedCodes || 0) }), { sent: 0, failed: 0 });
}
const failedCodesToday = async (email) => (await emailTotals(email, 24 * HOUR)).failed;
const EMAIL_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

function resourceOk(value) {
  if (value === undefined || value === null || value === '') return true;
  const { resource, baseUrl } = getConfig();
  return [resource, `${resource}/`, baseUrl, `${baseUrl}/`].includes(value);
}

function redirectUriAllowed(uri) {
  if (typeof uri !== 'string' || uri.length > 300) return false;
  if (getConfig().allowedRedirects.includes(uri)) return true;
  // Loopback (RFC 8252), e.g. Claude Code: http://localhost:PORT/callback
  return (
    getConfig().allowLoopback &&
    /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}(\/[A-Za-z0-9\-._~/]*)?$/.test(uri)
  );
}

function redirectWith(ctx, redirectUri, params) {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  url.searchParams.set('iss', getConfig().issuer);
  ctx.status = 302;
  ctx.redirect(url.toString());
}

function tokenResponse(ctx, access, refresh) {
  json(ctx, 200, {
    access_token: access,
    token_type: 'Bearer',
    expires_in: Math.floor(getConfig().accessTtlMs / 1000),
    refresh_token: refresh,
    scope: 'jobs',
  });
}

async function revokeSession(id) {
  if (id) await strapi.db.query(SESSION).update({ where: { id }, data: { revoked: true } });
}

async function authorizeStep(ctx) {
  const cfg = getConfig();
  const body = ctx.request.body && typeof ctx.request.body === 'object' ? ctx.request.body : {};
  const requestId = str(body.request_id, 100);
  const login = requestId ? await strapi.db.query(LOGIN).findOne({ where: { requestId } }) : null;
  if (!login || new Date(login.expiresAt) < new Date() || login.authCodeHash) {
    return pages.errorPage(ctx, 400, 'This sign-in has expired or was already used.');
  }
  const action = `${cfg.baseUrl}/authorize`;
  const redirectOrigin = new URL(login.redirectUri).origin;

  if (body.step === 'email') {
    const email = sec.normEmail(str(body.email, 200));
    if (!EMAIL_RE.test(email)) {
      return pages.emailStep(ctx, {
        action,
        requestId,
        redirectHost: new URL(login.redirectUri).host,
        error: 'Enter a valid email address.',
      });
    }
    if (login.email && login.email !== email) {
      return pages.errorPage(ctx, 400, 'To use a different email, start again from Claude.');
    }
    if ((login.codesSent || 0) >= 3) {
      return pages.errorPage(ctx, 429, 'Too many codes requested for this sign-in.');
    }
    const hour = await emailTotals(email, HOUR);
    const day = await emailTotals(email, 24 * HOUR);
    const user = await sec.findAllowedUser(email);
    const overLimit =
      hour.sent >= MAX_CODES_PER_HOUR || day.sent >= MAX_CODES_PER_DAY || day.failed >= MAX_FAILED_CODES_PER_DAY;
    // A code exists only if it is really emailed: none for unknown emails,
    // and none while this email is over its limits.
    const issue = Boolean(user) && !overLimit;
    if (user && overLimit) {
      staffNotify(
        `🔐 <b>Claude connector:</b> sign-in codes for ${esc(email)} are on hold (too many requests or wrong codes). If that wasn't them, someone is trying to get in.`,
        { throttleKey: `mcp-limit:${email}`, throttleMs: 6 * HOUR },
      );
    }
    const code = sec.sixDigitCode();
    await strapi.db.query(LOGIN).update({
      where: { id: login.id },
      data: {
        email,
        codeHash: issue ? sec.codeHash(requestId, code) : null,
        codeExpiresAt: new Date(Date.now() + cfg.codeTtlMs),
        codeAttempts: 0,
        codesSent: (login.codesSent || 0) + 1,
      },
    });
    if (issue) {
      if (cfg.logLoginCodes) strapi.log.info(`[team-mcp] (dev) sign-in code for ${email}: ${code}`);
      // Not awaited, so allowed and not-allowed emails answer equally fast.
      // The code is never in the subject: the mailer logs subjects on failure.
      const host = new URL(cfg.baseUrl).host;
      const when = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
      sendEmail({
        to: email,
        subject: 'Your aikyam jobs connector code',
        text: `Your code to connect Claude to the aikyam jobs team tools (requested ${when} IST): ${code}\n\nOnly use it if YOU clicked Connect in your own Claude in the last few minutes. Type it only on ${host}, in the tab where you asked for it. Never send it or paste it to anyone, and never paste a URL from that page to anyone.\n\nIt works for 10 minutes. If you didn't just try to connect Claude, ignore this email and tell Jinso.`,
        html: `<p>Your code to connect Claude to the aikyam jobs team tools (requested ${pages.esc(when)} IST):</p><p style="font-size:28px;font-weight:700;letter-spacing:4px;margin:16px 0">${code}</p><p><strong>Only use it if you clicked Connect in your own Claude in the last few minutes.</strong> Type it only on <strong>${pages.esc(host)}</strong>, in the tab where you asked for it. Never send it or paste it to anyone, and never paste a URL from that page to anyone.</p><p style="color:#666;font-size:13px">It works for 10 minutes. If you didn't just try to connect Claude, ignore this email and tell Jinso.</p>`,
      }).catch((err) => strapi.log.error(`[team-mcp] code email failed: ${err.message}`));
    }
    strapi.log.info(`[team-mcp] sign-in code requested for ${email} (${!user ? 'not allowed' : issue ? 'sent' : 'held back: over the limit'})`);
    return pages.codeStep(ctx, { action, requestId, redirectOrigin });
  }

  if (body.step === 'code') {
    if ((login.codeAttempts || 0) >= 5) {
      return pages.errorPage(ctx, 429, 'Too many wrong codes. Start again from Claude.');
    }
    if ((await failedCodesToday(login.email)) >= MAX_FAILED_CODES_PER_DAY) {
      if (await sec.findAllowedUser(login.email)) {
        staffNotify(
          `🔐 <b>Claude connector:</b> ${esc(login.email)} hit 10 wrong sign-in codes today; sign-in is locked for that email until tomorrow. If that wasn't them, someone is trying to get in.`,
          { throttleKey: `mcp-lock:${login.email}`, throttleMs: 6 * HOUR },
        );
      }
      return pages.errorPage(ctx, 429, 'Too many wrong codes for this email today. Try again tomorrow, or ask Jinso to clear it.');
    }
    const code = String(str(body.code, 10) || '').trim();
    const fresh = login.codeExpiresAt && new Date(login.codeExpiresAt) > new Date();
    const valid =
      /^\d{6}$/.test(code) && fresh && login.codeHash && sec.safeEqual(sec.codeHash(requestId, code), login.codeHash);

    if (!valid) {
      const attempts = (login.codeAttempts || 0) + 1;
      await strapi.db.query(LOGIN).update({
        where: { id: login.id },
        data: { codeAttempts: attempts, failedCodes: (login.failedCodes || 0) + 1 },
      });
      const left = Math.max(0, 5 - attempts);
      return pages.codeStep(ctx, {
        action,
        requestId,
        redirectOrigin,
        error: !fresh ? 'That code has expired. Start again from Claude.' : `That code isn't right. ${left} ${left === 1 ? 'try' : 'tries'} left.`,
      });
    }

    const user = await sec.findAllowedUser(login.email);
    if (!user) return pages.errorPage(ctx, 403, 'This account no longer has access.');

    // Single use: only the request that clears codeHash gets to continue.
    const authCode = sec.newSecret('ajac');
    const { count } = await strapi.db.query(LOGIN).updateMany({
      where: { id: login.id, codeHash: login.codeHash },
      data: {
        codeHash: null,
        authCodeHash: sec.sha256(authCode),
        authCodeExpiresAt: new Date(Date.now() + cfg.authCodeTtlMs),
      },
    });
    if (count !== 1) return pages.errorPage(ctx, 400, 'This sign-in was already completed.');

    strapi.log.info(`[team-mcp] ${user.email} signed in (client ${login.clientId})`);
    return redirectWith(ctx, login.redirectUri, { code: authCode, state: login.state });
  }

  return pages.errorPage(ctx, 400, 'Unexpected request.');
}

module.exports = {
  async protectedResource(ctx) {
    if (!guard(ctx)) return;
    const cfg = getConfig();
    json(ctx, 200, {
      resource: cfg.resource,
      authorization_servers: [cfg.issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: ['jobs'],
      resource_name: 'aikyam jobs team connector',
    });
  },

  async authServer(ctx) {
    if (!guard(ctx)) return;
    const cfg = getConfig();
    json(ctx, 200, {
      issuer: cfg.issuer,
      authorization_endpoint: `${cfg.baseUrl}/authorize`,
      token_endpoint: `${cfg.baseUrl}/token`,
      registration_endpoint: `${cfg.baseUrl}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: ['jobs'],
      authorization_response_iss_parameter_supported: true,
    });
  },

  async register(ctx) {
    if (!guard(ctx)) return;
    if (sec.tooMany(`reg:${ip(ctx)}`, 10, HOUR) || sec.tooMany('reg:all', 60, HOUR)) {
      return oauthError(ctx, 429, 'temporarily_unavailable', 'Too many registrations. Try again later.');
    }
    const body = ctx.request.body && typeof ctx.request.body === 'object' ? ctx.request.body : {};
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5 || !uris.every(redirectUriAllowed)) {
      return oauthError(ctx, 400, 'invalid_redirect_uri', 'Only Claude\'s own callback URLs (or loopback) can be registered.');
    }
    const method = body.token_endpoint_auth_method ?? 'client_secret_basic';
    if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) {
      return oauthError(ctx, 400, 'invalid_client_metadata', 'Unsupported token_endpoint_auth_method.');
    }
    const grants = body.grant_types ?? ['authorization_code', 'refresh_token'];
    if (!Array.isArray(grants) || !grants.includes('authorization_code') || !grants.every((g) => ['authorization_code', 'refresh_token'].includes(g))) {
      return oauthError(ctx, 400, 'invalid_client_metadata', 'Unsupported grant_types.');
    }
    const responseTypes = body.response_types ?? ['code'];
    if (!Array.isArray(responseTypes) || responseTypes.some((r) => r !== 'code')) {
      return oauthError(ctx, 400, 'invalid_client_metadata', 'Only response_type "code" is supported.');
    }
    const clientName = (str(body.client_name, 100) || 'Claude').replace(/[\u0000-\u001f\u007f]/g, '');

    // Opportunistic cleanup: registrations that never completed a sign-in.
    await strapi.db.query(CLIENT).deleteMany({
      where: { lastUsedAt: { $null: true }, createdAt: { $lt: new Date(Date.now() - 7 * 24 * HOUR) } },
    });

    const clientId = `ajc_${require('crypto').randomBytes(16).toString('base64url')}`;
    const secret = method === 'none' ? null : sec.newSecret('ajcs');
    await strapi.db.query(CLIENT).create({
      data: {
        clientId,
        clientSecretHash: secret ? sec.sha256(secret) : null,
        clientName,
        redirectUris: uris,
        tokenEndpointAuthMethod: method,
      },
    });

    json(ctx, 201, {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_name: clientName,
      redirect_uris: uris,
      token_endpoint_auth_method: method,
      grant_types: grants,
      response_types: ['code'],
    });
  },

  async authorizeGet(ctx) {
    if (!guard(ctx)) return;
    if (sec.tooMany(`auth:${ip(ctx)}`, 30, 10 * 60 * 1000) || sec.tooMany('auth:all', 300, HOUR)) {
      return pages.errorPage(ctx, 429, 'Too many attempts. Wait a few minutes.');
    }
    const q = ctx.query || {};
    const clientId = str(q.client_id, 100);
    const redirectUri = str(q.redirect_uri, 300);
    const client = clientId ? await strapi.db.query(CLIENT).findOne({ where: { clientId } }) : null;
    if (!client) return pages.errorPage(ctx, 400, 'Unknown client.');
    if (!redirectUri || !(client.redirectUris || []).includes(redirectUri)) {
      return pages.errorPage(ctx, 400, 'This return address is not registered for this client.');
    }

    // From here on, errors go back to the (now verified) client.
    const state = q.state === undefined ? null : str(q.state, 500);
    if (q.state !== undefined && state === null) return pages.errorPage(ctx, 400, 'Invalid state.');
    if (q.response_type !== 'code') {
      return redirectWith(ctx, redirectUri, { error: 'unsupported_response_type', state });
    }
    const challenge = str(q.code_challenge, 43);
    if (!challenge || !/^[A-Za-z0-9\-_]{43}$/.test(challenge) || q.code_challenge_method !== 'S256') {
      return redirectWith(ctx, redirectUri, { error: 'invalid_request', error_description: 'PKCE with S256 is required.', state });
    }
    if (!resourceOk(q.resource)) {
      return redirectWith(ctx, redirectUri, { error: 'invalid_target', state });
    }
    const scope = q.scope === undefined ? null : str(q.scope, 200);

    const cfg = getConfig();
    await strapi.db.query(LOGIN).deleteMany({ where: { expiresAt: { $lt: new Date(Date.now() - 24 * HOUR) } } });
    const requestId = sec.newSecret('ajr');
    await strapi.db.query(LOGIN).create({
      data: {
        requestId,
        clientId,
        redirectUri,
        state,
        codeChallenge: challenge,
        scope,
        resource: typeof q.resource === 'string' ? q.resource : null,
        codeAttempts: 0,
        failedCodes: 0,
        codesSent: 0,
        expiresAt: new Date(Date.now() + cfg.loginTtlMs),
      },
    });

    pages.emailStep(ctx, {
      action: `${cfg.baseUrl}/authorize`,
      requestId,
      redirectHost: new URL(redirectUri).host,
    });
  },

  async authorizePost(ctx) {
    if (!guard(ctx)) return;
    if (sec.tooMany(`auth:${ip(ctx)}`, 30, 10 * 60 * 1000) || sec.tooMany('authpost:all', 600, HOUR)) {
      return pages.errorPage(ctx, 429, 'Too many attempts. Wait a few minutes.');
    }
    // One sign-in step at a time: every attempt counter and limit below is a
    // read-check-write that parallel requests would otherwise race past.
    // Sign-ins are rare and each step takes milliseconds.
    return sec.serialize('authorize-post', () => authorizeStep(ctx));
  },

  async token(ctx) {
    if (!guard(ctx)) return;
    if (sec.tooMany(`token:${ip(ctx)}`, 60, 10 * 60 * 1000)) {
      return oauthError(ctx, 429, 'temporarily_unavailable', 'Too many requests.');
    }
    const cfg = getConfig();
    const body = ctx.request.body && typeof ctx.request.body === 'object' ? ctx.request.body : {};

    // Client authentication: HTTP Basic or client_id/client_secret in the body.
    let basicId = null;
    let basicSecret = null;
    const authz = String(ctx.request.header.authorization || '');
    if (authz.toLowerCase().startsWith('basic ')) {
      try {
        const decoded = Buffer.from(authz.slice(6).trim(), 'base64').toString('utf8');
        const i = decoded.indexOf(':');
        if (i > 0) {
          basicId = decodeURIComponent(decoded.slice(0, i));
          basicSecret = decodeURIComponent(decoded.slice(i + 1));
        }
      } catch {
        return oauthError(ctx, 401, 'invalid_client', 'Malformed client credentials.');
      }
    }
    const bodyId = str(body.client_id, 100);
    if (basicId && bodyId && basicId !== bodyId) return oauthError(ctx, 400, 'invalid_request', 'Conflicting client_id.');
    const clientId = basicId || bodyId;
    const client = clientId ? await strapi.db.query(CLIENT).findOne({ where: { clientId } }) : null;
    if (!client) return oauthError(ctx, 401, 'invalid_client', 'Unknown client.');
    if (client.tokenEndpointAuthMethod !== 'none') {
      const secret = basicSecret ?? str(body.client_secret, 200);
      if (!secret || !client.clientSecretHash || !sec.safeEqual(sec.sha256(secret), client.clientSecretHash)) {
        return oauthError(ctx, 401, 'invalid_client', 'Client authentication failed.');
      }
    }

    const now = new Date();

    if (body.grant_type === 'authorization_code') {
      const code = str(body.code, 200);
      const login = code ? await strapi.db.query(LOGIN).findOne({ where: { authCodeHash: sec.sha256(code) } }) : null;
      if (!login) return oauthError(ctx, 400, 'invalid_grant', 'Invalid authorization code.');
      if (login.authCodeUsedAt) {
        await revokeSession(login.sessionId);
        staffNotify(`🔐 <b>Claude connector:</b> a sign-in code for ${esc(login.email)} was used twice, so that sign-in was cancelled. Worth a quick check with them.`);
        return oauthError(ctx, 400, 'invalid_grant', 'Authorization code already used.');
      }
      const { count } = await strapi.db.query(LOGIN).updateMany({
        where: { id: login.id, authCodeUsedAt: { $null: true } },
        data: { authCodeUsedAt: now },
      });
      if (count !== 1) return oauthError(ctx, 400, 'invalid_grant', 'Authorization code already used.');
      if (login.clientId !== client.clientId) return oauthError(ctx, 400, 'invalid_grant', 'Code was issued to another client.');
      if (body.redirect_uri !== login.redirectUri) return oauthError(ctx, 400, 'invalid_grant', 'redirect_uri mismatch.');
      if (!login.authCodeExpiresAt || new Date(login.authCodeExpiresAt) < now) {
        return oauthError(ctx, 400, 'invalid_grant', 'Authorization code expired.');
      }
      if (!sec.pkceMatches(body.code_verifier, login.codeChallenge)) {
        return oauthError(ctx, 400, 'invalid_grant', 'PKCE verification failed.');
      }
      if (!resourceOk(body.resource)) return oauthError(ctx, 400, 'invalid_target', 'Unknown resource.');
      const user = await sec.findAllowedUser(login.email);
      if (!user) return oauthError(ctx, 400, 'invalid_grant', 'This account no longer has access.');

      const access = sec.newSecret('ajm_at');
      const refresh = sec.newSecret('ajm_rt');
      const session = await strapi.db.query(SESSION).create({
        data: {
          email: user.email,
          clientId: client.clientId,
          clientName: client.clientName,
          revoked: false,
          accessTokenHash: sec.sha256(access),
          accessExpiresAt: new Date(now.getTime() + cfg.accessTtlMs),
          refreshTokenHash: sec.sha256(refresh),
          refreshExpiresAt: new Date(now.getTime() + cfg.refreshTtlMs),
          absoluteExpiresAt: new Date(now.getTime() + cfg.sessionMaxMs),
          lastUsedAt: now,
        },
      });
      await strapi.db.query(LOGIN).update({ where: { id: login.id }, data: { sessionId: session.id } });
      await strapi.db.query(CLIENT).update({ where: { id: client.id }, data: { lastUsedAt: now } });
      staffNotify(
        `🔑 <b>Claude connector:</b> ${esc(user.name)} (${esc(user.email)}) connected Claude via ${esc(new URL(login.redirectUri).host)}. If that wasn't them, revoke it: Strapi → Content Manager → MCP session.`,
      );
      return tokenResponse(ctx, access, refresh);
    }

    if (body.grant_type === 'refresh_token') {
      const rt = str(body.refresh_token, 200);
      if (!rt) return oauthError(ctx, 400, 'invalid_request', 'refresh_token is required.');
      const h = sec.sha256(rt);
      const session = await strapi.db.query(SESSION).findOne({ where: { refreshTokenHash: h } });
      if (!session) {
        // An already-rotated refresh token came back: treat it as stolen.
        const reused = await strapi.db.query(SESSION).findOne({ where: { prevRefreshTokenHash: h } });
        if (reused) {
          await revokeSession(reused.id);
          strapi.log.warn(`[team-mcp] refresh token reuse for ${reused.email}; session revoked`);
          staffNotify(`🔐 <b>Claude connector:</b> an old sign-in token for ${esc(reused.email)} was reused, so that connection was cut off. They'll need to connect again; if it keeps happening, check with Jinso.`);
        }
        return oauthError(ctx, 400, 'invalid_grant', 'Invalid refresh token.');
      }
      if (
        session.revoked ||
        session.clientId !== client.clientId ||
        new Date(session.refreshExpiresAt) < now ||
        new Date(session.absoluteExpiresAt) < now
      ) {
        return oauthError(ctx, 400, 'invalid_grant', 'Session expired or revoked. Connect again.');
      }
      if (!resourceOk(body.resource)) return oauthError(ctx, 400, 'invalid_target', 'Unknown resource.');
      if (!(await sec.findAllowedUser(session.email))) {
        await revokeSession(session.id);
        return oauthError(ctx, 400, 'invalid_grant', 'This account no longer has access.');
      }
      const access = sec.newSecret('ajm_at');
      const refresh = sec.newSecret('ajm_rt');
      const { count } = await strapi.db.query(SESSION).updateMany({
        where: { id: session.id, refreshTokenHash: h },
        data: {
          accessTokenHash: sec.sha256(access),
          accessExpiresAt: new Date(now.getTime() + cfg.accessTtlMs),
          refreshTokenHash: sec.sha256(refresh),
          prevRefreshTokenHash: h,
          refreshExpiresAt: new Date(Math.min(now.getTime() + cfg.refreshTtlMs, new Date(session.absoluteExpiresAt).getTime())),
          lastUsedAt: now,
        },
      });
      if (count !== 1) return oauthError(ctx, 400, 'invalid_grant', 'Refresh token already used.');
      return tokenResponse(ctx, access, refresh);
    }

    return oauthError(ctx, 400, 'unsupported_grant_type', 'Use authorization_code or refresh_token.');
  },
};
