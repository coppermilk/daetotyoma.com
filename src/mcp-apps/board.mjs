// Окно «Доска команды» к инструменту board: заметки и задачи — номер, вид, статус, исполнитель, срок, первая строка текста. Только
// чтение: писать на доску — инструментами, с подписью роли. Текст заметок — чужой, выводится только как текст.
import { start } from "./bridge.mjs";
import { el, frame, chip, dataOf, date, errorBox } from "./ui.mjs";

const root = document.getElementById("app");
let args = {};
const KIND = { task: "задача", note: "заметка", idea: "идея", report: "отчёт", question: "вопрос" };
const STATUS = {
  open: ["открыта", ""],
  doing: ["в работе", "info"],
  done: ["сдана", "warn"],
  approved: ["принята", "ok"],
  rejected: ["возвращена", "bad"],
};
const firstLine = (s) => {
  const line =
    String(s || "")
      .split("\n")
      .find((x) => x.trim()) || "";
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
};

function render(result) {
  const { data: d, error } = dataOf(result);
  const notes = d?.notes || [];
  const { body } = frame(root, {
    title: "Доска команды",
    sub: d ? `${notes.length} ${notes.length === 1 ? "запись" : "записей"}` : "",
    tool: "board",
    args: () => args,
    onFresh: render,
  });
  if (error || !d) {
    body.append(errorBox(error || "нет данных"));
    return;
  }
  if (!notes.length) {
    body.append(el("p", { class: "sub" }, "Пусто по этому фильтру."));
    return;
  }
  body.append(
    el(
      "ul",
      { class: "list notes" },
      notes.map((n) => {
        const st = STATUS[n.status];
        return el(
          "li",
          { class: "note" },
          el(
            "div",
            { class: "meta" },
            el("b", {}, n.task_no ? `№${n.task_no}` : `#${n.id}`),
            chip(KIND[n.kind] || n.kind),
            st ? chip(st[0], st[1]) : null,
            n.assignee ? chip(`→ ${n.assignee}`) : null,
            n.due ? chip(`до ${date(n.due)}`) : null,
            n.replies ? el("span", { class: "sub" }, `ответов ${n.replies}`) : null,
          ),
          el("p", { class: "text" }, firstLine(n.text)),
          el("div", { class: "sub" }, `${n.author || ""} · ${date(n.created_at)}`),
        );
      }),
    ),
  );
}

start({
  name: "board",
  onResult: render,
  onInput: (a) => {
    args = { ...a };
  },
}).catch(() => root.replaceChildren(errorBox("Окно открыто вне хоста MCP.")));
