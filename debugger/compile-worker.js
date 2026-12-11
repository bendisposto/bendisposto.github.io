// Module-Worker: Java-Quelltext -> javac (mit -g) -> Instrumentierung -> TeaVM -> WebAssembly.
import { load } from "./teavm/compiler.wasm-runtime.js";
import { instrument } from "./instrument.js";

const base = new URL("./teavm/", import.meta.url);
let compiler = null;
let tracerSource = null;
let diagnostics = [];

async function init() {
  const teavm = await load(new URL("compiler.wasm", base).href);
  compiler = teavm.exports.createCompiler();
  // Ohne Statusprüfung würde z. B. eine 404-Seite als Java-Quelltext übersetzt.
  const get = async url => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url.pathname} nicht gefunden (HTTP ${r.status})`);
    return r;
  };
  const [sdk, classlib, tracer] = await Promise.all([
    get(new URL("compile-classlib-teavm.bin", base)).then(r => r.arrayBuffer()),
    get(new URL("runtime-classlib-teavm.bin", base)).then(r => r.arrayBuffer()),
    get(new URL("./runtime/Tracer.java", import.meta.url)).then(r => r.text()),
  ]);
  compiler.setSdk(new Int8Array(sdk));
  compiler.setTeaVMClasslib(new Int8Array(classlib));
  tracerSource = tracer;
  compiler.onDiagnostic(d => diagnostics.push({
    type: String(d.type),
    severity: String(d.severity),
    file: d.fileName == null ? "" : String(d.fileName),
    line: d.lineNumber,
    message: String(d.message),
  }));
}

// javac verlangt, dass eine public-Klasse in "<Klasse>.java" liegt.
function fileNameFor(source) {
  const m = source.match(/\bpublic\s+(?:(?:final|abstract|sealed|non-sealed|strictfp)\s+)*(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/);
  return (m ? m[1] : "Main") + ".java";
}

const errors = () => diagnostics.filter(d => d.severity === "error" && !d.file.includes("__Tracer"));

async function compile(source) {
  diagnostics = [];
  compiler.clearSourceFiles();
  compiler.clearOutputFiles();
  compiler.addSourceFile(fileNameFor(source), source);
  // Ausgeliefert als runtime/Tracer.java: GitHub Pages (Jekyll) lässt Dateien mit führendem "_" weg.
  compiler.addSourceFile("__Tracer.java", tracerSource);
  if (!compiler.compile()) return { ok: false, diagnostics: errors().length ? errors() : diagnostics };

  const files = new Map();
  for (const name of Array.from(compiler.listOutputFiles(), String)) {
    const data = compiler.getOutputFile(name);
    files.set(name, new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice());
  }

  let result;
  try {
    result = instrument(files);
  } catch (e) {
    return { ok: false, diagnostics: [{ type: "debugger", severity: "error", line: 0, message: String(e.message || e) }] };
  }

  compiler.clearOutputFiles();
  for (const [name, bytes] of result.files) {
    compiler.addOutputClassFile(name, new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  }
  let ok;
  try {
    ok = await compiler.generateWebAssembly({ outputName: "app", mainClass: "__Tracer", obfuscated: false });
  } catch (e) {
    throw new Error("TeaVM: " + (e && e.message || e));
  }
  if (!ok) return { ok: false, diagnostics };
  const out = compiler.getWebAssemblyOutputFile("app.wasm");
  return { ok: true, diagnostics, wasm: new Int8Array(out), meta: result.meta };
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
