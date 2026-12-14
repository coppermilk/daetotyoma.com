// Отказы отправки событий в go (workers/social/src/events.mjs: «ролик вышел», контроль событий).
// Только фразы — см. ../../refusals.mjs.
export default {
  no_service_password: "нет пароля службы (DASHBOARD_PASSWORD) — go не примет вызов",
  go_answered: "go ответил {status}",
  go_unreachable: "go не ответил: {message}",
};
