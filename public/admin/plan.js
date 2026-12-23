// «Content plan» (/admin/content/plan/, functions/_lib/plan-page.mjs): conveniences over the sheet form. Without the script the page
// works fully: radio circles, the «New card» field, «Stick into…» go with one «Save» button (shown only without the script). The script adds:
// filling circles by click (a click on the last filled one clears it), a live weekly energy count, a card to the pile on Enter;
// cards (topics) are shuffled only by dragging the dots handle (with a mouse —
// native browser drag and drop, with finger and pen — our own on pointer events, scrolling at the screen edge): a card is stuck into a slot
// (a taken slot returns its topic to the pile — nothing is lost) or reordered in the pile; a slot's topic is swapped with another slot or
// put back to the pile. The «Stick into…», «Move to…», «put back» buttons are visually hidden with the script (they stay for keyboard and
// screen readers — shown on focus, and without the script they work as before). Circles stay on the slot, as on a paper sheet:
// the topic moves, not the video's cost. «remove» throws a card away. Every edit stays in the form's
// fields; this script saves them itself — there is no «Save» button, see "autosave" below.
(() => {
  "use strict";
  const phrase = typeof self.phrase === "function" ? self.phrase : (key) => key;
  const form = document.querySelector("form[data-plan]");
  if (!form) return;
  const BUDGET = 3;
  form.classList.add("plan-dnd"); // with the script «Stick into…», «Move to…» and «put back» are hidden: we shuffle by dragging (admin.css)
  const $ = (sel, root = form) => root.querySelector(sel);
  const $$ = (sel, root = form) => [...root.querySelectorAll(sel)];
  const list = $("[data-plan-notes]"),
    tpl = $("#plan-note-tpl"),
    none = $("[data-plan-none]"),
    count = $("[data-plan-count]"),
    order = $("[name=pile_order]");
  // the shared shell script watches fields by the input event: programmatic edits we report to it ourselves
  const touch = (el) => el.dispatchEvent(new Event("input", { bubbles: true }));
  const cell = (key) => $(`[data-cell="${key}"]`);
  const textOf = (c) => $("textarea", c);

  // ---------- energy circles ----------
  const level = (fs) => Number($("input:checked", fs)?.value || 0);
  function sums() {
    for (const week of $$("[data-week]")) {
      const total = $$(".plan-e", week).reduce((n, fs) => n + level(fs), 0),
        chip = $("[data-plan-sum]", week);
      if (!chip) continue;
      chip.textContent = phrase("clientPlan.energy", { total, budget: BUDGET });
      chip.className = `st ${total > BUDGET ? "warn" : total === 0 ? "off" : "ok"}`;
      chip.title =
        total > BUDGET
          ? phrase("clientPlan.overBudget", { budget: BUDGET })
          : phrase("clientPlan.budget", { budget: BUDGET });
    }
  }
  form.addEventListener("click", (e) => {
    const lab = e.target instanceof Element ? e.target.closest(".plan-e label") : null;
    if (!lab) return;
    // a click on circle k sets energy k; a click on the circle the energy already ends at clears it
    e.preventDefault();
    const fs = lab.closest(".plan-e"),
      k = Number(lab.dataset.k),
      to = level(fs) === k ? k - 1 : k,
      radio = $(`input[value="${to}"]`, fs);
    if (radio && !radio.checked) {
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  form.addEventListener("change", (e) => {
    if (e.target instanceof Element && e.target.closest(".plan-e")) sums();
  });

  // ---------- the card pile ----------
  const notes = () => $$("[data-plan-note]", list).filter((li) => !li.hidden);
  // the card order is a hidden form field: reordering changes no text, and without it the page would not know about the edit
  function syncOrder(announce = true) {
    if (!order) return;
    order.value = notes()
      .map((li) => $("[name=pile_id]", li)?.value || "+")
      .join(",");
    if (announce) touch(order);
  }
  function refreshPile() {
    const n = notes().length;
    if (count) count.textContent = String(n);
    if (none) none.hidden = n > 0;
  }
  // at — where to go: a card (before it), "end" (end of the pile) or the top by default
  function addNote(text, at = "top") {
    const li = tpl.content.firstElementChild.cloneNode(true);
    $("textarea", li).value = text;
    $("[data-plan-drop]", li).hidden = false;
    if (at instanceof Element && at.parentNode === list) list.insertBefore(li, at);
    else if (at === "end") list.append(li);
    else list.prepend(li);
    touch($("textarea", li));
    refreshPile();
    syncOrder();
    return li;
  }
  // a removed card stays in the form, hidden, with empty text: the server reads empty text as "remove", and the form sees a change
  function takeOut(li) {
    const ta = $("textarea", li);
    ta.value = "";
    touch(ta);
    li.hidden = true;
    refreshPile();
    syncOrder();
  }
  // card → slot: what was in the slot goes back to the pile as a new card
  function stick(li, key) {
    const target = textOf(cell(key) || document.createElement("div")),
      text = $("textarea", li).value.trim();
    if (!target || !text) return;
    const old = target.value.trim();
    target.value = text;
    touch(target);
    takeOut(li);
    if (old) addNote(old);
    syncCells();
    target.focus();
  }
  // slot → pile («put back»)
  function setAside(key, at = "top") {
    const ta = textOf(cell(key) || document.createElement("div")),
      text = ta?.value.trim();
    if (!ta || !text) return;
    ta.value = "";
    touch(ta);
    addNote(text, at);
    syncCells();
  }
  // slot ↔ slot: topics swap (into an empty one it just moves); circles stay where they are
  function swapCells(a, b) {
    const ta = cell(a) && textOf(cell(a)),
      tb = cell(b) && textOf(cell(b));
    if (!ta || !tb || ta === tb) return;
    [ta.value, tb.value] = [tb.value, ta.value];
    touch(ta);
    touch(tb);
    syncCells();
    tb.focus();
  }
  // a slot without a topic has no «put back», no «Move to…» and no handle: nothing to move
  function syncCells() {
    for (const c of $$("[data-cell]")) {
      const has = !!textOf(c).value.trim();
      for (const el of $$("[data-plan-unstick], [data-plan-moveto], [data-plan-cellgrip]", c)) el.hidden = !has;
    }
  }

  const input = $("#pile-new");
  if (input)
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      const text = input.value.trim();
      if (text) {
        addNote(text);
        input.value = "";
      }
    });
  form.addEventListener("click", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el) return;
    const drop = el.closest("[data-plan-drop]"),
      un = el.closest("[data-plan-unstick]");
    if (drop) takeOut(drop.closest("[data-plan-note]"));
    if (un) setAside(un.closest("[data-cell]").dataset.cell);
  });
  form.addEventListener("change", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    const sel = el?.closest("select[name=pile_to]"),
      mv = el?.closest("select[data-plan-moveto]");
    if (sel?.value) {
      const li = sel.closest("[data-plan-note]"),
        key = sel.value;
      sel.value = "";
      if (li) stick(li, key);
    }
    if (mv?.value) {
      const from = mv.closest("[data-cell]").dataset.cell,
        to = mv.value;
      mv.value = "";
      swapCells(from, to);
    }
  });
  form.addEventListener("input", (e) => {
    if (e.target instanceof Element && e.target.closest("textarea.plan-lines")) syncCells();
  });

  // ---------- dragging by the dots handle ----------
  // card → slot (stick) · card → card (reorder) · slot → slot (swap topics) · slot → pile (put back)
  let drag = null; // { kind: "note", li } or { kind: "cell", key }
  const marks = () => {
    for (const el of $$(".over, .before, .after")) el.classList.remove("over", "before", "after");
  };
  // what is dragged: a card or a slot's topic, by the handle the drag started from
  function grabbed(el) {
    const ng = el?.closest("[data-plan-grip]"),
      cg = el?.closest("[data-plan-cellgrip]");
    if (ng) return { kind: "note", li: ng.closest("[data-plan-note]") };
    if (cg) return { kind: "cell", key: cg.closest("[data-cell]").dataset.cell };
    return null;
  }
  const source = (d) => (d.kind === "note" ? d.li : cell(d.key));
  // where it drops: action and target by the place under the pointer (element and height); null — not allowed here
  function aim(target, y) {
    const el = drag && target instanceof Element ? target : null;
    if (!el) return null;
    const c = el.closest("[data-cell]"),
      n = el.closest("[data-plan-note]"),
      pile = el.closest(".plan-pile");
    if (c) return drag.kind === "note" ? { act: "stick", c } : drag.key === c.dataset.cell ? null : { act: "swap", c };
    if (n && !n.hidden) {
      if (drag.kind === "note" && drag.li === n) return null;
      const r = n.getBoundingClientRect(),
        after = y > r.top + r.height / 2;
      return { act: drag.kind === "note" ? "reorder" : "aside", n, after };
    }
    if (pile && drag.kind === "cell") return { act: "aside", pile };
    return null;
  }
  function show(to) {
    marks();
    if (!to) return;
    if (to.c) to.c.classList.add("over");
    else if (to.n) to.n.classList.add(to.after ? "after" : "before");
    else to.pile.classList.add("over");
  }
  function drop(to, from) {
    if (!to || !from) return;
    if (to.act === "stick") stick(from.li, to.c.dataset.cell);
    else if (to.act === "swap") swapCells(from.key, to.c.dataset.cell);
    else if (to.act === "reorder") {
      if (to.after) to.n.after(from.li);
      else to.n.before(from.li);
      syncOrder();
    } else if (to.act === "aside")
      setAside(from.key, to.n ? (to.after ? to.n.nextElementSibling || "end" : to.n) : "top");
  }
  function release() {
    for (const el of $$(".drag")) el.classList.remove("drag");
    marks();
    drag = null;
  }

  // mouse: native browser drag and drop
  let finger = null; // a finger drag in progress: { id, grip, x, y, ghost, timer }
  form.addEventListener("dragstart", (e) => {
    const g = !finger && grabbed(e.target instanceof Element ? e.target : null);
    if (!g) {
      if (finger) e.preventDefault();
      return;
    }
    drag = g;
    source(drag).classList.add("drag");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", $("textarea", source(drag)).value);
  });
  form.addEventListener("dragend", release);
  form.addEventListener("dragover", (e) => {
    const to = aim(e.target, e.clientY);
    show(to);
    if (!to) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  });
  form.addEventListener("dragleave", (e) => {
    if (!form.contains(e.relatedTarget)) marks();
  });
  form.addEventListener("drop", (e) => {
    const to = aim(e.target, e.clientY),
      from = drag;
    marks();
    if (!to || !from) return;
    e.preventDefault();
    drop(to, from);
  });

  // finger and pen use our own pointer handling: on a phone native drag starts with a long press and does not scroll the page, and
  // the handle is small. The handle stops page scrolling (touch-action); at the screen edge the page scrolls itself
  const EDGE = 72; // within this distance of the screen edge the page scrolls itself: the closer to the edge, the faster
  function over() {
    const el = document.elementFromPoint(finger.x, finger.y);
    show(el && form.contains(el) ? aim(el, finger.y) : null);
  }
  function tick() {
    if (!finger) return;
    const y = finger.y,
      top = EDGE - y,
      bottom = y - (window.innerHeight - EDGE),
      depth = Math.min(1, Math.max(top, bottom) / EDGE);
    if (depth > 0) {
      window.scrollBy(0, (top > 0 ? -1 : 1) * Math.round(6 + 24 * depth));
      over();
    }
    finger.timer = requestAnimationFrame(tick);
  }
  function place() {
    finger.ghost.style.transform = `translate(${finger.x + 12}px, ${finger.y + 12}px)`;
  }
  function finish(ok) {
    if (!finger) return;
    cancelAnimationFrame(finger.timer);
    const f = finger,
      el = document.elementFromPoint(f.x, f.y),
      to = ok && el && form.contains(el) ? aim(el, f.y) : null,
      from = drag;
    finger = null;
    f.ghost.remove();
    f.grip.draggable = true;
    try {
      f.grip.releasePointerCapture(f.id);
    } catch {
      /* the handle is already released */
    }
    marks();
    release();
    if (to && from) drop(to, from);
  }
  form.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" || !e.isPrimary || finger) return;
    const el = e.target instanceof Element ? e.target : null,
      g = grabbed(el),
      grip = el?.closest("[data-plan-grip], [data-plan-cellgrip]");
    if (!g || !grip) return;
    drag = g;
    const src = source(g),
      ghost = document.createElement("div");
    src.classList.add("drag");
    ghost.className = "plan-ghost";
    ghost.textContent = ($("textarea", src).value.trim() || "…").slice(0, 60);
    document.body.append(ghost);
    grip.draggable = false; // native drag is not needed: it would interfere with pointer events
    grip.setPointerCapture(e.pointerId);
    finger = { id: e.pointerId, grip, x: e.clientX, y: e.clientY, ghost, timer: 0 };
    place();
    finger.timer = requestAnimationFrame(tick);
    e.preventDefault();
  });
  form.addEventListener("pointermove", (e) => {
    if (!finger || e.pointerId !== finger.id) return;
    finger.x = e.clientX;
    finger.y = e.clientY;
    place();
    over();
    e.preventDefault();
  });
  form.addEventListener("pointerup", (e) => {
    if (finger && e.pointerId === finger.id) finish(true);
  });
  form.addEventListener("pointercancel", (e) => {
    if (finger && e.pointerId === finger.id) finish(false);
  });
  form.addEventListener("lostpointercapture", (e) => {
    if (finger && e.pointerId === finger.id) finish(false);
  });

  // ---------- autosave ----------
  // There is no «Save» button: an edit goes to the server by itself — 0.8 s after a typing pause, 0.2 s after a click on a circle, a date or
  // a drag; when leaving the page and before following a link or another form of the page — at once. The body is the same as the button's
  // without the script (the whole form except «New card»: that goes on Enter and on blur), the answer is a short JSON (?json=1):
  // the plan version and the pile with ids — the next edit builds on them. One edit is in flight at a time; the rest wait and go as one.
  // If another window changed the plan first (409), autosave stops and asks to reload the page: someone else's edit must not be overwritten.
  const status = $("[data-plan-status]"),
    revField = $("[name=rev]");
  let timer = 0,
    dirty = false,
    sending = null,
    stopped = false,
    failed = false,
    hush = 0;
  // fade: a "saved" note hides itself after a moment
  function say(text, tone = "", fade = false) {
    if (!status) return;
    clearTimeout(hush);
    status.textContent = text;
    status.className = `plan-status${tone ? ` ${tone}` : ""}`;
    status.hidden = !text;
    if (text && !tone && fade)
      hush = setTimeout(() => {
        status.hidden = true;
      }, 2500);
  }
  function stop(text) {
    stopped = true;
    status.textContent = "";
    status.append(
      `${text} `,
      Object.assign(document.createElement("button"), {
        type: "button",
        className: "ghost",
        textContent: phrase("clientPlan.reload"),
        onclick: () => location.reload(),
      }),
    );
    status.className = "plan-status bad";
    status.hidden = false;
  }
  function schedule(ms) {
    if (stopped) return;
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(flush, ms);
  }
  // what went in this edit: cards with text in order — they will get ids; removed ones (hidden, empty) can be dropped from the form
  function sentNotes() {
    return $$("[data-plan-note]", list).filter((li) => !li.hidden && $("textarea", li).value.trim());
  }
  function applyReply(r, sent) {
    if (revField && Number.isInteger(r.rev)) revField.value = String(r.rev);
    if (Array.isArray(r.pile))
      sent.forEach((li, i) => {
        const hid = $("[name=pile_id]", li),
          n = r.pile[i];
        if (hid && n) hid.value = n.id;
      });
    for (const li of $$("[data-plan-note]", list))
      if (li.hidden && !$("textarea", li).value.trim() && !sent.includes(li)) li.remove();
    syncOrder(false);
  }
  async function flush() {
    clearTimeout(timer);
    if (stopped || !dirty) return;
    if (sending) return sending; // wait for the answer; when it comes, the next edit goes if there were any
    dirty = false;
    say(phrase("clientPlan.saving"), "busy");
    const body = new URLSearchParams(new FormData(form)),
      sent = sentNotes();
    body.delete("pile_new");
    sending = (async () => {
      try {
        const res = await fetch(`${form.action}?json=1`, {
          method: "POST",
          credentials: "same-origin",
          keepalive: true,
          headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
          body,
        });
        let r = null;
        try {
          r = await res.json();
        } catch {
          /* not JSON: the error by status code below */
        }
        if (res.status === 409 || r?.conflict) return stop(phrase("clientPlan.conflict"));
        if (!res.ok || !r || r.ok === false)
          throw new Error(r?.error || phrase("clientPlan.code", { status: res.status }));
        failed = false;
        applyReply(r, sent);
        say(
          dirty
            ? phrase("clientPlan.saving")
            : phrase("clientPlan.saved", {
                time: new Date().toLocaleTimeString(document.documentElement.lang, {
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              }),
          dirty ? "busy" : "",
          !dirty,
        );
      } catch (e) {
        failed = true;
        dirty = true;
        say(phrase("clientPlan.failed", { error: e.message || phrase("clientPlan.noNet") }), "bad");
        timer = setTimeout(flush, 5000);
      } finally {
        sending = null;
        if (dirty && !stopped && !failed) timer = setTimeout(flush, 200);
      }
    })();
    return sending;
  }
  // typing waits for a pause; clicks, choices and drags go almost at once
  form.addEventListener("input", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el || el.matches("#pile-new")) return;
    schedule(el.matches("textarea, input[type=text]:not([name=pile_order]), input[type=date]") ? 800 : 200);
  });
  form.addEventListener("change", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el) return;
    if (el.matches("#pile-new")) {
      const t = el.value.trim();
      if (t) {
        addNote(t);
        el.value = "";
      }
      return;
    } // leaving the «New card» field — the topic is not lost
    if (!el.matches("select[name=pile_to], select[data-plan-moveto]")) schedule(200);
  });
  // Enter in «Caption» and «Goal» would submit the form; we save in place instead
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    schedule(0);
  });
  // leaving: links and other forms of the page (new sheet, archive) wait until the edit arrives
  const settle = () => {
    if (!dirty && !sending) return null;
    return (async () => {
      for (let i = 0; i < 5 && (dirty || sending) && !stopped && !failed; i++) await flush();
    })();
  };
  document.addEventListener("click", (e) => {
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
    if (
      !a ||
      e.defaultPrevented ||
      e.button !== 0 ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey ||
      a.target ||
      a.hasAttribute("download") ||
      a.getAttribute("href").startsWith("#")
    )
      return;
    const wait = settle();
    if (!wait) return;
    e.preventDefault();
    wait.finally(() => {
      location.href = a.href;
    });
  });
  document.addEventListener(
    "submit",
    (e) => {
      const f = e.target;
      if (!(f instanceof HTMLFormElement) || f === form || f.dataset.settled) return;
      const wait = settle();
      if (!wait) return;
      e.preventDefault();
      wait.finally(() => {
        f.dataset.settled = "1";
        f.requestSubmit ? f.requestSubmit() : f.submit();
      });
    },
    true,
  );
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") settle();
  });
  window.addEventListener("pagehide", settle);
  window.addEventListener("beforeunload", (e) => {
    if (failed || stopped) {
      e.preventDefault();
      e.returnValue = "";
    }
  }); // not saved: ask before leaving
  if (status) {
    status.hidden = true;
  }

  // ---------- the «+ Create → Card» anchor ----------
  if (location.hash === "#pile-new" && input) input.focus();

  // the «remove» buttons and the handles work only with the script — without it they are absent
  for (const b of $$("[data-plan-drop]")) b.hidden = false;
  syncCells();
  sums();
  refreshPile();
  syncOrder(false);
})();
