// Instrumentiert die von javac erzeugten Klassendateien für den Schritt-Debugger.
//
// Vor jedem Eintrag der LineNumberTable wird Code eingefügt, der alle an dieser Stelle gültigen
// lokalen Variablen (laut LocalVariableTable, javac -g) an __Tracer.v(...) meldet und dann
// __Tracer.line(frame, zeile) aufruft. Am Methodenanfang steht __Tracer.enter(...), vor jedem
// return __Tracer.ret(...)/exit(...). Jede Klasse bekommt __dump() (Instanzfelder) und
// __statics() (statische Felder). Die StackMapTable wird verworfen; TeaVM braucht sie nicht.

import {
  parseClass, writeClass, parseCode, writeCode, parseLineNumbers, writeLineNumbers,
  parseLocalVars, writeLocalVars, decodeInstructions, rewrite, OP, Writer,
} from "./classfile.js";

const TRACER = "__Tracer";
const DUMPABLE = "__Tracer$Dumpable";
const ACC_STATIC = 0x0008, ACC_PUBLIC = 0x0001, ACC_INTERFACE = 0x0200, ACC_ABSTRACT = 0x0400;
const ACC_NATIVE = 0x0100, ACC_BRIDGE = 0x0040, ACC_SYNTHETIC = 0x1000, ACC_ENUM = 0x4000;
const ACC_PRIVATE = 0x0002, ACC_FINAL = 0x0010;

// ---- Typen ----

/** Deskriptor -> Kategorie für die Überladungen von v/f/ret: I J F D Z C B S A */
function kind(desc) {
  const c = desc[0];
  return c === "L" || c === "[" ? "A" : c;
}
const KIND_DESC = { I: "I", J: "J", F: "F", D: "D", Z: "Z", C: "C", B: "B", S: "S", A: "Ljava/lang/Object;" };
const LOAD = { I: OP.iload, Z: OP.iload, C: OP.iload, B: OP.iload, S: OP.iload, J: OP.lload, F: OP.fload, D: OP.dload, A: OP.aload };

/** Deskriptor oder Signatur -> lesbarer Java-Typ (ohne Paketnamen) */
export function prettyType(sig) {
  let i = 0;
  const prim = { B: "byte", C: "char", D: "double", F: "float", I: "int", J: "long", S: "short", Z: "boolean", V: "void" };
  function type() {
    const c = sig[i];
    if (c === "[") { i++; return type() + "[]"; }
    if (c === "T") { const e = sig.indexOf(";", i); const n = sig.slice(i + 1, e); i = e + 1; return n; }
    if (c === "*") { i++; return "?"; }
    if (c === "+") { i++; return "? extends " + type(); }
    if (c === "-") { i++; return "? super " + type(); }
    if (c === "L") {
      i++;
      let name = "";
      while (sig[i] !== ";" && sig[i] !== "<") name += sig[i++];
      let args = "";
      if (sig[i] === "<") {
        i++;
        const list = [];
        while (sig[i] !== ">") list.push(type());
        i++;
        args = "<" + list.join(", ") + ">";
      }
      // innere Klassen: Outer<..>.Inner
      while (sig[i] === ".") { i++; let n2 = ""; while (sig[i] !== ";" && sig[i] !== "<") n2 += sig[i++]; name += "$" + n2; }
      i++; // ;
      const simple = name.slice(name.lastIndexOf("/") + 1).replace(/\$/g, ".");
      return simple + args;
    }
    i++;
    return prim[c] ?? c;
  }
  try { return type(); } catch { return sig; }
}

/** Parametertypen und Rückgabetyp eines Methodendeskriptors */
function parseMethodDesc(desc) {
  const params = [];
  let i = 1;
  while (desc[i] !== ")") {
    const start = i;
    while (desc[i] === "[") i++;
    if (desc[i] === "L") i = desc.indexOf(";", i);
    i++;
    params.push(desc.slice(start, i));
  }
  return { params, ret: desc.slice(i + 1) };
}

// ---- Bytecode-Bausteine ----

class Code {
  constructor(cp) { this.cp = cp; this.w = new Writer(); }
  op(o) { this.w.u1(o); return this; }
  int(n) {
    if (n >= -1 && n <= 5) this.w.u1(0x03 + n);
    else if (n >= -128 && n <= 127) this.w.u1(0x10).u1(n);
    else if (n >= -32768 && n <= 32767) this.w.u1(0x11).u2(n);
    else this.w.u1(0x13).u2(this.cp.addInteger(n));
    return this;
  }
  local(op, slot) {
    if (slot <= 255) this.w.u1(op).u1(slot); else this.w.u1(OP.wide).u1(op).u2(slot);
    return this;
  }
  invokestatic(owner, name, desc) { this.w.u1(OP.invokestatic).u2(this.cp.addMethodref(owner, name, desc)); return this; }
  invokespecial(owner, name, desc) { this.w.u1(OP.invokespecial).u2(this.cp.addMethodref(owner, name, desc)); return this; }
  invokevirtual(owner, name, desc) { this.w.u1(OP.invokevirtual).u2(this.cp.addMethodref(owner, name, desc)); return this; }
  field(op, owner, name, desc) { this.w.u1(op).u2(this.cp.addFieldref(owner, name, desc)); return this; }
  newObj(cls) { this.w.u1(OP.new).u2(this.cp.addClass(cls)); return this; }
  bytes() { return this.w.result(); }
}

function codeAttr(cp, maxStack, maxLocals, bytes, extraAttrs = []) {
  return { name: "Code", data: writeCode({ maxStack, maxLocals, code: bytes, exceptions: [], attrs: extraAttrs }, cp) };
}

// ---- Hauptfunktion ----

/**
 * files: Map<Pfad, Uint8Array> aller Klassendateien (Programm + __Tracer).
 * Liefert { files: Map<Pfad, Uint8Array>, meta, mainClass } oder wirft einen Error mit verständlicher Meldung.
 */
export function instrument(files) {
  const classes = [];
  for (const [path, bytes] of files) {
    if (path.endsWith(".class")) classes.push({ path, cf: parseClass(bytes) });
  }
  const isTracer = n => n === TRACER || n.startsWith(TRACER + "$");
  const user = classes.filter(c => !isTracer(c.cf.thisClass));
  const tracer = classes.find(c => c.cf.thisClass === TRACER);
  if (!tracer) throw new Error("__Tracer.class fehlt");
  const userNames = new Set(user.map(c => c.cf.thisClass));

  const meta = { classes: [], methods: [], vars: [], fields: [] };
  const withStatics = [];

  for (const c of user) {
    const cf = c.cf, cp = cf.cp;
    const cid = meta.classes.length;
    meta.classes.push({ name: prettyType("L" + cf.thisClass + ";") });
    const isInterface = (cf.access & ACC_INTERFACE) !== 0;

    for (const m of cf.methods) {
      if (m.access & (ACC_ABSTRACT | ACC_NATIVE | ACC_BRIDGE)) continue;
      if ((m.access & ACC_SYNTHETIC) && !m.name.startsWith("lambda$")) continue;
      const code = m.attrs.find(a => a.name === "Code");
      if (!code) continue;
      instrumentMethod(cf, m, code, cid, meta);
    }

    if (!isInterface) {
      // __dump(): Instanzfelder melden
      const d = new Code(cp);
      if (cf.superClass && userNames.has(cf.superClass)) {
        d.op(OP.aload_0).invokespecial(cf.superClass, "__dump", "()V");
      }
      for (const f of cf.fields) {
        if (f.access & (ACC_STATIC | ACC_SYNTHETIC)) continue;
        const fid = meta.fields.length;
        meta.fields.push({ name: f.name, type: prettyType(signatureOf(f, cp) ?? f.desc) });
        const k = kind(f.desc);
        d.int(fid).op(OP.aload_0).field(OP.getfield, cf.thisClass, f.name, f.desc)
          .invokestatic(TRACER, "f", `(I${KIND_DESC[k]})V`);
      }
      d.op(OP.return);
      cf.methods.push({ access: ACC_PUBLIC, name: "__dump", desc: "()V", attrs: [codeAttr(cp, 4, 1, d.bytes())] });
      if (!cf.interfaces.includes(DUMPABLE)) cf.interfaces.push(DUMPABLE);

      // __statics(): statische Felder melden (ohne Konstanten und Enum-Werte)
      const s = new Code(cp);
      let n = 0;
      for (const f of cf.fields) {
        if (!(f.access & ACC_STATIC) || (f.access & (ACC_SYNTHETIC | ACC_ENUM))) continue;
        if ((f.access & ACC_FINAL) && f.attrs.some(a => a.name === "ConstantValue")) continue;
        const fid = meta.fields.length;
        meta.fields.push({ name: f.name, type: prettyType(signatureOf(f, cp) ?? f.desc), owner: meta.classes[cid].name });
        s.int(fid).field(OP.getstatic, cf.thisClass, f.name, f.desc)
          .invokestatic(TRACER, "f", `(I${KIND_DESC[kind(f.desc)]})V`);
        n++;
      }
      if (n > 0) {
        s.op(OP.return);
        cf.methods.push({ access: ACC_PUBLIC | ACC_STATIC, name: "__statics", desc: "()V", attrs: [codeAttr(cp, 3, 0, s.bytes())] });
        withStatics.push({ cid, cls: cf.thisClass });
      }
    }
  }

  // main-Methode suchen (Java 25: auch Instanz-main und main() ohne Parameter)
  const main = findMain(user);
  if (!main) {
    throw new Error("Keine main-Methode gefunden (erwartet z. B. public static void main(String[] args) oder void main()).");
  }

  // Platzhalter in __Tracer füllen
  patchTracer(tracer.cf, main, withStatics);

  const out = new Map(files);
  for (const c of classes) out.set(c.path, writeClass(c.cf));
  return { files: out, meta, mainClass: main.cls };
}

function signatureOf(member, cp) {
  const a = member.attrs.find(x => x.name === "Signature");
  return a ? cp.utf8((a.data[0] << 8) | a.data[1]) : null;
}

function findMain(user) {
  const ranked = [];
  for (const c of user) {
    for (const m of c.cf.methods) {
      if (m.name !== "main" || (m.access & ACC_PRIVATE) || (m.access & ACC_ABSTRACT)) continue;
      const isStatic = (m.access & ACC_STATIC) !== 0;
      let rank;
      if (m.desc === "([Ljava/lang/String;)V") rank = isStatic ? 0 : 2;
      else if (m.desc === "()V") rank = isStatic ? 1 : 3;
      else continue;
      if (!isStatic && (c.cf.access & (ACC_ABSTRACT | ACC_INTERFACE))) continue;
      // bevorzugt die Klasse Main
      ranked.push({ cls: c.cf.thisClass, desc: m.desc, isStatic, rank: rank + (c.cf.thisClass === "Main" ? 0 : 10) });
    }
  }
  ranked.sort((a, b) => a.rank - b.rank);
  return ranked[0] ?? null;
}

function patchTracer(cf, main, withStatics) {
  const cp = cf.cp;
  for (const m of cf.methods) {
    if (m.name === "userMain" && m.desc === "([Ljava/lang/String;)V") {
      const c = new Code(cp);
      if (main.isStatic) {
        if (main.desc !== "()V") c.op(OP.aload_0);
        c.invokestatic(main.cls, "main", main.desc);
      } else {
        c.newObj(main.cls).op(OP.dup).invokespecial(main.cls, "<init>", "()V");
        if (main.desc !== "()V") c.op(OP.aload_0);
        c.invokevirtual(main.cls, "main", main.desc);
      }
      c.op(OP.return);
      replaceCode(m, codeAttr(cp, 3, 1, c.bytes()));
    } else if (m.name === "statics" && m.desc === "(I)V") {
      const c = new Code(cp);
      for (const { cid, cls } of withStatics) {
        // iload_0; push cid; if_icmpne +7; invokestatic cls.__statics; return
        c.op(0x1a).int(cid).op(OP.if_icmpne);
        c.w.u2(7);
        c.invokestatic(cls, "__statics", "()V").op(OP.return);
      }
      c.op(OP.return);
      replaceCode(m, codeAttr(cp, 2, 1, c.bytes()));
    }
  }
}

function replaceCode(m, attr) {
  m.attrs = m.attrs.filter(a => a.name !== "Code");
  m.attrs.push(attr);
}

function methodDisplay(cf, m) {
  const cls = prettyType("L" + cf.thisClass + ";");
  const { params } = parseMethodDesc(m.desc);
  const args = params.map(prettyType).join(", ");
  if (m.name === "<init>") return `new ${cls}(${args})`;
  if (m.name === "<clinit>") return `${cls} (static-Init)`;
  const lam = /^lambda\$(.*)\$\d+$/.exec(m.name);
  if (lam) return `λ in ${cls}.${lam[1].replace(/^static\$/, "")}`;
  return `${cls}.${m.name}(${args})`;
}

function instrumentMethod(cf, m, codeAttrEntry, cid, meta) {
  const cp = cf.cp;
  const code = parseCode(codeAttrEntry.data, cp);
  const lines = [];
  let lvt = [], lvtt = [];
  for (const a of code.attrs) {
    if (a.name === "LineNumberTable") lines.push(...parseLineNumbers(a.data));
    else if (a.name === "LocalVariableTable") lvt.push(...parseLocalVars(a.data, cp));
    else if (a.name === "LocalVariableTypeTable") lvtt.push(...parseLocalVars(a.data, cp));
  }
  if (lines.length === 0) return; // ohne Zeilennummern gibt es nichts zu zeigen

  const mid = meta.methods.length;
  meta.methods.push({ cls: meta.classes[cid].name, name: m.name, display: methodDisplay(cf, m), returnsVoid: m.desc.endsWith(")V") });

  const frameSlot = code.maxLocals;
  // args von static main(String[]) ist praktisch immer leer und lenkt nur ab
  const isMainArgs = m.name === "main" && m.desc === "([Ljava/lang/String;)V" && (m.access & ACC_STATIC) !== 0;
  const instrs = decodeInstructions(code.code);
  const instrAt = new Set(instrs.map(i => i.pc));

  // Konstruktor: "this" erst nach dem Aufruf von super(...)/this(...) lesbar
  let thisReadyPc = -1;
  if (m.name === "<init>") {
    let pending = 0;
    for (const ins of instrs) {
      if (ins.op === OP.new) pending++;
      else if (ins.op === OP.invokespecial) {
        const ref = cp.memberRef((code.code[ins.pc + 1] << 8) | code.code[ins.pc + 2]);
        if (ref.name === "<init>") {
          if (pending > 0) pending--;
          else { thisReadyPc = ins.pc; break; }
        }
      }
    }
  }

  // Variablen-IDs
  const varIds = new Map();
  const varId = v => {
    const key = `${v.slot}:${v.name}:${v.start}`;
    if (!varIds.has(key)) {
      const sig = lvtt.find(t => t.slot === v.slot && t.start === v.start && t.name === v.name);
      varIds.set(key, meta.vars.length);
      meta.vars.push({ name: v.name, type: prettyType(sig ? sig.desc : v.desc) });
    }
    return varIds.get(key);
  };

  const insert = new Map();
  const append = (pc, bytes) => {
    const old = insert.get(pc);
    if (!old) { insert.set(pc, bytes); return; }
    const n = new Uint8Array(old.length + bytes.length); n.set(old); n.set(bytes, old.length); insert.set(pc, n);
  };

  // Methodenanfang
  append(0, new Code(cp).int(mid).int(cid).invokestatic(TRACER, "enter", "(II)I").local(OP.istore, frameSlot).bytes());

  // Zeilen
  const linePcs = new Map();
  for (const e of lines) if (instrAt.has(e.pc)) linePcs.set(e.pc, e.line);
  for (const [pc, line] of [...linePcs].sort((a, b) => a[0] - b[0])) {
    const c = new Code(cp);
    const live = lvt
      .filter(v => v.start <= pc && pc < v.start + v.length)
      .filter(v => !(isMainArgs && v.slot === 0))
      .filter(v => !(v.slot === 0 && v.name === "this" && pc <= thisReadyPc))
      .sort((a, b) => a.slot - b.slot);
    for (const v of live) {
      const k = kind(v.desc);
      c.int(varId(v)).local(LOAD[k], v.slot).invokestatic(TRACER, "v", `(I${KIND_DESC[k]})V`);
    }
    c.local(OP.iload, frameSlot).int(line).invokestatic(TRACER, "line", "(II)V");
    append(pc, c.bytes());
  }

  // Rücksprünge
  const retKind = kind(parseMethodDesc(m.desc).ret);
  for (const ins of instrs) {
    if (ins.op < OP.ireturn || ins.op > OP.return) continue;
    const c = new Code(cp);
    if (ins.op === OP.return) {
      c.local(OP.iload, frameSlot).invokestatic(TRACER, "exit", "(I)V");
    } else {
      const k = ins.op === OP.ireturn ? retKind : { [OP.lreturn]: "J", [OP.freturn]: "F", [OP.dreturn]: "D", [OP.areturn]: "A" }[ins.op];
      c.op(k === "J" || k === "D" ? OP.dup2 : OP.dup).local(OP.iload, frameSlot)
        .invokestatic(TRACER, "ret", `(${KIND_DESC[k]}I)V`);
    }
    append(ins.pc, c.bytes());
  }

  const { code: newCode, map } = rewrite(code.code, insert);
  const end = (start, length) => map(start + length) - map(start);

  const attrs = [];
  for (const a of code.attrs) {
    if (a.name === "LineNumberTable") {
      attrs.push({ name: a.name, data: writeLineNumbers(parseLineNumbers(a.data).filter(e => instrAt.has(e.pc)).map(e => ({ pc: map(e.pc), line: e.line }))) });
    } else if (a.name === "LocalVariableTable" || a.name === "LocalVariableTypeTable") {
      const list = parseLocalVars(a.data, cp).map(v => ({ ...v, start: map(v.start), length: end(v.start, v.length) }));
      attrs.push({ name: a.name, data: writeLocalVars(list, cp) });
    }
    // StackMapTable und Typ-Annotationen mit Bytecode-Positionen werden verworfen
  }

  code.code = newCode;
  code.exceptions = code.exceptions.map(e => ({ start: map(e.start), end: map(e.end), handler: map(e.handler), type: e.type }));
  code.maxStack += 4;
  code.maxLocals = frameSlot + 1;
  code.attrs = attrs;
  codeAttrEntry.data = writeCode(code, cp);
}
