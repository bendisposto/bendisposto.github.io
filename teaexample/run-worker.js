// Führt ein von compile-worker.js erzeugtes WebAssembly-Modul aus und sammelt
// stdout/stderr. Läuft in einem eigenen Worker, damit Endlosschleifen den
// Haupt-Thread nicht blockieren (der Haupt-Thread beendet den Worker per Timeout).
import { load } from "./teavm/compiler.wasm-runtime.js";

const MAX_CHARS = 100_000;

self.onmessage = async ev => {
  const lines = [];
  let total = 0;
  const bufs = { out: "", err: "" };

  const putchar = stream => ch => {
    if (++total > MAX_CHARS) throw new Error("Ausgabelimit überschritten");
    if (ch === 10) {
      lines.push({ s: stream, t: bufs[stream] });
      bufs[stream] = "";
    } else {
      bufs[stream] += String.fromCharCode(ch);
    }
  };
  const flush = () => {
    for (const s of ["out", "err"]) {
      if (bufs[s] !== "") { lines.push({ s, t: bufs[s] }); bufs[s] = ""; }
    }
  };

  try {
    const mod = await load(ev.data.wasm, {
      installImports(o) {
        o.teavmConsole.putcharStdout = putchar("out");
        o.teavmConsole.putcharStderr = putchar("err");
      },
    });
    await mod.exports.main([]);
    flush();
    self.postMessage({ status: "ok", lines });
  } catch (e) {
    flush();
    self.postMessage({ status: "error", lines, message: String(e && e.message || e) });
  }
};
