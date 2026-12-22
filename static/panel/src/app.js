import { invoke, view } from '@forge/bridge';

const state = {
  loading: true,
  error: null,
  issueKey: null,
  projectKey: null,
  trail: null,
  notice: null,
  copied: false,
  demo: { loading: false, error: null },
  form: { open: false, submitting: false, error: null, draft: { decision: '', rationale: '' } }
};

/* ------------------------------------------------------------------ */
/* Small DOM helper — text nodes only, never innerHTML with app data.  */
/* ------------------------------------------------------------------ */

function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') element.className = value;
    else if (key === 'text') element.textContent = value;
    else if (key === 'value') element.value = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      element.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) element.setAttribute(key, '');
    else element.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}

function safeHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.toString();
  } catch {
    // ignore malformed URLs
  }
  return null;
}

function formatDate(value, withTime = false) {
  if (!value) return 'Unknown date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  try {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      // Same time zone as the server-built summary, so one decision never shows two dates.
      timeZone: 'UTC',
      ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {})
    }).format(date);
  } catch {
    return String(value).slice(0, 10);
  }
}

function initials(name) {
  const parts = String(name ?? '?').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return parts.slice(0, 2).map((part) => part[0].toUpperCase()).join('');
}

function errorMessage(error) {
  if (!error) return 'Something went wrong.';
  if (typeof error === 'string') return error;
  if (error.message) {
    try {
      const parsed = JSON.parse(error.message);
      if (parsed?.message) return parsed.message;
    } catch {
      // plain message
    }
    return error.message;
  }
  return String(error);
}

function sourceLabel(decision) {
  switch (decision.sourceType) {
    case 'jira-issue':
      return 'Jira description';
    case 'jira-comment':
      return decision.structured ? 'Recorded decision' : 'Jira comment';
    case 'jira-history':
      return 'Jira history';
    case 'confluence-page':
      return 'Confluence page';
    default:
      return 'Source';
  }
}

/* ------------------------------------------------------------------ */
/* Data loading                                                        */
/* ------------------------------------------------------------------ */

async function loadTrail(issueKeyOverride) {
  if (issueKeyOverride) state.issueKey = issueKeyOverride;
  state.loading = true;
  state.error = null;
  render();
  try {
    const data = await invoke('getTrail', { issueKey: state.issueKey });
    state.trail = data;
  } catch (error) {
    state.error = errorMessage(error);
  } finally {
    state.loading = false;
    render();
  }
}

async function handleRecordSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const decision = String(form.elements.decision.value ?? '').trim();
  const rationale = String(form.elements.rationale.value ?? '').trim();
  state.form.draft = { decision, rationale };

  if (!decision) {
    state.form.error = 'Enter a one-line decision.';
    state.form.open = true;
    render();
    return;
  }

  state.form.submitting = true;
  state.form.error = null;
  state.form.open = true;
  render();

  try {
    const result = await invoke('recordDecision', { issueKey: state.issueKey, decision, rationale });
    state.form.submitting = false;
    state.form.open = false;
    state.form.draft = { decision: '', rationale: '' };
    state.notice = {
      type: 'success',
      text: `Decision recorded on ${state.issueKey}${result?.commentId ? ` (comment ${result.commentId})` : ''}. The trail has been refreshed.`,
      url: safeHttpUrl(result?.url),
      linkText: 'Open the comment'
    };
    await loadTrail();
  } catch (error) {
    state.form.submitting = false;
    state.form.error = errorMessage(error);
    state.form.open = true;
    render();
  }
}

async function handleDemoClick() {
  state.demo.loading = true;
  state.demo.error = null;
  render();
  try {
    const result = await invoke('loadDemoData', { projectKey: state.projectKey ?? undefined });
    const warnings = result?.warnings ?? [];
    state.notice = {
      type: 'success',
      text: `Demo workspace created: ${result.issueKey} (${result.created?.comments ?? 0} comments, ${result.created?.pages?.length ?? 0} Confluence pages).${
        warnings.length ? ` Notes: ${warnings.join(' ')}` : ''
      }`,
      url: safeHttpUrl(result?.issueUrl),
      linkText: `Open ${result.issueKey}`
    };
  } catch (error) {
    state.demo.error = errorMessage(error);
  } finally {
    state.demo.loading = false;
    render();
  }
}

async function copySummary() {
  const plain = state.trail?.summary?.plainText;
  if (!plain) return;
  try {
    await navigator.clipboard.writeText(plain);
    state.copied = true;
    render();
    window.setTimeout(() => {
      state.copied = false;
      render();
    }, 1600);
  } catch {
    // Clipboard permission can be blocked in the iframe; the text stays visible.
  }
}

/* ------------------------------------------------------------------ */
/* Renderers                                                           */
/* ------------------------------------------------------------------ */

function renderHeader(trail) {
  const summary = trail?.issue?.summary;
  return h(
    'header',
    { class: 'dt-header' },
    h(
      'div',
      { class: 'dt-brand' },
      h('img', { src: './icon.svg', alt: '', width: '30', height: '30', class: 'dt-logo' }),
      h(
        'div',
        { class: 'dt-brand-text' },
        h('h1', { class: 'dt-title' }, 'Decision Trail'),
        h(
          'p',
          { class: 'dt-subtitle', title: summary ? `${state.issueKey} — ${summary}` : state.issueKey ?? '' },
          state.issueKey ? `${state.issueKey}${summary ? ` · ${summary}` : ''}` : 'Why was this decided?'
        )
      )
    ),
    h(
      'button',
      {
        class: 'dt-button dt-button--ghost',
        type: 'button',
        onclick: () => loadTrail(),
        disabled: state.loading,
        title: 'Refresh decision trail'
      },
      state.loading ? 'Refreshing…' : 'Refresh'
    )
  );
}

function renderNotice() {
  if (!state.notice) return null;
  const link = state.notice.url
    ? h('a', { class: 'dt-link', href: state.notice.url, target: '_blank', rel: 'noopener noreferrer' }, state.notice.linkText ?? 'Open', ' ↗')
    : null;
  return h(
    'div',
    { class: `dt-alert dt-alert--${state.notice.type === 'success' ? 'success' : 'info'}`, role: 'status' },
    h('span', { class: 'dt-alert-text' }, state.notice.text),
    link
  );
}

function renderSummary(trail) {
  const summary = trail.summary;
  if (!summary) return null;
  return h(
    'section',
    { class: 'dt-card dt-summary', 'aria-label': '30-second summary' },
    h(
      'div',
      { class: 'dt-summary-head' },
      h('span', { class: 'dt-eyebrow' }, '30-second summary'),
      h(
        'div',
        { class: 'dt-chips' },
        h('span', { class: 'dt-chip' }, `${summary.readTimeSeconds ?? 30} sec read`),
        h('span', { class: 'dt-chip dt-chip--quiet', title: 'Extraction is rule-based. No Forge LLM calls are made.' }, 'Deterministic · 0 LLM')
      )
    ),
    h('h2', { class: 'dt-summary-headline' }, summary.headline),
    h('p', { class: 'dt-summary-body' }, summary.body),
    summary.bullets?.length
      ? h(
          'ul',
          { class: 'dt-summary-bullets' },
          summary.bullets.map((bullet) =>
            h(
              'li',
              {},
              h('span', { class: 'dt-bullet-date' }, formatDate(bullet.date)),
              h('span', { class: 'dt-bullet-text' }, bullet.text)
            )
          )
        )
      : null,
    h(
      'div',
      { class: 'dt-summary-actions' },
      h(
        'button',
        { class: 'dt-button dt-button--small', type: 'button', onclick: copySummary, disabled: !summary.plainText },
        state.copied ? 'Copied' : 'Copy summary'
      )
    )
  );
}

function renderDecision(decision) {
  const url = safeHttpUrl(decision.sourceUrl);
  const details = decision.breakdownDetails ?? [];
  const people = decision.people ?? [];

  return h(
    'li',
    { class: 'dt-timeline-item' },
    h('span', { class: 'dt-timeline-dot', 'aria-hidden': 'true' }),
    h(
      'article',
      { class: 'dt-card dt-decision' },
      h(
        'div',
        { class: 'dt-decision-meta' },
        h('time', { class: 'dt-date', datetime: decision.date ?? undefined }, formatDate(decision.date)),
        h('span', { class: 'dt-badge dt-badge--source' }, sourceLabel(decision)),
        h(
          'span',
          { class: 'dt-score', title: 'Deterministic confidence score (see breakdown below)' },
          decision.score != null ? `Score ${Number(decision.score).toFixed(2)}` : 'Score —'
        )
      ),
      h('h3', { class: 'dt-decision-title' }, decision.decision),
      h(
        'div',
        { class: 'dt-rationale' },
        h('span', { class: 'dt-rationale-label' }, decision.structured ? 'Rationale' : 'Evidence'),
        h('blockquote', { class: 'dt-rationale-text' }, decision.rationale || 'No rationale text found.')
      ),
      h(
        'div',
        { class: 'dt-source-row' },
        url
          ? h('a', { class: 'dt-link dt-source-link', href: url, target: '_blank', rel: 'noopener noreferrer' }, decision.sourceTitle || 'Open source', ' ↗')
          : h('span', { class: 'dt-muted' }, decision.sourceTitle || 'Source unavailable')
      ),
      people.length
        ? h(
            'div',
            { class: 'dt-people-inline' },
            people.map((person) =>
              h(
                'span',
                { class: 'dt-person-pill', title: person.role ?? '' },
                h('span', { class: 'dt-avatar dt-avatar--small', 'aria-hidden': 'true' }, initials(person.name)),
                h('span', {}, person.name),
                person.role ? h('span', { class: 'dt-person-role' }, ` · ${person.role}`) : null
              )
            )
          )
        : null,
      decision.reconfirmedCount > 0
        ? h(
            'div',
            { class: 'dt-lineage' },
            h('span', { class: 'dt-lineage-label' }, `Reconfirmed ${decision.reconfirmedCount}× later:`),
            h(
              'ul',
              { class: 'dt-lineage-list' },
              (decision.reaffirmations ?? []).map((item) => {
                const itemUrl = safeHttpUrl(item.sourceUrl);
                return h(
                  'li',
                  {},
                  h('span', { class: 'dt-bullet-date' }, formatDate(item.date)),
                  ' ',
                  itemUrl
                    ? h('a', { class: 'dt-link', href: itemUrl, target: '_blank', rel: 'noopener noreferrer' }, item.sourceTitle || 'Source', ' ↗')
                    : h('span', {}, item.sourceTitle || 'Source')
                );
              })
            )
          )
        : null,
      details.length
        ? h(
            'details',
            { class: 'dt-why' },
            h('summary', { class: 'dt-why-summary' }, 'Why this counts as a decision'),
            h(
              'ul',
              { class: 'dt-why-list' },
              details.map((item) =>
                h(
                  'li',
                  {},
                  h('span', { class: 'dt-why-label' }, item.label),
                  h('span', { class: 'dt-why-points' }, `+${Number(item.points).toFixed(2).replace(/\.00$/, '')}`)
                )
              )
            ),
            h('p', { class: 'dt-why-foot' }, 'Rule-based extraction: decision language + labels + recency + connection to this issue + explicit records.')
          )
        : null
    )
  );
}

function renderDecisions(trail) {
  const decisions = trail.decisions ?? [];
  return h(
    'section',
    { class: 'dt-section', 'aria-label': 'Decision timeline' },
    h(
      'div',
      { class: 'dt-section-head' },
      h('h2', { class: 'dt-section-title' }, `Decision timeline (${decisions.length})`),
      decisions.length > 1 ? h('span', { class: 'dt-section-hint' }, 'oldest → newest') : null
    ),
    decisions.length
      ? h('ol', { class: 'dt-timeline' }, decisions.map(renderDecision))
      : h(
          'div',
          { class: 'dt-card dt-empty' },
          h('p', { class: 'dt-empty-title' }, 'No decisions found yet'),
          h(
            'p',
            { class: 'dt-muted' },
            'Decision Trail looks for decision language in the description, comments, history, and linked Confluence pages. Record one below, or ask Rovo: "Why was this issue designed this way?"'
          )
        )
  );
}

function renderWhoElse(trail) {
  const people = trail.people ?? [];
  const twg = trail.teamworkGraph ?? {};
  return h(
    'section',
    { class: 'dt-card dt-people', 'aria-label': 'Who else knows' },
    h(
      'div',
      { class: 'dt-section-head' },
      h('h2', { class: 'dt-section-title' }, 'Who else knows?'),
      h(
        'span',
        {
          class: `dt-badge ${twg.used ? 'dt-badge--graph' : 'dt-badge--fallback'}`,
          title: twg.used ? 'Page contributors and related work owners came from the Teamwork Graph API.' : twg.reason ?? ''
        },
        twg.used ? 'Teamwork Graph' : 'REST fallback'
      )
    ),
    !twg.used && twg.reason ? h('p', { class: 'dt-note' }, twg.reason) : null,
    people.length
      ? h(
          'ul',
          { class: 'dt-people-grid' },
          people.map((person) =>
            h(
              'li',
              { class: 'dt-person' },
              h('span', { class: 'dt-avatar', 'aria-hidden': 'true' }, initials(person.name)),
              h(
                'div',
                { class: 'dt-person-body' },
                h('div', { class: 'dt-person-name' }, person.name),
                h('div', { class: 'dt-person-roles' }, (person.roles ?? []).join(' · ')),
                (person.reasons ?? []).length
                  ? h('div', { class: 'dt-person-reason' }, person.reasons[0])
                  : null,
                (person.sources ?? []).length
                  ? h(
                      'div',
                      { class: 'dt-person-sources' },
                      person.sources
                        .map((source) => {
                          const url = safeHttpUrl(source.url);
                          return url
                            ? h('a', { class: 'dt-link dt-link--small', href: url, target: '_blank', rel: 'noopener noreferrer' }, source.title || 'Source', ' ↗')
                            : null;
                        })
                        .filter(Boolean)
                    )
                  : null
              )
            )
          )
        )
      : h('p', { class: 'dt-muted' }, 'No people found yet. People appear as decisions, comments, pages, and related work are found.')
  );
}

function renderRecordForm() {
  const { submitting, error, open, draft } = state.form;
  return h(
    'details',
    {
      class: 'dt-card dt-form-card',
      open: open === true,
      ontoggle: (event) => {
        state.form.open = event.currentTarget.open;
      }
    },
    h('summary', { class: 'dt-form-summary' }, 'Record a decision'),
    h('p', { class: 'dt-muted dt-form-help' }, 'Adds a structured [decision] comment to this Jira issue. It appears in the trail immediately.'),
    error ? h('div', { class: 'dt-alert dt-alert--error', role: 'alert' }, error) : null,
    h(
      'form',
      { class: 'dt-form', onsubmit: handleRecordSubmit },
      h('label', { class: 'dt-label', for: 'dt-decision-input' }, 'Decision (one line)'),
      h('input', {
        id: 'dt-decision-input',
        name: 'decision',
        class: 'dt-input',
        type: 'text',
        maxlength: '300',
        required: true,
        placeholder: 'e.g. Drop the managed queue service',
        disabled: submitting,
        value: draft?.decision ?? ''
      }),
      h('label', { class: 'dt-label', for: 'dt-rationale-input' }, 'Rationale (optional)'),
      h('textarea', {
        id: 'dt-rationale-input',
        name: 'rationale',
        class: 'dt-textarea',
        rows: '3',
        maxlength: '2000',
        placeholder: 'Why? What trade-off was accepted?',
        disabled: submitting,
        value: draft?.rationale ?? ''
      }),
      h(
        'div',
        { class: 'dt-form-actions' },
        h(
          'button',
          { class: 'dt-button dt-button--primary', type: 'submit', disabled: submitting },
          submitting ? 'Saving…' : 'Save decision'
        )
      )
    )
  );
}

function renderFooter(trail) {
  const scanned = trail?.sources?.scanned ?? {};
  const warnings = trail?.sources?.warnings ?? [];
  return h(
    'footer',
    { class: 'dt-footer' },
    h(
      'div',
      { class: 'dt-stats' },
      `Scanned ${scanned.issue ?? 0} issue · ${scanned.comments ?? 0} comments · ${scanned.historyEntries ?? 0} history events · ${scanned.confluencePages ?? 0} Confluence pages`
    ),
    h(
      'div',
      { class: 'dt-footer-actions' },
      h(
        'button',
        {
          class: 'dt-button',
          type: 'button',
          onclick: handleDemoClick,
          disabled: state.demo.loading || !state.projectKey,
          title: state.projectKey ? 'Create a demo issue, comments, and Confluence pages in this site' : 'Project key unavailable'
        },
        state.demo.loading ? 'Creating demo…' : 'Load demo data'
      )
    ),
    state.demo.error ? h('div', { class: 'dt-alert dt-alert--error', role: 'alert' }, state.demo.error) : null,
    warnings.length
      ? h(
          'details',
          { class: 'dt-warnings' },
          h('summary', {}, `Notes (${warnings.length})`),
          h('ul', {}, warnings.map((warning) => h('li', {}, warning)))
        )
      : null,
    h('p', { class: 'dt-footnote' }, 'Storage: Jira comments + issue entity property. No Forge LLM calls. No Forge KVS.')
  );
}

function renderLoading() {
  return h(
    'div',
    { class: 'dt-loading', role: 'status', 'aria-live': 'polite' },
    h('div', { class: 'dt-skeleton dt-skeleton--title' }),
    h('div', { class: 'dt-skeleton dt-skeleton--line' }),
    h('div', { class: 'dt-skeleton dt-skeleton--line dt-skeleton--short' }),
    h('div', { class: 'dt-skeleton dt-skeleton--card' }),
    h('div', { class: 'dt-skeleton dt-skeleton--card' }),
    h('span', { class: 'dt-sr-only' }, 'Loading decision trail…')
  );
}

function renderError() {
  return h(
    'div',
    { class: 'dt-card dt-error', role: 'alert' },
    h('h2', { class: 'dt-error-title' }, 'Could not load the decision trail'),
    h('p', { class: 'dt-muted' }, state.error),
    h(
      'div',
      { class: 'dt-form-actions' },
      h('button', { class: 'dt-button dt-button--primary', type: 'button', onclick: () => loadTrail() }, 'Try again')
    )
  );
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;
  root.setAttribute('aria-busy', state.loading ? 'true' : 'false');

  const parts = [renderHeader(state.trail)];
  parts.push(renderNotice());

  if (state.loading && !state.trail) {
    parts.push(renderLoading());
  } else if (state.error && !state.trail) {
    parts.push(renderError());
  } else if (state.trail) {
    parts.push(renderSummary(state.trail));
    if (state.error) parts.push(h('div', { class: 'dt-alert dt-alert--error', role: 'alert' }, state.error));
    parts.push(renderDecisions(state.trail));
    parts.push(renderWhoElse(state.trail));
    parts.push(renderRecordForm());
    parts.push(renderFooter(state.trail));
  }

  root.replaceChildren(...parts.filter(Boolean));
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function init() {
  render();
  try {
    const context = await view.getContext();
    const issue = context?.extension?.issue ?? context?.issue ?? null;
    const project = context?.extension?.project ?? context?.project ?? null;
    state.issueKey = issue?.key ?? context?.issueKey ?? null;
    state.projectKey = project?.key ?? (state.issueKey ? state.issueKey.split('-')[0] : null);

    if (!state.issueKey) {
      state.loading = false;
      state.error = 'Open Decision Trail from a Jira issue to see its decision trail.';
      render();
      return;
    }
    await loadTrail();
  } catch (error) {
    state.loading = false;
    state.error = errorMessage(error);
    render();
  }
}

init();
