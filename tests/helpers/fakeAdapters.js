/**
 * In-memory Jira / Confluence / Teamwork Graph adapters for tests.
 * They mimic the shapes returned by the Forge REST calls closely enough to
 * exercise the real extraction service end to end.
 */

import { htmlToText } from '../../src/core/text.js';
import {
  NOW,
  USERS,
  sampleChangelog,
  sampleComments,
  sampleIssue,
  samplePages,
  sampleTwgResult
} from '../fixtures/sampleData.js';

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function textFromAdfOrString(value) {
  if (typeof value === 'string') return value;
  if (!value || !Array.isArray(value.content)) return '';
  return value.content
    .map((node) => (Array.isArray(node.content) ? node.content.map((child) => child.text ?? '').join('') : ''))
    .join('\n');
}

/**
 * @param {{
 *   issue?: object, comments?: Array<object>, changelog?: Array<object>, pages?: Array<object>,
 *   twgResult?: object, twgError?: Error|null, confluenceError?: Error|null,
 *   jiraSearchError?: Error|null, now?: Date
 * }} [options]
 */
export function createFakeEnv(options = {}) {
  const now = options.now ?? NOW;
  const issue = options.issue ?? sampleIssue();
  const comments = options.comments ?? sampleComments();
  const changelog = options.changelog ?? sampleChangelog();
  const pages = options.pages ?? samplePages();
  const twgResult = options.twgResult ?? sampleTwgResult();

  const store = {
    issues: new Map([[issue.key, clone(issue)]]),
    comments: new Map([[issue.key, clone(comments)]]),
    changelog: new Map([[issue.key, clone(changelog)]]),
    properties: new Map(),
    pages: clone(pages),
    calls: [],
    nextCommentId: 30001,
    nextIssueId: 10042,
    nextPageId: 9100,
    demoIssueCounter: 900,
    currentUser: USERS.min
  };

  const jira = {
    async getIssue(key) {
      store.calls.push(['jira.getIssue', key]);
      if (!store.issues.has(key)) {
        const error = new Error(`Issue ${key} does not exist`);
        error.status = 404;
        throw error;
      }
      return clone(store.issues.get(key));
    },

    async getComments(key) {
      store.calls.push(['jira.getComments', key]);
      return clone(store.comments.get(key) ?? []);
    },

    async getChangelog(key) {
      store.calls.push(['jira.getChangelog', key]);
      return clone(store.changelog.get(key) ?? []);
    },

    async getCurrentUser() {
      store.calls.push(['jira.getCurrentUser']);
      return clone(store.currentUser);
    },

    async addComment(key, { adf, text }) {
      store.calls.push(['jira.addComment', key]);
      const id = String(store.nextCommentId++);
      const comment = {
        id,
        author: store.currentUser,
        created: now.toISOString(),
        updated: now.toISOString(),
        body: adf ?? text
      };
      if (!store.comments.has(key)) store.comments.set(key, []);
      store.comments.get(key).push(comment);
      const issueRecord = store.issues.get(key);
      const numericId = issueRecord?.id ?? '10041';
      return {
        id,
        self: `https://demo.atlassian.net/rest/api/3/issue/${numericId}/comment/${id}`
      };
    },

    async getEntityProperty(key, propertyKey) {
      store.calls.push(['jira.getEntityProperty', key, propertyKey]);
      return clone(store.properties.get(`${key}:${propertyKey}`) ?? null);
    },

    async setEntityProperty(key, propertyKey, value) {
      store.calls.push(['jira.setEntityProperty', key, propertyKey]);
      store.properties.set(`${key}:${propertyKey}`, clone(value));
      return true;
    },

    async createIssue({ projectKey, summary, description, labels }) {
      store.calls.push(['jira.createIssue', projectKey]);
      const id = String(store.nextIssueId++);
      const number = store.demoIssueCounter++;
      const key = `${projectKey}-${number}`;
      const created = {
        id,
        key,
        self: `https://demo.atlassian.net/rest/api/3/issue/${id}`,
        fields: {
          summary,
          description,
          labels: labels ?? [],
          components: [],
          issuetype: { name: 'Task' },
          status: { name: 'To Do' },
          created: now.toISOString(),
          updated: now.toISOString(),
          creator: store.currentUser,
          reporter: store.currentUser,
          assignee: null,
          issuelinks: [],
          project: { key: projectKey }
        }
      };
      store.issues.set(key, created);
      store.comments.set(key, []);
      store.changelog.set(key, []);
      return { id, key, self: created.self };
    },

    async searchIssues(jql, { limit = 5, fields = [] } = {}) {
      store.calls.push(['jira.searchIssues', jql]);
      if (options.jiraSearchError) throw options.jiraSearchError;
      const match = jql.match(/text ~ "((?:[^"\\]|\\.)*)"/i);
      const query = match ? match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\') : '';
      const results = [];
      for (const [key, record] of store.issues) {
        const commentList = store.comments.get(key) ?? [];
        const haystack = [
          record.fields?.summary ?? '',
          textFromAdfOrString(record.fields?.description),
          ...commentList.map((comment) => textFromAdfOrString(comment.body))
        ]
          .join('\n')
          .toLowerCase();
        if (!query || haystack.includes(query.toLowerCase())) {
          const copy = clone(record);
          if (fields.includes('comment')) {
            copy.fields.comment = { comments: clone(commentList) };
          }
          results.push(copy);
        }
        if (results.length >= limit) break;
      }
      return results;
    }
  };

  const confluence = {
    async searchDecisionPages(cql, { limit = 8, maxPages = 6 } = {}) {
      store.calls.push(['confluence.searchDecisionPages', cql, limit, maxPages]);
      if (options.confluenceError) throw options.confluenceError;
      return clone(store.pages).slice(0, maxPages);
    },

    async findSpace() {
      store.calls.push(['confluence.findSpace']);
      if (options.confluenceError) throw options.confluenceError;
      return { key: 'PAY', id: 'space-1', name: 'Payments' };
    },

    async createPage({ spaceKey, title, storageHtml, labels = [] }) {
      store.calls.push(['confluence.createPage', spaceKey, title]);
      if (options.confluenceError) throw options.confluenceError;
      const id = String(store.nextPageId++);
      const page = {
        id,
        title,
        url: `https://demo.atlassian.net/wiki/spaces/${spaceKey}/pages/${id}`,
        date: now.toISOString(),
        author: store.currentUser,
        labels,
        contributors: [store.currentUser],
        text: htmlToText(storageHtml)
      };
      store.pages.push(page);
      return { id, title, url: page.url };
    }
  };

  const teamworkGraph = {
    async getContextPeople({ cloudId, issueId, issueKey, pageIds } = {}) {
      store.calls.push(['teamworkGraph.getContextPeople', { cloudId, issueId, issueKey, pageIds }]);
      if (options.twgError) throw options.twgError;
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
      return clone(twgResult);
    }
  };

  return { store, adapters: { jira, confluence, teamworkGraph }, now };
}
