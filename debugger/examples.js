// Beispielprogramme für das Auswahlfeld.
export const EXAMPLES = [
  {
    title: "Schleife und Array",
    code: `public class Main {
    public static void main(String[] args) {
        int[] zahlen = {4, 8, 15, 16, 23, 42};
        int summe = 0;
        int max = zahlen[0];
        for (int i = 0; i < zahlen.length; i++) {
            summe += zahlen[i];
            if (zahlen[i] > max) {
                max = zahlen[i];
            }
        }
        double schnitt = (double) summe / zahlen.length;
        System.out.println("Summe: " + summe);
        System.out.println("Maximum: " + max);
        System.out.println("Durchschnitt: " + schnitt);
    }
}
`,
  },
  {
    title: "Rekursion: Fakultät",
    code: `public class Main {
    static int fakultaet(int n) {
        if (n <= 1) {
            return 1;
        }
        int rest = fakultaet(n - 1);
        return n * rest;
    }

    public static void main(String[] args) {
        int ergebnis = fakultaet(4);
        System.out.println("4! = " + ergebnis);
    }
}
`,
  },
  {
    title: "Objekte und Referenzen",
    code: `public class Main {
    static class Konto {
        String inhaber;
        int stand;

        Konto(String inhaber, int stand) {
            this.inhaber = inhaber;
            this.stand = stand;
        }

        void einzahlen(int betrag) {
            stand = stand + betrag;
        }
    }

    public static void main(String[] args) {
        Konto a = new Konto("Ada", 100);
        Konto b = a;              // b zeigt auf dasselbe Objekt!
        Konto c = new Konto("Bob", 100);
        b.einzahlen(50);
        System.out.println(a.stand + " " + b.stand + " " + c.stand);
        System.out.println(a == b);
        System.out.println(a == c);
    }
}
`,
  },
  {
    title: "Listen und Maps",
    code: `import java.util.*;

public class Main {
    public static void main(String[] args) {
        String text = "der hund und der kater und die maus";
        Map<String, Integer> haeufigkeit = new TreeMap<>();
        for (String wort : text.split(" ")) {
            int bisher = haeufigkeit.getOrDefault(wort, 0);
            haeufigkeit.put(wort, bisher + 1);
        }
        List<String> oft = new ArrayList<>();
        for (var e : haeufigkeit.entrySet()) {
            if (e.getValue() > 1) {
                oft.add(e.getKey());
            }
        }
        System.out.println(haeufigkeit);
        System.out.println("Mehrfach: " + oft);
    }
}
`,
  },
  {
    title: "Statische Felder und Records",
    code: `public class Main {
    record Punkt(int x, int y) {
        Punkt verschiebe(int dx, int dy) {
            return new Punkt(x + dx, y + dy);
        }
    }

    static int erzeugt = 0;

    static Punkt neuerPunkt(int x, int y) {
        erzeugt++;
        return new Punkt(x, y);
    }

    public static void main(String[] args) {
        Punkt p = neuerPunkt(1, 2);
        Punkt q = p.verschiebe(3, 4);
        Punkt r = neuerPunkt(0, 0);
        System.out.println(p + " " + q + " " + r);
        System.out.println("erzeugt: " + erzeugt);
    }
}
`,
  },
  {
    title: "Java 25: void main()",
    code: `void main() {
    String wort = "Debugger";
    String rueckwaerts = "";
    for (char c : wort.toCharArray()) {
        rueckwaerts = c + rueckwaerts;
    }
    IO.println(rueckwaerts);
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
        int[] nenner = {2, 1, 0};
        for (int n : nenner) {
            System.out.println(10 + " / " + n + " = " + teile(10, n));
        }
    }
}
`,
  },
];
