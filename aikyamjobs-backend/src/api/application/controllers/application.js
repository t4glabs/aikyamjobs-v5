'use strict';

const { createCoreController } = require('@strapi/strapi').factories;
const { resolveApplyMode, scoreChecklist } = require('../../../utils/apply');
const { sendEmail, getNotifyEmail } = require('../../../utils/mailer');
const { findRecommendedJobs } = require('../../../utils/recommendations');
const { sendDecisionEmail } = require('../../../utils/decisionEmail');
const { idToDocumentId } = require('../../../utils/resolveDocumentId');
const { getSiteSettings } = require('../../../utils/siteSettings');
const { syncApplicantToNewsletter } = require('../../../utils/listmonk');

const STRAPI_PUBLIC_URL =
  process.env.STRAPI_PUBLIC_URL || process.env.PUBLIC_URL || 'http://localhost:1337';

function absoluteMediaUrl(url) {
  if (!url) return null;
  return url.startsWith('http') ? url : `${STRAPI_PUBLIC_URL}${url}`;
}

/** One-line context for the reviewer when an applicant retries after a decision. */
function buildPreviousSummary(existing) {
  const when = existing.decisionAt
    ? new Date(existing.decisionAt).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : 'earlier';
  const outcome = existing.status === 'approved' ? 'approved' : 'not a match';
  const notes = existing.fixBeforeSending || existing.leadWithThese || '';
  return `Previous attempt (${when}): ${outcome}.${notes ? ` ${notes}` : ''}`;
}

/**
 * Emails the review team a self-contained summary of a new submission: who,
 * which job, the deterministic checklist score, which items they ticked, any
 * required items they DIDN'T tick (the red flags), and a direct CV link. This
 * is the "analytics in the inbox" the team reviews before deciding. No AI.
 *
 * When isStarAutoApprove is true, this application skipped review entirely
 * (see submit() below) — the copy switches to a clear "already handled,
 * nothing to do" notice so nobody wastes time re-reviewing it.
 */
async function notifySummary({ job, applicant, snapshot, application, cvUrl, isRetry, isStarAutoApprove }) {
  const to = await getNotifyEmail();
  if (!to) {
    strapi.log.warn('[apply] skipping new-submission notification: no notify email configured');
    return;
  }

  const ticked = snapshot.items.filter((i) => i.checked).map((i) => `  ✓ ${i.label}`);
  const missed = snapshot.items
    .filter((i) => !i.checked)
    .map((i) => `  ✗ ${i.label}${i.required ? '  (REQUIRED)' : ''}`);
  // Deep-links straight into the Application Review console (not raw
  // content-manager) — index.js reads ?id= on mount and opens that record.
  const adminLink = `${STRAPI_PUBLIC_URL}/admin/application-review?id=${application.id}`;

  const lines = [
    isStarAutoApprove
      ? `⭐ Star candidate — already auto-approved, no action needed`
      : isRetry
        ? `Reapplication through aikyamjobs (previous attempt wasn't a match)`
        : `New application through aikyamjobs`,
    ``,
  ];

  if (isStarAutoApprove) {
    lines.push(
      `${applicant.name || applicant.email} is marked as a star candidate, so this went straight to approved and they've already been emailed the apply link. This is just for your records — nothing to review here.`,
      ``
    );
  }

  lines.push(
    `Job:        ${job.title}`,
    `Applicant:  ${applicant.name || '—'} <${applicant.email}>`,
    `Score:      ${snapshot.score}/${snapshot.max}  (${snapshot.percent}%)`,
    snapshot.requiredMissing.length
      ? `⚠ Missing REQUIRED: ${snapshot.requiredMissing.join(', ')}`
      : `✓ All required items ticked`,
    ``,
    `Self-assessment:`,
    ...ticked,
    ...missed,
    ``,
    `CV: ${cvUrl || '—'}`,
    ``,
    `Review in admin: ${adminLink}`
  );

  await sendEmail({
    to,
    replyTo: applicant.email,
    subject: isStarAutoApprove
      ? `[Auto-approved, star candidate] ${applicant.email} → ${job.title}`
      : `${isRetry ? 'Reapplied' : 'New application'}: ${applicant.email} → ${job.title} (${snapshot.percent}%)`,
    text: lines.join('\n'),
  });
}

module.exports = createCoreController('api::application.application', ({ strapi }) => ({
  /**
   * Submit a gated application. Validates consent, that the job actually
   * resolves to gated, that a CV is on file, and that this applicant hasn't
   * already applied to this job (server-side dedupe — the real enforcement).
   * Stores a self-contained checklist snapshot + deterministic score.
   */
  async submit(ctx) {
    const { applicant } = ctx.state;
    const { jobId, jobSlug, checked, consent, answers } = ctx.request.body || {};

    if (consent !== true) return ctx.badRequest('Consent is required to apply.');

    let job;
    if (jobId) {
      const jobDocumentId = await idToDocumentId(strapi, 'api::job.job', jobId);
      job = jobDocumentId
        ? await strapi.documents('api::job.job').findOne({
            documentId: jobDocumentId,
            populate: { requirementChecklist: true, company: { fields: ['name'] } },
          })
        : null;
    } else if (jobSlug) {
      const [j] = await strapi.documents('api::job.job').findMany({
        filters: { slug: jobSlug },
        populate: { requirementChecklist: true, company: { fields: ['name'] } },
        limit: 1,
      });
      job = j;
    }
    if (!job) return ctx.notFound('Job not found');

    const settings = await getSiteSettings(strapi);
    if (resolveApplyMode(job, settings) !== 'gated') {
      return ctx.badRequest('This job is not accepting applications through aikyamjobs.');
    }

    const full = await strapi.documents('api::applicant.applicant').findOne({
      documentId: applicant.documentId,
      populate: { currentCv: { populate: { file: true } } },
    });
    if (!full.currentCv) {
      return ctx.badRequest('Please upload your CV before applying.');
    }

    const existing = await strapi.db.query('api::application.application').findOne({
      where: { applicant: applicant.id, job: job.id },
    });

    let isRetry = false;
    let previousDecisionSummary = null;

    if (existing) {
      const isFinalNegative =
        existing.decisionAt && ['rejected_with_tips', 'rejected'].includes(existing.status);

      if (!isFinalNegative) {
        // Still pending review, or already approved — no legitimate reason to resubmit.
        ctx.status = 409;
        ctx.body = {
          error: {
            status: 409,
            name: 'Conflict',
            message: 'You have already applied to this role with aikyamjobs.',
          },
        };
        return;
      }

      const settingsForRetry = await getSiteSettings(strapi);
      if (!settingsForRetry?.allowReapplyAfterRejection) {
        ctx.status = 409;
        ctx.body = {
          error: {
            status: 409,
            name: 'Conflict',
            message: 'Reapplying to this role isn’t open right now.',
          },
        };
        return;
      }

      isRetry = true;
      previousDecisionSummary = buildPreviousSummary(existing);
    }

    const snapshot = scoreChecklist(job.requirementChecklist, checked);

    // Star candidates skip the gated review wait entirely — see
    // project_gated_apply.md for the full rationale. Only kicks in if the job
    // actually has a real apply target on file; otherwise there'd be nothing
    // to send them, so it falls back to the normal pending flow.
    const jobHasRealApplyTarget = !!(job.applicationUrl || job.applicationEmail || job.applyInstructions);
    const isStarAutoApprove = !!full.isStarCandidate && jobHasRealApplyTarget;

    const data = {
      applicant: applicant.id,
      job: job.id,
      status: isStarAutoApprove ? 'approved' : 'submitted',
      checklistAnswers: { ...snapshot, freeText: answers || null },
      checklistScore: snapshot.score,
      checklistMax: snapshot.max,
      checklistPercent: snapshot.percent,
      consent: true,
      cvUsed: full.currentCv.id,
      submittedAt: new Date(),
    };

    if (isStarAutoApprove) {
      // Mirror the applicant's own self-score into the reviewer fields so the
      // record reads coherently later — nobody actually reviewed it, but the
      // decisionNote makes that explicit for anyone who opens it.
      data.reviewerChecklistAnswers = snapshot;
      data.reviewerScore = snapshot.score;
      data.reviewerMax = snapshot.max;
      data.reviewerPercent = snapshot.percent;
      data.decisionNote = 'Auto-approved — star candidate, skips gated review.';
      data.decisionAt = new Date();
      data.decisionSource = 'star';
    }

    let application;
    if (isRetry) {
      // Reset the same record in place — clears the prior decision so it goes
      // back through review fresh, but keeps a one-line note of what happened
      // last time for the reviewer's context.
      data.previousDecisionSummary = previousDecisionSummary;
      if (!isStarAutoApprove) {
        data.reviewerChecklistAnswers = null;
        data.reviewerScore = null;
        data.reviewerMax = null;
        data.reviewerPercent = null;
        data.decisionNote = null;
        data.decisionAt = null;
      }
      data.leadWithThese = null;
      data.fixBeforeSending = null;
      // Must be cleared too: a star candidate's retry is auto-approved below,
      // and the approval email includes personalTouch — without this, the
      // line written for their previous (e.g. rejected) application would
      // land in the new acceptance email.
      data.personalTouch = null;
      data.decisionBy = null;
      data.decisionByAdminEmail = null;
      data.decisionEmailSent = false;
      // A reapplication is a fresh read: clear the previous decision's source
      // and Auto Assist state so the worker picks it up again.
      if (!isStarAutoApprove) data.decisionSource = null;
      data.assistStatus = null;
      data.assistResult = null;
      data.assistAttempts = 0;
      data.assistRanAt = null;
      application = await strapi.documents('api::application.application').update({
        documentId: existing.documentId,
        data,
      });
    } else {
      application = await strapi.documents('api::application.application').create({ data });
    }

    // Phase-3 groundwork: learn interest tags (best effort, non-blocking).
    strapi
      .service('api::applicant.applicant')
      .addInterestFromJob(applicant.id, job.id)
      .catch((err) => strapi.log.error('[apply] interest learn failed', err));

    if (isStarAutoApprove) {
      // Bypasses Site Settings > autoSendDecisionEmails on purpose — a star
      // candidate should never sit waiting just because that toggle is off.
      sendDecisionEmail({
        application,
        job,
        applicant: full,
        reviewerFirstName: null,
      })
        .then((sent) =>
          // Only mark it sent if Mailgun actually accepted it.
          sent && sent.ok === true
            ? strapi.documents('api::application.application').update({
                documentId: application.documentId,
                data: { decisionEmailSent: true },
              })
            : strapi.log.warn(`[apply] star auto-approve email not sent for application ${application.id}`)
        )
        .catch((err) => strapi.log.error('[apply] star auto-approve decision email failed', err));
    }

    // Notify the review team (best effort, non-blocking).
    notifySummary({
      job,
      applicant: full,
      snapshot,
      application,
      cvUrl: absoluteMediaUrl(full.currentCv.file && full.currentCv.file.url),
      isRetry,
      isStarAutoApprove,
    }).catch((err) => strapi.log.error('[apply] summary email failed', err));

    // Add them to the newsletter list (job alerts are part of the consent they
    // just gave). Confirmed directly, no extra email: the magic link already
    // verified the address. Once per applicant; best effort, never blocks or
    // breaks the apply flow.
    syncApplicantToNewsletter(full).catch((err) =>
      strapi.log.warn('[apply] newsletter sync failed', err)
    );

    return { ok: true, applicationId: application.id, status: data.status };
  },

  /**
   * The applicant's own results page. Only the applicant who submitted it can
   * view it (enforced below, not just by the is-applicant policy), and only
   * once a reviewer has decided — before that it returns { status: 'pending' }
   * rather than an error, so the frontend can show a friendly waiting state.
   *
   * The real external apply link is only ever included here, for the first
   * time, when status is "approved" — this is the sole place it's revealed to
   * the applicant after being stripped from the public job API all along.
   */
  async read(ctx) {
    const { applicant } = ctx.state;
    const documentId = await idToDocumentId(strapi, 'api::application.application', ctx.params.id);
    const application = documentId
      ? await strapi.documents('api::application.application').findOne({
          documentId,

          populate: {
            applicant: true,
            // No `fields` allowlist: applyInstructions is private and Strapi 5
            // refuses to select private fields that way. Only the fields
            // picked out below ever reach the applicant.
            job: { populate: { company: { fields: ['name'] } } },
          },
        })
      : null;

    if (!application || application.applicant?.id !== applicant.id) {
      return ctx.notFound();
    }

    if (!application.decisionAt) {
      return { status: 'pending' };
    }

    const isApproved = application.status === 'approved';

    const reviewerItems = application.reviewerChecklistAnswers?.items || [];
    const applicantByLabel = new Map(
      (application.checklistAnswers?.items || []).map((i) => [i.label, i.checked])
    );
    const items = reviewerItems.map((item) => ({
      label: item.label,
      required: item.required,
      weight: item.weight,
      reviewerChecked: item.checked,
      applicantChecked: applicantByLabel.has(item.label) ? applicantByLabel.get(item.label) : null,
    }));

    let recommendations = [];
    const isFinalNegative = ['rejected_with_tips', 'rejected'].includes(application.status);
    if (isFinalNegative) {
      recommendations = await findRecommendedJobs(strapi, {
        applicant,
        excludeJobId: application.job.id,
        limit: 2,
      }).catch(() => []);
    }

    let canReapply = false;
    if (isFinalNegative) {
      const settings = await getSiteSettings(strapi);
      canReapply = !!settings?.allowReapplyAfterRejection;
    }

    return {
      status: application.status,
      jobTitle: application.job.title,
      jobSlug: application.job.slug,
      companyName: application.job.company?.name || null,
      decisionAt: application.decisionAt,
      reviewerScore: application.reviewerScore,
      reviewerMax: application.reviewerMax,
      reviewerPercent: application.reviewerPercent,
      items,
      leadWithThese: application.leadWithThese || null,
      fixBeforeSending: application.fixBeforeSending || null,
      applyTarget: isApproved
        ? {
            url: application.job.applicationUrl || null,
            email: application.job.applicationEmail || null,
            // Extra steps the organisation asks for, revealed with the link.
            instructions: application.job.applyInstructions || null,
          }
        : null,
      recommendations,
      canReapply,
      // Lets the results page say an assist tool helped; who exactly decided
      // stays internal.
      assisted: application.decisionSource === 'auto_assist',
    };
  },

  /**
   * Lightweight check the JD page's status widget uses: does this applicant
   * already have an application for this job, and what's its state. Powers
   * showing "view your result" instead of the generic apply CTA on revisit.
   */
  async status(ctx) {
    const { applicant } = ctx.state;
    const { jobSlug } = ctx.params;

    const [job] = await strapi.documents('api::job.job').findMany({
      filters: { slug: jobSlug },
      fields: ['id'],
      limit: 1,
    });
    if (!job) return ctx.notFound();

    const application = await strapi.db.query('api::application.application').findOne({
      where: { applicant: applicant.id, job: job.id },
    });

    if (!application) return { hasApplication: false };

    return {
      hasApplication: true,
      applicationId: application.id,
      status: application.status,
      decided: !!application.decisionAt,
    };
  },

  /**
   * "My Applications" — every application this applicant has ever submitted,
   * newest first, across all jobs. Feeds a single list page linking each row
   * to its /apply/read/[id] result.
   */
  async mine(ctx) {
    const { applicant } = ctx.state;
    const applications = await strapi.documents('api::application.application').findMany({
      filters: { applicant: applicant.id },
      sort: { submittedAt: 'desc' },
      populate: {
        job: { populate: { company: { fields: ['name'] } }, fields: ['title', 'slug'] },
      },
    });

    return {
      applications: applications.map((a) => ({
        applicationId: a.id,
        jobTitle: a.job?.title || 'Untitled role',
        jobSlug: a.job?.slug || null,
        companyName: a.job?.company?.name || null,
        status: a.status,
        decided: !!a.decisionAt,
        submittedAt: a.submittedAt,
      })),
    };
  },
}));
