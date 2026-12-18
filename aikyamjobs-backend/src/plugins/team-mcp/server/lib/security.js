'use strict';

const crypto = require('crypto');
const { getConfig } = require('./config');

/** 256-bit random secret, base64url, with a readable prefix (helps secret scanners). */
function newSecret(prefix) {
  return `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** RFC 7636 S256: BASE64URL(SHA256(code_verifier)) === code_challenge. */
function pkceMatches(verifier, challenge) {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const computed = crypto.createHash('sha256').update(verifier).digest('base64url');
  return safeEqual(computed, challenge);
}

function sixDigitCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

/**
 * Code hash: keyed (HMAC) so the database alone can't be brute-forced back to
 * a live code, and bound to its sign-in request so a code works nowhere else.
 */
function codeHash(requestId, code) {
  return crypto.createHmac('sha256', getConfig().codeKey).update(`${requestId}:${code}`).digest('hex');
}

function normEmail(value) {
  return String(value || '').trim().toLowerCase();
}

/**
 * The one access check, used at sign-in and on every MCP request: on the
 * MCP_ALLOWED_EMAILS list AND an active, unblocked Strapi admin user.
 * Deactivating someone in Strapi (Settings -> Users) cuts them off at once.
 */
async function findAllowedUser(email) {
  const e = normEmail(email);
  if (!e || !getConfig().allowedEmails.includes(e)) return null;
  const user = await strapi.db.query('admin::user').findOne({
    where: { email: { $eqi: e } },
    select: ['id', 'email', 'firstname', 'isActive', 'blocked'],
  });
  if (!user || !user.isActive || user.blocked) return null;
  return { id: user.id, email: e, name: user.firstname || e.split('@')[0] };
}

/**
 * Small in-memory sliding-window limiter for flood control (per process).
 * Bounded: past MAX_KEYS it drops expired keys (each by its own window),
 * then the oldest, so made-up keys can't grow memory or make every call slow.
 */
const windows = new Map(); // key -> { windowMs, hits: number[] }
const MAX_KEYS = 20000;
function tooMany(key, max, windowMs) {
  const now = Date.now();
  const entry = windows.get(key) || { windowMs, hits: [] };
  entry.hits = entry.hits.filter((t) => now - t < windowMs);
  if (entry.hits.length >= max) {
    windows.set(key, entry);
    return true;
  }
  entry.hits.push(now);
  windows.delete(key); // re-insert so Map order is least-recently-used first
  windows.set(key, entry);
  if (windows.size > MAX_KEYS) {
    for (const [k, v] of windows) if (!v.hits.some((t) => now - t < v.windowMs)) windows.delete(k);
    for (const k of windows.keys()) {
      if (windows.size <= MAX_KEYS * 0.8) break;
      windows.delete(k);
    }
  }
  return false;
}

// Runs fn after every earlier call with the same key has finished, so a
// read-check-write (attempt counters, hourly limits) can't be raced by
// parallel requests. In-process: right for this one-process (PM2 fork, SQLite)
// backend; would need a database lock if the backend ever ran clustered.
const chains = new Map();
function serialize(key, fn) {
  const prev = chains.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(() => {}, () => {});
  chains.set(key, tail);
  tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  return run;
}

module.exports = { newSecret, sha256, safeEqual, pkceMatches, sixDigitCode, codeHash, normEmail, findAllowedUser, tooMany, serialize };
