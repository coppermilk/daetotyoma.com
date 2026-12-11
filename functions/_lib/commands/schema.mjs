// Схема входа команды: описана один раз — zod в поле schema команды. JSON Schema (поле input: её показывают tools/list в MCP, форма
// команды в админке и таблица /developers/) выводится отсюда, руками её не пишут. Аргументы по схеме пока не отклоняются:
// команды сами приводят то, что шлют агенты (числа строкой — days: "7"); строгая проверка — отдельный шаг после замера.
import * as z from "zod";

const SAFE = Number.MAX_SAFE_INTEGER;
// Порядок ключей в выводе — как писали руками: тип и описание первыми.
const ORDER = [
  "type",
  "description",
  "enum",
  "items",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "default",
  "properties",
  "required",
  "additionalProperties",
];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Убрать из вывода zod то, что ничего не ограничивает, и расставить ключи по порядку. */
function tidy(node) {
  if (Array.isArray(node)) return node.map(tidy);
  if (!node || typeof node !== "object") return node;
  const s = { ...node };
  delete s.$schema;
  // z.int() — «безопасное целое»: границы ±2^53 агенту ничего не говорят
  if (s.minimum === -SAFE) delete s.minimum;
  if (s.maximum === SAFE) delete s.maximum;
  // z.literal([7, 30]) — перечень чисел: целые называем целыми
  if (s.type === "number" && Array.isArray(s.enum) && s.enum.every(Number.isInteger)) s.type = "integer";
  // z.record(z.string(), …): ключи объекта JSON и так строки, «любое значение» — и так по умолчанию
  if (same(s.propertyNames, { type: "string" })) delete s.propertyNames;
  if (same(s.additionalProperties, {})) delete s.additionalProperties;
  const out = {};
  for (const k of [...ORDER.filter((k) => k in s), ...Object.keys(s).filter((k) => !ORDER.includes(k))])
    out[k] =
      k === "properties"
        ? Object.fromEntries(Object.entries(s[k]).map(([name, v]) => [name, tidy(v)]))
        : k === "items" || k === "additionalProperties"
          ? tidy(s[k])
          : s[k];
  return out;
}

/** JSON Schema входа команды из её схемы zod (то, что принимает команда: поле с default — необязательное). */
export const jsonSchema = (schema) => tidy(z.toJSONSchema(schema, { io: "input" }));
