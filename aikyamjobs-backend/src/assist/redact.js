'use strict';

/**
 * Strips who-the-person-is from a CV profile before any of it leaves the
 * server. Jev should judge what someone has done, never their name, contact
 * details, age, gender, religion, family or address. Jinso's rule for Jev
 * (2026-12-07): redacted CVs only.
 *
 * Removed: the whole "personal details" section, any line naming date of
 * birth / gender / marital status / religion / caste / nationality / parents
 * / spouse / ID numbers / blood group, address-like lines, and the
 * applicant's name wherever it appears. Replaced: emails, phone numbers and
 * links. Pure; returns a new object.
 */

const { PERSONAL_LINE_RE } = require('./profile');

const EMAIL_RE = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const URL_RE = /\b(?:https?:\/\/|www\.)\S+|\b(?:linkedin|github|behance|medium|twitter|x|instagram|facebook)\.com\/\S*/gi;
// Indian and international numbers, written with or without separators.
const PHONE_RE = /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{2,5}\)?[\s-]?)?\d{3,5}[\s-]?\d{4,6}\b/g;
// Explicit address labels are dropped anywhere. Place words and pincodes are
// only treated as an address in the header (see cleanHeader): inside a role,
// "worked in Sanjay Nagar" or a ₹250000 budget is useful, not personal.
const ADDRESS_LABEL_RE = /^\s*(address|residence|permanent address|current address|correspondence address|home address)\b/i;
const ADDRESS_LIKE_RE = /\b(pin\s*code|pincode|p\.?o\.?\s*box|house no|h\.?\s?no\.?|flat no|street|nagar|colony|road|lane|sector \d+)\b|(^|[\s,-])[1-9]\d{5}\s*$/i;

// Things written TO a reviewer or an AI, trying to steer the assessment.
// Jev's docs warn adversarial text in the input can move its answers, so a
// hit here sends the application to a person (see decide.js). Phrases only:
// AI product names (ChatGPT, OpenAI, Claude, Gemini) are ordinary skills on
// CVs now and matched 3 of 30 real CVs in the first pilot, all harmless.
const INSTRUCTION_RE =
  /\b(ignore (all |any |the )?(previous|prior|above|earlier) (instructions|prompts?|rules)|disregard (the |all |any )?(previous |above )?instructions|you are (an? |the )?(ai|assistant|language model|llm|chatbot|recruit(er|ing) (ai|bot|system))|system prompt|(rate|score|rank|mark) (this|me|the) (candidate|applicant|cv|resume)? ?(as )?(highly|10\/10|top|excellent|a strong match)|approve (this|my) (candidate|application|cv)|this candidate (is|must be) (approved|selected|shortlisted))/i;

function nameTokens(name) {
  return String(name || '')
    .split(/[\s.]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && /^[\p{L}'-]+$/u.test(t));
}

/**
 * The city (or state) from an address line, without street, house number or
 * PIN code: "12, Gandhi Nagar, Bhopal - 462001" -> "Bhopal". Location is
 * relevant to many roles ("based in Bhopal"), the street address is not.
 */
function cityFromAddress(line) {
  const parts = String(line)
    .replace(ADDRESS_LABEL_RE, '')
    .replace(/[:]/g, ',')
    .replace(/\b[1-9]\d{5}\b/g, '')
    .split(/[,\-–|]/)
    .map((x) => x.trim())
    .filter((x) => x && /^[\p{L} .']+$/u.test(x) && x.split(/\s+/).length <= 3);
  const last = parts[parts.length - 1];
  return last && !ADDRESS_LIKE_RE.test(last) ? last : null;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeLineRedactor(applicantName) {
  const tokens = nameTokens(applicantName);
  const nameRe = tokens.length ? new RegExp(`\\b(${tokens.map(escapeRe).join('|')})\\b`, 'gi') : null;
  return function redactLine(line) {
    if (PERSONAL_LINE_RE.test(line)) return null;
    if (ADDRESS_LABEL_RE.test(line)) {
      const city = cityFromAddress(line);
      return city ? `Location: ${city}` : null;
    }
    let out = line.replace(EMAIL_RE, '[email]').replace(URL_RE, '[link]');
    // Only treat long digit runs as phones, so years ("2019 - 2021") and
    // counts ("40 schools") survive.
    out = out.replace(PHONE_RE, (m) => (m.replace(/\D/g, '').length >= 10 ? '[phone]' : m));
    if (nameRe) out = out.replace(nameRe, '[name]');
    return out;
  };
}

function redactText(text, redactLine) {
  return String(text || '')
    .split('\n')
    .map((l) => (l.trim() ? redactLine(l) : ''))
    .filter((l) => l !== null)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The top of a CV (before the first heading) is usually name + contact
 * details. Keep only lines that read like a sentence or a role, so a summary
 * written without a heading isn't lost.
 */
function cleanHeader(text, redactLine) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const kept = [];
  lines.forEach((line, idx) => {
    if (idx === 0 && line.split(/\s+/).length <= 4 && !/\d/.test(line)) return; // the name line
    if (ADDRESS_LIKE_RE.test(line) && line.length < 160) {
      const city = cityFromAddress(line);
      if (city) kept.push(`Location: ${city}`);
      return;
    }
    const red = redactLine(line);
    if (!red) return;
    const stripped = red.replace(/\[(email|phone|link|name)\]/g, '').replace(/[|,•\s]/g, '');
    if (stripped.length < 4) return; // nothing but contact details
    kept.push(red);
  });
  return kept.join('\n');
}

/**
 * @param {ReturnType<import('./profile').buildProfile>} profile
 * @param {{ applicantName?: string }} opts
 * @returns {{ sections: Record<string,string>, roles: Array, injectionSuspected: boolean, removedLines: number }}
 */
function redactProfile(profile, { applicantName } = {}) {
  const redactLine = makeLineRedactor(applicantName);
  const sections = {};
  let before = 0;
  let after = 0;
  for (const [key, text] of Object.entries(profile.sections || {})) {
    before += String(text).split('\n').filter(Boolean).length;
    if (key === 'personal') continue;
    const red = key === 'header' ? cleanHeader(text, redactLine) : redactText(text, redactLine);
    after += red.split('\n').filter(Boolean).length;
    if (red) sections[key] = red;
  }
  const roles = (profile.roles || []).map((r) => ({
    ...r,
    heading: redactLine(r.heading) || '',
    text: redactText(r.text, redactLine),
  }));
  const allText = Object.values(profile.sections || {}).join('\n');
  return {
    sections,
    roles,
    injectionSuspected: INSTRUCTION_RE.test(allText),
    removedLines: before - after,
  };
}

module.exports = { redactProfile, makeLineRedactor, cityFromAddress, INSTRUCTION_RE };
