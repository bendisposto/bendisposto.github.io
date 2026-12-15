// Oberfläche des Bytecode-Debuggers.
// Ablauf: javac (Worker, WebAssembly) -> Klassendateien -> parseClass -> eigene JVM (jvm.js), Schritt für Schritt.
// "Zurück" funktioniert durch erneutes Ausführen bis Schritt n-1: Die VM ist vollständig deterministisch.
import { EXAMPLES } from "./examples.js";
import { parseClass } from "./classfile.js";
import { VM } from "./jvm.js";
import { disassemble, explain } from "./disasm.js";

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const src = $("src"), gutter = $("gutter"), statusEl = $("status");
const ui = {
  parsed: null,     // geparste Klassendateien des laufenden Programms
  vm: null,         // VM im aktuell angezeigten Zustand
  total: 0,         // Anzahl Schritte des ganzen Laufs
  lines: [],        // Quelltextzeilen
  lineBps: new Set(),
  insBps: new Set(),
  selFrame: null,   // ausgewählter Frame (Index) oder null = oberster
  prev: null,       // Werte der letzten Anzeige (für Gelb-Markierung)
  disasm: new Map(),
};

// ---------------------------------------------------------------- Editor

const STORAGE = "bytecode-debugger-source";
src.value = localStorage.getItem(STORAGE) || EXAMPLES[1].code;
for (const [i, ex] of EXAMPLES.entries()) $("examples").append(new Option(ex.title, String(i)));
$("examples").onchange = e => {
  if (e.target.value === "") return;
  if (!$("editor").hidden || confirm("Beispiel laden?")) { leaveDebug(); src.value = EXAMPLES[+e.target.value].code; updateGutter(); }
  e.target.value = "";
};

function updateGutter(errLines = new Set()) {
  const n = src.value.split("\n").length;
  gutter.replaceChildren(...Array.from({ length: n }, (_, i) => {
    const d = el("div", errLines.has(i + 1) ? "err" : "", String(i + 1));
    return d;
  }));
  gutter.scrollTop = src.scrollTop;
}
src.addEventListener("input", () => { updateGutter(); localStorage.setItem(STORAGE, src.value); });
src.addEventListener("scroll", () => { gutter.scrollTop = src.scrollTop; });
src.addEventListener("keydown", e => {
  if (e.key === "Tab") {
    e.preventDefault();
    const s = src.selectionStart;
    src.setRangeText("    ", s, src.selectionEnd, "end");
    updateGutter();
  }
});
updateGutter();

// ---------------------------------------------------------------- Compiler

const worker = new Worker(new URL("./compile-worker.js", import.meta.url), { type: "module" });
let compileId = 0;
const pending = new Map();
worker.onmessage = ({ data }) => {
  if (data.type === "ready") { setStatus("Compiler bereit"); $("start").disabled = false; }
  else if (data.type === "init-error") setStatus("Compiler konnte nicht geladen werden: " + data.message, true);
  else if (data.type === "result") { pending.get(data.id)?.(data); pending.delete(data.id); }
};
const compile = source => new Promise(res => { const id = ++compileId; pending.set(id, res); worker.postMessage({ id, source }); });

function setStatus(text, error = false) { statusEl.textContent = text; statusEl.classList.toggle("error", error); }

// ---------------------------------------------------------------- Starten / Beenden

$("start").onclick = startDebug;
$("edit").onclick = leaveDebug;

async function startDebug() {
  $("start").disabled = true;
  setStatus("Übersetze mit javac …");
  const consoleEl = $("console");
  consoleEl.replaceChildren();
  const res = await compile(src.value);
  $("start").disabled = false;
  const errors = res.diagnostics.filter(d => d.severity === "ERROR" || d.severity === "error");
  if (!res.ok) {
    setStatus("Übersetzungsfehler", true);
    for (const d of errors.length ? errors : res.diagnostics) {
      const line = el("div", "diag", (d.line > 0 ? `Zeile ${d.line}: ` : "") + d.message);
      line.onclick = () => gotoSourceLine(d.line);
      consoleEl.append(line);
    }
    updateGutter(new Set(errors.map(d => d.line)));
    return;
  }
  updateGutter();
  try {
    ui.parsed = res.classes.map(b => parseClass(b));
    // Einmal ganz durchlaufen lassen, um die Gesamtzahl der Schritte zu kennen.
    const probe = newVM();
    while (probe.step()) { /* läuft bis zum Ende oder Limit */ }
    ui.total = probe.steps;
  } catch (e) {
    setStatus("Start fehlgeschlagen", true);
    consoleEl.append(el("div", "err", String(e.message || e)));
    return;
  }
  ui.lines = src.value.split("\n");
  ui.vm = newVM();
  ui.prev = null;
  ui.selFrame = null;
  ui.disasm.clear();
  $("slider").max = String(ui.total);
  $("editor").hidden = true;
  $("codeview").hidden = false;
  $("start").hidden = true;
  $("edit").hidden = false;
  $("controls").hidden = false;
  $("timeline").hidden = false;
  renderCode();
  setStatus(`Übersetzt: ${ui.parsed.map(c => c.name.replace(/\//g, ".") + ".class").join(", ")}`);
  render();
}

function newVM() {
  const vm = new VM(ui.parsed);
  try { vm.start(); } catch (e) { vm.state = "error"; vm.message = e.message; }
  return vm;
}

function leaveDebug() {
  ui.vm = null;
  $("editor").hidden = false;
  $("codeview").hidden = true;
  $("start").hidden = false;
  $("edit").hidden = true;
  $("controls").hidden = true;
  $("timeline").hidden = true;
  $("bytecode").replaceChildren();
  for (const id of ["frames", "stack", "locals", "statics", "heap"]) $(id).replaceChildren();
  $("explain").className = "explain";
  $("explain").textContent = "Programm eingeben und Debuggen drücken.";
  $("bc-title").textContent = "Bytecode";
  src.focus();
}

function gotoSourceLine(line) {
  if (!(line > 0)) return;
  const lines = src.value.split("\n");
  const pos = lines.slice(0, line - 1).reduce((a, l) => a + l.length + 1, 0);
  src.focus();
  src.setSelectionRange(pos, pos + (lines[line - 1]?.length ?? 0));
}

// ---------------------------------------------------------------- Navigation

/** Zu Schritt n springen (rückwärts: neu starten und vorspulen). */
function goto(n) {
  n = Math.max(0, Math.min(ui.total, n));
  if (n < ui.vm.steps) ui.vm = newVM();
  while (ui.vm.steps < n && ui.vm.step()) { /* vorspulen */ }
  ui.selFrame = null;
  render();
}

/** Vorwärts, bis stop(vm, start) zutrifft (mindestens ein Schritt). */
function runUntil(stop) {
  const vm = ui.vm;
  const start = { depth: vm.frames.length, frame: vm.top, line: vm.top ? vm.lineOf(vm.top.m, vm.top.pc) : 0 };
  while (vm.step()) {
    if (stop(vm, start)) break;
  }
  ui.selFrame = null;
  render();
}

const atLineStart = f => f.m.code.lines.some(e => e.pc === f.pc);
const newLine = (vm, s) => vm.top && atLineStart(vm.top) && (vm.top !== s.frame || vm.lineOf(vm.top.m, vm.top.pc) !== s.line);
const methodKey = m => `${m.cls.name}.${m.name}${m.desc}`;
const atBreakpoint = vm => {
  const f = vm.top;
  if (!f) return false;
  if (ui.insBps.has(`${methodKey(f.m)}@${f.pc}`)) return true;
  return atLineStart(f) && ui.lineBps.has(vm.lineOf(f.m, f.pc));
};

$("instr").onclick = () => goto(ui.vm.steps + 1);
$("back").onclick = () => goto(ui.vm.steps - 1);
$("first").onclick = () => goto(0);
$("last").onclick = () => goto(ui.total);
$("line").onclick = () => runUntil(newLine);
$("over").onclick = () => runUntil((vm, s) => vm.frames.length < s.depth || (vm.frames.length === s.depth && newLine(vm, s)));
$("out").onclick = () => runUntil((vm, s) => vm.frames.length < s.depth);
$("cont").onclick = () => runUntil(vm => atBreakpoint(vm));
$("slider").oninput = e => goto(+e.target.value);

document.addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !$("editor").hidden) { e.preventDefault(); startDebug(); return; }
  if (!ui.vm || e.target === src || e.target.tagName === "SELECT") return;
  const k = e.key, actions = {
    ArrowRight: "instr", ArrowLeft: "back", ArrowDown: "line", F8: e.shiftKey ? "out" : "over",
    F9: "cont", Home: "first", End: "last", Escape: "edit",
  };
  if (actions[k] && !$(actions[k]).disabled) { e.preventDefault(); $(actions[k]).click(); }
});

// ---------------------------------------------------------------- Darstellung

const KW = new Set(("abstract assert boolean break byte case catch char class const continue default do double else enum " +
  "extends final finally float for goto if implements import instanceof int interface long native new package private " +
  "protected public return short static strictfp super switch synchronized this throw throws transient try void volatile " +
  "while var record yield sealed permits true false null").split(" "));

/** Sehr einfache Java-Hervorhebung (nur für die Anzeige, Text immer per textContent). */
function highlight(line, inComment) {
  const out = [];
  let i = 0;
  const push = (cls, t) => { const s = el("span", cls, t); out.push(s); };
  while (i < line.length) {
    if (inComment) {
      const end = line.indexOf("*/", i);
      const j = end < 0 ? line.length : end + 2;
      push("tok-com", line.slice(i, j));
      i = j;
      if (end >= 0) inComment = false;
      continue;
    }
    const rest = line.slice(i);
    let m;
    if (rest.startsWith("//")) { push("tok-com", rest); break; }
    if (rest.startsWith("/*")) { inComment = true; continue; }
    if ((m = rest.match(/^"(?:[^"\\]|\\.)*"?|^'(?:[^'\\]|\\.)*'?/))) { push("tok-str", m[0]); i += m[0].length; continue; }
    if ((m = rest.match(/^\d[\d_]*(\.\d+)?[lLfFdD]?/))) { push("tok-num", m[0]); i += m[0].length; continue; }
    if ((m = rest.match(/^[A-Za-z_$][\w$]*/))) {
      push(KW.has(m[0]) ? "tok-kw" : /^[A-Z]/.test(m[0]) ? "tok-type" : "", m[0]);
      i += m[0].length;
      continue;
    }
    push("", line[i]);
    i++;
  }
  return { nodes: out, inComment };
}

function renderCode() {
  const view = $("codeview");
  view.replaceChildren();
  let inComment = false;
  ui.lines.forEach((text, i) => {
    const no = i + 1;
    const row = el("div", "ln" + (ui.lineBps.has(no) ? " bp" : ""));
    row.dataset.line = String(no);
    const num = el("span", "num", String(no));
    num.title = "Haltepunkt setzen/entfernen";
    num.onclick = () => {
      ui.lineBps.has(no) ? ui.lineBps.delete(no) : ui.lineBps.add(no);
      row.classList.toggle("bp", ui.lineBps.has(no));
    };
    const txt = el("span", "txt");
    const h = highlight(text, inComment);
    inComment = h.inComment;
    txt.append(...h.nodes);
    row.append(num, txt);
    view.append(row);
  });
}

function disasmOf(m) {
  let d = ui.disasm.get(m);
  if (!d) { d = disassemble(m); ui.disasm.set(m, d); }
  return d;
}

/** Wert als DOM (Referenzen klickbar, Strings mit Objekt-Nummer) */
function valueNode(v) {
  if (v.ref && !v.inline) {
    const r = el("span", "ref", v.text);
    r.append(el("span", "rid", "#" + v.ref));
    r.title = "Objekt im Heap zeigen";
    r.onclick = () => showObject(v.ref);
    return r;
  }
  const s = el("span", v.dim ? "dim" : "", v.text);
  if (v.ref) s.append(el("span", "rid", "#" + v.ref));
  return s;
}
const valueKey = v => v.text + (v.ref ? "#" + v.ref : "");

function showObject(id) {
  const o = document.querySelector(`.obj[data-id="${id}"]`);
  if (!o) return;
  document.querySelectorAll(".obj.hl").forEach(x => x.classList.remove("hl"));
  o.classList.add("hl");
  o.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function render() {
  const vm = ui.vm;
  const snap = vm.snapshot();
  const seen = new Map(); // Schlüssel -> Text, für die Gelb-Markierung im nächsten Schritt
  const mark = (node, key, text) => {
    seen.set(key, text);
    if (ui.prev && ui.prev.get(key) !== text) node.classList.add("changed");
  };

  // Schritt-Anzeige
  $("slider").value = String(vm.steps);
  $("stepinfo").textContent = `Schritt ${vm.steps} von ${ui.total}`;
  const running = vm.state === "running";
  for (const id of ["instr", "line", "over", "out", "cont", "last"]) $(id).disabled = !running;
  for (const id of ["back", "first"]) $(id).disabled = vm.steps === 0;

  const frames = snap.frames;
  const topIdx = frames.length - 1;
  const sel = ui.selFrame !== null && ui.selFrame <= topIdx ? ui.selFrame : topIdx;
  const fr = frames[sel];

  // Quelltext: aktuelle Zeile und Zeilen der Aufrufer
  document.querySelectorAll(".ln.current, .ln.caller").forEach(r => r.classList.remove("current", "caller"));
  frames.forEach((f, i) => {
    const row = document.querySelector(`.ln[data-line="${f.line}"]`);
    if (row) row.classList.add(i === sel ? "current" : "caller");
  });
  document.querySelector(".ln.current")?.scrollIntoView({ block: "nearest" });

  // Erklärung
  const ex = $("explain");
  ex.replaceChildren();
  ex.className = "explain";
  let currentIns = null;
  if (fr) currentIns = disasmOf(fr.m).find(x => x.pc === fr.pc);
  if (running && fr && sel === topIdx && currentIns) {
    ex.append(el("span", "what", `Nächster Befehl: ${currentIns.pc}: ${currentIns.name} ${currentIns.args}`),
      el("span", "", explain(fr.m, currentIns, fr.stack)));
  } else if (running && fr) {
    ex.append(el("span", "what", `${fr.label} wartet`),
      el("span", "", `Diese Methode wartet bei Befehl ${fr.pc} darauf, dass der aufgerufene Methoden-Frame zurückkehrt.`));
  } else if (vm.state === "done" || vm.state === "exit") {
    ex.className = "explain end";
    ex.textContent = "Programm beendet. Mit ← Zurück oder dem Schieberegler lässt sich jeder Schritt erneut ansehen.";
  } else {
    ex.className = "explain error";
    ex.textContent = vm.state === "exception" ? `Nicht abgefangene Ausnahme: ${vm.message}` : vm.message || "Abbruch";
  }

  // Bytecode der Methode des ausgewählten Frames
  const bc = $("bytecode");
  bc.replaceChildren();
  if (fr) {
    $("bc-title").textContent = "Bytecode: " + fr.label;
    let lastLine = -1;
    const mk = methodKey(fr.m);
    for (const ins of disasmOf(fr.m)) {
      const line = vm.lineOf(fr.m, ins.pc);
      if (line !== lastLine) {
        lastLine = line;
        const h = el("div", "bc-line" + (line === fr.line ? " current" : ""), line ? `Zeile ${line}: ${(ui.lines[line - 1] ?? "").trim()}` : "");
        bc.append(h);
      }
      const key = `${mk}@${ins.pc}`;
      let cls = "ins";
      if (ins.pc === fr.pc && (running || vm.state === "exception")) cls += sel === topIdx ? " current" : " waiting";
      if (ui.insBps.has(key)) cls += " bp";
      if (currentIns && currentIns.target === ins.pc && running && sel === topIdx) cls += " target";
      const row = el("div", cls);
      const pc = el("span", "pc", String(ins.pc));
      pc.title = "Haltepunkt auf diesen Befehl setzen/entfernen";
      pc.onclick = () => { ui.insBps.has(key) ? ui.insBps.delete(key) : ui.insBps.add(key); row.classList.toggle("bp"); };
      row.append(pc, el("span", "op", ins.name), el("span", "args", ins.args), el("span", "cmt", ins.comment));
      bc.append(row);
    }
    bc.querySelector(".ins.current, .ins.waiting")?.scrollIntoView({ block: "nearest" });
  } else $("bc-title").textContent = "Bytecode";

  // Aufrufstapel (oben = aktuell)
  const list = el("div", "frames-list");
  for (let i = topIdx; i >= 0; i--) {
    const f = frames[i];
    const d = el("div", "fr" + (i === topIdx ? " top" : "") + (i === sel ? " sel" : ""));
    d.append(el("span", "", f.label), el("span", "where", `Zeile ${f.line} · pc ${f.pc}`));
    d.onclick = () => { ui.selFrame = i; render(); };
    list.append(d);
  }
  if (!frames.length) list.append(el("div", "dim", "(leer)"));
  $("frames").replaceChildren(list);

  // Operandenstapel (oben = zuletzt abgelegt)
  const st = $("stack");
  st.replaceChildren();
  if (fr && fr.stack.length) {
    for (let i = fr.stack.length - 1; i >= 0; i--) {
      const e = fr.stack[i];
      const d = el("div", "slot" + (i === fr.stack.length - 1 ? " top-entry" : ""));
      d.append(el("span", "k", e.kind + (e.uninit ? " (noch nicht initialisiert)" : "")), valueNode(e.value));
      mark(d, `s${sel}:${i}`, valueKey(e.value));
      st.append(d);
    }
  } else st.append(el("div", "empty", "leer"));

  // Lokale Variablen
  const tbl = el("table", "vars");
  if (fr) for (const l of fr.locals) {
    const tr = el("tr");
    const val = el("td", "val");
    val.append(valueNode(l.value));
    tr.append(el("td", "slotno", String(l.slot)), el("td", "name", l.name ?? ""), el("td", "type", l.type), val);
    mark(val, `l${sel}:${l.slot}`, valueKey(l.value));
    tbl.append(tr);
  }
  $("locals").replaceChildren(fr && fr.locals.length ? tbl : el("div", "dim", "keine"));

  // Statische Felder
  const stt = el("table", "vars");
  for (const s of snap.statics) {
    const tr = el("tr");
    const val = el("td", "val");
    val.append(valueNode(s.value));
    tr.append(el("td", "name", `${s.owner}.${s.name}`), el("td", "type", s.type), val);
    mark(val, `st:${s.owner}.${s.name}`, valueKey(s.value));
    stt.append(tr);
  }
  $("statics-wrap").hidden = !snap.statics.length;
  $("statics").replaceChildren(stt);

  // Heap: alle Objekte, die von Variablen, Stapel und statischen Feldern aus erreichbar sind
  const heap = $("heap");
  heap.replaceChildren();
  for (const o of snap.heap) {
    const box = el("div", "obj");
    box.dataset.id = String(o.id);
    const head = el("div", "obj-head");
    head.append(el("span", "", o.title), el("span", "id", "#" + o.id));
    if (o.uninit) head.append(el("span", "uninit", "Konstruktor läuft noch"));
    box.append(head);
    if (o.kind === "array") {
      const cells = el("div", "cells");
      o.elems.forEach((v, i) => {
        const c = el("div", "cell");
        const vv = el("div", "v");
        vv.append(valueNode(v));
        c.append(el("div", "idx", String(i)), vv);
        mark(c, `h${o.id}[${i}]`, valueKey(v));
        cells.append(c);
      });
      if (o.length > o.elems.length) cells.append(el("span", "dim", ` … (${o.length} Elemente)`));
      if (!o.length) cells.append(el("span", "dim", "(leer)"));
      box.append(cells);
    }
    if (o.text !== undefined) {
      const t = el("div", "objtext", o.text);
      mark(t, `h${o.id}:text`, o.text);
      box.append(t);
    }
    if (o.fields && o.fields.length) {
      const t = el("table", "vars");
      for (const f of o.fields) {
        const tr = el("tr");
        const val = el("td", "val");
        val.append(valueNode(f.value));
        tr.append(el("td", "name", f.name), el("td", "type", f.type), val);
        mark(val, `h${o.id}.${f.owner}.${f.name}`, valueKey(f.value));
        t.append(tr);
      }
      box.append(t);
    }
    heap.append(box);
  }
  $("heap-wrap").hidden = !snap.heap.length;

  // Konsole
  const consoleEl = $("console");
  consoleEl.replaceChildren(...snap.output.map(o => el("span", o.s === "err" ? "err" : "", o.t)));
  if (vm.state === "limit" || vm.state === "error") consoleEl.append(el("div", "info", vm.message));
  consoleEl.scrollTop = consoleEl.scrollHeight;

  ui.prev = seen;
}
