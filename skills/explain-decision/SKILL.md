---
name: explain-decision
description: Explain why a Jira issue is the way it is by building its chronological decision trail with rationale, sources, people, and who else holds the context.
allowed-tools: get-decision-trail search-decisions
---

# Explain a decision

Use this skill when someone asks **why** a Jira issue is the way it is, who decided it, what trade-off was accepted, or who else knows about it. Decision Trail reconstructs the decision lineage deterministically (decision language + connection + recency + labels) and returns sources you can cite. Never invent a decision, date, rationale, or person that is not in a tool result.

## Workflow

1. **Find the issue key.** Use the key the user named (for example `PAY-412`). If the user says "this issue" and the Jira issue context is available, use that issue key.
2. **Call `get-decision-trail`** with `{ "issueKey": "<KEY>" }`. This is the primary action: it scans the issue description, comments, changelog, and related Confluence pages, then returns:
   - `summary` — a deterministic 30-second summary (`headline`, `body`, `bullets`, `plainText`).
   - `decisions[]` — the top 3 decisions, oldest to newest. Each has `date`, `decision`, `rationale`, `sourceTitle`, `sourceUrl`, `people`, `score`, `scoreBreakdown`, `breakdownDetails`, and `reaffirmations`.
   - `people[]` — who else knows (decision authors, page contributors, issue assignee, commenters, related work owners).
   - `teamworkGraph` — `{ used, fallback, reason }`. If `fallback` is true, people came from Jira and Confluence REST history instead of the Teamwork Graph.
   - `sources.warnings` — non-fatal problems (for example Confluence or Teamwork Graph not available).
3. **If the user asked about a topic, not an issue**, call `search-decisions` with `{ "query": "<words>" }` instead. Each result has `issueKey`, `decision`, `rationale`, `date`, `sourceUrl`, and `people`. Cite the `issueKey` and link for every result you mention.
4. **Present the answer in this order:**
   - One or two sentences from `summary.headline` / `summary.body`.
   - A chronological list (oldest first): **date** — decision — who — source link. Use the exact `decision` and a short quoted phrase from `rationale`.
   - If a decision has `reaffirmations` / `reconfirmedCount`, say where and when it was reconfirmed (the original decision is the earliest source).
   - Mention "who else knows" from `people[]` when the user asks who to talk to.
   - Offer the source links so the user can verify.
   - Write people's names as plain text, exactly as returned. Do not turn a name into a link or a `/people/` address: some names come from text and have no Atlassian profile.
5. **When asked "how do you know?"**, explain using `breakdownDetails` (for example: decision language "decided", ADR label, mentions `PAY-412`, recent update, explicit `[decision]` comment). Mention that extraction is deterministic and calls no LLM.
6. **Respect gaps and errors.**
   - If `decisions` is empty, say no decision was recorded yet and suggest adding a `[decision]` comment or asking the Decision Finder agent / panel form to record one.
   - If the tool returns an error such as "not a valid Jira issue key" or "was not found", repeat the message and ask for a correct issue key.
   - If `teamworkGraph.fallback` is true, do not claim Teamwork Graph data was used.
   - If `sources.warnings` is non-empty, add one short note that some sources were unavailable.

## Examples

- "Why did we drop the queue service?" → `get-decision-trail { "issueKey": "PAY-412" }` → summary + timeline; highlight the decision whose `decision` mentions the queue service and quote its `rationale`.
- "Have we decided anything about idempotency keys?" → `search-decisions { "query": "idempotency keys" }` → cite matching decisions with their issue keys and source links.
- "Who else should I ask about this?" → `get-decision-trail` → use `people[]` ordered by relevance, with `reasons` and `sources`.

## Recording a decision

This skill is read-only. If the user wants to record a new decision, tell them they can use **Record a decision** in the Decision Trail issue panel, or ask the **Decision Finder** Rovo agent / an MCP client (tool `record-decision`) to do it. Never claim a decision was recorded unless a record tool returned a comment URL.

For the exact scoring rules and marker list, see [references/evidence-and-scoring.md](references/evidence-and-scoring.md).
