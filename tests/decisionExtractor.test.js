import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SCORE,
  buildIssueContext,
  buildRationaleSnippet,
  buildTrailSummary,
  computeConnection,
  computeRecencyScore,
  deduplicateCandidates,
  extractCandidatesFromChangelog,
  extractCandidatesFromDocument,
  extractStructuredCandidate,
  extractTrailFromDocuments,
  findMarkers,
  formatDecisionComment,
  parseStructuredDecision,
  rankDecisions,
  splitSentences
} from '../src/core/decisionExtractor.js';
import { NOW, sampleIssue } from './fixtures/sampleData.js';

const issueContext = buildIssueContext(sampleIssue());
issueContext.linkedUrls = ['https://demo.atlassian.net/wiki/spaces/PAY/pages/9001/ADR-004'];

test('findMarkers recognises English and Korean decision language', () => {
  const english = [
    'We decided to drop the queue.',
    'We chose in-process retry.',
    'Going with option B.',
    'The team agreed to cap retries.',
    'We rejected the dedicated service.',
    'The trade-off favoured latency.',
    'We will revisit this in Q3.',
    'We use retries instead of a queue.',
    'ADR-004 records the architecture.',
    'Decision: keep the API stable.'
  ];
  for (const sentence of english) {
    assert.ok(findMarkers(sentence).length > 0, `expected a marker in: ${sentence}`);
  }

  assert.ok(findMarkers('이 안을 채택하기로 결정했다.').some((m) => m.id === 'ko-adopt'));
  assert.ok(findMarkers('해당 변경은 보류한다.').some((m) => m.id === 'ko-hold'));
  assert.ok(findMarkers('큐 대신 인프로세스 재시도를 쓴다.').some((m) => m.id === 'ko-instead'));
});

test('findMarkers ignores non-decision lookalikes', () => {
  assert.deepEqual(findMarkers('The proposal remained undecided.'), []);
  assert.deepEqual(findMarkers('Decision log without a colon follows.'), []);
  assert.deepEqual(findMarkers('The monthly report is attached.'), []);
  assert.deepEqual(findMarkers('ADR backlog grooming is tomorrow.'), []);
});

test('splitSentences handles bullets, headings and multiple sentences per line', () => {
  const text = '- First sentence. Second sentence!\n## Heading\n- Third question?';
  assert.deepEqual(splitSentences(text), [
    'First sentence.',
    'Second sentence!',
    'Heading',
    'Third question?'
  ]);
});

test('computeRecencyScore decays linearly over 12 months', () => {
  const now = new Date('2026-12-16T00:00:00.000Z');
  assert.equal(computeRecencyScore(now, now), 2);
  assert.equal(computeRecencyScore(new Date('2026-06-16T12:00:00.000Z'), now), 1); // 182.5 days
  assert.equal(computeRecencyScore(new Date('2025-12-16T00:00:00.000Z'), now), 0); // 365 days
  assert.equal(computeRecencyScore(new Date('2025-01-01T00:00:00.000Z'), now), 0); // older than a year
  assert.equal(computeRecencyScore(new Date('2027-01-01T00:00:00.000Z'), now), 2); // future is clamped
  assert.equal(computeRecencyScore('not a date', now), 0);
});

test('computeConnection orders direct link > same component > keyword > none', () => {
  const direct = computeConnection({
    doc: { issueKey: 'PAY-412', sourceType: 'jira-comment' },
    issueContext
  });
  assert.equal(direct.score, 3);
  assert.equal(direct.kind, 'direct-link');

  const mentioned = computeConnection({
    doc: { title: 'ADR-004', text: 'Linked issue: PAY-412.', labels: ['adr'] },
    issueContext
  });
  assert.equal(mentioned.score, 3);
  assert.match(mentioned.reason, /PAY-412/);

  const linkedUrl = computeConnection({
    doc: { url: 'https://demo.atlassian.net/wiki/spaces/PAY/pages/9001/ADR-004', title: 'ADR-004' },
    issueContext
  });
  assert.equal(linkedUrl.score, 3);
  assert.equal(linkedUrl.kind, 'direct-link');

  const sameComponent = computeConnection({
    doc: { title: 'Component notes', components: ['Payments API'] },
    issueContext
  });
  assert.equal(sameComponent.score, 2);
  assert.equal(sameComponent.kind, 'same-component');

  const keyword = computeConnection({
    doc: { title: 'Payments retry playbook', labels: [] },
    issueContext
  });
  assert.equal(keyword.score, 1);
  assert.equal(keyword.kind, 'keyword');

  const none = computeConnection({
    doc: { title: 'Office plants', labels: [], components: ['Facilities'] },
    issueContext
  });
  assert.equal(none.score, 0);
  assert.equal(none.kind, 'none');
});

test('extractCandidatesFromDocument applies the explainable scoring formula', () => {
  const doc = {
    id: 'page:1',
    sourceType: 'confluence-page',
    title: 'ADR-004 Payments retry',
    url: 'https://demo.atlassian.net/wiki/pages/1',
    date: '2026-11-18T09:00:00.000Z',
    author: { accountId: 'acc-jane', displayName: 'Jane Doe' },
    labels: ['adr'],
    components: [],
    text: 'Context sentence without a marker. We chose in-process retry instead of a queue. Closing sentence.'
  };

  const candidates = extractCandidatesFromDocument(doc, issueContext, {
    now: NOW,
    teamLeadAccountIds: new Set(['acc-jane'])
  });
  assert.equal(candidates.length, 1);
  const [candidate] = candidates;

  assert.equal(candidate.decision, 'We chose in-process retry instead of a queue.');
  assert.deepEqual(candidate.markers, ['we chose', 'instead of']);
  assert.equal(candidate.scoreBreakdown.marker, SCORE.MARKER);
  assert.equal(candidate.scoreBreakdown.label, SCORE.LABEL);
  assert.equal(candidate.scoreBreakdown.authorRole, SCORE.AUTHOR_ROLE);
  assert.equal(candidate.scoreBreakdown.structured, 0);
  assert.ok(candidate.scoreBreakdown.recency > 1.8 && candidate.scoreBreakdown.recency <= 2);
  // ADR title keyword "payments" overlaps the issue keywords, so connection is +1.
  assert.equal(candidate.scoreBreakdown.connection, SCORE.KEYWORD_MATCH);

  const sum = Object.values(candidate.scoreBreakdown).reduce((total, value) => total + value, 0);
  assert.equal(candidate.score, Math.round(sum * 100) / 100);
  assert.ok(candidate.breakdownDetails.some((item) => item.key === 'marker' && item.points === 2));
  assert.ok(candidate.breakdownDetails.some((item) => item.key === 'label' && item.points === 3));
  assert.ok(candidate.breakdownDetails.some((item) => item.key === 'authorRole' && item.points === 1));
  assert.match(candidate.rationale, /We chose in-process retry/);
  assert.match(candidate.evidence.rationaleRule, /120 characters/);
});

test('buildRationaleSnippet takes ±120 characters around the marker with ellipses', () => {
  const filler = 'x'.repeat(200);
  const text = `${filler} We decided to ship. ${filler}`;
  const markerIndex = text.indexOf('decided');
  const snippet = buildRationaleSnippet(text, markerIndex, 'decided'.length, 120);
  assert.ok(snippet.startsWith('…'));
  assert.ok(snippet.endsWith('…'));
  assert.match(snippet, /We decided to ship\./);
  assert.ok(snippet.length <= 2 + 120 + 'decided'.length + 120 + 2);
});

test('buildRationaleSnippet never starts or ends inside a word', () => {
  const text = [
    'This demo issue links to the architecture decision record and the meeting notes in Confluence.',
    'Context: the payments retry worker still calls the managed queue service. It is linked to the architecture decision record and the meeting notes.',
    'We decided to keep idempotency keys for 24 hours instead of seven days while the migration is in progress.',
    'Decision log: see the linked architecture decision record.'
  ].join('\n');
  const words = new Set(text.split(/\s+/));
  const markerIndex = text.indexOf('decided');
  for (let radius = 20; radius <= 200; radius += 1) {
    const snippet = buildRationaleSnippet(text, markerIndex, 'decided'.length, radius);
    for (const word of snippet.replace(/^…|…$/g, '').split(' ')) {
      assert.ok(words.has(word), `radius ${radius} cut a word: "${word}"`);
    }
  }
  // Text without spaces keeps the hard cut instead of losing the evidence.
  const unspaced = '가'.repeat(200) + '결정' + '나'.repeat(200);
  assert.equal(buildRationaleSnippet(unspaced, 200, 2, 120).length, 1 + 120 + 2 + 120 + 1);
});

test('structured [decision] comments parse, format, and score as explicit records', () => {
  const text = formatDecisionComment({
    decision: 'Drop the managed queue service',
    rationale: 'Lower cost and p99 latency\noutweighed queue isolation.',
    recordedBy: 'Min Park',
    recordedAt: '2026-11-02T05:30:00.000Z'
  });
  assert.ok(text.startsWith('[decision] Decision: Drop the managed queue service'));

  const parsed = parseStructuredDecision(text);
  assert.equal(parsed.decision, 'Drop the managed queue service');
  assert.equal(parsed.rationale, 'Lower cost and p99 latency outweighed queue isolation.');
  assert.equal(parsed.recordedBy, 'Min Park');
  assert.equal(parsed.recordedAt, '2026-11-02T05:30:00.000Z');

  assert.equal(parseStructuredDecision('Just a normal comment. Decision: no header.'), null);
  assert.equal(parseStructuredDecision('[decision] Rationale: missing decision text'), null);

  const candidate = extractStructuredCandidate(
    {
      id: 'comment:1',
      issueKey: 'PAY-412',
      sourceType: 'jira-comment',
      sourceId: '1',
      title: 'Comment on PAY-412',
      url: 'https://demo.atlassian.net/browse/PAY-412?focusedCommentId=1',
      author: { accountId: 'acc-min', displayName: 'Min Park' },
      date: '2026-11-02T05:30:00.000Z',
      text
    },
    issueContext,
    { now: NOW }
  );

  assert.equal(candidate.structured, true);
  assert.equal(candidate.sourceType, 'jira-comment');
  assert.equal(candidate.scoreBreakdown.structured, SCORE.STRUCTURED);
  assert.equal(candidate.scoreBreakdown.connection, SCORE.DIRECT_LINK);
  assert.equal(candidate.people[0].name, 'Min Park');
  assert.ok(candidate.breakdownDetails.some((item) => item.key === 'structured' && item.points === SCORE.STRUCTURED));
});

test('extractCandidatesFromChangelog turns resolution changes into history decisions', () => {
  const entries = [
    {
      created: '2026-07-01T09:00:00.000Z',
      author: { accountId: 'acc-priya', displayName: 'Priya Rao' },
      items: [{ field: 'status', fromString: 'To Do', toString: 'In Progress' }]
    },
    {
      created: '2026-09-15T11:00:00.000Z',
      author: { accountId: 'acc-jane', displayName: 'Jane Doe' },
      items: [{ field: 'resolution', fromString: null, toString: 'Done' }]
    }
  ];
  const issueDoc = {
    id: 'jira:PAY-412:description',
    url: 'https://demo.atlassian.net/browse/PAY-412',
    labels: ['adr'],
    text: ''
  };
  const candidates = extractCandidatesFromChangelog(entries, issueDoc, issueContext, { now: NOW });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].decision, 'Resolution set to "Done"');
  assert.equal(candidates[0].sourceType, 'jira-history');
  assert.equal(candidates[0].scoreBreakdown.marker, SCORE.HISTORY_EVENT);
  assert.match(candidates[0].rationale, /from "Unresolved" to "Done"/);
});

test('deduplicateCandidates keeps the earliest occurrence as original and marks reaffirmations', () => {
  const base = {
    sourceType: 'confluence-page',
    rationale: 'We chose retry.',
    markers: ['we chose'],
    structured: false,
    score: 9,
    scoreBreakdown: {},
    breakdownDetails: [],
    people: [],
    evidence: {}
  };
  const candidates = [
    { ...base, id: 'late', decision: 'We chose retry.', date: '2026-11-18T00:00:00.000Z', sourceTitle: 'ADR', sourceUrl: 'u3' },
    { ...base, id: 'early', decision: 'We chose retry', date: '2026-10-01T00:00:00.000Z', sourceTitle: 'Notes', sourceUrl: 'u1' },
    { ...base, id: 'middle', decision: 'we chose RETRY.', date: '2026-11-02T00:00:00.000Z', sourceTitle: 'Comment', sourceUrl: 'u2' }
  ];

  const deduped = deduplicateCandidates(candidates);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].sourceTitle, 'Notes');
  assert.equal(deduped[0].isOriginal, true);
  assert.equal(deduped[0].reconfirmedCount, 2);
  assert.deepEqual(
    deduped[0].reaffirmations.map((item) => item.sourceTitle),
    ['Comment', 'ADR']
  );
});

test('rankDecisions keeps the top N by score and returns them chronologically', () => {
  const make = (id, score, date, text) => ({
    id,
    decision: text,
    score,
    date,
    sourceType: 'jira-comment',
    sourceTitle: id,
    sourceUrl: null,
    people: [],
    rationale: text,
    scoreBreakdown: {},
    breakdownDetails: [],
    structured: false,
    evidence: {}
  });

  const candidates = [
    make('low', 5, '2026-01-01T00:00:00.000Z', 'Low score decision'),
    make('newest', 9, '2026-12-01T00:00:00.000Z', 'Newest decision'),
    make('oldest-high', 8, '2026-06-01T00:00:00.000Z', 'Oldest high decision'),
    make('middle', 9, '2026-09-01T00:00:00.000Z', 'Middle decision')
  ];

  const ranked = rankDecisions(candidates, { limit: 3 });
  assert.deepEqual(
    ranked.map((item) => item.id),
    ['oldest-high', 'middle', 'newest']
  );
  assert.equal(rankDecisions(candidates, { limit: 2 }).length, 2);
});

test('extractTrailFromDocuments combines issue, comments, history and pages', () => {
  const issueDoc = {
    id: 'jira:PAY-412:description',
    issueKey: 'PAY-412',
    sourceType: 'jira-issue',
    title: 'PAY-412 retry architecture',
    url: 'https://demo.atlassian.net/browse/PAY-412',
    date: '2026-06-15T09:00:00.000Z',
    author: { accountId: 'acc-jane', displayName: 'Jane Doe' },
    labels: ['adr'],
    components: ['Payments API'],
    text: 'Context only, no decision here.'
  };
  const commentDocs = [
    {
      id: 'jira:PAY-412:comment:1',
      issueKey: 'PAY-412',
      sourceType: 'jira-comment',
      sourceId: '1',
      title: 'Comment on PAY-412',
      url: 'https://demo.atlassian.net/browse/PAY-412?focusedCommentId=1',
      date: '2026-11-10T12:00:00.000Z',
      author: { accountId: 'acc-priya', displayName: 'Priya Rao' },
      labels: [],
      components: [],
      text: formatDecisionComment({
        decision: 'Cap retry attempts at five',
        rationale: 'Agreed to keep alert noise low.',
        recordedBy: 'Priya Rao',
        recordedAt: '2026-11-10T12:00:00.000Z'
      })
    }
  ];
  const result = extractTrailFromDocuments({
    issueDoc,
    commentDocs,
    historyEntries: [],
    pageDocs: [],
    issueContext,
    now: NOW
  });

  assert.equal(result.decisions.length, 1);
  assert.equal(result.decisions[0].decision, 'Cap retry attempts at five');
  assert.equal(result.stats.totalCandidates, 1);
});

test('buildTrailSummary quotes only complete sentences that state a reason', () => {
  const recorded = {
    date: '2026-12-22T10:00:00.000Z',
    decision: 'Drop the managed queue service for payments retries',
    rationale:
      'We agreed to accept the loss of queue isolation in exchange for lower operational cost and 40% lower p99 latency. This is a deliberate trade-off.',
    structured: true,
    people: [{ name: 'Min Park' }]
  };
  const described = {
    date: '2026-12-22T11:00:00.000Z',
    decision: 'We decided to keep idempotency keys for 24 hours instead of seven days while the migration is in progress.',
    rationale:
      '…worker still calls the managed queue service. It is linked to the architecture decision record and the meeting notes. We decided to keep idempotency keys for 24 hours instead of seven days while the migration is in progress. Decision log: see the…',
    structured: false,
    people: [{ name: 'Jane Doe' }]
  };

  // The latest source gives no reason: name the earlier decision that has one.
  const body = buildTrailSummary([recorded, described], { issueKey: 'PAY-1' }).body;
  assert.match(
    body,
    /recorded by Jane Doe\. Why “Drop the managed queue service for payments retries”: We agreed to accept the loss of queue isolation in exchange for lower operational cost and 40% lower p99 latency\. This is a deliberate trade-off\./
  );
  assert.doesNotMatch(body, /still calls|Decision log|…/);

  // The latest decision carries its own reason.
  assert.match(
    buildTrailSummary([described, recorded], { issueKey: 'PAY-1' }).body,
    / Why: We agreed to accept the loss of queue isolation/
  );

  // No reason anywhere: say nothing instead of quoting unrelated context.
  assert.doesNotMatch(buildTrailSummary([described], { issueKey: 'PAY-1' }).body, /Why/);
  assert.doesNotMatch(
    buildTrailSummary([{ ...recorded, rationale: 'Not provided' }], { issueKey: 'PAY-1' }).body,
    /Why/
  );

  // Free text with a stated reason is quoted without repeating the decision.
  const freeText = {
    ...described,
    decision: 'We chose a shorter retention window.',
    rationale: 'We chose a shorter retention window. This is because chargebacks arrive within 72 hours.'
  };
  assert.match(
    buildTrailSummary([freeText], { issueKey: 'PAY-1' }).body,
    / Why: This is because chargebacks arrive within 72 hours\./
  );
});

test('buildTrailSummary returns a 30-second summary for empty and populated trails', () => {
  const empty = buildTrailSummary([], { issueKey: 'PAY-412' });
  assert.equal(empty.readTimeSeconds, 30);
  assert.equal(empty.headline, 'No decisions recorded for PAY-412 yet');
  assert.match(empty.body, /Record a decision/);

  const summary = buildTrailSummary(
    [
      {
        date: '2026-10-01T00:00:00.000Z',
        decision: 'We chose in-process retry.',
        rationale: 'Lower operational cost.',
        sourceTitle: 'Meeting notes',
        sourceUrl: 'https://example.com/1',
        people: [{ name: 'Priya Rao' }],
        reconfirmedCount: 1
      },
      {
        date: '2026-11-18T00:00:00.000Z',
        decision: 'We decided to keep idempotency keys for 24 hours.',
        rationale: 'Chargebacks arrive within 72 hours.',
        sourceTitle: 'ADR-004',
        sourceUrl: 'https://example.com/2',
        people: [{ name: 'Jane Doe' }],
        reconfirmedCount: 0
      }
    ],
    { issueKey: 'PAY-412' }
  );

  assert.equal(summary.readTimeSeconds, 30);
  assert.equal(summary.headline, '2 decisions explain PAY-412');
  assert.match(summary.body, /Oldest \(Oct 1, 2026\): We chose in-process retry\./);
  assert.match(summary.body, /Latest \(Nov 18, 2026\): We decided to keep idempotency keys/);
  assert.match(summary.body, /1 later reconfirmation/);
  assert.equal(summary.bullets.length, 2);
  assert.match(summary.plainText, /- Oct 1, 2026: We chose in-process retry\. \(Priya Rao\)/);
});
