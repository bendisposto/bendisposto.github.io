import { JavaRunner } from "./java-runner.js";

const runner = new JavaRunner();
const statusEl = document.getElementById("status");
const progressEl = document.getElementById("progress");
const quizEl = document.getElementById("quiz");

// ---------- kleine Helfer ----------
const STORE = "java-quiz-solved-v1";
function loadSolved() {
  try { return new Set(JSON.parse(localStorage.getItem(STORE) || "[]")); } catch { return new Set(); }
}
function saveSolved(set) {
  try { localStorage.setItem(STORE, JSON.stringify([...set])); } catch { /* Storage nicht verfügbar */ }
}

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") el.className = v; else if (k in el) el[k] = v; else el.setAttribute(k, v);
  }
  el.append(...children);
  return el;
}

// Fragetext: Absätze durch Leerzeile, `code` wird als <code> gesetzt (nur textContent -> kein HTML-Injection-Risiko)
function richText(text) {
  const frag = document.createDocumentFragment();
  for (const para of text.split(/\n{2,}/)) {
    const p = h("p");
    for (const part of para.split(/(`[^`]+`)/)) {
      if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) p.append(h("code", {}, part.slice(1, -1)));
      else p.append(part);
    }
    frag.append(p);
  }
  return frag;
}

const norm = s => s.replace(/\r\n?/g, "\n").split("\n").map(l => l.replace(/\s+$/, "")).join("\n").trim();
const stdoutOf = lines => lines.filter(l => l.s === "out").map(l => l.t).join("\n");

// Tab-Taste im Editor = 4 Leerzeichen
function enableTab(ta) {
  ta.addEventListener("keydown", e => {
    if (e.key !== "Tab" || e.shiftKey) return;
    e.preventDefault();
    ta.setRangeText("    ", ta.selectionStart, ta.selectionEnd, "end");
  });
}

// ---------- Ausführen ----------
async function execute(code) {
  const c = await runner.compile(code);
  if (!c.ok) return { phase: "compile", diagnostics: c.diagnostics };
  const r = await runner.run(c.wasm);
  return { phase: "run", ...r };
}

function renderOutput(target, res) {
  target.replaceChildren();
  if (res.phase === "compile") {
    for (const d of res.diagnostics.filter(d => d.severity === "error")) {
      target.append(h("span", { class: "err" }, (d.line > 0 ? `Zeile ${d.line}: ` : "") + d.message + "\n"));
    }
    return;
  }
  for (const l of res.lines) target.append(h("span", { class: l.s === "err" ? "err" : "" }, l.t + "\n"));
  if (res.message) target.append(h("span", { class: "err" }, `[${res.message}]\n`));
}

// ---------- Fragekarte ----------
function renderQuestion(q, solved, updateProgress) {
  const isPredict = q.type === "predict";
  const card = h("section", { class: "card", id: q.id });
  const title = h("h2", {}, q.title);
  const mark = () => {
    card.classList.add("solved");
    if (!title.querySelector(".tick")) title.append(h("span", { class: "tick", title: "gelöst" }, "✓"));
  };
  if (solved.has(q.id)) mark();
  card.append(title, richText(q.prompt));

  const editor = h("textarea", { class: "editor", spellcheck: false, readOnly: isPredict,
                                 rows: Math.min(24, q.code.split("\n").length + 1), value: q.code });
  editor.setAttribute("aria-label", "Java-Code");
  enableTab(editor);
  card.append(editor);

  let guess = null;
  if (isPredict) {
    guess = h("textarea", { rows: 3, spellcheck: false, placeholder: "z. B. zeilenweise die erwartete Ausgabe" });
    guess.setAttribute("aria-label", "Deine Vorhersage");
    card.append(h("label", {}, "Was gibt das Programm aus?"), guess);
  }

  const out = h("pre", { class: "out", "aria-live": "polite" });
  const result = h("div", { class: "result" });
  const runBtn = h("button", { class: "secondary", disabled: true }, isPredict ? "Nur ausführen" : "Ausführen");
  const checkBtn = h("button", { disabled: true }, isPredict ? "Antwort prüfen" : "Prüfen");
  const resetBtn = h("button", { class: "secondary" }, "Zurücksetzen");
  card.append(h("div", { class: "row" }, ...(isPredict ? [checkBtn, runBtn] : [runBtn, checkBtn]), resetBtn), out, result);

  card.addEventListener("teavm-ready", () => { runBtn.disabled = false; checkBtn.disabled = false; });
  if (runner.ready) { runBtn.disabled = false; checkBtn.disabled = false; }

  const busy = on => { runBtn.disabled = checkBtn.disabled = on; };

  runBtn.onclick = async () => {
    busy(true); result.replaceChildren(); out.textContent = "läuft …";
    try { renderOutput(out, await execute(editor.value)); } finally { busy(false); }
  };

  checkBtn.onclick = async () => {
    busy(true); result.replaceChildren(); out.textContent = "läuft …";
    try {
      const res = await execute(editor.value);
      renderOutput(out, res);
      if (res.phase === "compile") { result.append(h("p", { class: "verdict bad" }, "Der Code lässt sich nicht kompilieren.")); return; }
      if (res.status !== "ok") { result.append(h("p", { class: "verdict bad" }, "Das Programm ist nicht sauber durchgelaufen.")); return; }

      const actual = norm(stdoutOf(res.lines));
      const expected = norm(q.expected ?? actual);
      const given = norm(isPredict ? guess.value : actual);
      const correct = given === expected;

      result.append(h("p", { class: "verdict " + (correct ? "ok" : "bad") }, correct ? "Richtig!" : "Leider nicht."));
      if (!correct) {
        result.append(h("div", { class: "cols" },
          h("div", {}, h("h3", {}, isPredict ? "Deine Vorhersage" : "Erhalten"), h("pre", { class: "out" }, isPredict ? given : actual)),
          h("div", {}, h("h3", {}, isPredict ? "Tatsächliche Ausgabe" : "Erwartet"), h("pre", { class: "out" }, expected))));
      }
      if (q.explanation && (correct || isPredict)) result.append(richText(q.explanation));
      if (correct) { solved.add(q.id); saveSolved(solved); mark(); updateProgress(); }
    } finally { busy(false); }
  };

  resetBtn.onclick = () => { editor.value = q.code; if (guess) guess.value = ""; out.replaceChildren(); result.replaceChildren(); };
  return card;
}

// ---------- Start ----------
async function main() {
  let questions;
  try {
    questions = await (await fetch("questions.json")).json();
  } catch (e) {
    statusEl.textContent = "questions.json konnte nicht geladen werden: " + e.message;
    return;
  }
  const solved = loadSolved();
  const updateProgress = () => {
    progressEl.textContent = `${questions.filter(q => solved.has(q.id)).length} von ${questions.length} gelöst`;
  };
  updateProgress();
  const cards = questions.map(q => renderQuestion(q, solved, updateProgress));
  quizEl.append(...cards);

  try {
    await runner.init();
    runner.ready = true;
    statusEl.textContent = "Bereit – Java wird in deinem Browser kompiliert und ausgeführt.";
    for (const c of cards) c.dispatchEvent(new Event("teavm-ready"));
  } catch (e) {
    statusEl.textContent = "Compiler konnte nicht geladen werden (" + e.message + "). " +
      "Benötigt einen aktuellen Browser mit WebAssembly GC (Chrome/Edge ≥ 119, Firefox ≥ 120, Safari ≥ 18.2).";
  }
}
main();
