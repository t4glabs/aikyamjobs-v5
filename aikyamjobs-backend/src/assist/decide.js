'use strict';

/**
 * Turns Jev's answers into a decision. Pure and deterministic: same answers
 * in, same decision out, so the backtest can replay it offline.
 *
 * The decision is NOT a hand-written rule. A first rule ("approve when every
 * essential item is shown") would have rejected 503 of the 993 applications
 * the team approved: reviewers weigh the whole CV, not the checklist alone.
 * Instead a small model fitted on 1,340 of the team's real decisions
 * (model.json) turns five signals into an approve likelihood:
 *
 *   shortlist            Jev as a recruiter: would you forward this CV? (0-3)
 *   selfPercent          the applicant's own checklist score
 *   minRequiredEvidence  weakest evidence for an essential item a CV can show
 *   yearsRatio           relevant years found / years asked for (capped at 2)
 *   overqualified        Jev's probability the person is more senior than needed
 *
 * Likelihood >= approve threshold -> approve, <= reject threshold -> not a
 * match, anything between -> a person decides. Guards (unreadable CV, not a
 * CV, text aimed at the reviewer, no apply link on the job) always hand it to
 * a person. Per-item ticks are still worked out: they are what the results
 * page shows the applicant as "our read".
 */

const config = require('./config');
const model = require('./model.json');
const { scoreChecklist } = require('../utils/apply');
const { relevantYears } = require('./profile');

const DECLARATION_RE =
  /\b(willing|relocat|based in|reside|living in|available|availability|comfortable (with|to)|open to|ready to|able to travel|can travel|join immediately|notice period|commit to)\b/i;

function p(answer) {
  return answer && typeof answer.noul === 'number' ? answer.noul : null;
}

function itemKind(label, kindAnswer) {
  const kp = p(kindAnswer);
  if (DECLARATION_RE.test(label) || (kp != null && kp >= 0.7)) return 'declaration';
  return 'evidence';
}

/** @returns {{ tick: boolean|null, prob: number|null, kind: string, detail?: object }} tick null = unsure */
function resolveItem({ item, index, applicantTicked, answers, kindAnswers, years }) {
  const kind = itemKind(item.label, kindAnswers[`kind_${index}`]);
  const prob = p(answers[`item_${index}`]);

  if (kind === 'declaration') {
    // A CV can't prove "willing to relocate": take the applicant's word, as a reviewer has to.
    return { tick: !!applicantTicked, prob, kind, detail: { trustedApplicant: true } };
  }

  const y = years.find((r) => r.itemIndex === index);
  if (y && y.roleProbs.length) {
    const relevant = y.roles.filter((_, k) => (y.roleProbs[k] ?? 0) >= config.ROLE_RELEVANT);
    const total = relevantYears(relevant);
    const detail = { yearsNeeded: y.yearsNeeded, relevantYears: total, rolesCounted: relevant.length };
    if (total >= y.yearsNeeded) return { tick: true, prob, kind: 'years', detail };
    if (total >= y.yearsNeeded - 0.5 && prob != null && prob >= config.ITEM_YES) return { tick: true, prob, kind: 'years', detail };
    if (total < y.yearsNeeded - 0.5 && (prob == null || prob < config.ITEM_YES)) return { tick: false, prob, kind: 'years', detail };
    return { tick: null, prob, kind: 'years', detail };
  }

  if (prob == null) return { tick: null, prob, kind };
  if (prob >= config.ITEM_YES) return { tick: true, prob, kind };
  if (prob <= config.ITEM_NO) return { tick: false, prob, kind };
  return { tick: null, prob, kind };
}

/** Feature values exactly as the calibration computed them. */
function features({ items, applicantChecked, resolved, holistic }) {
  const self = scoreChecklist(items, applicantChecked);
  const reqEvidence = resolved
    .map((r, i) => ({ r, item: items[i] }))
    .filter(({ r, item }) => r.kind !== 'declaration' && item.required)
    .map(({ r }) => (r.prob == null ? 0.5 : r.prob));
  const ratios = resolved
    .filter((r) => r.kind === 'years' && r.detail?.yearsNeeded)
    .map((r) => Math.min(2, r.detail.relevantYears / r.detail.yearsNeeded));
  return {
    shortlist: typeof holistic.shortlist?.score === 'number' ? holistic.shortlist.score : null,
    selfPercent: self.percent / 100,
    minRequiredEvidence: reqEvidence.length ? Math.min(...reqEvidence) : 1,
    yearsRatio: ratios.length ? Math.min(...ratios) : 1,
    overqualified: holistic.seniority?.probabilities?.over ?? 0,
  };
}

function approveLikelihood(f) {
  let z = model.intercept;
  model.features.forEach((name, i) => {
    z += model.coef[i] * ((f[name] - model.mean[i]) / model.std[i]);
  });
  return 1 / (1 + Math.exp(-z));
}

/**
 * @param {{
 *   items: Array<{label: string, required: boolean, weight: number}>,
 *   applicantChecked: boolean[],
 *   answers: Record<string, any>, kindAnswers: Record<string, any>, holistic: Record<string, any>,
 *   years: Array<{ itemIndex: number, yearsNeeded: number, roles: any[], roleProbs: number[] }>,
 *   guards: { parseStatus: string, injectionSuspected: boolean, hasApplyTarget: boolean },
 *   strictness?: 'careful'|'balanced'|'broad',
 * }} input
 */
function decide({ items, applicantChecked, answers, kindAnswers, holistic, years, guards, strictness = 'balanced' }) {
  const resolved = items.map((item, index) =>
    resolveItem({ item, index, applicantTicked: applicantChecked[index] === true, answers, kindAnswers, years })
  );
  const f = features({ items, applicantChecked, resolved, holistic });
  const thresholds = config.STRICTNESS[strictness] || config.STRICTNESS.balanced;
  const reasons = [];

  let decision;
  let pApprove = null;
  if (f.shortlist == null) {
    decision = 'needs_human';
    reasons.push('The recruiter read did not come back from Jev.');
  } else {
    pApprove = approveLikelihood(f);
    if (pApprove >= thresholds.approve) decision = 'approved';
    else if (pApprove <= thresholds.reject) decision = 'rejected_with_tips';
    else {
      decision = 'needs_human';
      reasons.push(`Too close to call: approve likelihood ${Math.round(pApprove * 100)}%.`);
    }
  }

  const isCv = p(answers.is_cv);
  const instructions = p(answers.instructions_in_cv);
  const guardReasons = [];
  if (guards.parseStatus !== 'ok') guardReasons.push(`The CV could not be read (${guards.parseStatus}).`);
  if (isCv != null && isCv < config.IS_CV_MIN) guardReasons.push('The file does not look like a CV.');
  if (guards.injectionSuspected || (instructions != null && instructions > config.INSTRUCTIONS_IN_CV_MAX)) {
    guardReasons.push('The CV contains text aimed at the reviewer or an AI.');
  }
  if (decision === 'approved' && !guards.hasApplyTarget) guardReasons.push('Would approve, but the job has no apply link, email or how-to-apply text on file.');
  if (decision === 'approved' && guards.extraStepsUnrecorded) {
    guardReasons.push(
      'Would approve, but the job description asks for extra steps (like a cover letter, portfolio or email subject line) that are not in the job\'s "How to apply" field yet. Add them to the job, then approve.'
    );
  }
  if (guardReasons.length) {
    decision = 'needs_human';
    reasons.unshift(...guardReasons);
  }

  // "Our read" on the results page: unsure items fall back to the applicant's own tick.
  const reviewerChecked = resolved.map((r, i) => (r.tick === null ? applicantChecked[i] === true : r.tick));

  return {
    decision, // 'approved' | 'rejected_with_tips' | 'needs_human'
    reasons,
    pApprove,
    thresholds: { ...thresholds, strictness },
    features: f,
    shortlist: f.shortlist,
    reviewerChecked,
    snapshot: scoreChecklist(items, reviewerChecked),
    items: items.map((item, i) => ({
      label: item.label,
      required: !!item.required,
      applicantTicked: applicantChecked[i] === true,
      autoTick: resolved[i].tick,
      prob: resolved[i].prob,
      kind: resolved[i].kind,
      ...(resolved[i].detail ? { detail: resolved[i].detail } : {}),
    })),
    guards: { isCv, instructionsInCv: instructions, injectionSuspected: !!guards.injectionSuspected, extraStepsUnrecorded: !!guards.extraStepsUnrecorded },
  };
}

module.exports = { decide, resolveItem, itemKind, features, approveLikelihood };
