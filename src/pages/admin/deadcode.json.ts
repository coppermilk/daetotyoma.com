import type { APIRoute } from "astro";
import { deadcodeReport } from "../../../scripts/deadcode.mjs";

/** Функции без вызовов — кандидаты на удаление (scripts/deadcode.mjs, №342): статический поиск при сборке, читает команда usage. */
export const GET: APIRoute = async () =>
  new Response(JSON.stringify({ generated_at: new Date().toISOString(), ...deadcodeReport(process.cwd()) }), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
