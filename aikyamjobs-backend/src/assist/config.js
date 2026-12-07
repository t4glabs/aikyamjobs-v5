'use strict';

/**
 * Auto Assist tuning. Code constants on purpose, not Site Settings: these are
 * calibrated against the team's own past decisions (scripts/assist-backtest.js)
 * and only make sense together with the question wording in questions.js and
 * the Jev version below. Change them together, bump VERSION, re-run the
 * backtest.
 */
module.exports = {
  VERSION: 'assist-1',

  // Pinned, not jev-latest: thresholds are tuned per model version and the
  // alias moves when TypeSafe ships a new release (their docs say to pin).
  JEV_MODEL: process.env.JEV_MODEL || 'jev-1.14.0',
  JEV_URL: process.env.JEV_URL || 'https://api.typesafe.ai/v1/systemone',
  JEV_TIMEOUT_MS: 30000,
  JEV_MAX_RETRIES: 3,
  // Per-request context is 64k tokens by default and the state is counted
  // once per question, so questions are sent in chunks that stay well under.
  JEV_REQUEST_TOKEN_BUDGET: 45000,
  JEV_MAX_QUESTIONS_PER_REQUEST: 20,
  JEV_PARALLEL_REQUESTS: 3,

  // How much of the CV goes into the state (Jev's docs: accuracy drops as
  // irrelevant content grows, so keep it to what the questions need).
  STATE_MAX_CHARS: 14000,
  ROLE_TEXT_MAX_CHARS: 1200,
  MAX_ROLES: 10,

  // Per-requirement evidence (noul probability). Between the two = uncertain.
  ITEM_YES: 0.75,
  ITEM_NO: 0.25,
  // A role counts towards an "N+ years of X" requirement at or above this.
  ROLE_RELEVANT: 0.6,
  // Approve likelihood thresholds (model.json), picked from the calibration
  // curve on the team's past decisions (5-fold cross-validated agreement):
  //   careful   approve >= 0.90 (95.5% agree)  reject <= 0.10 (89% agree)  ~38% decided automatically
  //   balanced  approve >= 0.85 (94.1% agree)  reject <= 0.15 (91% agree)  ~49%
  //   broad     approve >= 0.80 (92.9% agree)  reject <= 0.20 (85% agree)  ~57%
  // Everything in between goes to a person. Chosen in Site Settings.
  STRICTNESS: {
    careful: { approve: 0.9, reject: 0.1 },
    balanced: { approve: 0.85, reject: 0.15 },
    broad: { approve: 0.8, reject: 0.2 },
  },

  // Guards (noul probabilities).
  IS_CV_MIN: 0.5,
  INSTRUCTIONS_IN_CV_MAX: 0.3,
  // Job description spells out extra apply steps but the job has no "How to
  // apply" text: at or above this, an approval is left for a person.
  // Measured 2026-12-07: explicit steps (cover letter, portfolio, subject
  // line, LinkedIn link) scored 0.94-1.00; the site's standard gated "Check
  // your fit..." line 0.59; live gated descriptions 0.29-0.49 (their real
  // apply steps are removed when a job is gated, so the field itself, filled
  // when gating, is the main protection; this only catches leftovers).
  EXTRA_STEPS_MIN: 0.85,

  // Fallback tips (when the Claude tip writer is unavailable): a bank tip or
  // strength is used at or above this.
  TIP_MIN: 0.7,
  STRENGTH_MIN: 0.75,
  STRENGTH_ITEM_MIN: 0.85,
  MAX_STRENGTHS: 3,
  MAX_GROWTH: 3,

  // Worker.
  CYCLE_BATCH: 8,
  MAX_ATTEMPTS: 3,
};
