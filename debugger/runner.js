// Verbindet Compile- und Run-Worker: debug(source) -> { ok, diagnostics } oder { ok, trace }.
const COMPILE_TIMEOUT_MS = 90_000; // der erste Start lädt ~7 MB nach
const RUN_TIMEOUT_MS = 10_000;

export class DebugRunner {
  #worker = null;
  #ready = null;
  #pending = new Map();
  #seq = 0;

  /** Startet den Compiler-Worker; resolved, sobald der Compiler geladen ist. */
  init() {
    if (this.#ready) return this.#ready;
    this.#ready = new Promise((resolve, reject) => {
      const w = new Worker(new URL("./compile-worker.js", import.meta.url), { type: "module" });
      this.#worker = w;
      w.onmessage = ev => {
        const m = ev.data;
        if (m.type === "ready") resolve();
        else if (m.type === "init-error") reject(new Error(m.message));
        else if (m.type === "result") {
          const p = this.#pending.get(m.id);
          if (p) { this.#pending.delete(m.id); p(m); }
        }
      };
      w.onerror = e => reject(new Error(e.message || "Compiler-Worker konnte nicht starten"));
    });
    return this.#ready;
  }

  async compile(source) {
    await this.init();
    const id = ++this.#seq;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        this.#worker.terminate();
        this.#worker = null;
        this.#ready = null;
        resolve({ ok: false, diagnostics: [{ severity: "error", line: 0, message: "Zeitlimit beim Kompilieren überschritten." }] });
      }, COMPILE_TIMEOUT_MS);
      this.#pending.set(id, m => { clearTimeout(timer); resolve(m); });
      this.#worker.postMessage({ id, source });
    });
  }

  /**
   * Führt das instrumentierte Programm aus und sammelt die Schritte.
   * Ergebnis: { steps, output: [{s,t}], end: { end: "ok"|"exception"|"limit"|"timeout"|"crash", msg? } }
   */
  run(wasm, maxSteps) {
    return new Promise(resolve => {
      const steps = [], output = [];
      let end = null;
      const w = new Worker(new URL("./run-worker.js", import.meta.url), { type: "module" });
      const finish = () => { clearTimeout(timer); w.terminate(); resolve({ steps, output, end: end ?? { end: "ok" } }); };
      const timer = setTimeout(() => {
        end = { end: "timeout", msg: `Zeitlimit von ${RUN_TIMEOUT_MS / 1000} s überschritten (Endlosschleife?).` };
        finish();
      }, RUN_TIMEOUT_MS);
      w.onmessage = ev => {
        const m = ev.data;
        if (m.type === "steps") {
          for (const s of m.steps) steps.push(s);
          for (const o of m.output) output.push(o);
        } else if (m.type === "end") {
          if (!end) end = m;
        } else if (m.type === "done") finish();
      };
      w.onerror = e => { end = { end: "crash", msg: e.message || "Ausführungsfehler" }; finish(); };
      w.postMessage({ wasm, maxSteps });
    });
  }
}
