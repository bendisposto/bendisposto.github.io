# Bytecode-Debugger (Proof of Concept)

Java-Programm eintippen, mit javac übersetzen und den **Bytecode Befehl für Befehl** ausführen. Angezeigt werden
der nächste Befehl samt deutscher Erklärung, Operandenstapel, lokale Variablen (nach Slot, Namen aus der
LocalVariableTable), Aufrufstapel, statische Felder, Heap und Ausgabe. Vor- und Zurückspringen ist beliebig möglich.

Alles läuft im Browser, statisch hostbar, ohne Build-Schritt.

## Aufbau

| Datei | Aufgabe |
|---|---|
| `compile-worker.js` | javac (OpenJDK 25u, mit `-g`) als WebAssembly aus `teavm/`; liefert die `.class`-Dateien |
| `classfile.js` | Klassendateien parsen (Konstantenpool, Methoden, Code, LineNumberTable, LocalVariableTable) |
| `jvm.js` | eigene kleine JVM: Frames, Operandenstapel, alle gängigen Befehle, Ausnahmen, `invokedynamic` (String-Verkettung, Lambdas, Records, Pattern-`switch`) |
| `natives.js` | **minimaler** Nachbau der Bibliothek: `Object`, `String`, `StringBuilder`, `System.out`, `IO`, `Math`, `Integer`, Ausnahmeklassen |
| `disasm.js` | Bytecode lesbar machen (wie `javap -c`) und Befehle erklären |
| `app.js`, `index.html`, `style.css` | Oberfläche |
| `examples.js` | die Beispiele, für die der Proof of Concept gedacht ist |
| `jformat.js` | `float`/`double` wie Java ausgeben (`1.0E10`, `0.1f` …) |
| `teavm/` | `compiler.wasm`, `compiler.wasm-runtime.js`, `compile-classlib-teavm.bin` aus dem selbst gebauten teavm-javac (siehe `../debugger/README.md`) |

„Zurück“ startet die VM neu und spielt bis Schritt n-1 vor. Das geht, weil die VM deterministisch ist
(feste Hashcodes, feste Uhrzeit). Bibliotheksmethoden zählen als ein Schritt; eigener Code bekommt eigene Frames.

## Grenzen

Nur ein kleiner Teil der Java-Bibliothek ist vorhanden. Fehlt etwas (z. B. `ArrayList`, `HashMap`, `Scanner`,
`String.format`), bricht das Programm mit „… gibt es in diesem Bytecode-Debugger nicht“ ab. Neue Methoden kommen
in `natives.js` dazu (Schlüssel `name(desc)` oder nur `name` für alle Überladungen). Keine Threads.

## Starten und testen

```
cd bytecode && python3 -m http.server 8125 --bind 127.0.0.1
cd tests && python3 bytecode_test.py 8125
```

Der Test vergleicht die Ausgabe aller Beispiele mit einem echten JDK (`JAVA25_BIN`) und prüft Übersetzungsfehler,
Endlosschleifen-Abbruch, Haltepunkte und „Heraus“.
