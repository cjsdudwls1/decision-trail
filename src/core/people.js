/**
 * "Who else knows?" — merges the people found in Jira, Confluence, and the
 * Teamwork Graph into one de-duplicated list with the reason each person is
 * relevant. When TWG scopes are missing the REST-derived people still render.
 */

import { normalizeUser } from './decisionExtractor.js';
import { truncate } from './text.js';

function pushUnique(list, value) {
  if (value && !list.includes(value)) list.push(value);
}

/**
 * @param {{
 *   issue?: object,
 *   comments?: Array<object>,
 *   historyEntries?: Array<object>,
 *   pageDocs?: Array<object>,
 *   twgPeople?: Array<{name?: string, displayName?: string, accountId?: string|null, reason?: string}>,
 *   decisions?: Array<object>,
 *   issueKey?: string
 * }} input
 * @returns {Array<object>}
 */
export function buildContextPeople({
  issue,
  comments = [],
  historyEntries = [],
  pageDocs = [],
  twgPeople = [],
  decisions = [],
  issueKey = ''
}) {
  const people = new Map();

  function add(userLike, { role, reason, source = null, via = 'jira', priority = 9 }) {
    const user = normalizeUser(userLike);
    if (!user) return;
    const key = user.accountId
      ? `acc:${user.accountId}`
      : `name:${String(user.displayName).toLowerCase()}`;

    let person = people.get(key);
    if (!person) {
      person = {
        key,
        name: user.displayName,
        accountId: user.accountId,
        roles: [],
        reasons: [],
        sources: [],
        via: new Set(),
        priority
      };
      people.set(key, person);
    } else {
      person.priority = Math.min(person.priority, priority);
      if (person.name === 'Unknown user' && user.displayName) person.name = user.displayName;
      if (!person.accountId && user.accountId) person.accountId = user.accountId;
    }

    pushUnique(person.roles, role);
    if (reason) pushUnique(person.reasons, reason);
    if (source && (source.url || source.title)) {
      const exists = person.sources.some(
        (item) => item.url === (source.url ?? null) && item.title === (source.title ?? null)
      );
      if (!exists && person.sources.length < 5) {
        person.sources.push({ title: source.title ?? 'Source', url: source.url ?? null });
      }
    }
    person.via.add(via);
  }

  // 1. People who authored the decisions themselves.
  for (const decision of decisions) {
    const source = { title: decision.sourceTitle, url: decision.sourceUrl };
    const via = decision.sourceType === 'confluence-page' ? 'confluence' : 'jira';
    for (const person of decision.people ?? []) {
      add(
        { accountId: person.accountId ?? null, displayName: person.name },
        {
          role: decision.structured ? 'Decision recorder' : 'Decision author',
          reason: `Wrote “${truncate(decision.decision, 70)}”`,
          source,
          via,
          priority: 0
        }
      );
    }
  }

  // 2. Teamwork Graph results (page contributors + adjacent work owners).
  for (const person of twgPeople ?? []) {
    const reason = person.reason || 'Found through the Teamwork Graph';
    let role = 'Teamwork Graph contact';
    if (/related work/i.test(reason)) role = 'Adjacent work owner';
    else if (/contributor|page/i.test(reason)) role = 'Page contributor';
    add(
      { accountId: person.accountId ?? null, displayName: person.name ?? person.displayName },
      {
        role,
        reason,
        source: person.source ?? null,
        via: 'teamwork-graph',
        priority: 1
      }
    );
  }

  // 3. Jira issue roles.
  const fields = issue?.fields ?? {};
  if (fields.assignee) {
    add(fields.assignee, {
      role: 'Issue assignee',
      reason: `Assigned to ${issueKey}`,
      source: issue?.url ? { title: issueKey, url: issue.url } : null,
      via: 'jira',
      priority: 2
    });
  }

  // 4. Confluence page editors and contributors (REST fallback for TWG).
  for (const page of pageDocs) {
    const source = { title: page.title, url: page.url };
    if (page.author) {
      add(page.author, {
        role: 'Page editor',
        reason: `Last edited “${truncate(page.title ?? 'a page', 70)}”`,
        source,
        via: 'confluence',
        priority: 3
      });
    }
    for (const contributor of page.contributors ?? []) {
      add(contributor, {
        role: 'Page contributor',
        reason: `Contributed to “${truncate(page.title ?? 'a page', 70)}”`,
        source,
        via: 'confluence',
        priority: 3
      });
    }
  }

  // 5. Commenters and changelog actors.
  for (const comment of comments) {
    if (!comment?.author) continue;
    add(comment.author, {
      role: 'Commenter',
      reason: `Commented on ${issueKey}`,
      source: comment.url ? { title: `${issueKey} comment`, url: comment.url } : null,
      via: 'jira',
      priority: 4
    });
  }
  for (const entry of historyEntries) {
    if (!entry?.author) continue;
    add(entry.author, {
      role: 'History actor',
      reason: `Changed issue fields on ${issueKey}`,
      source: issue?.url ? { title: `${issueKey} history`, url: issue.url } : null,
      via: 'jira',
      priority: 5
    });
  }

  // 6. Issue reporter (kept late because reporters are not always the deciders).
  if (fields.reporter) {
    add(fields.reporter, {
      role: 'Issue reporter',
      reason: `Reported ${issueKey}`,
      source: issue?.url ? { title: issueKey, url: issue.url } : null,
      via: 'jira',
      priority: 6
    });
  }

  return [...people.values()]
    .sort((a, b) => a.priority - b.priority || String(a.name).localeCompare(String(b.name)))
    .slice(0, 12)
    .map((person) => ({
      name: person.name,
      accountId: person.accountId,
      roles: person.roles,
      reasons: person.reasons,
      sources: person.sources,
      via: [...person.via]
    }));
}
