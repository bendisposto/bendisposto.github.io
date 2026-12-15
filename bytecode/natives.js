// Minimaler Nachbau der Java-Bibliothek (Proof of Concept): nur das, was die Beispiele brauchen.
// Fehlt eine Klasse oder Methode, meldet die VM das verständlich ("gibt es in diesem Bytecode-Debugger nicht").
import { JString, JObject, Unsupported, dotted, simpleName } from "./jvm.js";

export function installNatives(vm) {
  const def = (name, sup, ifaces, methods = {}, statics = {}) => vm.defineNative(name, sup, ifaces, methods, statics);
  const npe = msg => vm.throwNew("java/lang/NullPointerException", msg ?? null);
  const jstr = o => (o === null ? npe() : o.value);
  const str = s => vm.str(s);
  const strHash = s => { let h = 0; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return h; };
  const argDesc = desc => desc.slice(1, desc.indexOf(")"));

  // ---- java.lang.Object, Class ----
  def("java/lang/Object", null, [], {
    "<init>()V": () => undefined,
    "hashCode()I": (vm, self) => vm.identityHash(self),
    "equals(Ljava/lang/Object;)Z": (vm, self, [o]) => (self === o ? 1 : 0),
    "toString()Ljava/lang/String;": (vm, self) =>
      str(dotted(self.cls.name) + "@" + (vm.callVirtual(self, "hashCode", "()I", []) >>> 0).toString(16)),
    "getClass()Ljava/lang/Class;": (vm, self) => vm.classObject(self.cls.name),
  });
  def("java/lang/Class", "java/lang/Object", [], {
    "getName()Ljava/lang/String;": (vm, self) => str(dotted(self.nat.name)),
    "getSimpleName()Ljava/lang/String;": (vm, self) => str(simpleName(self.nat.name).split(".").pop()),
  });
  def("java/lang/CharSequence", null, []);
  def("java/lang/Comparable", null, []);
  def("java/io/Serializable", null, []);
  def("java/lang/Cloneable", null, []);

  // ---- String ----
  const strIdx = (s, i) => {
    if (i < 0 || i >= s.length) vm.throwNew("java/lang/StringIndexOutOfBoundsException", `Index ${i} out of bounds for length ${s.length}`);
  };
  def("java/lang/String", "java/lang/Object", ["java/lang/CharSequence", "java/lang/Comparable"], {
    "<init>()V": (vm, self) => { self.value = ""; },
    "<init>(Ljava/lang/String;)V": (vm, self, [s]) => { self.value = jstr(s); },
    "length()I": (vm, self) => self.value.length,
    "isEmpty()Z": (vm, self) => (self.value.length === 0 ? 1 : 0),
    "charAt(I)C": (vm, self, [i]) => { strIdx(self.value, i); return self.value.charCodeAt(i); },
    "equals(Ljava/lang/Object;)Z": (vm, self, [o]) => (o instanceof JString && o.value === self.value ? 1 : 0),
    "hashCode()I": (vm, self) => strHash(self.value),
    "toString()Ljava/lang/String;": (vm, self) => self,
    "toUpperCase()Ljava/lang/String;": (vm, self) => str(self.value.toUpperCase()),
    "toLowerCase()Ljava/lang/String;": (vm, self) => str(self.value.toLowerCase()),
    "compareTo": (vm, self, [o]) => {
      const a = self.value, b = jstr(o);
      for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a.charCodeAt(i) - b.charCodeAt(i);
      return a.length - b.length;
    },
    "substring": (vm, self, [b, e]) => {
      const s = self.value;
      if (e === undefined) e = s.length;
      if (b < 0 || e > s.length || b > e) vm.throwNew("java/lang/StringIndexOutOfBoundsException", `begin ${b}, end ${e}, length ${s.length}`);
      return str(s.slice(b, e));
    },
    "indexOf": (vm, self, [x], desc) => self.value.indexOf(argDesc(desc) === "I" ? String.fromCharCode(x) : jstr(x)),
    "toCharArray()[C": (vm, self) => { const a = vm.newArray("[C", self.value.length); for (let i = 0; i < self.value.length; i++) a.data[i] = self.value.charCodeAt(i); return a; },
    "intern()Ljava/lang/String;": (vm, self) => vm.intern(self.value),
    "valueOf": (vm, self, [v], desc) => str(vm.stringOf(v, argDesc(desc))),
  });

  // ---- StringBuilder ----
  const sb = {
    "<init>()V": (vm, self) => { self.nat = { sb: "" }; },
    "<init>(Ljava/lang/String;)V": (vm, self, [s]) => { self.nat = { sb: jstr(s) }; },
    "append": (vm, self, [v], desc) => { self.nat.sb += vm.stringOf(v, argDesc(desc)); return self; },
    "toString()Ljava/lang/String;": (vm, self) => str(self.nat.sb),
    "length()I": (vm, self) => self.nat.sb.length,
    "reverse": (vm, self) => { self.nat.sb = [...self.nat.sb].reverse().join(""); return self; },
  };
  def("java/lang/StringBuilder", "java/lang/Object", ["java/lang/CharSequence"], sb);

  // ---- System.out ----
  const ps = stream => {
    const o = new JObject(vm, vm.loadClass("java/io/PrintStream"));
    o.nat = { stream };
    return o;
  };
  def("java/io/PrintStream", "java/lang/Object", [], {
    "println": (vm, self, [v], desc) => vm.write(self.nat.stream, (desc === "()V" ? "" : vm.stringOf(v, argDesc(desc))) + "\n"),
    "print": (vm, self, [v], desc) => vm.write(self.nat.stream, vm.stringOf(v, argDesc(desc))),
  });
  def("java/lang/System", "java/lang/Object", [], {
    "currentTimeMillis()J": vm => BigInt(vm.timeBase + vm.instructions),
    "exit(I)V": vm => vm.exit(),
  }, {
    out: { k: "A", v: ps("out"), desc: "Ljava/io/PrintStream;" },
    err: { k: "A", v: ps("err"), desc: "Ljava/io/PrintStream;" },
  });
  // Java 25: IO.println(...)
  def("java/lang/IO", "java/lang/Object", [], {
    "println": (vm, self, [v], desc) => vm.write("out", (desc === "()V" ? "" : vm.stringOf(v, argDesc(desc))) + "\n"),
    "print": (vm, self, [v], desc) => vm.write("out", vm.stringOf(v, argDesc(desc))),
  });

  // ---- Math ----
  def("java/lang/Math", "java/lang/Object", [], {
    "abs": (vm, s, [a]) => (typeof a === "bigint" ? (a < 0n ? BigInt.asIntN(64, -a) : a) : Number.isInteger(a) ? (a < 0 ? (-a) | 0 : a) : Math.abs(a)),
    "max": (vm, s, [a, b]) => (a > b ? a : b),
    "min": (vm, s, [a, b]) => (a < b ? a : b),
    "sqrt(D)D": (vm, s, [a]) => Math.sqrt(a),
    "pow(DD)D": (vm, s, [a, b]) => a ** b,
  });

  // ---- Integer (Boxing mit Cache -128..127 wie im JDK) ----
  const intCache = new Map();
  const boxInt = v => {
    if (v >= -128 && v <= 127 && intCache.has(v)) return intCache.get(v);
    const o = new JObject(vm, vm.loadClass("java/lang/Integer"));
    o.nat = { box: true, v, desc: "I" };
    if (v >= -128 && v <= 127) intCache.set(v, o);
    return o;
  };
  def("java/lang/Number", "java/lang/Object", []);
  def("java/lang/Integer", "java/lang/Number", ["java/lang/Comparable"], {
    "valueOf(I)Ljava/lang/Integer;": (vm, s, [v]) => boxInt(v),
    "intValue()I": (vm, self) => self.nat.v,
    "equals(Ljava/lang/Object;)Z": (vm, self, [o]) => (o !== null && o.nat?.box && o.cls === self.cls && o.nat.v === self.nat.v ? 1 : 0),
    "hashCode()I": (vm, self) => self.nat.v,
    "toString()Ljava/lang/String;": (vm, self) => str(String(self.nat.v)),
    "toString(I)Ljava/lang/String;": (vm, s, [v]) => str(String(v)),
    "parseInt(Ljava/lang/String;)I": (vm, s, [t]) => {
      const x = jstr(t);
      if (!/^[+-]?\d+$/.test(x) || Number(x) > 2147483647 || Number(x) < -2147483648) {
        vm.throwNew("java/lang/NumberFormatException", `For input string: "${x}"`);
      }
      return Number(x) | 0;
    },
  });

  // ---- Ausnahmen ----
  const initThrowable = (self, message, cause = null) => {
    self.nat = { message, cause, trace: vm.captureTrace() };
  };
  def("java/lang/Throwable", "java/lang/Object", ["java/io/Serializable"], {
    "<init>()V": (vm, self) => initThrowable(self, null),
    "<init>(Ljava/lang/String;)V": (vm, self, [m]) => initThrowable(self, m),
    "<init>(Ljava/lang/String;Ljava/lang/Throwable;)V": (vm, self, [m, c]) => initThrowable(self, m, c),
    "getMessage()Ljava/lang/String;": (vm, self) => self.nat?.message ?? null,
    "getCause()Ljava/lang/Throwable;": (vm, self) => self.nat?.cause ?? null,
    "toString()Ljava/lang/String;": (vm, self) => {
      const m = vm.callVirtual(self, "getMessage", "()Ljava/lang/String;", []);
      return str(dotted(self.cls.name) + (m !== null ? ": " + m.value : ""));
    },
    "printStackTrace()V": (vm, self) => {
      let t = vm.throwableString(self) + "\n";
      for (const l of self.nat?.trace ?? []) t += "\tat " + l + "\n";
      vm.write("err", t);
    },
  });
  const ex = (name, sup) => def(name, sup, [], {});
  ex("java/lang/Exception", "java/lang/Throwable");
  ex("java/lang/Error", "java/lang/Throwable");
  ex("java/lang/StackOverflowError", "java/lang/Error");
  ex("java/lang/RuntimeException", "java/lang/Exception");
  for (const n of ["ArithmeticException", "ArrayStoreException", "ClassCastException", "IllegalArgumentException",
    "IllegalStateException", "IndexOutOfBoundsException", "NegativeArraySizeException", "NullPointerException",
    "UnsupportedOperationException"]) ex("java/lang/" + n, "java/lang/RuntimeException");
  ex("java/lang/NumberFormatException", "java/lang/IllegalArgumentException");
  ex("java/lang/ArrayIndexOutOfBoundsException", "java/lang/IndexOutOfBoundsException");
  ex("java/lang/StringIndexOutOfBoundsException", "java/lang/IndexOutOfBoundsException");

  // ---- Hilfen für jvm.js ----
  vm.natives = {
    box(v, desc) {
      if (desc === "I" || desc === "S" || desc === "B") return boxInt(v);
      throw new Unsupported(`Boxing von ${desc} wird nicht unterstützt.`);
    },
    unbox(o) {
      if (!o.nat?.box) vm.throwNew("java/lang/ClassCastException", `class ${dotted(o.cls.name)} cannot be cast to a wrapper class`);
      return { v: o.nat.v, desc: o.nat.desc };
    },
    isBoxedInt: o => !!o.nat?.box,
    unboxRaw: o => o.nat.v,
    hashOfValue(v, desc) {
      if (desc.length === 1) return typeof v === "bigint" ? Number(BigInt.asIntN(32, v ^ (v >> 32n))) : v | 0;
      return v === null ? 0 : vm.callVirtual(v, "hashCode", "()I", []);
    },
    equalsObj: (a, b) => a === b || (a !== null && vm.callVirtual(a, "equals", "(Ljava/lang/Object;)Z", [b]) !== 0),
    /** Kurzanzeige für Werte, die nicht als eigenes Objekt gezeigt werden (Wrapper, Class) */
    inlineText(o) {
      if (o.nat?.box) return `Integer(${o.nat.v})`;
      if (o.cls.name === "java/lang/Class") return "class " + simpleName(o.nat.name);
      if (o.cls.name === "java/io/PrintStream") return o.nat.stream === "out" ? "System.out" : "System.err";
      return null;
    },
    /** Zusatzanzeige für Bibliotheksobjekte im Heap */
    heapView(o) {
      if (o.nat?.sb !== undefined) return { kind: "text", text: JSON.stringify(o.nat.sb) };
      if (o.nat && "trace" in o.nat) return { kind: "object", text: "message = " + (o.nat.message ? JSON.stringify(o.nat.message.value) : "null") };
      return null;
    },
  };
}

