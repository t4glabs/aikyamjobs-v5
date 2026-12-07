'use strict';

/**
 * The one place an Application Assist decision is written and emailed, for
 * both a person in the review console (review.js decide()) and Auto Assist
 * (src/assist/run.js). One code path means an auto decision produces exactly
 * the same record, results page and email a person's decision does.
 *
 * Scores are always recomputed here from the raw ticks with scoreChecklist()
 * (never trusted from the caller), against the job's current checklist.
 */

const { scoreChecklist } = require('./apply');
const { sendDecisionEmail } = require('./decisionEmail');
const { getSiteSettings } = require('./siteSettings');

const DECIDABLE = ['approved', 'rejected_with_tips'];

/**
 * @param {object} strapi
 * @param {{
 *   app: object,                 // application loaded with job (requirementChecklist, company) and applicant
 *   decision: 'approved'|'rejected_with_tips',
 *   reviewerChecked: boolean[],
 *   leadWithThese?: string|null, fixBeforeSending?: string|null,
 *   personalTouch?: string|null, decisionNote?: string|null,
 *   source: 'human'|'auto_assist',
 *   reviewer?: { email?: string|null, firstName?: string|null },
 *   extraData?: object,          // more fields to write in the same update (e.g. assistStatus)
 * }} params
 * @returns {Promise<{ updated: object, snapshot: object, emailSent: boolean, autoSendEnabled: boolean, emailError?: Error }>}
 */
async function recordDecision(strapi, params) {
  const { app, decision, reviewerChecked, source, reviewer = {}, extraData = {} } = params;
  if (!DECIDABLE.includes(decision)) throw new Error(`Invalid decision "${decision}"`);

  const checklist = app.job?.requirementChecklist || [];
  const snapshot = scoreChecklist(checklist, reviewerChecked);

  const updated = await strapi.documents('api::application.application').update({
    documentId: app.documentId,
    data: {
      status: decision,
      reviewerChecklistAnswers: snapshot,
      reviewerScore: snapshot.score,
      reviewerMax: snapshot.max,
      reviewerPercent: snapshot.percent,
      leadWithThese: params.leadWithThese || null,
      fixBeforeSending: params.fixBeforeSending || null,
      personalTouch: params.personalTouch || null,
      decisionNote: params.decisionNote || null,
      decisionByAdminEmail: reviewer.email || null,
      decisionSource: source,
      decisionAt: new Date(),
      // Reset on every decision so a re-decide/correction can't inherit a
      // stale "already emailed" flag; set true below only if THIS email goes.
      decisionEmailSent: false,
      ...extraData,
    },
  });

  // A person's decision emails only when Site Settings > autoSendDecisionEmails
  // is on. Auto Assist always emails: switching Auto mode on is that choice.
  const settings = await getSiteSettings(strapi);
  const autoSendEnabled = !!settings?.autoSendDecisionEmails;
  const shouldSend = source === 'auto_assist' || autoSendEnabled;

  let emailSent = false;
  let emailError;
  if (shouldSend) {
    try {
      const sent = await sendDecisionEmail({
        application: updated,
        job: app.job,
        applicant: app.applicant,
        reviewerFirstName: reviewer.firstName || null,
        reviewerEmail: reviewer.email || null,
        variant: source === 'auto_assist' ? 'auto' : 'human',
        allowReapply: !!settings?.allowReapplyAfterRejection,
      });
      if (!sent || sent.ok !== true) {
        throw new Error(sent?.skipped ? 'email not configured (no Mailgun credentials)' : `Mailgun said no (${sent?.status || sent?.error || 'unknown'})`);
      }
      emailSent = true;
      await strapi.documents('api::application.application').update({
        documentId: app.documentId,
        data: { decisionEmailSent: true },
      });
    } catch (err) {
      emailError = err;
      strapi.log.error(`[application-decision] decision email failed for application ${app.id}`, err);
    }
  }

  return { updated, snapshot, emailSent, autoSendEnabled, emailError };
}

module.exports = { recordDecision, DECIDABLE };
