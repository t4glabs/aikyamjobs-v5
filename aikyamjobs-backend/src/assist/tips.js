'use strict';

/**
 * Picks the "lead with these" and "fix before sending" lines for an auto
 * decision. Same fields, same one-line-per-tip format the reviewers fill in,
 * so the emails and the results page render them unchanged.
 *
 * Fix-before-sending priority, closest to what a reviewer does first:
 *   1. "match/correct": items the applicant ticked that the CV doesn't show
 *   2. required items neither ticked nor shown (for not-a-match)
 *   3. bank tips Jev says apply, strongest first
 *   4. layout facts from the parsed CV
 * At most one line per topic so the three lines don't repeat each other.
 */

const config = require('./config');
const { GROWTH, GROWTH_FROM_FACTS, STRENGTHS } = require('./tip-bank');

/** "I have experience in X" -> "experience in X"; "I am fluent in Y" -> "that you are fluent in Y". */
function claimToPhrase(label) {
  const t = String(label || '').trim().replace(/[.!]+$/, '');
  const lower = t.charAt(0).toLowerCase() + t.slice(1);
  let m;
  if ((m = /^i(?:'ve| have)\s+(.*)$/i.exec(t))) return m[1];
  if ((m = /^i(?:'m| am)\s+(.*)$/i.exec(t))) return `that you are ${m[1]}`;
  if ((m = /^i can\s+(.*)$/i.exec(t))) return `that you can ${m[1]}`;
  if ((m = /^i\s+(.*)$/i.exec(t))) return `that you ${m[1].replace(/^(\w+)s\b/, '$1')}`;
  if ((m = /^my\s+(.*)$/i.exec(t))) return `your ${m[1]}`;
  return lower;
}

/** "I have X" -> "X"; "I am X" -> "someone who is X"; "I can X" -> "someone who can X". */
function requirementPhrase(label) {
  const t = String(label || '').trim().replace(/[.!]+$/, '');
  let m;
  if ((m = /^i(?:'ve| have)\s+(.*)$/i.exec(t))) return m[1];
  if ((m = /^i(?:'m| am)\s+(.*)$/i.exec(t))) return `someone who is ${m[1]}`;
  if ((m = /^i can\s+(.*)$/i.exec(t))) return `someone who can ${m[1]}`;
  if ((m = /^i\s+(\w+)\s+(.*)$/i.exec(t))) return `someone who ${m[1].endsWith('s') ? m[1] : `${m[1]}s`} ${m[2]}`;
  return t.charAt(0).toLowerCase() + t.slice(1);
}

function sentence(text) {
  const t = text.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

function p(answer) {
  return answer && typeof answer.noul === 'number' ? answer.noul : 0;
}

/**
 * Fallback only: used when the Claude tip writer (tipWriter.js) is unavailable.
 * @param {{ outcome: 'approved'|'rejected_with_tips', result: { items: any[], shortlist: number|null },
 *           bankAnswers: Record<string, any>, facts: object }} input
 * @returns {{ leadWithThese: string, fixBeforeSending: string, picked: object }}
 */
function pickTips({ outcome, result, bankAnswers = {}, facts }) {
  // ---------------- strengths
  const strengths = [];
  const strongItems = result.items
    .map((it, i) => ({ ...it, i }))
    .filter((it) => it.autoTick === true && it.kind !== 'declaration' && (it.kind === 'years' || (it.prob ?? 0) >= config.STRENGTH_ITEM_MIN))
    .sort((a, b) => Number(b.required) - Number(a.required) || (b.prob ?? 0) - (a.prob ?? 0));
  for (const it of strongItems.slice(0, 2)) {
    strengths.push({ id: `item_${it.i}`, text: sentence(`Your CV clearly shows ${claimToPhrase(it.label)}`) });
  }
  const bankStrengths = STRENGTHS.map((s) => ({ ...s, prob: p(bankAnswers[`str_${s.id}`]) }))
    .filter((s) => s.prob >= config.STRENGTH_MIN)
    .sort((a, b) => b.prob - a.prob);
  for (const s of bankStrengths) {
    if (strengths.length >= config.MAX_STRENGTHS) break;
    strengths.push({ id: s.id, text: s.text });
  }
  if (!strengths.length && (result.shortlist ?? 0) >= 2) {
    strengths.push({ id: 'fit', text: 'Your experience lines up closely with the work this role involves.' });
  }

  // ---------------- growth areas
  const growth = [];
  const topics = new Set();
  const push = (id, text, topic) => {
    if (growth.length >= config.MAX_GROWTH) return;
    if (topic && topics.has(topic)) return;
    if (topic) topics.add(topic);
    growth.push({ id, text: sentence(text) });
  };

  const unshownClaims = result.items
    .map((it, i) => ({ ...it, i }))
    .filter((it) => it.kind !== 'declaration' && it.applicantTicked && it.autoTick === false)
    .sort((a, b) => Number(b.required) - Number(a.required));
  for (const it of unshownClaims.slice(0, 2)) {
    push(`claim_${it.i}`, `You ticked "${it.label}", but the CV doesn't show it yet. If it's true, add a line saying where and how you did it`, `claim_${it.i}`);
  }

  if (outcome === 'rejected_with_tips') {
    const missingRequired = result.items
      .map((it, i) => ({ ...it, i }))
      .filter((it) => it.required && it.kind !== 'declaration' && !it.applicantTicked && it.autoTick === false);
    for (const it of missingRequired.slice(0, 1)) {
      push(`required_${it.i}`, `This role needs ${requirementPhrase(it.label)}. If you have this, make it easy to spot on the CV`, `required_${it.i}`);
    }
  }

  const bankGrowth = GROWTH.filter((t) => t.when === 'both' || t.when === outcome)
    .map((t) => ({ ...t, prob: p(bankAnswers[`tip_${t.id}`]) }))
    .filter((t) => t.prob >= config.TIP_MIN)
    .sort((a, b) => b.prob - a.prob);
  for (const t of bankGrowth) push(t.id, t.text, t.topic);

  for (const t of GROWTH_FROM_FACTS.filter((x) => !x.lowPriority)) if (t.test(facts || {})) push(t.id, t.text, t.topic);
  for (const t of GROWTH_FROM_FACTS.filter((x) => x.lowPriority)) if (t.test(facts || {})) push(t.id, t.text, t.topic);

  return {
    leadWithThese: strengths.map((s) => s.text).join('\n'),
    fixBeforeSending: growth.map((g) => g.text).join('\n'),
    picked: { strengths: strengths.map((s) => s.id), growth: growth.map((g) => g.id) },
  };
}

module.exports = { pickTips, claimToPhrase, requirementPhrase };
