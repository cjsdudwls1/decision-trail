import test from 'node:test';
import assert from 'node:assert/strict';

import {
  adfToText,
  cleanText,
  htmlToText,
  safeHttpUrl,
  textToAdf,
  truncate
} from '../src/core/text.js';
import { adfDoc } from './fixtures/sampleData.js';

test('adfToText keeps paragraphs, mentions, links and hard breaks', () => {
  const doc = adfDoc([
    'First paragraph.',
    {
      type: 'paragraph',
      content: [
        { type: 'mention', attrs: { text: 'Jane Doe' } },
        { type: 'text', text: ' wrote ' },
        { type: 'inlineCard', attrs: { url: 'https://demo.atlassian.net/wiki/pages/1' } },
        { type: 'hardBreak' },
        { type: 'text', text: 'Second line.' }
      ]
    }
  ]);

  const text = cleanText(adfToText(doc));
  assert.match(text, /First paragraph\./);
  assert.match(text, /@Jane Doe wrote https:\/\/demo\.atlassian\.net\/wiki\/pages\/1/);
  assert.match(text, /Second line\./);
});

test('adfToText returns an empty string for null', () => {
  assert.equal(adfToText(null), '');
  assert.equal(adfToText(undefined), '');
});

test('htmlToText converts Confluence storage HTML, lists, tables and entities', () => {
  const html =
    '<h2>Decision</h2><p>We chose <strong>in-process retry</strong> &amp; backoff.</p>' +
    '<ul><li>Drop the queue</li><li>Keep keys &lsquo;24h&rsquo;</li></ul>' +
    '<table><tr><th>Option</th><th>Cost</th></tr><tr><td>A</td><td>Low</td></tr></table>' +
    '<script>alert(1)</script>';

  const text = htmlToText(html);
  assert.match(text, /Decision/);
  assert.match(text, /We chose in-process retry & backoff\./);
  assert.match(text, /- Drop the queue/);
  assert.match(text, /- Keep keys ‘24h’/);
  assert.match(text, /Option \| Cost \|/);
  assert.doesNotMatch(text, /alert/);
});

test('textToAdf splits lines into paragraphs and round-trips through adfToText', () => {
  const adf = textToAdf('Line one\n\nLine two');
  assert.equal(adf.type, 'doc');
  assert.equal(adf.content.length, 2);
  assert.equal(cleanText(adfToText(adf)), 'Line one\nLine two');
});

test('safeHttpUrl accepts only http(s) URLs', () => {
  assert.equal(safeHttpUrl('https://example.com/a'), 'https://example.com/a');
  assert.equal(safeHttpUrl('javascript:alert(1)'), null);
  assert.equal(safeHttpUrl('data:text/html,hi'), null);
  assert.equal(safeHttpUrl('not a url'), null);
  assert.equal(safeHttpUrl(null), null);
});

test('truncate respects the maximum length', () => {
  assert.equal(truncate('short', 10), 'short');
  assert.equal(truncate('abcdefghijkl', 10).length, 10);
  assert.ok(truncate('abcdefghijkl', 10).endsWith('…'));
  assert.equal(truncate('keep the idempotency keys', 15), 'keep the…');
  assert.equal(truncate('keep the idempotency keys', 21), 'keep the idempotency…');
});
