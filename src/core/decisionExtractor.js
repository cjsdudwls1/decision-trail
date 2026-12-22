/**
 * Decision Trail — deterministic decision extraction engine.
 *
 * No LLM is called here (and no Forge LLM dependency exists anywhere in the
 * app). Every candidate comes from an explicit, inspectable heuristic so the
 * same input always produces the same trail, with a score breakdown the UI can
 * show to the user.
 *
 * Scoring (see README "Extraction rules" and skills/explain-decision/references):
 *   marker language  : +2   (English and Korean decision markers)
 *   decision label   : +3   (source labelled adr / decision / decision-log)
 *   recency          : 0..2 (linear decay over 12 months)
 *   connection       : +3 direct link / +2 same component / +1 keyword match
 *   author role      : +1   (author is a known team lead, when supplied by TWG)
 *   explicit record  : +4   ([decision] comment or record-decision tool call)
 *   Jira history     : +1   (resolution field set in the changelog)
 */

import { collapseWhitespace, truncate } from './text.js';

export const SCORE = Object.freeze({
  MARKER: 2,
  HISTORY_EVENT: 1,
  STRUCTURED: 4,
  LABEL: 3,
  RECENCY_MAX: 2,
  DIRECT_LINK: 3,
  SAME_COMPONENT: 2,
  KEYWORD_MATCH: 1,
  AUTHOR_ROLE: 1
});

export const MARKER_DEFINITIONS = Object.freeze([
  { id: 'decided', label: 'decided', regex: /\bdecided\b/i },
  { id: 'we-chose', label: 'we chose', regex: /\bwe\s+chose\b/i },
  { id: 'going-with', label: 'going with', regex: /\bgoing\s+with\b/i },
  { id: 'agreed-to', label: 'agreed to', regex: /\bagreed\s+to\b/i },
  { id: 'rejected', label: 'rejected', regex: /\brejected\b/i },
  { id: 'trade-off', label: 'trade-off', regex: /\btrade[\s-]?offs?\b/i },
  { id: 'we-will', label: 'we will', regex: /\bwe\s+will\b/i },
  { id: 'instead-of', label: 'instead of', regex: /\binstead\s+of\b/i },
  { id: 'adr', label: 'ADR-', regex: /\bADR[-\s]?\d+\b/i },
  { id: 'decision-colon', label: 'decision:', regex: /\bdecision\s*:/i },
  { id: 'ko-decision', label: '결정', regex: /결정/ },
  { id: 'ko-adopt', label: '채택', regex: /채택/ },
  { id: 'ko-hold', label: '보류', regex: /보류/ },
  { id: 'ko-instead', label: '대신', regex: /대신/ }
]);

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'into', 'over', 'our', 'are',
  'was', 'were', 'has', 'have', 'had', 'will', 'not', 'but', 'its', 'their', 'they',
  'them', 'than', 'then', 'when', 'what', 'which', 'who', 'how', 'why', 'all', 'any',
  'can', 'per', 'via', 'use', 'using', 'new', 'old', 'issue', 'jira', 'page', 'one',
  'two', 'more', 'less', 'been', 'being', 'also', 'only', 'should', 'would', 'could',
  'about', 'after', 'before', 'between', 'because', 'while', 'where', 'there', 'here'
]);

const DECISION_LABEL_PATTERN = /^(adr|decision)([-_].*)?$/i;
const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-\d+$/;

/** @param {number} value */
export function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/**
 * @param {unknown} input
 * @returns {Date}
 */
export function toDate(input) {
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? new Date(NaN) : input;
  if (typeof input === 'number') return new Date(input);
  if (typeof input === 'string' && input.trim()) return new Date(input);
  return new Date(NaN);
}

/**
 * @param {unknown} input
 * @returns {string|null}
 */
export function normalizeIsoDate(input) {
  const date = toDate(input);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function dateMs(value) {
  const date = toDate(value);
  return Number.isNaN(date.getTime()) ? Number.POSITIVE_INFINITY : date.getTime();
}

function compareDatesAsc(a, b) {
  const am = dateMs(a);
  const bm = dateMs(b);
  if (am === bm) return 0;
  return am < bm ? -1 : 1;
}

/**
 * Split a document into sentences with offsets into the original text.
 * Lines are kept as hard boundaries (bullets, headings, list items).
 *
 * @param {string} text
 * @returns {Array<{text: string, start: number, end: number}>}
 */
export function splitSentencesWithPositions(text) {
  const source = String(text ?? '');
  const results = [];
  let lineStart = 0;

  while (lineStart <= source.length) {
    let lineEnd = source.indexOf('\n', lineStart);
    if (lineEnd === -1) lineEnd = source.length;
    const line = source.slice(lineStart, lineEnd);

    // Ignore Markdown structural prefixes when matching, but keep real offsets.
    const prefixMatch = line.match(/^(\s*(?:[-*+•>]+|\d+[.)]|#{1,6})\s+)/);
    const prefixLength = prefixMatch ? prefixMatch[0].length : 0;
    const content = line.slice(prefixLength);

    let cursor = 0;
    for (const part of content.split(/(?<=[.!?。！？])\s+/)) {
      const indexInContent = content.indexOf(part, cursor);
      if (indexInContent === -1) continue;
      cursor = indexInContent + part.length;
      const trimmed = part.trim();
      if (!trimmed) continue;
      const leading = part.length - part.trimStart().length;
      const start = lineStart + prefixLength + indexInContent + leading;
      results.push({ text: trimmed, start, end: start + trimmed.length });
    }

    if (lineEnd === source.length) break;
    lineStart = lineEnd + 1;
  }

  return results;
}

/**
 * @param {string} text
 * @returns {string[]}
 */
export function splitSentences(text) {
  return splitSentencesWithPositions(text).map((s) => s.text);
}

/**
 * Find all decision markers in a sentence, ordered by position.
 * @param {string} sentence
 * @returns {Array<{id: string, label: string, index: number, length: number}>}
 */
export function findMarkers(sentence) {
  const sentenceText = String(sentence ?? '');
  const found = [];
  for (const def of MARKER_DEFINITIONS) {
    const match = def.regex.exec(sentenceText);
    if (match && match[0]) {
      found.push({ id: def.id, label: def.label, index: match.index, length: match[0].length });
    }
  }
  return found.sort((a, b) => a.index - b.index || b.length - a.length);
}

/**
 * Extract the evidence snippet: up to `radius` characters on each side of the
 * marker. A cut that lands inside a word moves inward to the nearest word
 * boundary, so the snippet never starts or ends with part of a word.
 * @param {string} text
 * @param {number} markerIndex
 * @param {number} markerLength
 * @param {number} [radius]
 * @returns {string}
 */
export function buildRationaleSnippet(text, markerIndex, markerLength, radius = 120) {
  const source = String(text ?? '');
  if (!source) return '';
  const markerEnd = Math.min(source.length, markerIndex + markerLength);
  let start = Math.max(0, markerIndex - radius);
  let end = Math.min(source.length, markerEnd + radius);
  if (start > 0 && /\S/.test(source[start - 1])) {
    const offset = source.slice(start, markerIndex).search(/\s/);
    if (offset !== -1) start += offset;
  }
  if (end < source.length && /\S/.test(source[end])) {
    const offset = source.slice(markerEnd, end).search(/\s\S*$/);
    if (offset !== -1) end = markerEnd + offset;
  }
  const snippet = collapseWhitespace(source.slice(start, end));
  return `${start > 0 ? '…' : ''}${snippet}${end < source.length ? '…' : ''}`;
}

/**
 * @param {string} sentence
 * @returns {string}
 */
export function normalizeDecisionText(sentence) {
  let value = String(sentence ?? '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^[\s\-*+•>#]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Drop a leading field label such as "Decision:" or "결정:" so the same
  // decision reads identically across an ADR page and a meeting note.
  value = value.replace(/^(?:decision|결정)\s*[:：\-–—]\s*/i, '');
  value = value.replace(/^["“](.*)["”]$/, '$1');
  return truncate(value, 240);
}

/**
 * @param {string[]} labels
 * @returns {boolean}
 */
export function hasDecisionLabel(labels) {
  return (labels ?? []).some((label) => DECISION_LABEL_PATTERN.test(String(label ?? '').trim()));
}

/**
 * Linear decay over 12 months: 2.0 today, 1.0 at ~6 months, 0 at 12 months.
 * @param {unknown} dateInput
 * @param {unknown} nowInput
 * @returns {number}
 */
export function computeRecencyScore(dateInput, nowInput) {
  const date = toDate(dateInput);
  const now = toDate(nowInput);
  if (Number.isNaN(date.getTime()) || Number.isNaN(now.getTime())) return 0;
  const ageDays = Math.max(0, (now.getTime() - date.getTime()) / 86_400_000);
  const score = SCORE.RECENCY_MAX * (1 - ageDays / 365);
  return round2(Math.min(SCORE.RECENCY_MAX, Math.max(0, score)));
}

/**
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  const tokens = String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9\uac00-\ud7a3]+/u)
    .filter((token) => {
      if (!token) return false;
      if (STOP_WORDS.has(token)) return false;
      const hasKorean = /[\uac00-\ud7a3]/.test(token);
      return hasKorean ? token.length >= 2 : token.length >= 3;
    });
  return tokens;
}

function unique(values) {
  return [...new Set(values)];
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeUrlKey(value) {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value.trim());
    url.hash = '';
    return `${url.origin}${url.pathname}`.replace(/\/$/, '').toLowerCase();
  } catch {
    return String(value).trim().replace(/\/$/, '').toLowerCase();
  }
}

/**
 * @param {{accountId?: string, displayName?: string, name?: string}|null|undefined} user
 */
export function normalizeUser(user) {
  if (!user) return null;
  const displayName = user.displayName ?? user.name ?? user.publicName ?? null;
  const accountId = user.accountId ?? null;
  if (!displayName && !accountId) return null;
  return { accountId, displayName: displayName ?? 'Unknown user' };
}

/**
 * Build the issue context used for connection scoring.
 * @param {object} issue Jira REST issue
 */
export function buildIssueContext(issue) {
  const fields = issue?.fields ?? {};
  const labels = (fields.labels ?? []).map((label) => String(label));
  const components = (fields.components ?? [])
    .map((component) => (typeof component === 'string' ? component : component?.name))
    .filter(Boolean);
  const linkedIssueKeys = [];
  for (const link of fields.issuelinks ?? []) {
    const key = link?.outwardIssue?.key ?? link?.inwardIssue?.key;
    if (key) linkedIssueKeys.push(key);
  }
  const keywords = unique(
    tokenize([fields.summary ?? '', ...labels, ...components].join(' '))
  ).slice(0, 12);

  return {
    issueKey: issue?.key ?? '',
    summary: fields.summary ?? '',
    labels,
    components,
    linkedIssueKeys: unique(linkedIssueKeys),
    linkedUrls: [],
    keywords
  };
}

/**
 * Classify how a source document connects to the issue being viewed.
 * @param {{doc: object, issueContext: object, text?: string}} params
 * @returns {{score: number, kind: 'direct-link'|'same-component'|'keyword'|'none', reason: string}}
 */
export function computeConnection({ doc, issueContext, text }) {
  const sourceText = String(text ?? doc?.text ?? '');
  const issueKey = issueContext?.issueKey ?? '';

  if (issueKey && doc?.issueKey === issueKey) {
    return { score: SCORE.DIRECT_LINK, kind: 'direct-link', reason: `Written directly on ${issueKey}` };
  }

  if (issueKey && (doc?.linkedIssueKeys ?? []).includes(issueKey)) {
    return { score: SCORE.DIRECT_LINK, kind: 'direct-link', reason: `Linked to ${issueKey}` };
  }

  if (doc?.url) {
    const normalisedDocUrl = normalizeUrlKey(doc.url);
    const issueLinks = (issueContext?.linkedUrls ?? []).map(normalizeUrlKey);
    if (normalisedDocUrl && issueLinks.includes(normalisedDocUrl)) {
      return { score: SCORE.DIRECT_LINK, kind: 'direct-link', reason: `The issue links to this source` };
    }
  }

  if (issueKey && new RegExp(`\\b${escapeRegExp(issueKey)}\\b`).test(sourceText)) {
    return { score: SCORE.DIRECT_LINK, kind: 'direct-link', reason: `Mentions ${issueKey}` };
  }

  const issueComponents = (issueContext?.components ?? []).map((c) => String(c).toLowerCase());
  const docComponents = (doc?.components ?? []).map((c) => String(c).toLowerCase());
  const sharedComponent = docComponents.find((component) => component && issueComponents.includes(component));
  if (sharedComponent) {
    return { score: SCORE.SAME_COMPONENT, kind: 'same-component', reason: `Same component: ${sharedComponent}` };
  }

  const issueKeywords = issueContext?.keywords ?? [];
  const docKeywords = unique(tokenize([doc?.title ?? '', ...(doc?.labels ?? []), ...(doc?.keywords ?? [])].join(' ')));
  const sharedKeywords = docKeywords.filter((keyword) => issueKeywords.includes(keyword));
  if (sharedKeywords.length > 0) {
    return {
      score: SCORE.KEYWORD_MATCH,
      kind: 'keyword',
      reason: `Shares keywords: ${sharedKeywords.slice(0, 3).join(', ')}`
    };
  }

  return { score: 0, kind: 'none', reason: 'No direct link, shared component, or keyword overlap' };
}

function describeRecencyAge(dateInput, nowInput) {
  const date = toDate(dateInput);
  const now = toDate(nowInput);
  if (Number.isNaN(date.getTime()) || Number.isNaN(now.getTime())) return 'unknown date';
  const ageDays = Math.max(0, Math.round((now.getTime() - date.getTime()) / 86_400_000));
  if (ageDays === 0) return 'today';
  if (ageDays === 1) return '1 day ago';
  if (ageDays < 60) return `${ageDays} days ago`;
  const months = Math.round(ageDays / 30);
  return `~${months} months ago`;
}

function buildBreakdownDetails({
  breakdown,
  markerNote,
  labels,
  date,
  now,
  connection,
  author,
  teamLeadAccountIds,
  structured
}) {
  const details = [
    {
      key: 'marker',
      label: markerNote,
      points: breakdown.marker
    }
  ];
  if (breakdown.label > 0) {
    details.push({
      key: 'label',
      label: `Source is labelled ${(labels ?? []).filter((l) => DECISION_LABEL_PATTERN.test(String(l))).join(', ')}`,
      points: breakdown.label
    });
  }
  details.push({
    key: 'recency',
    label: `Recency (${describeRecencyAge(date, now)})`,
    points: breakdown.recency
  });
  details.push({
    key: 'connection',
    label: `Connection: ${connection.reason}`,
    points: breakdown.connection
  });
  if (breakdown.authorRole > 0) {
    details.push({
      key: 'authorRole',
      label: `Author ${author?.displayName ?? ''} is a team lead`.replace(/\s+/g, ' '),
      points: breakdown.authorRole
    });
  }
  if (structured && breakdown.structured > 0) {
    details.push({
      key: 'structured',
      label: 'Recorded explicitly as a [decision] comment',
      points: breakdown.structured
    });
  }
  return details;
}

function sumBreakdown(breakdown) {
  return round2(
    breakdown.marker +
      breakdown.label +
      breakdown.recency +
      breakdown.connection +
      breakdown.authorRole +
      breakdown.structured
  );
}

/**
 * Extract decision candidates from one plain-text document.
 * @param {object} doc
 * @param {object} issueContext
 * @param {{now?: Date|string, teamLeadAccountIds?: Set<string>}} [options]
 */
export function extractCandidatesFromDocument(doc, issueContext, options = {}) {
  const now = toDate(options.now ?? new Date());
  const teamLeadAccountIds = options.teamLeadAccountIds ?? new Set();
  const text = String(doc?.text ?? '');
  if (!text.trim()) return [];

  const connection = computeConnection({ doc, issueContext, text });
  const author = normalizeUser(doc.author);
  const labels = (doc.labels ?? []).map(String);
  const candidates = [];

  const sentences = splitSentencesWithPositions(text);
  sentences.forEach((sentence, sentenceIndex) => {
    const markers = findMarkers(sentence.text);
    if (markers.length === 0) return;

    const firstMarker = markers[0];
    const absoluteMarkerIndex = sentence.start + firstMarker.index;
    const decision = normalizeDecisionText(sentence.text);
    if (!decision) return;

    const date = normalizeIsoDate(doc.date);
    const isTeamLead = Boolean(author?.accountId && teamLeadAccountIds.has(author.accountId));
    const breakdown = {
      marker: SCORE.MARKER,
      label: hasDecisionLabel(labels) ? SCORE.LABEL : 0,
      recency: computeRecencyScore(date, now),
      connection: connection.score,
      authorRole: isTeamLead ? SCORE.AUTHOR_ROLE : 0,
      structured: 0
    };
    const score = sumBreakdown(breakdown);
    const markerNote = `Decision language: ${markers.map((m) => `“${m.label}”`).join(', ')}`;

    candidates.push({
      id: `${doc.id ?? doc.sourceId ?? 'doc'}#s${sentenceIndex}`,
      decision,
      rationale: buildRationaleSnippet(text, absoluteMarkerIndex, firstMarker.length, 120),
      date,
      sourceType: doc.sourceType ?? 'unknown',
      sourceId: doc.sourceId ?? doc.id ?? null,
      sourceTitle: doc.title ?? doc.sourceType ?? 'Source',
      sourceUrl: doc.url ?? null,
      author,
      people: author
        ? [{ name: author.displayName, accountId: author.accountId, role: 'Author' }]
        : [],
      markers: markers.map((m) => m.label),
      structured: false,
      connection,
      score,
      scoreBreakdown: breakdown,
      breakdownDetails: buildBreakdownDetails({
        breakdown,
        markerNote,
        labels,
        date,
        now,
        connection,
        author,
        teamLeadAccountIds,
        structured: false
      }),
      evidence: {
        sentence: sentence.text,
        matchedMarkers: markers.map((m) => m.label),
        rationaleRule: 'Snippet of up to 120 characters on each side of the first decision marker, cut at word boundaries'
      }
    });
  });

  return candidates;
}

/**
 * Parse a structured decision comment written by record-decision or by hand.
 * Format:
 *   [decision] Decision: ...
 *   Rationale: ...
 *   Recorded-By: ...
 *   Recorded-At: ...
 * @param {string} text
 */
export function parseStructuredDecision(text) {
  const raw = String(text ?? '');
  if (!/^\s*\[decision\]/i.test(raw)) return null;

  const body = raw.replace(/^\s*\[decision\]\s*/i, '');
  const fields = {};
  let currentField = null;

  for (const line of body.split(/\r?\n/)) {
    const match = line.match(/^\s*(Decision|Rationale|Recorded-By|Recorded-At|Issue-Key)\s*:\s*(.*)$/i);
    if (match) {
      currentField = match[1].toLowerCase();
      fields[currentField] = match[2].trim();
    } else if (currentField && line.trim()) {
      fields[currentField] = [fields[currentField], line.trim()].filter(Boolean).join(' ');
    } else if (!currentField && line.trim() && !fields.decision) {
      fields.decision = line.trim();
      currentField = 'decision';
    }
  }

  const decision = collapseWhitespace(fields.decision ?? '');
  if (!decision) return null;

  return {
    decision: truncate(decision, 300),
    rationale: fields.rationale ? collapseWhitespace(fields.rationale) : '',
    recordedBy: fields['recorded-by'] ? collapseWhitespace(fields['recorded-by']) : '',
    recordedAt: fields['recorded-at'] ? fields['recorded-at'].trim() : '',
    issueKey: fields['issue-key'] ? fields['issue-key'].trim().toUpperCase() : ''
  };
}

/**
 * Format the comment that is stored in Jira for a recorded decision.
 * @param {{decision: string, rationale?: string, recordedBy?: string, recordedAt?: string}} input
 */
export function formatDecisionComment({ decision, rationale, recordedBy, recordedAt }) {
  const lines = [`[decision] Decision: ${collapseWhitespace(decision)}`];
  lines.push(`Rationale: ${collapseWhitespace(rationale) || 'Not provided'}`);
  if (recordedBy) lines.push(`Recorded-By: ${collapseWhitespace(recordedBy)}`);
  if (recordedAt) lines.push(`Recorded-At: ${recordedAt}`);
  return lines.join('\n');
}

/**
 * Build a candidate from a structured [decision] comment.
 */
export function extractStructuredCandidate(commentDoc, issueContext, options = {}) {
  const parsed = parseStructuredDecision(commentDoc?.text ?? '');
  if (!parsed) return null;

  const now = toDate(options.now ?? new Date());
  const teamLeadAccountIds = options.teamLeadAccountIds ?? new Set();
  const commentAuthor = normalizeUser(commentDoc.author);
  const author = commentAuthor ?? (parsed.recordedBy ? { accountId: null, displayName: parsed.recordedBy } : null);
  const connection = computeConnection({ doc: commentDoc, issueContext, text: commentDoc.text });
  const date =
    normalizeIsoDate(parsed.recordedAt) ??
    normalizeIsoDate(commentDoc.date) ??
    (Number.isNaN(now.getTime()) ? null : now.toISOString());
  const isTeamLead = Boolean(commentAuthor?.accountId && teamLeadAccountIds.has(commentAuthor.accountId));
  const breakdown = {
    marker: SCORE.MARKER,
    label: 0,
    recency: computeRecencyScore(date, now),
    connection: connection.score,
    authorRole: isTeamLead ? SCORE.AUTHOR_ROLE : 0,
    structured: SCORE.STRUCTURED
  };
  const score = sumBreakdown(breakdown);

  const people = [];
  if (commentAuthor) {
    people.push({ name: commentAuthor.displayName, accountId: commentAuthor.accountId, role: 'Recorded by' });
  }
  if (parsed.recordedBy && parsed.recordedBy.toLowerCase() !== (commentAuthor?.displayName ?? '').toLowerCase()) {
    people.push({ name: parsed.recordedBy, accountId: null, role: 'Recorded by' });
  }

  const rationale = parsed.rationale
    ? truncate(parsed.rationale, 400)
    : buildRationaleSnippet(commentDoc.text, 0, Math.min(10, commentDoc.text.length), 120);

  return {
    id: `${commentDoc.id ?? 'comment'}#structured`,
    decision: parsed.decision,
    rationale,
    date,
    sourceType: commentDoc.sourceType ?? 'jira-comment',
    sourceId: commentDoc.sourceId ?? commentDoc.id ?? null,
    sourceTitle: commentDoc.title ?? 'Decision comment',
    sourceUrl: commentDoc.url ?? null,
    author,
    people,
    markers: ['decision:'],
    structured: true,
    connection,
    score,
    scoreBreakdown: breakdown,
    breakdownDetails: buildBreakdownDetails({
      breakdown,
      markerNote: 'Decision language: “[decision]” header',
      labels: [],
      date,
      now,
      connection,
      author: commentAuthor,
      teamLeadAccountIds,
      structured: true
    }),
    evidence: {
      sentence: parsed.decision,
      matchedMarkers: ['[decision]'],
      rationaleRule: parsed.rationale
        ? 'Explicit Rationale field from the recorded decision comment'
        : 'Snippet around the [decision] header'
    }
  };
}

/**
 * Turn resolution changes in the Jira changelog into decision candidates.
 * @param {Array<object>} entries Normalised changelog entries: { created, author, items: [{ field, fromString, toString }] }
 * @param {object} issueDoc The Jira issue document (for url, title, labels)
 * @param {object} issueContext
 * @param {{now?: Date|string, teamLeadAccountIds?: Set<string>}} [options]
 */
export function extractCandidatesFromChangelog(entries, issueDoc, issueContext, options = {}) {
  const now = toDate(options.now ?? new Date());
  const teamLeadAccountIds = options.teamLeadAccountIds ?? new Set();
  const candidates = [];

  (entries ?? []).forEach((entry, entryIndex) => {
    const author = normalizeUser(entry?.author);
    const date = normalizeIsoDate(entry?.created);
    (entry?.items ?? []).forEach((item, itemIndex) => {
      if (String(item?.field ?? '').toLowerCase() !== 'resolution') return;
      const toValue = item?.toString ? String(item.toString) : '';
      if (!toValue) return;
      const fromValue = item?.fromString ? String(item.fromString) : 'Unresolved';
      const decision = truncate(`Resolution set to "${toValue}"`, 240);
      const rationale = `Jira history: resolution changed from "${fromValue}" to "${toValue}" by ${author?.displayName ?? 'an unknown user'}.`;
      const labels = (issueDoc?.labels ?? []).map(String);
      const connection = {
        score: SCORE.DIRECT_LINK,
        kind: 'direct-link',
        reason: `Recorded in the change history of ${issueContext?.issueKey ?? 'this issue'}`
      };
      const isTeamLead = Boolean(author?.accountId && teamLeadAccountIds.has(author.accountId));
      const breakdown = {
        marker: SCORE.HISTORY_EVENT,
        label: hasDecisionLabel(labels) ? SCORE.LABEL : 0,
        recency: computeRecencyScore(date, now),
        connection: connection.score,
        authorRole: isTeamLead ? SCORE.AUTHOR_ROLE : 0,
        structured: 0
      };
      const score = sumBreakdown(breakdown);

      candidates.push({
        id: `${issueDoc?.id ?? issueContext?.issueKey ?? 'issue'}#history${entryIndex}-${itemIndex}`,
        decision,
        rationale,
        date,
        sourceType: 'jira-history',
        sourceId: entry?.id ?? `${issueContext?.issueKey ?? 'issue'}:${entryIndex}`,
        sourceTitle: `${issueContext?.issueKey ?? 'Issue'} change history`,
        sourceUrl: issueDoc?.url ?? null,
        author,
        people: author ? [{ name: author.displayName, accountId: author.accountId, role: 'Changed resolution' }] : [],
        markers: ['resolution set'],
        structured: false,
        connection,
        score,
        scoreBreakdown: breakdown,
        breakdownDetails: buildBreakdownDetails({
          breakdown,
          markerNote: 'Jira history event: resolution field set',
          labels,
          date,
          now,
          connection,
          author,
          teamLeadAccountIds,
          structured: false
        }),
        evidence: {
          sentence: rationale,
          matchedMarkers: ['resolution-set'],
          rationaleRule: 'Jira changelog entry changing the resolution field'
        }
      });
    });
  });

  return candidates;
}

/**
 * Key used to recognise the same decision repeated in several sources.
 * @param {string} decision
 */
export function normalizeDecisionKey(decision) {
  return String(decision ?? '')
    .toLowerCase()
    .replace(/[“”"'’‘`]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Collapse duplicates into one lineage: the earliest occurrence is the
 * original decision; later occurrences become "reconfirmations".
 * @param {Array<object>} candidates
 */
export function deduplicateCandidates(candidates) {
  const groups = new Map();
  for (const candidate of candidates ?? []) {
    const key = normalizeDecisionKey(candidate.decision) || candidate.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(candidate);
  }

  const primaries = [];
  for (const group of groups.values()) {
    const sorted = [...group].sort(
      (a, b) =>
        compareDatesAsc(a.date, b.date) ||
        (b.score ?? 0) - (a.score ?? 0) ||
        String(a.id).localeCompare(String(b.id))
    );
    const [earliest, ...later] = sorted;
    const reaffirmations = later
      .sort((a, b) => compareDatesAsc(a.date, b.date))
      .map((item) => ({
        id: item.id,
        date: item.date,
        sourceType: item.sourceType,
        sourceTitle: item.sourceTitle,
        sourceUrl: item.sourceUrl,
        people: item.people ?? [],
        score: item.score
      }));
    primaries.push({
      ...earliest,
      reaffirmations,
      reconfirmedCount: reaffirmations.length,
      isOriginal: true
    });
  }
  return primaries;
}

/**
 * Rank candidates, keep the top `limit`, then return them in chronological
 * (oldest → newest) order for the timeline.
 * @param {Array<object>} candidates
 * @param {{limit?: number}} [options]
 */
export function rankDecisions(candidates, { limit = 3 } = {}) {
  const deduped = deduplicateCandidates(candidates);
  const ranked = [...deduped].sort(
    (a, b) =>
      (b.score ?? 0) - (a.score ?? 0) ||
      dateMs(b.date) - dateMs(a.date) ||
      String(a.id).localeCompare(String(b.id))
  );
  const selected = Number.isFinite(limit) ? ranked.slice(0, Math.max(0, limit)) : ranked;
  return selected.sort((a, b) => compareDatesAsc(a.date, b.date) || (b.score ?? 0) - (a.score ?? 0));
}

/**
 * Extract, deduplicate, and rank the decision trail from all sources.
 * @param {{
 *   issueDoc: object,
 *   commentDocs?: Array<object>,
 *   historyEntries?: Array<object>,
 *   pageDocs?: Array<object>,
 *   issueContext: object,
 *   now?: Date|string,
 *   teamLeadAccountIds?: Set<string>,
 *   limit?: number
 * }} params
 */
export function extractTrailFromDocuments({
  issueDoc,
  commentDocs = [],
  historyEntries = [],
  pageDocs = [],
  issueContext,
  now,
  teamLeadAccountIds = new Set(),
  limit = 3
}) {
  const options = { now, teamLeadAccountIds };
  const candidates = [];

  if (issueDoc) {
    candidates.push(...extractCandidatesFromDocument(issueDoc, issueContext, options));
  }

  for (const commentDoc of commentDocs) {
    if (parseStructuredDecision(commentDoc.text)) {
      const structured = extractStructuredCandidate(commentDoc, issueContext, options);
      if (structured) candidates.push(structured);
    } else {
      candidates.push(...extractCandidatesFromDocument(commentDoc, issueContext, options));
    }
  }

  if (historyEntries.length > 0) {
    candidates.push(...extractCandidatesFromChangelog(historyEntries, issueDoc, issueContext, options));
  }

  for (const pageDoc of pageDocs) {
    candidates.push(...extractCandidatesFromDocument(pageDoc, issueContext, options));
  }

  const deduped = deduplicateCandidates(candidates);
  const decisions = rankDecisions(candidates, { limit });

  return {
    decisions,
    stats: {
      totalCandidates: candidates.length,
      afterDedupe: deduped.length,
      returned: decisions.length
    }
  };
}

const DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC'
});

/**
 * @param {unknown} dateInput
 * @returns {string}
 */
export function formatDate(dateInput) {
  const date = toDate(dateInput);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  return DATE_FORMATTER.format(date);
}

/** @param {unknown} text */
function stripFinalPeriod(text) {
  return collapseWhitespace(String(text ?? '')).replace(/\.$/, '');
}

const SUMMARY_REASON_MAX = 220;
const REASON_LANGUAGE =
  /\b(?:because|since|due\s+to|so\s+that|in\s+order\s+to|to\s+avoid|in\s+exchange\s+for|therefore)\b|때문|위해|이유/i;

/**
 * The reason to quote in the summary, or '' when the source gives none.
 *
 * A recorded decision carries an explicit rationale, so that text is used. For
 * free text only complete sentences that state a reason count; cut-off
 * sentences and sentences that are decisions themselves are never quoted.
 * @param {{decision?: string, rationale?: string, structured?: boolean}} item
 */
function summaryReason(item) {
  const rationale = collapseWhitespace(item?.rationale);
  if (!rationale || /^not provided\.?$/i.test(rationale)) return '';

  let sentences = splitSentences(rationale);
  if (rationale.startsWith('…')) sentences = sentences.slice(1);
  if (rationale.endsWith('…') && sentences.length > 1) sentences = sentences.slice(0, -1);

  const decisionKey = stripFinalPeriod(normalizeDecisionText(item.decision)).toLowerCase();
  sentences = sentences.filter(
    (sentence) => stripFinalPeriod(normalizeDecisionText(sentence)).toLowerCase() !== decisionKey
  );
  if (!item.structured) {
    sentences = sentences.filter(
      (sentence) =>
        !sentence.endsWith('…') && REASON_LANGUAGE.test(sentence) && findMarkers(sentence).length === 0
    );
  }

  let reason = '';
  for (const sentence of sentences) {
    const next = reason ? `${reason} ${sentence}` : sentence;
    if (next.length > SUMMARY_REASON_MAX) break;
    reason = next;
  }
  return reason || truncate(sentences[0] ?? '', SUMMARY_REASON_MAX);
}

/** @param {string} text */
function endSentence(text) {
  return /[.!?…。]$/.test(text) ? text : `${text}.`;
}

/**
 * The "why" sentence of the summary: the reason behind the latest decision,
 * or, when its source gives none, the most recent earlier reason, named after
 * the decision it belongs to.
 * @param {Array<object>} decisions Oldest first.
 */
function buildWhySentence(decisions) {
  for (let index = decisions.length - 1; index >= 0; index -= 1) {
    const reason = summaryReason(decisions[index]);
    if (!reason) continue;
    return index === decisions.length - 1
      ? `Why: ${endSentence(reason)}`
      : `Why “${stripFinalPeriod(decisions[index].decision)}”: ${endSentence(reason)}`;
  }
  return '';
}

/**
 * Build the deterministic "30-second summary" shown at the top of the panel
 * and returned to Rovo / MCP clients.
 * @param {Array<object>} decisions
 * @param {{issueKey: string}} meta
 */
export function buildTrailSummary(decisions, { issueKey }) {
  const list = decisions ?? [];
  const headline =
    list.length === 0
      ? `No decisions recorded for ${issueKey} yet`
      : `${list.length} decision${list.length === 1 ? '' : 's'} explain${list.length === 1 ? 's' : ''} ${issueKey}`;

  let body;
  if (list.length === 0) {
    body =
      'Decision Trail read the issue description, comments, history, and linked pages, and found no decision language. Record a decision with a [decision] comment, or ask Rovo: "Why was this issue designed this way?"';
  } else {
    const first = list[0];
    const last = list[list.length - 1];
    const names = unique(
      (last.people ?? []).map((person) => person.name).filter(Boolean)
    );
    const why = buildWhySentence(list);
    const reconfirmed = list.reduce((sum, item) => sum + (item.reconfirmedCount ?? 0), 0);
    const latest = `Latest (${formatDate(last.date)}): ${stripFinalPeriod(last.decision)}${
      names.length > 0 ? ` — recorded by ${names.join(', ')}` : ''
    }.`;
    body =
      list.length === 1
        ? latest
        : `Oldest (${formatDate(first.date)}): ${stripFinalPeriod(first.decision)}. ${latest}`;
    if (why) body += ` ${why}`;
    if (reconfirmed > 0) {
      body += ` The trail also shows ${reconfirmed} later reconfirmation${reconfirmed === 1 ? '' : 's'}.`;
    }
    body += ' Open a source link to verify.';
  }

  const bullets = list.map((item) => ({
    date: item.date,
    text: item.decision,
    sourceTitle: item.sourceTitle,
    sourceUrl: item.sourceUrl,
    people: (item.people ?? []).map((person) => person.name)
  }));

  const plainText = [
    headline,
    body,
    ...bullets.map((bullet) => {
      const who = bullet.people.length > 0 ? ` (${bullet.people.join(', ')})` : '';
      return `- ${formatDate(bullet.date)}: ${bullet.text}${who}`;
    })
  ].join('\n');

  return {
    readTimeSeconds: 30,
    headline,
    body,
    bullets,
    plainText
  };
}

export { ISSUE_KEY_PATTERN };
