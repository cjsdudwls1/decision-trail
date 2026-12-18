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

async function fetchPageContributors(contentId, page) {
  const users = [];
  const add = (user) => {
    const normalised = normaliseUser(user);
    if (!normalised) return;
    const exists = users.some(
      (item) =>
        (normalised.accountId && item.accountId === normalised.accountId) ||
        (!normalised.accountId && item.displayName === normalised.displayName)
    );
    if (!exists) users.push(normalised);
  };

  // Reliable REST fallback: the page's last editor and creator.
  add(page?.version?.by);
  add(page?.history?.createdBy);

  try {
    const historyResponse = await api
      .asUser()
      .requestConfluence(route`/wiki/rest/api/content/${contentId}/history?expand=contributors`, {
        headers: JSON_HEADERS
      });
    if (historyResponse.ok) {
      const history = await historyResponse.json();
      const contributors = history?.contributors;
      if (Array.isArray(contributors)) {
        contributors.forEach(add);
      } else if (contributors && typeof contributors === 'object') {
        const nestedUsers = contributors.users;
        if (Array.isArray(nestedUsers)) nestedUsers.forEach(add);
        else if (nestedUsers && typeof nestedUsers === 'object') {
          Object.values(nestedUsers).forEach((entry) => {
            if (Array.isArray(entry)) entry.forEach(add);
            else add(entry);
          });
        }
        if (Array.isArray(contributors.publishers)) contributors.publishers.forEach(add);
      }
      add(history?.createdBy);
      add(history?.ownedBy);
    }
  } catch {
    // Keep the version editor / creator fallback.
  }

  return users.slice(0, 15);
}

const confluence = {
  /**
   * Run a CQL search and hydrate up to `maxPages` pages into plain-text docs.
   */
  async searchDecisionPages(cql, { limit = 8, maxPages = 6 } = {}) {
    const searchResponse = await api
      .asUser()
      .requestConfluence(route`/wiki/rest/api/search?cql=${cql}&limit=${limit}&expand=content.version`, {
        headers: JSON_HEADERS
      });
    if (!searchResponse.ok) throw await responseError('Confluence search', searchResponse);
    const searchJson = await searchResponse.json();
    const results = searchJson.results ?? [];

    const pages = [];
    const seen = new Set();

    for (const result of results) {
      const contentId = result?.content?.id ?? result?.contentId;
      if (!contentId || seen.has(String(contentId))) continue;
      seen.add(String(contentId));
      if (pages.length >= maxPages) break;

      try {
        const pageResponse = await api
          .asUser()
          .requestConfluence(
            route`/wiki/rest/api/content/${contentId}?expand=body.storage,version,history,metadata.labels`,
            { headers: JSON_HEADERS }
          );
        if (!pageResponse.ok) continue;
        const page = await pageResponse.json();

        const base = page?._links?.base ?? '';
        const webui = page?._links?.webui ?? result?.url ?? '';
        const url = webui ? (webui.startsWith('http') ? webui : `${base}${webui}`) : null;
        const author =
          normaliseUser(page?.version?.by) ??
          normaliseUser(page?.history?.createdBy) ??
          normaliseUser(result?.content?.version?.by);
        const date =
          page?.version?.when ?? page?.history?.createdDate ?? result?.content?.version?.when ?? null;
        const labels = (page?.metadata?.labels?.results ?? []).map((label) => label?.name).filter(Boolean);
        const contributors = await fetchPageContributors(contentId, page);

        pages.push({
          id: String(contentId),
          title: page?.title ?? result?.content?.title ?? 'Confluence page',
          url,
          text: htmlToText(page?.body?.storage?.value ?? ''),
          date,
          author,
          labels,
          contributors
        });
      } catch {
        // Skip a page that cannot be loaded; the rest of the trail still renders.
      }
    }

    return pages;
  },

  async findSpace() {
    const response = await api
      .asUser()
      .requestConfluence(route`/wiki/rest/api/space?limit=50`, { headers: JSON_HEADERS });
    if (!response.ok) throw await responseError('Listing Confluence spaces', response);
    const json = await response.json();
    const spaces = (json.results ?? []).filter((space) => space?.key);
    const target =
      spaces.find((space) => space.type === 'global') ??
      spaces.find((space) => !String(space.key).startsWith('~')) ??
      null;
    if (!target) return null;
    return { key: target.key, id: target.id ?? null, name: target.name ?? null };
  },

  async createPage({ spaceKey, title, storageHtml, labels = [] }) {
    const payload = {
      type: 'page',
      title,
      space: { key: spaceKey },
      body: { storage: { value: storageHtml, representation: 'storage' } }
    };
    const response = await api
      .asUser()
      .requestConfluence(route`/wiki/rest/api/content`, {
        method: 'POST',
        headers: JSON_WRITE_HEADERS,
        body: JSON.stringify(payload)
      });
    if (!response.ok) throw await responseError(`Creating Confluence page "${title}"`, response);
    const json = await response.json();

    const base = json?._links?.base ?? '';
    const webui = json?._links?.webui ?? '';
    const url = webui ? (webui.startsWith('http') ? webui : `${base}${webui}`) : null;

    if (json?.id != null && labels.length > 0) {
      try {
        await api
          .asUser()
          .requestConfluence(route`/wiki/rest/api/content/${json.id}/label`, {
            method: 'POST',
            headers: JSON_WRITE_HEADERS,
            body: JSON.stringify(labels.map((name) => ({ prefix: 'global', name })))
          });
      } catch {
        // Labels are a nice-to-have; the page body still mentions the issue key.
      }
    }

    return { id: json?.id != null ? String(json.id) : null, title: json?.title ?? title, url };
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

export const RELATED_ITEMS_QUERY = `query decisiontrail_IssueNeighbours($issueId: ID!) {
  jiraWorkItemHierarchy(id: $issueId, kinds: [LINKED, BLOCKED_BY, BLOCKS], first: 25) {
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
      attempted += 1;
      try {
        const issueAri = `ari:cloud:jira:${cloudId}:issue/${issueId}`;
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
        warnings.push(`Teamwork Graph related work unavailable for ${issueKey ?? 'this issue'}: ${error.message}`);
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
