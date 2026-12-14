// The words of the requests for tools (functions/_lib/tools.mjs): what a role lacks, the state of a request and the page
// «Команда» → «Доска» → «Заявки». The tag of a request and the lines «НЕТ:» and «ТЁМЕ:» it is parsed by stay in the code.
export default {
  lackInternet: "интернет",
  lackSkill: "скилл",
  lackAccess: "доступ",
  lackOther: "другое",
  stateWaiting: "ждёт ответа",
  stateAnswered: "есть ответ",
  stateClosed: "закрыта",
  introHtml:
    "Заявки ролей, которым не хватает интернета, скилла или доступа. Роль подаёт заявку заметкой с тегом <code>#{tag}</code> и строками «НЕТ: …» и «ТЁМЕ: …» — что сделать за 5 минут. Закрыть — ответить в треде или убрать в архив.",
  kpiWaiting: "ждут ответа",
  kpiAnswered: "с ответом",
  kpiClosed: "закрыто",
  kpiNoFix: "без «ТЁМЕ:»",
  forTyoma: "Тёме",
  notGiven: "не указано",
  colRequest: "заявка",
  colRole: "роль",
  colLack: "чего нет",
  colFix: "что сделать Тёме",
  colState: "состояние",
  none: "Заявок пока нет.",
  byLack: "открытые по видам: {list}",
  section: "Заявки на инструменты",
};
