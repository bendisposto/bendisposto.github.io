// Visual variant of the game: same levels and Wasm checker, drawn as a factory.
import { LEVELS, STEPS, FUNCTIONS } from './levels.js';
import { allNodes, block, check, javaProgram, newNode, run, show, variables } from './game.js';
import { coach, hideCoach, restartTutorial } from './tutorial.js';

const $ = (id) => document.getElementById(id);
const el = (tag, properties = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return node;
};
const button = (properties, ...children) => el('button', { type: 'button', ...properties }, ...children);

async function load() {
  try {
    return await WebAssembly.compileStreaming(fetch('checker.wasm'));
  } catch {
    // Servers with a wrong MIME type break streaming compilation only.
    const response = await fetch('checker.wasm');
    if (!response.ok) throw new Error(`checker.wasm: HTTP ${response.status}`);
    return WebAssembly.compile(await response.arrayBuffer());
  }
}
const module = await load().catch((error) => {
  $('title').textContent = 'Das Spiel konnte nicht geladen werden';
  $('intro').textContent = `Lade die Seite neu. Bleibt der Fehler, melde ihn deiner Lehrperson: ${error.message}`;
  throw error;
});

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- state -------------------------------------------------------------------

const read = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const write = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage is optional */ }
};
const SOLVED = 'generics-factory-solved';
const DRAFTS = 'generics-factory-drafts';

const solved = new Set(read(SOLVED, []));
const drafts = read(DRAFTS, {});
const histories = LEVELS.map(() => []);

let current = 0;
let pipeline = [];
let armed = null; // a tile picked by clicking, waiting for its place: { kind, id }
let marks = new Map(); // node -> { variable: 'right' | 'wrong' }
let generation = 0; // cancels a running animation
let skipAnimation = null;
let replaying = false;

const level = () => LEVELS[current];

/** Stored drafts are only trusted as far as their block names exist. */
function revive(node) {
  if (!node || !(STEPS[node.id] ?? FUNCTIONS[node.id])) return null;
  const fresh = newNode(node.id);
  fresh.args = fresh.args.map((_, i) => revive(node.args?.[i]));
  fresh.choices = { ...node.choices };
  return fresh;
}
const restore = (stored) => (Array.isArray(stored) ? stored.map(revive).filter((node) => node && node.id in STEPS) : []);

const ids = new WeakMap();
let nextId = 0;
const idOf = (node) => ids.get(node) ?? ids.set(node, ++nextId).get(node);

/** Every change goes through here, so that it can be undone. */
function mutate(change) {
  histories[current].push(JSON.stringify(pipeline));
  change();
  changed();
}

function undo() {
  const previous = histories[current].pop();
  if (previous === undefined) return;
  pipeline = restore(JSON.parse(previous));
  marks = new Map();
  changed();
}

function changed() {
  generation++;
  drafts[current] = pipeline;
  write(DRAFTS, drafts);
  $('feedback').replaceChildren();
  $('feedback').className = '';
  render();
}

let noticeTimer;
function notice(message) {
  $('notice').textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($('notice').textContent = ''), 4000);
}

// ---- drawing types and values ------------------------------------------------

/** "Function<?T, List<Integer>>" -> { name, args } */
function parse(text) {
  const tokens = text.match(/[^<>, ]+|[<>,]/g);
  const readType = () => {
    const name = tokens.shift();
    const args = [];
    if (tokens[0] === '<') {
      do { tokens.shift(); args.push(readType()); } while (tokens[0] === ',');
      tokens.shift();
    }
    return { name, args };
  };
  return readType();
}

/**
 * A type as an outlined shape. A variable is a hatched hole; once the student
 * has chosen, the choice is shown together with the variable it stands for.
 */
function typeView({ name, args }, choices = {}, tags = {}) {
  if (name.startsWith('?')) {
    const variable = name.replace(/[?!]/g, '');
    const tag = tags[variable] ?? variable;
    if (!choices[variable]) return el('span', { className: 'type hole-type', textContent: tag });
    return el('span', { className: 'bound' }, el('i', { textContent: tag }), typeView(parse(choices[variable])));
  }
  // A single letter is a variable the checker could not resolve.
  if (/^[A-Z]$/.test(name)) return el('span', { className: 'type hole-type', textContent: name });
  if (args.length === 0) return el('span', { className: `type ${name}`, textContent: name });
  const inner = args.map((arg) => typeView(arg, choices, tags));
  const box = el('span', { className: `box ${name}` }, el('span', { textContent: name }));
  if (name === 'Function') box.append(inner[0], '→', inner[1]);
  else if (name === 'Predicate') box.append(inner[0], '→ ja/nein');
  else box.append(...inner);
  return box;
}
const typeOf = (text, choices, tags) => typeView(parse(text), choices, tags);

/** A value is a solid token; strings carry quotes, so they differ from the type String. */
function valueView(value, type, delay = 0) {
  const { name, args } = type;
  let view;
  if (name === 'Stream' || name === 'List' || name === 'Optional') {
    const items = name === 'Optional' ? value.optional : value;
    const children = items.map((item, i) => valueView(item, args[0], delay + i * 90));
    // A stream is the belt itself; List and Optional are containers on it.
    if (name === 'Stream') return el('span', { className: 'io' }, ...children);
    view = el('span', { className: `bag ${name}` }, el('span', { textContent: name === 'List' ? '[' : 'Optional[' }),
      ...children, items.length === 0 && 'leer', el('span', { textContent: ']' }));
  } else {
    view = el('span', { className: `token ${name}`, textContent: name === 'String' ? `"${value}"` : show(value) });
  }
  view.classList.add('value');
  view.style.animationDelay = `${delay}ms`;
  return view;
}

/** The values after a step; what it filtered out drops off the belt. */
function fill(belt, id, before, after, type) {
  belt.replaceChildren(valueView(after, type));
  if (id !== 'filter' && id !== 'distinct') return;
  const rest = [...after];
  for (const item of before) {
    const at = rest.indexOf(item);
    if (at >= 0) rest.splice(at, 1);
    else belt.append(el('span', { className: `token value rejected ${type.args[0].name}`, textContent: show(item) }));
  }
}

/** The Java signature, with every type variable marked for highlighting. */
function signature(id) {
  // The card already carries the name of a method reference.
  const text = (STEPS[id] ?? FUNCTIONS[id]).java.replace(/^\S+::\S+\s+:\s+/, '');
  const names = variables(id);
  const parts = names.length ? text.split(new RegExp(`\\b(${names.join('|')})\\b`)) : [text];
  return el('pre', { className: 'sig' }, ...parts.map((part) =>
    (names.includes(part) ? el('mark', { textContent: part, className: `var-${part}` }) : part)));
}

// ---- placing tiles -----------------------------------------------------------

function slots(nodes = pipeline) {
  return nodes.filter(Boolean).flatMap((node) =>
    node.args.flatMap((arg, index) => (arg ? slots([arg]) : [{ node, args: node.args, index }])));
}

const limitReached = (id) =>
  pipeline.filter((node) => node.id === id).length >= (level().limits?.[id] ?? Infinity);

/** Puts a tile on its target. Returns the node that was placed, if any. */
function apply(tile, target) {
  if (tile.kind === 'step') {
    let at = target?.index ?? pipeline.length;
    if (tile.move) {
      const from = pipeline.indexOf(tile.move);
      if (at === from || at === from + 1) return null;
      mutate(() => {
        pipeline.splice(from, 1);
        pipeline.splice(at > from ? at - 1 : at, 0, tile.move);
      });
      return tile.move;
    }
    if (limitReached(tile.id)) return null;
    const node = newNode(tile.id);
    mutate(() => pipeline.splice(at, 0, node));
    return node;
  }
  if (tile.kind === 'fn') {
    const slot = target?.slot;
    if (!slot) return null;
    const node = newNode(tile.id);
    armed = null;
    mutate(() => (slot.args[slot.index] = node));
    return node;
  }
  if (target?.node) {
    const { node, variable } = target;
    armed = null;
    delete marks.get(node)?.[variable];
    mutate(() => (node.choices[variable] = tile.id));
    return node;
  }
  return null;
}

/** Keyboard users continue at the first thing the new node still needs. */
function focusInside(node) {
  if (node) document.querySelector(`[data-owner="${idOf(node)}"]`)?.focus();
}

/** A click on a tile: place it if the place is obvious, otherwise pick it up. */
function choose(tile, byKeyboard) {
  if (tile.kind === 'step') {
    if (limitReached(tile.id)) return notice(`${STEPS[tile.id].label} darfst du in diesem Level nur ${level().limits[tile.id]}× verwenden.`);
    const node = apply(tile);
    if (byKeyboard) focusInside(node);
    return;
  }
  if (tile.kind === 'fn') {
    const free = slots();
    if (free.length === 0) return notice('Stell zuerst eine Maschine mit Steckplatz aufs Band.');
    if (free.length === 1) {
      const node = apply(tile, { slot: free[0] });
      if (byKeyboard) focusInside(node);
      return;
    }
  }
  const same = armed?.kind === tile.kind && armed.id === tile.id;
  armed = same ? null : { kind: tile.kind, id: tile.id };
  render();
  if (armed) notice(tile.kind === 'fn' ? 'Jetzt den Steckplatz anklicken. Esc bricht ab.' : 'Jetzt die Buchse anklicken. Esc bricht ab.');
}

// ---- drag and drop; a click works too ------------------------------------------

const dropTargets = new WeakMap();
let dragged = false;

function draggable(element, tile, onClick) {
  element.classList.add('tile');
  element.dataset.id = tile.id;
  element.onpointerdown = (down) => {
    // A button inside a draggable machine head stays a button.
    const inner = down.target.closest('button');
    if (inner && inner !== element) return;
    let ghost = null;
    let over = null;
    dragged = false;
    const move = (event) => {
      if (!ghost) {
        if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 8) return;
        dragged = true;
        ghost = element.cloneNode(true);
        ghost.classList.add('ghost');
        ghost.style.width = `${element.offsetWidth}px`;
        document.body.append(ghost);
        for (const candidate of document.querySelectorAll(`[data-drop="${tile.kind}"]`)) candidate.classList.add('candidate');
      }
      ghost.style.left = `${event.clientX}px`;
      ghost.style.top = `${event.clientY}px`;
      over?.classList.remove('over');
      over = document.elementFromPoint(event.clientX, event.clientY)?.closest(`[data-drop="${tile.kind}"]`);
      over?.classList.add('over');
      if (event.clientY < 90) scrollBy(0, -14);
      if (event.clientY > innerHeight - 60) scrollBy(0, 14);
    };
    const end = (event) => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
      ghost?.remove();
      for (const candidate of document.querySelectorAll('.candidate, .over')) candidate.classList.remove('candidate', 'over');
      if (event.type === 'pointerup' && over) apply(tile, dropTargets.get(over));
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  };
  if (onClick !== null) {
    element.onclick = (event) => {
      if (dragged && event.detail > 0) return;
      choose(tile, event.detail === 0);
    };
  }
  return element;
}

function dropTarget(element, kind, target) {
  element.dataset.drop = kind;
  dropTargets.set(element, target);
  return element;
}

// ---- factory -----------------------------------------------------------------

/** T, or T₁ and T₂ when several machines have a variable of the same name. */
function tagNames() {
  const count = {};
  for (const node of allNodes(pipeline)) for (const name of variables(node.id)) count[name] = (count[name] ?? 0) + 1;
  const seen = {};
  return new Map(allNodes(pipeline).map((node) => [node, Object.fromEntries(variables(node.id).map((name) => {
    seen[name] = (seen[name] ?? 0) + 1;
    return [name, count[name] > 1 ? name + '₁₂₃₄₅₆₇₈₉'[seen[name] - 1] : name];
  }))]));
}

function ports(node, tags) {
  const [result, ...params] = block(node).sig;
  const isStep = node.id in STEPS;
  const view = (type) => typeOf(type, node.choices, tags);
  if (!isStep && params.length === 0) return el('div', { className: 'ports' }, view(result));
  const inputs = (isStep ? params.slice(0, 1) : params).map(view);
  return el('div', { className: 'ports' }, el('em', { textContent: 'rein' }), ...inputs,
    el('em', { textContent: '→ raus' }), view(result));
}

const isBound = (node, variable) => block(node).sig.join(' ').includes(`?${variable}!`);

function highlight(element, view, variable) {
  const set = (on) => {
    for (const mark of view.querySelectorAll(`:scope > .sig .var-${variable}`)) mark.classList.toggle('lit', on);
    // A bounded variable also shows which tiles would satisfy the bound.
    if (element.dataset.bound) $('types').classList.toggle('comparable-hint', on);
  };
  element.onmouseenter = element.onfocus = () => set(true);
  element.onmouseleave = element.onblur = () => set(false);
}

function socket(node, variable, tag, view) {
  const choice = node.choices[variable];
  const bound = isBound(node, variable);
  const state = marks.get(node)?.[variable];
  const hole = button({ className: choice ? 'filled' : '', ariaLabel: `${tag}: ${choice ?? 'leer'}${choice ? '. Klick leert die Buchse.' : ''}` },
    choice ? typeOf(choice) : '?');
  if (state === 'wrong') hole.setAttribute('aria-invalid', 'true');
  hole.dataset.focus = `socket:${idOf(node)}:${variable}`;
  if (!choice) hole.dataset.owner = idOf(node);
  if (bound) hole.dataset.bound = 'true';
  hole.onclick = () => {
    if (armed?.kind === 'type') return apply(armed, { node, variable });
    if (!choice) return notice('Wähle erst eine Typ-Kachel, dann die Buchse.');
    delete marks.get(node)?.[variable];
    mutate(() => delete node.choices[variable]);
  };
  highlight(hole, view, variable);
  return el('span', { className: `socket ${state ?? ''}` }, el('span', { textContent: `${tag} =` }),
    dropTarget(hole, 'type', { node, variable }),
    state && el('b', { textContent: state === 'right' ? 'richtig' : 'falsch' }),
    bound && el('small', { textContent: `${tag} extends Comparable<${tag}>` }));
}

function machine(node, tags, remove) {
  const isStep = node.id in STEPS;
  const name = block(node).label;
  const id = idOf(node);
  const control = (label, key, onclick, aria) => {
    const control_ = button({ className: 'small', textContent: label, ariaLabel: aria, onclick });
    control_.dataset.focus = `${key}:${id}`;
    return control_;
  };
  const index = pipeline.indexOf(node);
  const head = el('div', { className: 'head' }, el('span', { className: 'name', textContent: name }),
    isStep && index > 0 && control('nach oben', 'up', () => apply({ kind: 'step', move: node }, { index: index - 1 }), `${name} nach oben`),
    isStep && index < pipeline.length - 1 && control('nach unten', 'down', () => apply({ kind: 'step', move: node }, { index: index + 2 }), `${name} nach unten`),
    control('entfernen', 'remove', () => mutate(remove), `${name} entfernen`));
  head.lastChild.classList.add('remove');
  if (isStep) draggable(head, { kind: 'step', id: node.id, move: node }, null);

  const view = el('div', { className: isStep ? 'machine' : 'module' }, head, signature(node.id), ports(node, tags.get(node)));
  view.node = node;
  const names = variables(node.id);
  if (names.length) view.append(el('div', { className: 'sockets' }, ...names.map((v) => socket(node, v, tags.get(node)[v], view))));
  node.args.forEach((arg, i) => {
    if (arg) return view.append(el('div', { className: 'slot' }, machine(arg, tags, () => (node.args[i] = null))));
    const wanted = block(node).sig[block(node).sig.length - node.args.length + i];
    const slot = { args: node.args, index: i };
    const plug = button({ className: 'plug' }, `Steckplatz ${block(node).params[i]}: `, typeOf(wanted, node.choices, tags.get(node)));
    plug.dataset.focus = `plug:${id}:${i}`;
    plug.dataset.owner = id;
    plug.onclick = () => (armed?.kind === 'fn' ? apply(armed, { slot }) : notice('Wähle erst ein Funktionsmodul, dann den Steckplatz.'));
    view.append(el('div', { className: 'slot' }, dropTarget(plug, 'fn', { slot })));
  });
  return view;
}

const crate = (title, type, value, className) =>
  el('div', { className: `crate ${className}` }, el('b', { textContent: title }),
    el('div', { className: 'row' }, el('em', { textContent: 'Typ' }), typeOf(type)),
    el('div', { className: 'row' }, el('em', { textContent: 'Inhalt' }), valueView(value, parse(type))));

// ---- running the belt --------------------------------------------------------

function say(good, title, ...body) {
  $('feedback').className = good ? 'good' : 'bad';
  $('feedback').replaceChildren(el('h3', { textContent: title }), ...body.filter(Boolean));
}

const text = (content) => el('p', { textContent: content });

/** Waits one step of the animation, unless the student skips it. */
const pause = (skipped) => (calm || skipped.now ? Promise.resolve()
  : new Promise((resolve) => {
    const timer = setTimeout(resolve, 800);
    skipAnimation = () => { skipped.now = true; clearTimeout(timer); resolve(); };
  }));

/** Where an error sits, in words: which machine, which opening. */
function where(error, tags) {
  const { node, param } = error;
  const name = block(node).label;
  const isStep = node.id in STEPS;
  const opening = isStep && param === 0 ? 'am Eingang' : `im Steckplatz ${block(node).params[isStep ? param - 1 : param]}`;
  const known = variables(node.id).filter((v) => node.choices[v]).map((v) => `${tags.get(node)[v]} = ${node.choices[v]}`);
  return { opening: `${opening} von ${name}`, known };
}

const compare = (expected, actual) => el('div', { className: 'compare' },
  el('span', { textContent: 'Erwartet' }), el('div', { className: 'io' }, typeOf(expected), el('code', { textContent: expected })),
  el('span', { textContent: 'Bekommen' }), el('div', { className: 'io' }, typeOf(actual), el('code', { textContent: actual })));

/** [sentence for the machine itself, content of the message below] */
function problem(error, tags, inferred, chosen) {
  const { kind, expected, actual } = error;
  if (kind === 'goal') {
    const short = `Am Ende kommt ${actual} heraus, bestellt ist ${expected}.`;
    return [short, [text(short), compare(expected, actual)]];
  }
  const { opening, known } = where(error, tags);
  if (kind === 'missing') {
    const short = `Es fehlt ein Modul ${opening}.`;
    return [short, [text(`${short} Gebraucht wird:`), el('div', { className: 'io' }, typeOf(expected), el('code', { textContent: expected }))]];
  }
  let short = `${opening[0].toUpperCase()}${opening.slice(1)}: ${expected} erwartet, ${actual} bekommen.`;
  if (kind === 'bound') {
    const key = parse(actual).args.at(-1)?.name ?? actual;
    short = `${key} ist nicht Comparable, deshalb kann U nicht ${key} sein. comparing verlangt U extends Comparable<U>.`;
  }
  const given = chosen && known.length ? `Du hast gesagt: ${known.join(', ')}. Damit passt es nicht zusammen. ` : '';
  // Without the student's choices, say what the input has already decided.
  const bindings = !chosen && kind === 'mismatch' && error.param > 0 && inferred.get(error.node)?.bindings;
  const decided = Object.entries(bindings || {}).filter(([name, type]) => name !== type).map(([name, type]) => `${name} = ${type}`);
  const because = decided.length ? ` Durch das, was davor hineingeht, steht schon fest: ${decided.join(', ')}.` : '';
  return [short, [text(`${given}${short}${because}`), compare(expected, actual)]];
}

function viewOf(node) {
  return [...document.querySelectorAll('#line .machine, #line .module')].find((view) => view.node === node);
}

/** Draws the values after each of `values.length` steps. False if cancelled. */
async function roll(values, types, skipped, ticket) {
  const belts = [...document.querySelectorAll('#line .belt')];
  const machines = [...document.querySelectorAll('#line > .machine')];
  belts.forEach((belt, i) => i > 0 && belt.replaceChildren());
  let before = level().source.value;
  for (let i = 0; i < values.length; i++) {
    machines[i].classList.add('working');
    belts[i].classList.add('running');
    await pause(skipped);
    if (ticket !== generation) return false;
    machines[i].classList.remove('working');
    belts[i].classList.remove('running');
    fill(belts[i + 1], pipeline[i].id, before, values[i], types[i]);
    before = values[i];
  }
  await pause(skipped);
  return ticket === generation;
}

function jam(error, tags, inferred, chosen, title) {
  const [short, body] = problem(error, tags, inferred, chosen);
  say(false, title, ...body);
  const view = typeof error.node === 'object' && error.node && viewOf(error.node);
  if (!view) return $('feedback').scrollIntoView({ block: 'nearest' });
  view.classList.add('jammed');
  view.querySelector(':scope > .head').after(el('p', { className: 'jam-note', textContent: short }));
  view.scrollIntoView({ block: 'nearest' });
}

function succeed() {
  solved.add(current);
  if (current === 0) replaying = false;
  write(SOLVED, [...solved]);
  document.querySelector('.crate.goal').classList.add('full');
  renderLevels();
  const body = [text(level().lesson)];
  if (current + 1 < LEVELS.length) {
    body.push(button({ textContent: 'Nächstes Level', onclick: () => { open(current + 1); scrollTo(0, 0); } }));
  } else {
    body.push(el('h3', { textContent: 'Das nimmst du mit' }),
      el('ul', {}, ...LEVELS.map((entry, i) => el('li', {}, el('b', { textContent: `${entry.title}: ` }), entry.lesson, solved.has(i) ? '' : ' (noch offen)'))),
      text(solved.size === LEVELS.length ? 'Alle Level gelöst. Versuch jetzt, die Signatur von andThen aus dem Kopf aufzuschreiben.' : `${LEVELS.length - solved.size} Level sind noch offen.`));
  }
  say(true, 'Lieferung komplett!', ...body);
  $('feedback').scrollIntoView({ block: 'nearest' });
}

async function deliver() {
  if (pipeline.length === 0) return say(false, 'Das Band ist leer', text('Zieh zuerst eine Maschine aufs Band.'));
  marks = new Map();
  render();
  hideCoach();
  $('feedback').replaceChildren();
  $('feedback').className = '';
  const ticket = ++generation;
  const skipped = { now: false };
  const tags = tagNames();

  // First the program on its own, then the program with the student's types.
  const { error, inferred } = check(module, level(), pipeline);
  const stuck = !error || error.kind === 'goal' ? pipeline.length
    : pipeline.findIndex((step) => allNodes([step]).includes(error.node));
  const values = run(level(), pipeline.slice(0, stuck));
  const types = pipeline.slice(0, stuck).map((step) => parse(inferred.get(step).type));
  const wrongContent = !error && show(values.at(-1)) !== show(level().goal.value);

  const open_ = allNodes(pipeline).flatMap((node) => variables(node.id).filter((v) => !node.choices[v]).map((v) => ({ node, v })));
  if (!error && !wrongContent && open_.length) {
    say(false, 'Noch nicht startklar', text(`Sag zuerst, wofür die Typvariablen stehen. Offen: ${open_.map(({ node, v }) => `${tags.get(node)[v]} bei ${block(node).label}`).join(', ')}.`));
    return $('feedback').scrollIntoView({ block: 'nearest' });
  }

  const chosen = !error && !wrongContent ? check(module, level(), pipeline, { useChoices: true }) : null;
  if (chosen) {
    const wrong = [];
    for (const node of allNodes(pipeline)) {
      const mark = {};
      for (const v of variables(node.id)) {
        mark[v] = node.choices[v] === inferred.get(node).bindings[v] ? 'right' : 'wrong';
        if (mark[v] === 'wrong') wrong.push(`${tags.get(node)[v]} bei ${block(node).label}`);
      }
      marks.set(node, mark);
    }
    if (chosen.error) {
      render();
      hideCoach();
      jam(chosen.error, tags, inferred, true, 'Stau: Die Typen passen nicht');
      $('feedback').append(text(`Falsch: ${wrong.join(', ')}.`));
      return guide();
    }
  }

  $('start').textContent = 'Animation überspringen';
  const finished = await roll(values, types, skipped, ticket);
  $('start').textContent = 'Band starten';
  skipAnimation = null;
  if (!finished) return;

  if (error) jam(error, tags, inferred, false, error.kind === 'goal' ? 'Falsche Lieferung' : 'Stau!');
  else if (wrongContent) {
    say(false, 'Falsche Lieferung', text('Die Kiste hat die richtige Form, aber den falschen Inhalt. Vergleiche mit der Bestellung.'));
    $('feedback').scrollIntoView({ block: 'nearest' });
  } else {
    render();
    // The redraw emptied the belts again: put the delivered values back.
    skipped.now = true;
    await roll(values, types, skipped, ticket);
    succeed();
  }
  guide();
}

// ---- page ----------------------------------------------------------------------

function renderLevels() {
  $('levels').replaceChildren(...LEVELS.map((entry, index) => {
    const done = solved.has(index);
    const item = button({
      title: entry.title, className: done ? 'solved' : '',
      ariaLabel: `Level ${index + 1}: ${entry.title}${done ? ', gelöst' : ''}`,
      onclick: () => open(index),
    }, String(index + 1));
    if (done) item.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2 6.5 5 9.5 10 3" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>');
    item.dataset.focus = `level:${index}`;
    item.setAttribute('aria-current', String(index === current));
    return item;
  }));
}

function machineTile(id) {
  const full = limitReached(id);
  const tile = button({ className: `machine-tile ${full ? 'used-up' : ''}` },
    el('span', { className: 'name', textContent: STEPS[id].label }), signature(id),
    full && el('small', { textContent: 'schon verwendet' }));
  tile.dataset.focus = `step:${id}`;
  return draggable(tile, { kind: 'step', id });
}

function functionTile(id) {
  const tile = button({ className: `function-tile ${armed?.id === id ? 'selected' : ''}` },
    el('span', { className: 'name', textContent: FUNCTIONS[id].label }), signature(id));
  tile.dataset.focus = `fn:${id}`;
  tile.setAttribute('aria-pressed', String(armed?.id === id));
  return draggable(tile, { kind: 'fn', id });
}

function typeTile(type) {
  const picked = armed?.kind === 'type' && armed.id === type;
  const tile = button({ className: picked ? 'selected' : '', ariaLabel: type }, typeOf(type));
  tile.setAttribute('aria-pressed', String(picked));
  if (type === 'String' || type === 'Integer') tile.dataset.comparable = 'true';
  tile.dataset.focus = `type:${type}`;
  return draggable(tile, { kind: 'type', id: type });
}

let shownHints = 1;
function renderHints() {
  const { hints } = level();
  $('hints').replaceChildren(...hints.slice(0, shownHints).map((hint) => el('li', { textContent: hint })));
  $('more').hidden = shownHints >= hints.length;
}

function render() {
  const focused = document.activeElement?.dataset?.focus;
  const { title, intro, source, goal, steps, functions, types } = level();
  renderLevels();
  $('title').textContent = `Level ${current + 1}: ${title}`;
  $('intro').textContent = intro;
  renderHints();

  $('types').replaceChildren(...types.map(typeTile));
  $('types').classList.remove('comparable-hint');
  $('methods').replaceChildren(...steps.map(machineTile));
  $('functions-box').hidden = functions.length === 0;
  $('functions').replaceChildren(...functions.map(functionTile));

  const tags = tagNames();
  // Every belt section takes a machine: new ones and moved ones.
  const belt = (index) => dropTarget(el('div', { className: 'belt' }), 'step', { index });
  const parts = [crate('Rohstoff', source.type, source.value, 'source')];
  pipeline.forEach((node, index) => parts.push(belt(index), machine(node, tags, () => pipeline.splice(pipeline.indexOf(node), 1))));
  const last = belt(pipeline.length);
  last.append(el('span', { textContent: pipeline.length ? 'Nächste Maschine hierher' : 'Maschine hierher ziehen' }));
  parts.push(last, crate('Bestellung', goal.type, goal.value, 'goal'));
  $('line').replaceChildren(...parts);
  $('java').textContent = javaProgram(level(), pipeline);
  $('undo').disabled = histories[current].length === 0;
  if (focused) document.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  guide();
}

function guide() {
  const coaching = coach({ active: current === 0 && (replaying || !solved.has(0)), pipeline });
  $('replay').hidden = current !== 0 || coaching;
}

function open(index) {
  if (index !== current) {
    shownHints = 1;
    $('hint').open = false;
  }
  current = index;
  pipeline = restore(drafts[current]);
  armed = null;
  marks = new Map();
  changed();
}

$('start').onclick = () => (skipAnimation ? skipAnimation() : deliver().catch((error) => say(false, 'Der Prüfer ist abgestürzt', text(`Lade die Seite neu. ${error.message}`))));
$('undo').onclick = undo;
$('reset').onclick = () => { if (pipeline.length) mutate(() => (pipeline = [])); };
$('replay').onclick = () => {
  replaying = true;
  restartTutorial();
  open(0);
  if (pipeline.length) mutate(() => (pipeline = []));
};
$('more').onclick = () => { shownHints++; renderHints(); };
addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && armed) { armed = null; render(); }
  if (event.key.toLowerCase() === 'z' && (event.ctrlKey || event.metaKey) && !event.shiftKey) { event.preventDefault(); undo(); }
});
open(0);
