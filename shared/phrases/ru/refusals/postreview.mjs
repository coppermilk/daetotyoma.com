// Отказы согласования черновиков юзербота (workers/go/src/postreview.mjs): код → фраза. Только фразы — см. ../../refusals.mjs.
// «Кто согласует», verdict и reason — те же фразы, что у автопоста: их коды — в tgposts.mjs.
export default {
  draft_not_found: "черновика {id} нет среди ждущих (последний файл юзербота: {received_at})",
  draft_not_found_no_file: "черновика {id} нет среди ждущих (последний файл юзербота: ещё не приходил)",
  already_decided: "по черновику {id} уже решено: {verdict} ({by}, {at})",
};
