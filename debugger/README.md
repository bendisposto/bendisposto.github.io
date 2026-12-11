# Java Schritt für Schritt (Debugger im Browser)

Studierende tippen ein Java-Programm ein, drücken **Debuggen** und gehen dann Schritt für Schritt vor und
zurück. Nach jedem Schritt sehen sie den Aufrufstapel mit allen lokalen Variablen, die erreichbaren Objekte
(Felder, Arrays, Listen, Maps), statische Felder, Rückgabewerte und die Ausgabe bis zu diesem Punkt. Geänderte
Werte sind gelb markiert. Es gibt kein Backend: javac (OpenJDK 25u) und TeaVM laufen als WebAssembly im Browser.

## Starten

```
cd debugger && python3 -m http.server 8124 --bind 127.0.0.1     # http://127.0.0.1:8124
```

Statisch hostbar (z. B. GitHub Pages), `.wasm` muss als `application/wasm` ausgeliefert werden. Keine Datei darf mit
`_` beginnen, weil Jekyll auf GitHub Pages sie sonst weglässt. Beim ersten Laden
kommen ca. 7,5 MB. Braucht WebAssembly GC (Chrome/Edge ≥ 119, Firefox ≥ 120, Safari ≥ 18.2).

Bedienung: `→`/F7 Schritt, `←` zurück, F8 Über (Methodenaufrufe überspringen), Umschalt+F8 Heraus,
F9 Weiter bis zum nächsten Haltepunkt (Klick auf die Zeilennummer), Pos1/Ende, Schieberegler, Esc = Bearbeiten,
Strg+Enter = (neu) starten.

## Wie es funktioniert

Das Programm wird **einmal komplett ausgeführt und dabei aufgezeichnet** (wie Python Tutor). Vor- und
Zurückgehen blättert nur in der Aufzeichnung, deshalb geht auch „Schritt zurück“.

1. `compile-worker.js`: javac übersetzt das Programm zusammen mit `runtime/Tracer.java` (für javac als `__Tracer.java`), und zwar mit `-g`.
   Dadurch enthält der Bytecode die `LocalVariableTable` mit Namen und Gültigkeitsbereichen der Variablen.
2. `instrument.js` + `classfile.js` schreiben den Bytecode um (reines JavaScript, ohne Abhängigkeiten):
   - vor jedem Eintrag der `LineNumberTable`: alle dort gültigen Variablen an `__Tracer.v(id, wert)`, dann
     `__Tracer.line(frame, zeile)`;
   - am Methodenanfang `__Tracer.enter(...)`, vor jedem `return` `__Tracer.ret(...)`/`exit(...)`;
   - jede Klasse bekommt `__dump()` (Instanzfelder) und `__statics()` (statische Felder), damit der Tracer
     Objekte ohne Reflection auslesen kann;
   - die Platzhalter `__Tracer.userMain` und `__Tracer.statics` bekommen ihren Rumpf (Aufruf der `main`-Methode,
     auch Java-25-Instanz-`main()`).
   Sprungziele, Ausnahmetabellen, Zeilen- und Variablentabellen werden umgerechnet, die `StackMapTable` wird
   verworfen (TeaVM braucht sie nicht).
3. TeaVM erzeugt WebAssembly mit `__Tracer` als Hauptklasse.
4. `run-worker.js` führt aus. `__Tracer.line(...)` schickt pro Schritt den kompletten Zustand als JSON über
   `@JSBody` an JavaScript (Aufrufstapel, Variablen, erreichbare Objekte mit stabilen IDs, statische Felder).
5. `app.js` zeigt die Schritte an. Programmtext und Ausgaben werden nur per `textContent` eingesetzt.

Grenzen: höchstens 5000 Schritte (danach „Endlosschleife?“), 10 s Laufzeit, pro Schritt höchstens 150 Objekte
und 60 Elemente je Array/Liste/Map, Strings bis 300 Zeichen. Rekursionstiefe über 1000 wird nicht mehr
aufgezeichnet. `args` von `main` wird ausgeblendet.

## Compiler (`teavm/`)

Die Dateien in `teavm/` sind **selbst gebaut** aus `../teavm-javac` (Upstream-Commit `b89345a`, javac aus
`openjdk/jdk25u`, TeaVM 0.17.0) mit zwei Änderungen, siehe `teavm-javac.patch`:

- `Compiler.java`: javac läuft mit `-g`. Ohne diese Option fehlt die `LocalVariableTable`, und der Debugger
  kennt keine Variablennamen. Der Compiler von teavm.org (in `../minimal`, `../teaexample`) taugt deshalb
  nicht für den Debugger.
- `javac/build.gradle`: javac faltet Konstanten wie `1 / 0` und fängt dabei `ArithmeticException` ab. Im
  (nicht-strikten) TeaVM-Wasm stürzte javac stattdessen mit „divide by zero“ ab. Der Patch wirft die Ausnahme
  in `ConstFold` explizit. (`strict = true` für den ganzen Compiler-Build scheitert an einem internen
  TeaVM-Fehler.)

Bauen (JDK 25, ca. 5 GB RAM für Gradle):

```
cd teavm-javac && git apply ../debugger/teavm-javac.patch
JAVA_HOME=/pfad/zu/jdk25 ./gradlew :compiler:build -x check
cp compiler/build/generated/teavm/wasm-gc/compiler.wasm{,-runtime.js} compiler/build/classlib/*.bin ../debugger/teavm/
```

Nebenbei ist das der in `CLAUDE.md` gesuchte **Java-25-Compiler**: `void main()`, `IO.println`,
`import module`, unbenannte Variablen `_` und flexible Konstruktor-Rümpfe werden übersetzt
(`java22-25-syntax`, `java25-module-import`, `java25-compact-main` laufen durch).

## Tests

```
cd debugger && python3 -m http.server 8124 --bind 127.0.0.1 &
cd tests
CHROME_BIN=/usr/bin/chromium JAVA25_BIN=/pfad/zu/jdk25/bin/java python3 debugger_test.py 8124 [screenshot-ordner]
CHROME_BIN=... JAVA25_BIN=... python3 debugger_conformance.py 8124 [filter]
```

- `debugger_test.py`: alle Beispiele (Ausgabe am Ende = `java Main.java`), Übersetzungsfehler, Endlosschleife,
  Haltepunkt + Weiter, Schritt zurück, Ausnahme-Schritt, endlose Rekursion. Stand 11.12.2026: alles grün.
- `debugger_conformance.py`: die Programme aus `conformance.py`, instrumentiert. Stand: 12 OK, 8 Abweichungen,
  2 Compile-Fehler, 1 Abbruch. Alle geprüften Abweichungen liegen an TeaVMs Klassenbibliothek und treten
  auch ohne Debugger auf (`String.format` mit `%e`, `Random`, `Long.hashCode(long)`, `Math.exp`,
  `"ß".toUpperCase()`, `Enum.compareTo`, `StackOverflowError` lässt sich nicht fangen, ein unbenutzter Cast
  wirft keine `ClassCastException`).
