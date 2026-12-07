#!/usr/bin/env node
'use strict';

/**
 * End-to-end check of Auto Assist against a real local Strapi and real Jev,
 * with an invented applicant and a CV generated on the fly (no real data).
 * Sends NO email and NO Telegram message (both switched off for this run)
 * and deletes everything it creates.
 *
 *   cd aikyamjobs-backend && node scripts/test-auto-assist.js
 *
 * Needs: dev server stopped (SQLite write lock), JEV_API_KEY in .env, the
 * seeded `gated-test-role` job (node scripts/seed-apply-test.js).
 * ANTHROPIC_API_KEY is optional: without it the tips come from the bank.
 */

// Before Strapi loads .env (dotenv never overrides variables already set).
process.env.MAILGUN_API_KEY = '';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.TELEGRAM_STAFF_CHAT_ID = '';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const JSZip = require('jszip');
const { createStrapi, compileStrapi } = require('@strapi/strapi');

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run against production.');
  process.exit(1);
}

const CV_TEXT = [
  'Priya Raman',
  'priya.raman.test@example.com | +91 98765 43210',
  '12, Gandhi Nagar, Bhopal - 462001',
  '',
  'Profile',
  'Development professional with five years in education and livelihood programmes across Madhya Pradesh.',
  '',
  'Work Experience',
  'Programme Associate, Shiksha Foundation',
  'Jan 2021 - Present',
  'Ran teacher training for 40 government schools in Sehore district',
  'Wrote 6 grant proposals that raised Rs 1.2 crore from CSR funders',
  'Field Coordinator | Gram Vikas Trust | Jun 2019 - Dec 2020',
  'Mobilised 300 women into self-help groups across 25 villages',
  '',
  'Education',
  'MA Social Work, TISS Mumbai, 2017 - 2019',
  '',
  'Skills',
  'Proposal writing, MS Excel, KoboToolbox, community mobilisation',
  'Languages: Hindi, English',
  '',
  'Personal Details',
  'Date of Birth: 12/03/1995',
  "Father's Name: R. Raman",
];

const NOT_A_CV_TEXT = ['Tax Invoice #4471', 'Bill to: Sunrise Traders', 'Item: Office chairs x 4', 'Total: Rs 18,400', 'Payment due in 30 days'];

async function makeDocx(lines) {
  const zip = new JSZip();
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines
      .map((l) => `<w:p><w:r><w:t xml:space="preserve">${esc(l)}</w:t></w:r></w:p>`)
      .join('')}</w:body></w:document>`
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function main() {
  const app = await createStrapi(await compileStrapi()).load();
  const created = { applications: [], cvUploads: [], files: [], applicants: [] };
  const { processApplication } = require('../src/assist/run');
  const { getSiteSettings } = require('../src/utils/siteSettings');
  const { scoreChecklist } = require('../src/utils/apply');
  const { composeDecisionEmail } = require('../src/utils/decisionEmail');
  const review = app.plugin('application-review').controller('review');
  const applicationCtl = app.controller('api::application.application');

  const fakeCtx = (extra = {}) => ({
    params: {},
    query: {},
    state: {},
    request: { body: {} },
    notFound() {
      this.status = 404;
    },
    badRequest(m) {
      throw new Error(`badRequest: ${m}`);
    },
    forbidden() {
      throw new Error('forbidden');
    },
    ...extra,
  });

  async function makeApplication({ applicant, job, lines, label }) {
    const buffer = await makeDocx(lines);
    const tmp = path.join(os.tmpdir(), `auto-assist-test-${Date.now()}-${label}.docx`);
    fs.writeFileSync(tmp, buffer);
    const [file] = await app.plugin('upload').service('upload').upload({
      data: {},
      files: {
        filepath: tmp,
        originalFilename: `auto-assist-test-${label}.docx`,
        mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: buffer.length,
      },
    });
    fs.rmSync(tmp, { force: true });
    created.files.push(file);
    const cvUpload = await app.documents('api::cv-upload.cv-upload').create({
      data: { applicant: applicant.id, file: file.id, originalName: `${label}.docx`, uploadedAt: new Date(), counted: false },
    });
    created.cvUploads.push(cvUpload.documentId);
    const checklist = job.requirementChecklist;
    const snap = scoreChecklist(checklist, checklist.map(() => true));
    const application = await app.documents('api::application.application').create({
      data: {
        applicant: applicant.id,
        job: job.id,
        status: 'submitted',
        checklistAnswers: { ...snap, freeText: null },
        checklistScore: snap.score,
        checklistMax: snap.max,
        checklistPercent: snap.percent,
        consent: true,
        cvUsed: cvUpload.id,
        submittedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      },
    });
    created.applications.push(application.documentId);
    return { application, cvUpload };
  }

  let restoreJob = async () => {};
  const reload = (documentId) =>
    app.documents('api::application.application').findOne({ documentId, populate: { cvUsed: true } });

  try {
    const settings = await getSiteSettings(app);
    // Default (draft) row, exactly like application.js submit(): that is the
    // row an application's `job` relation points at and populates from.
    const job = await app.documents('api::job.job').findFirst({
      filters: { slug: 'gated-test-role' },
      populate: { requirementChecklist: true, company: true },
    });
    assert.ok(job, 'seed the gated-test-role job first (scripts/seed-apply-test.js)');
    assert.ok(job.requirementChecklist?.length, 'gated-test-role needs a checklist');

    const applicant = await app.documents('api::applicant.applicant').create({
      data: { email: `auto-assist-test-${Date.now()}@example.com`, name: 'Priya Raman' },
    });
    created.applicants.push(applicant.documentId);

    // ---------------------------------------------------------------- 1. Shadow
    const { application } = await makeApplication({ applicant, job, lines: CV_TEXT, label: 'cv' });
    const shadow = await processApplication(app, application.documentId, {
      mode: 'shadow',
      settings: { ...settings, assistMode: 'shadow', autoAssistStrictness: 'balanced' },
    });
    let a = await reload(application.documentId);
    console.log('shadow ->', JSON.stringify(shadow), '| approve likelihood', a.assistResult?.pApprove);
    assert.strictEqual(a.assistStatus, 'proposed');
    assert.strictEqual(a.decisionAt, null, 'shadow must not decide');
    assert.ok(['approved', 'rejected_with_tips', 'needs_human'].includes(a.assistResult.decision));

    const cvUpload = await app.documents('api::cv-upload.cv-upload').findOne({ documentId: a.cvUsed.documentId });
    const cached = JSON.stringify(cvUpload.parsedCv);
    assert.ok(cvUpload.parsedCv?.status === 'ok', 'CV parsed and cached');
    for (const leak of ['priya', 'raman', 'example.com', '98765', '1995', "father", 'gandhi nagar', '462001']) {
      assert.ok(!cached.toLowerCase().includes(leak), `cached CV must not contain "${leak}"`);
    }
    console.log('✓ shadow recorded a proposal, decided nothing; cached CV is redacted');

    const ctxHidden = fakeCtx({ params: { id: a.id } });
    await review.findOne(ctxHidden);
    assert.strictEqual(ctxHidden.body.assist.hidden, true, 'shadow read stays hidden until a person decides');
    console.log('✓ console hides the shadow read before a decision');

    // ---------------------------------------------------------------- 2. Auto
    // Give the job "How to apply" steps: an approval must carry them.
    const INSTRUCTIONS = 'Email hr@example.org with a cover letter and the subject line "Application: Programme Manager".';
    await app.documents('api::job.job').update({ documentId: job.documentId, data: { applyInstructions: INSTRUCTIONS } });
    restoreJob = async () =>
      app.documents('api::job.job').update({ documentId: job.documentId, data: { applyInstructions: job.applyInstructions || null } });
    const auto = await processApplication(app, application.documentId, {
      mode: 'auto',
      settings: { ...settings, assistMode: 'auto', autoAssistStrictness: 'broad' },
    });
    a = await reload(application.documentId);
    console.log('auto ->', JSON.stringify(auto), '| status', a.status, '| assist', a.assistStatus, '| tips by', a.assistResult?.tips?.source);
    assert.ok(['auto_decided', 'needs_human'].includes(a.assistStatus));
    if (a.assistStatus === 'auto_decided') {
      assert.strictEqual(a.decisionSource, 'auto_assist');
      assert.ok(a.decisionAt && a.leadWithThese && a.fixBeforeSending, 'decision + tips written');
      assert.strictEqual(a.decisionEmailSent, false, 'email is off for this run, so it must not be marked sent');
      console.log('  strengths:\n   ' + a.leadWithThese.split('\n').join('\n   '));
      console.log('  fixes:\n   ' + a.fixBeforeSending.split('\n').join('\n   '));

      const full = await app.documents('api::application.application').findOne({
        documentId: application.documentId,
        populate: { job: { populate: { company: true } }, applicant: true },
      });
      const mail = await composeDecisionEmail({ application: full, job: full.job, applicant: full.applicant, variant: 'auto', allowReapply: true });
      assert.ok(/Application Assist tool/.test(mail.text), 'auto email says an assist tool helped');
      assert.ok(!/I spent some time|comes straight to me/.test(mail.text), 'auto email never claims a person read it');
      assert.ok(/The aikyamjobs team/.test(mail.text));
      if (a.status === 'approved') {
        assert.ok(mail.text.includes('Before you apply, please note') && mail.text.includes(INSTRUCTIONS), 'approval email carries the How to apply steps');
        const instrOnly = await composeDecisionEmail({
          application: full,
          job: { ...full.job, applicationUrl: null, applicationEmail: null, applyInstructions: INSTRUCTIONS },
          applicant: full.applicant,
          variant: 'human',
        });
        assert.ok(instrOnly.text.includes("Here's how to apply:") && !/no apply link on file/.test(instrOnly.text), 'instructions stand in for a missing link');
        const none = await composeDecisionEmail({ application: full, job: { ...full.job, applyInstructions: null }, applicant: full.applicant, variant: 'human' });
        assert.ok(!/Before you apply/.test(none.text), 'nothing extra when the field is empty');
        console.log('✓ approval emails carry "How to apply" only when the job has it');
      }
      assert.ok(!/[—–]/.test(a.leadWithThese + a.fixBeforeSending), 'no em/en dashes in tips');
      console.log('✓ auto decided, wrote tips, honest email copy; not marked as emailed');

      const ctxQueue = fakeCtx({ query: { status: 'auto' } });
      await review.queue(ctxQueue);
      const row = ctxQueue.body.queue.find((r) => r.id === a.id);
      assert.strictEqual(row?.decidedBy?.kind, 'auto');
      console.log('✓ queue shows "Decided by: Auto Assist"');

      const ctxRead = fakeCtx({ params: { id: a.id }, state: { applicant: { id: applicant.id } } });
      const readBody = await applicationCtl.read(ctxRead);
      assert.strictEqual(readBody.assisted, true, 'results page knows an assist tool helped');
      if (a.status === 'approved') {
        assert.strictEqual(readBody.applyTarget?.instructions, INSTRUCTIONS, 'results page reveals the How to apply steps once approved');
        console.log('✓ results page shows "How to apply" to the approved applicant');
      }

      // ---------------------------------------------------------- 3. Override
      const flipped = a.status === 'approved' ? 'rejected_with_tips' : 'approved';
      const ctxDecide = fakeCtx({
        params: { id: a.id },
        state: { user: { email: 'reviewer@example.com', firstname: 'Test' } },
        request: { body: { reviewerChecked: job.requirementChecklist.map(() => true), decision: flipped, leadWithThese: 'x', fixBeforeSending: 'y' } },
      });
      await review.decide(ctxDecide);
      a = await reload(application.documentId);
      assert.strictEqual(a.decisionSource, 'human');
      assert.strictEqual(a.assistResult.overridden?.to, flipped);
      const ctxQ2 = fakeCtx({ query: { status: 'all' } });
      await review.queue(ctxQ2);
      const row2 = ctxQ2.body.queue.find((r) => r.id === a.id);
      assert.strictEqual(row2.decidedBy.kind, 'person');
      assert.strictEqual(row2.decidedBy.overrodeAuto, true);
      const ctxDetail = fakeCtx({ params: { id: a.id } });
      await review.findOne(ctxDetail);
      assert.strictEqual(ctxDetail.body.assist.agreesWithDecision, false);
      console.log('✓ a person can override; queue shows who, and that it changed Auto Assist\'s call');
    } else {
      console.log('ⓘ Auto Assist left the sample CV for a person:', a.assistResult.reasons);
    }

    // ---------------------------------------------------------------- 4. Not a CV
    const { application: invoiceApp } = await makeApplication({ applicant, job, lines: NOT_A_CV_TEXT, label: 'invoice' });
    await processApplication(app, invoiceApp.documentId, { mode: 'auto', settings: { ...settings, assistMode: 'auto' } });
    const inv = await reload(invoiceApp.documentId);
    console.log('invoice ->', inv.assistStatus, inv.assistResult?.reasons);
    assert.strictEqual(inv.assistStatus, 'needs_human', 'a document that is not a CV goes to a person');
    assert.strictEqual(inv.decisionAt, null);
    console.log('✓ a non-CV upload is left for a person, nothing sent');

    console.log('\n✅ ALL AUTO ASSIST CHECKS PASSED');
  } catch (err) {
    console.error('\n❌ TEST FAILED:', err);
    process.exitCode = 1;
  } finally {
    await restoreJob().catch(() => {});
    for (const d of created.applications) await app.documents('api::application.application').delete({ documentId: d }).catch(() => {});
    for (const d of created.cvUploads) await app.documents('api::cv-upload.cv-upload').delete({ documentId: d }).catch(() => {});
    for (const f of created.files) await app.plugin('upload').service('upload').remove(f).catch(() => {});
    for (const d of created.applicants) await app.documents('api::applicant.applicant').delete({ documentId: d }).catch(() => {});
    console.log(`(cleaned up ${created.applications.length} applications, ${created.files.length} files, ${created.applicants.length} applicant)`);
    await app.destroy();
    process.exit(process.exitCode || 0);
  }
}

main();
