const form = document.querySelector("[data-limit-form]");
if (form) {
  const status = form.querySelector("[data-limit-status]");
  const updateUsed = (input) => {
    const empty = input.value.trim() === "";
    const used = Math.min(100, Math.max(0, Number(input.value) || 0));
    const key = input.id;
    form.querySelector(`#${key}-progress`).value = String(used);
    // пустое поле — расход неизвестен, а не 0 %
    form.querySelector(`#${key}-value`).textContent = empty ? "расход неизвестен" : `использовано ${used} %`;
    form.querySelector(`#${key}-remaining`).textContent = empty ? "" : `· осталось ${100 - used} %`;
  };
  form.querySelectorAll(".limit-used").forEach((input) => input.addEventListener("input", () => updateUsed(input)));
  form.querySelectorAll(".limit-range").forEach((range) =>
    range.addEventListener("input", () => {
      const key = range.id.replace(/-range$/, "");
      form.querySelector(`#${key}-threshold`).textContent = `стоп: ${Number(range.value)} %`;
    }),
  );
  let saving = false;
  const save = async () => {
    if (saving) return;
    saving = true;
    status.textContent = "Сохраняю…";
    try {
      const response = await fetch(form.action, {
        method: "POST",
        body: new FormData(form),
        credentials: "same-origin",
        redirect: "manual",
      });
      if (response.status === 303 || response.ok)
        location.assign(response.headers.get("Location") || "/admin/team/spend/");
      else {
        status.textContent = "Не удалось сохранить. Обнови страницу и попробуй ещё раз.";
        saving = false;
      }
    } catch {
      status.textContent = "Не удалось сохранить. Проверь соединение и попробуй ещё раз.";
      saving = false;
    }
  };
  form.addEventListener("change", (event) => {
    if (
      event.target.matches(
        'input[type="range"], input[type="number"], input[type="time"], input[type="datetime-local"], select',
      )
    )
      save();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    save();
  });
}
