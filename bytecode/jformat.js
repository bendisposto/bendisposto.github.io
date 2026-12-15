// Zahlen so formatieren, wie Java es tut (Double.toString, Float.toString, String.format).

/** Kürzeste Ziffernfolge, die den Wert eindeutig bestimmt: { digits, exp } mit Wert = 0.digits... × 10^(exp+1) */
function shortest(x, isFloat) {
  let s;
  if (isFloat) {
    for (let p = 1; p <= 9; p++) {
      s = x.toExponential(p - 1);
      if (Math.fround(Number(s)) === x) break;
    }
  } else s = x.toExponential();
  const [m, e] = s.split("e");
  return { digits: m.replace(".", ""), exp: Number(e) };
}

function javaFloating(d, isFloat) {
  if (Number.isNaN(d)) return "NaN";
  if (d === Infinity) return "Infinity";
  if (d === -Infinity) return "-Infinity";
  if (d === 0) return Object.is(d, -0) ? "-0.0" : "0.0";
  const sign = d < 0 ? "-" : "";
  const a = Math.abs(d);
  const { digits, exp } = shortest(a, isFloat);
  if (a >= 1e-3 && a < 1e7) {
    if (exp >= 0) {
      const int = digits.slice(0, exp + 1).padEnd(exp + 1, "0");
      return sign + int + "." + (digits.slice(exp + 1) || "0");
    }
    return sign + "0." + "0".repeat(-exp - 1) + digits;
  }
  return sign + digits[0] + "." + (digits.slice(1) || "0") + "E" + exp;
}

export const javaDouble = d => javaFloating(d, false);
export const javaFloat = f => javaFloating(f, true);

/** Rundet eine Dezimalziffernfolge (Wert = 0.digits × 10^(exp+1)) kaufmännisch auf n Nachkommastellen. */
function roundFixed(digits, exp, n) {
  // Ziffern vor dem Komma: exp+1
  let intLen = exp + 1;
  let all = digits;
  if (intLen <= 0) { all = "0".repeat(1 - intLen) + all; intLen = 1; }
  const need = intLen + n;
  all = all.padEnd(need + 1, "0");
  let keep = all.slice(0, need).split("").map(Number);
  if (Number(all[need]) >= 5) {
    let i = keep.length - 1;
    while (i >= 0) { if (keep[i] === 9) { keep[i] = 0; i--; } else { keep[i]++; break; } }
    if (i < 0) { keep.unshift(1); intLen++; }
  }
  const s = keep.join("");
  const int = s.slice(0, intLen).replace(/^0+(?=\d)/, "");
  return n > 0 ? int + "." + s.slice(intLen) : int;
}

function fixed(x, n) {
  if (x === 0) return n > 0 ? "0." + "0".repeat(n) : "0";
  const { digits, exp } = shortest(x, false);
  return roundFixed(digits, exp, n);
}

function sci(x, n, upper) {
  let digits = "0", exp = 0;
  if (x !== 0) ({ digits, exp } = shortest(x, false));
  const d = digits.padEnd(n + 2, "0").split("").map(Number);
  const keep = d.slice(0, n + 1);
  if (d[n + 1] >= 5) {
    let i = n;
    while (i >= 0 && keep[i] === 9) keep[i--] = 0;
    if (i >= 0) keep[i]++;
    else { keep.fill(0); keep[0] = 1; exp++; }
  }
  const mant = keep[0] + (n > 0 ? "." + keep.slice(1).join("") : "");
  const e = Math.abs(exp);
  return mant + (upper ? "E" : "e") + (exp < 0 ? "-" : "+") + String(e).padStart(2, "0");
}

function group(int) {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export class FormatError extends Error {
  constructor(javaClass, message) { super(message); this.javaClass = javaClass; }
}

/**
 * String.format für die üblichen Formate. args sind Java-Werte; conv liefert Helfer:
 * toStr(v) -> String, num(v) -> { kind: "int"|"long"|"float", value } | null, char(v), bool(v)
 */
export function javaFormat(fmt, args, conv) {
  const re = /%(\d+\$)?([-#+ 0,(]*)(\d+)?(\.\d+)?([a-zA-Z%])/g;
  let out = "", last = 0, ordinary = 0, m;
  while ((m = re.exec(fmt))) {
    out += fmt.slice(last, m.index);
    last = re.lastIndex;
    const [, argIdx, flags, widthS, precS, c] = m;
    const width = widthS ? Number(widthS) : 0;
    const prec = precS ? Number(precS.slice(1)) : -1;
    if (c === "n") { out += "\n"; continue; }
    if (c === "%") { out += "%".padStart(width); continue; }
    const idx = argIdx ? Number(argIdx.slice(0, -1)) - 1 : ordinary++;
    if (idx >= args.length) throw new FormatError("java/util/MissingFormatArgumentException", "Format specifier '" + m[0] + "'");
    const v = args[idx];
    let s;
    switch (c) {
      case "s": case "S":
        s = conv.toStr(v);
        if (prec >= 0) s = s.slice(0, prec);
        if (c === "S") s = s.toUpperCase();
        break;
      case "b": case "B": s = String(conv.bool(v)); if (c === "B") s = s.toUpperCase(); break;
      case "c": case "C": s = v === null ? "null" : conv.char(v); if (c === "C") s = s.toUpperCase(); break;
      case "d": case "x": case "X": case "o": {
        const n = conv.num(v);
        if (v === null) { s = "null"; break; }
        if (!n || n.kind === "float") throw new FormatError("java/util/IllegalFormatConversionException", `${c} != ${conv.typeName(v)}`);
        let big = BigInt(n.value);
        if (c === "d") {
          const neg = big < 0n;
          s = (neg ? -big : big).toString();
          if (flags.includes(",")) s = group(s);
          if (neg) s = flags.includes("(") ? "(" + s + ")" : "-" + s;
          else if (flags.includes("+")) s = "+" + s;
          else if (flags.includes(" ")) s = " " + s;
        } else {
          if (big < 0n) big = BigInt.asUintN(n.kind === "long" ? 64 : 32, big);
          s = big.toString(c === "o" ? 8 : 16);
          if (flags.includes("#")) s = (c === "o" ? "0" : "0x") + s;
          if (c === "X") s = s.toUpperCase();
        }
        break;
      }
      case "f": case "e": case "E": case "g": {
        if (v === null) { s = "null"; break; }
        const n = conv.num(v);
        if (!n || n.kind !== "float") throw new FormatError("java/util/IllegalFormatConversionException", `${c} != ${conv.typeName(v)}`);
        const x = n.value;
        if (Number.isNaN(x) || !Number.isFinite(x)) { s = Number.isNaN(x) ? "NaN" : (x > 0 ? "Infinity" : "-Infinity"); break; }
        const a = Math.abs(x), p = prec < 0 ? 6 : prec;
        if (c === "f") { s = fixed(a, p); if (flags.includes(",")) { const [i, f] = s.split("."); s = group(i) + (f !== undefined ? "." + f : ""); } }
        else if (c === "g") s = (a >= 1e-4 && a < 10 ** Math.max(p, 1)) ? fixed(a, Math.max(0, Math.max(p, 1) - 1 - Math.floor(Math.log10(a || 1)))) : sci(a, Math.max(p, 1) - 1, false);
        else s = sci(a, p, c === "E");
        const neg = x < 0 || Object.is(x, -0);
        if (neg) s = flags.includes("(") ? "(" + s + ")" : "-" + s;
        else if (flags.includes("+")) s = "+" + s;
        else if (flags.includes(" ")) s = " " + s;
        break;
      }
      case "h": s = v === null ? "null" : (conv.hash(v) >>> 0).toString(16); break;
      default:
        throw new FormatError("java/util/UnknownFormatConversionException", "Conversion = '" + c + "'");
    }
    if (s.length < width) {
      if (flags.includes("-")) s = s.padEnd(width);
      else if (flags.includes("0") && "dxXofeEg".includes(c)) {
        const signLen = /^[-+ (]/.test(s) ? 1 : 0;
        s = s.slice(0, signLen) + s.slice(signLen).padStart(width - signLen, "0");
      } else s = s.padStart(width);
    }
    out += s;
  }
  return out + fmt.slice(last);
}
