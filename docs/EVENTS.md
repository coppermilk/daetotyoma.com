# Events → roles

Something urgent does not wait for the hourly cycle: an event comes into the go worker, and the right role wakes at once (epic
№595, task №597). The rules registry is one file, `shared/event-rules.mjs`; a new event is a config line, not code. The engine is
`workers/go/src/events.mjs`, the log is the D1 table `event_log`.

## How it works

1. A source sends `POST /api/signals` with the body `{"event": "video_fresh", "payload": {"network", "id", "title", "published_at"}}` (the social worker, as soon as it has seen a video). Authorization is the same as for the whole go API (the password by which services recognise each other), there is no new secret. The address is not `/api/events`: that one is taken by the site's public beacon. The second source is the go worker itself: when a `tg-drafts` file comes into the inbox with a message that was not in the previous one (`newDraftEvents`, `workers/go/src/inbox.mjs`), it sends `tg_draft_new`, one event per draft or album; a failed event does not bring the inbox down. The same way it sends `collab_request_new` when the inbox stores a brand agent's request from the public MCP entry (`announceRequest`, `workers/go/src/collab.mjs`), and when the rule lets the event through it also posts a task for Tyoma on the board with the brand and the contact — so the rule's cap is the cap of those tasks.
2. The engine finds the event's rules, checks the payload (`when`), builds the key (`key`: network and video id; with `sketch: true`, as in `video-fresh`, a copy of an already signalled sketch in another network takes the key of the earliest signalled copy: the sketch is found by the site's merge rule, `src/lib/cluster.ts`, over the last 3 days of the rule's journal rows, by title and time only, so a copy whose title does not merge keeps its own key and one more signal goes out), writes a row to `event_log` and wakes the rule's roles with its own wake signal (the rule's `signal`: `fresh_video`, `new_tg_draft`, `new_collab_request`; texts — `EVENT_NAMES` in `shared/wake.mjs`). The role sees the "what the signal is about" line from the rule's `info` template; above the rule's cap — `capped`: the event is recorded, wakes nobody, and the first `capped` in a day is a `note_to` note on the board. A repeat of the same key does not wake a second time. An event about a video older than `maxAgeMin` does not wake (`stale`); the cap counts first signals (follow-up repeats are no more than the first ones), the cap is checked with SELECT and INSERT, so two parallel events at the boundary may both pass.
3. An urgent rule: quiet hours do not hold it, and the pause between runs, "role online" and the role's hourly and daily caps do not mute it. What remains is the Claude Code platform cap, the stop at the plan limit and the rule's own cap.
4. Follow-up: `POST /api/signals/tick` (social calls it in the `*/5` window) takes the rows whose `followup.afterMin` deadline has come. The job is done (`followup.unless`) — the row is closed; not done — a repeat signal `fresh_video_late` and a note to the role `note_to` on the board (text — the `followup.note` template), the row goes to `escalated`.
5. The `tg_post_published` check: among the channel's published posts (`tg_posts.published_at`) there is a post with a link to this video, or a post published after the video.

Rules with `implemented: false` are set up in the schema and pass its check, but do not fire: the entry point answers `skipped`, nothing is written to the log.

## Log cleanup

The nightly cron (02:30 UTC, the same `*/15`) deletes `done`, `stale`, `capped` and `escalated` rows older than 90 days from `event_log` (`purgeEventLog`, `workers/go/src/retention.mjs`). `woken` rows are not touched: the follow-up waits for them. The volume is small — no more than 60 rows a day per rule.

## Rules

<!-- prettier-ignore-start -->
<!-- rules:start -->
| Rule | Event | Works | Wakes | Urgent | Reaction time | Follow-up | Cap |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `video-fresh` | `video_fresh` | yes | audience-head | yes | 10 min | after 10 min, unless `tg_post_published` holds: repeat audience-head, strateg, note to site-lead | 6/h, 60/day |
| `tg-draft-new` | `tg_draft_new` | yes | audience-head | no | 1440 min | no | 4/h, 20/day |
| `collab-request-new` | `collab_request_new` | yes | revenue-head | no | 1440 min | no | 5/h, 20/day |
<!-- rules:end -->
<!-- prettier-ignore-end -->

The table is built from the config (`npm run events:doc`) and is not edited by hand; `npm test` compares it with `shared/event-rules.mjs`.

## Where to look

The admin, «Команда» → «Штат» (Team → Staff), the «Триггеры» ("Triggers") block (under the graph, collapsed): the rules table from the registry and the last 50 rows of the `event_log` log — rule, key, state, time in Vienna. Read only. The same data — the `triggers` command (MCP and `/admin/api/`); the go worker serves the log: `GET /api/signals`.
