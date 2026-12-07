'use strict';

/**
 * CV file -> plain text. Pure: takes a Buffer, knows nothing about Strapi.
 *
 *   PDF   unpdf (pdf.js serverless build, no native deps)
 *   DOCX  mammoth
 *   DOC   word-extractor (old binary Word)
 *   images / anything else -> status "unsupported" (no OCR on purpose: a
 *   photo of a CV goes to a person instead of being guessed at)
 *
 * A PDF with no text layer (a scan) comes back as status "empty". Both
 * statuses route the application to a human in Auto Assist.
 */

const PARSE_TIMEOUT_MS = 20000;
const MAX_BYTES = 10 * 1024 * 1024;
const MIN_USEFUL_CHARS = 200;

const KIND_BY_EXT = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.doc': 'doc',
};
const KIND_BY_MIME = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/msword': 'doc',
};

function detectKind({ ext, mime, buffer }) {
  // Trust the bytes over the label: people rename files.
  if (buffer && buffer.length >= 4) {
    const head = buffer.subarray(0, 4).toString('latin1');
    if (head === '%PDF') return 'pdf';
    if (head === 'PK\u0003\u0004') return 'docx';
    if (buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) return 'doc';
  }
  return KIND_BY_MIME[(mime || '').toLowerCase()] || KIND_BY_EXT[(ext || '').toLowerCase()] || null;
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function extractPdf(buffer) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  return { text: text.join('\n\n'), pages: totalPages };
}

async function extractDocx(buffer) {
  const mammoth = require('mammoth');
  const { value } = await mammoth.extractRawText({ buffer });
  return { text: value, pages: null };
}

async function extractDoc(buffer) {
  const WordExtractor = require('word-extractor');
  const doc = await new WordExtractor().extract(buffer);
  return { text: doc.getBody(), pages: null };
}

/** Cleans extraction noise but keeps one item per line, which sectioning relies on. */
function normaliseText(raw) {
  return String(raw || '')
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(/[   \t]/g, ' ')
    .replace(/[​-‍﻿]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[•▪●◦■□➢➤►✓✔❖–]\s*/g, (m) => (m.trim() === '–' ? '– ' : '• '))
    .replace(/(\w)-\n(\w)/g, '$1$2')
    .split('\n')
    .map((l) => l.replace(/ {2,}/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * @returns {Promise<{status: 'ok'|'empty'|'unsupported'|'too_large'|'failed', kind: string|null,
 *   text: string, pages: number|null, chars: number, error?: string}>}
 */
async function extractCvText({ buffer, ext, mime }) {
  const kind = detectKind({ ext, mime, buffer });
  const base = { kind, text: '', pages: null, chars: 0 };

  if (!buffer || !buffer.length) return { ...base, status: 'failed', error: 'empty file' };
  if (buffer.length > MAX_BYTES) return { ...base, status: 'too_large' };
  if (!kind) return { ...base, status: 'unsupported' };

  try {
    const extractor = kind === 'pdf' ? extractPdf : kind === 'docx' ? extractDocx : extractDoc;
    const { text, pages } = await withTimeout(extractor(buffer), PARSE_TIMEOUT_MS, `${kind} parse`);
    const clean = normaliseText(text);
    const status = clean.replace(/\s/g, '').length < MIN_USEFUL_CHARS ? 'empty' : 'ok';
    return { ...base, status, text: clean, pages, chars: clean.length };
  } catch (err) {
    return { ...base, status: 'failed', error: String(err && err.message ? err.message : err).slice(0, 300) };
  }
}

module.exports = { extractCvText, normaliseText, detectKind, MIN_USEFUL_CHARS };
