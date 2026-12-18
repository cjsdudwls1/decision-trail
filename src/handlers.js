/**
 * Shared handlers for the three surfaces of Decision Trail:
 *   1. the Jira issue panel (Custom UI resolver methods)
 *   2. Rovo agent actions (rovo:action functions)
 *   3. MCP tools (rovo:mcp exposes the same actions as tools)
 *
 * Everything is wired by dependency injection so tests can run the full logic
 * against in-memory Jira/Confluence/Teamwork Graph adapters without a site.
 */

import { createDecisionService } from './core/decisionService.js';
import { createMcpToolset, MCP_TOOL_DEFINITIONS } from './core/mcpTools.js';

/**
 * Resolve an issue key from explicit input or from the surrounding app context.
 * Rovo actions pass `payload.context.jira.issueKey` when invoked on an issue;
 * MCP clients always pass `issueKey` explicitly.
 * @param {object} payload
 * @param {object} context
 * @returns {string|null}
 */
export function resolveIssueKey(payload = {}, context = {}) {
  const candidates = [
    payload?.issueKey,
    payload?.context?.jira?.issueKey,
    context?.jira?.issueKey,
    context?.extension?.issue?.key,
    context?.issueKey
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim().toUpperCase();
    }
  }
  return null;
}

/**
 * @param {{adapters: {jira: object, confluence?: object, teamworkGraph?: object}, now?: Function|Date|string, logger?: object}} params
 */
export function createHandlers({ adapters, now, logger } = {}) {
  if (!adapters?.jira) {
    throw new Error('createHandlers requires adapters.jira.');
  }

  const service = createDecisionService({
    jira: adapters.jira,
    confluence: adapters.confluence,
    teamworkGraph: adapters.teamworkGraph,
    now,
    logger
  });

  /** Rovo action `get-decision-trail` and MCP tool `get_decision_trail`. */
  async function getTrail(payload = {}, context = {}) {
    const invocationContext = {
      ...(context ?? {}),
      cloudId: context?.cloudId ?? payload?.context?.cloudId ?? null
    };
    return service.getDecisionTrail(resolveIssueKey(payload, context), {
      context: invocationContext
    });
  }

  /** Rovo action `search-decisions` and MCP tool `search_decisions`. */
  async function searchDecisions(payload = {}, context = {}) {
    const options = { context: context ?? {} };
    if (Number.isInteger(payload?.limit)) options.limit = payload.limit;
    return service.searchDecisions(payload?.query, options);
  }

  /** Rovo action `record-decision` and MCP tool `record_decision`. */
  async function recordDecision(payload = {}, context = {}) {
    return service.recordDecision(
      {
        issueKey: resolveIssueKey(payload, context),
        decision: payload?.decision,
        rationale: payload?.rationale,
        recordedBy: payload?.recordedBy
      },
      context ?? {}
    );
  }

  /** Resolver method used by the "Load demo data" button. */
  async function loadDemoData(payload = {}, context = {}) {
    return service.loadDemoData(
      {
        projectKey: payload?.projectKey ?? context?.extension?.project?.key,
        siteUrl: payload?.siteUrl ?? context?.siteUrl
      },
      context ?? {}
    );
  }

  /** Methods exposed to the Custom UI panel through @forge/resolver. */
  const resolverMethods = {
    getTrail: async ({ payload = {}, context = {} } = {}) => getTrail(payload, context),
    searchDecisions: async ({ payload = {}, context = {} } = {}) => searchDecisions(payload, context),
    recordDecision: async ({ payload = {}, context = {} } = {}) => recordDecision(payload, context),
    loadDemoData: async ({ payload = {}, context = {} } = {}) => loadDemoData(payload, context)
  };

  const mcp = createMcpToolset({ getTrail, searchDecisions, recordDecision });

  return {
    service,
    getTrail,
    searchDecisions,
    recordDecision,
    loadDemoData,
    resolverMethods,
    mcp,
    mcpTools: MCP_TOOL_DEFINITIONS
  };
}
