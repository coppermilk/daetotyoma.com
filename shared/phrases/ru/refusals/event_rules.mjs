// Why the payload of an event does not fit its rule (shared/event-rules.mjs → whyNotMatch): code → phrase. Phrases only —
// see ../../refusals.mjs. It comes back as the `detail` of a rejected result of POST /api/signals.
export default {
  payload_not_object: "нагрузка — объект",
  field_not_string: "поле {field}: нужна непустая строка до 2000 знаков",
  field_not_allowed: "поле {field}: допустимо {values}",
  field_not_time: "поле {field}: нужно время в формате ISO",
};
