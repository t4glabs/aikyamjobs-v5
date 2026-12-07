'use strict';

/**
 * Minimal client for TypeSafe's System One API (Jev). One POST per request;
 * questions are answered in parallel by the model. Retries 429 (rate limit)
 * and 529 (overloaded) with backoff, honours retry-after, times out.
 * Never logs the request body (it carries CV text, even if redacted).
 */

const config = require('./config');

class JevError extends Error {
  constructor(message, { status, retryable } = {}) {
    super(message);
    this.name = 'JevError';
    this.status = status;
    this.retryable = !!retryable;
  }
}

function isConfigured() {
  return !!process.env.JEV_API_KEY;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{ state: any, questions: Record<string, object> }} body
 * @returns {Promise<{ model: string, answers: Record<string, any>, usage: { input_tokens: number, output_tokens: number } }>}
 */
async function ask({ state, questions }) {
  if (!isConfigured()) throw new JevError('JEV_API_KEY is not set', { retryable: false });
  const payload = JSON.stringify({ model: config.JEV_MODEL, state, questions });

  let lastErr;
  for (let attempt = 0; attempt <= config.JEV_MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.JEV_TIMEOUT_MS);
    try {
      const res = await fetch(config.JEV_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.JEV_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: payload,
        signal: controller.signal,
      });
      if (res.ok) {
        const data = await res.json();
        if (!data || typeof data.answers !== 'object') throw new JevError('Malformed Jev response', { retryable: true });
        return data;
      }
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      const retryable = res.status === 429 || res.status === 529 || res.status >= 500;
      lastErr = new JevError(`Jev HTTP ${res.status}: ${detail}`, { status: res.status, retryable });
      if (!retryable) throw lastErr;
      const retryAfter = Number(res.headers.get('retry-after'));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 800 * 2 ** attempt);
    } catch (err) {
      if (err instanceof JevError && !err.retryable) throw err;
      lastErr = err.name === 'AbortError' ? new JevError('Jev request timed out', { retryable: true }) : err;
      if (attempt < config.JEV_MAX_RETRIES) await sleep(800 * 2 ** attempt);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof JevError ? lastErr : new JevError(String(lastErr?.message || lastErr), { retryable: true });
}

/** Rough token estimate (chars / 4) used only to size request chunks. */
function estimateTokens(value) {
  return Math.ceil(JSON.stringify(value).length / 4);
}

/**
 * Splits a large question set into requests that fit the per-request
 * context budget (the state is counted once per question), runs a few in
 * parallel, and merges the answers back into one map.
 */
async function askChunked({ state, questions }) {
  const entries = Object.entries(questions);
  const stateTokens = estimateTokens(state);
  const avgQ = entries.length ? Math.ceil(entries.reduce((s, [, q]) => s + estimateTokens(q), 0) / entries.length) : 0;
  const perChunk = Math.max(
    1,
    Math.min(config.JEV_MAX_QUESTIONS_PER_REQUEST, Math.floor(config.JEV_REQUEST_TOKEN_BUDGET / Math.max(1, stateTokens + avgQ)))
  );
  const chunks = [];
  for (let i = 0; i < entries.length; i += perChunk) chunks.push(Object.fromEntries(entries.slice(i, i + perChunk)));

  const answers = {};
  const usage = { input_tokens: 0, output_tokens: 0, requests: 0 };
  let model = null;
  for (let i = 0; i < chunks.length; i += config.JEV_PARALLEL_REQUESTS) {
    const batch = chunks.slice(i, i + config.JEV_PARALLEL_REQUESTS);
    const results = await Promise.all(batch.map((qs) => ask({ state, questions: qs })));
    for (const r of results) {
      Object.assign(answers, r.answers);
      model = r.model || model;
      usage.input_tokens += r.usage?.input_tokens || 0;
      usage.output_tokens += r.usage?.output_tokens || 0;
      usage.requests += 1;
    }
  }
  return { model, answers, usage };
}

module.exports = { ask, askChunked, isConfigured, estimateTokens, JevError };
