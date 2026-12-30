// Blocks and levels. `sig` is what the Blood checker sees: [result, ...parameters],
// with `?T` as a type variable and `?U!` as a comparable one. For steps the first
// parameter is the value coming from the previous step.

const ada = { name: 'Ada', semester: 3, points: 95, address: 'Ringweg 1' };
const alan = { name: 'Alan', semester: 1, points: 42, address: 'Hofgasse 2' };
const grace = { name: 'Grace', semester: 5, points: 88, address: 'Uferstr. 3' };
const edsger = { name: 'Edsger', semester: 3, points: 71, address: 'Talweg 4' };
const students = [ada, alan, grace, edsger];
const courses = [
  { title: 'Programmierung', students: [ada, alan] },
  { title: 'Algorithmen', students: [grace, ada] },
];

export const JAVA_PRELUDE = `record Address(String street) {}
record Student(String name, int semesterValue, int pointsValue, Address address) {
    Integer semester() { return semesterValue; }
    Integer points() { return pointsValue; }
    boolean passed() { return pointsValue >= 50; }
    public String toString() { return name; }
}
record Course(String title, List<Student> students) {
    public String toString() { return title; }
}`;

const STUDENTS_JAVA = `List<Student> students = List.of(
    new Student("Ada", 3, 95, new Address("Ringweg 1")),
    new Student("Alan", 1, 42, new Address("Hofgasse 2")),
    new Student("Grace", 5, 88, new Address("Uferstr. 3")),
    new Student("Edsger", 3, 71, new Address("Talweg 4")));`;

// ---- methods (pipeline steps) ----------------------------------------------

export const STEPS = {
  first: {
    label: 'first', java: 'static <T> T first(List<T> list)',
    sig: ['?T', 'List<?T>'], params: [],
    run: (list) => list[0], code: (prev) => `first(${prev})`,
    helper: 'static <T> T first(List<T> list) { return list.get(0); }',
  },
  singleton: {
    label: 'singleton', java: 'static <T> List<T> singleton(T element)',
    sig: ['List<?T>', '?T'], params: [],
    run: (x) => [x], code: (prev) => `singleton(${prev})`,
    helper: 'static <T> List<T> singleton(T element) { return List.of(element); }',
  },
  map: {
    label: '.map', java: '// in Stream<T>\n<R> Stream<R> map(Function<T, R> f)',
    sig: ['Stream<?R>', 'Stream<?T>', 'Function<?T, ?R>'], params: ['f'],
    run: (xs, f) => xs.map((x) => f(x)), code: (prev, f) => `${prev}\n    .map(${f})`,
  },
  filter: {
    label: '.filter', java: '// in Stream<T>\nStream<T> filter(Predicate<T> p)',
    sig: ['Stream<?T>', 'Stream<?T>', 'Predicate<?T>'], params: ['p'],
    run: (xs, p) => xs.filter((x) => p(x)), code: (prev, p) => `${prev}\n    .filter(${p})`,
  },
  flatMap: {
    label: '.flatMap', java: '// in Stream<T>\n<R> Stream<R> flatMap(Function<T, Stream<R>> f)',
    sig: ['Stream<?R>', 'Stream<?T>', 'Function<?T, Stream<?R>>'], params: ['f'],
    run: (xs, f) => xs.flatMap((x) => f(x)), code: (prev, f) => `${prev}\n    .flatMap(${f})`,
  },
  distinct: {
    label: '.distinct', java: '// in Stream<T>\nStream<T> distinct()',
    sig: ['Stream<?T>', 'Stream<?T>'], params: [],
    run: (xs) => [...new Set(xs)], code: (prev) => `${prev}\n    .distinct()`,
  },
  toList: {
    label: '.toList', java: '// in Stream<T>\nList<T> toList()',
    sig: ['List<?T>', 'Stream<?T>'], params: [],
    run: (xs) => [...xs], code: (prev) => `${prev}\n    .toList()`,
  },
  findFirst: {
    label: '.findFirst', java: '// in Stream<T>\nOptional<T> findFirst()',
    sig: ['Optional<?T>', 'Stream<?T>'], params: [],
    run: (xs) => ({ optional: xs.slice(0, 1) }), code: (prev) => `${prev}\n    .findFirst()`,
  },
  max: {
    label: '.max', java: '// in Stream<T>\nOptional<T> max(Comparator<T> c)',
    sig: ['Optional<?T>', 'Stream<?T>', 'Comparator<?T>'], params: ['c'],
    run: (xs, c) => ({ optional: xs.length ? [xs.reduce((a, b) => (c(b, a) > 0 ? b : a))] : [] }),
    code: (prev, c) => `${prev}\n    .max(${c})`,
  },
  optionalMap: {
    label: 'Optional .map', java: '// in Optional<T>\n<U> Optional<U> map(Function<T, U> f)',
    sig: ['Optional<?U>', 'Optional<?T>', 'Function<?T, ?U>'], params: ['f'],
    run: (o, f) => ({ optional: o.optional.map((x) => f(x)) }), code: (prev, f) => `${prev}\n    .map(${f})`,
  },
};

// ---- functions (arguments for the slots) ------------------------------------

const reference = (label, type, run) => ({
  label, java: `${label}  :  ${type}`, sig: [type], params: [], run: () => run, code: () => label,
});

export const FUNCTIONS = {
  length: reference('String::length', 'Function<String, Integer>', (s) => s.length),
  upper: reference('String::toUpperCase', 'Function<String, String>', (s) => s.toUpperCase()),
  isEmpty: { ...reference('String::isEmpty', 'Predicate<String>', (s) => s.length === 0), asFunction: 'Function<String, Boolean>' },
  name: reference('Student::name', 'Function<Student, String>', (s) => s.name),
  semester: reference('Student::semester', 'Function<Student, Integer>', (s) => s.semester),
  points: reference('Student::points', 'Function<Student, Integer>', (s) => s.points),
  address: reference('Student::address', 'Function<Student, Address>', (s) => s.address),
  passed: { ...reference('Student::passed', 'Predicate<Student>', (s) => s.points >= 50), asFunction: 'Function<Student, Boolean>' },
  courseStudents: reference('Course::students', 'Function<Course, List<Student>>', (c) => c.students),
  stream: {
    label: 'List::stream', java: 'List::stream  :  Function<List<E>, Stream<E>>',
    sig: ['Function<List<?E>, Stream<?E>>'], params: [],
    run: () => (list) => [...list], code: () => 'List::stream',
  },
  andThen: {
    label: 'andThen', java: 'static <A, B, C> Function<A, C>\n    andThen(Function<A, B> f, Function<B, C> g)',
    sig: ['Function<?A, ?C>', 'Function<?A, ?B>', 'Function<?B, ?C>'], params: ['f', 'g'],
    run: (f, g) => (x) => g(f(x)), code: (f, g) => `andThen(${f}, ${g})`,
    helper: 'static <A, B, C> Function<A, C> andThen(Function<A, B> f, Function<B, C> g) { return f.andThen(g); }',
  },
  comparing: {
    label: 'comparing', java: '// in Comparator\nstatic <T, U extends Comparable<U>> Comparator<T>\n    comparing(Function<T, U> key)',
    sig: ['Comparator<?T>', 'Function<?T, ?U!>'], params: ['key'],
    run: (key) => (a, b) => (key(a) > key(b)) - (key(a) < key(b)),
    code: (key) => `Comparator.comparing(${key})`,
  },
};

// ---- levels -----------------------------------------------------------------

export const LEVELS = [
  {
    title: 'Was ist T?',
    intro: 'T ist ein Platzhalter für einen Typ. Beim Aufruf legt das Argument fest, wofür er steht. Baue den Aufruf und gib an, was T hier ist.',
    hints: ['T ist ein Platzhalter. Das Argument, das hineingeht, legt ihn fest.', 'Vergleiche den Parametertyp List<T> mit dem Typ, den du hineingibst: List<String>.', 'Nimm first. An der Stelle von T steht in List<String> der Typ String.'],
    lesson: 'Passt List<T> auf List<String>, dann ist T = String. Bei List<T> steht T für den Elementtyp, nicht für die ganze Liste.',
    source: { code: 'names', type: 'List<String>', value: ['Ada', 'Alan', 'Grace'], java: 'List<String> names = List.of("Ada", "Alan", "Grace");' },
    goal: { type: 'String', value: 'Ada' },
    steps: ['singleton', 'first'], functions: [],
    types: ['String', 'List<String>', 'Object', 'Integer'],
  },
  {
    title: 'T bei jedem Aufruf neu',
    intro: 'Jeder Aufruf einer generischen Methode bekommt sein eigenes T. Dieselbe Methode darf in einer Kette also mit verschiedenen Typen vorkommen. T kann auch selbst ein generischer Typ sein.',
    hints: ['Jeder Aufruf hat sein eigenes T. Du darfst eine Maschine mehrmals verwenden.', 'Überlege, was nach dem ersten Auspacken herauskommt und was du am Ende brauchst.', 'Zweimal first zum Auspacken, dann singleton zum Einpacken.'],
    lesson: 'first hatte erst T = List<Integer>, dann T = Integer. Die beiden T haben nichts miteinander zu tun.',
    source: { code: 'groups', type: 'List<List<Integer>>', value: [[7, 8], [9]], java: 'List<List<Integer>> groups = List.of(List.of(7, 8), List.of(9));' },
    goal: { type: 'List<Integer>', value: [7] },
    steps: ['first', 'singleton'], functions: [],
    types: ['Integer', 'List<Integer>', 'List<List<Integer>>', 'Object'],
  },
  {
    title: 'Aus T wird R',
    intro: 'map hat zwei Typvariablen: T ist, was hineinkommt (vom Stream), R ist, was herauskommt. R bestimmt die Funktion, die du übergibst.',
    hints: ['map verwandelt jedes Element. Was herauskommt, bestimmt die Funktion.', 'Du willst Zahlen. Welche Funktion macht aus einem String eine Zahl?', 'map mit String::length, danach toList.'],
    lesson: 'Die Funktion Function<T, R> ist die Brücke: Ihr Eingang muss zum Stream passen, ihr Ausgang wird der neue Elementtyp.',
    source: { code: 'names.stream()', type: 'Stream<String>', value: ['Ada', 'Alan', 'Grace'], java: 'List<String> names = List.of("Ada", "Alan", "Grace");' },
    goal: { type: 'List<Integer>', value: [3, 4, 5] },
    steps: ['map', 'findFirst', 'toList'], functions: ['upper', 'length', 'isEmpty'],
    types: ['String', 'Integer', 'Boolean', 'Stream<String>', 'List<Integer>'],
  },
  {
    title: 'Reihenfolge zählt',
    intro: 'filter ändert den Elementtyp nicht, map schon. Gesucht sind die Namen aller Studierenden, die bestanden haben.',
    hints: ['filter behält den Elementtyp, map ändert ihn.', 'Nach map(Student::name) sind nur noch Strings im Stream. Wann musst du also filtern?', 'Erst filter(Student::passed), dann map(Student::name), dann toList.'],
    lesson: 'Der Typ im Stream nach jedem Schritt entscheidet, welche Funktionen als Nächstes passen.',
    source: { code: 'students.stream()', type: 'Stream<Student>', value: students, java: STUDENTS_JAVA },
    goal: { type: 'List<String>', value: ['Ada', 'Grace', 'Edsger'] },
    steps: ['map', 'filter', 'toList'], functions: ['name', 'isEmpty', 'passed', 'semester'],
    types: ['Student', 'String', 'Integer', 'Boolean'],
  },
  {
    title: 'Funktionen zusammenstecken',
    intro: 'Gesucht sind die Längen aller Namen, aber du darfst map nur einmal verwenden. Setze dafür aus zwei Funktionen eine neue zusammen.',
    hints: ['andThen(f, g) führt erst f aus, dann g.', 'Der Ausgang von f ist der Eingang von g. Das ist B.', 'map mit andThen(Student::name, String::length), danach toList.'],
    lesson: 'andThen verbindet A → B und B → C zu A → C. B taucht im Ergebnis nicht mehr auf.',
    source: { code: 'students.stream()', type: 'Stream<Student>', value: students, java: STUDENTS_JAVA },
    goal: { type: 'List<Integer>', value: [3, 4, 5, 6] },
    steps: ['map', 'toList'], functions: ['length', 'andThen', 'semester', 'name'],
    limits: { map: 1 },
    types: ['Student', 'String', 'Integer', 'Function<Student, String>'],
  },
  {
    title: 'Verschachtelt auspacken',
    intro: 'Aus mehreren Kursen sollen alle Teilnehmenden kommen, jeder Name nur einmal. flatMap erwartet eine Funktion, die für jedes Element einen Stream liefert. map darfst du nur einmal verwenden.',
    hints: ['flatMap braucht eine Funktion, die einen Stream liefert.', 'Course::students liefert eine Liste, keinen Stream. Welche Funktion macht daraus einen?', 'flatMap mit andThen(Course::students, List::stream), dann map, distinct, toList.'],
    lesson: 'flatMap(Function<T, Stream<R>>) entfernt eine Schachtelungsebene. Mit map wäre ein Stream<Stream<Student>> entstanden.',
    source: {
      code: 'courses.stream()', type: 'Stream<Course>', value: courses,
      java: `${STUDENTS_JAVA}\nList<Course> courses = List.of(\n    new Course("Programmierung", List.of(students.get(0), students.get(1))),\n    new Course("Algorithmen", List.of(students.get(2), students.get(0))));`,
    },
    goal: { type: 'List<String>', value: ['Ada', 'Alan', 'Grace'] },
    steps: ['map', 'flatMap', 'distinct', 'toList'], functions: ['stream', 'name', 'courseStudents', 'andThen'],
    limits: { map: 1 },
    types: ['Course', 'Student', 'String', 'List<Student>', 'Stream<Student>'],
  },
  {
    title: 'Endgegner: Bounds',
    intro: 'Gesucht ist der Name der Person mit den meisten Punkten, als Optional. comparing verlangt U extends Comparable<U>: Sortieren geht nur nach etwas Vergleichbarem.',
    hints: ['max liefert ein Optional. Darin steckt noch die ganze Person.', 'comparing braucht einen Schlüssel, der vergleichbar ist. Integer ist es.', 'max(comparing(Student::points)), dann Optional .map(Student::name).'],
    lesson: 'Ein Bound schränkt ein, was für eine Typvariable eingesetzt werden darf. Integer ist vergleichbar, Address nicht.',
    source: { code: 'students.stream()', type: 'Stream<Student>', value: students, java: STUDENTS_JAVA },
    goal: { type: 'Optional<String>', value: { optional: ['Ada'] } },
    steps: ['map', 'max', 'findFirst', 'optionalMap'], functions: ['name', 'address', 'comparing', 'points'],
    types: ['Student', 'String', 'Integer', 'Address', 'Optional<Student>'],
  },
];
