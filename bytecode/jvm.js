// Eine kleine JVM in JavaScript: führt den von javac erzeugten Bytecode Befehl für Befehl aus.
// Der Code der Studierenden wird interpretiert; die Java-Bibliothek (String, ArrayList, …) ist in
// natives.js in JavaScript nachgebaut und läuft jeweils als ein einziger Schritt.
//
// Werte: int/short/byte/char/boolean = JS-Zahl, long = BigInt, float/double = JS-Zahl, Referenz =
// JObject/JArray/JString oder null. Auf dem Operandenstapel und in den lokalen Variablen liegen
// unveränderliche Einträge { k, v } mit k ∈ I J F D A (Rechentyp der JVM).

import { instrLength, s1, s2, u2, s4 } from "./classfile.js";
import { installNatives } from "./natives.js";
import { javaDouble, javaFloat } from "./jformat.js";

export const MAX_INSTRUCTIONS = 2_000_000;
const MAX_FRAMES = 1500;

export class JavaThrow extends Error {
  constructor(obj) { super("Java-Ausnahme"); this.obj = obj; }
}
/** Etwas, das dieser Interpreter nicht kann (fehlende Bibliotheksmethode o. Ä.). */
export class Unsupported extends Error {}
class LimitReached extends Error {}
class Exit extends Error {}

const ACC_STATIC = 0x0008, ACC_ABSTRACT = 0x0400, ACC_INTERFACE = 0x0200, ACC_NATIVE = 0x0100, ACC_PRIVATE = 0x0002;

export const kindOf = desc => {
  const c = desc[0];
  return c === "J" || c === "F" || c === "D" ? c : c === "L" || c === "[" ? "A" : "I";
};
const DEFAULTS = { I: 0, J: 0n, F: 0, D: 0, A: null };
const isWide = k => k === "J" || k === "D";

const descCache = new Map();
/** Methodendeskriptor -> { params: [desc], ret: desc } */
export function parseDesc(desc) {
  let r = descCache.get(desc);
  if (r) return r;
  const params = [];
  let i = 1;
  while (desc[i] !== ")") {
    const st = i;
    while (desc[i] === "[") i++;
    if (desc[i] === "L") i = desc.indexOf(";", i);
    i++;
    params.push(desc.slice(st, i));
  }
  r = { params, ret: desc.slice(i + 1) };
  descCache.set(desc, r);
  return r;
}

/** Klassenname (intern) -> Anzeige: java/lang/String -> String, Main$Konto -> Main.Konto */
export function simpleName(name) {
  if (name.startsWith("[")) return typeName(name);
  return name.slice(name.lastIndexOf("/") + 1).replace(/\$/g, ".");
}
/** Typdeskriptor -> Anzeige (int, String, int[] …) */
export function typeName(desc) {
  const prim = { B: "byte", C: "char", D: "double", F: "float", I: "int", J: "long", S: "short", Z: "boolean", V: "void" };
  let dims = 0;
  while (desc[dims] === "[") dims++;
  const base = desc.slice(dims);
  const n = base[0] === "L" ? simpleName(base.slice(1, -1)) : prim[base] ?? simpleName(base);
  return n + "[]".repeat(dims);
}
export const dotted = name => name.replace(/\//g, ".");

// ---------------------------------------------------------------- Laufzeit-Objekte

export class JClass {
  constructor(vm, name, superName, interfaces) {
    this.vm = vm;
    this.name = name;
    this.superName = superName;
    this.interfaces = interfaces;
    this.methods = new Map();      // name+desc -> JMethod
    this.byName = new Map();       // nur Bibliothek: name -> impl (für alle Deskriptoren)
    this.statics = Object.create(null);
    this.fields = [];              // eigene Instanzfelder [{ name, desc, key }]
    this.initState = 2;
    this.isNative = true;
    this.isInterface = false;
  }
  get superCls() { return this.superName ? this.vm.loadClass(this.superName) : null; }
  lookup(name, desc) {
    const m = this.methods.get(name + desc);
    if (m) return m;
    const impl = this.byName.get(name);
    if (impl) {
      const nm = { cls: this, name, desc, native: true, impl, isStatic: false, access: 0 };
      this.methods.set(name + desc, nm);
      return nm;
    }
    return null;
  }
}

export class JObject {
  constructor(vm, cls) { this.cls = cls; this.id = vm.nextId++; this.fields = Object.create(null); this.nat = undefined; }
}
export class JArray {
  constructor(vm, desc, data) { this.cls = vm.arrayClass(desc); this.desc = desc; this.data = data; this.id = vm.nextId++; }
}
export class JString {
  constructor(vm, value) { this.cls = vm.stringClass; this.value = value; this.id = vm.nextId++; }
}

// ---------------------------------------------------------------- VM

export class VM {
  /**
   * parsed: Ergebnis von parseClass() für jede Klasse des Programms.
   * opts: { seed, timeBase } – feste Werte, damit jeder Lauf identisch ist (wichtig fürs Zurückspulen).
   */
  constructor(parsed, opts = {}) {
    this.nextId = 1;
    this.classes = new Map();
    this.frames = [];
    this.output = [];              // [{ s: "out"|"err", t }]
    this.outLen = 0;
    this.steps = 0;                // ausgeführte Schritte (oberste Ebene)
    this.instructions = 0;         // alle Befehle inkl. verschachtelter Aufrufe
    this.state = "running";        // running | done | exception | limit | error | exit
    this.message = null;
    this.seed = opts.seed ?? 42;
    this.timeBase = opts.timeBase ?? 1_700_000_000_000;
    this.cache = new WeakMap();    // Konstantenpool-Eintrag -> aufgelöstes Ziel
    this.interned = new Map();
    this.classObjects = new Map();
    this.hashSeq = 0x2f1a5d3b;

    installNatives(this);
    this.stringClass = this.loadClass("java/lang/String");
    this.userClasses = [];
    for (const cf of parsed) {
      const c = new JClass(this, cf.name, cf.superName, cf.interfaces);
      c.isNative = false;
      c.cf = cf;
      c.isInterface = (cf.access & ACC_INTERFACE) !== 0;
      c.initState = 0;
      for (const m of cf.methods) {
        c.methods.set(m.name + m.desc, {
          cls: c, name: m.name, desc: m.desc, access: m.access, code: m.code,
          isStatic: (m.access & ACC_STATIC) !== 0, native: false,
        });
      }
      for (const f of cf.fields) {
        if (f.access & ACC_STATIC) {
          let v = DEFAULTS[kindOf(f.desc)];
          if (f.constant !== undefined) {
            const e = cf.cp.e[f.constant];
            v = e.tag === 8 ? this.intern(cf.cp.string(f.constant)) : e.value;
            if (kindOf(f.desc) === "F") v = Math.fround(v);
          }
          c.statics[f.name] = { k: kindOf(f.desc), v, desc: f.desc };
        } else {
          c.fields.push({ name: f.name, desc: f.desc, key: cf.name + "." + f.name });
        }
      }
      this.classes.set(c.name, c);
      this.userClasses.push(c);
    }
  }

  // ---- Klassen ----

  loadClass(name) {
    const c = this.classes.get(name);
    if (c) return c;
    if (name.startsWith("[")) return this.arrayClass(name);
    throw new Unsupported(`Die Klasse ${dotted(name)} gibt es in diesem Bytecode-Debugger nicht.`);
  }

  arrayClass(desc) {
    let c = this.classes.get(desc);
    if (!c) {
      c = new JClass(this, desc, "java/lang/Object", ["java/lang/Cloneable", "java/io/Serializable"]);
      c.isArray = true;
      this.classes.set(desc, c);
    }
    return c;
  }

  /** Definiert eine Bibliotheksklasse (natives.js). */
  defineNative(name, superName, interfaces, methods = {}, statics = {}) {
    const c = new JClass(this, name, superName, interfaces);
    for (const [key, impl] of Object.entries(methods)) {
      const p = key.indexOf("(");
      if (p < 0) c.byName.set(key, impl);
      else {
        const nm = key.slice(0, p), desc = key.slice(p);
        c.methods.set(key, { cls: c, name: nm, desc, native: true, impl, isStatic: false, access: 0 });
      }
    }
    for (const [k, v] of Object.entries(statics)) c.statics[k] = v;
    this.classes.set(name, c);
    return c;
  }

  isSubclass(cls, target) {
    if (cls.name === target) return true;
    if (cls.isArray) {
      if (target === "java/lang/Object" || target === "java/lang/Cloneable" || target === "java/io/Serializable") return true;
      if (!target.startsWith("[")) return false;
      const a = cls.name.slice(1), b = target.slice(1);
      if (a[0] !== "L" && a[0] !== "[" || b[0] !== "L" && b[0] !== "[") return a === b;
      return this.isSubclass(this.loadClass(a[0] === "L" ? a.slice(1, -1) : a), b[0] === "L" ? b.slice(1, -1) : b);
    }
    for (const i of cls.interfaces) {
      const ic = this.classes.get(i);
      if (i === target || (ic && this.isSubclass(ic, target))) return true;
    }
    const s = cls.superName && this.classes.get(cls.superName);
    return s ? this.isSubclass(s, target) : false;
  }
  isInstance(obj, target) { return obj !== null && this.isSubclass(obj.cls, target); }

  /** Methode für einen virtuellen Aufruf finden (Klassenkette, dann default-Methoden). */
  findVirtual(cls, name, desc) {
    for (let c = cls; c; c = c.superCls) {
      const m = c.lookup(name, desc);
      if (m && !(m.access & ACC_ABSTRACT)) return m;
    }
    const seen = new Set(), queue = [];
    for (let c = cls; c; c = c.superCls) queue.push(...c.interfaces);
    while (queue.length) {
      const n = queue.shift();
      if (seen.has(n)) continue;
      seen.add(n);
      const ic = this.classes.get(n);
      if (!ic) continue;
      const m = ic.lookup(name, desc);
      if (m && !(m.access & ACC_ABSTRACT) && (m.native || m.code)) return m;
      queue.push(...ic.interfaces);
    }
    throw new Unsupported(`Die Methode ${simpleName(cls.name)}.${name}${prettyArgs(desc)} gibt es in diesem Bytecode-Debugger nicht.`);
  }

  /** Statische oder private/Konstruktor-Methode ab der Klasse owner suchen. */
  findDirect(owner, name, desc) {
    for (let c = this.loadClass(owner); c; c = c.superCls) {
      const m = c.lookup(name, desc);
      if (m) return m;
    }
    // statische Methoden in Interfaces
    const ic = this.loadClass(owner);
    for (const i of ic.interfaces) { const m = this.classes.get(i)?.lookup(name, desc); if (m) return m; }
    throw new Unsupported(`Die Methode ${simpleName(owner)}.${name}${prettyArgs(desc)} gibt es in diesem Bytecode-Debugger nicht.`);
  }

  /**
   * Klasseninitialisierung (static-Blöcke) anstoßen. Liefert true, wenn dafür ein Frame
   * (<clinit>) auf den Stapel gelegt wurde; der auslösende Befehl wird danach erneut ausgeführt.
   */
  ensureInit(cls) {
    if (cls.initState !== 0) return false;
    cls.initState = 1;
    const clinit = cls.methods.get("<clinit>()V");
    let pushed = false;
    if (clinit) {
      const f = this.newFrame(clinit, []);
      f.reexec = true;
      f.onReturn = () => { cls.initState = 2; };
      this.pushFrame(f);
      pushed = true;
    } else cls.initState = 2;
    const sup = cls.superName && this.classes.get(cls.superName);
    if (sup && this.ensureInit(sup)) pushed = true;
    return pushed;
  }

  // ---- Frames ----

  newFrame(m, args) {
    const locals = new Array(m.code.maxLocals);
    let slot = 0;
    for (const e of args) { locals[slot] = e; slot += isWide(e.k) ? 2 : 1; }
    return { m, pc: 0, locals, stack: [] };
  }
  pushFrame(f) {
    if (this.frames.length >= MAX_FRAMES) this.throwNew("java/lang/StackOverflowError", null);
    this.frames.push(f);
  }
  get top() { return this.frames[this.frames.length - 1]; }

  // ---- Start ----

  /** Sucht die main-Methode (auch Java 25: Instanz-main, main() ohne Parameter) und legt die Start-Frames an. */
  start() {
    const ranked = [];
    for (const c of this.userClasses) {
      for (const m of c.methods.values()) {
        if (m.name !== "main" || (m.access & (ACC_PRIVATE | ACC_ABSTRACT)) || !m.code) continue;
        let r = m.desc === "([Ljava/lang/String;)V" ? 0 : m.desc === "()V" ? 1 : -1;
        if (r < 0) continue;
        if (!m.isStatic) { if (c.isInterface || !c.methods.has("<init>()V")) continue; r += 2; }
        ranked.push({ m, r: r + (c.name === "Main" ? 0 : 10) });
      }
    }
    ranked.sort((a, b) => a.r - b.r);
    if (!ranked.length) throw new Unsupported("Keine main-Methode gefunden (z. B. public static void main(String[] args) oder void main()).");
    const m = ranked[0].m, cls = m.cls;
    const args = m.desc === "()V" ? [] : [{ k: "A", v: new JArray(this, "[Ljava/lang/String;", []) }];
    if (m.isStatic) {
      this.pushFrame(this.newFrame(m, args));
    } else {
      const obj = this.alloc(cls);
      this.pushFrame(this.newFrame(m, [{ k: "A", v: obj }, ...args]));
      const init = this.newFrame(cls.methods.get("<init>()V"), [{ k: "A", v: obj }]);
      init.reexec = true;
      this.pushFrame(init);
    }
    this.ensureInit(cls);
    this.mainMethod = m;
  }

  // ---- Ausführung ----

  /** Einen Befehl des obersten Frames ausführen. */
  step() {
    if (this.state !== "running") return false;
    if (!this.frames.length) { this.state = "done"; return false; }
    try {
      this.execOne(0);
      this.steps++;
      if (!this.frames.length && this.state === "running") this.state = "done";
    } catch (e) {
      this.steps++;
      if (e instanceof JavaThrow) this.uncaught(e.obj);
      else if (e instanceof LimitReached) { this.state = "limit"; this.message = `Nach ${MAX_INSTRUCTIONS.toLocaleString("de-DE")} Befehlen abgebrochen (Endlosschleife?).`; }
      else if (e instanceof Exit) { this.state = "exit"; }
      else if (e instanceof Unsupported) { this.state = "error"; this.message = e.message; }
      else { this.state = "error"; this.message = "Interner Fehler: " + (e && e.message || e); console.error(e); }
    }
    return this.state === "running";
  }

  execOne(floor) {
    if (++this.instructions > MAX_INSTRUCTIONS) throw new LimitReached();
    const f = this.top;
    try {
      this.exec(f);
    } catch (e) {
      if (!(e instanceof JavaThrow)) throw e;
      this.unwind(e.obj, floor);
    }
  }

  /** Ausnahme behandeln: passenden catch-Block suchen, sonst Frames abbauen. */
  unwind(ex, floor) {
    if (floor === 0) this.crashFrames = this.frames.slice(); // für die Anzeige, falls niemand fängt
    while (this.frames.length > floor) {
      const f = this.top;
      const cp = f.m.cls.cf.cp;
      for (const h of f.m.code.exceptions) {
        if (f.pc >= h.start && f.pc < h.end && (h.type === 0 || this.isInstance(ex, cp.className(h.type)))) {
          f.stack = [{ k: "A", v: ex }];
          f.pc = h.handler;
          return;
        }
      }
      this.frames.pop();
      if (f.onReturn) f.onReturn();
    }
    throw new JavaThrow(ex);
  }

  uncaught(ex) {
    this.frames = [];
    this.state = "exception";
    this.exception = ex;
    let text = "Exception in thread \"main\" " + this.throwableString(ex) + "\n";
    for (const t of ex.nat?.trace ?? []) text += "\tat " + t + "\n";
    for (let c = ex.nat?.cause; c && c !== ex; c = c.nat?.cause) text += "Caused by: " + this.throwableString(c) + "\n";
    this.write("err", text);
    this.message = this.throwableString(ex);
  }

  throwableString(ex) {
    try { return this.toJS(this.callVirtual(ex, "toString", "()Ljava/lang/String;", [])); }
    catch { return dotted(ex.cls.name); }
  }

  /** Methode synchron bis zum Ende ausführen (Aufrufe aus der Bibliothek, z. B. toString()). */
  callSync(m, args, hasSelf = !m.isStatic) {
    if (m.native) {
      const self = hasSelf ? args[0].v : null;
      return m.impl(this, self, (hasSelf ? args.slice(1) : args).map(e => e.v), m.desc);
    }
    const base = this.frames.length;
    const f = this.newFrame(m, args);
    f.sync = { value: undefined };
    this.pushFrame(f);
    while (this.frames.length > base) this.execOne(base);
    return f.sync.value;
  }

  /** Virtuellen Aufruf synchron ausführen; args = Rohwerte passend zu desc. */
  callVirtual(obj, name, desc, args) {
    if (obj === null) this.throwNew("java/lang/NullPointerException", `Cannot invoke "${name}()" because value is null`);
    const entries = parseDesc(desc).params.map((p, i) => ({ k: kindOf(p), v: args[i] }));
    if (obj.cls.isLambda && obj.nat.sam === name) return this.callLambda(obj, entries, desc);
    const m = this.findVirtual(obj.cls, name, desc);
    return this.callSync(m, [{ k: "A", v: obj }, ...entries]);
  }

  callStatic(owner, name, desc, args) {
    const m = this.findDirect(owner, name, desc);
    const entries = parseDesc(desc).params.map((p, i) => ({ k: kindOf(p), v: args[i] }));
    return this.callSync(m, entries, false);
  }

  doReturn(f, entry) {
    this.frames.pop();
    if (f.onReturn) f.onReturn();
    if (f.sync) { f.sync.value = entry ? entry.v : undefined; return; }
    if (f.reexec) return;
    if (f.adaptReturn) entry = f.adaptReturn(entry);
    const caller = this.top;
    if (!caller) return;
    caller.pc += instrLength(caller.m.code.code, caller.pc);
    if (entry) caller.stack.push(entry);
  }

  // ---- Hilfen für Bibliothek und Interpreter ----

  alloc(cls) {
    if (cls === this.stringClass) return new JString(this, "");
    const o = new JObject(this, cls);
    for (let c = cls; c; c = c.superName ? this.classes.get(c.superName) : null) {
      for (const fd of c.fields) o.fields[fd.key] = { k: kindOf(fd.desc), v: DEFAULTS[kindOf(fd.desc)] };
    }
    return o;
  }

  str(s) { return new JString(this, s); }
  intern(s) {
    let o = this.interned.get(s);
    if (!o) { o = new JString(this, s); this.interned.set(s, o); }
    return o;
  }
  /** Java-String -> JS-String (null -> null) */
  toJS(o) { return o === null || o === undefined ? null : o.value; }

  newArray(desc, n) {
    if (n < 0) this.throwNew("java/lang/NegativeArraySizeException", String(n));
    const c = desc[1];
    const data = c === "I" ? new Int32Array(n) : c === "J" ? new BigInt64Array(n) : c === "D" ? new Float64Array(n)
      : c === "F" ? new Float32Array(n) : c === "B" || c === "Z" ? new Int8Array(n) : c === "C" ? new Uint16Array(n)
        : c === "S" ? new Int16Array(n) : new Array(n).fill(null);
    return new JArray(this, desc, data);
  }

  classObject(name) {
    let o = this.classObjects.get(name);
    if (!o) {
      o = new JObject(this, this.loadClass("java/lang/Class"));
      o.nat = { name };
      this.classObjects.set(name, o);
    }
    return o;
  }

  identityHash(o) {
    if (o.idHash === undefined) {
      // deterministische, "zufällig" aussehende Werte (xorshift)
      let x = this.hashSeq;
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      this.hashSeq = x;
      o.idHash = (x >>> 1) & 0x7fffffff;
    }
    return o.idHash;
  }

  write(stream, text) {
    if (!text) return;
    const last = this.output[this.output.length - 1];
    if (last && last.s === stream) last.t += text; else this.output.push({ s: stream, t: text });
    this.outLen += text.length;
  }

  exit() { throw new Exit(); }

  /** Neue Ausnahme der Bibliothek werfen. */
  throwNew(cls, message) {
    const ex = this.alloc(this.loadClass(cls));
    ex.nat = { message: message === null ? null : this.str(message), cause: null, trace: this.captureTrace() };
    throw new JavaThrow(ex);
  }

  captureTrace() {
    const list = [];
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const f = this.frames[i];
      const line = this.lineOf(f.m, f.pc);
      list.push(`${dotted(f.m.cls.name)}.${f.m.name}(${f.m.cls.cf?.sourceFile ?? "Main.java"}${line ? ":" + line : ""})`);
    }
    return list;
  }

  lineOf(m, pc) {
    let line = 0;
    for (const e of m.code?.lines ?? []) { if (e.pc <= pc) line = e.line; else break; }
    return line;
  }

  /** String.valueOf für einen Wert mit Deskriptor (C/Z werden als Zeichen bzw. true/false ausgegeben). */
  stringOf(v, desc) {
    switch (desc[0]) {
      case "Z": return v ? "true" : "false";
      case "C": return String.fromCharCode(v);
      case "I": case "B": case "S": case "J": return String(v);
      case "F": return javaFloat(v);
      case "D": return javaDouble(v);
      default:
        if (v === null) return "null";
        if (v instanceof JString) return v.value;
        if (v.cls.isArray && v.desc === "[C" && desc === "[C") return String.fromCharCode(...v.data);
        return this.toJS(this.callVirtual(v, "toString", "()Ljava/lang/String;", [])) ?? "null";
    }
  }

  // Boxing
  box(v, desc) { return this.natives.box(v, desc); }
  /** Wrapper-Objekt -> { v, desc } */
  unbox(o) {
    if (o === null) this.throwNew("java/lang/NullPointerException", "Cannot unbox null value");
    return this.natives.unbox(o);
  }

  /** Wert von einem Deskriptor in einen anderen umwandeln (Lambdas: Boxing/Unboxing/Erweiterung). */
  adapt(v, from, to) {
    if (to === "V") return undefined;
    if (from === "V") return v;
    const fp = from.length === 1, tp = to.length === 1;
    if (fp && !tp) return this.box(v, from);
    if (!fp && tp) { const u = this.unbox(v); return this.convertPrim(u.v, u.desc, to); }
    if (fp && tp) return this.convertPrim(v, from, to);
    return v;
  }
  convertPrim(v, from, to) {
    const fk = kindOf(from), tk = kindOf(to);
    if (fk === tk) return v;
    if (tk === "J") return BigInt(Math.trunc(Number(v)));
    if (fk === "J") return tk === "I" ? Number(BigInt.asIntN(32, v)) : tk === "F" ? Math.fround(Number(v)) : Number(v);
    if (tk === "F") return Math.fround(v);
    if (tk === "I") return Math.trunc(v) | 0;
    return v;
  }

  // ---- Lambdas ----

  makeLambda(iface, sam, samDesc, impl, captured, capturedDescs) {
    const name = iface + "$$Lambda";
    let c = this.classes.get(name);
    if (!c) {
      c = new JClass(this, name, "java/lang/Object", [iface]);
      c.isLambda = true;
      this.classes.set(name, c);
    }
    const o = new JObject(this, c);
    o.nat = { sam, samDesc, impl, captured, capturedDescs };
    return o;
  }

  /** Ziel eines Lambda-Aufrufs vorbereiten: { m, args, after } */
  lambdaTarget(lam, callArgs, callDesc) {
    const { impl, captured, capturedDescs } = lam.nat;
    const callParams = parseDesc(callDesc).params;
    const all = [...captured.map((e, i) => ({ ...e, desc: capturedDescs[i] })), ...callArgs.map((e, i) => ({ ...e, desc: callParams[i] }))];
    const { params, ret } = parseDesc(impl.desc);
    let m, args, recv = null, makeObj = null, hasSelf = true;
    const conv = (list, descs) => list.map((e, i) => ({ k: kindOf(descs[i]), v: this.adapt(e.v, e.desc, descs[i]) }));
    switch (impl.kind) {
      case 6: // invokeStatic
        m = this.findDirect(impl.owner, impl.name, impl.desc);
        args = conv(all, params);
        hasSelf = false;
        break;
      case 5: case 9: case 7: { // invokeVirtual / invokeInterface / invokeSpecial
        recv = all[0].v;
        if (recv === null) this.throwNew("java/lang/NullPointerException", null);
        m = impl.kind === 7 ? this.findDirect(impl.owner, impl.name, impl.desc) : this.findVirtual(recv.cls, impl.name, impl.desc);
        args = [{ k: "A", v: recv }, ...conv(all.slice(1), params)];
        break;
      }
      case 8: { // newInvokeSpecial (Konstruktor-Referenz)
        const cls = this.loadClass(impl.owner);
        makeObj = this.alloc(cls);
        m = this.findDirect(impl.owner, "<init>", impl.desc);
        args = [{ k: "A", v: makeObj }, ...conv(all, params)];
        break;
      }
      default: throw new Unsupported("Diese Art von Methodenreferenz wird nicht unterstützt.");
    }
    const target = parseDesc(callDesc).ret;
    const after = v => (makeObj ? makeObj : this.adapt(v, ret, target));
    return { m, args, after, hasSelf, retKind: target === "V" ? null : kindOf(target) };
  }

  callLambda(lam, callArgs, callDesc) {
    const t = this.lambdaTarget(lam, callArgs, callDesc);
    const v = this.callSync(t.m, t.args, t.hasSelf);
    return t.after(v);
  }

  // ---------------------------------------------------------------- Befehle

  exec(f) {
    const code = f.m.code.code, pc = f.pc, op = code[pc], S = f.stack;
    const cp = f.m.cls.cf.cp;
    const push = (k, v) => S.push({ k, v });
    const pop = () => S.pop().v;
    let next = pc + 1;

    if (op >= 0x02 && op <= 0x08) { push("I", op - 3); f.pc = next; return; }
    if (op >= 0x1a && op <= 0x2d) { S.push(f.locals[(op - 0x1a) & 3]); f.pc = next; return; }
    if (op >= 0x3b && op <= 0x4e) { this.store(f, (op - 0x3b) & 3, S.pop()); f.pc = next; return; }
    if (op >= 0x60 && op <= 0x83) { this.arith(f, op); f.pc = next; return; }
    if (op >= 0x85 && op <= 0x93) { this.convert(f, op); f.pc = next; return; }

    switch (op) {
      case 0x00: break;
      case 0x01: push("A", null); break;
      case 0x09: case 0x0a: push("J", BigInt(op - 0x09)); break;
      case 0x0b: case 0x0c: case 0x0d: push("F", op - 0x0b); break;
      case 0x0e: case 0x0f: push("D", op - 0x0e); break;
      case 0x10: push("I", s1(code, pc + 1)); next = pc + 2; break;
      case 0x11: push("I", s2(code, pc + 1)); next = pc + 3; break;
      case 0x12: this.ldc(f, code[pc + 1]); next = pc + 2; break;
      case 0x13: case 0x14: this.ldc(f, u2(code, pc + 1)); next = pc + 3; break;
      case 0x15: case 0x16: case 0x17: case 0x18: case 0x19: S.push(f.locals[code[pc + 1]]); next = pc + 2; break;
      case 0x2e: case 0x2f: case 0x30: case 0x31: case 0x32: case 0x33: case 0x34: case 0x35: {
        const i = pop(), a = pop();
        this.checkArray(a, i, op, pc, f);
        push("IJFDAIII"[op - 0x2e], a.data[i]);
        break;
      }
      case 0x36: case 0x37: case 0x38: case 0x39: case 0x3a: this.store(f, code[pc + 1], S.pop()); next = pc + 2; break;
      case 0x4f: case 0x50: case 0x51: case 0x52: case 0x53: case 0x54: case 0x55: case 0x56: {
        const v = pop(), i = pop(), a = pop();
        this.checkArray(a, i, op, pc, f);
        if (op === 0x53 && v !== null) {
          const comp = a.desc.slice(1), cn = comp[0] === "L" ? comp.slice(1, -1) : comp;
          if (!this.isInstance(v, cn)) this.throwNew("java/lang/ArrayStoreException", dotted(v.cls.name));
        }
        a.data[i] = op === 0x54 && a.desc === "[Z" ? v & 1 : v;
        break;
      }
      case 0x57: S.pop(); break;
      case 0x58: if (isWide(S.pop().k)) break; S.pop(); break;
      case 0x59: S.push(S[S.length - 1]); break;
      case 0x5a: { const a = S.pop(), b = S.pop(); S.push(a, b, a); break; }
      case 0x5b: {
        const a = S.pop(), b = S.pop();
        if (isWide(b.k)) S.push(a, b, a);
        else { const c = S.pop(); S.push(a, c, b, a); }
        break;
      }
      case 0x5c: {
        const a = S.pop();
        if (isWide(a.k)) S.push(a, a);
        else { const b = S.pop(); S.push(b, a, b, a); }
        break;
      }
      case 0x5d: {
        const a = S.pop();
        if (isWide(a.k)) { const b = S.pop(); S.push(a, b, a); }
        else { const b = S.pop(), c = S.pop(); S.push(b, a, c, b, a); }
        break;
      }
      case 0x5e: {
        const a = S.pop();
        if (isWide(a.k)) {
          const b = S.pop();
          if (isWide(b.k)) S.push(a, b, a);
          else { const c = S.pop(); S.push(a, c, b, a); }
        } else {
          const b = S.pop(), c = S.pop();
          if (isWide(c.k)) S.push(b, a, c, b, a);
          else { const d = S.pop(); S.push(b, a, d, c, b, a); }
        }
        break;
      }
      case 0x5f: { const a = S.pop(), b = S.pop(); S.push(a, b); break; }
      case 0x84: {
        const n = code[pc + 1];
        f.locals[n] = { k: "I", v: (f.locals[n].v + s1(code, pc + 2)) | 0 };
        next = pc + 3;
        break;
      }
      case 0x94: { const b = pop(), a = pop(); push("I", a < b ? -1 : a > b ? 1 : 0); break; }
      case 0x95: case 0x96: case 0x97: case 0x98: {
        const b = pop(), a = pop();
        push("I", Number.isNaN(a) || Number.isNaN(b) ? (op === 0x95 || op === 0x97 ? -1 : 1) : a < b ? -1 : a > b ? 1 : 0);
        break;
      }
      case 0x99: case 0x9a: case 0x9b: case 0x9c: case 0x9d: case 0x9e: {
        const v = pop();
        const t = [v === 0, v !== 0, v < 0, v >= 0, v > 0, v <= 0][op - 0x99];
        next = t ? pc + s2(code, pc + 1) : pc + 3;
        break;
      }
      case 0x9f: case 0xa0: case 0xa1: case 0xa2: case 0xa3: case 0xa4: {
        const b = pop(), a = pop();
        const t = [a === b, a !== b, a < b, a >= b, a > b, a <= b][op - 0x9f];
        next = t ? pc + s2(code, pc + 1) : pc + 3;
        break;
      }
      case 0xa5: case 0xa6: {
        const b = pop(), a = pop();
        next = (a === b) === (op === 0xa5) ? pc + s2(code, pc + 1) : pc + 3;
        break;
      }
      case 0xa7: next = pc + s2(code, pc + 1); break;
      case 0xc8: next = pc + s4(code, pc + 1); break;
      case 0xaa: {
        const p = (pc + 4) & ~3, v = pop(), lo = s4(code, p + 4), hi = s4(code, p + 8);
        next = pc + (v < lo || v > hi ? s4(code, p) : s4(code, p + 12 + 4 * (v - lo)));
        break;
      }
      case 0xab: {
        const p = (pc + 4) & ~3, v = pop(), n = s4(code, p + 4);
        next = pc + s4(code, p);
        for (let i = 0; i < n; i++) if (s4(code, p + 8 + 8 * i) === v) { next = pc + s4(code, p + 12 + 8 * i); break; }
        break;
      }
      case 0xac: case 0xad: case 0xae: case 0xaf: case 0xb0: this.doReturn(f, S.pop()); return;
      case 0xb1: this.doReturn(f, null); return;
      case 0xb2: case 0xb3: {
        const ref = cp.ref(u2(code, pc + 1));
        const decl = this.resolveStatic(ref.owner, ref.name);
        if (this.ensureInit(decl)) return;
        if (op === 0xb2) S.push(decl.statics[ref.name]);
        else { const e = S.pop(); decl.statics[ref.name] = { k: e.k, v: e.v, desc: ref.desc }; }
        next = pc + 3;
        break;
      }
      case 0xb4: {
        const ref = cp.ref(u2(code, pc + 1));
        const o = pop();
        if (o === null) this.npe(f, pc, `Cannot read field "${ref.name}"`);
        S.push(o.fields[this.fieldKey(ref)]);
        next = pc + 3;
        break;
      }
      case 0xb5: {
        const ref = cp.ref(u2(code, pc + 1));
        const v = S.pop(), o = pop();
        if (o === null) this.npe(f, pc, `Cannot assign field "${ref.name}"`, 1);
        o.fields[this.fieldKey(ref)] = v;
        next = pc + 3;
        break;
      }
      case 0xb6: case 0xb7: case 0xb8: case 0xb9: this.invoke(f, op, cp.ref(u2(code, pc + 1))); return;
      case 0xba: this.invokedynamic(f, u2(code, pc + 1)); return;
      case 0xbb: {
        const cls = this.loadClass(cp.className(u2(code, pc + 1)));
        if (this.ensureInit(cls)) return;
        const o = this.alloc(cls);
        o.uninit = true;
        push("A", o);
        next = pc + 3;
        break;
      }
      case 0xbc: {
        const t = "    ZCFDBSIJ"[code[pc + 1]];
        push("A", this.newArray("[" + t, pop()));
        next = pc + 2;
        break;
      }
      case 0xbd: {
        const cn = cp.className(u2(code, pc + 1));
        push("A", this.newArray("[" + (cn.startsWith("[") ? cn : "L" + cn + ";"), pop()));
        next = pc + 3;
        break;
      }
      case 0xc5: {
        const desc = cp.className(u2(code, pc + 1)), dims = code[pc + 3];
        const counts = S.splice(S.length - dims, dims).map(e => e.v);
        const make = (d, i) => {
          const a = this.newArray(d, counts[i]);
          if (i + 1 < counts.length) for (let j = 0; j < counts[i]; j++) a.data[j] = make(d.slice(1), i + 1);
          return a;
        };
        push("A", make(desc, 0));
        next = pc + 4;
        break;
      }
      case 0xbe: {
        const a = pop();
        if (a === null) this.npe(f, pc, "Cannot read the array length");
        push("I", a.data.length);
        break;
      }
      case 0xbf: {
        const ex = pop();
        if (ex === null) this.npe(f, pc, "Cannot throw exception");
        throw new JavaThrow(ex);
      }
      case 0xc0: {
        const cn = cp.className(u2(code, pc + 1)), o = S[S.length - 1].v;
        if (o !== null && !this.isInstance(o, cn)) {
          this.throwNew("java/lang/ClassCastException", `class ${dotted(o.cls.name)} cannot be cast to class ${dotted(cn)}`);
        }
        next = pc + 3;
        break;
      }
      case 0xc1: push("I", this.isInstance(pop(), cp.className(u2(code, pc + 1))) ? 1 : 0); next = pc + 3; break;
      case 0xc2: case 0xc3: if (pop() === null) this.npe(f, pc, "Cannot enter synchronized block"); break;
      case 0xc4: {
        const op2 = code[pc + 1], n = u2(code, pc + 2);
        if (op2 === 0x84) { f.locals[n] = { k: "I", v: (f.locals[n].v + s2(code, pc + 4)) | 0 }; next = pc + 6; }
        else if (op2 >= 0x15 && op2 <= 0x19) { S.push(f.locals[n]); next = pc + 4; }
        else { this.store(f, n, S.pop()); next = pc + 4; }
        break;
      }
      case 0xc6: case 0xc7: {
        const v = pop();
        next = (v === null) === (op === 0xc6) ? pc + s2(code, pc + 1) : pc + 3;
        break;
      }
      default:
        throw new Unsupported(`Bytecode-Befehl 0x${op.toString(16)} wird nicht unterstützt.`);
    }
    f.pc = next;
  }

  store(f, n, e) {
    f.locals[n] = e;
    if (isWide(e.k)) f.locals[n + 1] = undefined;
  }

  checkArray(a, i, op, pc, f) {
    if (a === null) {
      const t = ["int", "long", "float", "double", "object", "byte/boolean", "char", "short"][(op >= 0x4f ? op - 0x4f : op - 0x2e)];
      this.npe(f, pc, (op >= 0x4f ? "Cannot store to " : "Cannot load from ") + t + " array", op >= 0x4f ? 2 : 1);
    }
    if (i < 0 || i >= a.data.length) {
      this.throwNew("java/lang/ArrayIndexOutOfBoundsException", `Index ${i} out of bounds for length ${a.data.length}`);
    }
  }

  /** NullPointerException mit "helpful message" wie im JDK, soweit sich die Quelle des null erkennen lässt. */
  npe(f, pc, what, depth = 0) {
    let because = "";
    if (depth === 0) {
      const src = this.nullSource(f, pc);
      if (src) because = ` because ${src} is null`;
    }
    this.throwNew("java/lang/NullPointerException", what + because);
  }
  nullSource(f, pc) {
    // Vorgängerbefehl suchen (linear)
    const code = f.m.code.code;
    let prev = -1;
    for (let p = 0; p < pc; p += instrLength(code, p)) prev = p;
    if (prev < 0) return null;
    const op = code[prev];
    let slot = -1;
    if (op >= 0x2a && op <= 0x2d) slot = op - 0x2a;
    else if (op === 0x19) slot = code[prev + 1];
    if (slot >= 0) {
      const v = this.varAt(f.m, slot, prev);
      return v ? `"${v.name}"` : `"<local${slot}>"`;
    }
    if (op === 0xb4 || op === 0xb2) {
      const ref = f.m.cls.cf.cp.ref(u2(code, prev + 1));
      return op === 0xb2 ? `"${dotted(ref.owner)}.${ref.name}"` : `"${this.nullSource(f, prev)?.slice(1, -1) ?? "?"}.${ref.name}"`;
    }
    if (op >= 0xb6 && op <= 0xb9) {
      const ref = f.m.cls.cf.cp.ref(u2(code, prev + 1));
      return `the return value of "${methodLabel(ref.owner, ref.name, ref.desc)}"`;
    }
    return null;
  }

  /** Lokale Variable (LocalVariableTable) in Slot n an Position pc */
  varAt(m, slot, pc) {
    for (const v of m.code?.lvt ?? []) if (v.slot === slot && pc >= v.start && pc < v.start + v.length) return v;
    return null;
  }

  resolveStatic(owner, name) {
    for (let c = this.loadClass(owner); c; c = c.superName ? this.classes.get(c.superName) : null) {
      if (name in c.statics) return c;
      for (const i of c.interfaces) { const ic = this.classes.get(i); if (ic && name in ic.statics) return ic; }
    }
    throw new Unsupported(`Das statische Feld ${simpleName(owner)}.${name} gibt es in diesem Bytecode-Debugger nicht.`);
  }

  fieldKey(ref) {
    for (let c = this.loadClass(ref.owner); c; c = c.superName ? this.classes.get(c.superName) : null) {
      for (const fd of c.fields) if (fd.name === ref.name) return fd.key;
    }
    throw new Unsupported(`Das Feld ${simpleName(ref.owner)}.${ref.name} gibt es nicht.`);
  }

  ldc(f, idx) {
    const cp = f.m.cls.cf.cp, e = cp.e[idx];
    switch (e.tag) {
      case 3: f.stack.push({ k: "I", v: e.value }); break;
      case 4: f.stack.push({ k: "F", v: e.value }); break;
      case 5: f.stack.push({ k: "J", v: e.value }); break;
      case 6: f.stack.push({ k: "D", v: e.value }); break;
      case 8: f.stack.push({ k: "A", v: this.intern(cp.string(idx)) }); break;
      case 7: f.stack.push({ k: "A", v: this.classObject(cp.className(idx)) }); break;
      default: throw new Unsupported("Diese Art von Konstante (ldc) wird nicht unterstützt.");
    }
  }

  arith(f, op) {
    const S = f.stack;
    const t = (op - 0x60) & 3, k = "IJFD"[t];
    const base = op - t;
    if (base === 0x74) { const a = S.pop().v; S.push({ k, v: t === 0 ? (-a) | 0 : t === 1 ? BigInt.asIntN(64, -a) : t === 2 ? Math.fround(-a) : -a }); return; }
    if (op >= 0x78) {
      // Shifts und Bit-Operationen
      if (op <= 0x7d) {
        const s = S.pop().v, a = S.pop().v, long = (op & 1) === 1;
        let v;
        if (!long) v = op === 0x78 ? a << s : op === 0x7a ? a >> s : (a >>> s) | 0;
        else {
          const n = BigInt(s & 63);
          v = op === 0x79 ? BigInt.asIntN(64, a << n) : op === 0x7b ? a >> n : BigInt.asIntN(64, BigInt.asUintN(64, a) >> n);
        }
        S.push({ k: long ? "J" : "I", v });
        return;
      }
      const b = S.pop().v, a = S.pop().v, long = (op & 1) === 1;
      let v = op <= 0x7f ? a & b : op <= 0x81 ? a | b : a ^ b;
      if (long) v = BigInt.asIntN(64, v);
      S.push({ k: long ? "J" : "I", v });
      return;
    }
    const b = S.pop().v, a = S.pop().v;
    let v;
    switch (base) {
      case 0x60: v = t === 0 ? (a + b) | 0 : t === 1 ? BigInt.asIntN(64, a + b) : a + b; break;
      case 0x64: v = t === 0 ? (a - b) | 0 : t === 1 ? BigInt.asIntN(64, a - b) : a - b; break;
      case 0x68: v = t === 0 ? Math.imul(a, b) : t === 1 ? BigInt.asIntN(64, a * b) : a * b; break;
      case 0x6c:
        if (t === 0) { if (b === 0) this.throwNew("java/lang/ArithmeticException", "/ by zero"); v = (a / b) | 0; }
        else if (t === 1) { if (b === 0n) this.throwNew("java/lang/ArithmeticException", "/ by zero"); v = BigInt.asIntN(64, a / b); }
        else v = a / b;
        break;
      case 0x70:
        if (t === 0) { if (b === 0) this.throwNew("java/lang/ArithmeticException", "/ by zero"); v = (a % b) | 0; }
        else if (t === 1) { if (b === 0n) this.throwNew("java/lang/ArithmeticException", "/ by zero"); v = a % b; }
        else v = a % b;
        break;
    }
    if (t === 2) v = Math.fround(v);
    S.push({ k, v });
  }

  convert(f, op) {
    const S = f.stack, a = S.pop().v;
    const toInt = x => Number.isNaN(x) ? 0 : x >= 2147483647 ? 2147483647 : x <= -2147483648 ? -2147483648 : Math.trunc(x) | 0;
    const toLong = x => Number.isNaN(x) ? 0n : x >= 9223372036854775807 ? 9223372036854775807n : x <= -9223372036854775808 ? -9223372036854775808n : BigInt(Math.trunc(x));
    const r = {
      0x85: ["J", () => BigInt(a)], 0x86: ["F", () => Math.fround(a)], 0x87: ["D", () => a],
      0x88: ["I", () => Number(BigInt.asIntN(32, a))], 0x89: ["F", () => Math.fround(Number(a))], 0x8a: ["D", () => Number(a)],
      0x8b: ["I", () => toInt(a)], 0x8c: ["J", () => toLong(a)], 0x8d: ["D", () => a],
      0x8e: ["I", () => toInt(a)], 0x8f: ["J", () => toLong(a)], 0x90: ["F", () => Math.fround(a)],
      0x91: ["I", () => (a << 24) >> 24], 0x92: ["I", () => a & 0xffff], 0x93: ["I", () => (a << 16) >> 16],
    }[op];
    S.push({ k: r[0], v: r[1]() });
  }

  invoke(f, op, ref) {
    const S = f.stack;
    const { params, ret } = parseDesc(ref.desc);
    let m, self = null;
    if (op === 0xb8) {
      const cls = this.loadClass(ref.owner);
      if (this.ensureInit(cls)) return;
      m = this.findDirect(ref.owner, ref.name, ref.desc);
    }
    const n = params.length + (op === 0xb8 ? 0 : 1);
    const args = S.splice(S.length - n, n);
    if (op !== 0xb8) {
      self = args[0].v;
      if (self === null) this.npe(f, f.pc, `Cannot invoke "${methodLabel(ref.owner, ref.name, ref.desc)}"`);
      if (op === 0xb7) {
        m = this.findDirect(ref.owner, ref.name, ref.desc);
        if (ref.name === "<init>") self.uninit = false;
      } else if (self.cls.isLambda && self.nat.sam === ref.name) {
        const t = this.lambdaTarget(self, args.slice(1), ref.desc);
        this.enter(f, t.m, t.args, t.retKind, t.after, t.hasSelf);
        return;
      } else m = this.findVirtual(self.cls, ref.name, ref.desc);
    }
    this.enter(f, m, args, ret === "V" ? null : kindOf(ret), null, op !== 0xb8);
  }

  /** Methode aufrufen: Bibliothek sofort, eigener Code als neuer Frame. */
  enter(f, m, args, retKind, after, hasSelf) {
    if (m.native) {
      const self = hasSelf ? args[0].v : null;
      let v = m.impl(this, self, (hasSelf ? args.slice(1) : args).map(e => e.v), m.desc);
      if (after) v = after(v);
      f.pc += instrLength(f.m.code.code, f.pc);
      if (retKind) f.stack.push({ k: retKind, v: retKind === "F" ? Math.fround(v) : v });
      return;
    }
    if (!m.code) throw new Unsupported(`Die Methode ${simpleName(m.cls.name)}.${m.name} hat keinen Code.`);
    const nf = this.newFrame(m, args);
    if (after) nf.adaptReturn = e => (retKind ? { k: retKind, v: after(e ? e.v : undefined) } : null);
    this.pushFrame(nf);
  }

  invokedynamic(f, idx) {
    const cls = f.m.cls, cp = cls.cf.cp, e = cp.e[idx];
    let site = this.cache.get(e);
    if (!site) { site = this.linkIndy(cls, e); this.cache.set(e, site); }
    site(f);
  }

  linkIndy(cls, e) {
    const cp = cls.cf.cp;
    const bsm = cls.cf.bootstrap[e.a];
    const nt = cp.nameAndType(e.b);
    const mh = cp.methodHandle(bsm.mh);
    const { params, ret } = parseDesc(nt.desc);
    const popArgs = f => f.stack.splice(f.stack.length - params.length, params.length);
    const advance = f => { f.pc += 5; };
    const constArg = i => {
      const c = cp.e[i];
      if (c.tag === 8) return cp.string(i);
      if (c.tag === 7) return { cls: cp.className(i) };
      if (c.tag === 3 || c.tag === 4 || c.tag === 5 || c.tag === 6) return c.value;
      if (c.tag === 15) return cp.methodHandle(i);
      if (c.tag === 16) return { methodType: cp.utf8(c.a) };
      if (c.tag === 17) return { dynamic: cp.nameAndType(c.b) };
      return null;
    };
    const key = mh.owner + "." + mh.name;

    if (key === "java/lang/invoke/StringConcatFactory.makeConcatWithConstants" || key === "java/lang/invoke/StringConcatFactory.makeConcat") {
      const recipe = key.endsWith("WithConstants") ? constArg(bsm.args[0]) : "\u0001".repeat(params.length);
      const consts = bsm.args.slice(1).map(constArg);
      return f => {
        const args = popArgs(f);
        let s = "", ai = 0, ci = 0;
        for (const ch of recipe) {
          if (ch === "\u0001") { s += this.stringOf(args[ai].v, params[ai]); ai++; }
          else if (ch === "\u0002") s += String(consts[ci++]);
          else s += ch;
        }
        f.stack.push({ k: "A", v: this.str(s) });
        advance(f);
      };
    }
    if (key === "java/lang/invoke/LambdaMetafactory.metafactory" || key === "java/lang/invoke/LambdaMetafactory.altMetafactory") {
      const samDesc = constArg(bsm.args[0]).methodType;
      const impl = constArg(bsm.args[1]);
      const iface = ret.slice(1, -1);
      return f => {
        const captured = popArgs(f);
        f.stack.push({ k: "A", v: this.makeLambda(iface, nt.name, samDesc, impl, captured, params) });
        advance(f);
      };
    }
    if (key === "java/lang/runtime/ObjectMethods.bootstrap") {
      const names = String(constArg(bsm.args[1]) || "").split(";").filter(Boolean);
      const getters = bsm.args.slice(2).map(constArg);
      return f => {
        const args = popArgs(f);
        const self = args[0].v;
        const value = g => self.fields[this.fieldKey(g)];
        let r;
        if (nt.name === "toString") {
          const parts = getters.map((g, i) => names[i] + "=" + this.stringOf(value(g).v, g.desc));
          r = { k: "A", v: this.str(simpleName(self.cls.name).split(".").pop() + "[" + parts.join(", ") + "]") };
        } else if (nt.name === "hashCode") {
          let h = 0;
          for (const g of getters) h = (Math.imul(h, 31) + this.natives.hashOfValue(value(g).v, g.desc)) | 0;
          r = { k: "I", v: h };
        } else {
          const other = args[1].v;
          let eq = other !== null && other.cls === self.cls;
          for (const g of getters) {
            if (!eq) break;
            const a = value(g).v, b = other.fields[this.fieldKey(g)].v;
            eq = g.desc.length === 1 ? (g.desc === "F" || g.desc === "D" ? Object.is(a, b) || a === b : a === b) : this.natives.equalsObj(a, b);
          }
          r = { k: "I", v: eq ? 1 : 0 };
        }
        f.stack.push(r);
        advance(f);
      };
    }
    if (key === "java/lang/runtime/SwitchBootstraps.typeSwitch" || key === "java/lang/runtime/SwitchBootstraps.enumSwitch") {
      const labels = bsm.args.map(constArg);
      const enumCls = key.endsWith("enumSwitch") ? params[0].slice(1, -1) : null;
      return f => {
        const [target, restart] = popArgs(f).map(x => x.v);
        let r = labels.length;
        if (target === null) r = -1;
        else {
          for (let i = restart; i < labels.length; i++) {
            const l = labels[i];
            let ok = false;
            if (l && typeof l === "object" && "cls" in l) ok = this.isInstance(target, l.cls);
            else if (typeof l === "string") ok = enumCls ? target.nat?.name?.value === l : target instanceof JString && target.value === l;
            else if (typeof l === "number") ok = this.natives.isBoxedInt(target) && this.natives.unboxRaw(target) === l;
            else if (l && l.dynamic) ok = target.nat?.name?.value === l.dynamic.name;
            if (ok) { r = i; break; }
          }
        }
        f.stack.push({ k: "I", v: r });
        advance(f);
      };
    }
    throw new Unsupported(`invokedynamic mit ${simpleName(mh.owner)}.${mh.name} wird nicht unterstützt.`);
  }

  // ---------------------------------------------------------------- Ansicht

  /** Wert für die Anzeige: { text, ref?, kind } */
  display(v, desc) {
    const k = desc ? kindOf(desc) : null;
    if (desc && desc.length === 1) {
      if (desc === "Z") return { text: v ? "true" : "false" };
      if (desc === "C") return { text: charLit(v) };
      if (desc === "F") return { text: javaFloat(v) + "f" };
      if (desc === "D") return { text: javaDouble(v) };
      if (desc === "J") return { text: String(v) + "L" };
      return { text: String(v) };
    }
    if (k === null && typeof v !== "object") return { text: String(v) };
    if (v === null || v === undefined) return { text: "null" };
    if (v instanceof JString) return { text: strLit(v.value), ref: v.id, inline: true };
    const n = this.natives.inlineText(v);
    if (n !== null) return { text: n, ref: v.id, inline: true };
    return { text: this.typeLabel(v), ref: v.id };
  }

  /** Eintrag vom Operandenstapel (nur Rechentyp bekannt) */
  displayEntry(e) {
    if (!e) return { text: "–" };
    switch (e.k) {
      case "I": return { text: String(e.v) };
      case "J": return { text: String(e.v) + "L" };
      case "F": return { text: javaFloat(e.v) + "f" };
      case "D": return { text: javaDouble(e.v) };
      default: return this.display(e.v, "Ljava/lang/Object;");
    }
  }

  typeLabel(o) {
    if (o.cls.isArray) return typeName(o.desc).replace("[]", `[${o.data.length}]`);
    if (o.cls.isLambda) return "λ " + simpleName(o.cls.interfaces[0]);
    return simpleName(o.cls.name);
  }

  /** Zustand für die Oberfläche. */
  snapshot() {
    const roots = [];
    const live = this.state === "exception" && this.crashFrames ? this.crashFrames : this.frames;
    const frames = live.map((f, i) => {
      const m = f.m;
      const locals = [];
      for (let s = 0; s < m.code.maxLocals; s++) {
        const e = f.locals[s];
        const v = this.varAt(m, s, f.pc);
        const prevWide = s > 0 && f.locals[s - 1] && isWide(f.locals[s - 1].k);
        let val;
        if (prevWide && !e) val = { text: "(2. Hälfte)", dim: true };
        else if (!e) val = { text: "", dim: true };
        else val = v && kindOf(v.desc) === e.k ? this.display(e.v, v.desc) : this.displayEntry(e);
        if (val.ref && !val.inline) roots.push(e.v);
        locals.push({ slot: s, name: v ? v.name : null, type: v ? typeName(v.desc) : e && !prevWide ? kindName(e.k) : "", value: val });
      }
      const stack = f.stack.map(e => {
        const d = this.displayEntry(e);
        if (d.ref && !d.inline) roots.push(e.v);
        return { kind: kindName(e.k), value: d, uninit: e.v && e.v.uninit };
      });
      return { index: i, m, cls: m.cls.name, name: m.name, desc: m.desc, pc: f.pc, line: this.lineOf(m, f.pc), locals, stack, label: methodTitle(m) };
    });
    const statics = [];
    for (const c of this.userClasses) {
      if (c.initState === 0) continue;
      for (const [name, e] of Object.entries(c.statics)) {
        const fd = c.cf.fields.find(x => x.name === name);
        if (!fd || (fd.access & 0x1000)) continue;
        if ((fd.access & 0x4000) || (fd.constant !== undefined && (fd.access & 0x0010))) continue; // Enum-Konstanten, Konstanten
        const val = this.display(e.v, fd.desc);
        if (val.ref && !val.inline) roots.push(e.v);
        statics.push({ owner: simpleName(c.name), name, type: typeName(fd.desc), value: val });
      }
    }
    const heap = [], seen = new Set();
    const queue = roots.slice();
    while (queue.length && heap.length < 200) {
      const o = queue.shift();
      if (!o || seen.has(o.id)) continue;
      seen.add(o.id);
      const entry = this.heapEntry(o, x => { if (x && typeof x === "object" && !seen.has(x.id)) queue.push(x); });
      if (entry) heap.push(entry);
    }
    return { frames, statics, heap, output: this.output, state: this.state, message: this.message, steps: this.steps };
  }

  heapEntry(o, visit) {
    const val = (v, desc) => {
      const d = this.display(v, desc);
      if (d.ref && !d.inline) visit(v);
      return d;
    };
    if (o.cls.isArray) {
      const comp = o.desc.slice(1);
      const elems = Array.from(o.data.slice(0, 100), v => val(v, comp));
      return { id: o.id, title: this.typeLabel(o), kind: "array", elems, length: o.data.length };
    }
    if (o.cls.isLambda) return { id: o.id, title: this.typeLabel(o), kind: "text", text: "Lambda-Objekt" + (o.nat.captured.length ? " mit " + o.nat.captured.length + " erfasstem Wert" + (o.nat.captured.length > 1 ? "en" : "") : "") };
    const nat = this.natives.heapView(o, val);
    const fields = [];
    const chain = [];
    for (let c = o.cls; c && !c.isNative; c = c.superName ? this.classes.get(c.superName) : null) chain.unshift(c);
    for (const c of chain) {
      for (const fd of c.fields) {
        if (fd.name.startsWith("this$")) continue;
        fields.push({ name: fd.name, type: typeName(fd.desc), owner: simpleName(c.name), value: val(o.fields[fd.key].v, fd.desc) });
      }
    }
    if (nat) return { id: o.id, title: this.typeLabel(o), ...nat, fields: fields.length ? fields : undefined, uninit: o.uninit };
    return { id: o.id, title: this.typeLabel(o), kind: "object", fields, uninit: o.uninit };
  }
}

export function kindName(k) { return { I: "int", J: "long", F: "float", D: "double", A: "Referenz" }[k] ?? k; }

export function charLit(c) {
  const map = { 10: "\\n", 9: "\\t", 13: "\\r", 39: "\\'", 92: "\\\\", 0: "\\0" };
  return "'" + (map[c] ?? (c < 32 ? "\\u" + c.toString(16).padStart(4, "0") : String.fromCharCode(c))) + "'";
}
export function strLit(s) {
  const t = s.length > 200 ? s.slice(0, 200) + "…" : s;
  return JSON.stringify(t);
}

export function prettyArgs(desc) {
  const { params } = parseDesc(desc);
  return "(" + params.map(typeName).join(", ") + ")";
}
/** Wie im JDK für NullPointerException-Meldungen: "String.length()", "java.util.List.size()" */
function methodLabel(owner, name, desc) {
  const o = owner.startsWith("java/lang/") && owner.indexOf("/", 10) < 0 ? owner.slice(10) : dotted(owner);
  return `${o}.${name}${prettyArgs(desc).replace(/ /g, "")}`;
}

export function methodTitle(m) {
  const cls = simpleName(m.cls.name);
  if (m.name === "<init>") return `${cls}.<init>${prettyArgs(m.desc)}  (Konstruktor)`;
  if (m.name === "<clinit>") return `${cls}.<clinit>()  (static-Initialisierung)`;
  return `${cls}.${m.name}${prettyArgs(m.desc)}`;
}
