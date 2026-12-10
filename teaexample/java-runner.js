// Dünne Schicht über den beiden Workern: compile(source) und run(wasm).
const COMPILE_TIMEOUT_MS = 60_000; // der erste Start lädt ~7 MB nach
const RUN_TIMEOUT_MS = 5_000;

export class JavaRunner {
  #worker = null;
  #ready = null;
  #pending = new Map();
  #seq = 0;
  #queue = Promise.resolve();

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

  /** Quelltext -> { ok, diagnostics, wasm } (Aufrufe werden nacheinander abgearbeitet). */
  compile(source) {
    const job = this.#queue.then(() => this.#compile(source));
    this.#queue = job.catch(() => {});
    return job;
  }

  async #compile(source) {
    await this.init();
    const id = ++this.#seq;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        this.#worker.terminate();       // hängender Compiler -> neu starten
        this.#worker = null;
        this.#ready = null;
        resolve({ ok: false, diagnostics: [{ severity: "error", line: 0,
          message: "Zeitlimit beim Kompilieren überschritten." }] });
      }, COMPILE_TIMEOUT_MS);
      this.#pending.set(id, m => { clearTimeout(timer); resolve(m); });
      this.#worker.postMessage({ id, source });
    });
  }

  /** WebAssembly-Modul ausführen -> { status: "ok"|"error"|"timeout", lines, message? } */
  run(wasm) {
    return new Promise(resolve => {
      const w = new Worker(new URL("./run-worker.js", import.meta.url), { type: "module" });
      const done = res => { clearTimeout(timer); w.terminate(); resolve(res); };
      const timer = setTimeout(() => done({ status: "timeout", lines: [],
        message: `Zeitlimit von ${RUN_TIMEOUT_MS / 1000} s überschritten (Endlosschleife?).` }), RUN_TIMEOUT_MS);
      w.onmessage = ev => done(ev.data);
      w.onerror = e => done({ status: "error", lines: [], message: e.message || "Ausführungsfehler" });
      w.postMessage({ wasm });
    });
  }
}
