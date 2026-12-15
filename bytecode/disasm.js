// Bytecode lesbar machen (ähnlich javap -c) und den nächsten Befehl auf Deutsch erklären.
import { decodeInstructions, s1, s2, u2, s4 } from "./classfile.js";
import { simpleName, typeName, prettyArgs, parseDesc, kindName } from "./jvm.js";

export const MNEMONIC = ("nop aconst_null iconst_m1 iconst_0 iconst_1 iconst_2 iconst_3 iconst_4 iconst_5 lconst_0 lconst_1 " +
  "fconst_0 fconst_1 fconst_2 dconst_0 dconst_1 bipush sipush ldc ldc_w ldc2_w iload lload fload dload aload iload_0 " +
  "iload_1 iload_2 iload_3 lload_0 lload_1 lload_2 lload_3 fload_0 fload_1 fload_2 fload_3 dload_0 dload_1 dload_2 " +
  "dload_3 aload_0 aload_1 aload_2 aload_3 iaload laload faload daload aaload baload caload saload istore lstore fstore " +
  "dstore astore istore_0 istore_1 istore_2 istore_3 lstore_0 lstore_1 lstore_2 lstore_3 fstore_0 fstore_1 fstore_2 " +
  "fstore_3 dstore_0 dstore_1 dstore_2 dstore_3 astore_0 astore_1 astore_2 astore_3 iastore lastore fastore dastore " +
  "aastore bastore castore sastore pop pop2 dup dup_x1 dup_x2 dup2 dup2_x1 dup2_x2 swap iadd ladd fadd dadd isub lsub " +
  "fsub dsub imul lmul fmul dmul idiv ldiv fdiv ddiv irem lrem frem drem ineg lneg fneg dneg ishl lshl ishr lshr iushr " +
  "lushr iand land ior lor ixor lxor iinc i2l i2f i2d l2i l2f l2d f2i f2l f2d d2i d2l d2f i2b i2c i2s lcmp fcmpl fcmpg " +
  "dcmpl dcmpg ifeq ifne iflt ifge ifgt ifle if_icmpeq if_icmpne if_icmplt if_icmpge if_icmpgt if_icmple if_acmpeq " +
  "if_acmpne goto jsr ret tableswitch lookupswitch ireturn lreturn freturn dreturn areturn return getstatic putstatic " +
  "getfield putfield invokevirtual invokespecial invokestatic invokeinterface invokedynamic new newarray anewarray " +
  "arraylength athrow checkcast instanceof monitorenter monitorexit wide multianewarray ifnull ifnonnull goto_w jsr_w").split(" ");

const T = { I: "int", J: "long", F: "float", D: "double", A: "Referenz" };
const typeOfOp = op => "IJFDA"[op];

/** Lokale Variable (Name) für Slot n an pc; bei store-Befehlen gilt der Bereich ab dem Folgebefehl. */
function varName(m, slot, pc, len) {
  for (const v of m.code.lvt) if (v.slot === slot && pc >= v.start - len && pc < v.start + v.length) return v.name;
  return null;
}

function constText(cp, idx) {
  const e = cp.e[idx];
  if (e.tag === 8) return JSON.stringify(cp.string(idx));
  if (e.tag === 7) return simpleName(cp.className(idx)) + ".class";
  if (e.tag === 5) return e.value + "L";
  if (e.tag === 4) return e.value + "f";
  return String(e.value);
}

/** Alle Befehle einer Methode: [{ pc, len, op, name, args, comment, target? }] */
export function disassemble(m) {
  const code = m.code.code, cp = m.cls.cf.cp;
  return decodeInstructions(code).map(({ pc, op, len }) => {
    let name = MNEMONIC[op] ?? "0x" + op.toString(16), args = "", comment = "", target = null;
    const local = (slot) => { const n = varName(m, slot, pc, len); comment = n ?? ""; };
    if (op >= 0x1a && op <= 0x2d) local((op - 0x1a) & 3);
    else if (op >= 0x3b && op <= 0x4e) local((op - 0x3b) & 3);
    else if ((op >= 0x15 && op <= 0x19) || (op >= 0x36 && op <= 0x3a)) { args = String(code[pc + 1]); local(code[pc + 1]); }
    else if (op === 0x10) args = String(s1(code, pc + 1));
    else if (op === 0x11) args = String(s2(code, pc + 1));
    else if (op === 0x12) args = constText(cp, code[pc + 1]);
    else if (op === 0x13 || op === 0x14) args = constText(cp, u2(code, pc + 1));
    else if (op === 0x84) { args = `${code[pc + 1]}, ${s1(code, pc + 2)}`; local(code[pc + 1]); }
    else if ((op >= 0x99 && op <= 0xa7) || op === 0xc6 || op === 0xc7) { target = pc + s2(code, pc + 1); args = "→ " + target; }
    else if (op === 0xc8) { target = pc + s4(code, pc + 1); args = "→ " + target; }
    else if (op >= 0xb2 && op <= 0xb5) {
      const r = cp.ref(u2(code, pc + 1));
      args = `${simpleName(r.owner)}.${r.name}`;
      comment = typeName(r.desc);
    } else if (op >= 0xb6 && op <= 0xb9) {
      const r = cp.ref(u2(code, pc + 1));
      args = `${simpleName(r.owner)}.${r.name}${prettyArgs(r.desc)}`;
      comment = typeName(parseDesc(r.desc).ret);
    } else if (op === 0xba) {
      const nt = cp.nameAndType(cp.e[u2(code, pc + 1)].b);
      args = nt.name === "makeConcatWithConstants" ? "String-Verkettung" : nt.name;
    } else if (op === 0xbb || op === 0xbd || op === 0xc0 || op === 0xc1) args = simpleName(cp.className(u2(code, pc + 1)));
    else if (op === 0xbc) args = typeName("    ZCFDBSIJ"[code[pc + 1]]);
    else if (op === 0xc5) args = `${typeName(cp.className(u2(code, pc + 1)))}, ${code[pc + 3]} Dim.`;
    else if (op === 0xaa || op === 0xab) args = "…";
    return { pc, len, op, name, args, comment, target };
  });
}

const CMP = { 0: "== 0", 1: "!= 0", 2: "< 0", 3: ">= 0", 4: "> 0", 5: "<= 0" };
const ICMP = ["==", "!=", "<", ">=", ">", "<="];
const ARITH = { 0x60: "+", 0x64: "-", 0x68: "*", 0x6c: "/", 0x70: "%" };

/** Erklärung des Befehls ins an Position pc, mit den aktuellen Werten (stack: Anzeigeeinträge). */
export function explain(m, ins, stack) {
  const op = ins.op, top = i => stack[stack.length - 1 - i]?.value?.text ?? "?";
  const v = ins.comment ? `der Variablen ${ins.comment}` : "der lokalen Variablen";
  if (op === 0x00) return "Tut nichts.";
  if (op === 0x01) return "Legt null auf den Operandenstapel.";
  if (op >= 0x02 && op <= 0x0f) return `Legt die Konstante ${ins.name.split("_")[1].replace("m1", "-1")} (${T[{ i: "I", l: "J", f: "F", d: "D" }[ins.name[0]]]}) auf den Stapel.`;
  if (op === 0x10 || op === 0x11 || (op >= 0x12 && op <= 0x14)) return `Legt die Konstante ${ins.args} auf den Stapel.`;
  if ((op >= 0x15 && op <= 0x19) || (op >= 0x1a && op <= 0x2d)) {
    const slot = op <= 0x19 ? ins.args : (op - 0x1a) & 3;
    return `Lädt den Wert ${v} (Slot ${slot}) auf den Stapel.` + (slot == 0 && ins.comment === "this" ? " Slot 0 ist in Instanzmethoden immer this." : "");
  }
  if (op >= 0x2e && op <= 0x35) return `Nimmt Index (${top(0)}) und Array-Referenz vom Stapel und legt das Element array[${top(0)}] auf den Stapel.`;
  if ((op >= 0x36 && op <= 0x3a) || (op >= 0x3b && op <= 0x4e)) {
    const slot = op <= 0x3a ? ins.args : (op - 0x3b) & 3;
    return `Nimmt den obersten Wert (${top(0)}) vom Stapel und speichert ihn in ${v} (Slot ${slot}).`;
  }
  if (op >= 0x4f && op <= 0x56) return `Nimmt Wert (${top(0)}), Index (${top(1)}) und Array vom Stapel und speichert array[${top(1)}] = ${top(0)}.`;
  if (op === 0x57) return "Wirft den obersten Wert vom Stapel weg.";
  if (op === 0x59) return `Verdoppelt den obersten Stapelwert (${top(0)}).` + (stack[stack.length - 1]?.uninit ? " Typisch nach new: eine Kopie geht an den Konstruktor, die andere bleibt als Ergebnis." : "");
  if (op === 0x5f) return "Vertauscht die beiden obersten Stapelwerte.";
  if (op >= 0x60 && op <= 0x73) {
    const base = op - ((op - 0x60) & 3), t = T[typeOfOp((op - 0x60) & 3)];
    return `Nimmt zwei ${t}-Werte vom Stapel und legt ${top(1)} ${ARITH[base]} ${top(0)} ab.` + (base === 0x6c && t === "int" ? " Ganzzahldivision: der Rest fällt weg." : "");
  }
  if (op >= 0x74 && op <= 0x77) return `Negiert den obersten Wert (${top(0)}).`;
  if (op >= 0x78 && op <= 0x7d) return `Bitverschiebung: ${top(1)} ${["<<", "<<", ">>", ">>", ">>>", ">>>"][op - 0x78]} ${top(0)}.`;
  if (op >= 0x7e && op <= 0x83) return `Bitweise ${["UND", "UND", "ODER", "ODER", "XOR", "XOR"][op - 0x7e]} der beiden obersten Werte.`;
  if (op === 0x84) { const [slot, inc] = ins.args.split(", "); return `Erhöht ${v} (Slot ${slot}) direkt um ${inc}, ohne den Stapel zu benutzen.`; }
  if (op >= 0x85 && op <= 0x93) {
    const names = { i: "int", l: "long", f: "float", d: "double", b: "byte", c: "char", s: "short" };
    return `Wandelt den obersten Wert (${top(0)}) von ${names[ins.name[0]]} in ${names[ins.name[2]]} um.`;
  }
  if (op >= 0x94 && op <= 0x98) return `Vergleicht ${top(1)} mit ${top(0)} und legt -1, 0 oder 1 ab.`;
  if (op >= 0x99 && op <= 0x9e) return `Nimmt ${top(0)} vom Stapel und springt zu ${ins.target}, falls der Wert ${CMP[op - 0x99]} ist; sonst weiter mit dem nächsten Befehl.`;
  if (op >= 0x9f && op <= 0xa4) return `Vergleicht ${top(1)} ${ICMP[op - 0x9f]} ${top(0)}. Falls wahr, Sprung zu ${ins.target}; sonst weiter. (javac dreht die Bedingung oft um: gesprungen wird, um den Block zu überspringen.)`;
  if (op === 0xa5 || op === 0xa6) return `Vergleicht zwei Referenzen (${top(1)} ${op === 0xa5 ? "==" : "!="} ${top(0)}): gleiches Objekt? Falls ja, Sprung zu ${ins.target}.`;
  if (op === 0xc6 || op === 0xc7) return `Springt zu ${ins.target}, falls ${top(0)} ${op === 0xc6 ? "" : "nicht "}null ist.`;
  if (op === 0xa7 || op === 0xc8) return `Springt zu Befehl ${ins.target}` + (ins.target < ins.pc ? " (zurück: Schleife)." : ".");
  if (op >= 0xac && op <= 0xb0) return `Beendet die Methode und gibt ${top(0)} an den Aufrufer zurück (landet dort auf dessen Stapel).`;
  if (op === 0xb1) return "Beendet die Methode (void); der Frame wird entfernt.";
  if (op === 0xb2) return `Liest das statische Feld ${ins.args} und legt den Wert auf den Stapel.`;
  if (op === 0xb3) return `Speichert ${top(0)} im statischen Feld ${ins.args}.`;
  if (op === 0xb4) return `Nimmt die Objekt-Referenz vom Stapel und legt das Feld ${ins.args.split(".").pop()} des Objekts auf den Stapel.`;
  if (op === 0xb5) return `Nimmt Wert (${top(0)}) und Objekt-Referenz vom Stapel und setzt das Feld ${ins.args.split(".").pop()}.`;
  if (op >= 0xb6 && op <= 0xb9) {
    const ctor = ins.args.includes(".<init>");
    const kind = { 0xb6: "virtuell (je nach Objekttyp)", 0xb7: ctor ? "den Konstruktor" : "direkt", 0xb8: "statisch", 0xb9: "über ein Interface" }[op];
    if (ctor) return `Ruft ${kind} ${ins.args.replace(".<init>", "")} auf. Argumente und das neue Objekt kommen vom Stapel.`;
    return `Ruft ${ins.args} ${kind} auf. Die Argumente${op === 0xb8 ? "" : " und das Objekt"} werden vom Stapel genommen` +
      (ins.comment !== "void" ? `, das Ergebnis (${ins.comment}) wird danach abgelegt.` : ".") +
      " Eigene Methoden bekommen einen neuen Frame.";
  }
  if (op === 0xba) return ins.args === "String-Verkettung" ? "Verkettet die Werte vom Stapel zu einem neuen String (so übersetzt javac den Operator + für Strings)." : `invokedynamic: ${ins.args}`;
  if (op === 0xbb) return `Legt ein neues ${ins.args}-Objekt an (Felder mit Standardwerten) und legt die Referenz auf den Stapel. Der Konstruktor läuft erst später mit invokespecial.`;
  if (op === 0xbc || op === 0xbd) return `Nimmt die Länge (${top(0)}) vom Stapel und legt ein neues ${ins.args}-Array an.`;
  if (op === 0xbe) return "Nimmt eine Array-Referenz vom Stapel und legt die Länge des Arrays ab.";
  if (op === 0xbf) return `Wirft die Ausnahme ${top(0)}. Die JVM sucht in der Ausnahmetabelle nach einem passenden catch.`;
  if (op === 0xc0) return `Prüft, ob ${top(0)} ein ${ins.args} ist (sonst ClassCastException).`;
  if (op === 0xc1) return `Prüft, ob ${top(0)} ein ${ins.args} ist, und legt 1 oder 0 ab.`;
  return ins.name;
}

export { kindName };
