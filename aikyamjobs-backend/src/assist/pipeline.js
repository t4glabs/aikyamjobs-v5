'use strict';

/**
 * One application, start to finish, with no Strapi dependency: the live
 * worker (run.js) and the calibration script (scripts/assist-backtest.js)
 * both call analyse(), so what gets calibrated is exactly what runs.
 *
 *   CV bytes -> text -> profile -> redacted profile -> Jev -> decision -> tips
 */

const config = require('./config');
const { extractCvText } = require('./extract');
const { buildProfile } = require('./profile');
const { redactProfile } = require('./redact');
const { buildRequests, buildExtraStepsRequest } = require('./questions');
const { askChunked } = require('./jev');
const { decide } = require('./decide');

// Bump when extraction/profile/redaction changes, so cached CVs are re-read.
// 2: keep the city from address lines (2026-12-07).
const PARSER_VERSION = 2;

/**
 * Text + profile for a CV file. Cached by the caller (cv-upload.parsedProfile)
 * so each CV is read once, however many jobs it's used for.
 */
async function readCv({ buffer, ext, mime, applicantName, now, vocabulary }) {
  const extraction = await extractCvText({ buffer, ext, mime });
  if (extraction.status !== 'ok') {
    return { parserVersion: PARSER_VERSION, status: extraction.status, kind: extraction.kind, error: extraction.error || null };
  }
  const profile = buildProfile(extraction.text, { now, vocabulary, pages: extraction.pages });
  const redacted = redactProfile(profile, { applicantName });
  return {
    parserVersion: PARSER_VERSION,
    status: 'ok',
    kind: extraction.kind,
    pages: extraction.pages,
    chars: extraction.chars,
    // Only the redacted form is kept: no name, contact details or personal block.
    redacted: { sections: redacted.sections, roles: redacted.roles },
    injectionSuspected: redacted.injectionSuspected,
    totalExperienceYears: profile.totalExperienceYears,
    skills: profile.skills,
    facts: profile.facts,
  };
}

/**
 * @param {{
 *   cv: Awaited<ReturnType<typeof readCv>>,
 *   job: { title: string, companyName?: string|null, excerpt?: string|null, hasApplyTarget: boolean,
 *          description?: string|null, applyInstructions?: string|null },
 *   items: Array<{label: string, required: boolean, weight: number}>,
 *   applicantChecked: boolean[],
 *   strictness?: 'careful'|'balanced'|'broad',
 *   ask?: typeof askChunked,
 * }} input
 */
async function analyse({ cv, job, items, applicantChecked, strictness = 'balanced', ask = askChunked }) {
  const started = Date.now();
  const base = {
    version: config.VERSION,
    model: null,
    parse: { status: cv.status, kind: cv.kind || null, pages: cv.pages || null, parserVersion: cv.parserVersion },
  };

  if (cv.status !== 'ok' || !items.length) {
    const reason = cv.status !== 'ok' ? `The CV could not be read (${cv.status}).` : 'This job has no checklist to check against.';
    return { ...base, decision: 'needs_human', reasons: [reason], ms: Date.now() - started };
  }

  const requests = buildRequests({ job, items, redacted: cv.redacted });
  // Only when the job has no "How to apply" text but does have a description.
  const checkExtraSteps = !!job.description && !(job.applyInstructions || '').trim();
  const [main, holistic, kinds, extras, ...years] = await Promise.all([
    ask(requests.main),
    ask(requests.holistic),
    ask(requests.kinds),
    checkExtraSteps ? ask(buildExtraStepsRequest(job.description)) : Promise.resolve(null),
    ...requests.years.map((y) => ask({ state: y.state, questions: y.questions })),
  ]);
  const extraStepsProb = extras?.answers?.extra_steps?.noul ?? null;

  const yearsResolved = requests.years.map((y, n) => ({
    itemIndex: y.itemIndex,
    yearsNeeded: y.yearsNeeded,
    roles: y.roles,
    roleProbs: y.roles.map((_, k) => years[n].answers[`role_${y.itemIndex}_${k}`]?.noul ?? null),
  }));

  const result = decide({
    items,
    applicantChecked,
    answers: main.answers,
    kindAnswers: kinds.answers,
    holistic: holistic.answers,
    years: yearsResolved,
    guards: {
      parseStatus: cv.status,
      injectionSuspected: cv.injectionSuspected,
      hasApplyTarget: job.hasApplyTarget,
      extraStepsUnrecorded: extraStepsProb != null && extraStepsProb >= config.EXTRA_STEPS_MIN,
    },
    strictness,
  });

  const responses = [main, holistic, kinds, ...(extras ? [extras] : []), ...years];
  return {
    ...base,
    model: main.model,
    decision: result.decision,
    reasons: result.reasons,
    pApprove: result.pApprove,
    thresholds: result.thresholds,
    features: result.features,
    shortlist: result.shortlist,
    reviewerChecked: result.reviewerChecked,
    snapshot: result.snapshot,
    items: result.items,
    guards: result.guards,
    seniority: holistic.answers.seniority?.probabilities || null,
    extraStepsProb,
    years: yearsResolved.map((y) => ({
      itemIndex: y.itemIndex,
      yearsNeeded: y.yearsNeeded,
      roles: y.roles.map((r, k) => ({ heading: r.heading, years: r.years, prob: y.roleProbs[k] })),
    })),
    // The same redacted CV Jev saw, for the tip writer. Not stored.
    cvState: requests.cvState,
    usage: {
      input_tokens: responses.reduce((s, r) => s + (r.usage?.input_tokens || 0), 0),
      requests: responses.reduce((s, r) => s + (r.usage?.requests || 1), 0),
    },
    ms: Date.now() - started,
  };
}

module.exports = { readCv, analyse, PARSER_VERSION };
