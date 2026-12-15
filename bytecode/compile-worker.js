// Module-Worker: Java-Quelltext -> javac (OpenJDK 25u, mit -g, als WebAssembly) -> Klassendateien.
// TeaVM wird hier nicht gebraucht: Den Bytecode führt unsere eigene JVM (jvm.js) aus.
import { load } from "./teavm/compiler.wasm-runtime.js";

const base = new URL("./teavm/", import.meta.url);
let compiler = null;
let diagnostics = [];

async function init() {
  const teavm = await load(new URL("compiler.wasm", base).href);
  compiler = teavm.exports.createCompiler();
  const r = await fetch(new URL("compile-classlib-teavm.bin", base));
  if (!r.ok) throw new Error(`compile-classlib-teavm.bin nicht gefunden (HTTP ${r.status})`);
  compiler.setSdk(new Int8Array(await r.arrayBuffer()));
  compiler.onDiagnostic(d => diagnostics.push({
    severity: String(d.severity),
    line: d.lineNumber,
    message: String(d.message),
  }));
}

// javac verlangt, dass eine public-Klasse in "<Klasse>.java" liegt.
function fileNameFor(source) {
  const m = source.match(/\bpublic\s+(?:(?:final|abstract|sealed|non-sealed|strictfp)\s+)*(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/);
  return (m ? m[1] : "Main") + ".java";
}

const ready = init().then(
  () => self.postMessage({ type: "ready" }),
  e => self.postMessage({ type: "init-error", message: String(e && e.message || e) }),
);

self.onmessage = async ev => {
  const { id, source } = ev.data;
  await ready;
  if (!compiler) return;
  diagnostics = [];
  try {
    compiler.clearSourceFiles();
    compiler.clearOutputFiles();
    compiler.addSourceFile(fileNameFor(source), source);
    if (!compiler.compile()) {
      self.postMessage({ type: "result", id, ok: false, diagnostics });
      return;
    }
    const classes = [];
    for (const name of Array.from(compiler.listOutputFiles(), String)) {
      const d = compiler.getOutputFile(name);
      classes.push(new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice());
    }
    self.postMessage({ type: "result", id, ok: true, diagnostics, classes }, classes.map(c => c.buffer));
  } catch (e) {
    self.postMessage({ type: "result", id, ok: false, diagnostics: [{ severity: "error", line: 0, message: String(e && e.message || e) }] });
  }
};
