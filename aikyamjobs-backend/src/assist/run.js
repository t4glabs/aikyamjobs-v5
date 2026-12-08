'use strict';

/**
 * The Auto Assist worker, run by cron every 10 minutes (config/cron-tasks.js).
 *
 *   manual  does nothing (the normal mode)
 *   shadow  reads every new application, records what it would decide
 *           (assistStatus "proposed"), decides nothing, emails nobody
 *   auto    after the configured wait, decides the clear cases and emails
 *           them through the same code path as the review console
 *           (utils/applicationDecision.js); unclear ones are left for a
 *           person (assistStatus "needs_human") and the staff group is told
 *
 * Also: switches back to Manual when "Auto Assist until" passes, tells the
 * staff Telegram group about mode changes, and sends the daily summary.
 * CV Improver requests are never touched: they stay manual.
 */

const fs = require('fs/promises');
const path = require('path');
const config = require('./config');
const { readCv, analyse, PARSER_VERSION } = require('./pipeline');
const { buildBankRequest } = require('./questions');
const { askChunked, isConfigured: jevConfigured } = require('./jev');
const { writeTips, isConfigured: claudeConfigured } = require('./tipWriter');
const { pickTips } = require('./tips');
const notify = require('./notify');
const { recordDecision } = require('../utils/applicationDecision');
const { getSiteSettings } = require('../utils/siteSettings');

const APP_UID = 'api::application.application';
const PENDING = ['submitted', 'under_review'];
let running = false;

// ------------------------------------------------------------------ mode

function effectiveMode(settings, now = new Date()) {
  const mode = settings?.assistMode || 'manual';
  const until = settings?.autoAssistUntil ? new Date(settings.autoAssistUntil) : null;
  if (mode !== 'manual' && until && now >= until) return { mode: 'manual', expired: true, configured: mode };
  return { mode, expired: false, configured: mode };
}

function store(strapi) {
  return strapi.store({ type: 'plugin', name: 'auto-assist' });
}

/** Detects mode switches (from the admin, or the "until" time passing) and announces them. */
async function syncMode(strapi, settings) {
  const state = effectiveMode(settings);
  if (state.expired) {
    await strapi.documents('api::site-setting.site-setting').update({
      documentId: settings.documentId,
      data: { assistMode: 'manual', autoAssistUntil: null },
    });
  }
  const last = await store(strapi).get({ key: 'lastMode' });
  if (last && last !== state.mode) {
    const warnings = [];
    if (state.mode !== 'manual' && !jevConfigured()) warnings.push('⚠️ JEV_API_KEY is not set, so nothing will be read.');
    if (state.mode !== 'manual' && !claudeConfigured()) warnings.push('⚠️ ANTHROPIC_API_KEY is not set: tips will be the shorter pre-written ones.');
    if (state.mode === 'auto' && !settings.allowReapplyAfterRejection) {
      warnings.push('Tip: turn on "Allow reapply after rejection" so not-a-match emails can point people to reapply instead of replying.');
    }
    await notify.modeChanged({
      from: last,
      to: state.mode,
      until: state.mode !== 'manual' ? settings.autoAssistUntil : null,
      reason: [state.expired ? 'The "Auto Assist until" time has passed.' : '', ...warnings].filter(Boolean).join('\n'),
    });
  }
  if (last !== state.mode) await store(strapi).set({ key: 'lastMode', value: state.mode });
  return state.mode;
}

// ------------------------------------------------------------------ loading

async function loadApplication(strapi, documentId) {
  return strapi.documents(APP_UID).findOne({
    documentId,
    populate: {
      job: { populate: { requirementChecklist: true, company: { fields: ['name'] } } },
      applicant: true,
      cvUsed: { populate: { file: true } },
    },
  });
}

async function readFileBuffer(strapi, file) {
  if (!file?.url) return null;
  if (/^https?:\/\//.test(file.url)) {
    const res = await fetch(file.url);
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  }
  const full = path.join(strapi.dirs.static.public, file.url);
  if (!full.startsWith(strapi.dirs.static.public)) return null;
  return fs.readFile(full).catch(() => null);
}

/** The redacted reading of a CV, parsed once and cached on the CV upload. */
async function getCv(strapi, app) {
  const upload = app.cvUsed;
  if (!upload) return { status: 'failed', error: 'no CV on the application', parserVersion: PARSER_VERSION };
  if (upload.parsedCv?.parserVersion === PARSER_VERSION) return upload.parsedCv;

  const buffer = await readFileBuffer(strapi, upload.file);
  const cv = await readCv({
    buffer,
    ext: upload.file?.ext,
    mime: upload.file?.mime,
    applicantName: app.applicant?.name || '',
    now: upload.uploadedAt ? new Date(upload.uploadedAt) : new Date(),
  });
  await strapi.documents('api::cv-upload.cv-upload').update({
    documentId: upload.documentId,
    data: { parsedCv: cv, parsedAt: new Date() },
  });
  return cv;
}

// ------------------------------------------------------------------ tips

/**
 * Claude writes the tips (Jinso's choice, 2026-12-07). If it is unavailable,
 * the pre-written bank is used so a break never stalls on it, and the group
 * is told once an hour.
 */
async function draftTips({ decision, result, cv, job, items }) {
  const requirements = result.items.map((it) => ({
    requirement: it.label,
    essential: it.required,
    applicantSaysYes: it.applicantTicked,
    cvShows: it.kind === 'declaration' ? 'declared' : it.autoTick === true ? 'yes' : it.autoTick === false ? 'no' : 'unclear',
  }));
  if (claudeConfigured()) {
    try {
      const t = await writeTips({
        decision,
        role: {
          title: job.title,
          organisation: job.company?.name || undefined,
          about: job.excerpt || undefined,
          // The full public job description, so tips can speak to what this
          // organisation does and needs (the team's tips do). Never sent to Jev.
          description: job.description ? String(job.description).slice(0, 5000) : undefined,
        },
        requirements,
        cv: result.cvState,
        // Dated roles, so the writer gets a timeline worked out against today.
        roles: cv.redacted?.roles || [],
      });
      return {
        source: 'claude',
        leadWithThese: t.leadWithThese,
        fixBeforeSending: t.fixBeforeSending,
        personalTouch: t.personalTouch,
        model: t.model,
        usage: t.usage,
      };
    } catch (err) {
      notify.error({ message: `Tip writer failed, using pre-written tips: ${err.message}` });
    }
  }
  const bank = await askChunked(buildBankRequest({ job: { title: job.title, companyName: job.company?.name, excerpt: job.excerpt }, redacted: cv.redacted }));
  const t = pickTips({ outcome: decision, result, bankAnswers: bank.answers, facts: cv.facts });
  return { source: 'bank', leadWithThese: t.leadWithThese, fixBeforeSending: t.fixBeforeSending };
}

// ------------------------------------------------------------------ one application

/** Applicant ticks and the auto read, both lined up with the job's CURRENT checklist. */
function checklistFor(app) {
  const items = (app.job?.requirementChecklist || []).map((i) => ({ label: i.label, required: !!i.required, weight: i.weight || 1 }));
  const byLabel = new Map((app.checklistAnswers?.items || []).map((i) => [i.label, i.checked === true]));
  return { items, applicantChecked: items.map((i) => byLabel.get(i.label) === true) };
}

async function processApplication(strapi, documentId, { mode, settings }) {
  const app = await loadApplication(strapi, documentId);
  if (!app || app.decisionAt) return { skipped: true };
  const attempts = (app.assistAttempts || 0) + 1;
  const job = app.job;

  try {
    if (!job) throw new Error('The job for this application no longer exists.');
    const { items, applicantChecked } = checklistFor(app);
    const cv = await getCv(strapi, app);
    const result = await analyse({
      cv,
      job: {
        title: job.title,
        companyName: job.company?.name,
        excerpt: job.excerpt,
        description: job.description,
        applyInstructions: job.applyInstructions,
        hasApplyTarget: !!(job.applicationUrl || job.applicationEmail || job.applyInstructions),
      },
      items,
      applicantChecked,
      strictness: settings.autoAssistStrictness || 'balanced',
    });

    const decidable = result.decision === 'approved' || result.decision === 'rejected_with_tips';
    const tips = decidable ? await draftTips({ decision: result.decision, result, cv, job, items }) : null;
    const { cvState, ...kept } = result;
    const record = { ...kept, mode, tips, ranAt: new Date().toISOString() };
    const assistFields = { assistResult: record, assistRanAt: new Date(), assistAttempts: attempts };

    if (mode === 'shadow') {
      await strapi.documents(APP_UID).update({ documentId, data: { ...assistFields, assistStatus: 'proposed' } });
      return { proposed: result.decision };
    }

    if (!decidable) {
      await strapi.documents(APP_UID).update({ documentId, data: { ...assistFields, assistStatus: 'needs_human' } });
      await notify.needsHuman({ app, job, reasons: result.reasons });
      return { needsHuman: true };
    }

    const pct = Math.round(result.pApprove * 100);
    const { emailSent } = await recordDecision(strapi, {
      app,
      decision: result.decision,
      reviewerChecked: result.reviewerChecked,
      leadWithThese: tips.leadWithThese,
      fixBeforeSending: tips.fixBeforeSending,
      // Only set for not-a-match (the team's warm opening line); null otherwise.
      personalTouch: tips.personalTouch || null,
      decisionNote: `Decided by Auto Assist: approve likelihood ${pct}% (${result.thresholds.strictness}). Override any time from this screen.`,
      source: 'auto_assist',
      extraData: { ...assistFields, assistStatus: 'auto_decided' },
    });
    await notify.decided({ app, job, decision: result.decision, result, emailSent });
    return { decided: result.decision };
  } catch (err) {
    const final = attempts >= config.MAX_ATTEMPTS;
    strapi.log.error(`[auto-assist] application ${app.id} attempt ${attempts} failed: ${err.message}`);
    await strapi.documents(APP_UID).update({
      documentId,
      data: {
        assistAttempts: attempts,
        assistRanAt: new Date(),
        assistStatus: final ? 'needs_human' : 'error',
        assistResult: { mode, error: String(err.message).slice(0, 500), reasons: [`Auto Assist failed ${attempts} times: ${String(err.message).slice(0, 200)}`] },
      },
    });
    await notify.error({ app, message: err.message, final });
    return { error: err.message };
  }
}

// ------------------------------------------------------------------ cycle

async function runCycle(strapi) {
  if (running) return;
  running = true;
  try {
    const settings = await getSiteSettings(strapi);
    const mode = await syncMode(strapi, settings);
    if (mode === 'manual') return;
    if (!jevConfigured()) {
      await notify.error({ message: 'Auto Assist is on but JEV_API_KEY is not set on the server.' });
      return;
    }

    const where = {
      decisionAt: { $null: true },
      status: { $in: PENDING },
      $or: [
        { assistStatus: { $null: true } },
        { assistStatus: 'error', assistAttempts: { $lt: config.MAX_ATTEMPTS } },
        // Switching Shadow -> Auto decides what Shadow already read.
        ...(mode === 'auto' ? [{ assistStatus: 'proposed' }] : []),
      ],
    };
    if (mode === 'auto') {
      const delay = Number.isFinite(settings.autoAssistDelayMinutes) ? settings.autoAssistDelayMinutes : 60;
      where.submittedAt = { $lte: new Date(Date.now() - delay * 60 * 1000) };
    }

    const batch = await strapi.db.query(APP_UID).findMany({
      where,
      select: ['id', 'documentId'],
      orderBy: { submittedAt: 'asc' },
      limit: config.CYCLE_BATCH,
    });
    for (const row of batch) {
      await processApplication(strapi, row.documentId, { mode, settings });
    }
    if (batch.length) strapi.log.info(`[auto-assist] ${mode}: processed ${batch.length} application(s)`);
  } catch (err) {
    strapi.log.error('[auto-assist] cycle failed', err);
    await notify.error({ message: `Auto Assist cycle failed: ${err.message}` });
  } finally {
    running = false;
  }
}

// ------------------------------------------------------------------ daily summary

async function sendDigest(strapi) {
  const settings = await getSiteSettings(strapi);
  const { mode } = effectiveMode(settings);
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const q = strapi.db.query(APP_UID);

  const [autoApproved, autoRejected, waitingForPerson, pendingAll, shadowRows, overriddenRows] = await Promise.all([
    q.count({ where: { decisionSource: 'auto_assist', status: 'approved', decisionAt: { $gte: since } } }),
    q.count({ where: { decisionSource: 'auto_assist', status: 'rejected_with_tips', decisionAt: { $gte: since } } }),
    q.count({ where: { assistStatus: 'needs_human', decisionAt: { $null: true } } }),
    q.count({ where: { decisionAt: { $null: true }, status: { $in: PENDING } } }),
    // Shadow reads a person has since decided: the agreement measure.
    q.findMany({ where: { assistStatus: 'proposed', decisionAt: { $notNull: true } }, select: ['status', 'assistResult'], limit: 2000 }),
    q.findMany({ where: { decisionSource: 'human', assistStatus: 'auto_decided', decisionAt: { $gte: since } }, select: ['id'] }),
  ]);
  if (mode === 'manual' && !waitingForPerson && !shadowRows.length) return;

  const compared = shadowRows.filter((r) => ['approved', 'rejected_with_tips'].includes(r.assistResult?.decision));
  const agreed = compared.filter((r) => (r.assistResult.decision === 'approved') === (r.status === 'approved')).length;
  const names = { manual: 'Manual', shadow: 'Shadow', auto: 'Auto' };

  await notify.digest(
    [
      `📋 <b>Application Assist, last 24 hours</b> (mode: ${names[mode]})`,
      mode === 'auto' ? `🤖 Auto-approved: ${autoApproved} · Auto not-a-match: ${autoRejected}` : '',
      overriddenRows.length ? `✏️ Auto decisions changed by a person: ${overriddenRows.length}` : '',
      `🙋 Waiting for a person: ${waitingForPerson} flagged by Auto Assist, ${pendingAll} pending in total`,
      compared.length
        ? `🔍 Shadow so far: Auto Assist agreed with the team on ${agreed} of ${compared.length} it would have decided (${Math.round((agreed / compared.length) * 100)}%)`
        : '',
    ].filter(Boolean)
  );
}

module.exports = { runCycle, processApplication, sendDigest, effectiveMode, checklistFor };
