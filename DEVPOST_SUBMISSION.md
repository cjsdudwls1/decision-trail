# Devpost submission draft — Decision Trail

> **Before submitting, replace every `<PLACEHOLDER>` in this file:**
>
> | Placeholder | Where to get it |
> | --- | --- |
> | `<ATC-xxxxx>` | Marketplace review ticket for the free listing (App A) |
> | `<judge-app-id>` | UUID of the judge-preview Forge app (App B), the part after `ari:cloud:ecosystem::app/` |
> | `<judge-app-install-link>` | Installation link for App B (Developer Console → Distribution → Sharing) |
> | `<demo-video-url>` | Public YouTube URL of the < 5 minute demo video |
> | `<dev-site-url>` | Your Atlassian Cloud developer site (optional, for evidence screenshots) |
>
> Do not submit the app A id anywhere as an MCP endpoint; judges install App B.

---

## Project name

**Decision Trail**

## Tagline

Reconstruct why a Jira issue is the way it is — decisions, evidence, sources, and people — in the issue panel, in Rovo, and in any MCP client.

## Category

Apps for Software Teams

## Bonus prizes selected

- Best Agents (Rovo / Assignable agents)
- Best app with Atlassian MCP
- Best apps with Teamwork Graph integration
- Best Marketplace published app (free listing submitted)

---

## Inspiration

Teams record *what* they are doing in Jira, but rarely *why* they decided it. Months after an issue like `PAY-412` is written, the reasoning lives in a Confluence page nobody can find, a meeting note from last year, and the memory of someone who may have left the team. The result is repeated debates and rebuilding options that were already rejected.

Codegeist 2026 asks for tools that give teams shared understanding of "what's already been decided". We wanted to answer the question a developer actually asks when opening an old issue: **"Why is this like this — and who should I ask?"** — without spending a cent on LLM calls.

## What it does

Decision Trail adds a **Jira issue panel** that reconstructs the issue's decision lineage in seconds:

1. **Decision timeline** — the top 3 decisions behind the issue, oldest to newest: date, one-line decision, the evidence sentence or rationale, a link to the source (Jira description, comment, changelog, or Confluence page), the people involved, and any later reconfirmations of the same decision.
2. **"Why this counts as a decision"** — every decision shows its deterministic score breakdown: the decision language found (e.g. "we chose", "rejected", "대신"), source labels such as `adr`/`decision`, recency, connection to the issue, author role, and whether it was recorded explicitly as a `[decision]` comment.
3. **30-second summary** — a deterministic summary at the top of the panel (copyable), built from the ranked decisions.
4. **Who else knows?** — the people who hold context: decision authors, Confluence page contributors, issue assignee/commenters, and adjacent work owners from the **Teamwork Graph**. If graph scopes or org-admin installation are unavailable, the panel shows a "REST fallback" badge and builds the same list from Jira and Confluence REST history.
5. **Record a decision** — one line + optional rationale. It writes a structured `[decision]` comment to the issue (and updates the `decision-trail` issue entity property) and appears in the trail immediately.
6. **Load demo data** — on a blank site, one click creates a demo issue, three comments (one structured `[decision]` comment) and two Confluence pages so judges can see the whole flow in 30 seconds.

The same capabilities are exposed as:

- **Rovo agent "Decision Finder"** (`rovo:agent`) with the reusable skill `explain-decision` (`rovo:skill`) and three actions (`get-decision-trail`, `search-decisions`, `record-decision`) — ask "Why was this issue designed this way?" in Rovo chat and get an answer that cites sources and people.
- **MCP tools** (`rovo:mcp`): `get_decision_trail`, `search_decisions`, `record_decision`, available in Claude Code, Cursor, or any MCP-compatible client at `https://mcp.atlassian.com/forge/<judge-app-id>`.

## How we built it

- **Forge platform**: Custom UI `jira:issuePanel` (vanilla HTML/CSS/JS bundled with `@forge/bridge` via esbuild), Forge functions on `nodejs24.x`, `@forge/api` and `@forge/resolver`.
- **Deterministic extraction engine** (`src/core/decisionExtractor.js`): sentence splitting with offsets, English and Korean decision markers with word boundaries, a weighted score (decision language +2, ADR/decision label +3, 12-month linear recency 0–2, connection +3/+2/+1, team-lead author +1, explicit `[decision]` record +4, Jira resolution history +1), ±120-character evidence snippets, normalised sentence de-duplication that keeps the earliest occurrence as the original decision and attaches later occurrences as reconfirmations.
- **Jira**: issue (ADF→plain text), comments, changelog (resolution changes), JQL search on the enhanced `/rest/api/3/search/jql` endpoint with a legacy fallback, comment creation in ADF, and an issue entity property. All reads/writes use `api.asUser()`.
- **Confluence**: CQL search (`label IN ("adr","decision","decision-log") OR text ~ "<issue key>" OR text ~ "<keywords>"`), page bodies (storage HTML→text), labels, and version history expanded in the same search request, with the page creator and last editor as the Teamwork Graph fallback. Demo pages are created with the v2 REST API.
- **Teamwork Graph API**: curated GraphQL queries `confluencePageContributors` (page contributors) and `jiraWorkItemHierarchy` (adjacent work items and their assignee/reporter) through `api.asUser().requestTeamworkGraph`, with operation names prefixed `decisiontrail_…`. Missing scopes or errors fail soft into the REST fallback with an explicit reason.
- **MCP**: the `rovo:mcp` module exposes the three actions as tools; `src/core/mcpTools.js` holds the JSON Schemas, argument validation, and MCP `CallToolResult` envelopes; `mcp/SKILL.md` is the open-source skill for external clients.
- **Zero-cost design**: **no Forge LLM** (`@forge/llm` is not a dependency and is never called) and **no Forge KVS / `storage:app`** (decisions live in Jira comments + an issue entity property). That keeps the app inside Forge's free allowance and makes every answer reproducible and auditable.

## Challenges we ran into

- **Marketplace listing vs installation link.** Submitting an app for Marketplace listing stops it from being shareable via installation link — the opposite of what a hackathon submission needs. We solved it with an explicit two-app workflow (a free listing app for the review ticket and an unlicensed judge-preview copy with a separate `appId` for the installation link and MCP endpoint), documented in the README.
- **Free listing limits.** Multi-product Forge apps can only be listed as paid apps on Marketplace, so we kept Decision Trail a single-product Jira app and made Confluence enrichment best-effort instead of a hard dependency.
- **Teamwork Graph is Preview and requires org-admin installation.** We wrapped every TWG call so that missing scopes, a missing `cloudId`, null user nodes, or GraphQL errors never break the panel; the UI says whether Teamwork Graph or REST history supplied the people list.
- **Rovo MCP exposure is off by default.** We document the exact admin toggle path and provide a one-line `claude mcp add` command plus the open-source SKILL.md.
- **Making "why" explainable without an LLM.** Instead of asking a model to summarise, we built a scoring formula that returns its own breakdown, and we surface it in the panel ("Why this counts as a decision") and in every action/MCP response.

## Accomplishments we're proud of

- One working Forge app covering four bonus tracks with real modules: `rovo:agent`, `rovo:skill`, three `action` modules, `rovo:mcp`, Teamwork Graph consumption, and a free Marketplace listing path.
- A fully deterministic, testable core: **100+ automated assertions** across `node --test` suites (extraction engine, service orchestration, handlers/resolver/MCP, manifest and zero-cost constraints) with an in-memory Jira/Confluence/TWG fake — no Atlassian account needed to run them.
- A judge-friendly blank-site path: "Load demo data" creates the issue, comments, and pages, and the panel works even when Confluence or Teamwork Graph is unavailable.

## What we learned

- Most of the "AI assistant" value for a decision trail comes from **finding and citing evidence reliably**, not from generating prose. Deterministic extraction is faster, cheaper, reproducible, and never hallucinates a source.
- Designing for missing permissions up front (Confluence optional, Teamwork Graph optional) turned two grading risks into explainable product states.
- Forge Preview modules reward reading the manifest reference carefully: `action` (not `rovo:action`), `app.rovo` metadata, `tools` on `rovo:mcp`, SKILL.md frontmatter with matching directory name and `allowed-tools`, operation names prefixed for the TWG gateway.

## What's next

- Persist richer structured decision metadata (supersedes/superseded-by links between decisions) in entity properties for multi-issue lineage.
- Add a Confluence byline entry to show the same trail from ADR pages.
- Expand Teamwork Graph usage (team membership and space-linked teams) when the Preview schema stabilises.
- Optional persisted-Cypher queries for cross-project decision search.

## Built With

`forge`, `jira`, `confluence`, `rovo`, `teamwork-graph`, `mcp`, `node.js`, `javascript`, `esbuild`, `css`, `html`, `@forge/api`, `@forge/resolver`, `@forge/bridge`, `node:test`

---

## Try it out — testing instructions for judges

Placeholders to fill before submitting: `<judge-app-install-link>`, `<judge-app-id>`, `<dev-site-url>`, `<demo-video-url>`.

1. **Install** Click the installation link (`<judge-app-install-link>`) while signed in to a Jira site where you are an admin (or ask an admin). Install for **Jira**. Confluence is optional.
2. **Open an issue** Open any Jira issue → open the app panel menu (the ••• button near the issue summary) → choose **Decision Trail**. You should see the Decision Trail panel.
3. **Populate a blank site in one click** Click **Load demo data**. The app creates a demo issue (e.g. `PAY-900`) with three comments and two Confluence pages if Confluence is available, and shows a link to the new issue. Open that issue → **Decision Trail** → you will see:
   - a 30-second summary,
   - three decisions with date, evidence/rationale, source link, people, and "Why this counts as a decision" score breakdown,
   - "Who else knows?" with either a **Teamwork Graph** or **REST fallback** badge,
   - a "Record a decision" form.
4. **Record a decision** On any issue, open **Record a decision**, enter a one-line decision and optional rationale, and save. A `[decision]` comment is added to Jira and the decision appears in the trail immediately.
5. **Rovo (if your site has Rovo)** Open Rovo chat and choose the **Decision Finder** agent, then ask *"Why was this issue designed this way?"* while viewing an issue (or ask *"Why was PAY-412 designed this way?"* using one of your issues). The agent calls `get-decision-trail` and answers with dates, rationale, source links, and people. The read-only workflow is bundled as the `explain-decision` skill.
6. **MCP (Claude Code / Cursor)**
   - A site or organisation admin must enable the tools once: **Atlassian Administration → Apps → Sites → your site → Connected apps → Decision Trail → Tools**, turn on the tools.
   - Add the server:

     ```bash
     claude mcp add --transport http decision-trail https://mcp.atlassian.com/forge/<judge-app-id>
     ```

   - In Claude Code run `/mcp`, approve the OAuth consent screen, select your site, then try:
     - `get_decision_trail { "issueKey": "PAY-412" }` (use an issue key in your site)
     - `search_decisions { "query": "queue service" }`
     - `record_decision { "issueKey": "PAY-412", "decision": "Drop the managed queue service", "rationale": "Lower cost and latency outweighed isolation." }`
   - The open-source skill for external clients is at `https://github.com/cjsdudwls1/decision-trail/blob/main/mcp/SKILL.md`.
7. **Teamwork Graph (optional)** Teamwork Graph requires the app to be installed by an organisation admin with the `read:graph:*` scopes granted. If it is not granted, the panel shows **REST fallback** and the trail still works — this is expected and explained in the panel.
8. **No Rovo or MCP?** The issue panel and the three MCP tools' underlying actions work independently; the panel delivers the full decision trail value on its own.

### Open-source SKILL.md (Best MCP bonus)

Repository: `https://github.com/cjsdudwls1/decision-trail`

- Skill for MCP clients: `mcp/SKILL.md`
- Forge `rovo:skill` bundle: `skills/explain-decision/SKILL.md` (+ `references/evidence-and-scoring.md`)

---

## Bonus prize evidence

### Best Agents (Rovo / Assignable agents)

> "Decision Trail ships a `rovo:agent` ('Decision Finder') plus a reusable `rovo:skill` (`explain-decision`, `SKILL.md`) and three `rovo:action` modules (`get-decision-trail`, `search-decisions`, `record-decision`) that other agents can invoke as tools."

Evidence: `manifest.yml` modules `rovo:agent` (`decision-finder`), `rovo:skill` (`explain-decision`, `source.dir: skills/explain-decision`, `dependencies.tools: [get-decision-trail, search-decisions]`), `action` × 3 (functions `index.getTrail`, `index.searchDecisions`, `index.recordDecision`). Demo video scene at 0:55–1:40 shows the agent invoking actions in Rovo chat and answering with source links.

### Best app with Atlassian MCP

> "The same three actions are exposed through a `rovo:mcp` module at `https://mcp.atlassian.com/forge/<judge-app-id>`, and we publish an open-source `SKILL.md` so Claude Code and Cursor users get the workflow out of the box."

Evidence: `manifest.yml` module `rovo:mcp` (`dt-mcp`, `tools: [get-decision-trail, search-decisions, record-decision]`); `src/core/mcpTools.js` tool schemas + validation; `mcp/SKILL.md` at `https://github.com/cjsdudwls1/decision-trail`; demo video scene at 1:40–2:20 shows `claude mcp add`, the `/mcp` connection check, and a `get_decision_trail` tool call (the one-time OAuth consent is completed before recording).

### Best apps with Teamwork Graph integration

> "Decision Trail queries the Teamwork Graph API (`confluencePageContributors`, `jiraWorkItemHierarchy`) through `api.asUser().requestTeamworkGraph` to answer 'who else holds this context' (page contributors and adjacent work owners), with a Jira/Confluence REST fallback when graph scopes are not granted."

Evidence: `src/forgeAdapters.js` (`PAGE_CONTRIBUTORS_QUERY`, `RELATED_ITEMS_QUERY`, `teamworkGraph.getContextPeople`), manifest scopes `read:graph:issue:jira`, `read:graph:page:confluence`, `read:graph:user:atlassian`, panel "Who else knows?" section with Teamwork Graph / REST fallback badge (`src/core/people.js`, `decisionService.js`). Demo video scene at 2:20–2:50.

### Best Marketplace published app

> "Submitted for Marketplace listing (free app). Review ticket: **`<ATC-xxxxx>`**."

Listing details (if published before judging): `<Marketplace listing URL>` — free, no licensing, single-product Jira app. The listing is submitted from a **separate** Forge app id from the judge-preview installation link, because Marketplace listing submission disables installation-link sharing (documented in README §6).

---

## Demo video outline (YouTube, public, < 5 minutes, no copyrighted music)

Placeholders: `<demo-video-url>`

| Time | Screen | Narration point |
| --- | --- | --- |
| 0:00–0:20 | Jira issue `PAY-412` | "This issue records what was built, but the why is scattered across comments and pages. Before changing it, we need to know why it was designed this way." |
| 0:20–0:55 | Decision Trail panel → 30-second summary + 3-decision timeline | "Three clicks: decisions, evidence, sources, people — and why each one counts as a decision." |
| 0:55–1:40 | Rovo chat with Decision Finder | Agent calls `get-decision-trail` / `search-decisions`, answers with sources and people |
| 1:40–2:20 | Claude Code: `/mcp` → `get_decision_trail` | "AI outside Atlassian uses the same context through `rovo:mcp`." Show the tool call JSON |
| 2:20–2:50 | Panel "Who else knows?" | Teamwork Graph contributors + adjacent work owners; show the fallback badge works too |
| 2:50–3:30 | Record a decision | Comment written, trail refreshes immediately |
| 3:30–4:10 | Blank site → Load demo data → open demo issue | "Judges can reproduce everything in 30 seconds." |
| 4:10–4:30 | Closing card | Target user, problem, zero LLM cost, open-source SKILL.md, Marketplace ticket `<ATC-xxxxx>` |

---

## Submission checklist

- [ ] `manifest.yml` has the real `app.id` for the copy you deploy as App A / App B (never commit the real ids)
- [ ] App A submitted for free Marketplace listing → review ticket `<ATC-xxxxx>`
- [ ] App B (judge preview, unlicensed) deployed and installed; Sharing link `<judge-app-install-link>` works logged out
- [ ] `<judge-app-id>` inserted in testing instructions and the MCP URL
- [ ] Demo video uploaded publicly on YouTube (< 5 min, original/free assets only), link `<demo-video-url>`
- [ ] Public GitHub repository `https://github.com/cjsdudwls1/decision-trail` pushed with commit history inside the submission period, including `mcp/SKILL.md` and `skills/explain-decision/SKILL.md`
- [ ] Category **Apps for Software Teams** selected; bonus prizes selected (Best Agents, Best MCP, Teamwork Graph, Marketplace)
- [ ] All text on Devpost is in English
- [ ] Screenshots captured: panel timeline, score breakdown, Rovo answer, Claude Code tool call, "Who else knows?", Marketplace ticket
- [ ] No secrets, app ids, or personal data in the repository or screenshots
