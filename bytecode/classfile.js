// Leser für Java-Klassendateien (JVMS Kap. 4): Konstantenpool, Felder, Methoden, Code,
// Zeilennummern, lokale Variablen und Bootstrap-Methoden.

class Reader {
  constructor(bytes) { this.b = bytes; this.p = 0; this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  u1() { return this.b[this.p++]; }
  u2() { const v = this.dv.getUint16(this.p); this.p += 2; return v; }
  u4() { const v = this.dv.getUint32(this.p); this.p += 4; return v; }
  bytes(n) { const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
}

function decodeMUtf8(b) {
  let s = "";
  for (let i = 0; i < b.length;) {
    const x = b[i++];
    if (x < 0x80) s += String.fromCharCode(x);
    else if ((x & 0xe0) === 0xc0) s += String.fromCharCode(((x & 0x1f) << 6) | (b[i++] & 0x3f));
    else { const y = b[i++], z = b[i++]; s += String.fromCharCode(((x & 0x0f) << 12) | ((y & 0x3f) << 6) | (z & 0x3f)); }
  }
  return s;
}

export const CP = { Utf8: 1, Integer: 3, Float: 4, Long: 5, Double: 6, Class: 7, String: 8, Fieldref: 9, Methodref: 10,
  InterfaceMethodref: 11, NameAndType: 12, MethodHandle: 15, MethodType: 16, Dynamic: 17, InvokeDynamic: 18 };

export class ConstPool {
  constructor() { this.e = [null]; }

  static read(r) {
    const cp = new ConstPool();
    const n = r.u2();
    for (let i = 1; i < n; i++) {
      const tag = r.u1(), e = { tag };
      switch (tag) {
        case 1: e.value = decodeMUtf8(r.bytes(r.u2())); break;
        case 3: e.value = r.dv.getInt32(r.p); r.p += 4; break;
        case 4: e.value = r.dv.getFloat32(r.p); r.p += 4; break;
        case 5: e.value = r.dv.getBigInt64(r.p); r.p += 8; break;
        case 6: e.value = r.dv.getFloat64(r.p); r.p += 8; break;
        case 7: case 8: case 16: case 19: case 20: e.a = r.u2(); break;
        case 9: case 10: case 11: case 12: case 17: case 18: e.a = r.u2(); e.b = r.u2(); break;
        case 15: e.a = r.u1(); e.b = r.u2(); break;
        default: throw new Error("Unbekannter Konstantenpool-Eintrag " + tag);
      }
      cp.e.push(e);
      if (tag === 5 || tag === 6) { cp.e.push(null); i++; }
    }
    return cp;
  }

  tag(i) { return this.e[i].tag; }
  utf8(i) { return this.e[i].value; }
  className(i) { return this.utf8(this.e[i].a); }
  string(i) { return this.utf8(this.e[i].a); }
  nameAndType(i) { const e = this.e[i]; return { name: this.utf8(e.a), desc: this.utf8(e.b) }; }
  /** Field-/Method-/InterfaceMethodref -> { owner, name, desc } (zwischengespeichert) */
  ref(i) {
    const e = this.e[i];
    if (!e.cached) e.cached = { owner: this.className(e.a), ...this.nameAndType(e.b) };
    return e.cached;
  }
  methodHandle(i) { const e = this.e[i]; return { kind: e.a, ...this.ref(e.b) }; }
}

function readAttrs(r, cp) {
  const list = [];
  for (let n = r.u2(), i = 0; i < n; i++) {
    const name = cp.utf8(r.u2());
    list.push({ name, data: r.bytes(r.u4()) });
  }
  return list;
}

function parseLocalVars(data, cp) {
  const r = new Reader(data), list = [];
  for (let n = r.u2(), i = 0; i < n; i++) {
    list.push({ start: r.u2(), length: r.u2(), name: cp.utf8(r.u2()), desc: cp.utf8(r.u2()), slot: r.u2() });
  }
  return list;
}

function parseCode(data, cp) {
  const r = new Reader(data);
  const maxStack = r.u2(), maxLocals = r.u2();
  const code = r.bytes(r.u4()).slice();
  const exceptions = [];
  for (let n = r.u2(), i = 0; i < n; i++) exceptions.push({ start: r.u2(), end: r.u2(), handler: r.u2(), type: r.u2() });
  const lines = [], lvt = [], lvtt = [];
  for (const a of readAttrs(r, cp)) {
    if (a.name === "LineNumberTable") {
      const ar = new Reader(a.data);
      for (let n = ar.u2(), i = 0; i < n; i++) lines.push({ pc: ar.u2(), line: ar.u2() });
    } else if (a.name === "LocalVariableTable") lvt.push(...parseLocalVars(a.data, cp));
    else if (a.name === "LocalVariableTypeTable") lvtt.push(...parseLocalVars(a.data, cp));
  }
  lines.sort((a, b) => a.pc - b.pc);
  return { maxStack, maxLocals, code, exceptions, lines, lvt, lvtt };
}

function parseMembers(r, cp, withCode) {
  const list = [];
  for (let n = r.u2(), i = 0; i < n; i++) {
    const access = r.u2(), name = cp.utf8(r.u2()), desc = cp.utf8(r.u2());
    const m = { access, name, desc, code: null, constant: undefined, signature: null };
    for (const a of readAttrs(r, cp)) {
      if (a.name === "Code" && withCode) m.code = parseCode(a.data, cp);
      else if (a.name === "ConstantValue") m.constant = (a.data[0] << 8) | a.data[1];
      else if (a.name === "Signature") m.signature = cp.utf8((a.data[0] << 8) | a.data[1]);
    }
    list.push(m);
  }
  return list;
}

export function parseClass(bytes) {
  const r = new Reader(bytes);
  if (r.u4() !== 0xcafebabe) throw new Error("Keine Klassendatei");
  r.u2(); r.u2(); // Version
  const cp = ConstPool.read(r);
  const access = r.u2();
  const name = cp.className(r.u2());
  const superIdx = r.u2();
  const superName = superIdx ? cp.className(superIdx) : null;
  const interfaces = [];
  for (let n = r.u2(), i = 0; i < n; i++) interfaces.push(cp.className(r.u2()));
  const fields = parseMembers(r, cp, false);
  const methods = parseMembers(r, cp, true);
  let bootstrap = [], sourceFile = null;
  for (const a of readAttrs(r, cp)) {
    if (a.name === "BootstrapMethods") {
      const ar = new Reader(a.data);
      for (let n = ar.u2(), i = 0; i < n; i++) {
        const mh = ar.u2(), args = [];
        for (let k = ar.u2(), j = 0; j < k; j++) args.push(ar.u2());
        bootstrap.push({ mh, args });
      }
    } else if (a.name === "SourceFile") sourceFile = cp.utf8((a.data[0] << 8) | a.data[1]);
  }
  return { cp, access, name, superName, interfaces, fields, methods, bootstrap, sourceFile };
}

// ---- Befehle ----

const OPLEN = new Int8Array(256);
(() => {
  const set = (from, to, n) => { for (let i = from; i <= to; i++) OPLEN[i] = n; };
  OPLEN[0x10] = 1; OPLEN[0x11] = 2; OPLEN[0x12] = 1; OPLEN[0x13] = 2; OPLEN[0x14] = 2;
  set(0x15, 0x19, 1); set(0x36, 0x3a, 1); OPLEN[0x84] = 2;
  set(0x99, 0xa8, 2); OPLEN[0xa9] = 1;
  set(0xb2, 0xb8, 2); OPLEN[0xb9] = 4; OPLEN[0xba] = 4;
  OPLEN[0xbb] = 2; OPLEN[0xbc] = 1; OPLEN[0xbd] = 2; OPLEN[0xc0] = 2; OPLEN[0xc1] = 2;
  OPLEN[0xc5] = 3; OPLEN[0xc6] = 2; OPLEN[0xc7] = 2; OPLEN[0xc8] = 4; OPLEN[0xc9] = 4;
})();

export const s1 = (c, p) => (c[p] << 24) >> 24;
export const s2 = (c, p) => ((c[p] << 8) | c[p + 1]) << 16 >> 16;
export const u2 = (c, p) => (c[p] << 8) | c[p + 1];
export const s4 = (c, p) => (c[p] << 24) | (c[p + 1] << 16) | (c[p + 2] << 8) | c[p + 3];

/** Länge des Befehls an pc */
export function instrLength(code, pc) {
  const op = code[pc];
  if (op === 0xaa) { const p = (pc + 4) & ~3; return p - pc + 12 + 4 * (s4(code, p + 8) - s4(code, p + 4) + 1); }
  if (op === 0xab) { const p = (pc + 4) & ~3; return p - pc + 8 + 8 * s4(code, p + 4); }
  if (op === 0xc4) return code[pc + 1] === 0x84 ? 6 : 4;
  return 1 + OPLEN[op];
}

/** Zerlegt Bytecode in Befehle: [{ pc, op, len }] */
export function decodeInstructions(code) {
  const list = [];
  for (let pc = 0; pc < code.length;) {
    const len = instrLength(code, pc);
    list.push({ pc, op: code[pc], len });
    pc += len;
  }
  return list;
}
