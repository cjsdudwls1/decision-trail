# Decision Trail

**Why was this Jira issue designed this way?**

Decision Trail is a Forge app for Atlassian Codegeist 2026 that reconstructs the decision lineage behind a Jira issue in seconds: a chronological list of decisions with the evidence sentence that proves each one, a source link, the people involved, who else holds the context, and a deterministic 30-second summary. The same three capabilities are available in the Jira issue panel, to Rovo agents, and to external AI clients through Atlassian's MCP endpoint.

- **No LLM calls, no Forge LLM credits** — extraction is a transparent, rule-based heuristic (`src/core/decisionExtractor.js`).
- **No Forge KVS / Forge Storage** — recorded decisions live in a structured Jira comment (`[decision] …`) plus an issue entity property.
- **Teamwork Graph with a REST fallback** — if graph scopes are missing, the app still works and says it used Jira/Confluence history instead.
- **One app, four Codegeist bonus tracks** — `rovo:agent` + `rovo:skill` + `action` modules, `rovo:mcp`, Teamwork Graph consumption, and a free Marketplace listing (with a separate judge-preview app id; see below).

---

## 1. What it does

| Surface | What you get |
| --- | --- |
| **Jira issue panel** (Custom UI, `jira:issuePanel`) | 30-second summary · decision timeline (top 3, oldest → newest) with date, one-line decision, evidence/rationale snippet, source link, people, reconfirmations, and an explainable score breakdown · "Who else knows?" · "Record a decision" form · "Load demo data" |
| **Rovo agent "Decision Finder"** (`rovo:agent`) + reusable **skill** `explain-decision` (`rovo:skill`) | Ask "Why was this issue designed this way?" in Jira chat. The agent calls `get-decision-trail`, cites sources and people, and only records a decision when explicitly asked |
| **MCP tools** (`rovo:mcp`) | `get_decision_trail`, `search_decisions`, `record_decision` in Claude Code, Cursor, or any MCP-compatible client |
| **Rovo actions** (`action`) | `get-decision-trail` (GET), `search-decisions` (GET), `record-decision` (CREATE) |

Recording a decision writes this Jira comment and updates the `decision-trail` issue entity property:

```
[decision] Decision: Drop the managed queue service for payments retries
Rationale: Lower operational cost and 40% lower p99 latency outweighed queue isolation.
Recorded-By: Min Park
Recorded-At: 2026-11-02T05:30:00.000Z
```

It appears in the trail immediately (explicit records receive the strongest score component).

---

## 2. How it works

```
Jira issue panel / Rovo agent / MCP client
        │
        ▼
src/handlers.js  (shared handlers + MCP toolset)
        │
        ▼
src/core/decisionService.js
  ├─ Jira: issue (ADF→text), comments, changelog (resolution changes)
  ├─ Confluence: CQL search → page bodies (HTML→text) + contributors (best effort)
  ├─ Teamwork Graph: curated queries confluencePageContributors,
  │                  jiraWorkItemHierarchy (optional; REST fallback otherwise)
  ├─ src/core/decisionExtractor.js  (deterministic extraction, scoring, lineage)
  ├─ src/core/people.js             ("Who else knows?")
  └─ src/core/demoData.js           ("Load demo data")
        │
        ▼
src/forgeAdapters.js  (@forge/api: requestJira / requestConfluence /
                       requestTeamworkGraph, always asUser())
```

- **Custom UI** assets live in `static/panel/` (`index.html`, `styles.css`, `src/app.js` → bundled `app.bundle.js` with `@forge/bridge`). It is a plain DOM app (no React) with safe text-node rendering, safe URL checks, keyboard focus styles, loading/empty/error states, and reduced-motion support.
- **Issue panel resolver**: `index.handler` exposes `getTrail`, `searchDecisions`, `recordDecision`, `loadDemoData`.
- **Rovo actions / MCP tools**: `index.getTrail`, `index.searchDecisions`, `index.recordDecision` receive `(payload, context)`; the issue key can come from `payload.issueKey` or from the surrounding Jira context (`payload.context.jira.issueKey` / `context.jira.issueKey`).

### Deterministic extraction rules

One candidate is produced per sentence containing at least one decision marker:

- English: `decided`, `we chose`, `going with`, `agreed to`, `rejected`, `trade-off` / `tradeoff`, `we will`, `instead of`, `ADR-<number>`, `decision:`
- Korean: `결정`, `채택`, `보류`, `대신`

Score (all components are returned in `scoreBreakdown` and rendered in the panel under "Why this counts as a decision"):

| Component | Points | Rule |
| --- | --- | --- |
| Decision language | +2 | At least one marker in the sentence |
| Decision label | +3 | Source labelled `adr`, `decision`, `decision-log`, `decision-*` |
| Recency | 0 … +2 | Linear decay over 12 months (2.0 today, 0 at 12 months) |
| Connection to the issue | +3 / +2 / +1 | Direct link (same issue, linked issue, URL linked from the issue, or text mentions the issue key) · same component · shared keyword |
| Author role | +1 | Author is a team lead (when Teamwork Graph / caller supplies it) |
| Explicit record | +4 | `[decision]` comment written by the panel or `record_decision` |
| Jira history event | +1 | Changelog changed the `resolution` field |

- **Evidence / rationale**: ±120 characters around the first decision marker (free text) or the explicit `Rationale:` field (`[decision]` comments).
- **Lineage**: the same sentence (normalised) found in several sources keeps the earliest occurrence as the original decision and attaches later occurrences as `reaffirmations` / `reconfirmedCount`. A leading `Decision:` field label is stripped so an ADR line and a meeting-note line de-duplicate correctly.
- **Output**: de-duplicated, ranked by score (ties: newer first), top 3 kept, returned oldest → newest for the timeline. `summary` is generated deterministically from those three.
- **Bounded reads**: up to 100 comments, 100 changelog entries, 6 Confluence pages, 5 Teamwork Graph page queries per request.

More detail: [`skills/explain-decision/references/evidence-and-scoring.md`](skills/explain-decision/references/evidence-and-scoring.md).

### Teamwork Graph ("Who else knows?")

- Curated queries (Preview, read-only, as the invoking user):
  - `confluencePageContributors(id: ari:cloud:confluence:{cloudId}:page/{pageId})` → `AtlassianUser { id accountId name }`
  - `jiraWorkItemHierarchy(id: ari:cloud:jira:{cloudId}:issue/{issueId})` → adjacent work items and their assignee/reporter (no `kinds` argument: the gateway answers "not implemented yet" when it is set)
- Queries are named `decisiontrail_PageContributors` / `decisiontrail_IssueNeighbours` (the gateway expects a `<company>_<operation>` name).
- If `cloudId` is missing, HTTP fails, every query fails, or scopes are not granted, `teamworkGraph = { used: false, fallback: true, reason }` and people are built from Jira (assignee, reporter, commenters, history actors) and the Confluence version history returned by search (page creator and last editor). The panel shows a **REST fallback** badge with the reason instead of failing.
- Teamwork Graph requires **organisation-admin installation** and the granular scopes declared in the manifest (`read:graph:issue:jira`, `read:graph:page:confluence`, `read:graph:user:atlassian`).

### Zero-cost and privacy

- **No `@forge/llm`** dependency or call anywhere; the app never consumes Forge LLM credits.
- **No `@forge/kvs` / `storage:app`**: recorded decisions are a Jira comment + `/rest/api/3/issue/{key}/properties/decision-trail` (entity property). Search is JQL + CQL, no index.
- **No Remote backend, no web triggers, no scheduled jobs** — only Forge functions running within the 200,000 GB-s/month free allowance.
- All Atlassian REST and Teamwork Graph calls run **as the invoking user** (`api.asUser()`), so results respect that user's Jira/Confluence permissions.
- **Confluence enrichment is best-effort.** The app is a single-product Jira app (required for a free Marketplace listing — multi-product apps can only be listed as paid). If Confluence access is unavailable in an installation, the trail still works on Jira data and reports a non-fatal warning.

---

## 3. Project structure

```
codegeist-2026-decision-trail/
├── manifest.yml                      Forge manifest (issue panel, functions, actions, agent, skill, MCP, scopes)
├── package.json                      @forge/api, @forge/resolver (+ esbuild, @forge/bridge, yaml for dev)
├── src/
│   ├── index.js                      Forge entrypoint: resolver handler + action functions
│   ├── handlers.js                   shared handlers for panel / Rovo actions / MCP
│   ├── forgeAdapters.js              Jira, Confluence, Teamwork Graph adapters (@forge/api, asUser)
│   └── core/
│       ├── decisionExtractor.js      deterministic extraction, scoring, lineage, summary
│       ├── decisionService.js        orchestration: trail, search, record, demo data
│       ├── people.js                 "Who else knows?" merge + fallback
│       ├── mcpTools.js               MCP tool schemas, validation, CallToolResult dispatcher
│       ├── demoData.js               demo issue/comments/Confluence pages
│       └── text.js                   ADF/HTML→text, text→ADF, truncation, safe URLs
├── static/panel/
│   ├── index.html                    Custom UI entry
│   ├── styles.css                    panel styling (responsive, accessible, reduced motion)
│   ├── src/app.js                    panel logic (bundled to app.bundle.js)
│   ├── app.bundle.js                 built bundle (includes @forge/bridge)
│   └── icon.svg                      original panel / agent icon
├── skills/explain-decision/
│   ├── SKILL.md                      rovo:skill instructions (allowed-tools: get-decision-trail search-decisions)
│   └── references/evidence-and-scoring.md
├── mcp/SKILL.md                      open-source skill for external MCP clients (Claude Code, Cursor)
├── scripts/build-panel.mjs           esbuild script
├── tests/                            node --test suites + in-memory Jira/Confluence/TWG fake
└── DEVPOST_SUBMISSION.md             English Devpost submission draft (placeholders marked)
```

---

## 4. Local development & tests

Requirements: **Node.js 20+** (tested on Node 22.14.0). No Atlassian account is needed for the tests.

```bash
npm install          # installs @forge/api, @forge/resolver, esbuild, @forge/bridge, yaml
npm test             # node --test tests/*.test.js
npm run build        # rebuilds static/panel/app.bundle.js from static/panel/src/app.js
```

Test suites:

- `tests/decisionExtractor.test.js` — markers, sentence splitting, recency, connection, score formula, structured parser, changelog history, lineage/dedupe, ranking, summary
- `tests/decisionService.test.js` — full trail with fixtures, TWG/Confluence fallback, `recordDecision` (comment + entity property + immediate trail update), `searchDecisions`, `loadDemoData`, validation
- `tests/handlers.test.js` — `@forge/resolver` definitions, Rovo action handlers (including issue context), MCP `tools/list` / `tools/call`, error envelopes, `src/index.js` export smoke test
- `tests/manifest.test.js` — manifest structure, handler wiring, action/agent/skill/MCP references, SKILL.md frontmatter rules, app.rovo limits, no `@forge/llm` / `@forge/kvs`, static panel assets
- `tests/text.test.js` — ADF/HTML conversion, ADF builder, safe URLs

Tests use `tests/helpers/fakeAdapters.js`, an in-memory implementation of the same adapter contract that `src/forgeAdapters.js` implements for Forge.

---

## 5. Deploy to a Forge developer site

You need an Atlassian Cloud developer site (`https://<your-site>.atlassian.net`) and the Forge CLI.

```bash
npm install -g @forge/cli        # or prefix commands with: npx @forge/cli
forge login                      # log in with your Atlassian account
cd codegeist-2026-decision-trail
forge register                   # creates the app and writes the real app.id into manifest.yml
                                 # (or `forge create` and paste this manifest/code)
forge lint                       # validates scopes and module declarations
forge deploy                     # bundles src/ + static/panel + skills/
forge install --site your-site.atlassian.net --product Jira
```

Notes:

- `forge register` replaces `ari:cloud:ecosystem::app/REPLACE_WITH_YOUR_APP_UUID` in `manifest.yml`. The app id is **not** committed.
- `forge lint` is the authority on exact scope names; the manifest declares `read:jira-work`, `write:jira-work`, `read:jira-user`, `read:confluence-content.all`, `write:confluence-content`, `read:space:confluence`, `write:page:confluence`, `search:confluence`, and the three granular Teamwork Graph scopes.
- In the current Forge manifest reference the Rovo action module is written as `action:` (not `rovo:action:`); `rovo:agent.actions`, `rovo:skill.dependencies.tools`, and `rovo:mcp.tools` all reference those action keys.
- Node runtime: `nodejs24.x`, `memoryMB: 256`, `architecture: arm64` (change if your site requires otherwise).
- Confluence pages are optional. To read or create them, install the app for Confluence as well (`forge install … --product Confluence`). If your site does not grant the Confluence scopes, the app still works on Jira issue description, comments, and changelog.
- After deploying a change to `static/panel/src/app.js`, run `npm run build` before `forge deploy` so `app.bundle.js` is current.

### Try it on a blank site

1. Open any Jira issue → **Decision Trail** panel (app panel menu).
2. Click **Load demo data**. The app creates a demo issue, three comments (one structured `[decision]` comment), and two Confluence pages (if Confluence is available), then gives you a link to the new issue.
3. Open the demo issue and click **Decision Trail** → you should see a 30-second summary, three decisions with rationale/sources/people, and "Who else knows?".
4. Alternatively, on any issue, use **Record a decision** (decision + rationale) → it appears in the trail immediately.
5. In Rovo chat, pick the **Decision Finder** agent and ask: *"Why was PAY-412 designed this way?"* (or open the issue and ask *"Why was this issue designed this way?"*).
6. For MCP, see the next sections.

### Rovo agent & skill

- Agent key `decision-finder`, name **Decision Finder** (`rovo:agent`); it has `get-decision-trail`, `search-decisions`, `record-decision` actions and the `explain-decision` skill.
- Skill `explain-decision` (`rovo:skill`, Preview) is defined by `skills/explain-decision/SKILL.md` with `dependencies.tools: [get-decision-trail, search-decisions]`; `allowed-tools` in the SKILL.md frontmatter lists the same two actions.
- `app.rovo` metadata (`tag: dtrail`, description, keywords) is declared because the app uses `rovo:skill` and `rovo:mcp` (Forge requires it for deployments after 2027-01-05).

### Enable and connect the MCP server

External MCP exposure is **off by default** and must be turned on by a site or organisation admin:

1. **Atlassian Administration → Apps → Sites → your site → Connected apps → Decision Trail → Tools** → turn on the tools you want to expose.
2. The endpoint is `https://mcp.atlassian.com/forge/<appId>`, where `<appId>` is the UUID part of `app.id` (the app installed on that site).
3. Claude Code:

   ```bash
   claude mcp add --transport http decision-trail https://mcp.atlassian.com/forge/<appId>
   ```

   Then run `/mcp`, approve the OAuth 2.1 consent screen, select the site, and call:
   - `get_decision_trail { "issueKey": "PAY-412" }`
   - `search_decisions { "query": "queue service", "limit": 10 }`
   - `record_decision { "issueKey": "PAY-412", "decision": "…", "rationale": "…" }`

4. Rovo Studio custom agents can also add the same tools without an external client.

The open-source skill for external clients is [`mcp/SKILL.md`](mcp/SKILL.md).

---

## 6. Marketplace app ID split (required for the free listing bonus)

**The trap:** apps that have been submitted for Marketplace listing **cannot be shared via installation link** anymore (Atlassian distribution docs). But Codegeist judges need an installation link, and the Marketplace bonus needs a listing submission (review ticket). Run the app under **two app IDs**:

| | App A — `Decision Trail` | App B — `Decision Trail (Judge Preview)` |
| --- | --- | --- |
| Purpose | Marketplace listing (free) → review ticket | Judge installation link, demo video, MCP endpoint |
| `app.id` | `ari:cloud:ecosystem::app/<uuid-A>` | `ari:cloud:ecosystem::app/<uuid-B>` |
| Licensing | none (free app) | none (unlicensed) |
| Install | your dev site | judges' sites via Sharing link |
| MCP URL | not shared | `https://mcp.atlassian.com/forge/<uuid-B>` |

Steps:

1. **App A (listing)**: register a new app (`forge register` from the clean repo copy, or Developer Console), keep the real app id in your local working copy, deploy, install on your site, then submit the free listing in the Developer Console (Marketplace → Listing). Record the review ticket, e.g. **`ATC-xxxxx`**. Do not add a `license` field or multi-product `compatibility` — free Marketplace listings must be single-product.
2. **App B (judge preview)**: copy this project to a second folder **without `.forge/`** (or simply replace `app.id` in a second working copy). Run `forge register` to create a second app, confirm `manifest.yml` has the new id, `forge deploy`, then `forge install --site your-site.atlassian.net --product Jira`. In Developer Console → app B → **Distribution → Sharing**, enable the sharing settings and copy the **installation link**. Keep app B unlicensed.
3. Verify that app B's installation link works while logged out/incognito, and that the judge can install and open the issue panel.
4. Put app B's id (UUID) in the Devpost MCP instructions and the open-source SKILL.md placeholder:
   `https://mcp.atlassian.com/forge/<uuid-B>`
5. Record both placeholders in `DEVPOST_SUBMISSION.md`: review ticket `<ATC-xxxxx>` and app B UUID `<judge-app-id>`.

> Note: do **not** declare `app.compatibility` (multi-product) for the listing app in this repo. Multi-product compatible Forge apps with a required Atlassian app can only be listed as **paid** apps on Marketplace; Decision Trail is a free listing and therefore stays a single-product Jira app, with Confluence enrichment as an optional best-effort layer. If you want Confluence guaranteed in the judge environment, mention in the test notes that the app runs fully on Jira data and that Confluence pages are created only if Confluence is available to the installation.

---

## 7. Tools reference

| MCP tool | Manifest action key | Verb | Inputs | Output summary |
| --- | --- | --- | --- | --- |
| `get_decision_trail` | `get-decision-trail` | GET | `issueKey` | `issue`, `summary` (30-sec), `decisions[3]`, `people`, `teamworkGraph`, `sources`, `stats` |
| `search_decisions` | `search-decisions` | GET | `query`, optional `limit` (1–50) | `query`, `count`, `results[]` (`issueKey`, `decision`, `rationale`, `date`, `score`, `sourceUrl`, `people`, `otherSources`) |
| `record_decision` | `record-decision` | CREATE | `issueKey`, `decision`, optional `rationale` | `ok`, `commentId`, `url`, `recordedAt`, `recordedBy`, `propertySaved` |

Validation errors return clear messages (for example "not a valid Jira issue key", "Missing required input …") either as MCP `isError: true` results or rejected Rovo action calls.

---

## 8. Known limitations

- Heuristic markers are high-recall: rhetorical "we will …" sentences can become weak candidates (they lack labels/direct links and rank lower). The score breakdown makes this visible rather than hiding it.
- Free-text rationale is a ±120-character evidence snippet, not a generated summary (there is no LLM). `[decision]` comments carry an explicit rationale field.
- Confluence page body hydration is limited to 6 pages and Teamwork Graph page contributor queries to 5 pages per request.
- Teamwork Graph is in Preview: the curated query fields come from the published Preview schema (`confluencePageContributors`, `jiraWorkItemHierarchy`); if Atlassian changes them, the adapter fails soft and the REST fallback keeps the panel working.
- The panel uses `@forge/bridge` bundled into `static/panel/app.bundle.js` (no build step needed at deploy time; rebuild with `npm run build` after editing `static/panel/src/app.js`).

---

## 9. License

MIT (see `package.json`). Original code written for Atlassian Codegeist 2026.
