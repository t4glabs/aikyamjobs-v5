#!/usr/bin/env node
'use strict';

/**
 * Auto Assist, step A: a read-only, aggregates-only report on how Application
 * Assist has actually been reviewed so far. It feeds the calibration of
 * Auto Assist (thresholds, which checklist items reviewers verify vs. take on
 * trust, the tip bank). No Jev calls, no network, no writes.
 *
 * Safe to run on the production server while Strapi is running:
 *   - opens the SQLite file READ-ONLY with better-sqlite3 (no Strapi boot,
 *     so no second Telegram poller and no cron run)
 *   - prints counts, rates and distributions only; no names, emails, phones,
 *     CV text or file names
 *   - tip lines written by reviewers are only listed when the same line
 *     (normalised) was used for at least MIN_DISTINCT applicants, so a line
 *     written about one specific person never appears
 *
 * Usage (from aikyamjobs-backend/):
 *   node scripts/assist-history-report.js [path/to/data.db] [--json out.json]
 * Defaults to DATABASE_FILENAME or .tmp/data.db.
 */

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const MIN_DISTINCT = 3;

const args = process.argv.slice(2);
const jsonIdx = args.indexOf('--json');
const jsonOut = jsonIdx >= 0 ? args[jsonIdx + 1] : null;
const positional = args.filter((a, i) => !a.startsWith('--') && (jsonIdx < 0 || i !== jsonIdx + 1));
const dbPath = path.resolve(positional[0] || process.env.DATABASE_FILENAME || '.tmp/data.db');

if (!fs.existsSync(dbPath)) {
  console.error(`Database not found: ${dbPath}`);
  process.exit(1);
}

const db = new Database(dbPath, { readonly: true, fileMustExist: true });

// ---------------------------------------------------------------- helpers

function toDate(v) {
  if (v == null) return null;
  if (typeof v === 'number') return new Date(v);
  const n = Number(v);
  if (Number.isFinite(n) && String(v).trim() !== '') return new Date(n);
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseJson(v) {
  if (!v) return null;
  if (typeof v === 'object') return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

function pct(n, d) {
  return d ? Math.round((n / d) * 1000) / 10 : null;
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return Math.round((sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)) * 10) / 10;
}

function bucket10(p) {
  if (p == null) return 'n/a';
  const b = Math.min(90, Math.floor(p / 10) * 10);
  return `${b}-${b === 90 ? 100 : b + 9}`;
}

function monthKey(d) {
  return d ? d.toISOString().slice(0, 7) : 'unknown';
}

// Same shape the reviewer emails use: one tip per line, bullets stripped.
function splitLines(text) {
  return String(text || '')
    .split('\n')
    .map((l) => l.trim().replace(/^[•\-*\d.)\s]+/, '').trim())
    .filter((l) => l.length >= 6);
}

function normaliseLine(line) {
  return line
    .toLowerCase()
    .replace(/https?:\/\/\S+|\S+@\S+|\+?\d[\d\s-]{7,}\d/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scrub(line) {
  return line
    .replace(/https?:\/\/\S+/g, '[link]')
    .replace(/\S+@\S+\.\S+/g, '[email]')
    .replace(/\+?\d[\d\s-]{7,}\d/g, '[number]');
}

// Checklist items a CV can't prove: where someone lives / will move,
// availability, willingness. Reviewers may well take these on trust.
const DECLARATION_RE =
  /\b(willing|relocat|based in|reside|living in|available|availability|comfortable|open to|ready to|able to travel|can travel|join immediately|notice period)\b/i;
const LANGUAGE_RE = /\b(fluent|proficien|speak|language|hindi|english|kannada|tamil|telugu|marathi|bengali|odia|malayalam|gujarati|urdu|assamese|punjabi)\b/i;
const YEARS_RE = /\b(\d+)\s*\+?\s*(?:or more\s+)?years?\b/i;
const EDUCATION_RE = /\b(degree|graduate|graduation|post-?graduate|masters?|bachelor|phd|diploma|mba|msw|ma\b|msc|ba\b|bsc)\b/i;

function itemKind(label) {
  if (DECLARATION_RE.test(label)) return 'declaration (location/availability/willingness)';
  if (LANGUAGE_RE.test(label)) return 'language';
  if (YEARS_RE.test(label)) return 'years of experience';
  if (EDUCATION_RE.test(label)) return 'education';
  return 'skill/experience evidence';
}

// ---------------------------------------------------------------- load

const apps = db
  .prepare(
    `SELECT a.id, a.status, a.checklist_answers, a.checklist_percent, a.submitted_at, a.decision_at,
            a.decision_by_admin_email, a.reviewer_checklist_answers, a.reviewer_percent,
            a.lead_with_these, a.fix_before_sending, a.personal_touch, a.decision_email_sent,
            a.previous_decision_summary, a.decision_note,
            -- Subqueries, not joins: Strapi 5 links an application to BOTH the
            -- draft and published row of its job (same documentId), and some
            -- applications carry two cv_used links, so joins double-count.
            (SELECT al.applicant_id FROM applications_applicant_lnk al
              WHERE al.application_id = a.id ORDER BY al.id LIMIT 1) AS applicant_id,
            (SELECT j.document_id FROM applications_job_lnk jl JOIN jobs j ON j.id = jl.job_id
              WHERE jl.application_id = a.id ORDER BY jl.id LIMIT 1) AS job_id,
            (SELECT cl.cv_upload_id FROM applications_cv_used_lnk cl
              WHERE cl.application_id = a.id ORDER BY cl.id DESC LIMIT 1) AS cv_upload_id
       FROM applications a`
  )
  .all();

const cvFiles = db
  .prepare(
    `SELECT m.related_id AS cv_upload_id, f.ext, f.mime, f.size
       FROM files_related_mph m JOIN files f ON f.id = m.file_id
      WHERE m.related_type = 'api::cv-upload.cv-upload' AND m.field = 'file'`
  )
  .all();
const cvFileById = new Map(cvFiles.map((r) => [r.cv_upload_id, r]));

const totals = {
  applicants: db.prepare('SELECT COUNT(*) AS n FROM applicants').get().n,
  cvUploads: db.prepare('SELECT COUNT(*) AS n FROM cv_uploads').get().n,
  applications: apps.length,
};

// ---------------------------------------------------------------- analyse

const report = { generatedAt: new Date().toISOString(), database: path.basename(dbPath), minDistinctForTips: MIN_DISTINCT, totals };

// Status + volume
const byStatus = {};
const byMonth = {};
for (const a of apps) {
  byStatus[a.status] = (byStatus[a.status] || 0) + 1;
  const m = monthKey(toDate(a.submitted_at));
  byMonth[m] = byMonth[m] || { submitted: 0, decided: 0 };
  byMonth[m].submitted += 1;
  if (a.decision_at) byMonth[m].decided += 1;
}
report.byStatus = byStatus;
report.byMonth = Object.fromEntries(Object.entries(byMonth).sort());

const decided = apps.filter((a) => a.decision_at && ['approved', 'rejected_with_tips', 'rejected'].includes(a.status));
const isStar = (a) => /star candidate/i.test(a.decision_note || '');
const human = decided.filter((a) => !isStar(a));
report.decided = {
  total: decided.length,
  starAutoApproved: decided.length - human.length,
  humanDecided: human.length,
  approved: human.filter((a) => a.status === 'approved').length,
  notAMatch: human.filter((a) => a.status !== 'approved').length,
  approvalRatePct: pct(human.filter((a) => a.status === 'approved').length, human.length),
  decisionEmailSentPct: pct(human.filter((a) => a.decision_email_sent).length, human.length),
  reapplications: apps.filter((a) => a.previous_decision_summary).length,
};

// How long applicants wait (the thing breaks make worse)
const waits = human
  .map((a) => {
    const s = toDate(a.submitted_at);
    const d = toDate(a.decision_at);
    return s && d ? (d - s) / 36e5 : null;
  })
  .filter((h) => h != null && h >= 0)
  .sort((x, y) => x - y);
report.hoursToDecision = {
  n: waits.length,
  median: quantile(waits, 0.5),
  p75: quantile(waits, 0.75),
  p90: quantile(waits, 0.9),
  max: waits.length ? Math.round(waits[waits.length - 1] * 10) / 10 : null,
  over24hPct: pct(waits.filter((h) => h > 24).length, waits.length),
  over72hPct: pct(waits.filter((h) => h > 72).length, waits.length),
};
const pending = apps.filter((a) => !a.decision_at && ['submitted', 'under_review'].includes(a.status));
report.pendingNow = pending.length;

// Reviewers (anonymised: staff emails are replaced by A, B, C ...)
const reviewerCounts = {};
for (const a of human) {
  const key = a.decision_by_admin_email || '(none recorded)';
  reviewerCounts[key] = (reviewerCounts[key] || 0) + 1;
}
report.decisionsPerReviewer = Object.values(reviewerCounts)
  .sort((x, y) => y - x)
  .map((n, i) => ({ reviewer: String.fromCharCode(65 + i), decisions: n }));

// Approval vs. score buckets (self score and reviewer score)
function approvalBy(getter) {
  const out = {};
  for (const a of human) {
    const b = bucket10(getter(a));
    out[b] = out[b] || { n: 0, approved: 0 };
    out[b].n += 1;
    if (a.status === 'approved') out[b].approved += 1;
  }
  for (const v of Object.values(out)) v.approvalPct = pct(v.approved, v.n);
  return Object.fromEntries(Object.entries(out).sort());
}
report.approvalBySelfScore = approvalBy((a) => a.checklist_percent);
report.approvalByReviewerScore = approvalBy((a) => a.reviewer_percent);

// Required items vs outcome, as the REVIEWER ticked them
let approvedWithReviewerRequiredMissing = 0;
let rejectedWithAllRequiredMet = 0;
let selfRequiredMissing = { n: 0, approved: 0 };
const reviewerPctApproved = [];
const reviewerPctRejected = [];
for (const a of human) {
  const rev = parseJson(a.reviewer_checklist_answers);
  const self = parseJson(a.checklist_answers);
  const revMissing = rev?.requiredMissing?.length || 0;
  if (a.status === 'approved' && revMissing) approvedWithReviewerRequiredMissing += 1;
  if (a.status !== 'approved' && rev && !revMissing) rejectedWithAllRequiredMet += 1;
  if (self?.requiredMissing?.length) {
    selfRequiredMissing.n += 1;
    if (a.status === 'approved') selfRequiredMissing.approved += 1;
  }
  if (a.reviewer_percent != null) (a.status === 'approved' ? reviewerPctApproved : reviewerPctRejected).push(a.reviewer_percent);
}
reviewerPctApproved.sort((x, y) => x - y);
reviewerPctRejected.sort((x, y) => x - y);
report.decisionRule = {
  approvedDespiteReviewerRequiredMissing: approvedWithReviewerRequiredMissing,
  notAMatchDespiteAllRequiredMet: rejectedWithAllRequiredMet,
  selfReportedRequiredMissing: { ...selfRequiredMissing, approvalPct: pct(selfRequiredMissing.approved, selfRequiredMissing.n) },
  reviewerPercentApproved: { n: reviewerPctApproved.length, p10: quantile(reviewerPctApproved, 0.1), median: quantile(reviewerPctApproved, 0.5) },
  reviewerPercentNotAMatch: { n: reviewerPctRejected.length, median: quantile(reviewerPctRejected, 0.5), p90: quantile(reviewerPctRejected, 0.9) },
};

// Per-item: did the reviewer keep the applicant's own tick? Grouped by kind of item.
const kindStats = {};
const checklistShape = { items: [], required: 0, total: 0 };
const seenJobs = new Set();
for (const a of human) {
  const self = parseJson(a.checklist_answers);
  const rev = parseJson(a.reviewer_checklist_answers);
  if (!self?.items || !rev?.items) continue;
  if (!seenJobs.has(a.job_id)) {
    seenJobs.add(a.job_id);
    checklistShape.items.push(rev.items.length);
    checklistShape.total += rev.items.length;
    checklistShape.required += rev.items.filter((i) => i.required).length;
  }
  const selfByLabel = new Map(self.items.map((i) => [i.label, !!i.checked]));
  for (const item of rev.items) {
    if (!selfByLabel.has(item.label)) continue;
    const s = selfByLabel.get(item.label);
    const r = !!item.checked;
    const kind = itemKind(item.label);
    const k = (kindStats[kind] = kindStats[kind] || {
      items: 0, selfYes: 0, selfYesReviewerYes: 0, selfYesReviewerNo: 0, selfNoReviewerYes: 0, required: 0,
    });
    k.items += 1;
    if (item.required) k.required += 1;
    if (s) k.selfYes += 1;
    if (s && r) k.selfYesReviewerYes += 1;
    if (s && !r) k.selfYesReviewerNo += 1;
    if (!s && r) k.selfNoReviewerYes += 1;
  }
}
for (const k of Object.values(kindStats)) {
  k.reviewerKeptApplicantYesPct = pct(k.selfYesReviewerYes, k.selfYes);
  k.reviewerAddedTickPct = pct(k.selfNoReviewerYes, k.items - k.selfYes);
}
report.itemAgreementByKind = kindStats;
const shapeSorted = checklistShape.items.slice().sort((x, y) => x - y);
report.checklistShape = {
  jobsWithReviewedApplications: seenJobs.size,
  itemsPerJobMedian: quantile(shapeSorted, 0.5),
  itemsPerJobMax: shapeSorted.length ? shapeSorted[shapeSorted.length - 1] : null,
  requiredSharePct: pct(checklistShape.required, checklistShape.total),
};

// CV files
const extCounts = {};
const sizes = [];
for (const a of apps) {
  const f = cvFileById.get(a.cv_upload_id);
  const key = f ? (f.ext || f.mime || 'unknown').toLowerCase() : '(no file)';
  extCounts[key] = (extCounts[key] || 0) + 1;
  if (f?.size != null) sizes.push(Number(f.size));
}
sizes.sort((x, y) => x - y);
report.cvFilesUsedInApplications = {
  byType: extCounts,
  sizeKbMedian: quantile(sizes, 0.5),
  sizeKbP90: quantile(sizes, 0.9),
  under20kb: sizes.filter((s) => s < 20).length,
};

// Reviewer writing: how much they write, and the lines they reuse
function lineStats(field) {
  const perApp = human.map((a) => splitLines(a[field]));
  const filled = perApp.filter((l) => l.length);
  const counts = filled.map((l) => l.length).sort((x, y) => x - y);
  const clusters = new Map();
  human.forEach((a, idx) => {
    for (const line of perApp[idx]) {
      const key = normaliseLine(line);
      if (key.length < 6) continue;
      const c = clusters.get(key) || { apps: new Set(), applicants: new Set(), variants: new Map(), outcomes: { approved: 0, notAMatch: 0 } };
      c.apps.add(a.id);
      if (a.applicant_id != null) c.applicants.add(a.applicant_id);
      c.variants.set(line, (c.variants.get(line) || 0) + 1);
      a.status === 'approved' ? c.outcomes.approved++ : c.outcomes.notAMatch++;
      clusters.set(key, c);
    }
  });
  const reused = [...clusters.values()]
    .filter((c) => c.applicants.size >= MIN_DISTINCT)
    .sort((x, y) => y.apps.size - x.apps.size)
    .map((c) => ({
      line: scrub([...c.variants.entries()].sort((x, y) => y[1] - x[1])[0][0]),
      usedFor: c.apps.size,
      outcomes: c.outcomes,
    }));
  const totalLines = perApp.reduce((s, l) => s + l.length, 0);
  return {
    filledPct: pct(filled.length, human.length),
    linesPerApplicationMedian: quantile(counts, 0.5),
    totalLines,
    linesReusedAtLeast3xPct: pct(reused.reduce((s, r) => s + r.usedFor, 0), totalLines),
    reusedLines: reused,
  };
}
report.writing = {
  leadWithThese: lineStats('lead_with_these'),
  fixBeforeSending: lineStats('fix_before_sending'),
  personalTouch: (() => {
    const s = lineStats('personal_touch');
    return { filledPct: s.filledPct, reusedLines: s.reusedLines };
  })(),
};

// ---------------------------------------------------------------- output

function table(rows, cols) {
  if (!rows.length) return '_none_\n';
  const head = `| ${cols.map((c) => c[0]).join(' | ')} |\n| ${cols.map(() => '---').join(' | ')} |\n`;
  return head + rows.map((r) => `| ${cols.map((c) => c[1](r)).join(' | ')} |`).join('\n') + '\n';
}

const md = [];
md.push(`# Application Assist history report`, '', `Generated ${report.generatedAt} from ${report.database}. Aggregates only.`, '');
md.push(`## Volume`, '', `Applicants ${totals.applicants}, CV uploads ${totals.cvUploads}, applications ${totals.applications}, pending now ${report.pendingNow}.`, '');
md.push(table(Object.entries(report.byStatus), [['status', (r) => r[0]], ['count', (r) => r[1]]]));
md.push(table(Object.entries(report.byMonth), [['month', (r) => r[0]], ['submitted', (r) => r[1].submitted], ['decided', (r) => r[1].decided]]));
md.push(`## Decisions`, '', '```json', JSON.stringify(report.decided, null, 2), '```', '');
md.push(`Hours from submission to decision: ${JSON.stringify(report.hoursToDecision)}`, '');
md.push(table(report.decisionsPerReviewer, [['reviewer', (r) => r.reviewer], ['decisions', (r) => r.decisions]]));
md.push(`## Approval rate by score`, '', '**By applicant self-score**', '');
md.push(table(Object.entries(report.approvalBySelfScore), [['self %', (r) => r[0]], ['n', (r) => r[1].n], ['approved %', (r) => r[1].approvalPct]]));
md.push('**By reviewer score**', '');
md.push(table(Object.entries(report.approvalByReviewerScore), [['reviewer %', (r) => r[0]], ['n', (r) => r[1].n], ['approved %', (r) => r[1].approvalPct]]));
md.push(`## The rule reviewers apply`, '', '```json', JSON.stringify(report.decisionRule, null, 2), '```', '');
md.push(`## Checklist items: does the reviewer keep the applicant's own tick?`, '');
md.push(
  table(Object.entries(report.itemAgreementByKind), [
    ['kind', (r) => r[0]],
    ['items', (r) => r[1].items],
    ['required', (r) => r[1].required],
    ['applicant ticked', (r) => r[1].selfYes],
    ['reviewer kept tick %', (r) => r[1].reviewerKeptApplicantYesPct],
    ['reviewer added tick %', (r) => r[1].reviewerAddedTickPct],
  ])
);
md.push(`Checklist shape: ${JSON.stringify(report.checklistShape)}`, '');
md.push(`## CV files`, '', '```json', JSON.stringify(report.cvFilesUsedInApplications, null, 2), '```', '');
for (const [field, label] of [['leadWithThese', 'Strengths ("lead with these")'], ['fixBeforeSending', 'Growth areas ("fix before sending")'], ['personalTouch', 'Personal touch']]) {
  const w = report.writing[field];
  md.push(`## ${label}`, '');
  if (w.totalLines != null) md.push(`Filled for ${w.filledPct}% of decisions, median ${w.linesPerApplicationMedian} lines, ${w.totalLines} lines total, ${w.linesReusedAtLeast3xPct}% of lines are reused ones.`, '');
  else md.push(`Filled for ${w.filledPct}% of decisions.`, '');
  md.push(`Lines used for ${MIN_DISTINCT}+ different applicants:`, '');
  md.push(table(w.reusedLines, [['line', (r) => r.line.replace(/\|/g, '/')], ['used', (r) => r.usedFor], ['approved', (r) => r.outcomes.approved], ['not a match', (r) => r.outcomes.notAMatch]]));
}

process.stdout.write(md.join('\n'));
if (jsonOut) {
  fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
  process.stderr.write(`\nJSON written to ${jsonOut}\n`);
}
db.close();
