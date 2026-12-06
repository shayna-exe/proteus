"use strict";

const $ = (id) => document.getElementById(id);
const srcEl = $("src"), hlEl = $("hl"), gutterEl = $("gutter"), outEl = $("out"),
      astEl = $("ast"), statusEl = $("status"), runEl = $("run"),
      stagesEl = $("stages"), themeEl = $("theme"), shareEl = $("share"),
      examplesEl = $("examples");

const DEFAULT_PROGRAM =
`LOAD UNIPROT "insulin AND organism_id:9606 AND reviewed:true" TOP 50

FIND proteins
WHERE length > 100
SORT BY length DESC
TOP 10
DISPLAY proteinid name organism length
`;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* ------------------------------------------------------------------ *
 * Compiler bridge. The compiler itself is built to WebAssembly by
 * `make wasm`. There is no server: every phase runs in this tab.
 * ------------------------------------------------------------------ */
const wasmModule = createProteinDSL();

async function execute(source) {
  const mod = await wasmModule;
  // Asynchronous because LOAD UNIPROT awaits a fetch inside the module.
  const json = await mod.ccall(
    "proteindsl_run_json", "string", ["string"], [source], { async: true });
  return JSON.parse(json);
}

// Generated from sample_queries/ at build time by tools/make_examples.py.
async function loadExamples() {
  const resp = await fetch("examples.json");
  return (await resp.json()).examples || [];
}

/* ------------------------------------------------------------------ *
 * Theme: follows the system until the toggle is used, then remembers.
 * ------------------------------------------------------------------ */
const THEME_KEY = "proteindsl-theme";
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

function activeTheme() {
  return document.documentElement.dataset.theme || (darkQuery.matches ? "dark" : "light");
}

function paintThemeButton() {
  themeEl.textContent = activeTheme() === "dark" ? "Switch to light" : "Switch to dark";
}

try {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "light" || saved === "dark") document.documentElement.dataset.theme = saved;
} catch (e) { /* storage blocked: follow the system */ }
paintThemeButton();

darkQuery.addEventListener("change", paintThemeButton);
themeEl.addEventListener("click", () => {
  const next = activeTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* not saved */ }
  paintThemeButton();
});

/* ------------------------------------------------------------------ *
 * Editor: syntax colors and line numbers. The textarea stays the real
 * input; a <pre> behind it shows the same text with colored spans.
 * Spans are built from text nodes, never innerHTML.
 * ------------------------------------------------------------------ */
const KEYWORDS = new Set(["LOAD", "UNIPROT", "FIND", "WHERE", "AND", "OR", "SEARCH",
                          "SORT", "BY", "ASC", "DESC", "TOP", "DISPLAY", "COUNT"]);
const TOKEN_RE = /(\/\/[^\n]*)|("[^"]*"?)|(\b\d+(?:\.\d+)?\b)|(>=|<=|!=|=|>|<)|([A-Za-z_][A-Za-z0-9_]*)/g;

let errorLines = new Set();

function highlight(text) {
  const frag = document.createDocumentFragment();
  let last = 0, m;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(text))) {
    const cls = m[1] ? "tok-com"
              : m[2] ? "tok-str"
              : m[3] ? "tok-num"
              : m[4] ? "tok-op"
              : KEYWORDS.has(m[5]) ? "tok-kw" : "";   // keywords are uppercase only
    if (!cls) continue;
    if (m.index > last) frag.append(text.slice(last, m.index));
    frag.append(el("span", cls, m[0]));
    last = TOKEN_RE.lastIndex;
  }
  // The trailing newline keeps the copy as tall as the textarea.
  frag.append(text.slice(last) + "\n");
  hlEl.replaceChildren(frag);
}

function buildGutter() {
  const n = srcEl.value.split("\n").length;
  const frag = document.createDocumentFragment();
  for (let i = 1; i <= n; i++) frag.append(el("div", errorLines.has(i) ? "ln err" : "ln", String(i)));
  gutterEl.replaceChildren(frag);
  gutterEl.scrollTop = srcEl.scrollTop;
}

function refreshEditor() {
  highlight(srcEl.value);
  buildGutter();
}

function setSource(text) {
  srcEl.value = text;
  errorLines = new Set();
  refreshEditor();
}

srcEl.addEventListener("input", () => { errorLines = new Set(); refreshEditor(); });
srcEl.addEventListener("scroll", () => {
  hlEl.scrollTop = srcEl.scrollTop;
  hlEl.scrollLeft = srcEl.scrollLeft;
  gutterEl.scrollTop = srcEl.scrollTop;
});
srcEl.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); run(); }
});

function jumpToLine(n) {
  const lines = srcEl.value.split("\n");
  if (n < 1 || n > lines.length) return;
  let start = 0;
  for (let i = 0; i < n - 1; i++) start += lines[i].length + 1;
  srcEl.focus();
  srcEl.setSelectionRange(start, start + lines[n - 1].length);
  srcEl.scrollTop = Math.max(0, (n - 3) * 21);
}

function insertSnippet(text) {
  const v = srcEl.value, s = srcEl.selectionStart, e = srcEl.selectionEnd;
  const before = v.slice(0, s);
  const gap = before === "" || before.endsWith("\n") ? "" : "\n";
  const ins = gap + text;
  srcEl.value = before + ins + v.slice(e);
  const pos = s + ins.length;
  srcEl.focus();
  srcEl.setSelectionRange(pos, pos);
  errorLines = new Set();
  refreshEditor();
}

document.querySelector("dl.ref").addEventListener("click", (e) => {
  const b = e.target.closest("button.snip");
  if (b) insertSnippet(b.dataset.snippet);
});

/* ------------------------------------------------------------------ *
 * Share link: the program travels in the URL hash and never leaves the
 * browser. Opening a link fills the editor; it does not run anything.
 * ------------------------------------------------------------------ */
function encodeProgram(s) {
  let bin = "";
  new TextEncoder().encode(s).forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeProgram(t) {
  try {
    const b = t.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b + "=".repeat((4 - (b.length % 4)) % 4));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch (e) {
    return null;
  }
}

shareEl.addEventListener("click", async () => {
  const url = location.href.split("#")[0] + "#q=" + encodeProgram(srcEl.value);
  history.replaceState(null, "", url);
  try {
    await navigator.clipboard.writeText(url);
    setStatus("Share link copied. Whoever opens it sees this program in the editor and runs it themselves.", "");
  } catch (e) {
    setStatus("The share link is now in the address bar. Copy it from there.", "");
  }
});

/* ------------------------------------------------------------------ *
 * Output
 * ------------------------------------------------------------------ */
function setStatus(text, kind) {
  statusEl.textContent = text;
  statusEl.className = "status" + (kind ? " " + kind : "");
}

const STAGE_ORDER = ["parse", "semantic", "runtime"];
const STATE_TEXT = { pass: "passed", fail: "failed", idle: "not reached" };

function paintStages(data) {
  const failed = data && !data.ok ? STAGE_ORDER.indexOf(data.stage) : -1;
  stagesEl.querySelectorAll("li").forEach((li, i) => {
    let state = "idle";
    if (data && data.ok) state = "pass";
    else if (data && failed >= 0) state = i < failed ? "pass" : i === failed ? "fail" : "idle";
    li.dataset.state = state;
    li.querySelector(".sr").textContent = ": " + STATE_TEXT[state];
  });
}

const ACCESSION_RE = /^(?:[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2})$/;

async function copyText(text, button) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch (e) {
    button.textContent = "Copy failed";
  }
  setTimeout(() => { button.textContent = label; }, 1500);
}

function download(name, mime, text) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = el("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function toCsv(res) {
  const q = (v) => (/[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
  return [res.columns, ...res.rows].map((r) => r.map(q).join(",")).join("\r\n") + "\r\n";
}

function toJsonRows(res) {
  return JSON.stringify(res.rows.map((row) => Object.fromEntries(
    row.map((v, i) => [res.columns[i], res.columns[i] === "length" ? Number(v) : v]))), null, 2);
}

function buildTable(res) {
  const cols = res.columns;
  const lenIdx = cols.indexOf("length");
  const maxLen = lenIdx >= 0 ? Math.max(1, ...res.rows.map((r) => Number(r[lenIdx]) || 0)) : 0;
  let sortCol = -1, sortDir = 1;

  const table = el("table");
  const thead = el("thead");
  const hr = el("tr");
  const ths = cols.map((col, c) => {
    const th = el("th");
    th.scope = "col";
    const b = el("button", "sort", col);
    b.type = "button";
    b.title = "Sort this table. The query itself is unchanged.";
    b.addEventListener("click", () => {
      if (sortCol === c) sortDir = -sortDir; else { sortCol = c; sortDir = 1; }
      paintSort();
      fillBody();
    });
    th.appendChild(b);
    hr.appendChild(th);
    return th;
  });
  thead.appendChild(hr);
  table.appendChild(thead);
  const tbody = el("tbody");
  table.appendChild(tbody);

  function paintSort() {
    ths.forEach((th, i) => {
      if (i === sortCol) th.setAttribute("aria-sort", sortDir === 1 ? "ascending" : "descending");
      else th.removeAttribute("aria-sort");
    });
  }

  function buildRow(row) {
    const tr = el("tr");
    row.forEach((value, c) => {
      const col = cols[c];
      const td = el("td");
      if (col === "length") {
        td.className = "num len";
        td.appendChild(el("span", "val", value));
        const bar = el("span", "bar");
        bar.style.width = Math.max(2, Math.round(100 * (Number(value) || 0) / maxLen)) + "%";
        td.appendChild(bar);
      } else if (col === "proteinid" && ACCESSION_RE.test(value)) {
        const a = el("a", "acc", value);
        a.href = "https://www.uniprot.org/uniprotkb/" + encodeURIComponent(value);
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        td.appendChild(a);
      } else if (col === "sequence") {
        td.className = "seq";
        td.appendChild(el("span", "seq-text", value));
        const b = el("button", "mini", "Copy");
        b.type = "button";
        b.addEventListener("click", () => copyText(value, b));
        td.appendChild(b);
      } else {
        // textContent, never innerHTML: these values come from UniProt.
        td.textContent = value;
      }
      td.title = value;
      tr.appendChild(td);
    });
    return tr;
  }

  function fillBody() {
    const rows = res.rows.slice();
    if (sortCol >= 0) {
      const numeric = cols[sortCol] === "length";
      rows.sort((a, b) => (numeric
        ? Number(a[sortCol]) - Number(b[sortCol])
        : String(a[sortCol]).localeCompare(String(b[sortCol]), undefined, { sensitivity: "base" })) * sortDir);
    }
    tbody.replaceChildren(...rows.map(buildRow));
  }

  fillBody();
  const scroll = el("div", "scroll");
  scroll.appendChild(table);
  return scroll;
}

function renderResult(res, index) {
  const wrap = el("section", "result");
  const head = el("div", "result-head");
  const suffix = res.returned === res.matched
    ? `${res.returned} row(s)`
    : `${res.returned} of ${res.matched} matched`;
  head.appendChild(el("div", "cap", `FIND #${index + 1} on ${res.entity} — ${suffix}`));

  if (res.kind !== "count" && res.rows.length) {
    const acts = el("div", "acts");
    const csv = el("button", "mini", "Download CSV");
    csv.type = "button";
    csv.addEventListener("click", () =>
      download(`proteindsl-find-${index + 1}.csv`, "text/csv;charset=utf-8", toCsv(res)));
    const json = el("button", "mini", "Download JSON");
    json.type = "button";
    json.addEventListener("click", () =>
      download(`proteindsl-find-${index + 1}.json`, "application/json", toJsonRows(res)));
    acts.append(csv, json);
    head.appendChild(acts);
  }
  wrap.appendChild(head);

  if (res.kind === "count") {
    wrap.appendChild(el("div", "count", "COUNT = " + res.returned));
  } else if (!res.rows.length) {
    wrap.appendChild(el("div", "hint", "No records matched."));
  } else {
    wrap.appendChild(buildTable(res));
  }
  return wrap;
}

function render(data, ms) {
  outEl.replaceChildren();
  astEl.textContent = data.ast ? data.ast : "No syntax tree: the program did not parse.";
  paintStages(data);

  errorLines = new Set();
  if (data.errors && data.errors.length) {
    const ul = el("ul", "errors");
    for (const e of data.errors) {
      const li = el("li");
      li.appendChild(el("span", "msg", e));
      const m = /line (\d+)/i.exec(e);
      if (m) {
        const n = Number(m[1]);
        errorLines.add(n);
        const b = el("button", "jump", "Go to line " + n);
        b.type = "button";
        b.addEventListener("click", () => jumpToLine(n));
        li.appendChild(b);
      }
      ul.appendChild(li);
    }
    outEl.appendChild(ul);
  }
  buildGutter();

  if (data.sources && data.sources.length) {
    outEl.appendChild(el("div", "sources", "Loaded: " + data.sources.join("  |  ")));
  }

  (data.results || []).forEach((res, i) => outEl.appendChild(renderResult(res, i)));

  if (data.ok) {
    const rows = (data.results || []).reduce((n, r) => n + r.returned, 0);
    setStatus(`OK — ${data.statements} statement(s), ${rows} row(s) in ${ms} ms.`, "ok");
  } else {
    setStatus(`Failed during ${data.stage}.`, "err");
  }
}

async function run() {
  runEl.disabled = true;
  paintStages(null);
  setStatus("Running… (the compiler loads once; a UniProt fetch can take "
            + "a few seconds)", "busy");
  const started = performance.now();
  try {
    const data = await execute(srcEl.value);
    render(data, Math.round(performance.now() - started));
  } catch (err) {
    outEl.replaceChildren();
    setStatus("Could not run the program: " + err.message, "err");
  } finally {
    runEl.disabled = false;
  }
}

runEl.addEventListener("click", run);

/* ---- tabs ---- */
const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
function selectTab(tab) {
  tabs.forEach((t) => {
    const on = t === tab;
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute("aria-controls")).hidden = !on;
  });
}
tabs.forEach((t, i) => {
  t.addEventListener("click", () => selectTab(t));
  t.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
    selectTab(next);
    next.focus();
  });
});

/* ---- examples ---- */
loadExamples()
  .then((examples) => {
    for (const ex of examples) {
      const b = el("button", "", ex.name);
      b.type = "button";
      b.addEventListener("click", () => {
        setSource(ex.source);
        examplesEl.querySelectorAll("button").forEach((x) => x.removeAttribute("aria-pressed"));
        b.setAttribute("aria-pressed", "true");
        srcEl.focus();
      });
      examplesEl.appendChild(b);
    }
  })
  .catch(() => {});

/* ---- start ---- */
const shared = location.hash.startsWith("#q=") ? decodeProgram(location.hash.slice(3)) : null;
setSource(shared !== null ? shared : DEFAULT_PROGRAM);
paintStages(null);
setStatus(shared !== null
  ? "Loaded a shared program. Press Run to execute it."
  : "Ready. The compiler runs in your browser; nothing is sent to a server.");
