// Oberfläche des Schritt-Debuggers. Das Programm läuft einmal komplett durch und zeichnet dabei
// jeden Schritt auf; vor- und zurückgehen blättert nur in dieser Aufzeichnung.
// Alle Texte aus Programm und Ausgabe werden per textContent eingesetzt, nie als HTML.
import { DebugRunner } from "./runner.js";
import { EXAMPLES } from "./examples.js";

const MAX_STEPS = 5000;
const STORAGE_KEY = "java-debugger.source";

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const runner = new DebugRunner();
const src = $("src");
const gutter = $("gutter");
const codeview = $("codeview");
const slider = $("slider");

let trace = null;      // { steps, runs, end, meta, lines }
let idx = 0;
let shownIdx = -1;     // zuletzt angezeigter Schritt (für die Gelb-Markierung)
let debugging = false;
let busy = false;
const breakpoints = new Set();

// ---------------------------------------------------------------- Editor

src.value = localStorage.getItem(STORAGE_KEY) ?? EXAMPLES[0].code;

function updateGutter(errorLines = new Set()) {
  const n = src.value.split("\n").length;
  gutter.replaceChildren();
  for (let i = 1; i <= n; i++) {
    const d = el("div", errorLines.has(i) ? "err" : "", String(i));
    gutter.append(d);
  }
  gutter.scrollTop = src.scrollTop;
}
updateGutter();

src.addEventListener("input", () => {
  localStorage.setItem(STORAGE_KEY, src.value);
  updateGutter();
});
src.addEventListener("scroll", () => { gutter.scrollTop = src.scrollTop; });
src.addEventListener("keydown", e => {
  if (e.key === "Tab" && !e.shiftKey) {
    e.preventDefault();
    document.execCommand?.("insertText", false, "    ") || src.setRangeText("    ", src.selectionStart, src.selectionEnd, "end");
  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    start();
  }
});

function selectLine(line) {
  const lines = src.value.split("\n");
  let pos = 0;
  for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
  src.focus();
  src.setSelectionRange(pos, pos + (lines[line - 1] ?? "").length);
  const lh = parseFloat(getComputedStyle(src).lineHeight) || 21;
  src.scrollTop = Math.max(0, (line - 4) * lh);
}

for (const [i, ex] of EXAMPLES.entries()) {
  const o = el("option", null, ex.title);
  o.value = String(i);
  $("examples").append(o);
}
$("examples").addEventListener("change", e => {
  const ex = EXAMPLES[Number(e.target.value)];
  e.target.value = "";
  if (!ex) return;
  if (debugging) leaveDebugMode();
  src.value = ex.code;
  localStorage.setItem(STORAGE_KEY, src.value);
  breakpoints.clear();
  updateGutter();
  $("console").replaceChildren();
});

// ---------------------------------------------------------------- Ablauf

function setStatus(text, error = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", error);
}

runner.init().then(
  () => { setStatus("Bereit"); $("start").disabled = false; },
  e => setStatus("Compiler konnte nicht geladen werden: " + e.message, true),
);

$("start").addEventListener("click", start);
$("edit").addEventListener("click", leaveDebugMode);

async function start() {
  if (busy || $("start").disabled) return;
  busy = true;
  $("start").disabled = true;
  const source = src.value;
  try {
    setStatus("Übersetze …");
    const t0 = performance.now();
    const res = await runner.compile(source);
    if (!res.ok) {
      showDiagnostics(res.diagnostics);
      setStatus("Übersetzungsfehler", true);
      return;
    }
    setStatus("Führe aus und zeichne auf …");
    const run = await runner.run(res.wasm, MAX_STEPS);
    trace = buildTrace(run, res.meta, source);
    setStatus(`${trace.steps.length - 1} Schritte aufgezeichnet (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
    enterDebugMode();
  } catch (e) {
    setStatus("Fehler: " + (e && e.message || e), true);
  } finally {
    busy = false;
    $("start").disabled = false;
  }
}

function showDiagnostics(diags) {
  const con = $("console");
  con.replaceChildren();
  const errLines = new Set();
  for (const d of diags) {
    if (d.severity !== "error") continue;
    const line = d.line > 0 ? d.line : 0;
    if (line) errLines.add(line);
    const row = el("div", "diag", (line ? `Zeile ${line}: ` : "") + d.message);
    if (line) row.addEventListener("click", () => selectLine(line));
    con.append(row);
  }
  if (!con.firstChild) con.append(el("div", "err", "Übersetzung fehlgeschlagen."));
  updateGutter(errLines);
}

function buildTrace(run, meta, source) {
  const steps = run.steps.slice();
  let total = 0;
  const runs = run.output.map(r => { const o = { ...r, from: total }; total += r.t.length; return o; });
  steps.push({ endStep: true, d: [], s: [], h: [], o: total });
  return { steps, runs, end: run.end, meta, lines: source.split("\n") };
}

// ---------------------------------------------------------------- Debug-Modus

function enterDebugMode() {
  debugging = true;
  $("editor").hidden = true;
  codeview.hidden = false;
  $("edit").hidden = false;
  $("controls").hidden = false;
  $("timeline").hidden = false;
  $("placeholder").hidden = true;
  $("state").hidden = false;
  $("start").textContent = "Neu starten";
  renderCode();
  slider.max = String(trace.steps.length - 1);
  idx = 0;
  shownIdx = -1;
  show(0);
  codeview.focus?.();
}

function leaveDebugMode() {
  debugging = false;
  $("editor").hidden = false;
  codeview.hidden = true;
  $("edit").hidden = true;
  $("controls").hidden = true;
  $("timeline").hidden = true;
  $("placeholder").hidden = false;
  $("state").hidden = true;
  $("banner").hidden = true;
  $("start").textContent = "Debuggen";
  updateGutter();
  src.focus();
}

// --- Syntaxhervorhebung (nur zur Anzeige) ---
const KEYWORDS = new Set(("abstract assert boolean break byte case catch char class const continue default do double else enum " +
  "extends final finally float for goto if implements import instanceof int interface long native new package private " +
  "protected public return short static strictfp super switch synchronized this throw throws transient try void volatile " +
  "while var record yield sealed permits non-sealed true false null").split(" "));
const TOKEN = /(\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*)|("""[\s\S]*?(?:"""|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(\b0[xX][\da-fA-F_]+[lL]?\b|\b\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?[lLfFdD]?\b)|([A-Za-z_$][\w$]*)|([\s\S])/gy;

function highlight(source) {
  const lines = [[]];
  const push = (cls, text) => {
    const parts = text.split("\n");
    parts.forEach((p, i) => {
      if (i > 0) lines.push([]);
      if (p) lines[lines.length - 1].push([cls, p]);
    });
  };
  TOKEN.lastIndex = 0;
  let m;
  while ((m = TOKEN.exec(source))) {
    if (m[1]) push("tok-com", m[1]);
    else if (m[2]) push("tok-str", m[2]);
    else if (m[3]) push("tok-num", m[3]);
    else if (m[4]) push(KEYWORDS.has(m[4]) ? "tok-kw" : /^[A-Z]/.test(m[4]) ? "tok-type" : "", m[4]);
    else push("", m[5]);
  }
  return lines;
}

let lineEls = [];
function renderCode() {
  codeview.replaceChildren();
  lineEls = [null];
  const hl = highlight(trace.lines.join("\n"));
  hl.forEach((tokens, i) => {
    const n = i + 1;
    const row = el("div", "ln" + (breakpoints.has(n) ? " bp" : ""));
    const num = el("span", "num", String(n));
    num.title = "Haltepunkt setzen/entfernen";
    num.addEventListener("click", () => {
      if (breakpoints.has(n)) breakpoints.delete(n); else breakpoints.add(n);
      row.classList.toggle("bp", breakpoints.has(n));
    });
    const txt = el("span", "txt");
    for (const [cls, t] of tokens) txt.append(cls ? el("span", cls, t) : document.createTextNode(t));
    if (!tokens.length) txt.textContent = " ";
    row.append(num, txt);
    codeview.append(row);
    lineEls.push(row);
  });
}

// ---------------------------------------------------------------- Navigation

const depth = s => s.d.length;
const topLine = s => (s.d.length ? s.d[s.d.length - 1][1] : 0);

function go(j) {
  if (!trace) return;
  idx = Math.max(0, Math.min(trace.steps.length - 1, j));
  show(idx);
}
function findForward(pred) {
  for (let j = idx + 1; j < trace.steps.length; j++) if (pred(trace.steps[j], j)) return j;
  return trace.steps.length - 1;
}

const actions = {
  first: () => go(0),
  back: () => go(idx - 1),
  into: () => go(idx + 1),
  over: () => { const d = depth(trace.steps[idx]); go(findForward(s => depth(s) <= d)); },
  out: () => { const d = depth(trace.steps[idx]); go(findForward(s => depth(s) < d)); },
  cont: () => go(findForward(s => breakpoints.has(topLine(s)))),
  last: () => go(trace.steps.length - 1),
};
for (const [id, fn] of Object.entries(actions)) $(id).addEventListener("click", fn);
slider.addEventListener("input", () => go(Number(slider.value)));

document.addEventListener("keydown", e => {
  if (!debugging || e.target === src) return;
  if (e.target === slider && (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End")) return;
  const map = {
    ArrowRight: "into", F7: "into", ArrowLeft: "back", F8: e.shiftKey ? "out" : "over",
    F9: "cont", Home: "first", End: "last",
  };
  if (e.key === "Escape") { e.preventDefault(); leaveDebugMode(); return; }
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); start(); return; }
  const a = map[e.key];
  if (a) { e.preventDefault(); actions[a](); }
});

// ---------------------------------------------------------------- Anzeige eines Schritts

function show(i) {
  const step = trace.steps[i];
  const prev = shownIdx >= 0 && shownIdx !== i ? trace.steps[shownIdx] : null;
  shownIdx = i;
  slider.value = String(i);
  const last = trace.steps.length - 1;
  $("stepinfo").textContent = step.endStep ? `Ende (${last} Schritte)` : `Schritt ${i + 1} von ${last}`;
  for (const id of ["first", "back"]) $(id).disabled = i === 0;
  for (const id of ["into", "over", "out", "cont", "last"]) $(id).disabled = i === last;

  // Zeilenmarkierung
  for (const row of lineEls) row?.classList.remove("current", "caller", "exception");
  step.d.forEach((f, k) => {
    const row = lineEls[f[1]];
    if (!row) return;
    if (k === step.d.length - 1) row.classList.add(step.x ? "exception" : "current");
    else row.classList.add("caller");
  });
  const cur = lineEls[topLine(step)];
  if (cur) cur.scrollIntoView({ block: "nearest" });

  renderBanner(step);
  renderFrames(step, prev);
  renderStatics(step, prev);
  renderHeap(step, prev);
  renderConsole(step);
}

function renderBanner(step) {
  const b = $("banner");
  let text = null, cls = "";
  if (step.x) {
    text = "Ausnahme in dieser Zeile: " + step.x;
    cls = "error";
  } else if (step.endStep) {
    const e = trace.end;
    switch (e.end) {
      case "ok": text = "Programm beendet."; break;
      case "exception": text = "Programm wegen einer Ausnahme beendet: " + e.msg; cls = "error"; break;
      case "limit": text = `Nach ${MAX_STEPS} Schritten angehalten (Endlosschleife?).`; cls = "warn"; break;
      case "timeout": text = e.msg; cls = "warn"; break;
      default: text = "Abbruch: " + (e.msg || e.end); cls = "error";
    }
  }
  b.hidden = text == null;
  b.className = "banner " + cls;
  b.textContent = text ?? "";
}

// --- Werte ---

function heapIndex(step) {
  const m = new Map();
  for (const o of step.h) m.set(o[0], o);
  return m;
}

function objLabel(o) {
  if (!o) return "";
  const [, cls, kind, n] = o;
  if (kind === "a") return cls.replace(/\[\]/, `[${n}]`);
  return cls;
}

function renderValue(v, heap) {
  if (v === null || v === undefined) return el("span", "null", "null");
  if (typeof v === "string") return document.createTextNode(v);
  const o = heap.get(v);
  const chip = el("span", "ref", `→ ${o ? objLabel(o) + " " : ""}#${v}`);
  chip.dataset.ref = String(v);
  chip.title = "Verweis auf Objekt #" + v;
  chip.addEventListener("mouseenter", () => highlightObj(v, true));
  chip.addEventListener("mouseleave", () => highlightObj(v, false));
  chip.addEventListener("click", () => document.getElementById("obj-" + v)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  return chip;
}

function highlightObj(id, on) {
  document.getElementById("obj-" + id)?.classList.toggle("hl", on);
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// --- Aufrufstapel ---

function renderFrames(step, prev) {
  const box = $("frames");
  box.replaceChildren();
  const { meta } = trace;
  const heap = heapIndex(step);

  if (step.r && !step.endStep) {
    const [mid, val] = step.r;
    const m = meta.methods[mid];
    const r = el("div", "ret");
    if (m.name === "<init>") r.textContent = `↩ ${m.display} fertig: Objekt erzeugt`;
    else if (m.returnsVoid) r.textContent = `↩ ${m.display} beendet`;
    else { r.append(document.createTextNode(`↩ ${m.display} gab `)); r.append(renderValue(val, heap)); r.append(document.createTextNode(" zurück")); }
    box.append(r);
  }

  if (!step.d.length) {
    box.append(el("div", "empty", step.endStep ? "Keine aktiven Methoden mehr." : "–"));
    return;
  }
  for (let k = step.d.length - 1; k >= 0; k--) {
    const [mid, line, vars] = step.d[k];
    const m = meta.methods[mid];
    const pf = prev && prev.d[k] && prev.d[k][0] === mid ? prev.d[k] : null;
    const prevVars = pf ? new Map(pf[2].map(([id, v]) => [id, v])) : null;
    const f = el("div", "frame" + (k === step.d.length - 1 ? " top" : ""));
    const head = el("div", "frame-head");
    head.append(el("span", null, m.display), el("span", "where", "Zeile " + line));
    f.append(head);
    if (!vars.length) f.append(el("div", "empty", "keine lokalen Variablen"));
    else {
      const t = el("table", "vars");
      for (const [vid, v] of vars) {
        const info = meta.vars[vid];
        const tr = el("tr");
        const changed = prev && (!prevVars || !prevVars.has(vid) || !same(prevVars.get(vid), v));
        const val = el("td", "val" + (changed ? " changed" : ""));
        val.append(renderValue(v, heap));
        tr.append(el("td", "name", info.name), val, el("td", "type", info.type));
        t.append(tr);
      }
      f.append(t);
    }
    box.append(f);
  }
}

// --- Statische Felder ---

function renderStatics(step, prev) {
  const box = $("statics");
  box.replaceChildren();
  $("statics-wrap").hidden = !step.s.length;
  if (!step.s.length) return;
  const heap = heapIndex(step);
  const before = prev ? new Map(prev.s.map(([id, v]) => [id, v])) : null;
  const t = el("table", "vars");
  for (const [fid, v] of step.s) {
    const info = trace.meta.fields[fid];
    const tr = el("tr");
    const changed = before && (!before.has(fid) || !same(before.get(fid), v));
    const val = el("td", "val" + (changed ? " changed" : ""));
    val.append(renderValue(v, heap));
    tr.append(el("td", "name", `${info.owner}.${info.name}`), val, el("td", "type", info.type));
    t.append(tr);
  }
  const wrap = el("div", "frame");
  wrap.append(t);
  box.append(wrap);
}

// --- Objekte ---

function renderHeap(step, prev) {
  const box = $("heap");
  box.replaceChildren();
  $("heap-wrap").hidden = !step.h.length;
  const heap = heapIndex(step);
  const prevHeap = prev ? heapIndex(prev) : null;

  for (const o of step.h) {
    const [id, cls, kind] = o;
    const po = prevHeap?.get(id);
    const isNew = prev && !po;
    const card = el("div", "obj");
    card.id = "obj-" + id;
    const head = el("div", "obj-head");
    let title = objLabel(o);
    if (kind === "l" || kind === "m") title += ` (${o[3]} ${o[3] === 1 ? "Element" : "Elemente"})`;
    head.append(el("span", null, title), el("span", "id", (isNew ? "neu · " : "") + "#" + id));
    card.append(head);

    if (kind === "o") {
      const fields = o[3];
      const pmap = po && po[2] === "o" ? new Map(po[3].map(([f, v]) => [f, v])) : null;
      if (!fields.length && o[4] == null) card.append(el("div", "empty", "keine Felder"));
      if (fields.length) {
        const t = el("table", "vars");
        for (const [fid, v] of fields) {
          const info = trace.meta.fields[fid];
          const changed = prev && (isNew || !pmap || !same(pmap.get(fid), v));
          const tr = el("tr");
          const val = el("td", "val" + (changed ? " changed" : ""));
          val.append(renderValue(v, heap));
          tr.append(el("td", "name", info.name), val, el("td", "type", info.type));
          t.append(tr);
        }
        card.append(t);
      }
      if (o[4] != null) card.append(el("div", "objtext", o[4]));
    } else if (kind === "a" || kind === "l") {
      const [, , , n, elems] = o;
      const pel = po && po[2] === kind ? po[4] : null;
      const cells = el("div", "cells");
      elems.forEach((v, i) => {
        const c = el("div", "cell");
        const changed = prev && (isNew || !pel || i >= pel.length || !same(pel[i], v));
        const vv = el("div", "v" + (changed ? " changed" : ""));
        vv.append(renderValue(v, heap));
        c.append(el("div", "idx", String(i)), vv);
        cells.append(c);
      });
      if (n > elems.length) cells.append(el("div", "cell", `… ${n - elems.length} weitere`));
      if (n === 0) cells.append(el("span", "empty", "leer"));
      card.append(cells);
    } else if (kind === "m") {
      const [, , , n, entries] = o;
      const pent = po && po[2] === "m" ? new Map(po[4].map(([k, v]) => [JSON.stringify(k), v])) : null;
      const t = el("table", "vars");
      for (const [k, v] of entries) {
        const tr = el("tr");
        const key = el("td", "name");
        key.append(renderValue(k, heap));
        const changed = prev && (isNew || !pent || !pent.has(JSON.stringify(k)) || !same(pent.get(JSON.stringify(k)), v));
        const val = el("td", "val" + (changed ? " changed" : ""));
        val.append(renderValue(v, heap));
        tr.append(key, el("td", "type", "→"), val);
        t.append(tr);
      }
      if (n > entries.length) { const tr = el("tr"); tr.append(el("td", "empty", `… ${n - entries.length} weitere`)); t.append(tr); }
      if (n === 0) card.append(el("div", "empty", "leer"));
      else card.append(t);
    } else {
      const changed = prev && (isNew || !po || po[3] !== o[3]);
      card.append(el("div", "objtext" + (changed ? " changed" : ""), o[3]));
    }
    box.append(card);
  }
}

// --- Konsole ---

function renderConsole(step) {
  const con = $("console");
  con.replaceChildren();
  const upto = step.o;
  for (const r of trace.runs) {
    if (r.from >= upto) break;
    const t = r.t.slice(0, upto - r.from);
    con.append(r.s === "err" ? el("span", "err", t) : document.createTextNode(t));
  }
  if (step.endStep) {
    const e = trace.end;
    if (e.end === "exception") con.append(el("span", "err", `Exception in thread "main" ${e.msg}\n`));
    else if (e.end === "crash") con.append(el("span", "err", (e.msg || "Abbruch") + "\n"));
    con.append(el("span", "info", e.end === "ok" ? "[Programm beendet]" : "[Programm abgebrochen]"));
  }
  con.scrollTop = con.scrollHeight;
}
