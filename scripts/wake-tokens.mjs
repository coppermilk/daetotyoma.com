// Checks the role run token file before uploading it to Cloudflare: npm run wake:tokens [path] (default: wake-tokens.json
// in the root). The file is a JSON object {"role id": "token"}, sample — wake-tokens.example.json. Prints only the state
// per role (present · odd · empty · no routine) and NEVER PRINTS THE TOKENS. Exit code 1 — the file did not parse or has
// errors; then do not upload it.
import fs from "node:fs";
import { ROUTINES, FIRE_TOKEN_PREFIX, TOKENS_VAR, parseTokens } from "../shared/wake.mjs";
import { refusalPhrase } from "../shared/phrases/refusals.mjs";

const file = process.argv[2] || new URL("../wake-tokens.json", import.meta.url).pathname;
if (!fs.existsSync(file)) {
  console.error(`[wake] нет файла ${file}: скопируйте wake-tokens.example.json в wake-tokens.json и впишите токены`);
  process.exit(1);
}
const raw = fs.readFileSync(file, "utf8");
const p = parseTokens(raw);
if (p.error) {
  // the reason is a refusal code (shared/refusal.mjs): the person reads its phrase
  console.error(`[wake] файл не принят: ${refusalPhrase(p.error, p.params) ?? p.error}`);
  process.exit(1);
}

let data = {};
try {
  data = JSON.parse(raw);
} catch {
  /* already parsed above */
}
const state = (role) => {
  const v = data[role];
  if (!Object.hasOwn(ROUTINES, role))
    return "нет стартового адреса в shared/wake.mjs — будет будить, только если адрес роли задан в её карточке в «Штате»";
  if (typeof v !== "string") return "пропущена";
  const t = v.trim();
  if (!t) return "пусто (токен ещё не вписан)";
  if (t.length < 16) return "слишком короткий — не будет принят";
  return t.startsWith(FIRE_TOKEN_PREFIX) ? "ок" : "странный: не начинается с токена платформы";
};
const roles = [...new Set([...Object.keys(ROUTINES), ...Object.keys(data)])];
let ok = 0,
  problems = 0;
for (const role of roles) {
  const st = state(role);
  if (st === "ок") ok++;
  else if (!/^(пусто|пропущена|нет стартового)/.test(st)) problems++; // a role outside the starting list is not an error: its address may be set in the admin
  if (Object.hasOwn(data, role) || st !== "пропущена") console.log(`${role.padEnd(18)} ${st}`);
}
for (const b of p.bad) {
  problems++;
  console.log(`${String(b).padEnd(18)} ключ или значение не того вида (нужна строка)`);
}
console.log(
  `\n[wake] токенов принято: ${ok} из ${Object.keys(ROUTINES).length} ролей${problems ? `, замечаний: ${problems}` : ""}.`,
);
console.log(
  `[wake] загрузить: cd workers/go && npx wrangler secret put ${TOKENS_VAR} < ${file}  (или вставить содержимое в Cloudflare → daetotyoma-go → Settings → Variables and secrets)`,
);
process.exit(problems ? 1 : 0);
