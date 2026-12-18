/**
 * Sample Jira / Confluence fixtures for the Decision Trail tests.
 * Dates are fixed so scoring and ordering are deterministic.
 */

export const NOW = new Date('2026-12-16T08:00:00.000Z');

export const USERS = {
  jane: { accountId: 'acc-jane', displayName: 'Jane Doe' },
  min: { accountId: 'acc-min', displayName: 'Min Park' },
  priya: { accountId: 'acc-priya', displayName: 'Priya Rao' },
  sam: { accountId: 'acc-sam', displayName: 'Sam Lee' }
};

export function paragraph(text) {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}

export function adfDoc(paragraphs) {
  return {
    type: 'doc',
    version: 1,
    content: paragraphs.map((item) => (typeof item === 'string' ? paragraph(item) : item))
  };
}

export function sampleIssue() {
  return {
    id: '10041',
    key: 'PAY-412',
    self: 'https://demo.atlassian.net/rest/api/3/issue/10041',
    fields: {
      summary: 'Replace managed queue with in-process retry for payments',
      description: adfDoc([
        'Context: the payments retry worker still calls the managed queue service. This issue tracks the migration to in-process retry.',
        'Decision log: see the architecture decision record and the meeting notes for the full rationale.'
      ]),
      labels: ['adr', 'payments'],
      components: [{ name: 'Payments API' }],
      issuetype: { name: 'Story' },
      status: { name: 'In Progress' },
      created: '2026-06-15T09:00:00.000Z',
      updated: '2026-11-20T09:00:00.000Z',
      creator: USERS.jane,
      reporter: USERS.min,
      assignee: USERS.jane,
      issuelinks: [
        {
          id: 'link-1',
          type: { name: 'Relates' },
          outwardIssue: { key: 'PAY-399', fields: { summary: 'Retry dashboard' } }
        }
      ],
      project: { key: 'PAY', name: 'Payments' }
    }
  };
}

export function sampleComments() {
  return [
    {
      id: '20001',
      author: USERS.jane,
      created: '2026-08-21T10:00:00.000Z',
      updated: '2026-08-21T10:00:00.000Z',
      body: adfDoc([
        'We decided to drop the managed queue service for payments retries. The trade-off favored lower operational cost and p99 latency over queue isolation.'
      ])
    },
    {
      id: '20002',
      author: USERS.min,
      created: '2026-11-02T05:30:00.000Z',
      updated: '2026-11-02T05:30:00.000Z',
      body: adfDoc([
        '[decision] Decision: Keep idempotency keys for 24 hours',
        'Rationale: We chose a shorter retention window instead of seven days because chargebacks arrive within 72 hours.',
        'Recorded-By: Min Park',
        'Recorded-At: 2026-11-02T05:30:00.000Z'
      ])
    },
    {
      id: '20003',
      author: USERS.priya,
      created: '2026-11-10T12:00:00.000Z',
      updated: '2026-11-10T12:00:00.000Z',
      body: adfDoc([
        'We agreed to cap retry attempts at five and alert the on-call engineer after three consecutive failures. Action item: update the runbook.'
      ])
    },
    {
      id: '20004',
      author: USERS.sam,
      created: '2026-11-12T09:00:00.000Z',
      updated: '2026-11-12T09:00:00.000Z',
      body: adfDoc(['Can someone check the retry metrics dashboard?'])
    }
  ];
}

export function sampleChangelog() {
  return [
    {
      id: 'h1',
      created: '2026-07-01T09:00:00.000Z',
      author: USERS.priya,
      items: [{ field: 'status', fromString: 'To Do', toString: 'In Progress' }]
    },
    {
      id: 'h2',
      created: '2026-09-15T11:00:00.000Z',
      author: USERS.jane,
      items: [{ field: 'resolution', fromString: null, toString: 'Done' }]
    }
  ];
}

export function samplePages() {
  return [
    {
      id: '9001',
      title: 'ADR-004: Payments retry architecture',
      url: 'https://demo.atlassian.net/wiki/spaces/PAY/pages/9001/ADR-004',
      date: '2026-11-18T09:00:00.000Z',
      author: USERS.jane,
      labels: ['adr', 'decision'],
      contributors: [USERS.jane, USERS.sam],
      text: [
        'Status: Accepted. Linked issue: PAY-412.',
        'Decision: We chose in-process retry with exponential backoff instead of a managed queue. We decided to keep idempotency keys for 24 hours instead of seven days.',
        'Consequences: retries run inside the payments worker.'
      ].join('\n')
    },
    {
      id: '9002',
      title: 'Payments architecture meeting notes — October',
      url: 'https://demo.atlassian.net/wiki/spaces/PAY/pages/9002/notes',
      date: '2026-10-01T15:00:00.000Z',
      author: USERS.priya,
      labels: ['decision-log'],
      contributors: [USERS.priya, USERS.jane],
      text: [
        'Attendees: Jane Doe, Min Park, Priya Rao. Linked issue: PAY-412.',
        'We chose in-process retry with exponential backoff instead of a managed queue.',
        'The team agreed to cap retry attempts at five.',
        'We rejected a dedicated retry service for now.'
      ].join('\n')
    }
  ];
}

export function sampleTwgResult() {
  return {
    used: true,
    people: [
      { accountId: 'acc-sam', name: 'Sam Lee', reason: 'Confluence page contributor' },
      { accountId: 'acc-omar', name: 'Omar Haddad', reason: 'Related work PAY-399: Retry dashboard' }
    ],
    teamLeadAccountIds: ['acc-jane'],
    warnings: []
  };
}
