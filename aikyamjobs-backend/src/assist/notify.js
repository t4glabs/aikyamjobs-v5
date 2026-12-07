'use strict';

/**
 * Staff Telegram group messages for Auto Assist: decisions, applications that
 * need a person, errors, mode switches and the daily summary.
 *
 * Uses the existing aikyamjobs bot (TELEGRAM_BOT_TOKEN) through grammy's
 * plain Api client, so it works whether or not this process is the one
 * polling for bot updates. The group is TELEGRAM_STAFF_CHAT_ID (a basic
 * group id is negative, e.g. -4349114001). The bot must be a member.
 *
 * Messages never contain an applicant's name, email or phone: just the job,
 * the outcome and an admin link. Never throws (alerts must not break the
 * worker); failures are logged.
 */

const { Api } = require('grammy');

const STRAPI_PUBLIC_URL = process.env.STRAPI_PUBLIC_URL || process.env.PUBLIC_URL || 'http://localhost:1337';

let api = null;
function getApi() {
  if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_STAFF_CHAT_ID) return null;
  if (!api) api = new Api(process.env.TELEGRAM_BOT_TOKEN);
  return api;
}

function esc(text) {
  return String(text ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

function adminLink(applicationId) {
  return `${STRAPI_PUBLIC_URL}/admin/application-review?id=${applicationId}`;
}

// Same alert at most once per window, so an outage doesn't flood the group.
const recent = new Map();
function throttled(key, ms) {
  const now = Date.now();
  const last = recent.get(key);
  if (last && now - last < ms) return true;
  recent.set(key, now);
  return false;
}

async function send(html, { throttleKey, throttleMs = 60 * 60 * 1000 } = {}) {
  const client = getApi();
  if (!client) {
    strapi.log.info(`[auto-assist] (telegram not configured) ${html.replace(/<[^>]+>/g, '').slice(0, 200)}`);
    return false;
  }
  if (throttleKey && throttled(throttleKey, throttleMs)) return false;
  try {
    await client.sendMessage(process.env.TELEGRAM_STAFF_CHAT_ID, html, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
    return true;
  } catch (err) {
    strapi.log.warn(`[auto-assist] telegram send failed: ${err.message || err}`);
    return false;
  }
}

const SHORTLIST = ['would not forward', 'unlikely', 'likely', 'definitely'];

function jobLine(job) {
  return `<b>${esc(job?.title || 'Untitled role')}</b>${job?.company?.name ? ` · ${esc(job.company.name)}` : ''}`;
}

module.exports = {
  send,

  decided({ app, job, decision, result, emailSent }) {
    const icon = decision === 'approved' ? '✅' : '✉️';
    const label = decision === 'approved' ? 'Approved, apply link sent' : 'Not a match, tips sent';
    return send(
      [
        `🤖 ${icon} <b>Auto Assist:</b> ${label}`,
        jobLine(job),
        `Approve likelihood ${result.pApprove != null ? Math.round(result.pApprove * 100) + '%' : '?'} · recruiter read: ${SHORTLIST[Math.round(result.shortlist ?? -1)] || '?'} · checklist ${result.snapshot?.percent ?? '?'}%`,
        emailSent ? '' : '⚠️ The email did not go out. Check the mail logs.',
        `<a href="${adminLink(app.id)}">Open #${app.id} in the console</a> (override any time)`,
      ]
        .filter(Boolean)
        .join('\n')
    );
  },

  needsHuman({ app, job, reasons }) {
    return send(
      [
        `🙋 <b>Needs a person</b> (Auto Assist left this one)`,
        jobLine(job),
        ...reasons.slice(0, 3).map((r) => `• ${esc(r)}`),
        `<a href="${adminLink(app.id)}">Open #${app.id} in the console</a>`,
      ].join('\n')
    );
  },

  error({ app, message, final }) {
    return send(
      [
        final ? '🔴 <b>Auto Assist gave up on an application</b> (left for a person)' : '🟠 <b>Auto Assist error</b> (will retry)',
        app ? `<a href="${adminLink(app.id)}">#${app.id}</a>` : '',
        esc(String(message).slice(0, 300)),
      ]
        .filter(Boolean)
        .join('\n'),
      final ? {} : { throttleKey: `error:${String(message).slice(0, 60)}` }
    );
  },

  modeChanged({ from, to, until, reason }) {
    const names = { manual: 'Manual', shadow: 'Shadow (reads only, decides nothing)', auto: 'Auto (decides and emails)' };
    return send(
      [
        `⚙️ <b>Application Assist mode:</b> ${esc(names[from] || from)} → <b>${esc(names[to] || to)}</b>`,
        until ? `Switches back to Manual on ${esc(new Date(until).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }))} IST` : '',
        reason ? esc(reason) : '',
      ]
        .filter(Boolean)
        .join('\n')
    );
  },

  digest(lines) {
    return send(lines.join('\n'));
  },
};
