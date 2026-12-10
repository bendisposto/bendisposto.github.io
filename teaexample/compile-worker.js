// Läuft als Module-Worker: lädt den javac+TeaVM-Compiler (WebAssembly) und
// übersetzt Java-Quelltext in ein WebAssembly-Modul, das run-worker.js ausführt.
import { load } from "./teavm/compiler.wasm-runtime.js";

const base = new URL("./teavm/", import.meta.url);
let compiler = null;
let diagnostics = []; // wird pro Übersetzung ersetzt; der Listener schreibt immer in den aktuellen Stand

async function init() {
  const teavm = await load(new URL("compiler.wasm", base).href);
  compiler = teavm.exports.createCompiler();
  const [sdk, classlib] = await Promise.all([
    fetch(new URL("compile-classlib-teavm.bin", base)).then(r => r.arrayBuffer()),
    fetch(new URL("runtime-classlib-teavm.bin", base)).then(r => r.arrayBuffer()),
  ]);
  compiler.setSdk(new Int8Array(sdk));
  compiler.setTeaVMClasslib(new Int8Array(classlib));
  // Hinweis: Im ausgelieferten compiler.wasm hat die Registrierung kein destroy(),
  // daher wird der Listener einmalig registriert und nie entfernt.
  compiler.onDiagnostic(d => diagnostics.push({
    type: String(d.type),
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

async function compile(source) {
  diagnostics = [];
  const fileName = fileNameFor(source);
  compiler.clearSourceFiles();
  compiler.clearOutputFiles();
  compiler.addSourceFile(fileName, source);
  if (!compiler.compile()) return { ok: false, diagnostics };

  const mains = Array.from(compiler.detectMainClasses(), String);
  if (mains.length === 0) {
    diagnostics.push({ type: "javac", severity: "error", line: 0,
      message: "Keine main-Methode gefunden (erwartet: public static void main(String[] args))." });
    return { ok: false, diagnostics };
  }
  const mainClass = mains.includes("Main") ? "Main" : mains[0];

  const ok = await compiler.generateWebAssembly({ outputName: "app", mainClass });
  if (!ok) return { ok: false, diagnostics };
  const out = compiler.getWebAssemblyOutputFile("app.wasm");
  return { ok: true, diagnostics, wasm: new Int8Array(out) };
}

const ready = init().then(
  () => self.postMessage({ type: "ready" }),
  e => self.postMessage({ type: "init-error", message: String(e && e.message || e) }),
);

self.onmessage = async ev => {
  const { id, source } = ev.data;
  await ready;
  if (!compiler) return;
  try {
    const res = await compile(source);
    self.postMessage({ type: "result", id, ...res }, res.wasm ? [res.wasm.buffer] : []);
  } catch (e) {
    self.postMessage({ type: "result", id, ok: false, diagnostics: [
      { type: "internal", severity: "error", line: 0, message: String(e && e.message || e) },
    ] });
  }
};
