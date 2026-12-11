// Module-Worker: führt das instrumentierte Programm aus. __Tracer meldet jeden Schritt als JSON
// über globalThis.__dbgEvent; die Schritte gehen paketweise an den Haupt-Thread, damit bei einem
// Abbruch (Zeitlimit) das bisher Aufgezeichnete erhalten bleibt.
import { load } from "./teavm/compiler.wasm-runtime.js";

const MAX_OUTPUT = 200_000;

self.onmessage = async ev => {
  const { wasm, maxSteps } = ev.data;
  let output = [];          // [{ s: "out"|"err", t }]
  let outLen = 0;
  let batch = [];
  let lastFlush = Date.now();

  const flush = () => {
    if (batch.length || output.length) {
      self.postMessage({ type: "steps", steps: batch, output });
      batch = []; output = [];
    }
    lastFlush = Date.now();
  };
  const putchar = s => ch => {
    if (outLen >= MAX_OUTPUT) return;
    outLen++;
    const c = String.fromCharCode(ch);
    const last = output[output.length - 1];
    if (last && last.s === s) last.t += c; else output.push({ s, t: c });
  };

  globalThis.__dbgMaxSteps = maxSteps;
  globalThis.__dbgEvent = json => {
    const e = JSON.parse(json);
    if (e.end) { flush(); self.postMessage({ type: "end", ...e }); return; }
    e.o = outLen;
    batch.push(e);
    if (batch.length >= 200 || Date.now() - lastFlush > 100) flush();
  };

  try {
    const mod = await load(wasm, {
      installImports(o) {
        o.teavmConsole.putcharStdout = putchar("out");
        o.teavmConsole.putcharStderr = putchar("err");
      },
    });
    await mod.exports.main([]);
    flush();
    self.postMessage({ type: "done" });
  } catch (e) {
    flush();
    const msg = String(e && e.message || e);
    self.postMessage({ type: "end", end: "crash", msg: /call stack/i.test(msg)
      ? "StackOverflowError (zu tiefe Rekursion)" : msg });
    self.postMessage({ type: "done" });
  }
};
