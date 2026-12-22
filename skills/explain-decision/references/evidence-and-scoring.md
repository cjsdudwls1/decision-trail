# Evidence and scoring rules

Decision Trail does not call an LLM. Every candidate is produced by the rules below, so the same Jira and Confluence content always yields the same trail.

## 1. Decision language markers

A sentence becomes a candidate when it contains at least one marker (case-insensitive):

| English | Korean |
| --- | --- |
| `decided`, `we chose`, `going with`, `agreed to`, `rejected`, `trade-off` / `tradeoff`, `we will`, `instead of`, `ADR-<number>`, `decision:` | `결정`, `채택`, `보류`, `대신` |

English markers use word boundaries, so "undecided" does not match `decided`. One candidate is produced per sentence (a sentence with several markers produces one candidate listing every matched marker).

## 2. Score

| Component | Points | Rule |
| --- | --- | --- |
| Decision language | +2 | At least one marker in the sentence |
| Decision label | +3 | Source labelled `adr`, `decision`, `decision-log`, `decision-*`, `decision_*` |
| Recency | 0 to +2 | Linear decay over 12 months: 2.0 today, 1.0 at ~6 months, 0 at 12 months |
| Connection | +3 / +2 / +1 | Direct link (+3: same issue, linked issue, URL linked from issue, or text mentions the issue key) · same component (+2) · shared keyword (+1) |
| Author role | +1 | Author is a known team lead (only when supplied by Teamwork Graph / caller) |
| Explicit record | +4 | Structured `[decision]` comment written by the panel or `record-decision` |
| Jira history | +1 | Changelog changed the `resolution` field |

The score and its `breakdownDetails` are returned with every decision so the panel can show why a sentence was treated as a decision.

## 3. Rationale (evidence snippet)

For free-text sources, the rationale is the text around the first decision marker: **up to 120 characters on each side**, cut at word boundaries, with `…` where the text was cut. For `[decision]` comments, the explicit `Rationale:` field is used instead.

The 30-second summary quotes a reason ("Why") only when a source states one: the `Rationale:` field, or a complete free-text sentence with reason language (`because`, `since`, `due to`, `so that`, `in order to`, `to avoid`, `in exchange for`, `therefore`, `때문`, `위해`, `이유`). If the latest decision has no stated reason, the most recent earlier decision that has one is quoted by name. If none has one, the summary has no "Why".

## 4. Lineage (duplicate handling)

Sentences are normalised (lowercase, punctuation and quotes removed). When the same decision appears in several sources:

- The **earliest** occurrence is the original decision.
- Later occurrences are attached as `reaffirmations` (with their date, source title, source URL, and people) and counted in `reconfirmedCount`.

## 5. Ranking and output

- All candidates are de-duplicated, ranked by score (tie: newer first), and the top 3 are kept.
- The top 3 are returned in chronological order (oldest → newest) for the timeline.
- The 30-second summary is generated deterministically from the ranked list.

## 6. Structured decision comment format

```
[decision] Decision: Drop the managed queue service for payments retries
Rationale: Lower operational cost and 40% lower p99 latency outweighed queue isolation.
Recorded-By: Min Park
Recorded-At: 2026-11-02T05:30:00.000Z
```

The parser also accepts multi-line values (continuation lines until the next `Label:` line) and falls back to the comment creation date when `Recorded-At` is missing.

## 7. Known limitations

- Heuristic extraction favours precision on explicit decision language; rhetorical "we will …" statements can appear as weak candidates (they score lower without labels or direct links).
- Confluence enrichment is best-effort. If Confluence is not installed/authorised, the trail still runs on Jira data.
- Teamwork Graph is optional. When scopes are not granted (or no `cloudId` is available), people come from Jira and Confluence REST history and `teamworkGraph.fallback` is `true`.
- The trail reads at most 6 Confluence pages and 100 Jira comments/changelog entries per request to stay well within Forge's free function limits.
