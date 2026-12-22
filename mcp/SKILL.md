---
name: decision-trail-mcp
description: Use Decision Trail MCP tools to recover why a Jira issue was decided this way, search past decisions, and record new decisions with sources and people.
---

# Decision Trail (MCP)

Decision Trail exposes three tools through Atlassian's Forge MCP endpoint:

```
https://mcp.atlassian.com/forge/<appId>
```

`<appId>` is the UUID part of the Forge `app.id` of the app installed on your site. For the shared `Decision Trail (Judge Preview)` app it is `af217c00-3cfb-426e-afd2-9df16fcf0c08`.

## Connect

Claude Code:

```bash
claude mcp add --transport http decision-trail https://mcp.atlassian.com/forge/<appId>
```

Then run `/mcp` inside Claude Code, approve the OAuth 2.1 consent screen, and pick the site where the app is installed. For Cursor or any other MCP client, add the same URL as a remote HTTP MCP server.

A site or organisation admin must first enable the app's tools in **Atlassian Administration → Apps → Sites → your site → Connected apps → Decision Trail → Tools**. External MCP exposure is off by default.

## Tools

### `get-decision-trail`

Input: `{ "issueKey": "PAY-412" }`

Returns the top 3 decisions for the issue (oldest → newest) with `date`, `decision`, `rationale`, `sourceTitle`, `sourceUrl`, `people`, `score`, `breakdownDetails`, `reaffirmations`, plus `summary` (30-second summary), `people` ("who else knows"), `teamworkGraph` status, and `sources.warnings`.

Use it when the user asks why an issue is designed a certain way, who decided it, what trade-off was accepted, or who else to ask.

### `search-decisions`

Input: `{ "query": "queue service" }`

Returns up to 10 matching decisions across Jira issues/comments and Confluence pages with `issueKey`, `decision`, `rationale`, `date`, `sourceUrl`, and `people`.

Use it when the user asks about a topic rather than a specific issue.

### `record-decision`

Input: `{ "issueKey": "PAY-412", "decision": "Drop the managed queue service", "rationale": "Lower operational cost and p99 latency outweighed isolation." }`

Writes a structured `[decision]` comment to the Jira issue (and updates the `decision-trail` issue entity property). The decision appears in the trail immediately. Only call it when the user explicitly asks to record or log a decision.

Returns `{ ok, issueKey, commentId, url, decision, rationale, recordedAt, recordedBy, propertySaved }`.

## Answering rules

1. Always call a tool before answering; never invent decisions, dates, or people.
2. Present the chronological list (oldest first): **date** — decision — who — source link, then the 30-second summary.
3. Quote the rationale and cite `sourceUrl`.
4. If `teamworkGraph.fallback` is `true`, say people came from Jira/Confluence history because the Teamwork Graph was unavailable.
5. If there are no decisions, say so and suggest recording one.
6. If a tool returns an error (invalid issue key, not found), repeat it and ask for a valid key.
