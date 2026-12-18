'use strict';

const { createCoreController } = require('@strapi/strapi').factories;
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { sendEmail, getNotifyEmail } = require('../../../utils/mailer');

const TOKEN_TTL_MIN = 20;
const JWT_TTL = '30d';
const JWT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const SESSION_COOKIE = 'aikyam_apply_jwt';

function setSessionCookie(ctx, token) {
  ctx.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: JWT_TTL_MS,
    path: '/',
  });
}

function clearSessionCookie(ctx) {
  ctx.cookies.set(SESSION_COOKIE, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 0,
    path: '/',
  });
}

const STRAPI_PUBLIC_URL =
  process.env.STRAPI_PUBLIC_URL || process.env.PUBLIC_URL || 'http://localhost:1337';
const FRONTEND_URL = process.env.SITE_URL || 'http://localhost:3001';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function hashToken(t) {
  return crypto.createHash('sha256').update(t).digest('hex');
}

function absoluteMediaUrl(url) {
  if (!url) return null;
  if (url.startsWith('http')) return url;
  return `${STRAPI_PUBLIC_URL}${url}`;
}

module.exports = createCoreController('api::applicant.applicant', ({ strapi }) => ({
  /**
   * Step 1 of magic-link: create/find the applicant by email, stash a hashed
   * one-time token, and email the sign-in link. Always returns { ok: true }
   * regardless of whether the email existed (no account enumeration). Only in
   * local dev with Mailgun unset is the link itself logged.
   */
  async requestLink(ctx) {
    const { email, name, redirect } = ctx.request.body || {};
    if (!email || !EMAIL_RE.test(email)) return ctx.badRequest('A valid email is required');

    const normEmail = String(email).trim().toLowerCase();
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MIN * 60000);

    let applicant = await strapi.db
      .query('api::applicant.applicant')
      .findOne({ where: { email: normEmail } });

    // Cooldown: if a still-valid token was issued within the last minute,
    // silently no-op instead of re-sending — closes the unbounded-email-send
    // path (repeatedly POSTing the same address costs Mailgun quota and can
    // harass whoever owns that inbox) without changing the response shape,
    // so this stays enumeration-safe.
    if (applicant?.magicTokenExpiresAt) {
      const issuedAt = new Date(applicant.magicTokenExpiresAt).getTime() - TOKEN_TTL_MIN * 60000;
      if (Date.now() - issuedAt < RESEND_COOLDOWN_MS) {
        return { ok: true };
      }
    }

    if (!applicant) {
      await strapi.documents('api::applicant.applicant').create({
        data: {
          email: normEmail,
          name: name || null,
          magicTokenHash: tokenHash,
          magicTokenExpiresAt: expiresAt,
        },
      });
    } else {
      await strapi.documents('api::applicant.applicant').update({
        documentId: applicant.documentId,

        data: {
          magicTokenHash: tokenHash,
          magicTokenExpiresAt: expiresAt,
          ...(name && !applicant.name ? { name } : {}),
        },
      });
    }

    // Carry a safe relative return path so the link works cross-device (email
    // opened on a phone): only same-origin paths, never an absolute/protocol URL.
    let redirectPart = '';
    if (
      typeof redirect === 'string' &&
      redirect.startsWith('/') &&
      !redirect.startsWith('//')
    ) {
      redirectPart = `&redirect=${encodeURIComponent(redirect)}`;
    }

    const link = `${FRONTEND_URL}/apply/verify?email=${encodeURIComponent(
      normEmail
    )}&token=${rawToken}${redirectPart}`;

    const sent = await sendEmail({
      to: normEmail,
      replyTo: await getNotifyEmail(),
      subject: 'Your sign-in link',
      text: `Tap below to carry on where you left off:\n\n${link}\n\nWorks on any device, for the next ${TOKEN_TTL_MIN} minutes. If you didn't ask for this, ignore it.`,
      html: `<p>Tap below to carry on where you left off.</p><p style="margin:24px 0"><a href="${link}" style="background-color:#AE4634;color:#ffffff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block">Continue →</a></p><p style="color:#666;font-size:13px">Works on any device, for the next ${TOKEN_TTL_MIN} minutes. If you didn't ask for this, ignore it.</p><p style="color:#999;font-size:12px">Button not working? Paste this in your browser:<br><a href="${link}" style="color:#999">${link}</a></p>`,
    });

    // The link is a working sign-in until it expires, so it stays out of the
    // log. The one exception is local dev with Mailgun unset, where the log is
    // the only way to get it.
    if (sent?.skipped && process.env.NODE_ENV !== 'production') {
      strapi.log.info(`[apply] (dev) magic link for ${normEmail}: ${link}`);
    } else {
      const outcome = sent?.ok ? 'emailed' : sent?.skipped ? 'not emailed: Mailgun not configured' : 'email failed';
      strapi.log.info(`[apply] sign-in link for ${normEmail} (${outcome})`);
    }

    return { ok: true };
  },

  /**
   * Step 2 of magic-link: validate the token, clear it (single use), stamp
   * lastLoginAt, and mint a 30-day applicant JWT.
   */
  async verify(ctx) {
    const { email, token } = ctx.request.body || {};
    if (!email || !token) return ctx.badRequest('email and token are required');

    const normEmail = String(email).trim().toLowerCase();
    const applicant = await strapi.db
      .query('api::applicant.applicant')
      .findOne({ where: { email: normEmail } });

    if (!applicant || !applicant.magicTokenHash || !applicant.magicTokenExpiresAt) {
      return ctx.unauthorized('Invalid or expired link');
    }
    if (new Date(applicant.magicTokenExpiresAt).getTime() < Date.now()) {
      return ctx.unauthorized('This link has expired. Please request a new one.');
    }
    if (hashToken(token) !== applicant.magicTokenHash) {
      return ctx.unauthorized('Invalid link');
    }

    await strapi.documents('api::applicant.applicant').update({
      documentId: applicant.documentId,
      data: { magicTokenHash: null, magicTokenExpiresAt: null, lastLoginAt: new Date() },
    });

    const jwtToken = jwt.sign(
      { sub: applicant.id, type: 'applicant' },
      process.env.JWT_SECRET,
      { expiresIn: JWT_TTL }
    );

    // httpOnly cookie, not the response body -- an XSS elsewhere on the site
    // can't read this the way it could read a token handed back in JSON and
    // stashed in localStorage. See is-applicant.js for how this gets read
    // back on subsequent requests.
    setSessionCookie(ctx, jwtToken);

    return {
      ok: true,
      applicant: { id: applicant.id, email: applicant.email, name: applicant.name },
    };
  },

  /** Clears the session cookie. Safe to call with no session (no-op). */
  async logout(ctx) {
    clearSessionCookie(ctx);
    return { ok: true };
  },

  /**
   * Current applicant profile + CV-on-file (drives the "no re-upload" UX),
   * plus the CV upload limit status and CV mindmap PDF download link for the
   * profile page. Deliberately excludes isStarCandidate/starCandidateNote/etc
   * -- those are editorial-only fields for reviewers, same reasoning as
   * internalTags never reaching the public job API; an applicant has no
   * legitimate reason to know whether they've been flagged as a star
   * candidate.
   */
  async me(ctx) {
    const { applicant } = ctx.state;
    const full = await strapi.documents('api::applicant.applicant').findOne({
      documentId: applicant.documentId,
      populate: { currentCv: { populate: { file: true } }, cvMindmapPdf: true },
    });

    const cv = full.currentCv;
    const cvLimitStatus = await strapi.service('api::cv-upload.cv-upload').getLimitStatus(full.id);

    return {
      id: full.id,
      email: full.email,
      name: full.name,
      phone: full.phone,
      currentCv: cv
        ? {
            id: cv.id,
            originalName: cv.originalName,
            uploadedAt: cv.uploadedAt,
            url: absoluteMediaUrl(cv.file && cv.file.url),
          }
        : null,
      cvLimitStatus,
      cvMindmapPdf: full.cvMindmapPdf ? { url: absoluteMediaUrl(full.cvMindmapPdf.url) } : null,
    };
  },

  /** Upload or replace the applicant's CV (rate-limit logic in cv-upload svc). */
  async uploadCv(ctx) {
    const { applicant } = ctx.state;
    const files = ctx.request.files || {};
    const file = files.file || files.cv || Object.values(files)[0];
    if (!file) return ctx.badRequest('No file uploaded (expected field "file")');

    const result = await strapi
      .service('api::cv-upload.cv-upload')
      .recordUpload(applicant.id, file);

    return result;
  },
}));
