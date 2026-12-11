// Отказы карточек конкурентов (workers/go/src/competitors.mjs): код → фраза. Только фразы — см. ../../refusals.mjs.
export default {
  write_denied:
    "Карточки конкурентов вписывают Тёма, ceo и руководители отделов; остальные роли их читают (competitors, competitor)",
  field_too_long: "{field}: не длиннее {max} знаков",
  address_invalid: "{field}: адрес https://… без пробелов",
  address_or_handle_invalid: "{field}: адрес https://… или @имя без пробелов",
  name_required: "name: название конкурента (до {max} знаков)",
  id_invalid:
    "id: латиница, цифры и дефис, 2–{max} знаков (например magic-by-michaela); из названия его не вывести — назови id сам",
  strengths_too_many: "strengths: не больше {max} пунктов",
  strength_too_long: "strengths: пункт не длиннее {max} знаков",
  opened_invalid: "example_opened: дата ГГГГ-ММ-ДД",
  opened_in_future: "example_opened: дата открытия не может быть в будущем",
  opened_required: "example_opened: к ссылке-примеру нужна дата, когда вы её открыли (ГГГГ-ММ-ДД)",
  cards_full: "Карточек уже {max}: сначала дополните существующие",
  not_found: "Такой карточки нет: список — команда competitors",
  body_required: "Тело — JSON с полями карточки",
};
