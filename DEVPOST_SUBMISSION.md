# Devpost submission: Decision Trail

This is the text submitted to Devpost for Codegeist 2026.

| Field | Value |
| --- | --- |
| Project name | Decision Trail |
| Tagline | See why a Jira issue is the way it is — decisions, evidence, sources, and people — without an LLM call. |
| Project page | https://devpost.com/software/decision-trail-jv7f48 |
| Category | Apps for Software Teams |
| Bonus prize | Best apps with Teamwork Graph |
| Demo video | https://youtu.be/R05GZCoyk6Y |
| Source code | https://github.com/cjsdudwls1/decision-trail |
| Installation link | Provided to the judges in the submission form |

---

## About the project

### Inspiration

Teams record *what* they are doing in Jira, but rarely *why* they decided it. Months after an issue like `PAY-412` is written, the reasoning lives in a Confluence page nobody can find, a meeting note from last year, and the memory of someone who may have left the team. The result is repeated debates and rebuilding options that were already rejected.

Codegeist 2026 asks for tools that give teams shared understanding of "what's already been decided". We wanted to answer the question a developer actually asks when opening an old issue: **"Why is this like this — and who should I ask?"** — without spending a cent on LLM calls.

### What it does

Decision Trail adds a **Jira issue panel** that reconstructs the issue's decision lineage in seconds:

1. **Decision timeline** — the top 3 decisions behind the issue, oldest to newest: date, one-line decision, the evidence sentence or rationale, a link to the source (Jira description, comment, changelog, or Confluence page), the people involved, and any later reconfirmations of the same decision.
2. **"Why this counts as a decision"** — every decision shows its deterministic score breakdown: the decision language found (e.g. "we chose", "rejected"), source labels such as `adr`/`decision`, recency, connection to the issue, author role, and whether it was recorded explicitly as a `[decision]` comment. English and Korean decision language are both supported.
3. **30-second summary** — a deterministic summary at the top of the panel (copyable), built from the ranked decisions.
4. **Who else knows?** — the people who hold context: decision authors, Confluence page contributors, issue assignee/commenters, and adjacent work owners from the **Teamwork Graph**. If graph scopes or org-admin installation are unavailable, the panel shows a "REST fallback" badge and builds the same list from Jira and Confluence REST history.
5. **Record a decision** — one line + optional rationale. It writes a structured `[decision]` comment to the issue (and updates the `decision-trail` issue entity property) and appears in the trail immediately.
6. **Load demo data** — on a blank site, one click creates a demo issue, three comments (one structured `[decision]` comment) and two Confluence pages so judges can see the whole flow in 30 seconds.

The same capabilities are exposed as:

- **Rovo agent "Decision Finder"** (`rovo:agent`) with the reusable skill `explain-decision` (`rovo:skill`) and three actions (`get-decision-trail`, `search-decisions`, `record-decision`) — ask "Why was this issue designed this way?" in Rovo chat and get an answer that cites sources and people.
- **MCP tools** (`rovo:mcp`): the same `get-decision-trail`, `search-decisions`, and `record-decision`, available in Claude Code, Cursor, or any MCP-compatible client at `https://mcp.atlassian.com/forge/af217c00-3cfb-426e-afd2-9df16fcf0c08`.

### How we built it

- **Forge platform**: Custom UI `jira:issuePanel` (vanilla HTML/CSS/JS bundled with `@forge/bridge` via esbuild), Forge functions on `nodejs24.x`, `@forge/api` and `@forge/resolver`.
- **Deterministic extraction engine** (`src/core/decisionExtractor.js`): sentence splitting with offsets, English and Korean decision markers with word boundaries, a weighted score (decision language +2, ADR/decision label +3, 12-month linear recency 0–2, connection +3/+2/+1, team-lead author +1, explicit `[decision]` record +4, Jira resolution history +1), ±120-character evidence snippets, normalised sentence de-duplication that keeps the earliest occurrence as the original decision and attaches later occurrences as reconfirmations.
- **Jira**: issue (ADF→plain text), comments, changelog (resolution changes), JQL search on the enhanced `/rest/api/3/search/jql` endpoint with a legacy fallback, comment creation in ADF, and an issue entity property. All reads/writes use `api.asUser()`.
- **Confluence**: CQL search (`label IN ("adr","decision","decision-log") OR text ~ "<issue key>" OR text ~ "<keywords>"`), page bodies (storage HTML→text), labels, and version history expanded in the same search request, with the page creator and last editor as the Teamwork Graph fallback. Demo pages are created with the v2 REST API.
- **Teamwork Graph API**: curated GraphQL queries `confluencePageContributors` (page contributors) and `jiraWorkItemHierarchy` (adjacent work items and their assignee/reporter) through `api.asUser().requestTeamworkGraph`, with operation names prefixed `decisiontrail_…`. Missing scopes or errors fail soft into the REST fallback with an explicit reason.
- **MCP**: the `rovo:mcp` module exposes the three actions as tools, with the names and inputs declared in `manifest.yml`. Atlassian hosts the endpoint, so the app runs no MCP server of its own. `src/core/mcpTools.js` mirrors that contract so the test suite can check it; `mcp/SKILL.md` is the open-source skill for external clients.
- **Zero-cost design**: **no Forge LLM** (`@forge/llm` is not a dependency and is never called) and **no Forge KVS / `storage:app`** (decisions live in Jira comments + an issue entity property). That keeps the app inside Forge's free allowance and makes every answer reproducible and auditable.

### Challenges we ran into

- **Marketplace listing vs installation link.** Submitting an app for Marketplace listing stops it from being shareable via installation link — the opposite of what a hackathon submission needs. We solved it with an explicit two-app workflow (one app reserved for a free Marketplace listing, and an unlicensed judge-preview copy with a separate `appId` for the installation link and MCP endpoint), documented in the README.
- **Free listing limits.** Multi-product Forge apps can only be listed as paid apps on Marketplace, so we kept Decision Trail a single-product Jira app and made Confluence enrichment best-effort instead of a hard dependency.
- **Teamwork Graph is Preview and requires org-admin installation.** We wrapped every TWG call so that missing scopes, a missing `cloudId`, null user nodes, or GraphQL errors never break the panel; the UI says whether Teamwork Graph or REST history supplied the people list.
- **APIs that behaved differently in production.** The `kinds` filter on `jiraWorkItemHierarchy` returned "not implemented yet", and the Confluence v1 content endpoints we first used were gone. Reading `forge logs` on a real site showed both; we dropped the filter and moved to the search and v2 APIs.
- **Rovo MCP exposure is off by default.** We document the exact admin toggle path and provide a one-line `claude mcp add` command plus the open-source SKILL.md.
- **Making "why" explainable without an LLM.** Instead of asking a model to summarise, we built a scoring formula that returns its own breakdown, and we surface it in the panel ("Why this counts as a decision") and in every action/MCP response.

### Accomplishments we're proud of

- One working Forge app where the Jira panel, the Rovo agent, and the MCP tools share the same engine: `jira:issuePanel`, `rovo:agent`, `rovo:skill`, three `action` modules, `rovo:mcp`, and live Teamwork Graph queries.
- A fully deterministic, testable core: **100+ automated assertions** across `node --test` suites (extraction engine, service orchestration, handlers/resolver/MCP, manifest and zero-cost constraints) with an in-memory Jira/Confluence/TWG fake — no Atlassian account needed to run them.
- A judge-friendly blank-site path: "Load demo data" creates the issue, comments, and pages, and the panel works even when Confluence or Teamwork Graph is unavailable.

### What we learned

- Most of the "AI assistant" value for a decision trail comes from **finding and citing evidence reliably**, not from generating prose. Deterministic extraction is faster, cheaper, reproducible, and never hallucinates a source.
- Designing for missing permissions up front (Confluence optional, Teamwork Graph optional) turned two grading risks into explainable product states.
- Forge Preview modules reward reading the manifest reference carefully: `action` (not `rovo:action`), `app.rovo` metadata, `tools` on `rovo:mcp`, SKILL.md frontmatter with matching directory name and `allowed-tools`, operation names prefixed for the TWG gateway.

### What's next

- Persist richer structured decision metadata (supersedes/superseded-by links between decisions) in entity properties for multi-issue lineage.
- Add a Confluence byline entry to show the same trail from ADR pages.
- Expand Teamwork Graph usage (team membership and space-linked teams) when the Preview schema stabilises.
- Optional persisted-Cypher queries for cross-project decision search.

---

## Additional information

### Testing instructions

1. INSTALL. Open the installation link above while signed in to a Jira Cloud site where you are an admin, and install the app for Jira. Confluence is optional but recommended, because it adds decision pages to the trail. To install the app for Confluence on the same site, open the same link again with "product=jira" at the end changed to "product=confluence".
2. OPEN THE PANEL. Open any Jira issue (create one if the site is empty), open the apps menu on the issue, and choose "Decision Trail".
3. LOAD DEMO DATA. On a blank site, click "Load demo data" in the panel. The app creates one demo issue ("[DEMO] Payments retry architecture"), three comments and, if the app is also installed for Confluence, two Confluence pages. Follow the link to the new issue and add Decision Trail there from the apps menu, as in step 2. You should see a 30-second summary, a decision timeline with evidence, source links and people, a "Why this counts as a decision" score breakdown on each decision, and "Who else knows?".
4. RECORD A DECISION. In the panel, open "Record a decision", enter one line and an optional rationale, and save. The app adds a structured [decision] comment to the issue and refreshes the trail.
5. ROVO (if Rovo is enabled on your site). Open Rovo chat, choose the "Decision Finder" agent, and ask "Why was this issue designed this way?" with the demo issue open, or name the issue key.
6. MCP (Claude Code, Cursor or another MCP client).
   a. A site or organization admin first enables the tools: Atlassian Administration > Apps > Sites > your site > Connected apps > Decision Trail (Judge Preview) > View app details > Tools > Enable tools. External exposure is off by default.
   b. Add the server: claude mcp add --transport http decision-trail https://mcp.atlassian.com/forge/af217c00-3cfb-426e-afd2-9df16fcf0c08
   c. Run /mcp in Claude Code, approve the OAuth screen, pick your site, then ask "Why was <your demo issue key> designed this way?"
7. TEAMWORK GRAPH. If the graph is not available to the app on your site, "Who else knows?" shows a "REST fallback" badge and builds the list from Jira and Confluence history instead. This is expected behavior.

No test credentials are needed. The app runs with the permissions of the signed-in user, has no external server, and makes no LLM calls of its own.
Source code: https://github.com/cjsdudwls1/decision-trail

### Main technology requirement

Decision Trail is built entirely on Forge (Forge functions on nodejs24.x, Custom UI, no external backend).

- Jira: a jira:issuePanel module shows the decision trail. The app reads the issue, comments and change history, searches with JQL, writes [decision] comments, and stores a structured copy in an issue entity property.
- Confluence: the app finds related decision pages with CQL (ADR and decision labels, or pages that mention the issue key) and uses their text, authors and links as evidence.
- Rovo: a rovo:agent ("Decision Finder"), a rovo:skill ("explain-decision") and three action modules (get-decision-trail, search-decisions, record-decision).
- Atlassian MCP: a rovo:mcp module exposes the same three actions to external MCP clients such as Claude Code. An open-source SKILL.md is in the repository.
- Teamwork Graph: the app queries confluencePageContributors and jiraWorkItemHierarchy through requestTeamworkGraph to suggest who else holds the context, with a Jira/Confluence REST fallback.

All Atlassian calls run as the signed-in user, so results respect that user's permissions.

### Why this track

Software teams constantly reopen old issues and ask "why is it like this?" The answer is usually split between a Jira comment, an ADR in Confluence and someone's memory. Decision Trail is made for that moment: before a developer changes a design, it shows which decisions led to it, the evidence, and who to ask. It works where developers already are: the Jira issue, Rovo chat, and coding agents such as Claude Code through MCP.

### Forge experience

What worked well: one manifest covered a Jira panel, Rovo actions, a Rovo agent and skill, and an MCP server, so the same three functions serve the UI, the agent and external MCP clients. Running calls as the signed-in user meant we did not have to build our own permission checks. There was no server to host. "forge logs" was the fastest way to find production problems.

What we struggled with:
- Some problems appeared only after installing on a real site. One Teamwork Graph query (jiraWorkItemHierarchy with the "kinds" argument) returned "In evaluation not implemented yet"; without that argument it worked. The Confluence v1 content API we first used returned 410, so we moved to the v2 and search APIs.
- "forge lint" rejected "app.name" in the manifest, and registering an app required creating a Developer Space first. Neither was obvious to a first-time Forge developer.
- On Windows, running the CLI from Git Bash removed the saved login, because the CLI calls "whoami.exe /user" and found the Git Bash version of whoami. Running it from PowerShell worked.

What we would improve: mark Teamwork Graph fields that are not live yet in the schema and docs, have "forge lint" warn about removed REST endpoints, and keep the saved credentials when the Windows user lookup fails.

### AI tools

Claude Code (Anthropic Claude) was used for coding, tests, documentation, deployment and preparing this submission. The app itself makes no LLM calls: decisions are extracted with deterministic, explainable rules. Rovo is used at runtime for the Decision Finder agent.
