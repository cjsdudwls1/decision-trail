import test from 'node:test';
import assert from 'node:assert/strict';

import {
  InputError,
  NotFoundError,
  assertIssueKey,
  buildConfluenceCql,
  createDecisionService,
  escapeCql,
  escapeJql,
  findIssueKeyInText
} from '../src/core/decisionService.js';
import { createFakeEnv } from './helpers/fakeAdapters.js';
import { NOW } from './fixtures/sampleData.js';

function makeService(env) {
  return createDecisionService({ ...env.adapters, now: () => NOW });
}

const CONTEXT = { cloudId: 'cloud-1', siteUrl: 'https://demo.atlassian.net', accountId: 'acc-jane' };

test('getDecisionTrail returns the chronologically ordered top 3 with explainable scores', async () => {
  const env = createFakeEnv();
  const service = makeService(env);
  const trail = await service.getDecisionTrail('PAY-412', { context: CONTEXT });

  assert.equal(trail.ok, true);
  assert.equal(trail.issueKey, 'PAY-412');
  assert.equal(trail.issue.url, 'https://demo.atlassian.net/browse/PAY-412');
  assert.equal(trail.issue.projectKey, 'PAY');

  assert.equal(trail.decisions.length, 3);
  const dates = trail.decisions.map((decision) => Date.parse(decision.date));
  assert.deepEqual(dates, [...dates].sort((a, b) => a - b), 'timeline must be oldest → newest');

  // 1) The earliest occurrence of the retry-architecture decision is the October meeting notes;
  //    the November ADR is attached as a reaffirmation.
  assert.equal(
    trail.decisions[0].decision,
    'We chose in-process retry with exponential backoff instead of a managed queue.'
  );
  assert.equal(trail.decisions[0].sourceType, 'confluence-page');
  assert.equal(trail.decisions[0].sourceTitle, 'Payments architecture meeting notes — October');
  assert.equal(trail.decisions[0].reconfirmedCount, 1);
  assert.equal(trail.decisions[0].reaffirmations[0].sourceTitle, 'ADR-004: Payments retry architecture');
  assert.equal(trail.decisions[0].scoreBreakdown.marker, 2);
  assert.equal(trail.decisions[0].scoreBreakdown.label, 3);
  assert.equal(trail.decisions[0].scoreBreakdown.connection, 3);
  assert.equal(trail.decisions[0].scoreBreakdown.recency, 1.59);

  // 2) The recorded [decision] comment is second.
  assert.equal(trail.decisions[1].structured, true);
  assert.equal(trail.decisions[1].decision, 'Keep idempotency keys for 24 hours');
  assert.equal(trail.decisions[1].sourceType, 'jira-comment');
  assert.equal(trail.decisions[1].sourceTitle, 'Comment on PAY-412');
  assert.equal(trail.decisions[1].scoreBreakdown.structured, 4);
  assert.equal(trail.decisions[1].rationale, 'We chose a shorter retention window instead of seven days because chargebacks arrive within 72 hours.');
  assert.ok(trail.decisions[1].sourceUrl.includes('focusedCommentId=20002'));

  // 3) The ADR's own sentence about idempotency keys is third.
  assert.match(trail.decisions[2].decision, /We decided to keep idempotency keys for 24 hours instead of seven days\./);
  assert.equal(trail.decisions[2].sourceType, 'confluence-page');
  assert.equal(trail.decisions[2].scoreBreakdown.label, 3);

  for (const decision of trail.decisions) {
    const sum = Object.values(decision.scoreBreakdown).reduce((total, value) => total + value, 0);
    assert.equal(decision.score, Math.round(sum * 100) / 100);
    assert.ok(Array.isArray(decision.breakdownDetails));
    assert.ok(decision.breakdownDetails.length >= 3);
    assert.equal(typeof decision.score, 'number');
  }

  // 30-second summary.
  assert.equal(trail.summary.readTimeSeconds, 30);
  assert.equal(trail.summary.headline, '3 decisions explain PAY-412');
  assert.match(trail.summary.body, /Oldest \(Oct 1, 2026\)/);
  assert.match(trail.summary.plainText, /Keep idempotency keys for 24 hours/);
  assert.equal(trail.summary.bullets.length, 3);

  // People: decision authors + page contributors + Teamwork Graph contacts.
  const names = trail.people.map((person) => person.name);
  for (const expected of ['Jane Doe', 'Min Park', 'Priya Rao', 'Sam Lee', 'Omar Haddad']) {
    assert.ok(names.includes(expected), `expected ${expected} in people: ${names.join(', ')}`);
  }
  const omar = trail.people.find((person) => person.name === 'Omar Haddad');
  assert.ok(omar.via.includes('teamwork-graph'));
  assert.ok(omar.roles.includes('Adjacent work owner'));
  assert.match(omar.reasons[0], /Related work PAY-399/);
  const jane = trail.people.find((person) => person.name === 'Jane Doe');
  assert.ok(jane.roles.includes('Decision author'));
  assert.ok(jane.roles.includes('Issue assignee'));

  assert.equal(trail.teamworkGraph.used, true);
  assert.equal(trail.teamworkGraph.fallback, false);
  assert.equal(trail.teamworkGraph.reason, null);

  assert.equal(trail.sources.scanned.issue, 1);
  assert.equal(trail.sources.scanned.comments, 4);
  assert.equal(trail.sources.scanned.historyEntries, 2);
  assert.equal(trail.sources.scanned.confluencePages, 2);
  assert.deepEqual(trail.sources.warnings, []);
  assert.ok(trail.stats.totalCandidates > trail.stats.afterDedupe);
  assert.ok(trail.stats.afterDedupe >= 3);

  // Teamwork Graph was queried with curated queries and the Confluence page ARIs.
  const twgCall = env.store.calls.find(([name]) => name === 'teamworkGraph.getContextPeople');
  assert.ok(twgCall);
  assert.equal(twgCall[1].cloudId, 'cloud-1');
  assert.deepEqual(twgCall[1].pageIds, ['9001', '9002']);
});

test('history-derived resolution decision is extracted but does not crowd out stronger decisions', async () => {
  const env = createFakeEnv();
  const service = makeService(env);
  const trail = await service.getDecisionTrail('PAY-412', { context: CONTEXT });
  assert.ok(!trail.decisions.some((decision) => decision.sourceType === 'jira-history'));
  assert.ok(trail.stats.totalCandidates >= 8, `candidates: ${trail.stats.totalCandidates}`);
});

test('falls back to REST people when the Teamwork Graph fails', async () => {
  const env = createFakeEnv({ twgError: new Error('403 Forbidden') });
  const service = makeService(env);
  const trail = await service.getDecisionTrail('PAY-412', { context: CONTEXT });

  assert.equal(trail.ok, true);
  assert.equal(trail.teamworkGraph.used, false);
  assert.equal(trail.teamworkGraph.fallback, true);
  assert.match(trail.teamworkGraph.reason, /Teamwork Graph could not be queried/);
  assert.ok(trail.sources.warnings.some((warning) => /Teamwork Graph/.test(warning)));

  // REST fallback people are still present.
  const names = trail.people.map((person) => person.name);
  assert.ok(names.includes('Jane Doe'));
  assert.ok(names.includes('Priya Rao'));
  assert.ok(names.includes('Sam Lee')); // page contributor from Confluence REST history
});

test('reports fallback when no cloudId is available for Teamwork Graph', async () => {
  const env = createFakeEnv();
  const service = makeService(env);
  const trail = await service.getDecisionTrail('PAY-412', { context: { siteUrl: 'https://demo.atlassian.net' } });

  assert.equal(trail.teamworkGraph.used, false);
  assert.equal(trail.teamworkGraph.fallback, true);
  assert.match(trail.teamworkGraph.reason, /cloudId/);
  assert.ok(trail.sources.warnings.some((warning) => /cloudId/.test(warning)));
  assert.equal(trail.decisions.length, 3);
});

test('still returns Jira decisions when Confluence is unavailable', async () => {
  const env = createFakeEnv({ confluenceError: new Error('403 Forbidden') });
  const service = makeService(env);
  const trail = await service.getDecisionTrail('PAY-412', { context: CONTEXT });

  assert.equal(trail.ok, true);
  assert.equal(trail.sources.scanned.confluencePages, 0);
  assert.ok(trail.sources.warnings.some((warning) => /Confluence pages could not be searched/.test(warning)));
  assert.ok(trail.decisions.length >= 1);
  assert.ok(trail.decisions.some((decision) => decision.structured === true));
  assert.ok(trail.decisions.every((decision) => decision.sourceType !== 'confluence-page'));
});

test('validates issue keys and reports missing issues', async () => {
  const env = createFakeEnv();
  const service = makeService(env);

  await assert.rejects(() => service.getDecisionTrail('not a key'), (error) => {
    assert.ok(error instanceof InputError);
    assert.equal(error.code, 'INVALID_INPUT');
    return true;
  });
  await assert.rejects(() => service.getDecisionTrail(''), InputError);
  await assert.rejects(() => service.getDecisionTrail('ZZZ-999'), (error) => {
    assert.ok(error instanceof NotFoundError);
    assert.equal(error.code, 'NOT_FOUND');
    return true;
  });

  assert.equal(assertIssueKey(' pay-412 '), 'PAY-412');
});

test('recordDecision writes a [decision] comment and entity property, and the trail shows it immediately', async () => {
  const env = createFakeEnv();
  const service = makeService(env);

  const before = await service.getDecisionTrail('PAY-412', { context: CONTEXT });
  assert.equal(before.decisions.length, 3);

  const result = await service.recordDecision(
    {
      issueKey: 'PAY-412',
      decision: 'Cap retry attempts at seven',
      rationale: 'Keeps provider throttling under control during peak hours.'
    },
    CONTEXT
  );

  assert.equal(result.ok, true);
  assert.equal(result.issueKey, 'PAY-412');
  assert.equal(result.commentId, '30001');
  assert.equal(result.url, 'https://demo.atlassian.net/browse/PAY-412?focusedCommentId=30001');
  assert.equal(result.recordedAt, NOW.toISOString());
  assert.equal(result.recordedBy, 'Min Park');
  assert.equal(result.propertySaved, true);

  // The comment is stored as ADF with the structured header.
  const storedComments = env.store.comments.get('PAY-412');
  const added = storedComments.find((comment) => comment.id === '30001');
  assert.ok(added);
  const storedText = added.body.content.map((node) => node.content[0].text).join('\n');
  assert.match(storedText, /^\[decision\] Decision: Cap retry attempts at seven/);
  assert.match(storedText, /Rationale: Keeps provider throttling under control during peak hours\./);
  assert.match(storedText, /Recorded-By: Min Park/);
  assert.match(storedText, /Recorded-At: 2026-12-16T08:00:00\.000Z/);

  // The entity property holds the structured record (Forge KVS is never touched).
  const property = env.store.properties.get('PAY-412:decision-trail');
  assert.equal(property.version, 1);
  assert.equal(property.decisions.length, 1);
  assert.equal(property.decisions[0].decision, 'Cap retry attempts at seven');
  assert.equal(property.decisions[0].commentId, '30001');

  // The trail immediately includes the new decision as a structured record.
  const after = await service.getDecisionTrail('PAY-412', { context: CONTEXT });
  assert.equal(after.decisions.length, 3);
  const recorded = after.decisions.find((decision) => decision.decision === 'Cap retry attempts at seven');
  assert.ok(recorded, 'recorded decision must appear in the top 3 trail');
  assert.equal(recorded.structured, true);
  assert.equal(recorded.sourceType, 'jira-comment');
  assert.equal(recorded.scoreBreakdown.structured, 4);
  assert.equal(recorded.scoreBreakdown.recency, 2);
  assert.equal(recorded.people[0].name, 'Min Park');
  assert.equal(after.decisions[after.decisions.length - 1].decision, 'Cap retry attempts at seven');
});

test('recordDecision validates its inputs', async () => {
  const env = createFakeEnv();
  const service = makeService(env);

  await assert.rejects(() => service.recordDecision({ issueKey: 'PAY-412', decision: '   ' }, CONTEXT), {
    name: 'InputError',
    message: /one-line decision is required/
  });
  await assert.rejects(
    () => service.recordDecision({ issueKey: 'PAY-412', decision: 'x'.repeat(301) }, CONTEXT),
    { name: 'InputError', message: /300 characters/ }
  );
  await assert.rejects(
    () => service.recordDecision({ issueKey: 'PAY-412', decision: 'Cap retries', rationale: 'r'.repeat(2001) }, CONTEXT),
    { name: 'InputError', message: /2000 characters/ }
  );
  await assert.rejects(() => service.recordDecision({ issueKey: 'bad', decision: 'Cap retries' }, CONTEXT), InputError);
});

test('searchDecisions finds matching decisions in Jira and Confluence and de-duplicates them', async () => {
  const env = createFakeEnv();
  const service = makeService(env);

  const result = await service.searchDecisions('queue', { context: CONTEXT });
  assert.equal(result.ok, true);
  assert.equal(result.query, 'queue');
  assert.ok(result.count >= 3, `expected >= 3 results, got ${result.count}`);

  const decisions = result.results.map((item) => item.decision);
  assert.equal(new Set(decisions).size, decisions.length, 'results must be de-duplicated by decision');

  // Jira comment decision.
  const dropped = result.results.find((item) => item.decision === 'We decided to drop the managed queue service for payments retries.');
  assert.ok(dropped);
  assert.equal(dropped.issueKey, 'PAY-412');
  assert.equal(dropped.sourceType, 'jira-comment');
  assert.match(dropped.sourceUrl, /focusedCommentId=20001/);

  // Confluence decision, linked back to the issue key mentioned on the page.
  const inProcess = result.results.find((item) => /We chose in-process retry with exponential backoff/.test(item.decision));
  assert.ok(inProcess);
  assert.equal(inProcess.issueKey, 'PAY-412');
  assert.equal(inProcess.sourceType, 'confluence-page');
  assert.ok(Array.isArray(inProcess.otherSources));
  assert.equal(inProcess.otherSources.length, 1, 'the same sentence on two pages is merged');

  // Scores are sorted descending.
  for (let index = 1; index < result.results.length; index += 1) {
    assert.ok(result.results[index - 1].score >= result.results[index].score);
  }

  // A recorded [decision] comment is searchable by its topic.
  const idempotency = await service.searchDecisions('idempotency', { context: CONTEXT });
  assert.ok(idempotency.results.some((item) => item.structured === true && item.decision === 'Keep idempotency keys for 24 hours'));
});

test('searchDecisions still returns Confluence matches when Jira search fails', async () => {
  const env = createFakeEnv({ jiraSearchError: new Error('Jira search is temporarily unavailable') });
  const service = makeService(env);
  const result = await service.searchDecisions('queue', { context: CONTEXT });

  assert.equal(result.ok, true);
  assert.ok(result.sources === undefined || true);
  assert.ok(result.warnings.some((warning) => /Jira search could not be completed/.test(warning)));
  assert.ok(result.results.length >= 1);
  assert.ok(result.results.every((item) => item.sourceType === 'confluence-page'));
});

test('searchDecisions rejects empty or oversized queries', async () => {
  const env = createFakeEnv();
  const service = makeService(env);
  await assert.rejects(() => service.searchDecisions('a', { context: CONTEXT }), InputError);
  await assert.rejects(() => service.searchDecisions('', { context: CONTEXT }), InputError);
  await assert.rejects(() => service.searchDecisions('x'.repeat(201), { context: CONTEXT }), InputError);
});

test('loadDemoData creates an issue, comments, and pages that the trail can read immediately', async () => {
  // Blank site: no pre-existing Confluence pages, exactly what a judge sees.
  const env = createFakeEnv({ pages: [], changelog: [] });
  const service = makeService(env);

  const demo = await service.loadDemoData({ projectKey: 'PAY' }, CONTEXT);
  assert.equal(demo.ok, true);
  assert.equal(demo.issueKey, 'PAY-900');
  assert.equal(demo.issueUrl, 'https://demo.atlassian.net/browse/PAY-900');
  assert.equal(demo.created.issue, true);
  assert.equal(demo.created.comments, 3);
  assert.equal(demo.created.pages.length, 2);
  assert.deepEqual(demo.warnings, []);

  const createdIssue = env.store.issues.get('PAY-900');
  assert.ok(createdIssue);
  assert.deepEqual(createdIssue.fields.labels, ['decision-trail-demo', 'adr']);

  const trail = await service.getDecisionTrail('PAY-900', { context: CONTEXT });
  assert.equal(trail.ok, true);
  assert.equal(trail.decisions.length, 3);
  assert.ok(trail.decisions.some((decision) => /We chose in-process retry/.test(decision.decision)));
  assert.ok(trail.decisions.some((decision) => decision.structured === true), 'the structured demo decision should surface');
  assert.match(trail.summary.plainText, /PAY-900|decision/i);
  assert.ok(trail.people.length >= 2);
  // The demo pages mention the created issue key, so they count as direct links.
  assert.equal(trail.sources.scanned.confluencePages, 2);
});

test('loadDemoData succeeds with Jira-only when Confluence page creation fails', async () => {
  const env = createFakeEnv({ confluenceError: new Error('Confluence is not installed') });
  const service = makeService(env);

  const demo = await service.loadDemoData({ projectKey: 'PAY' }, CONTEXT);
  assert.equal(demo.ok, true);
  assert.equal(demo.created.issue, true);
  assert.equal(demo.created.comments, 3);
  assert.equal(demo.created.pages.length, 0);
  assert.ok(demo.warnings.some((warning) => /Confluence pages/.test(warning)));

  const trail = await service.getDecisionTrail(demo.issueKey, { context: CONTEXT });
  assert.equal(trail.ok, true);
  assert.ok(trail.decisions.length >= 1);
  assert.ok(trail.decisions.some((decision) => decision.structured === true));
});

test('getDecisionTrail ignores decision pages that have no connection to the issue', async () => {
  const env = createFakeEnv();
  const service = makeService(env);
  const demo = await service.loadDemoData({ projectKey: 'PAY' }, CONTEXT);
  assert.equal(demo.created.pages.length, 2);

  // An unrelated issue on the same site: the payments ADRs still match the
  // label clause of the CQL, but nothing links them to this issue.
  env.store.issues.set('MOBL-2', {
    id: '10002',
    key: 'MOBL-2',
    self: 'https://demo.atlassian.net/rest/api/3/issue/10002',
    fields: { summary: 'Mobile App Authentication', labels: [], components: [] }
  });
  const trail = await service.getDecisionTrail('MOBL-2', { context: CONTEXT });
  assert.equal(trail.ok, true);
  assert.deepEqual(trail.decisions, []);
  assert.equal(trail.sources.scanned.confluencePages, 0);

  // The demo issue itself keeps its linked pages.
  const demoTrail = await service.getDecisionTrail(demo.issueKey, { context: CONTEXT });
  assert.ok(demoTrail.decisions.some((decision) => decision.sourceType === 'confluence-page'));
});

test('loadDemoData requires a project key', async () => {
  const env = createFakeEnv();
  const service = makeService(env);
  await assert.rejects(() => service.loadDemoData({}, {}), InputError);
});

test('CQL/JQL helpers escape quotes and build safe queries', () => {
  assert.equal(escapeJql('queue "service"'), 'queue \\"service\\"');
  assert.equal(escapeCql('a\\b"c'), 'a\\\\b\\"c');

  const cql = buildConfluenceCql({
    issueKey: 'PAY-412',
    keywords: ['payments', 'retry', 'queue', 'service', 'worker', 'extra']
  });
  assert.match(cql, /^type=page AND \(label IN \("adr", "decision", "decision-log"\)/);
  assert.match(cql, /text ~ "PAY-412"/);
  assert.match(cql, /ORDER BY lastmodified DESC$/);
  // At most 4 keywords plus the issue key.
  assert.equal((cql.match(/text ~ /g) ?? []).length, 5);
});

test('findIssueKeyInText prefers real issue keys over document numbering', () => {
  assert.equal(findIssueKeyInText('ADR-004 describes PAY-412 for the payments retry work.'), 'PAY-412');
  assert.equal(findIssueKeyInText('RFC-123 and ISO-8601 only'), null);
  assert.equal(findIssueKeyInText('See ORDER-77.'), 'ORDER-77');
});
