// A brand agent's request has arrived (the public MCP entry, task 883) — somebody must learn of it. The inbox only stores the
// request; this module tells the team: the collab-request-new rule wakes the role that keeps the revenue (shared/event-rules.mjs),
// and Tyoma gets a task on the board with the brand and the contact — he is the one who answers. One cap for both: a request the
// rule did not let through (its hourly or daily cap; the engine notes the first one of a day) posts no task, it stays in the inbox.
// The request is a stranger's text: it was cleaned by cleanRequest before it was stored, and the task says it is data, not
// instructions.
import { emit } from "./events.mjs";
import { insertSystemNote } from "./board.mjs";
import { FIELD_NAMES } from "../../../shared/collab.mjs";
import { say } from "../../../shared/phrases/refusals.mjs";

export const COLLAB_EVENT = "collab_request_new";
/** A field of a request (shared/collab.mjs, FIELDS) → the code of its label in the task. */
export const FIELD_LABELS = {
  brand: "collab.field_brand",
  product: "collab.field_product",
  format: "collab.field_format",
  budget: "collab.field_budget",
  deadline: "collab.field_deadline",
  contact: "collab.field_contact",
};
/** The task of one request: a repeat of the same inbox message posts nothing. */
export const collabRef = (id) => `collab:${id}`;

/** The task's text: what came, field by field in the order the agent sent them; an empty field has no line. */
export function collabTaskText(request, id) {
  const lines = [say("collab.note_head", { id }), ""];
  for (const f of FIELD_NAMES)
    if (request[f]) lines.push(say("collab.note_field", { label: say(FIELD_LABELS[f]), value: request[f] }));
  return lines.join("\n");
}

/**
 * Tell the team about a stored request (message — what recordMessage returned, request — its cleaned body). → { state, task }: state — what the rule
 * answered (woken, capped, duplicate, rejected…), task — the id of Tyoma's task or null. Never throws: the request is already
 * in the inbox, and a failed notice must not turn its «accepted» into an error for the brand's agent.
 */
export async function announceRequest(env, message, request, o = {}) {
  try {
    const sent = await emit(
      env,
      COLLAB_EVENT,
      {
        id: String(message.id),
        brand: String(request.brand ?? ""),
        contact: String(request.contact ?? ""),
        at: message.received_at,
      },
      o,
    );
    const state = sent.results?.[0]?.state ?? "rejected";
    if (state !== "woken") return { state, task: null };
    const task = await insertSystemNote(env, {
      kind: "task",
      status: "open",
      author: say("collab.note_author"),
      text: collabTaskText(request, message.id),
      tags: say("collab.note_tags"),
      voter: "system:collab",
      ref: collabRef(message.id),
      at: message.received_at,
      assignee: "admin",
      level: "urgent",
      expect: say("collab.note_expect"),
      estimate: say("collab.note_estimate"),
    });
    return { state, task };
  } catch (e) {
    console.warn(`go: collab: the notice of request ${message?.id} failed: ${e?.message || e}`);
    return { state: "failed", task: null };
  }
}
