// Beispielprogramme. Der Bytecode-Debugger ist ein Proof of Concept: Die Java-Bibliothek ist nur so weit
// nachgebaut, wie diese Beispiele es brauchen (System.out, String, StringBuilder, Math, Integer, Ausnahmen).
export const EXAMPLES = [
  {
    title: "Rechnen mit Variablen",
    code: `public class Main {
    public static void main(String[] args) {
        int a = 7;
        int b = 3;
        int summe = a + b * 2;
        double schnitt = (a + b) / 2.0;
        long gross = 1L << 40;
        boolean gleich = a == b;
        System.out.println(summe + " " + schnitt + " " + gross + " " + gleich);
    }
}
`,
  },
  {
    title: "Schleife und Array",
    code: `public class Main {
    public static void main(String[] args) {
        int[] zahlen = {4, 8, 15, 16};
        int summe = 0;
        for (int i = 0; i < zahlen.length; i++) {
            summe += zahlen[i];
        }
        System.out.println("Summe: " + summe);
    }
}
`,
  },
  {
    title: "Methoden und Rekursion",
    code: `public class Main {
    static int fakultaet(int n) {
        if (n <= 1) {
            return 1;
        }
        return n * fakultaet(n - 1);
    }

    public static void main(String[] args) {
        int x = fakultaet(4);
        System.out.println(x);
    }
}
`,
  },
  {
    title: "Objekte und Felder",
    code: `public class Main {
    static class Punkt {
        int x;
        int y;

        Punkt(int x, int y) {
            this.x = x;
            this.y = y;
        }

        void verschiebe(int dx) {
            x += dx;
        }
    }

    static int anzahl = 0;

    public static void main(String[] args) {
        Punkt p = new Punkt(1, 2);
        anzahl++;
        Punkt q = p;
        q.verschiebe(5);
        System.out.println(p.x + "," + p.y);
    }
}
`,
  },
  {
    title: "Strings und ==",
    code: `public class Main {
    public static void main(String[] args) {
        String a = "Java";
        String b = "Java";
        String c = new String("Java");
        System.out.println(a == b);
        System.out.println(a == c);
        System.out.println(a.equals(c));
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 3; i++) {
            sb.append(i);
        }
        System.out.println(sb.reverse().toString());
    }
}
`,
  },
  {
    title: "Ausnahme",
    code: `public class Main {
    static int teile(int a, int b) {
        return a / b;
    }

    public static void main(String[] args) {
        try {
            System.out.println(teile(10, 2));
            System.out.println(teile(1, 0));
        } catch (ArithmeticException e) {
            System.out.println("Fehler: " + e.getMessage());
        }
        int[] a = new int[2];
        a[2] = 1;
    }
}
`,
  },
];
