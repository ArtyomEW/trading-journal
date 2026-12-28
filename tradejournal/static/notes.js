"use strict";
/* Заметки, библиотека, новости, командная палитра. Использует хелперы из app.js и pages.js. */

// ═════════════════════════════ Markdown (безопасный: сначала экранирование) ═════════════════════════════
function mdInline(t) {
  t = esc(t);
  t = t.replace(/`([^`]+)`/g, "<code>$1</code>");
  t = t.replace(/!\[([^\]]*)\]\(((?:\/files\/|\/shots\/|https?:\/\/)[^\s)]+)\)/g, '<img src="$2" alt="$1" loading="lazy">');
  t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  t = t.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
  t = t.replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>");
  t = t.replace(/==([^=]+)==/g, "<mark>$1</mark>");
  t = t.replace(/#сделка(\d+)/g, '<a href="#/trade/$1">#сделка$1</a>');
  return t;
}
function mdRender(src) {
  const lines = String(src || "").replace(/\r/g, "").split("\n");
  const out = [];
  let i = 0;
  const take = (re) => { const acc = []; while (i < lines.length && re.test(lines[i])) acc.push(lines[i++]); return acc; };
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const code = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      i++; out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`); continue;
    }
    let m;
    if ((m = l.match(/^(#{1,3})\s+(.*)$/))) { out.push(`<h${m[1].length}>${mdInline(m[2])}</h${m[1].length}>`); i++; continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { out.push("<hr>"); i++; continue; }
    if (/^>\s?/.test(l)) { out.push(`<blockquote>${take(/^>\s?/).map((x) => mdInline(x.replace(/^>\s?/, ""))).join("<br>")}</blockquote>`); continue; }
    if (/^\s*[-*+]\s+/.test(l)) {
      out.push(`<ul>${take(/^\s*[-*+]\s+/).map((x) => {
        const body = x.replace(/^\s*[-*+]\s+/, ""), task = body.match(/^\[( |x|X)\]\s*(.*)$/);
        return task ? `<li class="task">${task[1] === " " ? "☐" : "☑"} ${mdInline(task[2])}</li>` : `<li>${mdInline(body)}</li>`;
      }).join("")}</ul>`); continue;
    }
    if (/^\s*\d+[.)]\s+/.test(l)) { out.push(`<ol>${take(/^\s*\d+[.)]\s+/).map((x) => `<li>${mdInline(x.replace(/^\s*\d+[.)]\s+/, ""))}</li>`).join("")}</ol>`); continue; }
    if (!l.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|>|```|\s*[-*+]\s|\s*\d+[.)]\s|\s*-{3,}\s*$)/.test(lines[i])) para.push(lines[i++]);
    out.push(`<p>${para.map(mdInline).join("<br>")}</p>`);
  }
  return out.join("\n");
}
const plain = (md) => String(md || "").replace(/!\[[^\]]*\]\([^)]*\)/g, "🖼").replace(/[#>*`=_\[\]()-]/g, " ").replace(/\s+/g, " ").trim();
function timeAgo(iso) {
  if (!iso) return "";
  const diff = (Date.now() - new Date(iso).getTime()) / 60000;
  if (diff < 1) return "только что";
  if (diff < 60) return `${Math.round(diff)} мин назад`;
  if (diff < 1440) return `${Math.round(diff / 60)} ч назад`;
  if (diff < 2880) return "вчера";
  return new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
}

// ═════════════════════════════ Заметки ═════════════════════════════
const NOTE_TEMPLATES = {
  blank: { title: "", category: "idea", body: "" },
  market: { title: () => `Обзор рынка — ${new Date().toLocaleDateString("ru-RU")}`, category: "market",
    body: "## Общий фон\n\n\n## Ключевые уровни\n- \n\n## Новости и события\n- \n\n## План на день\n- [ ] \n" },
  idea: { title: "Торговая идея: ", category: "idea",
    body: "**Инструмент:** \n**Направление:** \n**Сетап:** \n**Вход / стоп / цель:** \n\n## Аргументы за\n- \n\n## Что отменит идею\n- \n" },
  book: { title: "Конспект: ", category: "book",
    body: "## Главная мысль\n\n\n## Ключевые идеи\n1. \n\n## Цитаты\n> \n\n## Что применю в торговле\n- [ ] \n" },
  review: { title: () => `Итоги недели — ${new Date().toLocaleDateString("ru-RU")}`, category: "review", body: null },
  psychology: { title: "", category: "psychology",
    body: "## Ситуация\n\n\n## Что я чувствовал\n\n\n## Как это повлияло на решения\n\n\n## Что сделаю иначе\n- \n" },
};
const TEMPLATE_NAMES = { blank: "Пустая заметка", market: "Обзор рынка", idea: "Торговая идея", book: "Конспект книги",
  review: "Итоги недели (с цифрами)", psychology: "Психология / эмоции" };
const ns = { q: "", category: localStorage.getItem("tj.notes.cat") || "", mode: localStorage.getItem("tj.notes.mode") || "split" };

async function weekReviewBody() {
  const monday = new Date(); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const { summary: s, groups } = await api("GET", `/api/stats?date_from=${ymd(monday)}&date_to=${ymd(new Date())}&groups=mistake,strategy`);
  const line = s.trades ? `**${res(s.net_pnl)}** · сделок: ${s.trades} · WR ${pct(s.win_rate)} · PF ${s.profit_factor == null ? "∞" : nf2.format(s.profit_factor)} · матожидание ${res(s.expectancy)}`
    : "Сделок на этой неделе не было.";
  const mistakes = (groups.mistake?.rows || []).filter((r) => !r.key.startsWith("—")).map((r) => `- ${r.key}: ${r.trades} сд., ${res(r.net_pnl)}`).join("\n");
  return `## Результат недели\n${line}\n\n## Что получилось\n- \n\n## Ошибки\n${mistakes || "- "}\n\n## Фокус на следующую неделю\n- [ ] \n`;
}

async function createNote(tplKey = "blank", extra = {}) {
  const tpl = NOTE_TEMPLATES[tplKey] || NOTE_TEMPLATES.blank;
  const body = tpl.body === null ? await weekReviewBody() : tpl.body;
  const title = typeof tpl.title === "function" ? tpl.title() : tpl.title;
  const n = await api("POST", "/api/notes", { title, body, category: ns.category && tplKey === "blank" ? ns.category : tpl.category, ...extra });
  location.hash = `#/notes/${n.id}`;
}

PAGES.notes = async (id) => {
  const [{ notes, meta }, { books }] = await Promise.all([
    api("GET", `/api/notes?${new URLSearchParams({ q: ns.q, category: ns.category })}`),
    api("GET", "/api/books"),
  ]);
  const current = id ? await api("GET", `/api/notes/${id}`).catch(() => null) : null;
  app.innerHTML = `
    <div class="page-head"><div><h1>Заметки</h1><div class="page-sub">Мысли о рынке, торговые идеи, конспекты книг, разборы</div></div>
      <div class="actions">
        <select id="tpl" style="width:auto"><option value="">Из шаблона…</option>${Object.entries(TEMPLATE_NAMES).filter(([k]) => k !== "blank")
          .map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
        <button class="btn btn-primary" id="new-note"><svg class="ico"><use href="#i-plus"/></svg>Заметка</button>
      </div></div>
    <div class="notes-layout">
      <div class="notes-side">
        <input type="search" id="nq" placeholder="Поиск по заметкам…" value="${esc(ns.q)}">
        <div class="chips">
          <button class="chip-btn ${!ns.category ? "on" : ""}" data-cat="">Все<span class="count">${meta.total}</span></button>
          ${meta.categories.map((c) => `<button class="chip-btn ${ns.category === c.id ? "on" : ""}" data-cat="${c.id}">
            <span class="cat-dot cat-${c.id}"></span> ${esc(c.title)}<span class="count">${c.count}</span></button>`).join("")}
        </div>
        <div class="notes-list" id="notes-list">${notes.length ? notes.map(noteItem).join("") :
          `<div class="empty" style="padding:30px 10px">${meta.total ? "Ничего не найдено" : "Здесь будут ваши заметки"}</div>`}</div>
      </div>
      <div class="panel editor" id="editor">${current ? "" : notesEmpty(meta.total)}</div>
    </div>`;
  $$(".note-item").forEach((el) => el.classList.toggle("active", +el.dataset.id === current?.id));
  $$(".note-item").forEach((el) => (el.onclick = () => (location.hash = `#/notes/${el.dataset.id}`)));
  $$("[data-cat]").forEach((b) => (b.onclick = () => { ns.category = b.dataset.cat; localStorage.setItem("tj.notes.cat", ns.category); PAGES.notes(id); }));
  let t; $("#nq").oninput = (e) => { clearTimeout(t); t = setTimeout(() => { ns.q = e.target.value; refreshNoteList(current?.id); }, 220); };
  $("#new-note").onclick = () => createNote("blank");
  $("#tpl").onchange = (e) => e.target.value && createNote(e.target.value);
  $$("[data-tpl]").forEach((b) => (b.onclick = () => createNote(b.dataset.tpl)));
  if (current) mountEditor(current, books);
};

function noteItem(n) {
  return `<div class="note-item" data-id="${n.id}">
    <div class="n-title">${n.pinned ? `<svg class="ico" style="width:13px;height:13px;color:var(--warn)"><use href="#i-pin"/></svg>` : ""}<span>${esc(n.title || "Без названия")}</span></div>
    <div class="n-snip">${esc(plain(n.body).slice(0, 160)) || "<i>пусто</i>"}</div>
    <div class="n-meta"><span class="cat-dot cat-${n.category}"></span>${esc(n.category_title)}${n.book_title ? ` · ${esc(n.book_title)}` : ""} · ${timeAgo(n.updated_at)}</div>
  </div>`;
}
async function refreshNoteList(activeId) {
  const { notes } = await api("GET", `/api/notes?${new URLSearchParams({ q: ns.q, category: ns.category })}`);
  const list = $("#notes-list"); if (!list) return;
  list.innerHTML = notes.length ? notes.map(noteItem).join("") : `<div class="empty" style="padding:30px 10px">Ничего не найдено</div>`;
  $$(".note-item", list).forEach((el) => { el.classList.toggle("active", +el.dataset.id === activeId); el.onclick = () => (location.hash = `#/notes/${el.dataset.id}`); });
}
function notesEmpty(total) {
  return `<div class="empty" style="margin:auto">
    <div class="ico-big"><svg class="ico"><use href="#i-notes"/></svg></div>
    <div class="big">${total ? "Выберите заметку слева" : "Ваш блокнот трейдера"}</div>
    <p>Записывайте наблюдения о рынке, идеи и конспекты книг. Поддерживается Markdown и картинки (Ctrl+V).</p>
    <div class="chips" style="justify-content:center;margin-top:14px">${Object.entries(TEMPLATE_NAMES).map(([k, v]) => `<button class="chip-btn" data-tpl="${k}">${v}</button>`).join("")}</div>
  </div>`;
}

function mountEditor(n, books) {
  const ed = $("#editor");
  const cats = { market: "Рынок", idea: "Идеи", book: "Книги", review: "Разбор / итоги", psychology: "Психология", other: "Другое" };
  ed.innerHTML = `
    <div class="editor-head">
      <input class="editor-title" id="n-title" value="${esc(n.title)}" placeholder="Название заметки">
      <div class="editor-meta">
        <select id="n-cat">${Object.entries(cats).map(([k, v]) => `<option value="${k}" ${k === n.category ? "selected" : ""}>${v}</option>`).join("")}</select>
        <label class="book-pick" id="n-book-wrap" title="К какой книге из «Библиотеки» относится этот конспект">
          <svg class="ico" style="width:15px;height:15px"><use href="#i-library"/></svg><span>Книга:</span><select id="n-book"></select></label>
        <input class="tags-input" id="n-tags" value="${esc(n.tags.join(", "))}" placeholder="теги через запятую">
        <button class="icon-btn ${n.pinned ? "on" : ""}" id="n-pin" title="Закрепить"><svg class="ico"><use href="#i-pin"/></svg></button>
        <button class="icon-btn danger" id="n-del" title="Удалить"><svg class="ico"><use href="#i-trash"/></svg></button>
      </div>
    </div>
    <div class="editor-toolbar">
      <button data-md="bold" title="Жирный (Ctrl+B)"><b>B</b></button>
      <button data-md="italic" title="Курсив (Ctrl+I)"><i>I</i></button>
      <button data-md="h2" title="Заголовок">H</button>
      <button data-md="ul" title="Список">• Список</button>
      <button data-md="ol" title="Нумерованный список">1.</button>
      <button data-md="task" title="Задача">☐</button>
      <button data-md="quote" title="Цитата">❝</button>
      <button data-md="link" title="Ссылка">🔗</button>
      <button data-md="img" title="Картинка">🖼</button>
      <span class="sep"></span>
      <div class="seg" id="n-mode">${[["edit", "Текст"], ["split", "Оба"], ["view", "Просмотр"]].map(([k, v]) =>
        `<button type="button" data-v="${k}" class="${ns.mode === k ? "on" : ""}">${v}</button>`).join("")}</div>
      <span class="save-state" id="save-state">Создано ${esc(dt(n.created_at).slice(0, 16))}</span>
      <input type="file" id="n-file" accept="image/*" hidden>
    </div>
    <div class="editor-body mode-${ns.mode}" id="n-body-wrap">
      <textarea id="n-body" placeholder="Пишите здесь… Markdown: ## заголовок, **жирный**, - список, > цитата, - [ ] задача. Ссылка на сделку: #сделка12. Картинки — Ctrl+V.">${esc(n.body)}</textarea>
      <div class="md-preview md" id="n-preview"></div>
    </div>`;
  const ta = $("#n-body"), preview = $("#n-preview"), state = $("#save-state");
  // выбор книги: показываем для категории «Книги» (или если заметка уже привязана к книге)
  const bookSel = $("#n-book");
  const drawBooks = (selected) => {
    bookSel.innerHTML = `<option value="">— не выбрана —</option>` +
      books.map((b) => `<option value="${b.id}" ${b.id === selected ? "selected" : ""}>${esc(b.title)}${b.author ? ` — ${esc(b.author)}` : ""}</option>`).join("") +
      `<option value="__new">＋ Добавить книгу в библиотеку…</option>`;
  };
  const toggleBook = () => { $("#n-book-wrap").hidden = $("#n-cat").value !== "book" && !bookSel.value; };
  drawBooks(n.book_id);
  toggleBook();
  const draw = () => { preview.innerHTML = mdRender(ta.value) || `<p class="muted">Предпросмотр появится здесь</p>`; bindMdImages(preview); };
  draw();
  let timer, dirty = false;
  const save = async () => {
    clearTimeout(timer); if (!dirty) return; dirty = false;
    state.textContent = "Сохранение…";
    try {
      const saved = await api("PUT", `/api/notes/${n.id}`, {
        title: $("#n-title").value, body: ta.value, category: $("#n-cat").value,
        book_id: $("#n-book").value || null, tags: $("#n-tags").value, pinned: $("#n-pin").classList.contains("on"),
      });
      state.textContent = `Сохранено ✓ ${new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
      const item = $(`.note-item[data-id="${n.id}"]`);
      if (item) { item.outerHTML = noteItem(saved); const el = $(`.note-item[data-id="${n.id}"]`); el.classList.add("active"); el.onclick = () => (location.hash = `#/notes/${n.id}`); }
    } catch (err) { state.textContent = "Ошибка сохранения"; toast(err.message, true); dirty = true; }
  };
  const changed = () => { dirty = true; state.textContent = "Изменено…"; clearTimeout(timer); timer = setTimeout(save, 700); };
  ta.addEventListener("input", () => { draw(); changed(); });
  ["n-title", "n-tags"].forEach((k) => $("#" + k).addEventListener("input", changed));
  $("#n-cat").addEventListener("change", () => { toggleBook(); dirty = true; save(); });
  bookSel.addEventListener("change", () => {
    if (bookSel.value !== "__new") { toggleBook(); dirty = true; save(); return; }
    const prev = books.find((b) => String(b.id) === String(n.book_id))?.id ?? null;
    drawBooks(prev);  // вернуть выбор, пока книга не создана
    openDialog({
      title: "Новая книга",
      fields: [
        { name: "title", label: "Название", attrs: "required", placeholder: "Торговля в зоне" },
        { name: "author", label: "Автор", placeholder: "Марк Дуглас" },
        { name: "total_pages", label: "Страниц всего", attrs: 'inputmode="numeric"' },
      ],
      saveText: "Добавить и привязать",
      onSave: async (d) => {
        const book = await api("POST", "/api/books", { ...d, status: "reading" });
        books.push(book); drawBooks(book.id); n.book_id = book.id;
        $("#n-cat").value = "book"; toggleBook(); dirty = true; save();
        toast(`Книга «${book.title}» добавлена в библиотеку`);
      },
    });
  });
  $("#n-pin").onclick = () => { $("#n-pin").classList.toggle("on"); dirty = true; save(); };
  $("#n-del").onclick = async () => {
    if (!(await confirmDialog(`Удалить заметку «${$("#n-title").value || "Без названия"}»?\nЭто действие нельзя отменить.`))) return;
    dirty = false; await api("DELETE", `/api/notes/${n.id}`); toast("Заметка удалена"); location.hash = "#/notes";
  };
  window.addEventListener("hashchange", save, { once: true });
  window.onbeforeunload = () => { if (dirty) save(); };
  $("#n-mode").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    ns.mode = b.dataset.v; localStorage.setItem("tj.notes.mode", ns.mode);
    $$("#n-mode button").forEach((x) => x.classList.toggle("on", x === b));
    $("#n-body-wrap").className = `editor-body mode-${ns.mode}`;
  };

  // форматирование
  const wrap = (before, after = before, placeholder = "текст") => {
    const s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e) || placeholder;
    ta.setRangeText(before + sel + after, s, e, "select");
    ta.selectionStart = s + before.length; ta.selectionEnd = s + before.length + sel.length;
    ta.focus(); draw(); changed();
  };
  const prefix = (p) => {
    const s = ta.selectionStart, start = ta.value.lastIndexOf("\n", s - 1) + 1;
    ta.setRangeText(p, start, start, "end"); ta.focus(); draw(); changed();
  };
  const insert = (text) => { ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, "end"); ta.focus(); draw(); changed(); };
  const upload = async (file) => {
    state.textContent = "Загрузка картинки…";
    const { url } = await api("POST", "/api/uploads", { data: await readAsDataURL(file) });
    insert(`\n![](${url})\n`);
  };
  $(".editor-toolbar").onclick = (e) => {
    const k = e.target.closest("[data-md]")?.dataset.md; if (!k) return;
    ({ bold: () => wrap("**"), italic: () => wrap("*"), h2: () => prefix("## "), ul: () => prefix("- "), ol: () => prefix("1. "),
      task: () => prefix("- [ ] "), quote: () => prefix("> "), link: () => wrap("[", "](https://)", "текст ссылки"),
      img: () => $("#n-file").click() })[k]();
  };
  $("#n-file").onchange = (e) => { const f = e.target.files[0]; if (f) upload(f).catch((err) => toast(err.message, true)); e.target.value = ""; };
  ta.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === "b") { e.preventDefault(); wrap("**"); }
    if (e.ctrlKey && e.key.toLowerCase() === "i") { e.preventDefault(); wrap("*"); }
    if (e.ctrlKey && e.key.toLowerCase() === "s") { e.preventDefault(); dirty = true; save(); }
    if (e.key === "Enter" && !e.shiftKey) { // продолжение списков
      const s = ta.selectionStart, start = ta.value.lastIndexOf("\n", s - 1) + 1, line = ta.value.slice(start, s);
      const m = line.match(/^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)[.)] |> )/);
      if (m) {
        e.preventDefault();
        if (line.trim() === m[2].trim()) { ta.setRangeText("", start, s, "end"); draw(); changed(); return; }
        const next = m[3] ? `${+m[3] + 1}. ` : m[2].replace(/\[[xX]\]/, "[ ]");
        insert("\n" + m[1] + next);
      }
    }
  });
  currentPasteHandler = (e) => {
    const f = [...(e.clipboardData?.items || [])].filter((x) => x.type.startsWith("image/")).map((x) => x.getAsFile());
    if (f.length) { e.preventDefault(); f.forEach((file) => upload(file).catch((err) => toast(err.message, true))); }
  };
  if (!n.title && !n.body) $("#n-title").focus(); else if (!n.title) $("#n-title").focus();
}
function bindMdImages(root) {
  $$("img", root).forEach((img) => (img.onclick = () => {
    $("#lightbox img").src = img.src; $("#lightbox .lightbox-caption").textContent = img.alt || ""; $("#lightbox").hidden = false;
    $("#lightbox").onclick = () => ($("#lightbox").hidden = true);
  }));
}

// ═════════════════════════════ Библиотека ═════════════════════════════
const COVER_COLORS = ["#0f766e", "#7c3aed", "#b45309", "#be123c", "#1d4ed8", "#047857", "#9333ea", "#c2410c", "#0369a1", "#4d7c0f"];
const coverColor = (title) => COVER_COLORS[[...title].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % COVER_COLORS.length];
const cover = (b, big = false) => `<div class="cover" style="background:linear-gradient(160deg, ${coverColor(b.title)}, #111827)${big ? ";width:110px;height:156px;font-size:34px" : ""}">${esc([...b.title.trim()][0] || "?")}</div>`;
const BOOK_STATUS = { reading: "Читаю", planned: "В планах", done: "Прочитана" };

function bookDialog(b) {
  openDialog({
    title: b ? "Книга" : "Новая книга",
    fields: [
      { name: "title", label: "Название", value: b?.title, attrs: "required", placeholder: "Торговля в зоне" },
      { name: "author", label: "Автор", value: b?.author, placeholder: "Марк Дуглас" },
      { name: "status", label: "Статус", type: "select", value: b?.status || "reading", options: Object.entries(BOOK_STATUS) },
      { name: "total_pages", label: "Страниц всего", value: b?.total_pages ?? "", attrs: 'inputmode="numeric"' },
      { name: "current_page", label: "Прочитано страниц", value: b?.current_page ?? "", attrs: 'inputmode="numeric"' },
      { name: "rating", label: "Оценка", type: "select", value: b?.rating ?? "", options: [["", "—"], ...[5, 4, 3, 2, 1].map((n) => [n, "★".repeat(n)])] },
      { name: "summary", label: "Кратко: о чём книга и главный вывод", type: "textarea", rows: 3, value: b?.summary },
    ],
    onSave: async (d) => {
      const saved = b ? await api("PUT", `/api/books/${b.id}`, d) : await api("POST", "/api/books", d);
      toast("Книга сохранена"); if (b) route(); else location.hash = `#/book/${saved.id}`;
    },
    onDelete: b ? async () => {
      if (!(await confirmDialog(`Удалить книгу «${b.title}»?\nКонспекты останутся в «Заметках», просто без привязки к книге.`))) return false;
      await api("DELETE", `/api/books/${b.id}`); toast("Книга удалена"); location.hash = "#/library"; return true;
    } : null,
  });
}

PAGES.library = async () => {
  const { books } = await api("GET", "/api/books");
  const done = books.filter((b) => b.status === "done");
  const pages = books.reduce((a, b) => a + (b.status === "done" ? b.total_pages || 0 : b.current_page || 0), 0);
  const section = (st, title) => {
    const list = books.filter((b) => b.status === st);
    return list.length ? `<h2 style="margin-top:8px">${title} · ${list.length}</h2><div class="books mb">${list.map((b) => `
      <div class="panel book" data-book="${b.id}">${cover(b)}
        <div class="book-info">
          <div class="b-title">${esc(b.title)}</div><div class="b-author">${esc(b.author || "")}</div>
          <div class="muted" style="font-size:12px">${b.rating ? stars(b.rating) + " · " : ""}${b.notes_count} ${b.notes_count === 1 ? "заметка" : "заметок"}</div>
          ${b.progress_pct != null ? `<div class="muted" style="font-size:12px;margin-top:auto">${b.total_pages ? `стр. ${b.current_page || 0} из ${b.total_pages}` : ""} · ${b.progress_pct}%</div>
            <div class="progress"><div style="width:${b.progress_pct}%"></div></div>` : ""}
        </div></div>`).join("")}</div>` : "";
  };
  app.innerHTML = `
    <div class="page-head"><div><h1>Библиотека</h1><div class="page-sub">Книги о трейдинге, прогресс чтения и конспекты</div></div>
      <div class="actions"><button class="btn btn-primary" id="add-book"><svg class="ico"><use href="#i-plus"/></svg>Книга</button></div></div>
    ${books.length ? `<div class="kpis">
      <div class="kpi"><div class="label">Читаю сейчас</div><div class="value">${books.filter((b) => b.status === "reading").length}</div></div>
      <div class="kpi"><div class="label">Прочитано книг</div><div class="value">${done.length}</div></div>
      <div class="kpi"><div class="label">Прочитано страниц</div><div class="value">${pages.toLocaleString("ru-RU")}</div></div>
      <div class="kpi"><div class="label">Конспектов</div><div class="value">${books.reduce((a, b) => a + b.notes_count, 0)}</div></div>
    </div>${section("reading", "Читаю")}${section("planned", "В планах")}${section("done", "Прочитаны")}` :
    `<div class="panel empty"><div class="ico-big"><svg class="ico"><use href="#i-library"/></svg></div><div class="big">Добавьте книгу, которую читаете</div>
      Отмечайте прогресс и ведите конспект по главам — потом я (Claude) смогу напомнить идеи из книг при разборе ваших сделок.</div>`}`;
  $("#add-book").onclick = () => bookDialog(null);
  $$("[data-book]").forEach((el) => (el.onclick = () => (location.hash = `#/book/${el.dataset.book}`)));
};

PAGES.book = async (id) => {
  const [{ books }, { notes }] = await Promise.all([api("GET", "/api/books"), api("GET", `/api/notes?book_id=${id}`)]);
  const b = books.find((x) => x.id === +id);
  if (!b) { location.hash = "#/library"; return; }
  app.innerHTML = `
    <div class="page-head"><div><a class="muted" href="#/library">← Библиотека</a></div>
      <div class="actions"><button class="btn" id="edit-book">Редактировать</button></div></div>
    <div class="panel mb" style="display:flex;gap:24px;flex-wrap:wrap">
      ${cover(b, true)}
      <div style="flex:1;min-width:260px;display:flex;flex-direction:column;gap:8px">
        <div><span class="badge ${b.status === "reading" ? "badge-info" : b.status === "done" ? "badge-long" : ""}">${BOOK_STATUS[b.status]}</span></div>
        <h1>${esc(b.title)}</h1><div class="muted" style="font-size:15px">${esc(b.author || "")}</div>
        ${b.rating ? `<div style="font-size:18px">${stars(b.rating)}</div>` : ""}
        ${b.summary ? `<div class="note-block">${esc(b.summary)}</div>` : ""}
        ${b.total_pages ? `<div style="margin-top:auto;max-width:460px">
          <div class="muted" style="font-size:12.5px;display:flex;justify-content:space-between"><span>Прогресс: стр. ${b.current_page || 0} из ${b.total_pages}</span><b>${b.progress_pct}%</b></div>
          <div class="progress" style="margin:6px 0 10px"><div style="width:${b.progress_pct}%"></div></div>
          ${b.status !== "done" ? `<div style="display:flex;gap:8px;align-items:center"><input id="page" type="number" min="0" max="${b.total_pages}" value="${b.current_page || 0}" style="width:110px">
            <button class="btn btn-sm" id="save-page">Отметить страницу</button><button class="btn btn-sm btn-ghost" id="finish">Дочитал ✓</button></div>` : ""}
        </div>` : ""}
      </div>
    </div>
    <div class="panel"><div class="panel-head"><h2>Конспекты и заметки · ${notes.length}</h2>
      <button class="btn btn-sm btn-primary" id="new-book-note"><svg class="ico"><use href="#i-plus"/></svg>Конспект</button></div>
      ${notes.length ? notes.map((n) => `<a class="feed-item" href="#/notes/${n.id}"><div class="f-meta">${timeAgo(n.updated_at)}</div>
        <div class="f-title">${esc(n.title || "Без названия")}</div><div class="f-sum">${esc(plain(n.body).slice(0, 220))}</div></a>`).join("")
        : `<p class="muted">Пока нет конспектов. Записывайте главные идеи каждой главы и как их применить в торговле.</p>`}
    </div>`;
  $("#edit-book").onclick = () => bookDialog(b);
  $("#new-book-note").onclick = () => createNote("book", { book_id: b.id, title: `Конспект: ${b.title}` });
  $("#save-page")?.addEventListener("click", async () => { await api("PUT", `/api/books/${b.id}`, { current_page: $("#page").value }); toast("Прогресс сохранён"); route(); });
  $("#finish")?.addEventListener("click", async () => { await api("PUT", `/api/books/${b.id}`, { status: "done" }); toast("Поздравляю — книга прочитана!"); route(); });
};

// ═════════════════════════════ Новости ═════════════════════════════
const newsState = { impact: localStorage.getItem("tj.news.impact") || "Medium", source: "", onlyImportant: false };
const DAY_NAMES = ["Воскресенье", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"];
let countdownTimer = null;

function countdown(iso) {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "сейчас";
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d >= 1) return `через ${d} д ${h % 24} ч`;
  if (h >= 1) return `через ${h} ч ${m % 60} мин`;
  return `через ${m} мин`;
}
const nowIso = () => { const d = new Date(); return `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function eventRow(e, nextId) {
  const past = e.event_time < nowIso();
  return `<div class="ev ${past ? "past" : ""} ${e.id === nextId ? "next" : ""}" title="${esc(e.title)}">
    <span class="time">${e.event_time.slice(11)}</span><span class="cur">${esc(e.country)}</span>
    <span class="impact impact-${esc(e.impact)}" title="${{ High: "Высокая важность", Medium: "Средняя", Low: "Низкая", Holiday: "Выходной" }[e.impact] || ""}"></span>
    <span class="ttl"><b>${esc(e.title_ru || e.title)}</b>${e.title_ru ? `<small>${esc(e.title)}</small>` : ""}</span>
    <span class="fc">${esc(e.forecast || "—")}<small>прогноз</small></span><span class="fc">${esc(e.previous || "—")}<small>пред.</small></span>
  </div>`;
}

PAGES.news = async () => {
  const cfg = await api("GET", "/api/settings");
  if (!cfg.news_enabled) {
    app.innerHTML = `<div class="page-head"><h1>Новости рынка</h1></div><div class="panel empty"><div class="big">Новости отключены</div>
      Включите их в <a href="#/settings" style="color:var(--accent)">Настройках</a>.</div>`;
    return;
  }
  app.innerHTML = `
    <div class="page-head"><div><h1>Новости рынка</h1><div class="page-sub">Экономический календарь недели и лента главных новостей. Время — ваше местное.</div></div>
      <div class="actions"><button class="btn" id="refresh"><svg class="ico"><use href="#i-refresh"/></svg>Обновить</button>
        <a class="btn btn-ghost" href="#/settings">Источники</a></div></div>
    <div id="next-banner"></div>
    <div class="news-layout">
      <div class="panel"><div class="panel-head"><h2>Экономический календарь</h2>
        <div class="chips" id="impact-chips">${[["Low", "Все"], ["Medium", "Средние и важные"], ["High", "Только важные"]].map(([k, v]) =>
          `<button class="chip-btn ${newsState.impact === k ? "on" : ""}" data-impact="${k}">${v}</button>`).join("")}</div></div>
        <div id="cal-box"><div class="loading"><div class="spinner"></div></div></div></div>
      <div class="panel"><div class="panel-head"><h2>Лента новостей</h2>
        <button class="chip-btn ${newsState.onlyImportant ? "on" : ""}" id="only-imp">● Только важное</button></div>
        <div class="chips mb" id="src-chips"></div>
        <div id="feed-box"><div class="loading"><div class="spinner"></div></div></div></div>
    </div>`;
  const loadCal = async (force = false) => {
    const { events, status, currencies } = await api("GET", `/api/news/calendar?min_impact=${newsState.impact}${force ? "&force=1" : ""}`);
    const box = $("#cal-box"); if (!box) return;
    const upcoming = events.filter((e) => e.event_time >= nowIso() && e.impact === "High");
    const next = upcoming[0];
    $("#next-banner").innerHTML = next ? `<div class="next-event">
      <div><div class="muted" style="font-size:12px;font-weight:600">СЛЕДУЮЩЕЕ ВАЖНОЕ СОБЫТИЕ</div><div class="count" id="next-count">${countdown(next.event_time)}</div></div>
      <div style="flex:1;min-width:0"><div style="font-size:16px;font-weight:650">${esc(next.title_ru || next.title)} · ${esc(next.country)}</div>
        <div class="muted">${esc(DAY_NAMES[new Date(next.event_time).getDay()])}, ${esc(next.event_time.slice(11))} · прогноз ${esc(next.forecast || "—")} · пред. ${esc(next.previous || "—")}</div></div>
      <div class="muted" style="max-width:260px;font-size:12.5px">В момент выхода данных возможны резкие движения и проскальзывание — подумайте, стоит ли держать позицию.</div>
    </div>` : "";
    if (next) { clearInterval(countdownTimer); countdownTimer = setInterval(() => { const el = $("#next-count"); if (!el) return clearInterval(countdownTimer); el.textContent = countdown(next.event_time); }, 30000); }
    const days = {};
    events.forEach((e) => (days[e.event_time.slice(0, 10)] ||= []).push(e));
    const today = ymd(new Date());
    box.innerHTML = (status && !status.ok ? `<p class="muted" style="color:var(--warn)">⚠ ${esc(status.error)} — показаны сохранённые данные.</p>` : "") +
      `<div class="muted" style="font-size:12px;margin-bottom:6px">Валюты: ${esc(currencies.join(", "))} · <a href="#/settings" style="text-decoration:underline">изменить</a></div>` +
      (events.length ? `<div class="ev-head"><span>Время</span><span>Вал.</span><span></span><span>Событие</span><span>Прогноз</span><span>Пред.</span></div>` +
        Object.entries(days).map(([d, list]) => `<div class="ev-day ${d === today ? "is-today" : ""}"><span>${DAY_NAMES[new Date(d + "T12:00").getDay()]}, ${new Date(d + "T12:00").toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}${d === today ? " · сегодня" : ""}</span><span>${list.length}</span></div>` +
          list.map((e) => eventRow(e, next?.id)).join("")).join("") : `<div class="empty">Нет событий с выбранной важностью</div>`);
    const td = box.querySelector(".is-today"); if (td) box.scrollTop = td.offsetTop - box.offsetTop - 4;
  };
  let feed = null;
  const drawFeed = () => {
    const box = $("#feed-box"); if (!box || !feed) return;
    const sources = [...new Set(feed.items.map((x) => x.source))];
    $("#src-chips").innerHTML = [["", "Все"], ...sources.map((s) => [s, s])].map(([k, v]) =>
      `<button class="chip-btn ${newsState.source === k ? "on" : ""}" data-src="${esc(k)}">${esc(v)}</button>`).join("");
    $$("[data-src]").forEach((b) => (b.onclick = () => { newsState.source = b.dataset.src; drawFeed(); }));
    const items = feed.items.filter((x) => (!newsState.source || x.source === newsState.source) && (!newsState.onlyImportant || x.important));
    box.innerHTML = (feed.errors.length ? `<p class="muted" style="font-size:12px;color:var(--warn)">Не загрузились: ${esc(feed.errors.map((e) => e.source).join(", "))}</p>` : "") +
      (items.length ? items.slice(0, 80).map((it) => `<a class="feed-item ${it.important ? "important" : ""}" href="${esc(it.link)}" target="_blank" rel="noopener noreferrer">
        <div class="f-meta"><span class="badge">${esc(it.source)}</span>${it.published ? `<span>${timeAgo(it.published)}</span>` : ""}
          ${it.keywords?.length ? `<span style="color:var(--neg)">${esc(it.keywords.join(", "))}</span>` : ""}<svg class="ico" style="width:12px;height:12px;margin-left:auto"><use href="#i-external"/></svg></div>
        <div class="f-title">${esc(it.title)}</div>${it.summary ? `<div class="f-sum">${esc(it.summary)}</div>` : ""}</a>`).join("")
        : `<div class="empty">Новостей нет</div>`) +
      `<p class="faint" style="font-size:11.5px;margin-top:10px">Обновлено ${esc(dt(feed.updated_at))}. Красная точка — в новости есть ключевые слова (ставка, инфляция, ФРС…), их можно изменить в настройках.</p>`;
  };
  const loadFeed = async (force = false) => { feed = await api("GET", `/api/news/feed${force ? "?force=1" : ""}`); drawFeed(); };
  $$("[data-impact]").forEach((b) => (b.onclick = () => {
    newsState.impact = b.dataset.impact; localStorage.setItem("tj.news.impact", newsState.impact);
    $$("[data-impact]").forEach((x) => x.classList.toggle("on", x === b)); loadCal();
  }));
  $("#only-imp").onclick = (e) => { newsState.onlyImportant = !newsState.onlyImportant; e.currentTarget.classList.toggle("on", newsState.onlyImportant); drawFeed(); };
  $("#refresh").onclick = async () => {
    $("#refresh").disabled = true;
    await Promise.all([loadCal(true), loadFeed(true)]).catch((err) => toast(err.message, true));
    $("#refresh").disabled = false; toast("Новости обновлены"); updateEventChip();
  };
  loadCal().catch((err) => ($("#cal-box").innerHTML = `<p class="muted">${esc(err.message)}</p>`));
  loadFeed().catch((err) => ($("#feed-box").innerHTML = `<p class="muted">${esc(err.message)}</p>`));
};

// виджет на «Обзоре»
async function loadDashNews(box) {
  if (!box) return;
  try {
    const cfg = await api("GET", "/api/settings");
    if (!cfg.news_enabled) { box.innerHTML = `<div class="panel-head"><h2>Важные события</h2></div><p class="muted">Новости отключены в настройках.</p>`; return; }
    const { events } = await api("GET", "/api/news/calendar?min_impact=High");
    const up = events.filter((e) => e.event_time >= nowIso()).slice(0, 6);
    const head = `<div class="panel-head"><h2>Важные события</h2><a class="btn btn-sm btn-ghost" href="#/news">Все →</a></div>`;
    box.innerHTML = head + (up.length ? `<div class="mini-events">${up.map((e) => `<div class="ev" title="${esc(e.title)}">
        <span class="time">${e.event_time.slice(0, 10) === ymd(new Date()) ? e.event_time.slice(11) : DAY_NAMES[new Date(e.event_time).getDay()].slice(0, 2)}</span>
        <span class="cur">${esc(e.country)}</span><span class="impact impact-${esc(e.impact)}"></span>
        <span class="ttl"><b>${esc(e.title_ru || e.title)}</b><small>${countdown(e.event_time)}</small></span></div>`).join("")}</div>`
      : `<p class="muted">На этой неделе важных событий больше нет.</p>`) +
      `<div id="dash-headlines" style="margin-top:12px"></div>`;
    const feed = await api("GET", "/api/news/feed");
    const top = feed.items.filter((x) => x.important).slice(0, 3);
    const hl = $("#dash-headlines");
    if (hl && top.length) hl.innerHTML = `<h2 style="margin:6px 0 4px">Главные заголовки</h2>` + top.map((it) =>
      `<a class="feed-item important" href="${esc(it.link)}" target="_blank" rel="noopener noreferrer" style="padding:8px 4px">
        <div class="f-meta"><span class="badge">${esc(it.source)}</span><span>${timeAgo(it.published)}</span></div><div class="f-title" style="font-size:13px">${esc(it.title)}</div></a>`).join("");
  } catch (err) {
    box.innerHTML = `<div class="panel-head"><h2>Важные события</h2></div><p class="muted">Не удалось загрузить новости: ${esc(err.message)}</p>`;
  }
}

// индикатор ближайшего события в шапке и счётчик в меню
async function updateEventChip() {
  const chip = $("#next-event"), badge = $("#news-badge");
  try {
    const { events } = await api("GET", "/api/news/calendar?min_impact=High");
    const now = nowIso(), today = ymd(new Date());
    const next = events.find((e) => e.event_time >= now);
    const leftToday = events.filter((e) => e.event_time >= now && e.event_time.startsWith(today)).length;
    badge.hidden = !leftToday; badge.textContent = leftToday;
    if (!next) { chip.hidden = true; return; }
    const soon = new Date(next.event_time) - Date.now() < 3600e3;
    chip.hidden = false; chip.classList.toggle("soon", soon);
    chip.innerHTML = `<span class="dot"></span><b>${esc(next.title_ru || next.title)}</b> ${esc(next.country)} · ${countdown(next.event_time)}`;
    chip.title = `${next.title} — ${dt(next.event_time)}`;
  } catch { chip.hidden = true; }
}
window.addEventListener("DOMContentLoaded", () => { setTimeout(updateEventChip, 800); setInterval(updateEventChip, 60000); });

// ═════════════════════════════ Настройки новостей (дополняет страницу настроек) ═════════════════════════════
const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CNY", "CHF", "CAD", "AUD", "NZD"];
const baseSettings = PAGES.settings;
PAGES.settings = async () => {
  await baseSettings();
  const cfg = await api("GET", "/api/settings");
  const panel = document.createElement("div");
  panel.className = "panel";
  panel.innerHTML = `
    <div class="panel-head"><h2>Новости и экономический календарь</h2>
      <label class="check"><input type="checkbox" id="news-on" ${cfg.news_enabled ? "checked" : ""}> Включены</label></div>
    <div class="field mb"><span>Валюты для календаря (события каких стран показывать)</span>
      <div class="chips" id="cur-chips">${CURRENCIES.map((c) => `<button type="button" class="chip-btn ${cfg.news_currencies.includes(c) ? "on" : ""}" data-cur="${c}">${c}</button>`).join("")}</div></div>
    <div class="field mb"><span>Источники новостей (RSS)</span>
      <div id="feeds" class="stack" style="gap:6px"></div>
      <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><input id="feed-name" placeholder="Название" style="max-width:180px">
        <input id="feed-url" placeholder="https://… адрес RSS-ленты" style="flex:1;min-width:220px"><button class="btn" id="feed-add">Добавить</button></div></div>
    <label class="field mb"><span>Ключевые слова «важной» новости (через запятую)</span>
      <textarea id="keywords" rows="2">${esc(cfg.news_keywords.join(", "))}</textarea></label>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
      <span class="faint" style="font-size:12px">Календарь: ForexFactory (обновляется раз в час). Запросы идут только к этим сайтам, ваши данные не передаются.</span>
      <button class="btn btn-primary" id="news-save">Сохранить</button></div>`;
  const stack = $(".stack", app);
  stack.insertBefore(panel, stack.children[1] || null);
  let feeds = cfg.news_feeds.map((f) => ({ ...f }));
  const drawFeeds = () => {
    $("#feeds").innerHTML = feeds.map((f, i) => `<div style="display:flex;gap:10px;align-items:center">
      <label class="check" style="flex:1;min-width:0"><input type="checkbox" data-feed="${i}" ${f.enabled ? "checked" : ""}>
        <b>${esc(f.name)}</b> <span class="faint" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px">${esc(f.url)}</span></label>
      <span class="badge">${esc(f.lang || "")}</span><button class="btn btn-sm btn-ghost" data-del-feed="${i}" title="Убрать">✕</button></div>`).join("");
    $$("[data-feed]").forEach((c) => (c.onchange = () => (feeds[+c.dataset.feed].enabled = c.checked)));
    $$("[data-del-feed]").forEach((b) => (b.onclick = () => { feeds.splice(+b.dataset.delFeed, 1); drawFeeds(); }));
  };
  drawFeeds();
  $$("[data-cur]").forEach((b) => (b.onclick = () => b.classList.toggle("on")));
  $("#feed-add").onclick = () => {
    const url = $("#feed-url").value.trim(), name = $("#feed-name").value.trim() || url.replace(/^https?:\/\/(www\.)?/, "").split("/")[0];
    if (!/^https?:\/\//.test(url)) return toast("Адрес должен начинаться с http:// или https://", true);
    feeds.push({ id: "custom_" + Date.now(), name, url, lang: /\.ru\b|rbc|ru\./.test(url) ? "ru" : "en", enabled: true });
    $("#feed-url").value = $("#feed-name").value = ""; drawFeeds();
  };
  $("#news-save").onclick = async () => {
    await api("PUT", "/api/settings", {
      news_enabled: $("#news-on").checked,
      news_currencies: $$("[data-cur].on").map((b) => b.dataset.cur),
      news_feeds: feeds,
      news_keywords: $("#keywords").value.split(",").map((s) => s.trim()).filter(Boolean),
    });
    toast("Настройки новостей сохранены"); updateEventChip();
  };
};

// ═════════════════════════════ Командная палитра (Ctrl+K) ═════════════════════════════
const PALETTE_PAGES = [
  ["Бэктестинг · Backtesting · проверка стратегий", "#/backtest", "i-backtest"],
  ["Котировки · графики и технический анализ", "#/quotes", "i-quotes"],
  ["ИИ-прогноз", "#/forecast", "i-forecast"],
  ["Обзор", "#/dashboard", "i-dashboard"], ["Сделки", "#/trades", "i-trades"], ["Календарь", "#/calendar", "i-calendar"],
  ["Новости рынка", "#/news", "i-news"], ["Плейбук", "#/playbook", "i-playbook"], ["Заметки", "#/notes", "i-notes"],
  ["Библиотека", "#/library", "i-library"], ["Настройки", "#/settings", "i-settings"],
];
const PALETTE_ACTIONS = [
  ["Новая сделка", () => (location.hash = "#/new"), "i-plus", "N"],
  ["Новая заметка", () => createNote("blank"), "i-notes"],
  ["Обзор рынка (заметка-шаблон)", () => createNote("market"), "i-news"],
  ["Итоги недели (заметка с цифрами)", () => createNote("review"), "i-dashboard"],
  ["Добавить книгу", () => { location.hash = "#/library"; setTimeout(() => bookDialog(null), 300); }, "i-library"],
  ["Сменить тему", () => applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"), "i-sun"],
];
function openPalette() {
  if ($(".palette")) return;
  const el = document.createElement("div");
  el.className = "palette";
  el.innerHTML = `<div class="palette-box"><div class="palette-input"><svg class="ico"><use href="#i-search"/></svg>
    <input placeholder="Найти сделку, заметку или раздел…" autofocus><kbd>Esc</kbd></div><div class="palette-list"></div></div>`;
  document.body.appendChild(el);
  const input = $("input", el), list = $(".palette-list", el);
  let items = [], sel = 0, timer, seq = 0;
  const close = () => el.remove();
  const draw = () => {
    let group = "";
    list.innerHTML = items.map((it, i) => {
      const g = it.group !== group ? `<div class="palette-group">${it.group}</div>` : "";
      group = it.group;
      return g + `<div class="palette-item ${i === sel ? "sel" : ""}" data-i="${i}"><svg class="ico"><use href="#${it.icon}"/></svg>
        <span class="ttl">${it.html || esc(it.title)}</span>${it.meta ? `<span class="meta">${it.meta}</span>` : ""}</div>`;
    }).join("") || `<div class="empty" style="padding:24px">Ничего не найдено</div>`;
    $$(".palette-item", list).forEach((x) => { x.onclick = () => run(+x.dataset.i); x.onmousemove = () => { if (sel !== +x.dataset.i) { sel = +x.dataset.i; draw(); } }; });
    $(".palette-item.sel", list)?.scrollIntoView({ block: "nearest" });
  };
  const run = (i) => { const it = items[i]; if (!it) return; close(); it.run(); };
  const search = async () => {
    const q = input.value.trim().toLowerCase(), my = ++seq;
    const match = (t) => !q || t.toLowerCase().includes(q);
    items = [
      ...PALETTE_ACTIONS.filter(([t]) => match(t)).map(([t, fn, icon, key]) => ({ group: "Действия", title: t, icon, meta: key ? `<kbd>${key}</kbd>` : "", run: fn })),
      ...PALETTE_PAGES.filter(([t]) => match(t)).map(([t, href, icon]) => ({ group: "Разделы", title: t, icon, run: () => (location.hash = href) })),
    ];
    sel = 0; draw();
    if (q.length < 2) return;
    const [tr, nt] = await Promise.all([
      api("GET", `/api/trades?q=${encodeURIComponent(q)}`).catch(() => ({ trades: [] })),
      api("GET", `/api/notes?q=${encodeURIComponent(q)}`).catch(() => ({ notes: [] })),
    ]);
    const bySymbol = await api("GET", `/api/trades?symbol=${encodeURIComponent(q.toUpperCase())}`).catch(() => ({ trades: [] }));
    if (my !== seq) return;
    const trades = [...new Map([...bySymbol.trades, ...tr.trades].map((t) => [t.id, t])).values()].slice(0, 7);
    items = [...items,
      ...trades.map((t) => ({ group: "Сделки", icon: "i-trades", html: `№${t.no} <b>${esc(t.symbol)}</b> ${esc(t.strategy || "")} <span class="${cls(tval(t))}">${res(tval(t))}</span>`,
        meta: esc(dt(t.closed_at || t.opened_at).slice(0, 10)), run: () => (location.hash = `#/trade/${t.id}`) })),
      ...nt.notes.slice(0, 7).map((n) => ({ group: "Заметки", icon: "i-notes", title: n.title || "Без названия", meta: esc(n.category_title),
        run: () => (location.hash = `#/notes/${n.id}`) })),
    ];
    draw();
  };
  input.oninput = () => { clearTimeout(timer); timer = setTimeout(search, 140); };
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); }
    if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    if (e.key === "Enter") { e.preventDefault(); run(sel); }
    if (e.key === "Escape") close();
  };
  el.onclick = (e) => { if (e.target === el) close(); };
  search(); input.focus();
}
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "k" || e.key.toLowerCase() === "л")) { e.preventDefault(); openPalette(); }
});
window.addEventListener("DOMContentLoaded", () => { $("#search-trigger").onclick = openPalette; });
