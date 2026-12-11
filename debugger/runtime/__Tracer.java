import java.util.ArrayList;
import java.util.Collection;
import java.util.IdentityHashMap;
import java.util.Map;
import org.teavm.jso.JSBody;

/**
 * Laufzeitteil des Schritt-Debuggers. Wird zusammen mit dem Programm übersetzt, aber selbst nicht
 * instrumentiert. Der instrumentierte Bytecode ruft vor jeder Zeile v(...) für jede sichtbare Variable
 * und dann line(...) auf. line(...) schreibt den kompletten Zustand (Aufrufstapel, Variablen, erreichbare
 * Objekte, statische Felder) als JSON an JavaScript.
 *
 * userMain(...) und statics(...) sind Platzhalter; ihr Rumpf wird von instrument.js ersetzt.
 */
public final class __Tracer {
    private __Tracer() {
    }

    /** Wird von instrument.js in jede Klasse des Programms eingebaut (Methode __dump()). */
    public interface Dumpable {
        void __dump();
    }

    static final class StepLimit extends Error {
        StepLimit() {
            super("Schrittlimit erreicht");
        }
    }

    /** Bereits formatierter primitiver Wert. */
    static final class P {
        final String s;

        P(String s) {
            this.s = s;
        }
    }

    private static final int MAX_DEPTH = 1000;
    private static final int MAX_OBJECTS = 150;
    private static final int MAX_ELEMENTS = 60;
    private static final int MAX_STRING = 300;

    private static int maxSteps;
    private static int steps;
    private static boolean busy;

    // Aufrufstapel
    private static int depth;
    private static final int[] fMethod = new int[MAX_DEPTH];
    private static final int[] fLine = new int[MAX_DEPTH];
    private static final int[][] fIds = new int[MAX_DEPTH][];
    private static final Object[][] fVals = new Object[MAX_DEPTH][];
    private static final int[] fN = new int[MAX_DEPTH];

    // Variablen, die vor dem nächsten line(...) gemeldet werden
    private static int pn;
    private static int[] pIds = new int[64];
    private static Object[] pVals = new Object[64];

    // Klassen, deren statische Felder angezeigt werden (Klasse wurde bereits benutzt)
    private static boolean[] classSeen = new boolean[64];
    private static int[] seenList = new int[64];
    private static int seenN;

    // Rückgabewert der zuletzt beendeten Methode
    private static boolean hasRet;
    private static int retMethod;
    private static Object retVal;
    private static boolean retVoid;

    // Objekt-Identitäten bleiben über alle Schritte stabil
    private static final IdentityHashMap<Object, Integer> ids = new IdentityHashMap<>();
    private static int nextId = 1;

    // Puffer für die Serialisierung eines Schritts
    private static StringBuilder out;
    private static ArrayList<Object> queue;
    private static IdentityHashMap<Object, Boolean> queued;
    private static StringBuilder fieldOut;
    private static boolean firstField;

    @JSBody(params = "json", script = "globalThis.__dbgEvent(json);")
    private static native void send(String json);

    @JSBody(script = "return globalThis.__dbgMaxSteps || 5000;")
    private static native int readMaxSteps();

    // ---- Einstieg ----

    public static void main(String[] args) {
        maxSteps = readMaxSteps();
        try {
            userMain(args);
            finish("{\"end\":\"ok\"", null);
        } catch (StepLimit e) {
            finish("{\"end\":\"limit\"", null);
        } catch (Throwable t) {
            finish("{\"end\":\"exception\"", t);
        }
    }

    /** Platzhalter: ruft die main-Methode des Programms auf (Rumpf wird erzeugt). */
    static void userMain(String[] args) {
    }

    /** Platzhalter: ruft __statics() der Klasse mit der Nummer cid auf (Rumpf wird erzeugt). */
    static void statics(int cid) {
    }

    private static void finish(String head, Throwable t) {
        busy = false;
        String msg = null;
        if (t != null) {
            try {
                msg = t.toString();
            } catch (Throwable e) {
                msg = t.getClass().getName();
            }
        }
        StringBuilder sb = new StringBuilder(head);
        if (msg != null) {
            sb.append(",\"msg\":");
            jsonString(sb, msg);
        }
        sb.append(",\"steps\":").append(steps).append('}');
        // Zustand im Moment der Ausnahme als letzter Schritt
        if (t != null && depth > 0 && steps <= maxSteps) {
            emit(msg);
        }
        send(sb.toString());
    }

    // ---- Aufrufe aus dem instrumentierten Code ----

    public static int enter(int mid, int cid) {
        if (busy || depth >= MAX_DEPTH) {
            return -1;
        }
        int fd = depth++;
        fMethod[fd] = mid;
        fLine[fd] = 0;
        fN[fd] = 0;
        pn = 0;
        if (cid >= classSeen.length) {
            boolean[] n = new boolean[cid * 2 + 1];
            System.arraycopy(classSeen, 0, n, 0, classSeen.length);
            classSeen = n;
        }
        if (!classSeen[cid]) {
            classSeen[cid] = true;
            if (seenN == seenList.length) {
                int[] n = new int[seenN * 2];
                System.arraycopy(seenList, 0, n, 0, seenN);
                seenList = n;
            }
            seenList[seenN++] = cid;
        }
        return fd;
    }

    public static void line(int fd, int line) {
        if (busy || fd < 0) {
            pn = 0;
            return;
        }
        depth = fd + 1;
        fLine[fd] = line;
        if (fIds[fd] == null || fIds[fd].length < pn) {
            fIds[fd] = new int[Math.max(pn, 8)];
            fVals[fd] = new Object[Math.max(pn, 8)];
        }
        System.arraycopy(pIds, 0, fIds[fd], 0, pn);
        System.arraycopy(pVals, 0, fVals[fd], 0, pn);
        for (int i = pn; i < fN[fd]; i++) {
            fVals[fd][i] = null;
        }
        fN[fd] = pn;
        pn = 0;
        if (++steps > maxSteps) {
            throw new StepLimit();
        }
        emit(null);
    }

    public static void exit(int fd) {
        if (busy || fd < 0) {
            return;
        }
        depth = fd;
        hasRet = true;
        retVoid = true;
        retMethod = fMethod[fd];
        retVal = null;
    }

    private static void setRet(int fd, Object v) {
        if (busy || fd < 0) {
            return;
        }
        exit(fd);
        retVoid = false;
        retVal = v;
    }

    public static void ret(int v, int fd) {
        setRet(fd, new P(String.valueOf(v)));
    }

    public static void ret(long v, int fd) {
        setRet(fd, new P(String.valueOf(v)));
    }

    public static void ret(float v, int fd) {
        setRet(fd, new P(String.valueOf(v)));
    }

    public static void ret(double v, int fd) {
        setRet(fd, new P(String.valueOf(v)));
    }

    public static void ret(boolean v, int fd) {
        setRet(fd, new P(String.valueOf(v)));
    }

    public static void ret(char v, int fd) {
        setRet(fd, new P(charLiteral(v)));
    }

    public static void ret(byte v, int fd) {
        setRet(fd, new P(String.valueOf(v)));
    }

    public static void ret(short v, int fd) {
        setRet(fd, new P(String.valueOf(v)));
    }

    public static void ret(Object v, int fd) {
        setRet(fd, v == null ? NULL : v);
    }

    private static final Object NULL = new Object();

    private static void push(int id, Object v) {
        if (busy) {
            return;
        }
        if (pn == pIds.length) {
            int[] ni = new int[pn * 2];
            Object[] nv = new Object[pn * 2];
            System.arraycopy(pIds, 0, ni, 0, pn);
            System.arraycopy(pVals, 0, nv, 0, pn);
            pIds = ni;
            pVals = nv;
        }
        pIds[pn] = id;
        pVals[pn] = v;
        pn++;
    }

    public static void v(int id, int x) {
        push(id, new P(String.valueOf(x)));
    }

    public static void v(int id, long x) {
        push(id, new P(String.valueOf(x)));
    }

    public static void v(int id, float x) {
        push(id, new P(String.valueOf(x)));
    }

    public static void v(int id, double x) {
        push(id, new P(String.valueOf(x)));
    }

    public static void v(int id, boolean x) {
        push(id, new P(String.valueOf(x)));
    }

    public static void v(int id, char x) {
        push(id, new P(charLiteral(x)));
    }

    public static void v(int id, byte x) {
        push(id, new P(String.valueOf(x)));
    }

    public static void v(int id, short x) {
        push(id, new P(String.valueOf(x)));
    }

    public static void v(int id, Object x) {
        push(id, x);
    }

    // Felder: aus __dump() (Instanzfelder) und __statics() (statische Felder)

    private static void field(int id, Object v) {
        if (fieldOut == null) {
            return;
        }
        if (!firstField) {
            fieldOut.append(',');
        }
        firstField = false;
        fieldOut.append('[').append(id).append(',');
        value(fieldOut, v);
        fieldOut.append(']');
    }

    public static void f(int id, int x) {
        field(id, new P(String.valueOf(x)));
    }

    public static void f(int id, long x) {
        field(id, new P(String.valueOf(x)));
    }

    public static void f(int id, float x) {
        field(id, new P(String.valueOf(x)));
    }

    public static void f(int id, double x) {
        field(id, new P(String.valueOf(x)));
    }

    public static void f(int id, boolean x) {
        field(id, new P(String.valueOf(x)));
    }

    public static void f(int id, char x) {
        field(id, new P(charLiteral(x)));
    }

    public static void f(int id, byte x) {
        field(id, new P(String.valueOf(x)));
    }

    public static void f(int id, short x) {
        field(id, new P(String.valueOf(x)));
    }

    public static void f(int id, Object x) {
        field(id, x);
    }

    // ---- Serialisierung ----

    private static void emit(String exception) {
        busy = true;
        try {
            out = new StringBuilder();
            queue = new ArrayList<>();
            queued = new IdentityHashMap<>();
            out.append("{\"d\":[");
            for (int fd = 0; fd < depth; fd++) {
                if (fd > 0) {
                    out.append(',');
                }
                out.append('[').append(fMethod[fd]).append(',').append(fLine[fd]).append(",[");
                for (int i = 0; i < fN[fd]; i++) {
                    if (i > 0) {
                        out.append(',');
                    }
                    out.append('[').append(fIds[fd][i]).append(',');
                    value(out, fVals[fd][i]);
                    out.append(']');
                }
                out.append("]]");
            }
            out.append("],\"s\":[");
            fieldOut = out;
            firstField = true;
            for (int i = 0; i < seenN; i++) {
                try {
                    statics(seenList[i]);
                } catch (Throwable e) {
                    // Klasse noch nicht vollständig initialisiert o. Ä.: Felder weglassen
                }
            }
            fieldOut = null;
            out.append(']');
            if (hasRet) {
                out.append(",\"r\":[").append(retMethod).append(',');
                if (retVoid) {
                    out.append("null");
                } else {
                    value(out, retVal == NULL ? null : retVal);
                }
                out.append(']');
                hasRet = false;
            }
            if (exception != null) {
                out.append(",\"x\":");
                jsonString(out, exception);
            }
            out.append(",\"h\":[");
            for (int i = 0; i < queue.size(); i++) {
                if (i > 0) {
                    out.append(',');
                }
                object(queue.get(i));
            }
            out.append("]}");
            send(out.toString());
        } finally {
            out = null;
            queue = null;
            queued = null;
            busy = false;
        }
    }

    /** Wert als JSON: String = fertige Anzeige, Zahl = Verweis auf Objekt-ID, null = null. */
    private static void value(StringBuilder sb, Object v) {
        if (v == null) {
            sb.append("null");
        } else if (v instanceof P) {
            jsonString(sb, ((P) v).s);
        } else if (v instanceof String) {
            jsonString(sb, stringLiteral((String) v));
        } else if (v instanceof Character) {
            jsonString(sb, charLiteral((Character) v));
        } else if (v instanceof Integer || v instanceof Long || v instanceof Double || v instanceof Float
                || v instanceof Short || v instanceof Byte || v instanceof Boolean) {
            jsonString(sb, String.valueOf(v));
        } else if (v instanceof Enum<?>) {
            Enum<?> e = (Enum<?>) v;
            jsonString(sb, simpleName(e.getDeclaringClass().getName()) + "." + e.name());
        } else {
            Integer id = ids.get(v);
            if (id == null) {
                id = nextId++;
                ids.put(v, id);
            }
            if (queued.size() < MAX_OBJECTS && !queued.containsKey(v)) {
                queued.put(v, Boolean.TRUE);
                queue.add(v);
            }
            sb.append(id.intValue());
        }
    }

    private static void object(Object o) {
        StringBuilder sb = out;
        sb.append('[').append(ids.get(o).intValue()).append(',');
        if (o instanceof Object[]) {
            Object[] a = (Object[]) o;
            jsonString(sb, typeName(o));
            sb.append(",\"a\",").append(a.length).append(",[");
            for (int i = 0; i < a.length && i < MAX_ELEMENTS; i++) {
                if (i > 0) {
                    sb.append(',');
                }
                value(sb, a[i]);
            }
            sb.append("]]");
            return;
        }
        if (o instanceof int[] || o instanceof long[] || o instanceof double[] || o instanceof float[]
                || o instanceof boolean[] || o instanceof char[] || o instanceof byte[] || o instanceof short[]) {
            primitiveArray(sb, o);
            return;
        }
        String cls = simpleName(o.getClass().getName());
        if (o instanceof Dumpable) {
            jsonString(sb, cls);
            sb.append(",\"o\",[");
            StringBuilder saved = fieldOut;
            boolean savedFirst = firstField;
            fieldOut = sb;
            firstField = true;
            try {
                ((Dumpable) o).__dump();
            } catch (Throwable e) {
                // ignorieren
            }
            fieldOut = saved;
            firstField = savedFirst;
            sb.append(']');
            if (o instanceof Throwable) {
                sb.append(',');
                jsonString(sb, safeToString(o));
            }
            sb.append(']');
            return;
        }
        if (o instanceof Map<?, ?>) {
            Map<?, ?> m = (Map<?, ?>) o;
            jsonString(sb, cls);
            sb.append(",\"m\",").append(m.size()).append(",[");
            int i = 0;
            try {
                for (Map.Entry<?, ?> e : m.entrySet()) {
                    if (i >= MAX_ELEMENTS) {
                        break;
                    }
                    if (i++ > 0) {
                        sb.append(',');
                    }
                    sb.append('[');
                    value(sb, e.getKey());
                    sb.append(',');
                    value(sb, e.getValue());
                    sb.append(']');
                }
            } catch (Throwable e) {
                // ignorieren
            }
            sb.append("]]");
            return;
        }
        if (o instanceof Collection<?>) {
            Collection<?> c = (Collection<?>) o;
            jsonString(sb, cls);
            sb.append(",\"l\",").append(c.size()).append(",[");
            int i = 0;
            try {
                for (Object e : c) {
                    if (i >= MAX_ELEMENTS) {
                        break;
                    }
                    if (i++ > 0) {
                        sb.append(',');
                    }
                    value(sb, e);
                }
            } catch (Throwable e) {
                // ignorieren
            }
            sb.append("]]");
            return;
        }
        jsonString(sb, cls.contains("$lambda$") ? "Lambda" : cls);
        sb.append(",\"t\",");
        jsonString(sb, o instanceof CharSequence ? stringLiteral(safeToString(o)) : safeToString(o));
        sb.append(']');
    }

    private static void primitiveArray(StringBuilder sb, Object o) {
        int n;
        String type;
        if (o instanceof int[]) {
            n = ((int[]) o).length;
            type = "int[]";
        } else if (o instanceof long[]) {
            n = ((long[]) o).length;
            type = "long[]";
        } else if (o instanceof double[]) {
            n = ((double[]) o).length;
            type = "double[]";
        } else if (o instanceof float[]) {
            n = ((float[]) o).length;
            type = "float[]";
        } else if (o instanceof boolean[]) {
            n = ((boolean[]) o).length;
            type = "boolean[]";
        } else if (o instanceof char[]) {
            n = ((char[]) o).length;
            type = "char[]";
        } else if (o instanceof byte[]) {
            n = ((byte[]) o).length;
            type = "byte[]";
        } else {
            n = ((short[]) o).length;
            type = "short[]";
        }
        jsonString(sb, type);
        sb.append(",\"a\",").append(n).append(",[");
        for (int i = 0; i < n && i < MAX_ELEMENTS; i++) {
            if (i > 0) {
                sb.append(',');
            }
            String s;
            if (o instanceof int[]) {
                s = String.valueOf(((int[]) o)[i]);
            } else if (o instanceof long[]) {
                s = String.valueOf(((long[]) o)[i]);
            } else if (o instanceof double[]) {
                s = String.valueOf(((double[]) o)[i]);
            } else if (o instanceof float[]) {
                s = String.valueOf(((float[]) o)[i]);
            } else if (o instanceof boolean[]) {
                s = String.valueOf(((boolean[]) o)[i]);
            } else if (o instanceof char[]) {
                s = charLiteral(((char[]) o)[i]);
            } else if (o instanceof byte[]) {
                s = String.valueOf(((byte[]) o)[i]);
            } else {
                s = String.valueOf(((short[]) o)[i]);
            }
            jsonString(sb, s);
        }
        sb.append("]]");
    }

    private static String typeName(Object array) {
        String n = array.getClass().getName();
        int dims = 0;
        while (dims < n.length() && n.charAt(dims) == '[') {
            dims++;
        }
        String base = n.substring(dims);
        if (base.startsWith("L") && base.endsWith(";")) {
            base = simpleName(base.substring(1, base.length() - 1));
        }
        StringBuilder sb = new StringBuilder(base);
        for (int i = 0; i < dims; i++) {
            sb.append("[]");
        }
        return sb.toString();
    }

    private static String simpleName(String n) {
        int i = n.lastIndexOf('.');
        return (i >= 0 ? n.substring(i + 1) : n).replace('$', '.');
    }

    private static String safeToString(Object o) {
        try {
            return String.valueOf(o);
        } catch (Throwable e) {
            return simpleName(o.getClass().getName());
        }
    }

    private static String charLiteral(char c) {
        return "'" + escape(c, '\'') + "'";
    }

    private static String stringLiteral(String s) {
        StringBuilder sb = new StringBuilder("\"");
        int n = Math.min(s.length(), MAX_STRING);
        for (int i = 0; i < n; i++) {
            sb.append(escape(s.charAt(i), '"'));
        }
        if (s.length() > MAX_STRING) {
            sb.append('…');
        }
        return sb.append('"').toString();
    }

    private static String escape(char c, char quote) {
        switch (c) {
            case '\n':
                return "\\n";
            case '\t':
                return "\\t";
            case '\r':
                return "\\r";
            case '\\':
                return "\\\\";
            default:
                if (c == quote) {
                    return "\\" + c;
                }
                if (c < 32) {
                    String h = Integer.toHexString(c);
                    return "\\u" + "0000".substring(h.length()) + h;
                }
                return String.valueOf(c);
        }
    }

    private static void jsonString(StringBuilder sb, String s) {
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') {
                sb.append('\\').append(c);
            } else if (c < 32) {
                String h = Integer.toHexString(c);
                sb.append("\\u").append("0000", h.length(), 4).append(h);
            } else {
                sb.append(c);
            }
        }
        sb.append('"');
    }
}
