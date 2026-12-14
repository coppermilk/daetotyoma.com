// The summary of the hourly check of the short links (workers/go/src/postlinks.mjs, `check.line` of GET /api/links and
// POST /api/sync): code → phrase, read by people and by the roles in MCP. Phrases only — see ../../refusals.mjs.
export default {
  check_line:
    "Сверка ссылок {at}: ссылок в базе {links}, с неверным адресом — {broken}; в постах канала ({posts} постов фида) коротких ссылок {post_links}, без записи в базе — {missing}",
  check_line_no_feed:
    "Сверка ссылок {at}: ссылок в базе {links}, с неверным адресом — {broken}; фид канала не ответил — ссылки постов не сверены",
};
