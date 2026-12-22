/**
 * Text helpers shared by the Decision Trail core.
 *
 * Jira Cloud returns rich text as Atlassian Document Format (ADF) and
 * Confluence returns storage-format HTML. The deterministic extraction engine
 * only ever sees clean plain text, so every adapter funnels content through
 * these helpers first.
 */

const BLOCK_TYPES = new Set([
  'doc',
  'paragraph',
  'heading',
  'listItem',
  'codeBlock',
  'blockquote',
  'panel',
  'bulletList',
  'orderedList',
  'expand',
  'nestedExpand',
  'mediaSingle',
  'table',
  'tableRow'
]);

/**
 * Convert an Atlassian Document Format node into plain text.
 * @param {unknown} node
 * @returns {string}
 */
export function adfToText(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfToText).join('');
  if (typeof node !== 'object') return String(node);

  const type = node.type;
  if (type === 'text') return node.text ?? '';
  if (type === 'hardBreak') return '\n';
  if (type === 'mention') {
    const label = node.attrs?.text ?? node.attrs?.displayName ?? node.attrs?.id;
    return label ? `@${label}` : '';
  }
  if (type === 'inlineCard' || type === 'blockCard') {
    return node.attrs?.url ?? '';
  }
  if (type === 'emoji') return node.attrs?.shortName ?? node.attrs?.text ?? '';

  const children = Array.isArray(node.content) ? node.content.map(adfToText).join('') : '';

  if (type === 'tableCell' || type === 'tableHeader') {
    return `${children} | `;
  }
  if (BLOCK_TYPES.has(type) || type === 'listItem') {
    if (!children) return '';
    return children.endsWith('\n') ? children : `${children}\n`;
  }
  return children;
}

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  copy: '©'
};

/**
 * Decode the small set of HTML entities that matter for Confluence storage text.
 * @param {string} input
 * @returns {string}
 */
export function decodeEntities(input) {
  return String(input)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-z]+);/gi, (match, name) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

/**
 * Convert Confluence storage-format HTML into plain text.
 * @param {string} html
 * @returns {string}
 */
export function htmlToText(html) {
  if (html == null) return '';
  let text = String(html);
  text = text.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<li[^>]*>/gi, '\n- ');
  text = text.replace(/<\/(p|div|li|h[1-6]|tr|blockquote|pre|table|ul|ol)>/gi, '\n');
  text = text.replace(/<\/t[dh]>/gi, ' | ');
  text = text.replace(/<[^>]+>/g, '');
  text = decodeEntities(text);
  return cleanText(text);
}

/**
 * Normalise line endings and whitespace while keeping line boundaries, which
 * sentence splitting relies on.
 * @param {string} text
 * @returns {string}
 */
export function cleanText(text) {
  if (text == null) return '';
  const lines = String(text)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter((line) => line.length > 0);
  return lines.join('\n').trim();
}

/**
 * @param {string} text
 * @returns {string}
 */
export function collapseWhitespace(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Truncate to at most `max` characters, adding an ellipsis when cut. The cut
 * moves back to a word boundary unless that would drop too much of the text.
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
export function truncate(text, max) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  if (max <= 1) return '…';
  let cut = value.slice(0, max - 1);
  if (/\S/.test(value[max - 1])) {
    const boundary = cut.search(/\s\S*$/);
    if (boundary >= max / 2) cut = cut.slice(0, boundary);
  }
  return `${cut.trimEnd()}…`;
}

/**
 * Return clean plain text from either ADF, a plain string, or a Confluence body.
 * @param {unknown} value
 * @returns {string}
 */
export function toPlainText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return cleanText(value);
  if (typeof value === 'object' && value.type === 'doc') return cleanText(adfToText(value));
  return cleanText(adfToText(value));
}

/**
 * Build a minimal ADF document from plain text (used for Jira comments and
 * demo issues). Each line becomes a paragraph so line breaks survive in Jira.
 * @param {string} text
 * @returns {{type: string, version: number, content: Array<object>}}
 */
export function textToAdf(text) {
  const lines = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const content = lines.map((line) => ({
    type: 'paragraph',
    content: [{ type: 'text', text: line }]
  }));

  if (content.length === 0) {
    content.push({ type: 'paragraph', content: [{ type: 'text', text: ' ' }] });
  }

  return { type: 'doc', version: 1, content };
}

/**
 * Escape HTML special characters for Confluence storage-format demo pages.
 * @param {string} text
 * @returns {string}
 */
export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Only allow http(s) links to reach the panel or MCP output.
 * @param {unknown} value
 * @returns {string|null}
 */
export function safeHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.toString();
  } catch {
    // ignore malformed URLs
  }
  return null;
}
