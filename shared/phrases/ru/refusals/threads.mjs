// Отказы входа Threads (workers/social/src/threads.mjs): обмен кода, долгий токен, аккаунт, продление.
// Только фразы — см. ../../refusals.mjs. {message} — слова самой Threads.
export default {
  // шаг входа не прошёл: Threads сказала почему (…_failed) или пришёл один статус ответа (…_status)
  code_exchange_failed: "Threads, обмен кода: {message}",
  code_exchange_status: "Threads, обмен кода: ответ {status}",
  long_token_failed: "Threads, долгий токен: {message}",
  long_token_status: "Threads, долгий токен: ответ {status}",
  account_failed: "Threads, аккаунт: {message}",
  account_status: "Threads, аккаунт: ответ {status}",
  refresh_failed: "Threads, продление: {message}",
  refresh_status: "Threads, продление: ответ {status}",
  no_token: "Threads не выдал токен",
  no_long_token: "Threads не выдал долгий токен",
  no_account: "Threads не назвал аккаунт",
  login_expired: "Вход Threads истёк: откройте /login/threads ещё раз",
};
