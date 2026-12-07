'use strict';

/**
 * Pre-written lines for Auto Assist's "lead with these" (strengths) and "fix
 * before sending" (growth areas). Jev cannot write text, so it only judges
 * whether each line applies to a CV (the `question`, a yes/no); code picks
 * the top few. Wording follows the team's own review voice: warm, direct, no
 * em dashes. Refined from the recurring lines in the team's real past reviews
 * (scripts/assist-history-report.js lists them).
 *
 * `question` is asked against the redacted CV state built in questions.js,
 * so it can refer to `cv`, `cv.experience`, `cv.education` and `role`.
 * `when`: 'approved' | 'rejected_with_tips' | 'both'.
 */

const GROWTH = [
  {
    id: 'years_upfront',
    text: 'Add your total years of social-impact experience in one line at the top, so it is the first thing a reader sees.',
    question: 'Does `cv` lack a clear statement near the top saying how many years of relevant experience the person has?',
    when: 'both',
    topic: 'summary',
  },
  {
    id: 'summary',
    text: 'Open with a two or three line summary of who you are and the kind of work you want to do next.',
    question: 'Does `cv` lack a short summary or profile paragraph near the top?',
    when: 'both',
    topic: 'summary',
  },
  {
    id: 'quantify',
    text: 'Put numbers on your work: how many people, schools, villages or rupees it reached, and what changed because of it.',
    question: 'Does `cv` describe the person\'s work mostly as duties, with few or no numbers or measurable results (people reached, budgets, outcomes)?',
    when: 'both',
    topic: 'impact',
  },
  {
    id: 'relevant_first',
    text: 'Move the experience closest to this role to the top, so it is not buried under less related work.',
    question: 'In `cv`, is the experience most relevant to `role` placed below less relevant material, or hard to find?',
    when: 'both',
    topic: 'tailoring',
  },
  {
    id: 'sector_language',
    text: 'Name the communities, programmes and outcomes you worked on, rather than describing the work in general terms.',
    question: 'Does `cv` describe the work in generic terms without naming the communities, programmes, places or social outcomes involved?',
    when: 'both',
    topic: 'impact',
  },
  {
    id: 'field_work',
    text: 'If you have done field or community-level work, give it its own lines; organisations in this sector value it.',
    question: 'Does `cv` mention field or community-level work only in passing, without describing what the person actually did there?',
    when: 'both',
    topic: 'tailoring',
  },
  {
    id: 'skills_backed',
    text: 'Back up your skills list with one or two examples from your roles that show each skill in use.',
    question: 'Does `cv` list skills that are not shown being used anywhere in the experience it describes?',
    when: 'both',
    topic: 'evidence',
  },
  {
    id: 'bullets',
    text: 'Break long paragraphs into short bullet points that start with what you did, so the CV is quick to scan.',
    question: 'Is the experience in `cv` written mostly as long paragraphs rather than short points?',
    when: 'both',
    topic: 'format',
  },
  {
    id: 'no_relevant_experience',
    text: 'Nothing on the page shows experience close to this role yet. If you have it, from work, volunteering or study, add it with dates and what you did.',
    question: 'Does `cv` show no experience at all that is close to the work described in `role`?',
    when: 'rejected_with_tips',
    topic: 'evidence',
  },
];

// Checked in code from the parsed CV, no Jev question needed.
const GROWTH_FROM_FACTS = [
  {
    id: 'personal_details',
    text: 'Remove personal details like date of birth, marital status and father\'s name. They are not needed and take up space.',
    test: (facts) => facts.hasPersonalDetails,
    topic: 'format',
  },
  {
    id: 'dates',
    text: 'Add the months and years for each role so a reader can follow your journey.',
    test: (facts) => facts.experienceWithoutDates,
    topic: 'format',
  },
  {
    id: 'length',
    text: 'Keep the CV to two pages and cut anything that does not help with this role.',
    test: (facts) => (facts.pages && facts.pages > 3) || facts.words > 1400,
    topic: 'format',
  },
  {
    id: 'links',
    text: 'Add a link to your LinkedIn profile or a work sample if you have one.',
    test: (facts) => !facts.hasLinks,
    topic: 'extras',
    lowPriority: true,
  },
];

const STRENGTHS = [
  {
    id: 'field_experience',
    text: 'Your hands-on field and community experience comes through strongly.',
    question: 'Does `cv` show substantial hands-on field or community-level work?',
  },
  {
    id: 'measurable_results',
    text: 'You show real results, with numbers, not just a list of duties.',
    question: 'Does `cv` give specific numbers or outcomes for what the person achieved in their roles?',
  },
  {
    id: 'sustained_commitment',
    text: 'Your commitment to the sector shows across several roles over the years.',
    question: 'Does `cv` show sustained work in the social impact or development sector across several roles or years?',
  },
  {
    id: 'relevant_education',
    text: 'Your education lines up well with this role.',
    question: 'Is the education in `cv` directly relevant to the work described in `role`?',
  },
  {
    id: 'clear_structure',
    text: 'The CV is clear and easy to follow, with each role and what you did laid out well.',
    question: 'Is `cv` clearly organised, with distinct roles, dates and short descriptions of what the person did?',
  },
];

module.exports = { GROWTH, GROWTH_FROM_FACTS, STRENGTHS };
