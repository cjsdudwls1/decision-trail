/**
 * Decision Trail — application service.
 *
 * Orchestrates Jira (issue, comments, changelog), Confluence (CQL search),
 * and the Teamwork Graph (optional; REST fallback otherwise), then feeds the
 * deterministic extraction engine. No Forge LLM and no Forge KVS are used:
 * recorded decisions live in Jira comments ([decision]) and an issue entity
 * property, which do not consume Forge Storage quota.
 */

import {
  buildIssueContext,
  buildTrailSummary,
  computeConnection,
  extractCandidatesFromDocument,
  extractStructuredCandidate,
  extractTrailFromDocuments,
  formatDecisionComment,
  normalizeDecisionKey,
  normalizeIsoDate,
  parseStructuredDecision,
  toDate,
  tokenize
} from './decisionExtractor.js';
import { buildContextPeople } from './people.js';
import { buildDemoContent } from './demoData.js';
import { adfToText, cleanText, textToAdf } from './text.js';

export const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]*$/;
const NON_ISSUE_KEY_PREFIXES = new Set([
  'ADR', 'RFC', 'PR', 'ISO', 'UTC', 'PST', 'KST', 'SLA', 'API', 'SDK', 'HTTP', 'HTTPS', 'UTF', 'SHA', 'CVE'
]);

export class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InputError';
    this.code = 'INVALID_INPUT';
  }
}

export class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotFoundError';
    this.code = 'NOT_FOUND';
  }
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function assertIssueKey(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new InputError('A Jira issue key is required (for example PAY-412).');
  }
  const key = value.trim().toUpperCase();
  if (!ISSUE_KEY_RE.test(key)) {
    throw new InputError(`"${value}" is not a valid Jira issue key. Use a key such as PAY-412.`);
  }
  return key;
}

function assertProjectKey(value) {
  if (typeof value !== 'string' || !PROJECT_KEY_RE.test(value.trim().toUpperCase())) {
    throw new InputError('A project key is required (for example PAY). Open the panel on a Jira issue or pass projectKey.');
  }
  return value.trim().toUpperCase();
}

export function escapeJql(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .trim();
}

export function escapeCql(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .trim();
}

/**
 * Build the Confluence CQL that finds decision pages relevant to an issue.
 * @param {object} issueContext
 */
export function buildConfluenceCql(issueContext) {
  const key = issueContext.issueKey;
  const terms = [key, ...issueContext.keywords.slice(0, 4)].filter(Boolean);
  const textClauses = terms.map((term) => `text ~ "${escapeCql(term)}"`);
  const clauses = [
    'label IN ("adr", "decision", "decision-log")',
    ...textClauses
  ];
  if (issueContext.keywords[0]) {
    clauses.push(`title ~ "${escapeCql(issueContext.keywords[0])}"`);
  }
  return `type=page AND (${clauses.join(' OR ')}) ORDER BY lastmodified DESC`;
}

function resolveBaseUrl(issue, context = {}) {
  const self = issue?.self;
  if (typeof self === 'string' && self.trim()) {
    try {
      return new URL(self).origin;
    } catch {
      // fall through
    }
  }
  if (typeof context?.siteUrl === 'string' && context.siteUrl.trim()) {
    try {
      return new URL(context.siteUrl).origin;
    } catch {
      // fall through
    }
  }
  return null;
}

function extractUrls(text) {
  const matches = String(text ?? '').match(/https?:\/\/[^\s<>"')\]]+/g) ?? [];
  const cleaned = matches.map((url) => url.replace(/[.,;:!?]+$/, ''));
  return [...new Set(cleaned)];
}

/**
 * First plausible Jira issue key mentioned in free text (ignores ADR-004,
 * RFC-123, and similar document numbering).
 * @param {string} text
 * @returns {string|null}
 */
export function findIssueKeyInText(text) {
  const matches = String(text ?? '').match(/\b[A-Z][A-Z0-9_]*-\d+\b/g) ?? [];
  for (const match of matches) {
    const prefix = match.split('-')[0];
    if (!NON_ISSUE_KEY_PREFIXES.has(prefix)) return match;
  }
  return null;
}

function safeUser(user) {
  if (!user || typeof user !== 'object') return null;
  return {
    accountId: user.accountId ?? null,
    displayName: user.displayName ?? user.name ?? 'Unknown user'
  };
}

function normalizeChangelogEntries(rawEntries) {
  return (rawEntries ?? []).map((entry, index) => ({
    id: entry?.id ?? `history-${index}`,
    created: entry?.created ?? null,
    author: safeUser(entry?.author),
    items: (entry?.items ?? []).map((item) => ({
      field: item?.field ?? '',
      fromString: item?.fromString ?? null,
      toString: item?.toString ?? null
    }))
  }));
}

/**
 * Build normalised Jira source documents for one issue.
 */
function buildIssueDocuments(issue, baseUrl) {
  const fields = issue?.fields ?? {};
  const issueKey = issue?.key;
  const issueUrl = baseUrl ? `${baseUrl}/browse/${issueKey}` : null;
  const descriptionText = cleanText(adfToText(fields.description));

  const issueDoc = {
    id: `jira:${issueKey}:description`,
    issueKey,
    sourceType: 'jira-issue',
    sourceId: issue?.id != null ? String(issue.id) : issueKey,
    title: `${issueKey} ${fields.summary ?? ''}`.trim(),
    url: issueUrl,
    author: safeUser(fields.creator ?? fields.reporter),
    date: fields.created ?? fields.updated ?? null,
    labels: (fields.labels ?? []).map(String),
    components: (fields.components ?? [])
      .map((component) => (typeof component === 'string' ? component : component?.name))
      .filter(Boolean),
    text: descriptionText
  };

  return { issueDoc, issueUrl, descriptionText };
}

function buildCommentDocuments(issueKey, rawComments, baseUrl) {
  const issueUrl = baseUrl ? `${baseUrl}/browse/${issueKey}` : null;
  return (rawComments ?? []).map((comment, index) => {
    const id = comment?.id != null ? String(comment.id) : `c${index}`;
    return {
      id: `jira:${issueKey}:comment:${id}`,
      issueKey,
      sourceType: 'jira-comment',
      sourceId: id,
      title: `Comment on ${issueKey}`,
      url: baseUrl ? `${baseUrl}/browse/${issueKey}?focusedCommentId=${encodeURIComponent(id)}` : issueUrl,
      author: safeUser(comment?.author),
      date: comment?.created ?? comment?.updated ?? null,
      labels: [],
      components: [],
      text: cleanText(adfToText(comment?.body))
    };
  });
}

function normalisePage(page, index) {
  const id = page?.id != null ? String(page.id) : `page-${index}`;
  const text = cleanText(page?.text ?? '');
  return {
    id: `confluence:${id}`,
    sourceType: 'confluence-page',
    sourceId: id,
    title: page?.title ?? 'Confluence page',
    url: page?.url ?? null,
    text,
    date: normalizeIsoDate(page?.date ?? page?.lastModified ?? page?.updated),
    author: safeUser(page?.author),
    labels: (page?.labels ?? []).map(String),
    components: (page?.components ?? []).map(String),
    contributors: (page?.contributors ?? []).map(safeUser).filter(Boolean),
    linkedIssueKeys: []
  };
}

function describeError(error) {
  if (!error) return 'unknown error';
  if (error.status) return `HTTP ${error.status}${error.message ? ` — ${error.message}` : ''}`;
  return error.message || String(error);
}

async function safeCall(fn, fallback, label, warnings) {
  try {
    const result = await fn();
    return result ?? fallback;
  } catch (error) {
    warnings.push(`${label} could not be loaded: ${describeError(error)}`);
    return fallback;
  }
}

function toSearchResult(candidate, issueKey) {
  return {
    issueKey: issueKey ?? null,
    decision: candidate.decision,
    rationale: candidate.rationale,
    date: candidate.date,
    score: candidate.score,
    scoreBreakdown: candidate.scoreBreakdown,
    sourceType: candidate.sourceType,
    sourceTitle: candidate.sourceTitle,
    sourceUrl: candidate.sourceUrl,
    people: (candidate.people ?? []).map((person) => ({
      name: person.name,
      accountId: person.accountId ?? null,
      role: person.role ?? null
    })),
    structured: Boolean(candidate.structured)
  };
}

/**
 * @param {{
 *   jira: object,
 *   confluence?: object,
 *   teamworkGraph?: object,
 *   now?: () => Date|string,
 *   logger?: object
 * }} adapters
 */
export function createDecisionService({ jira, confluence, teamworkGraph, now = () => new Date(), logger = null } = {}) {
  if (!jira) throw new Error('Decision Trail requires a jira adapter.');

  const nowFn = typeof now === 'function' ? now : () => now;

  function currentDate() {
    const date = toDate(nowFn());
    return Number.isNaN(date.getTime()) ? new Date() : date;
  }

  /**
   * Full decision trail for one Jira issue.
   * @param {string} issueKeyInput
   * @param {{context?: object, teamLeadAccountIds?: string[]}} [options]
   */
  async function getDecisionTrail(issueKeyInput, options = {}) {
    const issueKey = assertIssueKey(issueKeyInput);
    const context = options.context ?? {};
    const nowDate = currentDate();
    const warnings = [];

    let issue;
    try {
      issue = await jira.getIssue(issueKey);
    } catch (error) {
      if (error?.status === 404) {
        throw new NotFoundError(`Issue ${issueKey} was not found or you do not have permission to view it.`);
      }
      throw error;
    }
    if (!issue) {
      throw new NotFoundError(`Issue ${issueKey} was not found or you do not have permission to view it.`);
    }

    const [rawComments, rawChangelog] = await Promise.all([
      safeCall(() => jira.getComments(issueKey), [], 'Jira comments', warnings),
      typeof jira.getChangelog === 'function'
        ? safeCall(() => jira.getChangelog(issueKey), [], 'Jira issue history', warnings)
        : Promise.resolve([])
    ]);

    const baseUrl = resolveBaseUrl(issue, context);
    const { issueDoc, issueUrl, descriptionText } = buildIssueDocuments(issue, baseUrl);
    const commentDocs = buildCommentDocuments(issueKey, rawComments, baseUrl);
    const historyEntries = normalizeChangelogEntries(rawChangelog);

    const issueContext = buildIssueContext(issue);
    issueContext.linkedUrls = [
      ...extractUrls([descriptionText, ...commentDocs.map((comment) => comment.text)].join('\n'))
    ];

    // Confluence enrichment is best-effort: a Jira-only installation still works.
    let pageDocs = [];
    if (typeof confluence?.searchDecisionPages === 'function') {
      const cql = buildConfluenceCql(issueContext);
      try {
        const rawPages = await confluence.searchDecisionPages(cql, { limit: 8, maxPages: 6 });
        // The CQL also returns every page labelled "adr"/"decision" on the site.
        // Keep only pages with some connection to this issue, so another team's
        // decisions never show up in its trail.
        pageDocs = (rawPages ?? [])
          .map(normalisePage)
          .filter((page) => page.text && computeConnection({ doc: page, issueContext }).kind !== 'none');
      } catch (error) {
        warnings.push(
          `Confluence pages could not be searched (${describeError(error)}). Showing Jira decisions only.`
        );
      }
    }

    // Teamwork Graph is optional. If it is unavailable (no cloudId, missing
    // org-admin scopes, Preview errors) the REST-derived people still render.
    const twg = {
      used: false,
      people: [],
      teamLeadAccountIds: new Set(),
      reason: null
    };
    if (typeof teamworkGraph?.getContextPeople === 'function') {
      const pageIds = pageDocs.map((page) => page.sourceId).filter(Boolean).slice(0, 5);
      try {
        const result = await teamworkGraph.getContextPeople({
          cloudId: context.cloudId ?? null,
          issueId: issue.id ?? null,
          issueKey,
          pageIds,
          siteUrl: baseUrl
        });
        if (result?.warnings?.length) warnings.push(...result.warnings);
        if (result && result.used !== false && !result.skipped) {
          twg.used = true;
          twg.people = result.people ?? [];
          twg.teamLeadAccountIds = new Set(result.teamLeadAccountIds ?? []);
        } else {
          twg.reason =
            result?.reason ??
            'Teamwork Graph scopes or org-admin installation are not available; using Jira and Confluence REST history instead.';
        }
      } catch (error) {
        twg.reason = `Teamwork Graph could not be queried (${describeError(error)}); using Jira and Confluence REST history instead.`;
        warnings.push(twg.reason);
      }
    } else {
      twg.reason = 'Teamwork Graph is not configured for this installation; using Jira and Confluence REST history instead.';
    }

    const explicitTeamLeads = new Set([
      ...twg.teamLeadAccountIds,
      ...(options.teamLeadAccountIds ?? [])
    ]);

    const trail = extractTrailFromDocuments({
      issueDoc,
      commentDocs,
      historyEntries,
      pageDocs,
      issueContext,
      now: nowDate,
      teamLeadAccountIds: explicitTeamLeads,
      limit: 3
    });

    const fields = issue.fields ?? {};
    const people = buildContextPeople({
      issue: { ...issue, url: issueUrl },
      comments: commentDocs,
      historyEntries,
      pageDocs,
      twgPeople: twg.people,
      decisions: trail.decisions,
      issueKey
    });

    return {
      ok: true,
      issueKey,
      issue: {
        key: issueKey,
        id: issue.id ?? null,
        summary: fields.summary ?? '',
        url: issueUrl,
        status: fields.status?.name ?? null,
        issueType: fields.issuetype?.name ?? null,
        labels: issueContext.labels,
        components: issueContext.components,
        projectKey: fields.project?.key ?? issueKey.split('-')[0]
      },
      generatedAt: nowDate.toISOString(),
      summary: buildTrailSummary(trail.decisions, { issueKey }),
      decisions: trail.decisions,
      people,
      teamworkGraph: {
        used: twg.used,
        fallback: !twg.used,
        reason: twg.used ? null : twg.reason,
        peopleCount: twg.people.length
      },
      sources: {
        scanned: {
          issue: 1,
          comments: commentDocs.length,
          historyEntries: historyEntries.length,
          confluencePages: pageDocs.length
        },
        warnings
      },
      stats: trail.stats
    };
  }

  /**
   * Search recorded/derived decisions across Jira issues and Confluence pages.
   * @param {string} queryInput
   * @param {{context?: object, limit?: number}} [options]
   */
  async function searchDecisions(queryInput, options = {}) {
    const query = typeof queryInput === 'string' ? queryInput.trim() : '';
    if (query.length < 2) {
      throw new InputError('Provide at least two characters to search decisions.');
    }
    if (query.length > 200) {
      throw new InputError('Search query is too long (maximum 200 characters).');
    }
    const context = options.context ?? {};
    const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(50, options.limit)) : 10;
    const nowDate = currentDate();
    const warnings = [];
    const queryTokens = tokenize(query);
    const queryLower = query.toLowerCase();

    const matchesQuery = (candidate) => {
      const haystack = `${candidate.decision} ${candidate.rationale} ${candidate.sourceTitle}`.toLowerCase();
      if (queryTokens.length === 0) return haystack.includes(queryLower);
      return queryTokens.some((token) => haystack.includes(token));
    };

    const collected = [];

    // 1. Jira: full-text JQL across issues, then deterministic extraction.
    if (typeof jira.searchIssues === 'function') {
      const jql = `text ~ "${escapeJql(query)}" ORDER BY updated DESC`;
      try {
        const issues = await jira.searchIssues(jql, {
          limit: 5,
          fields: [
            'summary', 'description', 'labels', 'components', 'issuetype', 'status',
            'created', 'updated', 'creator', 'reporter', 'assignee', 'issuelinks', 'project', 'comment'
          ]
        });

        for (const found of issues ?? []) {
          if (!found?.key) continue;
          const issueBaseUrl = resolveBaseUrl(found, context);
          const { issueDoc } = buildIssueDocuments(found, issueBaseUrl);
          let rawComments = found.fields?.comment?.comments;
          if (!Array.isArray(rawComments) && typeof jira.getComments === 'function') {
            rawComments = await safeCall(() => jira.getComments(found.key), [], `comments for ${found.key}`, warnings);
          }
          const commentDocs = buildCommentDocuments(found.key, rawComments ?? [], issueBaseUrl);
          const issueContext = buildIssueContext(found);
          issueContext.linkedUrls = [
            ...extractUrls([issueDoc.text, ...commentDocs.map((c) => c.text)].join('\n'))
          ];
          issueContext.keywords = [...new Set([...queryTokens, ...issueContext.keywords])].slice(0, 12);

          const candidates = [];
          candidates.push(...extractCandidatesFromDocument(issueDoc, issueContext, { now: nowDate }));
          for (const commentDoc of commentDocs) {
            if (parseStructuredDecision(commentDoc.text)) {
              const structured = extractStructuredCandidate(commentDoc, issueContext, { now: nowDate });
              if (structured) candidates.push(structured);
            } else {
              candidates.push(...extractCandidatesFromDocument(commentDoc, issueContext, { now: nowDate }));
            }
          }
          for (const candidate of candidates) {
            if (matchesQuery(candidate)) collected.push(toSearchResult(candidate, found.key));
          }
        }
      } catch (error) {
        warnings.push(`Jira search could not be completed (${describeError(error)}).`);
      }
    }

    // 2. Confluence: CQL search across page titles and bodies.
    if (typeof confluence?.searchDecisionPages === 'function') {
      const cql = `type=page AND (title ~ "${escapeCql(query)}" OR text ~ "${escapeCql(query)}") ORDER BY lastmodified DESC`;
      try {
        const rawPages = await confluence.searchDecisionPages(cql, { limit: 6, maxPages: 6 });
        for (const rawPage of rawPages ?? []) {
          const pageDoc = normalisePage(rawPage, 0);
          if (!pageDoc.text) continue;
          const mentionedKey = findIssueKeyInText(`${pageDoc.title} ${pageDoc.text}`);
          const pageContext = {
            issueKey: mentionedKey ?? '__no_issue__',
            summary: query,
            labels: [],
            components: pageDoc.components ?? [],
            linkedIssueKeys: mentionedKey ? [mentionedKey] : [],
            linkedUrls: [],
            keywords: [...new Set([...queryTokens, ...tokenize(pageDoc.title)])].slice(0, 12)
          };
          const candidates = extractCandidatesFromDocument(pageDoc, pageContext, { now: nowDate });
          for (const candidate of candidates) {
            if (matchesQuery(candidate)) collected.push(toSearchResult(candidate, mentionedKey));
          }
        }
      } catch (error) {
        warnings.push(`Confluence search could not be completed (${describeError(error)}).`);
      }
    }

    // 3. De-duplicate by decision text (keep the strongest version and list other sources).
    const byDecision = new Map();
    for (const item of collected) {
      const key = normalizeDecisionKey(item.decision) || item.decision;
      const existing = byDecision.get(key);
      if (!existing) {
        byDecision.set(key, { ...item, otherSources: [] });
        continue;
      }
      const [winner, loser] = (existing.score ?? 0) >= (item.score ?? 0) ? [existing, item] : [item, existing];
      const otherSources = [...(winner.otherSources ?? []), ...(loser.otherSources ?? [])];
      if (loser.sourceUrl && loser.sourceUrl !== winner.sourceUrl) {
        otherSources.push({ sourceTitle: loser.sourceTitle, sourceUrl: loser.sourceUrl, sourceType: loser.sourceType });
      }
      byDecision.set(key, { ...winner, otherSources });
    }

    const results = [...byDecision.values()]
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || String(b.date ?? '').localeCompare(String(a.date ?? '')))
      .slice(0, limit);

    return {
      ok: true,
      query,
      count: results.length,
      results,
      warnings
    };
  }

  /**
   * Record a decision as a structured Jira comment (+ issue entity property).
   * It appears in the trail immediately because the extractor parses [decision]
   * comments with the highest confidence.
   * @param {{issueKey: string, decision: string, rationale?: string, recordedBy?: string}} input
   * @param {object} [context]
   */
  async function recordDecision(input = {}, context = {}) {
    const issueKey = assertIssueKey(input.issueKey);
    const decision = Array.isArray(input.decision) ? input.decision.join(' ') : String(input.decision ?? '');
    const decisionText = decision.replace(/\s+/g, ' ').trim();
    if (!decisionText) throw new InputError('A one-line decision is required.');
    if (decisionText.length > 300) throw new InputError('The decision must be 300 characters or fewer.');
    const rationaleText = String(input.rationale ?? '').replace(/\s+/g, ' ').trim();
    if (rationaleText.length > 2000) throw new InputError('The rationale must be 2000 characters or fewer.');

    const nowDate = currentDate();
    const recordedAt = nowDate.toISOString();

    let recordedBy = input.recordedBy ? String(input.recordedBy).trim() : '';
    if (!recordedBy && typeof jira.getCurrentUser === 'function') {
      try {
        const me = await jira.getCurrentUser();
        recordedBy = me?.displayName ?? '';
      } catch {
        // The comment is still useful without a display name.
      }
    }

    const commentText = formatDecisionComment({
      decision: decisionText,
      rationale: rationaleText,
      recordedBy,
      recordedAt
    });
    const commentAdf = textToAdf(commentText);

    const added = await jira.addComment(issueKey, { text: commentText, adf: commentAdf });
    const commentId = added?.id != null ? String(added.id) : null;

    let url = typeof added?.url === 'string' ? added.url : null;
    let baseUrl = null;
    if (typeof added?.self === 'string') {
      try {
        baseUrl = new URL(added.self).origin;
      } catch {
        // ignore
      }
    }
    if (!baseUrl && typeof context?.siteUrl === 'string' && context.siteUrl) {
      try {
        baseUrl = new URL(context.siteUrl).origin;
      } catch {
        // ignore
      }
    }
    if (!url && baseUrl) {
      url = commentId
        ? `${baseUrl}/browse/${issueKey}?focusedCommentId=${commentId}`
        : `${baseUrl}/browse/${issueKey}`;
    }

    let propertySaved = false;
    let warning = null;
    if (
      typeof jira.getEntityProperty === 'function' &&
      typeof jira.setEntityProperty === 'function'
    ) {
      try {
        const existing = await jira.getEntityProperty(issueKey, 'decision-trail');
        const existingDecisions = Array.isArray(existing?.decisions) ? existing.decisions : [];
        const nextDecisions = [
          ...existingDecisions,
          {
            commentId,
            decision: decisionText,
            rationale: rationaleText || null,
            recordedAt,
            recordedBy: recordedBy || null
          }
        ].slice(-50);
        await jira.setEntityProperty(issueKey, 'decision-trail', {
          version: 1,
          updatedAt: recordedAt,
          decisions: nextDecisions
        });
        propertySaved = true;
      } catch (error) {
        warning = `The comment was saved, but the Jira entity property could not be updated: ${describeError(error)}`;
      }
    }

    return {
      ok: true,
      issueKey,
      commentId,
      url,
      decision: decisionText,
      rationale: rationaleText || null,
      recordedAt,
      recordedBy: recordedBy || null,
      propertySaved,
      ...(warning ? { warning } : {})
    };
  }

  /**
   * Create a demo issue, comments, and Confluence pages so judges can see the
   * app work on a blank site. Confluence failures never block the Jira demo.
   * @param {{projectKey?: string, siteUrl?: string}} input
   * @param {object} [context]
   */
  async function loadDemoData(input = {}, context = {}) {
    const projectKey = assertProjectKey(
      input.projectKey ?? context?.extension?.project?.key ?? context?.projectKey
    );
    const nowDate = currentDate();
    const nowIso = nowDate.toISOString();
    const warnings = [];

    if (typeof jira.createIssue !== 'function') {
      throw new Error('This installation cannot create Jira issues (missing write scope).');
    }

    const placeholder = buildDemoContent({ issueKey: 'PAY-0', now: nowIso });
    const createdIssue = await jira.createIssue({
      projectKey,
      summary: placeholder.issue.summary,
      description: textToAdf(placeholder.issue.descriptionLines.join('\n')),
      labels: placeholder.issue.labels
    });
    const issueKey = createdIssue?.key;
    if (!issueKey) throw new Error('Jira did not return the key of the demo issue.');

    const content = buildDemoContent({ issueKey, now: nowIso });

    let issueUrl = typeof createdIssue.url === 'string' ? createdIssue.url : null;
    if (!issueUrl && typeof createdIssue.self === 'string') {
      try {
        issueUrl = `${new URL(createdIssue.self).origin}/browse/${issueKey}`;
      } catch {
        // ignore
      }
    }
    if (!issueUrl && typeof input.siteUrl === 'string' && input.siteUrl) {
      issueUrl = `${input.siteUrl.replace(/\/$/, '')}/browse/${issueKey}`;
    }

    let commentsCreated = 0;
    for (const comment of content.comments) {
      try {
        await jira.addComment(issueKey, { text: comment.text, adf: textToAdf(comment.text) });
        commentsCreated += 1;
      } catch (error) {
        warnings.push(`Demo comment could not be added: ${describeError(error)}`);
      }
    }

    const pages = [];
    if (typeof confluence?.findSpace === 'function' && typeof confluence?.createPage === 'function') {
      try {
        const space = await confluence.findSpace();
        if (!space?.key) {
          warnings.push('Confluence pages were skipped: no Confluence space was available to the app.');
        } else {
          for (const page of content.pages) {
            try {
              const created = await confluence.createPage({
                spaceId: space.id,
                spaceKey: space.key,
                title: page.title,
                storageHtml: page.storageHtml,
                labels: page.labels
              });
              pages.push({
                id: created?.id ?? null,
                title: created?.title ?? page.title,
                url: created?.url ?? null
              });
            } catch (error) {
              warnings.push(`Confluence page "${page.title}" could not be created: ${describeError(error)}`);
            }
          }
        }
      } catch (error) {
        warnings.push(`Confluence pages were skipped: ${describeError(error)}`);
      }
    } else {
      warnings.push('Confluence pages were skipped: Confluence is not available to this installation.');
    }

    logger?.info?.(`[decision-trail] demo data created for ${issueKey}: ${commentsCreated} comments, ${pages.length} pages`);

    return {
      ok: true,
      issueKey,
      issueUrl,
      created: {
        issue: true,
        comments: commentsCreated,
        pages
      },
      warnings
    };
  }

  return {
    getDecisionTrail,
    searchDecisions,
    recordDecision,
    loadDemoData
  };
}
