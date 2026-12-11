// Minimaler Leser/Schreiber für Java-Klassendateien (JVMS Kap. 4).
// Der Konstantenpool bleibt roh erhalten; neue Einträge werden hinten angehängt.

class Reader {
  constructor(bytes) { this.b = bytes; this.p = 0; }
  u1() { return this.b[this.p++]; }
  u2() { const v = (this.b[this.p] << 8) | this.b[this.p + 1]; this.p += 2; return v; }
  u4() { const v = ((this.b[this.p] << 24) | (this.b[this.p + 1] << 16) | (this.b[this.p + 2] << 8) | this.b[this.p + 3]) >>> 0; this.p += 4; return v; }
  bytes(n) { const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
}

export class Writer {
  constructor() { this.buf = new Uint8Array(1024); this.len = 0; }
  #ensure(n) {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const nb = new Uint8Array(size); nb.set(this.buf.subarray(0, this.len)); this.buf = nb;
  }
  u1(v) { this.#ensure(1); this.buf[this.len++] = v & 0xff; return this; }
  u2(v) { this.#ensure(2); this.buf[this.len++] = (v >> 8) & 0xff; this.buf[this.len++] = v & 0xff; return this; }
  u4(v) { this.#ensure(4); for (let s = 24; s >= 0; s -= 8) this.buf[this.len++] = (v >>> s) & 0xff; return this; }
  bytes(a) { this.#ensure(a.length); this.buf.set(a, this.len); this.len += a.length; return this; }
  setU2(pos, v) { this.buf[pos] = (v >> 8) & 0xff; this.buf[pos + 1] = v & 0xff; }
  setU4(pos, v) { for (let i = 0; i < 4; i++) this.buf[pos + i] = (v >>> (24 - 8 * i)) & 0xff; }
  result() { return this.buf.slice(0, this.len); }
}

// "Modified UTF-8" (JVMS 4.4.7)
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
function encodeMUtf8(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 1 && c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return Uint8Array.from(out);
}

export class ConstPool {
  constructor() { this.entries = [null]; this.cache = new Map(); }

  static read(r) {
    const cp = new ConstPool();
    const count = r.u2();
    for (let i = 1; i < count; i++) {
      const start = r.p, tag = r.u1();
      const e = { tag };
      switch (tag) {
        case 1: { const n = r.u2(); e.value = decodeMUtf8(r.bytes(n)); break; }
        case 3: case 4: r.p += 4; break;
        case 5: case 6: r.p += 8; break;
        case 7: case 8: case 16: case 19: case 20: e.a = r.u2(); break;
        case 9: case 10: case 11: case 12: case 17: case 18: e.a = r.u2(); e.b = r.u2(); break;
        case 15: e.a = r.u1(); e.b = r.u2(); break;
        default: throw new Error("Unbekannter Konstantenpool-Tag " + tag);
      }
      e.raw = r.b.slice(start, r.p);
      cp.entries.push(e);
      if (tag === 5 || tag === 6) { cp.entries.push(null); i++; }
    }
    return cp;
  }

  write(w) {
    if (this.entries.length > 0xffff) throw new Error("Konstantenpool zu groß");
    w.u2(this.entries.length);
    for (let i = 1; i < this.entries.length; i++) if (this.entries[i]) w.bytes(this.entries[i].raw);
  }

  utf8(i) { return this.entries[i].value; }
  className(i) { return this.utf8(this.entries[i].a); }
  /** Methodref/Fieldref -> { owner, name, desc } */
  memberRef(i) {
    const e = this.entries[i], nt = this.entries[e.b];
    return { owner: this.className(e.a), name: this.utf8(nt.a), desc: this.utf8(nt.b) };
  }

  #add(key, raw, extra) {
    if (this.cache.has(key)) return this.cache.get(key);
    const idx = this.entries.length;
    this.entries.push({ ...extra, raw });
    this.cache.set(key, idx);
    return idx;
  }
  addUtf8(s) {
    // bestehende Einträge wiederverwenden
    const key = "u:" + s;
    if (!this.cache.has(key)) {
      for (let i = 1; i < this.entries.length; i++) {
        const e = this.entries[i];
        if (e && e.tag === 1 && e.value === s) { this.cache.set(key, i); return i; }
      }
    }
    const b = encodeMUtf8(s);
    const raw = new Uint8Array(3 + b.length);
    raw[0] = 1; raw[1] = b.length >> 8; raw[2] = b.length & 0xff; raw.set(b, 3);
    return this.#add(key, raw, { tag: 1, value: s });
  }
  #ref2(tag, a, b) { return Uint8Array.of(tag, a >> 8, a & 0xff, b >> 8, b & 0xff); }
  addClass(name) {
    const u = this.addUtf8(name);
    return this.#add("c:" + name, Uint8Array.of(7, u >> 8, u & 0xff), { tag: 7, a: u });
  }
  addNameAndType(name, desc) {
    const n = this.addUtf8(name), d = this.addUtf8(desc);
    return this.#add(`nt:${name}:${desc}`, this.#ref2(12, n, d), { tag: 12, a: n, b: d });
  }
  addMember(tag, owner, name, desc) {
    const c = this.addClass(owner), nt = this.addNameAndType(name, desc);
    return this.#add(`m${tag}:${owner}.${name}:${desc}`, this.#ref2(tag, c, nt), { tag, a: c, b: nt });
  }
  addMethodref(owner, name, desc) { return this.addMember(10, owner, name, desc); }
  addFieldref(owner, name, desc) { return this.addMember(9, owner, name, desc); }
  addInteger(v) {
    return this.#add("i:" + v, Uint8Array.of(3, (v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff), { tag: 3 });
  }
}

function readAttrs(r, cp) {
  const n = r.u2(), list = [];
  for (let i = 0; i < n; i++) {
    const name = cp.utf8(r.u2());
    const len = r.u4();
    list.push({ name, data: r.bytes(len).slice() });
  }
  return list;
}
function writeAttrs(w, cp, attrs) {
  w.u2(attrs.length);
  for (const a of attrs) { w.u2(cp.addUtf8(a.name)); w.u4(a.data.length); w.bytes(a.data); }
}

function readMembers(r, cp) {
  const n = r.u2(), list = [];
  for (let i = 0; i < n; i++) {
    const access = r.u2(), name = cp.utf8(r.u2()), desc = cp.utf8(r.u2());
    list.push({ access, name, desc, attrs: readAttrs(r, cp) });
  }
  return list;
}

export function parseClass(bytes) {
  const r = new Reader(bytes);
  if (r.u4() !== 0xcafebabe) throw new Error("Keine Klassendatei");
  const minor = r.u2(), major = r.u2();
  const cp = ConstPool.read(r);
  const access = r.u2();
  const thisClass = cp.className(r.u2());
  const superIdx = r.u2();
  const superClass = superIdx ? cp.className(superIdx) : null;
  const interfaces = [];
  for (let n = r.u2(), i = 0; i < n; i++) interfaces.push(cp.className(r.u2()));
  const fields = readMembers(r, cp);
  const methods = readMembers(r, cp);
  const attrs = readAttrs(r, cp);
  return { minor, major, cp, access, thisClass, superClass, interfaces, fields, methods, attrs };
}

export function writeClass(cf) {
  // Erst den Rumpf schreiben (dabei entstehen ggf. neue Pool-Einträge), dann den Pool davor.
  const cp = cf.cp, body = new Writer();
  body.u2(cf.access).u2(cp.addClass(cf.thisClass)).u2(cf.superClass ? cp.addClass(cf.superClass) : 0);
  body.u2(cf.interfaces.length);
  for (const i of cf.interfaces) body.u2(cp.addClass(i));
  for (const list of [cf.fields, cf.methods]) {
    body.u2(list.length);
    for (const m of list) {
      body.u2(m.access).u2(cp.addUtf8(m.name)).u2(cp.addUtf8(m.desc));
      writeAttrs(body, cp, m.attrs);
    }
  }
  writeAttrs(body, cp, cf.attrs);
  const w = new Writer();
  w.u4(0xcafebabe).u2(cf.minor).u2(cf.major);
  cp.write(w);
  w.bytes(body.result());
  return w.result();
}

// ---- Code-Attribut ----

export function parseCode(data, cp) {
  const r = new Reader(data);
  const maxStack = r.u2(), maxLocals = r.u2();
  const code = r.bytes(r.u4()).slice();
  const exceptions = [];
  for (let n = r.u2(), i = 0; i < n; i++) exceptions.push({ start: r.u2(), end: r.u2(), handler: r.u2(), type: r.u2() });
  const attrs = readAttrs(r, cp);
  return { maxStack, maxLocals, code, exceptions, attrs };
}

export function writeCode(c, cp) {
  const w = new Writer();
  w.u2(c.maxStack).u2(c.maxLocals).u4(c.code.length).bytes(c.code);
  w.u2(c.exceptions.length);
  for (const e of c.exceptions) w.u2(e.start).u2(e.end).u2(e.handler).u2(e.type);
  writeAttrs(w, cp, c.attrs);
  return w.result();
}

export function parseLineNumbers(data) {
  const r = new Reader(data), list = [];
  for (let n = r.u2(), i = 0; i < n; i++) list.push({ pc: r.u2(), line: r.u2() });
  return list;
}
export function writeLineNumbers(list) {
  const w = new Writer(); w.u2(list.length);
  for (const e of list) w.u2(e.pc).u2(e.line);
  return w.result();
}

/** LocalVariableTable und LocalVariableTypeTable haben dasselbe Format (desc bzw. signature). */
export function parseLocalVars(data, cp) {
  const r = new Reader(data), list = [];
  for (let n = r.u2(), i = 0; i < n; i++) {
    list.push({ start: r.u2(), length: r.u2(), name: cp.utf8(r.u2()), desc: cp.utf8(r.u2()), slot: r.u2() });
  }
  return list;
}
export function writeLocalVars(list, cp) {
  const w = new Writer(); w.u2(list.length);
  for (const v of list) w.u2(v.start).u2(v.length).u2(cp.addUtf8(v.name)).u2(cp.addUtf8(v.desc)).u2(v.slot);
  return w.result();
}

// ---- Befehle ----

// Operandenlänge je Opcode (ohne tableswitch/lookupswitch/wide), -1 = Sonderfall
const OPLEN = new Int8Array(256).fill(0);
(() => {
  const set = (from, to, n) => { for (let i = from; i <= to; i++) OPLEN[i] = n; };
  OPLEN[0x10] = 1; OPLEN[0x11] = 2; OPLEN[0x12] = 1; OPLEN[0x13] = 2; OPLEN[0x14] = 2;
  set(0x15, 0x19, 1); set(0x36, 0x3a, 1);
  OPLEN[0x84] = 2;
  set(0x99, 0xa8, 2); OPLEN[0xa9] = 1;
  OPLEN[0xaa] = -1; OPLEN[0xab] = -1;
  set(0xb2, 0xb8, 2); OPLEN[0xb9] = 4; OPLEN[0xba] = 4;
  OPLEN[0xbb] = 2; OPLEN[0xbc] = 1; OPLEN[0xbd] = 2; OPLEN[0xc0] = 2; OPLEN[0xc1] = 2;
  OPLEN[0xc4] = -1; OPLEN[0xc5] = 3; OPLEN[0xc6] = 2; OPLEN[0xc7] = 2; OPLEN[0xc8] = 4; OPLEN[0xc9] = 4;
})();

const s4 = (c, p) => (c[p] << 24) | (c[p + 1] << 16) | (c[p + 2] << 8) | c[p + 3];
const s2 = (c, p) => ((c[p] << 8) | c[p + 1]) << 16 >> 16;
const u2 = (c, p) => (c[p] << 8) | c[p + 1];

/** Zerlegt Bytecode in Befehle: [{ pc, op, len }] */
export function decodeInstructions(code) {
  const list = [];
  for (let pc = 0; pc < code.length;) {
    const op = code[pc];
    let len;
    if (op === 0xaa) {
      const p = (pc + 4) & ~3, lo = s4(code, p + 4), hi = s4(code, p + 8);
      len = p - pc + 12 + 4 * (hi - lo + 1);
    } else if (op === 0xab) {
      const p = (pc + 4) & ~3, n = s4(code, p + 4);
      len = p - pc + 8 + 8 * n;
    } else if (op === 0xc4) {
      len = code[pc + 1] === 0x84 ? 6 : 4;
    } else {
      len = 1 + OPLEN[op];
    }
    list.push({ pc, op, len });
    pc += len;
  }
  return list;
}

export const OP = {
  iload: 0x15, lload: 0x16, fload: 0x17, dload: 0x18, aload: 0x19,
  istore: 0x36, aload_0: 0x2a, dup: 0x59, dup2: 0x5c, new: 0xbb,
  ireturn: 0xac, lreturn: 0xad, freturn: 0xae, dreturn: 0xaf, areturn: 0xb0, return: 0xb1,
  getstatic: 0xb2, getfield: 0xb4, invokevirtual: 0xb6, invokespecial: 0xb7, invokestatic: 0xb8,
  if_icmpne: 0xa0, goto: 0xa7, wide: 0xc4,
};

/**
 * Baut den Bytecode neu auf und fügt vor ausgewählten Befehlen Code ein.
 * insert: Map oldPc -> Uint8Array (Code, der vor dem Befehl ausgeführt wird; Sprünge auf
 * den Befehl landen am Anfang des eingefügten Codes).
 * Liefert { code, map(oldPc) -> newPc }.
 */
export function rewrite(code, insert) {
  const instrs = decodeInstructions(code);
  const blockStart = new Map();   // oldPc -> newPc (Beginn des eingefügten Codes)
  const instrStart = new Map();   // oldPc -> newPc des Befehls selbst
  let npc = 0;
  for (const ins of instrs) {
    blockStart.set(ins.pc, npc);
    const pre = insert.get(ins.pc);
    if (pre) npc += pre.length;
    instrStart.set(ins.pc, npc);
    if (ins.op === 0xaa || ins.op === 0xab) {
      const pad = (4 - ((npc + 1) & 3)) & 3;
      const oldPad = (4 - ((ins.pc + 1) & 3)) & 3;
      npc += ins.len - oldPad + pad;
    } else npc += ins.len;
  }
  blockStart.set(code.length, npc);
  const map = pc => {
    const v = blockStart.get(pc);
    if (v === undefined) throw new Error("Ungültige Bytecode-Position " + pc);
    return v;
  };

  const out = new Uint8Array(npc);
  let w = 0;
  const put2 = v => { out[w++] = (v >> 8) & 0xff; out[w++] = v & 0xff; };
  const put4 = v => { for (let s = 24; s >= 0; s -= 8) out[w++] = (v >>> s) & 0xff; };
  for (const ins of instrs) {
    const pre = insert.get(ins.pc);
    if (pre) { out.set(pre, w); w += pre.length; }
    const here = w, op = ins.op, pc = ins.pc;
    if ((op >= 0x99 && op <= 0xa8) || op === 0xc6 || op === 0xc7) {
      const off = map(pc + s2(code, pc + 1)) - here;
      if (off < -32768 || off > 32767) throw new Error("Methode zu groß für die Instrumentierung");
      out[w++] = op; put2(off);
    } else if (op === 0xc8 || op === 0xc9) {
      out[w++] = op; put4(map(pc + s4(code, pc + 1)) - here);
    } else if (op === 0xaa || op === 0xab) {
      out[w++] = op;
      while ((w & 3) !== 0) out[w++] = 0;
      let p = (pc + 4) & ~3;
      put4(map(pc + s4(code, p)) - here);
      if (op === 0xaa) {
        const lo = s4(code, p + 4), hi = s4(code, p + 8);
        put4(lo); put4(hi);
        for (let i = 0; i <= hi - lo; i++) put4(map(pc + s4(code, p + 12 + 4 * i)) - here);
      } else {
        const n = s4(code, p + 4);
        put4(n);
        for (let i = 0; i < n; i++) {
          put4(s4(code, p + 8 + 8 * i));
          put4(map(pc + s4(code, p + 12 + 8 * i)) - here);
        }
      }
    } else {
      out.set(code.subarray(pc, pc + ins.len), w); w += ins.len;
    }
  }
  if (w !== npc) throw new Error("Interner Fehler beim Umschreiben des Bytecodes");
  return { code: out, map, instrs };
}

export { u2 as readU2 };
