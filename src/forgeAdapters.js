/**
 * Forge runtime adapters.
 *
 * All Atlassian calls are made as the invoking user (`api.asUser()`), so
 * results respect that user's Jira/Confluence permissions. Nothing here uses
 * Forge LLM or Forge KVS.
 */

import api, { route } from '@forge/api';
import { htmlToText } from './core/text.js';

const JSON_HEADERS = { Accept: 'application/json' };
const JSON_WRITE_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

async function responseError(label, response) {
  let body = '';
  try {
    body = await response.text();
  } catch {
    // ignore
  }
  const error = new Error(`${label} failed with HTTP ${response.status}`);
  error.status = response.status;
  error.body = body.slice(0, 300);
  return error;
}

function normaliseUser(user) {
  if (!user || typeof user !== 'object') return null;
  const displayName = user.displayName ?? user.publicName ?? user.name ?? null;
  const accountId = user.accountId ?? null;
  if (!displayName && !accountId) return null;
  return { accountId, displayName: displayName ?? 'Unknown user' };
}

/* ------------------------------------------------------------------ */
/* Jira                                                               */
/* ------------------------------------------------------------------ */

const jira = {
  async getIssue(issueKey) {
    const fields = [
      'summary', 'description', 'labels', 'components', 'issuetype', 'status',
      'created', 'updated', 'creator', 'reporter', 'assignee', 'issuelinks',
      'project', 'parent', 'resolution', 'resolutiondate'
    ].join(',');
    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueKey}?fields=${fields}`, { headers: JSON_HEADERS });
    if (!response.ok) throw await responseError(`Loading Jira issue ${issueKey}`, response);
    return response.json();
  },

  async getComments(issueKey) {
    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueKey}/comment?maxResults=100&orderBy=created`, {
        headers: JSON_HEADERS
      });
    if (!response.ok) throw await responseError(`Loading comments for ${issueKey}`, response);
    const json = await response.json();
    return json.comments ?? [];
  },

  async getChangelog(issueKey) {
    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueKey}/changelog?maxResults=100`, {
        headers: JSON_HEADERS
      });
    if (response.status === 404 || response.status === 400) return [];
    if (!response.ok) throw await responseError(`Loading change history for ${issueKey}`, response);
    const json = await response.json();
    return json.values ?? json.changelog?.histories ?? [];
  },

  async getCurrentUser() {
    const response = await api.asUser().requestJira(route`/rest/api/3/myself`, {
      headers: JSON_HEADERS
    });
    if (!response.ok) return null;
    const json = await response.json();
    return { accountId: json.accountId ?? null, displayName: json.displayName ?? null };
  },

  async searchIssues(jql, { limit = 5, fields = [] } = {}) {
    const fieldsParam = Array.isArray(fields) ? fields.join(',') : String(fields ?? '');
    let response = await api
      .asUser()
      .requestJira(route`/rest/api/3/search/jql?jql=${jql}&fields=${fieldsParam}&maxResults=${limit}`, {
        headers: JSON_HEADERS
      });
    // Older sites may not expose the enhanced /search/jql endpoint yet.
    if (response.status === 404 || response.status === 410) {
      response = await api
        .asUser()
        .requestJira(route`/rest/api/3/search?jql=${jql}&fields=${fieldsParam}&maxResults=${limit}`, {
          headers: JSON_HEADERS
        });
    }
    if (!response.ok) throw await responseError('Searching Jira issues', response);
    const json = await response.json();
    return json.issues ?? [];
  },

  async addComment(issueKey, { adf, text }) {
    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
        method: 'POST',
        headers: JSON_WRITE_HEADERS,
        body: JSON.stringify({ body: adf ?? text })
      });
    if (!response.ok) throw await responseError(`Adding a comment to ${issueKey}`, response);
    const json = await response.json();
    return {
      id: json.id != null ? String(json.id) : null,
      self: json.self ?? null
    };
  },

  async getEntityProperty(issueKey, propertyKey) {
    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`, {
        headers: JSON_HEADERS
      });
    if (response.status === 404) return null;
    if (!response.ok) throw await responseError(`Loading entity property ${propertyKey}`, response);
    const json = await response.json();
    return json.value ?? null;
  },

  async setEntityProperty(issueKey, propertyKey, value) {
    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`, {
        method: 'PUT',
        headers: JSON_WRITE_HEADERS,
        body: JSON.stringify(value)
      });
    if (!response.ok) throw await responseError(`Saving entity property ${propertyKey}`, response);
    return true;
  },

  async createIssue({ projectKey, summary, description, labels = [], issueType = 'Task' }) {
    const payload = {
      fields: {
        project: { key: projectKey },
        summary,
        description,
        issuetype: { name: issueType },
        labels
      }
    };
    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue`, {
        method: 'POST',
        headers: JSON_WRITE_HEADERS,
        body: JSON.stringify(payload)
      });
    if (!response.ok) throw await responseError('Creating the demo issue', response);
    const json = await response.json();
    return { id: json.id ?? null, key: json.key ?? null, self: json.self ?? null };
  }
};

/* ------------------------------------------------------------------ */
/* Confluence                                                         */
/* ------------------------------------------------------------------ */

const PAGE_EXPAND = 'content.body.storage,content.version,content.history,content.metadata.labels';

function absoluteUrl(base, webui) {
  if (!webui) return null;
  return webui.startsWith('http') ? webui : `${base}${webui}`;
}

// REST fallback for the Teamwork Graph: the page's last editor and creator.
function pageContributors(page) {
  const users = [];
  for (const user of [page?.version?.by, page?.history?.createdBy].map(normaliseUser)) {
    if (!user) continue;
    const exists = users.some((item) =>
      user.accountId ? item.accountId === user.accountId : item.displayName === user.displayName
    );
    if (!exists) users.push(user);
  }
  return users;
}

const confluence = {
  /**
   * Run a CQL search and turn up to `maxPages` pages into plain-text docs.
   * The body, version, history and labels are expanded in the search itself,
   * because the v1 `GET /content/{id}` endpoints are no longer available.
   */
  async searchDecisionPages(cql, { limit = 8, maxPages = 6 } = {}) {
    const response = await api
      .asUser()
      .requestConfluence(route`/wiki/rest/api/search?cql=${cql}&limit=${limit}&expand=${PAGE_EXPAND}`, {
        headers: JSON_HEADERS
      });
    if (!response.ok) throw await responseError('Confluence search', response);
    const json = await response.json();
    const base = json?._links?.base ?? '';

    const pages = [];
    const seen = new Set();
    for (const result of json.results ?? []) {
      const page = result?.content;
      if (page?.id == null || seen.has(String(page.id))) continue;
      seen.add(String(page.id));
      if (pages.length >= maxPages) break;

      pages.push({
        id: String(page.id),
        title: page.title ?? 'Confluence page',
        url: absoluteUrl(base, page._links?.webui ?? result?.url),
        text: htmlToText(page.body?.storage?.value ?? ''),
        date: page.version?.when ?? page.history?.createdDate ?? null,
        author: normaliseUser(page.version?.by) ?? normaliseUser(page.history?.createdBy),
        labels: (page.metadata?.labels?.results ?? []).map((label) => label?.name).filter(Boolean),
        contributors: pageContributors(page)
      });
    }
    return pages;
  },

  async findSpace() {
    const response = await api
      .asUser()
      .requestConfluence(route`/wiki/api/v2/spaces?type=global&status=current&limit=25`, {
        headers: JSON_HEADERS
      });
    if (!response.ok) throw await responseError('Listing Confluence spaces', response);
    const json = await response.json();
    const target = (json.results ?? []).find((space) => space?.id != null && space?.key);
    if (!target) return null;
    return { key: target.key, id: String(target.id), name: target.name ?? null };
  },

  async createPage({ spaceId, title, storageHtml, labels = [] }) {
    const response = await api
      .asUser()
      .requestConfluence(route`/wiki/api/v2/pages`, {
        method: 'POST',
        headers: JSON_WRITE_HEADERS,
        body: JSON.stringify({
          spaceId,
          status: 'current',
          title,
          body: { representation: 'storage', value: storageHtml }
        })
      });
    if (!response.ok) throw await responseError(`Creating Confluence page "${title}"`, response);
    const json = await response.json();

    if (json?.id != null && labels.length > 0) {
      try {
        // Confluence v2 has no "add label" endpoint, so labels still use v1.
        const labelResponse = await api
          .asUser()
          .requestConfluence(route`/wiki/rest/api/content/${json.id}/label`, {
            method: 'POST',
            headers: JSON_WRITE_HEADERS,
            body: JSON.stringify(labels.map((name) => ({ prefix: 'global', name })))
          });
        if (!labelResponse.ok) throw await responseError('Labelling the page', labelResponse);
      } catch (error) {
        // Labels are a nice-to-have; the page body still mentions the issue key.
        console.warn(`[decision-trail] ${error.message}`);
      }
    }

    return {
      id: json?.id != null ? String(json.id) : null,
      title: json?.title ?? title,
      url: absoluteUrl(json?._links?.base ?? '', json?._links?.webui)
    };
  }
};

/* ------------------------------------------------------------------ */
/* Teamwork Graph (curated queries, read-only, as the invoking user)  */
/* ------------------------------------------------------------------ */

export const PAGE_CONTRIBUTORS_QUERY = `query decisiontrail_PageContributors($pageId: ID!) {
  confluencePageContributors(id: $pageId, first: 25) {
    edges {
      node {
        ... on AtlassianUser {
          id
          accountId
          name
        }
      }
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}`;

// No `kinds` argument on purpose: the gateway answers any `kinds` filter with
// "In evaluation not implemented yet", while the unfiltered query works.
export const RELATED_ITEMS_QUERY = `query decisiontrail_IssueNeighbours($issueId: ID!) {
  jiraWorkItemHierarchy(id: $issueId, first: 25) {
    edges {
      node {
        ... on JiraWorkItem {
          id
          key
          summary
          webUrl
          assignee {
            name
          }
          reporter {
            name
          }
          status {
            name
          }
        }
      }
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}`;

const teamworkGraph = {
  /**
   * Query the Teamwork Graph for page contributors and adjacent work owners.
   * Returns `{ used: false, skipped: true, ... }` when no cloudId is available
   * or every query fails — the service then falls back to Jira/Confluence REST.
   */
  async getContextPeople({ cloudId, issueId, issueKey, pageIds = [] } = {}) {
    if (!cloudId) {
      return {
        used: false,
        skipped: true,
        people: [],
        teamLeadAccountIds: [],
        warnings: ['Teamwork Graph skipped: cloudId is not available in this invocation context.'],
        reason: 'Teamwork Graph needs the site cloudId; using Jira and Confluence REST history instead.'
      };
    }

    const people = [];
    const warnings = [];
    let attempted = 0;
    let succeeded = 0;

    const runQuery = async (query, variables, operationName) => {
      const response = await api
        .asUser()
        .requestTeamworkGraph(query, variables, operationName);
      if (!response.ok) throw await responseError(`Teamwork Graph ${operationName}`, response);
      const json = await response.json();
      if (Array.isArray(json.errors) && json.errors.length > 0) {
        const messages = json.errors.map((error) => error?.message).filter(Boolean);
        if (messages.length > 0) warnings.push(`Teamwork Graph ${operationName}: ${messages.join('; ')}`);
      }
      return json.data ?? {};
    };

    for (const pageId of (pageIds ?? []).slice(0, 5)) {
      attempted += 1;
      try {
        const pageAri = `ari:cloud:confluence:${cloudId}:page/${pageId}`;
        const data = await runQuery(
          PAGE_CONTRIBUTORS_QUERY,
          { pageId: pageAri },
          'decisiontrail_PageContributors'
        );
        const connection = data?.confluencePageContributors;
        if (!connection) {
          throw new Error('response did not include confluencePageContributors');
        }
        succeeded += 1;
        for (const edge of connection.edges ?? []) {
          const node = edge?.node;
          if (!node) continue;
          const name = node.name ?? node.displayName ?? null;
          const accountId = node.accountId ?? null;
          if (!name && !accountId) continue;
          people.push({
            accountId,
            name: name ?? 'Contributor',
            reason: 'Confluence page contributor'
          });
        }
      } catch (error) {
        warnings.push(`Teamwork Graph page contributors unavailable for page ${pageId}: ${error.message}`);
      }
    }

    if (issueId) {
      const issueAri = `ari:cloud:jira:${cloudId}:issue/${issueId}`;
      attempted += 1;
      try {
        const data = await runQuery(
          RELATED_ITEMS_QUERY,
          { issueId: issueAri },
          'decisiontrail_IssueNeighbours'
        );
        const connection = data?.jiraWorkItemHierarchy;
        if (!connection) {
          throw new Error('response did not include jiraWorkItemHierarchy');
        }
        succeeded += 1;
        for (const edge of connection.edges ?? []) {
          const node = edge?.node;
          if (!node) continue;
          const label = node.key
            ? `${node.key}${node.summary ? `: ${node.summary}` : ''}`
            : 'a related work item';
          for (const user of [node.assignee, node.reporter]) {
            const name = user?.name ?? null;
            if (!name) continue;
            people.push({ accountId: null, name, reason: `Related work ${label}` });
          }
        }
      } catch (error) {
        warnings.push(
          `Teamwork Graph related work unavailable for ${issueKey ?? 'this issue'}: ${error.message}`
        );
      }
    }

    if (attempted === 0 || succeeded === 0) {
      return {
        used: false,
        skipped: true,
        people: [],
        teamLeadAccountIds: [],
        warnings,
        reason:
          warnings[warnings.length - 1] ??
          'Teamwork Graph returned no usable response; using Jira and Confluence REST history instead.'
      };
    }

    const uniquePeople = [];
    const seen = new Set();
    for (const person of people) {
      const key = person.accountId ? `acc:${person.accountId}` : `name:${String(person.name).toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      uniquePeople.push(person);
    }

    return {
      used: true,
      people: uniquePeople,
      teamLeadAccountIds: [],
      warnings
    };
  }
};

/**
 * Create the Forge-backed adapter set consumed by createHandlers().
 */
export function createForgeAdapters() {
  return { jira, confluence, teamworkGraph };
}
