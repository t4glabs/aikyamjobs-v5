#!/usr/bin/env node
'use strict';

/**
 * Auto Assist calibration: replays the exact live pipeline (src/assist) over
 * past applications a person already decided, and records Jev's answers next
 * to the human decision, so thresholds can be fitted on real outcomes.
 * No Strapi boot, no writes to any database, no emails.
 *
 * Input is a dataset file (JSON array), one entry per application:
 *   { id, applicantId, status, decisionAt, decisionNote, checklistAnswers,
 *     reviewerChecklistAnswers, job: { title, excerpt, companyName, hasApplyTarget },
 *     cv: { id, ext, mime, uploadedAt } }
 * plus a folder of CV files named <cv.id><ext>, and an optional names file
 * ({ applicantId: name }) used only in memory, to scrub names from CV text.
 *
 * Output: one JSON line per application (features + human label, no CV text)
 * to --out, resumable (already-done ids are skipped). Needs JEV_API_KEY.
 *
 *   node scripts/assist-backtest.js --data apps.json --cvs cv/ [--names names.json]
 *        --out results.jsonl [--limit 200] [--concurrency 3] [--seed 1] [--strictness balanced]
 */

const fs = require('fs');
const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { readCv, analyse } = require('../src/assist/pipeline');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

const dataPath = arg('data');
const cvDir = arg('cvs');
const namesPath = arg('names');
const outPath = arg('out');
const limit = Number(arg('limit', '0')) || Infinity;
const strictness = arg('strictness', 'balanced');
const concurrency = Number(arg('concurrency', '3'));
const seed = Number(arg('seed', '1'));

if (!dataPath || !cvDir || !outPath) {
  console.error('Usage: --data apps.json --cvs dir --out results.jsonl [--names names.json] [--limit N]');
  process.exit(1);
}

// Deterministic shuffle so --limit takes a fair sample across months and jobs.
function shuffle(arr, s) {
  let x = s;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function main() {
  const apps = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  const names = namesPath ? JSON.parse(fs.readFileSync(namesPath, 'utf8')) : {};
  const done = new Set();
  if (fs.existsSync(outPath)) {
    for (const line of fs.readFileSync(outPath, 'utf8').split('\n')) {
      if (line.trim()) done.add(JSON.parse(line).id);
    }
  }

  const decided = apps.filter(
    (a) =>
      a.decisionAt &&
      ['approved', 'rejected_with_tips', 'rejected'].includes(a.status) &&
      !/star candidate/i.test(a.decisionNote || '') &&
      (a.reviewerChecklistAnswers?.items?.length || a.checklistAnswers?.items?.length)
  );
  const todo = shuffle(decided, seed).filter((a) => !done.has(a.id)).slice(0, limit === Infinity ? undefined : Math.max(0, limit - done.size));
  console.error(`decided by a person: ${decided.length}, already done: ${done.size}, running: ${todo.length}`);

  const cvCache = new Map();
  const out = fs.createWriteStream(outPath, { flags: 'a' });
  let n = 0;
  let failed = 0;

  async function one(a) {
    // The checklist as it was when the person applied (their own snapshot).
    const selfItems = a.checklistAnswers?.items || [];
    const items = selfItems.map((i) => ({ label: i.label, required: !!i.required, weight: i.weight || 1 }));
    const applicantChecked = selfItems.map((i) => i.checked === true);

    const ext = (a.cv?.ext || '').toLowerCase();
    const file = path.join(cvDir, `${a.cv?.id}${ext}`);
    let cv = cvCache.get(a.cv?.id);
    if (!cv) {
      const buffer = fs.existsSync(file) ? fs.readFileSync(file) : null;
      cv = await readCv({
        buffer,
        ext,
        mime: a.cv?.mime,
        applicantName: names[String(a.applicantId)] || '',
        // "Present" in a CV means "when it was uploaded", not today.
        now: a.cv?.uploadedAt ? new Date(a.cv.uploadedAt) : new Date(a.submittedAt || Date.now()),
      });
      cvCache.set(a.cv?.id, cv);
    }

    const result = await analyse({
      cv,
      job: { title: a.job?.title || '', companyName: a.job?.companyName, excerpt: a.job?.excerpt, hasApplyTarget: !!a.job?.hasApplyTarget },
      items,
      applicantChecked,
      strictness,
    });

    const reviewerByLabel = new Map((a.reviewerChecklistAnswers?.items || []).map((i) => [i.label, !!i.checked]));
    out.write(
      `${JSON.stringify({
        id: a.id,
        human: a.status === 'approved' ? 'approved' : 'rejected',
        month: (a.submittedAt || '').slice(0, 7),
        selfPercent: a.checklistPercent,
        reviewerPercent: a.reviewerPercent,
        parse: result.parse,
        auto: result.decision,
        reasons: result.reasons,
        pApprove: result.pApprove ?? null,
        features: result.features || null,
        shortlist: result.shortlist ?? null,
        seniority: result.seniority || null,
        autoPercent: result.snapshot?.percent ?? null,
        requiredMissingAuto: result.snapshot?.requiredMissing?.length ?? null,
        guards: result.guards || null,
        injectionSuspected: !!cv.injectionSuspected,
        totalYears: cv.totalExperienceYears ?? null,
        items: (result.items || []).map((it) => ({ ...it, reviewer: reviewerByLabel.has(it.label) ? reviewerByLabel.get(it.label) : null })),
        model: result.model,
        tokens: result.usage?.input_tokens || 0,
        ms: result.ms,
      })}\n`
    );
  }

  let idx = 0;
  async function worker() {
    while (idx < todo.length) {
      const a = todo[idx++];
      try {
        await one(a);
      } catch (err) {
        failed += 1;
        console.error(`application ${a.id}: ${err.message}`);
      }
      n += 1;
      if (n % 25 === 0) console.error(`${n}/${todo.length} (failed ${failed})`);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  out.end();
  console.error(`done: ${n}, failed: ${failed}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
