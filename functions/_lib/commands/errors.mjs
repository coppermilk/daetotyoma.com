// Command errors: the code and parameters say what happened, the phrase says how to put it. A command returns problem(code, params),
// the phrase is built here, at the edge; when other languages arrive only this dictionary changes (docs/ARCHITECTURE.md, phases 2 and 3).
// No single-phrase refusals remain in commands: a worker refusal comes as a code, a rule from shared/ as a refusal catalog code.
// The FREE_TEXT code remains as run()'s safety net for an answer without a code; tests/errors.test.mjs keeps uncoded phrases from coming back.
import { workerProblem, workerProblemCode, GO_NAME, SOCIAL_NAME } from "../html.mjs";
import { spoken, refusalPhrase } from "../../../shared/phrases/refusals.mjs";
import { t } from "../../../shared/phrases/admin.mjs";

/** The code of an error that has only a phrase. */
export const FREE_TEXT = "message";
/** A worker refusal in its own words: a worker module not yet moved to codes — its text goes as a parameter. */
export const WORKER_REFUSED = "worker_refused";
const WORKER_NAMES = { go: GO_NAME, social: SOCIAL_NAME };

/** Dictionary: code → phrase by parameters. The codes of reasons the worker did not answer properly (worker_auth, worker_locked,
 *  worker_rate_limited, worker_platform_limit, worker_crashed, worker_unconfigured, worker_stale, worker_unreachable) are in
 *  WORKER_PROBLEMS (../html.mjs): the conditions are there too, so workerProblem builds their phrase. */
export const ERRORS = {
  unknown_command: ({ name }) => t("errors.unknown_command", { name }),
  crashed: ({ title, message }) => t("errors.crashed", { title, message }),
  no_role: () => t("errors.no_role"),
  review_only: () => t("errors.review_only"),
  archive_only: () => refusalPhrase("org.archive_denied"), // the same words as the worker's refusal
  no_storage: () => t("errors.no_storage"),
  collab_unavailable: () => t("errors.collab_unavailable"),
  kit_unavailable: () => t("errors.kit_unavailable"),
  collab_missing: ({ field }) => t("errors.collab_missing", { field }),
  collab_too_long: ({ field }) => t("errors.collab_too_long", { field }),
  collab_contact: () => t("errors.collab_contact"),
  collab_placeholder: ({ field }) => t("errors.collab_placeholder", { field }),
  collab_limit_day: ({ max }) => t("errors.collab_limit_day", { max }),
  collab_limit_ip: ({ max }) => t("errors.collab_limit_ip", { max }),
  collab_limit_contact: ({ max }) => t("errors.collab_limit_contact", { max }),
  // the site and its workers: a route the deployed worker does not know yet, a file the build did not make
  route_unknown: ({ path }) => t("errors.route_unknown", { path }),
  build_file_missing: ({ path }) => t("errors.build_file_missing", { path }),
  social_log_missing: () => t("errors.social_log_missing", { social: SOCIAL_NAME }),
  social_status_missing: () => t("errors.social_status_missing", { social: SOCIAL_NAME }),
  refresh_timeout: ({ message }) => t("errors.refresh_timeout", { social: SOCIAL_NAME, message }),
  refresh_timeout_offline: () => t("errors.refresh_timeout_offline", { social: SOCIAL_NAME }),
  briefs_sync_owner_only: () => t("errors.briefs_sync_owner_only"),
  briefs_sync_no_team: () => t("errors.briefs_sync_no_team"),
  skills_move_owner_only: () => t("errors.skills_move_owner_only"),
  skills_move_no_build: () => t("errors.skills_move_no_build"),
  texts_move_owner_only: () => t("errors.texts_move_owner_only"),
  texts_move_no_build: () => t("errors.texts_move_no_build"),
  text_edit_owner_only: () => t("errors.text_edit_owner_only"),
  text_edit_find_required: () => t("errors.text_edit_find_required"),
  text_edit_not_on_drive: (p) => t("errors.text_edit_not_on_drive", { key: p.key }),
  text_edit_find_missing: (p) => t("errors.text_edit_find_missing", { key: p.key }),
  text_edit_find_many: (p) => t("errors.text_edit_find_many", { key: p.key, n: p.n }),
  text_edit_same: () => t("errors.text_edit_same"),
  text_edit_not_a_document: () => t("errors.text_edit_not_a_document"),
  text_edit_protected: (p) => t("errors.text_edit_protected", { key: p.key }),
  text_edit_shadowed: (p) => t("errors.text_edit_shadowed", { key: p.key }),
  text_edit_key_unknown: ({ key }) => t("errors.text_edit_key_unknown", { key }),
  skill_edit_not_on_drive: ({ key }) => t("errors.skill_edit_not_on_drive", { key }),
  skill_edit_not_a_skill: ({ key }) => t("errors.skill_edit_not_a_skill", { key }),
  skill_edit_shadowed: ({ key }) => t("errors.skill_edit_shadowed", { key }),
  skill_add_owner_only: () => t("errors.skill_add_owner_only"),
  skill_add_name_invalid: () => t("errors.skill_add_name_invalid"),
  skill_add_text_required: () => t("errors.skill_add_text_required"),
  skill_add_exists: ({ name }) => t("errors.skill_add_exists", { name }),
  skill_add_held: ({ name }) => t("errors.skill_add_held", { name }),
  skill_add_not_a_skill: ({ name }) => t("errors.skill_add_not_a_skill", { name }),
  skill_add_shadowed: ({ name }) => t("errors.skill_add_shadowed", { name }),
  youtube_not_connected: () => t("errors.youtube_not_connected"),
  instagram_not_connected: () => t("errors.instagram_not_connected"),
  telegram_not_synced: () => t("errors.telegram_not_synced"),
  tg_comment_texts_missing: () => t("errors.tg_comment_texts_missing"),
  tg_drafts_missing: () => t("errors.tg_drafts_missing"),
  draft_msg_missing: ({ id }) => t("errors.draft_msg_missing", { id }),
  draft_msg_no_media: ({ id }) => t("errors.draft_msg_no_media", { id }),
  tgedit_feed_missing: () => t("errors.tgedit_feed_missing"),
  board_list_missing: () => t("errors.board_list_missing"),
  // only Tyoma
  hire_owner_only: () => t("errors.hire_owner_only"),
  depts_owner_only: () => t("errors.depts_owner_only"),
  limit_owner_only: () => t("errors.limit_owner_only"),
  role_card_owner_only: () => t("errors.role_card_owner_only"),
  brief_owner_only: () => t("errors.brief_owner_only"),
  wake_test_owner_only: () => t("errors.wake_test_owner_only"),
  tokens_owner_only: () => t("errors.tokens_owner_only"),
  runs_owner_only: () => t("errors.runs_owner_only"),
  catchup_owner_only: () => t("errors.catchup_owner_only"),
  oauth_owner_only: () => t("errors.oauth_owner_only"),
  oauth_revoke_owner_only: () => t("errors.oauth_revoke_owner_only"),
  pages_owner_only: () => t("errors.pages_owner_only"),
  plan_owner_only: () => t("errors.plan_owner_only"),
  merge_owner_only: () => t("errors.merge_owner_only"),
  autopost_add_owner_only: () => t("errors.autopost_add_owner_only"),
  autocomment_text_denied: () => t("errors.autocomment_text_denied"),
  autopost_cancel_owner_only: () => t("errors.autopost_cancel_owner_only"),
  post_release_owner_only: () => t("errors.post_release_owner_only"),
  autopost_check_owner_only: () => t("errors.autopost_check_owner_only"),
  autopost_settings_owner_only: () => t("errors.autopost_settings_owner_only"),
  start_role_only: () => t("errors.start_role_only"),
  // what the command was given
  role_id_latin: () => t("errors.role_id_latin"),
  dept_id_latin: () => t("errors.dept_id_latin"),
  competitor_id_invalid: () => t("errors.competitor_id_invalid"),
  competitor_id_or_name: () => t("errors.competitor_id_or_name"),
  brief_propose_use_team_brief: () => t("errors.brief_propose_use_team_brief"),
  brief_propose_text_required: () => t("errors.brief_propose_text_required"),
  brief_propose_text_long: ({ max, got }) => t("errors.brief_propose_text_long", { max, got }),
  brief_propose_reason_required: () => t("errors.brief_propose_reason_required"),
  brief_propose_reason_long: ({ max, got }) => t("errors.brief_propose_reason_long", { max, got }),
  brief_propose_no_brief: ({ role }) => t("errors.brief_propose_no_brief", { role }),
  brief_propose_ceo: ({ role }) => t("errors.brief_propose_ceo", { role }),
  brief_propose_not_yours: ({ role }) => t("errors.brief_propose_not_yours", { role }),
  brief_propose_same: ({ role }) => t("errors.brief_propose_same", { role }),
  skill_propose_name_invalid: () => t("errors.skill_propose_name_invalid"),
  skill_propose_exists: ({ name }) => t("errors.skill_propose_exists", { name }),
  skill_propose_text_required: () => t("errors.skill_propose_text_required"),
  skill_propose_text_long: ({ max, got }) => t("errors.skill_propose_text_long", { max, got }),
  skill_propose_reason_required: () => t("errors.skill_propose_reason_required"),
  skill_propose_reason_long: ({ max, got }) => t("errors.skill_propose_reason_long", { max, got }),
  skill_propose_no_storage: () => t("errors.skill_propose_no_storage"),
  skill_propose_no_ceo: () => t("errors.skill_propose_no_ceo"),
  brief_id_required: () => t("errors.brief_id_required"),
  skills_id_required: () => t("errors.skills_id_required"),
  skills_unknown: ({ unknown, pool }) => t("errors.skills_unknown", { unknown, pool }),
  wake_id_required: () => t("errors.wake_id_required"),
  wake_nothing_to_change: () => t("errors.wake_nothing_to_change"),
  model_not_allowed: ({ model, models }) => t("errors.model_not_allowed", { model, models }),
  model_not_allowed_empty: ({ model }) => t("errors.model_not_allowed_empty", { model }),
  principal_invalid: () => t("errors.principal_invalid"),
  grant_id_invalid: () => t("errors.grant_id_invalid"),
  grant_revoke_target: () => t("errors.grant_revoke_target"),
  note_ref_required: () => t("errors.note_ref_required"),
  note_not_found: () => t("errors.note_not_found"),
  task_not_found: () => t("errors.task_not_found"),
  sketch_not_found: ({ id }) => t("errors.sketch_not_found", { id }),
  link_name_invalid: () => t("errors.link_name_invalid"),
  link_name_or_address: () => t("errors.link_name_or_address"),
  visitor_code_invalid: () => t("errors.visitor_code_invalid"),
  autopost_id_required: () => t("errors.autopost_id_required"),
  doc_id_invalid: () => t("errors.doc_id_invalid"),
  doc_mismatch: ({ id }) => t("errors.doc_mismatch", { id }),
  folder_invalid: () => t("errors.folder_invalid"),
  folder_denied: ({ folder }) => t("errors.folder_denied", { folder }),
  drive_query_required: () => t("errors.drive_query_required"),
  page_not_hideable: ({ pages }) => t("errors.page_not_hideable", { pages }),
  pages_no_storage: () => t("errors.pages_no_storage"),
  merge_no_storage: () => t("errors.merge_no_storage"),
  merge_names_required: () => t("errors.merge_names_required"),
  merge_action_invalid: () => t("errors.merge_action_invalid"),
  project_invalid: () => t("errors.project_invalid"),
  project_invalid_example: () => t("errors.project_invalid_example"),
  kind_invalid: () => t("errors.kind_invalid"),
  // the content plan in the site's storage
  plan_unreadable: ({ message }) => t("errors.plan_unreadable", { message }),
  plan_unreadable_unsaved: ({ message }) => t("errors.plan_unreadable_unsaved", { message }),
  plan_unsaved: ({ message }) => t("errors.plan_unsaved", { message }),
  plan_sheet_missing: ({ sheet, sheets }) => t("errors.plan_sheet_missing", { sheet, sheets }),
  plan_sheet_missing_none: ({ sheet }) => t("errors.plan_sheet_missing_none", { sheet }),
};

/** A command refusal with a code: { ok: false, code, params, error (phrase), data }. */
export const problem = (code, params = {}, data = null) => ({
  ok: false,
  code,
  params,
  error: ERRORS[code](params),
  data,
});

/** A worker (go | social) did not answer properly: the reason code and a phrase for a human; r — the result of call(). */
export const workerFailed = (worker, r, data = r?.data ?? null) => ({
  ok: false,
  code: workerProblemCode(r),
  params: { worker, status: r?.status || 0 },
  error: workerProblem(r, WORKER_NAMES[worker]),
  data,
});

/** The worker answered with a refusal (a board rule, a sign-in check). A coded refusal (refuse in shared/refusal.mjs) — the worker's
 *  code and parameters, the phrase from the catalog (shared/phrases/refusals.mjs); an old-style refusal as one text — code WORKER_REFUSED, the text as a parameter. */
export const workerRefused = (worker, r, data = r?.data ?? null) => {
  const said = spoken(r?.data);
  return said?.code && said.code !== said.error
    ? {
        ok: false,
        code: said.code,
        params: { ...said.params, worker, status: r?.status || 0 },
        error: said.error,
        data,
      }
    : {
        ok: false,
        code: WORKER_REFUSED,
        params: { worker, status: r?.status || 0, message: String(r?.data?.error ?? "") },
        error: r?.data?.error,
        data,
      };
};

/** The worker said no, or did not answer as it should: its refusal (workerRefused) when its answer carries an error, otherwise
 *  the reason (workerFailed). The words are the ones the commands gave before: the worker's own first. */
export const workerError = (worker, r, data = r?.data ?? null) =>
  r?.data?.error ? workerRefused(worker, r, data) : workerFailed(worker, r, data);

/** The worker did not answer as it should and said why in its own words: the code of the reason, its phrase with the worker's
 *  words after a dash (the words are a parameter too). */
export const workerFailedSaying = (worker, r) => {
  const failed = workerFailed(worker, r);
  const said = r?.data?.error;
  return said
    ? { ...failed, params: { ...failed.params, message: String(said) }, error: `${failed.error} — ${said}` }
    : failed;
};

/** A refusal of a rule of shared/ thrown as a code (Refused, PlanError): the code and parameters of the rule, its phrase from
 *  the catalog of refusals. */
export const ruleRefused = (refusal, data = null) => ({
  ok: false,
  code: refusal.error,
  params: refusal.params ?? {},
  error: refusalPhrase(refusal.error, refusal.params) ?? refusal.error,
  data,
});

/** What the caller of run() gets: a refusal always has a code and parameters. */
export const coded = (r) => (r.ok ? r : { ...r, code: r.code || FREE_TEXT, params: r.params || {} });
