'use strict';

/**
 * CV text -> structured profile: sections, roles with dates, years of
 * experience, skills found, and a few layout facts used for tips. Pure,
 * deterministic, no network.
 *
 * Years are worked out here, in code, on purpose: Jev's own docs say it is
 * weak at dates, durations and arithmetic. Jev only ever answers "is this
 * role relevant to X?"; the adding-up happens in relevantYears() below.
 */

const SECTION_HEADINGS = {
  summary: [
    'summary', 'profile', 'professional summary', 'profile summary', 'career summary', 'about me', 'about',
    'objective', 'career objective', 'personal statement', 'introduction', 'overview',
  ],
  experience: [
    'experience', 'work experience', 'professional experience', 'employment', 'employment history', 'work history',
    'career history', 'relevant experience', 'field experience', 'professional background', 'internships',
    'internship', 'internship experience', 'fellowship', 'fellowships', 'work', 'experience summary',
    'professional journey', 'positions held', 'organisational experience', 'organizational experience',
  ],
  education: [
    'education', 'academic qualifications', 'academic qualification', 'qualifications', 'academic background',
    'educational qualifications', 'educational qualification', 'academics', 'education and training',
  ],
  skills: [
    'skills', 'key skills', 'core skills', 'technical skills', 'competencies', 'core competencies',
    'areas of expertise', 'expertise', 'skill set', 'skillset', 'tools', 'software skills', 'it skills',
    'computer skills', 'soft skills', 'strengths',
  ],
  projects: [
    'projects', 'key projects', 'research', 'research experience', 'publications', 'field projects',
    'research and publications', 'projects undertaken', 'academic projects', 'dissertation',
  ],
  volunteering: [
    'volunteering', 'volunteer experience', 'volunteer work', 'community service', 'extracurricular',
    'extra curricular', 'extra-curricular activities', 'extracurricular activities', 'leadership',
    'positions of responsibility', 'social work', 'community involvement',
  ],
  certifications: [
    'certifications', 'certification', 'certificates', 'trainings', 'training', 'courses', 'workshops',
    'trainings attended', 'workshops attended', 'professional development', 'online courses',
  ],
  achievements: ['achievements', 'awards', 'honours', 'honors', 'accomplishments', 'awards and achievements', 'recognition'],
  languages: ['languages', 'languages known', 'language proficiency', 'linguistic proficiency'],
  personal: [
    'personal details', 'personal information', 'personal profile', 'personal data', 'declaration', 'references',
    'hobbies', 'interests', 'hobbies and interests', 'contact', 'contact details', 'contact information',
  ],
};

const HEADING_LOOKUP = new Map();
for (const [key, names] of Object.entries(SECTION_HEADINGS)) {
  for (const n of names) HEADING_LOOKUP.set(n, key);
}

function headingKey(line) {
  const clean = line
    .toLowerCase()
    .replace(/^[•\-–*\d.)\s]+/, '')
    .replace(/[:|•\-–_=]+$/g, '')
    .replace(/&/g, 'and')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || clean.length > 45 || clean.split(' ').length > 5) return null;
  return HEADING_LOOKUP.get(clean) || null;
}

// ------------------------------------------------------------------ dates

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const YEAR_RE = "((?:19|20)\\d{2}|'\\d{2})";
const POINT_RE = `(?:${MONTH_RE}[\\s.,'-]*${YEAR_RE}|(\\d{1,2})[/.-]${YEAR_RE}|${YEAR_RE})`;
const OPEN_END_RE = '(present|current|currently|now|till date|to date|ongoing|today|continuing)';
const RANGE_RE = new RegExp(`${POINT_RE}\\s*(?:-|–|—|to|till|until)\\s*(?:${POINT_RE}|${OPEN_END_RE})`, 'i');

function toYear(y) {
  if (!y) return null;
  if (y.startsWith("'")) {
    const n = Number(y.slice(1));
    return n > 50 ? 1900 + n : 2000 + n;
  }
  return Number(y);
}

/** Parses one end of a range from the regex groups at `offset` (month-name, year, mm, year, year). */
function pointFrom(groups, offset, isEnd) {
  const [monthName, y1, mm, y2, y3] = groups.slice(offset, offset + 5);
  if (monthName && y1) return { y: toYear(y1), m: MONTHS[monthName.toLowerCase().slice(0, 3)] ?? 0 };
  if (mm && y2) {
    const m = Number(mm) - 1;
    return { y: toYear(y2), m: m >= 0 && m < 12 ? m : 0 };
  }
  if (y3) return { y: toYear(y3), m: isEnd ? 11 : 0 };
  return null;
}

function parseRange(line, now) {
  const match = RANGE_RE.exec(line);
  if (!match) return null;
  const groups = Array.from(match).slice(1);
  const start = pointFrom(groups, 0, false);
  const openEnd = groups[10];
  const end = openEnd ? { y: now.getUTCFullYear(), m: now.getUTCMonth() } : pointFrom(groups, 5, true);
  if (!start || !end) return null;
  const startIdx = start.y * 12 + start.m;
  const endIdx = end.y * 12 + end.m;
  const nowIdx = now.getUTCFullYear() * 12 + now.getUTCMonth();
  if (endIdx < startIdx || start.y < 1960 || endIdx > nowIdx + 1) return null;
  return { start: startIdx, end: endIdx + 1, text: match[0], current: !!openEnd };
}

function mergeYears(intervals) {
  const sorted = intervals.filter(Boolean).map((i) => [i.start, i.end]).sort((a, b) => a[0] - b[0]);
  let months = 0;
  let cur = null;
  for (const [s, e] of sorted) {
    if (!cur) cur = [s, e];
    else if (s <= cur[1]) cur[1] = Math.max(cur[1], e);
    else {
      months += cur[1] - cur[0];
      cur = [s, e];
    }
  }
  if (cur) months += cur[1] - cur[0];
  return Math.round((months / 12) * 10) / 10;
}

// ------------------------------------------------------------------ sections + roles

const ROLE_SECTIONS = new Set(['experience', 'volunteering', 'projects']);

function splitSections(text) {
  const lines = text.split('\n');
  const sections = { header: [] };
  const order = ['header'];
  let current = 'header';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      (sections[current] = sections[current] || []).push('');
      continue;
    }
    const key = headingKey(line);
    if (key) {
      current = key;
      if (!sections[current]) {
        sections[current] = [];
        order.push(current);
      }
      continue;
    }
    (sections[current] = sections[current] || []).push(line);
  }
  const out = {};
  for (const k of order) {
    const body = sections[k].join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (body) out[k] = body;
  }
  return out;
}

/**
 * Each line carrying a date range opens a new role. The heading is that line
 * without the dates, or the line above it when the dates sit on their own
 * line (a common layout).
 */
function extractRoles(sectionText, sectionKey, now) {
  const lines = sectionText.split('\n');
  const roles = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const range = parseRange(line, now);
    if (range) {
      if (current) roles.push(current);
      let heading = line.replace(range.text, '').replace(/[|,()\-–—:\s]+$/g, '').replace(/^[|,()\-–—:\s]+/g, '').trim();
      if (heading.length < 3) {
        // Dates on their own line: the title is the previous non-empty line
        // (Word files put blank lines between paragraphs). If that line was
        // already filed under the previous role, take it back.
        let j = i - 1;
        while (j >= 0 && !lines[j].trim()) j--;
        heading = j >= 0 ? lines[j].trim() : '';
        if (current && current.body.length && current.body[current.body.length - 1] === heading) current.body.pop();
      }
      current = { section: sectionKey, heading: heading.slice(0, 160), dates: range.text, range, body: [] };
    } else if (current) {
      current.body.push(line);
    }
  }
  if (current) roles.push(current);
  return roles.map((r) => ({
    section: r.section,
    heading: r.heading,
    dates: r.dates,
    current: r.range.current,
    years: Math.round(((r.range.end - r.range.start) / 12) * 10) / 10,
    range: { start: r.range.start, end: r.range.end },
    text: r.body.join('\n').slice(0, 1500),
  }));
}

// ------------------------------------------------------------------ skills + facts

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Which of our own job-skill terms appear in the CV (word-boundary match). */
function findSkills(text, vocabulary) {
  if (!vocabulary || !vocabulary.length) return [];
  const lower = text.toLowerCase();
  const found = [];
  for (const term of vocabulary) {
    const t = String(term || '').trim();
    if (t.length < 3 || t.length > 60) continue;
    const re = new RegExp(`(^|[^a-z0-9])${escapeRe(t.toLowerCase())}([^a-z0-9]|$)`);
    if (re.test(lower)) found.push(t);
  }
  return [...new Set(found)].slice(0, 40);
}

const PERSONAL_LINE_RE =
  /\b(date of birth|d\.?\s?o\.?\s?b|gender|sex\s*:|marital status|religion|caste|nationality|father'?s name|mother'?s name|husband'?s name|spouse|passport (no|number)|aadhaa?r|pan (card|no|number)|blood group)\b/i;
const QUANT_RE = /(\d[\d,.]*\s*(%|percent|lakh|lakhs|crore|crores|k\b|\+)|₹|rs\.?\s*\d|\b\d{2,}[\d,]*\s+(people|participants|students|schools|villages|women|children|farmers|households|families|beneficiaries|youth|teachers|communities|districts|members|volunteers|events|sessions|trainings|workshops)\b)/i;

/**
 * @param {string} text normalised CV text (see extract.js)
 * @param {{ now?: Date, vocabulary?: string[], pages?: number|null }} opts
 */
function buildProfile(text, { now = new Date(), vocabulary = [], pages = null } = {}) {
  const sections = splitSections(text);
  const roles = [];
  for (const key of Object.keys(sections)) {
    if (ROLE_SECTIONS.has(key)) roles.push(...extractRoles(sections[key], key, now));
  }
  // CVs without recognisable headings still often list dated roles: fall back
  // to everything except sections whose dates aren't jobs (degrees, courses).
  if (!roles.length) {
    const NOT_WORK = new Set(['education', 'certifications', 'languages', 'skills', 'personal', 'achievements']);
    const rest = Object.entries(sections)
      .filter(([k]) => !NOT_WORK.has(k))
      .map(([, v]) => v)
      .join('\n');
    roles.push(...extractRoles(rest, 'experience', now));
  }

  const workRoles = roles.filter((r) => r.section === 'experience');
  const allLines = text.split('\n').filter(Boolean);
  const experienceLines = (sections.experience || '').split('\n').filter(Boolean);
  const words = text.split(/\s+/).filter(Boolean).length;

  return {
    sections,
    roles: roles.slice(0, 15),
    totalExperienceYears: mergeYears(workRoles.map((r) => r.range)),
    totalYearsInclVolunteering: mergeYears(roles.map((r) => r.range)),
    skills: findSkills(text, vocabulary),
    facts: {
      words,
      pages,
      lines: allLines.length,
      sectionsFound: Object.keys(sections).filter((k) => k !== 'header'),
      hasSummary: !!sections.summary,
      hasEducation: !!sections.education,
      rolesFound: roles.length,
      // An experience section exists but no dated role could be read from it.
      experienceWithoutDates: !!sections.experience && workRoles.length === 0,
      quantifiedLines: experienceLines.filter((l) => QUANT_RE.test(l)).length,
      hasPersonalDetails: allLines.some((l) => PERSONAL_LINE_RE.test(l)),
      hasLinks: /(https?:\/\/|linkedin\.com|github\.com|behance\.net|medium\.com)/i.test(text),
      longParagraphs: allLines.filter((l) => l.length > 350).length,
    },
  };
}

/** Years covered by the given roles, overlaps counted once. */
function relevantYears(roles) {
  return mergeYears(roles.map((r) => r.range));
}

module.exports = { buildProfile, splitSections, extractRoles, parseRange, mergeYears, relevantYears, headingKey, PERSONAL_LINE_RE };
