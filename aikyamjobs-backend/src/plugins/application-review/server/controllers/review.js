'use strict';

const { idToDocumentId } = require('../../../../utils/resolveDocumentId');
const { recordDecision } = require('../../../../utils/applicationDecision');

const STRAPI_PUBLIC_URL =
  process.env.STRAPI_PUBLIC_URL || process.env.PUBLIC_URL || 'http://localhost:1337';
const DECIDABLE_STATUSES = ['approved', 'rejected_with_tips'];
const PENDING_STATUSES = ['submitted', 'under_review'];

/**
 * Who made the call, for the console: a named person, Auto Assist, or the
 * star-candidate fast path. Decisions from before decisionSource existed
 * (Dec 2026) are attributed from decisionByAdminEmail / the star note.
 */
function decidedBy(app, namesByEmail) {
  if (!app.decisionAt) return null;
  if (app.decisionSource === 'auto_assist') return { kind: 'auto', label: 'Auto Assist' };
  if (app.decisionSource === 'star' || /star candidate/i.test(app.decisionNote || '')) {
    return { kind: 'star', label: 'Star candidate (auto)' };
  }
  const email = app.decisionByAdminEmail;
  const label = (email && namesByEmail.get(email)) || email || 'Team';
  return { kind: 'person', label, overrodeAuto: app.assistStatus === 'auto_decided' };
}

async function adminNames(emails) {
  const unique = [...new Set(emails.filter(Boolean))];
  if (!unique.length) return new Map();
  const users = await strapi.db.query('admin::user').findMany({
    where: { email: { $in: unique } },
    select: ['email', 'firstname', 'lastname'],
  });
  return new Map(users.map((u) => [u.email, [u.firstname, u.lastname].filter(Boolean).join(' ') || u.email]));
}

function absoluteMediaUrl(url) {
  if (!url) return null;
  return url.startsWith('http') ? url : `${STRAPI_PUBLIC_URL}${url}`;
}

async function loadFull(id) {
  const documentId = await idToDocumentId(strapi, 'api::application.application', id);
  if (!documentId) return null;
  return strapi.documents('api::application.application').findOne({
    documentId,

    populate: {
      job: { populate: { requirementChecklist: true, company: { fields: ['name'] } } },
      applicant: { populate: { cvMindmapPdf: true } },
      cvUsed: { populate: { file: true } },
      decisionBy: true,
    },
  });
}

/**
 * Auto Assist's read for the detail screen. Anti-anchoring, like the
 * applicant self-score: a Shadow proposal stays hidden until a person has
 * decided; for one Auto Assist left for a person, only the reason shows.
 */
function assistView(app, decided) {
  if (!app.assistStatus) return null;
  const r = app.assistResult || {};
  if (!decided) {
    if (app.assistStatus === 'proposed') return { status: 'proposed', hidden: true, ranAt: app.assistRanAt };
    return { status: app.assistStatus, reasons: r.reasons || [], ranAt: app.assistRanAt };
  }
  return {
    status: app.assistStatus,
    ranAt: app.assistRanAt,
    mode: r.mode || null,
    proposal: r.decision || null,
    pApprove: typeof r.pApprove === 'number' ? r.pApprove : null,
    strictness: r.thresholds?.strictness || null,
    shortlist: typeof r.shortlist === 'number' ? r.shortlist : null,
    reasons: r.reasons || [],
    items: (r.items || []).map((i) => ({ label: i.label, required: i.required, kind: i.kind, autoTick: i.autoTick, prob: i.prob, detail: i.detail || null })),
    tips: r.tips
      ? { source: r.tips.source, personalTouch: r.tips.personalTouch || null, leadWithThese: r.tips.leadWithThese, fixBeforeSending: r.tips.fixBeforeSending }
      : null,
    overridden: r.overridden || null,
    agreesWithDecision:
      r.decision === 'approved' || r.decision === 'rejected_with_tips' ? (r.decision === 'approved') === (app.status === 'approved') : null,
  };
}

module.exports = {
  /**
   * The review queue. Defaults to what's pending (not yet decided); pass
   * ?status=approved|rejected_with_tips|rejected|all to look back at past
   * decisions — reviewers can reopen and correct a decision, so this isn't a
   * one-way queue.
   *
   * Newest-submitted first (was oldest-first, which buried new applications
   * at the bottom of an unbounded, unpaginated list as the queue grew — the
   * actual source of the "cluttered" feeling, not just a missing pager).
   * ?page=1&pageSize=20 control pagination; defaults match that.
   */
  async queue(ctx) {
    const status = ctx.query.status || 'pending';
    const filters =
      status === 'all'
        ? {}
        : status === 'pending'
          ? { status: { $in: PENDING_STATUSES } }
          : status === 'needs_human'
            ? // Auto Assist looked at these and left them for a person.
              { status: { $in: PENDING_STATUSES }, assistStatus: 'needs_human' }
            : status === 'auto'
              ? { decisionSource: 'auto_assist' }
              : { status };

    const page = Math.max(1, parseInt(ctx.query.page, 10) || 1);
    const pageSize = Math.max(1, parseInt(ctx.query.pageSize, 10) || 20);

    const [applications, total] = await Promise.all([
      strapi.documents('api::application.application').findMany({
        filters,
        populate: {
          job: { fields: ['title'], populate: { company: { fields: ['name'] } } },
          // No `fields` allowlist -- cvMindmapJson is `private: true`, and
          // Strapi 5's Document Service rejects explicitly selecting a
          // private field via `fields` even for internal server-side calls.
          applicant: true,
        },
        sort: { submittedAt: 'desc' },
        start: (page - 1) * pageSize,
        limit: pageSize,
      }),
      strapi.documents('api::application.application').count({ filters }),
    ]);

    const namesByEmail = await adminNames(applications.map((a) => a.decisionByAdminEmail));

    ctx.body = {
      queue: applications.map((a) => ({
        id: a.id,
        status: a.status,
        jobTitle: a.job?.title || '(deleted job)',
        companyName: a.job?.company?.name || null,
        applicantName: a.applicant?.name || null,
        applicantEmail: a.applicant?.email || '(deleted applicant)',
        isStarCandidate: !!a.applicant?.isStarCandidate,
        hasCvMindmap: !!a.applicant?.cvMindmapJson,
        checklistPercent: a.checklistPercent,
        hasRequiredMissing: !!(a.checklistAnswers?.requiredMissing?.length),
        submittedAt: a.submittedAt,
        decisionAt: a.decisionAt,
        decidedBy: decidedBy(a, namesByEmail),
        assistStatus: a.assistStatus || null,
      })),
      pagination: { page, pageSize, total, pageCount: Math.max(1, Math.ceil(total / pageSize)) },
    };
  },

  /**
   * Detail view for one application. While undecided, deliberately omits the
   * applicant's PER-ITEM self-score (checklistAnswers.items) — only the
   * aggregate score/max/percent numbers are included. This is the
   * anti-anchoring guard: the reviewer forms their own read of the CV first;
   * the itemised comparison only unlocks via applicantAnswers() below, or
   * automatically once a decision already exists (nothing left to anchor).
   */
  async findOne(ctx) {
    const app = await loadFull(ctx.params.id);
    if (!app) return ctx.notFound();

    const decided = !!app.decisionAt;
    const namesByEmail = await adminNames([app.decisionByAdminEmail]);

    ctx.body = {
      id: app.id,
      decidedBy: decidedBy(app, namesByEmail),
      assist: assistView(app, decided),
      status: app.status,
      submittedAt: app.submittedAt,
      consent: app.consent,
      previousDecisionSummary: app.previousDecisionSummary || null,
      job: {
        id: app.job?.id,
        title: app.job?.title,
        companyName: app.job?.company?.name || null,
        requirementChecklist: (app.job?.requirementChecklist || []).map((i) => ({
          label: i.label,
          required: i.required,
          weight: i.weight,
        })),
        applicationUrl: app.job?.applicationUrl || null,
        applicationEmail: app.job?.applicationEmail || null,
        applyInstructions: app.job?.applyInstructions || null,
      },
      applicant: {
        id: app.applicant?.id,
        name: app.applicant?.name || null,
        email: app.applicant?.email,
        isStarCandidate: !!app.applicant?.isStarCandidate,
        starCandidateNote: app.applicant?.starCandidateNote || null,
        starCandidateMarkedByAdminEmail: app.applicant?.starCandidateMarkedByAdminEmail || null,
        starCandidateMarkedAt: app.applicant?.starCandidateMarkedAt || null,
        cvMindmapJson: app.applicant?.cvMindmapJson || null,
        cvMindmapPdf: app.applicant?.cvMindmapPdf
          ? { url: absoluteMediaUrl(app.applicant.cvMindmapPdf.url) }
          : null,
      },
      cv: app.cvUsed
        ? {
            originalName: app.cvUsed.originalName,
            url: absoluteMediaUrl(app.cvUsed.file?.url),
          }
        : null,
      applicantChecklist: {
        score: app.checklistScore,
        max: app.checklistMax,
        percent: app.checklistPercent,
        requiredMissing: app.checklistAnswers?.requiredMissing || [],
        // Per-item ticks only included once already decided — see comment above.
        items: decided ? app.checklistAnswers?.items || null : null,
      },
      decision: decided
        ? {
            decisionAt: app.decisionAt,
            decisionByAdminEmail: app.decisionByAdminEmail,
            decisionNote: app.decisionNote || null,
            reviewerChecklist: app.reviewerChecklistAnswers,
            reviewerScore: app.reviewerScore,
            reviewerMax: app.reviewerMax,
            reviewerPercent: app.reviewerPercent,
            leadWithThese: app.leadWithThese,
            fixBeforeSending: app.fixBeforeSending,
            personalTouch: app.personalTouch,
            decisionEmailSent: app.decisionEmailSent,
          }
        : null,
    };
  },

  /** The reveal step: the applicant's itemised self-score, on demand. */
  async applicantAnswers(ctx) {
    const documentId = await idToDocumentId(strapi, 'api::application.application', ctx.params.id);
    if (!documentId) return ctx.notFound();
    const app = await strapi.documents('api::application.application').findOne({
      documentId,
      fields: ['checklistAnswers'],
    });
    if (!app) return ctx.notFound();
    ctx.body = { items: app.checklistAnswers?.items || [] };
  },

  /**
   * Record a decision. Always recomputes the reviewer's score server-side
   * from their raw ticks (never trusts a client-sent score), using the exact
   * same scoreChecklist function the applicant side already uses — one
   * scoring algorithm in the whole codebase, not two that could drift apart.
   *
   * Sending the outcome email is gated by Site Settings > autoSendDecisionEmails
   * (default OFF). Either way the decision itself is always saved, so nothing
   * is lost by trialling this with sending switched off.
   */
  async decide(ctx) {
    // Route policy (admin::isAuthenticatedAdmin) already gates entry, so this
    // should be unreachable -- but without it, a missing ctx.state.user would
    // silently write decisionByAdminEmail: null instead of failing, losing
    // the audit trail for who made the decision.
    if (!ctx.state.user) return ctx.forbidden();

    const { reviewerChecked, leadWithThese, fixBeforeSending, personalTouch, decisionNote, decision } =
      ctx.request.body || {};

    if (!DECIDABLE_STATUSES.includes(decision)) {
      return ctx.badRequest('decision must be "approved" or "rejected_with_tips"');
    }

    const app = await loadFull(ctx.params.id);
    if (!app) return ctx.notFound();

    // Shared with Auto Assist: same record, same email, same results page.
    // A person re-deciding an auto decision overrides it; that is counted
    // (assistOverridden) so Auto Assist's mistakes show up in the digest.
    const wasAuto = app.decisionSource === 'auto_assist';
    const { updated, snapshot, emailSent, autoSendEnabled } = await recordDecision(strapi, {
      app,
      decision,
      reviewerChecked,
      leadWithThese,
      fixBeforeSending,
      personalTouch,
      decisionNote,
      source: 'human',
      reviewer: { email: ctx.state.user?.email || null, firstName: ctx.state.user?.firstname || null },
      extraData:
        wasAuto && app.assistResult
          ? { assistResult: { ...app.assistResult, overridden: { at: new Date().toISOString(), from: app.status, to: decision } } }
          : {},
    });

    ctx.body = {
      ok: true,
      status: updated.status,
      reviewerScore: snapshot.score,
      reviewerMax: snapshot.max,
      reviewerPercent: snapshot.percent,
      emailSent,
      autoSendEnabled,
    };
  },
};
