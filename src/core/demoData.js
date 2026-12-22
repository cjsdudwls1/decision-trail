/**
 * Demo content for the "Load demo data" button.
 *
 * The demo creates one Jira issue, three comments (one structured [decision]
 * comment), and two Confluence pages. Everything is ordinary Jira/Confluence
 * content created with the invoking user's permissions — nothing is stored in
 * Forge storage. Confluence pages are optional: if Confluence is unavailable
 * the Jira demo still exercises the app.
 */

import { escapeHtml } from './text.js';
import { formatDecisionComment } from './decisionExtractor.js';

/**
 * @param {{issueKey: string, now: string|Date}} params
 */
export function buildDemoContent({ issueKey, now }) {
  const recordedAt = new Date(now instanceof Date ? now.getTime() : Date.parse(now)).toISOString();

  const issue = {
    summary: '[DEMO] Payments retry architecture — Decision Trail',
    labels: ['decision-trail-demo', 'adr'],
    descriptionLines: [
      'This demo issue shows how Decision Trail reconstructs why a design was chosen. It links to the architecture decision record and the meeting notes in Confluence.',
      'Context: the payments retry worker still calls the managed queue service. It is linked to the architecture decision record and the meeting notes.',
      'We decided to keep idempotency keys for 24 hours instead of seven days while the migration is in progress.',
      'Decision log: see the linked architecture decision record.'
    ]
  };

  const comments = [
    {
      authorHint: 'Jane Doe',
      text: 'We evaluated keeping the managed queue, moving to in-process retry, or adding a dedicated retry service. We chose in-process retry with exponential backoff instead of a managed queue. We rejected a dedicated retry service because it duplicated the operational cost.'
    },
    {
      authorHint: 'Min Park',
      structured: true,
      text: formatDecisionComment({
        decision: 'Drop the managed queue service for payments retries',
        rationale:
          'We agreed to accept the loss of queue isolation in exchange for lower operational cost and 40% lower p99 latency. This is a deliberate trade-off.',
        recordedBy: 'Min Park',
        recordedAt
      })
    },
    {
      authorHint: 'Priya Rao',
      text: 'We agreed to cap retry attempts at five and alert the on-call engineer after three consecutive failures. Action item: update the payments runbook.'
    }
  ];

  const pages = [
    {
      title: `ADR-004: Payments retry architecture (${issueKey})`,
      labels: ['adr', 'decision'],
      paragraphs: [
        `Status: Accepted. Linked issue: ${issueKey}.`,
        'Context: the payments retry worker depends on the managed queue service, which adds operational cost and latency.',
        'Decision: We chose in-process retry with exponential backoff instead of a managed queue. We decided to keep idempotency keys for 24 hours instead of seven days.',
        'Consequences: retries now run inside the payments worker. We will revisit dedicated retry infrastructure if volume grows tenfold.'
      ]
    },
    {
      title: `Payments architecture meeting notes (${issueKey})`,
      labels: ['decision-log'],
      paragraphs: [
        `Attendees: Jane Doe, Min Park, Priya Rao. Linked issue: ${issueKey}.`,
        'We chose in-process retry with exponential backoff instead of a managed queue.',
        'The team agreed to cap retry attempts at five.',
        'We rejected a dedicated retry service for now.'
      ]
    }
  ].map((page) => ({
    title: page.title,
    labels: page.labels,
    storageHtml: page.paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')
  }));

  return { issue, comments, pages };
}
