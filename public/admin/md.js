// The Markdown parser for board notes, one for the server and the task window: text → a tree of blocks, no markup strings at all.
// The server (functions/_lib/md.mjs) passes already escaped text and builds HTML from the tree; the task window (board.js) passes raw
// text and builds DOM nodes via textContent. The parser neither escapes nor unescapes: what comes in a leaf leaves in a leaf.
// Supports: headings «# », lists «- » and «1. » (nested by indent), **bold**, *italic*, ~~strike~~, `code` and ``` blocks,
// quotes «> », links [text](https://…), tables with a |---| separator, a --- rule. Raw HTML, images and non-http(s) links stay text.
(function (root) {
  "use strict";
  const OPEN = "",
    CLOSE = "",
    HOLD = /(\d+)/;
  // a link address: only http(s) with a host; quotes and angle brackets (raw or escaped) are not part of it — such a "link" stays text
  const SAFE_URL = /^https?:\/\/[^\s/?#<>"]+[^\s<>"]*$/i,
    BAD_URL = /[<>"]|&(?:lt|gt|quot);/;
  const LINK = /\[([^\[\]\n]+)\]\((https?:\/\/[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)\)/g;
  /** @type {Array<[string, RegExp]>} */
  const EMPH = [
    ["b", /\*\*(?=\S)([^\n]*?\S)\*\*(?!\*)/u],
    ["b", /(?<![\p{L}\p{N}_])__(?=\S)([^\n]*?\S)__(?![\p{L}\p{N}_])/u],
    ["s", /~~(?=\S)([^\n]*?\S)~~/u],
    ["i", /(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![*\p{L}\p{N}])/u],
    ["i", /(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])/u],
  ];

  /** Line → nodes: text, b, i, s (with children c), code (v), a (href, c). link=false — inside a link label: no nested links. */
  function inline(src, link = true) {
    const held = [];
    const hold = (node) => `${OPEN}${held.push(node) - 1}${CLOSE}`;
    let s = String(src).replace(/[]/g, "");
    s = s.replace(/`([^`\n]+)`/g, (m, code) => hold({ t: "code", v: code }));
    s = s.replace(/\\([\\*_`\[\]#~|>-])/g, (m, ch) => hold({ t: "text", v: ch }));
    if (link)
      s = s.replace(LINK, (m, label, href) =>
        SAFE_URL.test(href) && !BAD_URL.test(href) ? hold({ t: "a", href, c: emph(label) }) : m,
      );
    function emph(str) {
      let best = null;
      for (const [t, re] of EMPH) {
        const m = re.exec(str);
        if (m && (!best || m.index < best.m.index)) best = { t, m };
      }
      if (!best) return leaves(str);
      const { t, m } = best;
      return [...leaves(str.slice(0, m.index)), { t, c: emph(m[1]) }, ...emph(str.slice(m.index + m[0].length))];
    }
    function leaves(str) {
      const out = [];
      for (;;) {
        const m = HOLD.exec(str);
        if (!m) break;
        if (m.index) out.push({ t: "text", v: str.slice(0, m.index) });
        out.push(held[Number(m[1])]);
        str = str.slice(m.index + m[0].length);
      }
      if (str) out.push({ t: "text", v: str });
      return out;
    }
    return emph(s);
  }

  const FENCE = /^ {0,3}(```|~~~)\s*([\w+#.-]*)\s*$/;
  const HEAD = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/;
  /** The line's heading or null. A trailing run of hashes («## Summary ##») is stripped in code, not by a lazy regex group:
   *  that one took seconds on a line of thousands of spaces. */
  function heading(line) {
    const m = HEAD.exec(line);
    if (!m) return null;
    let t = m[2].trimEnd();
    const cut = t.replace(/#+$/, "");
    if (cut !== t && (cut === "" || /[ \t]$/.test(cut))) t = cut.trimEnd();
    return t ? { level: m[1].length, text: t } : null;
  }
  const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
  const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(\S.*)$/;
  const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
  const isSep = (l) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l);
  const cells = (l) =>
    l
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((c) => inline(c.trim()));
  const width = (ws) => ws.replace(/\t/g, "    ").length;

  /** Text → blocks: h (level, c), p (c), ul / ol (start, items: [{ c, sub }]), code (v), quote (blocks), table (head, rows), hr.
   *  escaped=true — the text is already HTML-escaped: the quote sign in it is «&gt;». */
  function parse(text, { escaped = false, depth = 0 } = {}) {
    const QUOTE = escaped ? /^ {0,3}&gt; ?/ : /^ {0,3}> ?/;
    const lines = String(text ?? "")
        .replace(/\r\n?/g, "\n")
        .split("\n"),
      out = [];
    let para = [];
    const flush = () => {
      if (para.length) {
        out.push({ t: "p", c: inline(para.join("\n")) });
        para = [];
      }
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const fence = FENCE.exec(line);
      if (fence) {
        flush();
        const body = [];
        let j = i + 1;
        while (j < lines.length && !(lines[j].trim() === fence[1])) body.push(lines[j++]);
        out.push({ t: "code", v: body.join("\n") });
        i = j;
        continue;
      }
      if (!line.trim()) {
        flush();
        continue;
      }
      const head = heading(line);
      if (head) {
        flush();
        out.push({ t: "h", level: head.level, c: inline(head.text) });
        continue;
      }
      if (isRow(line) && isSep(lines[i + 1] || "")) {
        flush();
        const rows = [];
        let j = i + 2;
        while (j < lines.length && isRow(lines[j])) rows.push(cells(lines[j++]));
        out.push({ t: "table", head: cells(line), rows });
        i = j - 1;
        continue;
      }
      if (HR.test(line)) {
        flush();
        out.push({ t: "hr" });
        continue;
      }
      if (QUOTE.test(line) && depth < 4) {
        flush();
        const body = [];
        let j = i;
        while (j < lines.length && QUOTE.test(lines[j])) body.push(lines[j++].replace(QUOTE, ""));
        out.push({ t: "quote", blocks: parse(body.join("\n"), { escaped, depth: depth + 1 }) });
        i = j - 1;
        continue;
      }
      if (ITEM.test(line)) {
        flush();
        // list lines: an item starts with a marker, an indented line continues it; a blank line does not end the list if an item follows
        const flat = [];
        let j = i;
        for (; j < lines.length; j++) {
          const m = ITEM.exec(lines[j]);
          if (m) {
            flat.push({ indent: width(m[1]), ordered: /\d/.test(m[2]), start: parseInt(m[2], 10) || 1, text: m[3] });
            continue;
          }
          if (!lines[j].trim()) {
            if (ITEM.test(lines[j + 1] || "")) continue;
            break;
          }
          if (/^[ \t]{2,}\S/.test(lines[j]) && !FENCE.test(lines[j])) {
            flat[flat.length - 1].text += `\n${lines[j].trim()}`;
            continue;
          }
          break;
        }
        out.push(...nest(flat));
        i = j - 1;
        continue;
      }
      para.push(line);
    }
    flush();
    return out;
  }

  /** Flat indented items → lists: an item deeper than the previous one starts a nested list, a marker change on one level a new list. */
  function nest(flat) {
    const out = [];
    let k = 0;
    while (k < flat.length) {
      const base = flat[k].indent,
        ordered = flat[k].ordered,
        list = { t: ordered ? "ol" : "ul", start: flat[k].start, items: [] };
      while (k < flat.length && flat[k].indent <= base + 1 && flat[k].ordered === ordered) {
        const item = { c: inline(flat[k].text), sub: [] };
        k++;
        const from = k;
        while (k < flat.length && flat[k].indent > base + 1) k++;
        if (k > from) item.sub = nest(flat.slice(from, k));
        list.items.push(item);
      }
      out.push(list);
    }
    return out;
  }

  root.tyomaMd = { parse, inline };
})(typeof window !== "undefined" ? window : globalThis);
