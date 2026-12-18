import test from 'node:test';
import assert from 'node:assert/strict';

import ResolverModule from '@forge/resolver';
import { createHandlers, resolveIssueKey } from '../src/handlers.js';
import { InputError } from '../src/core/decisionService.js';
import { MCP_TOOL_DEFINITIONS } from '../src/core/mcpTools.js';
import * as indexModule from '../src/index.js';
import { createFakeEnv } from './helpers/fakeAdapters.js';
import { NOW } from './fixtures/sampleData.js';

const Resolver = ResolverModule?.default ?? ResolverModule;
const CONTEXT = { cloudId: 'cloud-1', siteUrl: 'https://demo.atlassian.net', accountId: 'acc-jane' };

function makeHandlers(env = createFakeEnv()) {
  return { env, handlers: createHandlers({ adapters: env.adapters, now: () => NOW }) };
}

test('resolveIssueKey reads explicit input and Rovo context payloads', () => {
  assert.equal(resolveIssueKey({ issueKey: 'pay-412' }), 'PAY-412');
  assert.equal(resolveIssueKey({ context: { jira: { issueKey: 'PAY-412' } } }), 'PAY-412');
  assert.equal(resolveIssueKey({}, { jira: { issueKey: 'PAY-413' } }), 'PAY-413');
  assert.equal(resolveIssueKey({}, { extension: { issue: { key: 'PAY-414' } } }), 'PAY-414');
  assert.equal(resolveIssueKey({}, {}), null);
});

test('the @forge/resolver definitions expose getTrail, recordDecision, and loadDemoData', async () => {
  const { handlers } = makeHandlers();
  const resolver = new Resolver();
  for (const [functionKey, callback] of Object.entries(handlers.resolverMethods)) {
    resolver.define(functionKey, callback);
  }
  const definitions = resolver.getDefinitions();

  const trail = await definitions(
    { call: { functionKey: 'getTrail', payload: { issueKey: 'PAY-412' } }, context: { cloudId: 'cloud-1' } },
    { principal: { accountId: 'acc-jane' } }
  );
  assert.equal(trail.ok, true);
  assert.equal(trail.issueKey, 'PAY-412');
  assert.equal(trail.decisions.length, 3);
  assert.equal(trail.teamworkGraph.used, true);

  const recorded = await definitions(
    {
      call: {
        functionKey: 'recordDecision',
        payload: { issueKey: 'PAY-412', decision: 'Use exponential backoff with jitter', rationale: 'Avoids retry storms.' }
      },
      context: {}
    },
    { principal: { accountId: 'acc-jane' } }
  );
  assert.equal(recorded.ok, true);
  assert.equal(recorded.commentId, '30001');
  assert.match(recorded.url, /focusedCommentId=30001$/);

  const demo = await definitions(
    {
      call: { functionKey: 'loadDemoData', payload: {} },
      context: { cloudId: 'cloud-1', extension: { project: { key: 'PAY' } } }
    },
    { principal: { accountId: 'acc-jane' } }
  );
  assert.equal(demo.ok, true);
  assert.equal(demo.issueKey, 'PAY-900');
  assert.equal(demo.created.comments, 3);
  assert.equal(demo.created.pages.length, 2);
});

test('Rovo action handlers accept inputs and issue context', async () => {
  const { handlers } = makeHandlers();

  const viaInput = await handlers.getTrail({ issueKey: 'PAY-412' }, CONTEXT);
  assert.equal(viaInput.ok, true);
  assert.equal(viaInput.decisions.length, 3);

  // Rovo passes the in-view issue in payload.context.jira.issueKey (and/or context.jira.issueKey).
  const viaContext = await handlers.getTrail(
    { context: { cloudId: 'cloud-1', jira: { issueKey: 'PAY-412', projectKey: 'PAY' } } },
    { accountId: 'acc-jane' }
  );
  assert.equal(viaContext.ok, true);
  assert.equal(viaContext.issueKey, 'PAY-412');
  assert.equal(viaContext.teamworkGraph.used, true);

  const search = await handlers.searchDecisions({ query: 'queue' }, { accountId: 'acc-jane' });
  assert.equal(search.ok, true);
  assert.ok(search.count >= 3);

  const recorded = await handlers.recordDecision(
    { issueKey: 'PAY-412', decision: 'Retry only idempotent requests', rationale: 'Non-idempotent calls must not be replayed.' },
    { accountId: 'acc-jane' }
  );
  assert.equal(recorded.ok, true);
  assert.equal(recorded.issueKey, 'PAY-412');
  assert.equal(recorded.recordedBy, 'Min Park');

  await assert.rejects(() => handlers.getTrail({}, {}), InputError);
  await assert.rejects(() => handlers.recordDecision({ decision: 'No issue' }, {}), InputError);
});

test('MCP toolset lists the three tools and maps them to the manifest action keys', () => {
  const { handlers } = makeHandlers();
  const tools = handlers.mcp.listTools();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['get_decision_trail', 'search_decisions', 'record_decision']
  );
  assert.deepEqual(
    MCP_TOOL_DEFINITIONS.map((tool) => tool.actionKey),
    ['get-decision-trail', 'search-decisions', 'record-decision']
  );
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool.description.length > 30);
    assert.ok(Array.isArray(tool.inputSchema.required));
  }
  assert.deepEqual(tools[0].inputSchema.required, ['issueKey']);
  assert.deepEqual(tools[1].inputSchema.required, ['query']);
  assert.deepEqual(tools[2].inputSchema.required, ['issueKey', 'decision']);
});

test('MCP callTool returns structured success results for all three tools', async () => {
  const { handlers } = makeHandlers();
  const { mcp } = handlers;

  const trail = await mcp.callTool('get_decision_trail', { issueKey: 'PAY-412' }, CONTEXT);
  assert.equal(trail.isError, false);
  assert.equal(trail.structuredContent.issueKey, 'PAY-412');
  assert.equal(trail.structuredContent.decisions.length, 3);
  assert.equal(trail.content[0].type, 'text');
  assert.equal(JSON.parse(trail.content[0].text).issueKey, 'PAY-412');

  // Manifest action-key aliases also resolve to the same tool.
  const alias = await mcp.callTool('get-decision-trail', { issueKey: 'PAY-412' }, CONTEXT);
  assert.equal(alias.isError, false);
  assert.equal(alias.structuredContent.issueKey, 'PAY-412');

  const search = await mcp.callTool('search_decisions', { query: 'queue', limit: 5 }, CONTEXT);
  assert.equal(search.isError, false);
  assert.equal(search.structuredContent.query, 'queue');
  assert.ok(search.structuredContent.results.length >= 1);
  assert.ok(search.structuredContent.results.length <= 5);

  const recorded = await mcp.callTool(
    'record_decision',
    { issueKey: 'PAY-412', decision: 'Drop managed queue service', rationale: 'Cheaper and lower latency.' },
    CONTEXT
  );
  assert.equal(recorded.isError, false);
  assert.equal(recorded.structuredContent.ok, true);
  assert.equal(recorded.structuredContent.commentId, '30001');
  assert.match(recorded.structuredContent.url, /focusedCommentId=30001$/);
});

test('MCP callTool validates arguments and returns MCP error results', async () => {
  const { handlers } = makeHandlers();
  const { mcp } = handlers;

  const missingIssue = await mcp.callTool('get_decision_trail', {}, CONTEXT);
  assert.equal(missingIssue.isError, true);
  assert.match(missingIssue.content[0].text, /Missing required input "issueKey"/);

  const missingDecision = await mcp.callTool('record_decision', { issueKey: 'PAY-412' }, CONTEXT);
  assert.equal(missingDecision.isError, true);
  assert.match(missingDecision.content[0].text, /Missing required input "decision"/);

  const badType = await mcp.callTool('search_decisions', { query: 'queue', limit: 'five' }, CONTEXT);
  assert.equal(badType.isError, true);
  assert.match(badType.content[0].text, /must be an integer/);

  const badLimit = await mcp.callTool('search_decisions', { query: 'queue', limit: 99 }, CONTEXT);
  assert.equal(badLimit.isError, true);
  assert.match(badLimit.content[0].text, /at most 50/);

  const unknownInput = await mcp.callTool('get_decision_trail', { issueKey: 'PAY-412', foo: 'bar' }, CONTEXT);
  assert.equal(unknownInput.isError, true);
  assert.match(unknownInput.content[0].text, /Unknown input "foo"/);

  const unknownTool = await mcp.callTool('drop_database', {}, CONTEXT);
  assert.equal(unknownTool.isError, true);
  assert.match(unknownTool.content[0].text, /Unknown Decision Trail tool/);

  const invalidKey = await mcp.callTool('get_decision_trail', { issueKey: 'not-a-key' }, CONTEXT);
  assert.equal(invalidKey.isError, true);
  assert.match(invalidKey.content[0].text, /valid Jira issue key/);

  const notFound = await mcp.callTool('get_decision_trail', { issueKey: 'ZZZ-999' }, CONTEXT);
  assert.equal(notFound.isError, true);
  assert.match(notFound.content[0].text, /was not found/);
});

test('src/index.js exports the Forge entrypoints wired in the manifest', () => {
  assert.equal(typeof indexModule.handler, 'function');
  assert.equal(typeof indexModule.getTrail, 'function');
  assert.equal(typeof indexModule.searchDecisions, 'function');
  assert.equal(typeof indexModule.recordDecision, 'function');
  assert.equal(typeof indexModule.loadDemoData, 'function');
  assert.equal(typeof indexModule.handlers, 'object');
});
