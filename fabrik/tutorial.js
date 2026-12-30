// Guided introduction on level 1: a mouse pointer demonstrates the next move
// (repeated after a pause), the student does it, then the next one plays. The step
// follows from what is on the floor.

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (selector) => document.querySelector(selector);
const make = (tag, properties = {}) => Object.assign(document.createElement(tag), properties);

const ring = make('div', { className: 'coach-ring' });
const ghost = make('div', { className: 'coach-ghost' });
const pointer = make('div', {
  className: 'coach-pointer',
  innerHTML: '<svg viewBox="0 0 24 24" width="40" height="40"><path d="M3 2v17l5-4 3 7 4-2-3-6h7z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>',
});
for (const part of [ghost, pointer]) part.setAttribute('aria-hidden', 'true');
const bar = document.getElementById('coachbar');
const layer = make('div', { className: 'coach', hidden: true });
layer.append(ring, ghost, pointer);
document.body.append(layer);

const SKIPPED = 'generics-factory-tour-skipped';
const remember = (value) => { try { localStorage.setItem(SKIPPED, value); } catch { /* storage is optional */ } };
let skipped = false;
try { skipped = localStorage.getItem(SKIPPED) === 'yes'; } catch { /* storage is optional */ }
let step = null;
let frame = 0;
let started = 0;

/** Which move comes next for this state of level 1? */
function nextStep({ pipeline }) {
  const wrong = pipeline.findIndex((node, i) => i > 0 || node.id !== 'first');
  if (wrong >= 0) {
    return { key: `remove${wrong}`, number: 1, text: 'Diese Maschine passt hier nicht: Klick auf „entfernen“.',
      find: () => document.querySelectorAll('#line > .machine')[wrong]?.querySelector('.remove') };
  }
  if (pipeline.length === 0) {
    return { key: 'machine', number: 1, from: '#methods [data-id="first"]', target: '#line [data-drop="step"]',
      text: 'Zieh die Maschine first aufs Band.' };
  }
  if (pipeline[0].choices.T !== 'String') {
    return { key: 'type', number: 2, from: '#types [data-id="String"]', target: '#line [data-drop="type"]', holes: true,
      text: 'Zieh den Typ String in die Buchse T.' };
  }
  return { key: 'start', number: 3, target: '#start', text: 'Starte das Band.' };
}

const targetOf = ({ target, find }) => (find ? find() : $(target));
const ease = (t) => t * t * (3 - 2 * t);
/** 0 before `from`, 1 after `to`, eased in between. */
const phase = (time, from, to) => ease(Math.min(1, Math.max(0, (time - from) / (to - from))));
const centre = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const place = (element, x, y) => Object.assign(element.style, { left: `${x}px`, top: `${y}px` });

// One demonstration, in milliseconds: approach, press, drag (or just click), release, rest.
const DURATION = 3200;
const PAUSE = 5000;

function draw(now) {
  frame = requestAnimationFrame(draw);
  const target = targetOf(step);
  const source = step.from && $(step.from);
  // Stay out of the way while the student is dragging.
  const busy = Boolean($('.ghost'));
  pointer.hidden = ghost.hidden = busy || !target;
  ring.hidden = !target;
  if (!target) return;

  const to = target.getBoundingClientRect();
  place(ring, to.x - 6, to.y - 6);
  Object.assign(ring.style, { width: `${to.width + 12}px`, height: `${to.height + 12}px` });

  const time = calm ? 0 : (now - started) % (DURATION + PAUSE);
  if (time > DURATION) pointer.hidden = true;
  const end = centre(to);
  const begin = source ? centre(source.getBoundingClientRect()) : { x: end.x + 140, y: end.y + 100 };
  let at;
  if (source) {
    // Reduced motion: no travel, the pointer rests on what has to be picked up.
    const approach = phase(time, 0, 500);
    const drag = phase(time, 800, 2200);
    at = calm ? begin : {
      x: begin.x + 40 * (1 - approach) + (end.x - begin.x) * drag,
      y: begin.y + 40 * (1 - approach) + (end.y - begin.y) * drag,
    };
  } else {
    const approach = calm ? 1 : phase(time, 0, 1200);
    at = { x: begin.x + (end.x - begin.x) * approach, y: begin.y + (end.y - begin.y) * approach };
  }
  const pressed = source ? time > 600 && time < 2400 : time > 1400 && time < 1700;
  place(pointer, at.x - 5, at.y - 3);
  pointer.classList.toggle('pressed', pressed);
  layer.classList.toggle('dropped', time > (source ? 2400 : 1700) && time < 2900);
  ghost.hidden ||= !source || calm || time < 700 || time > 2400;
  place(ghost, at.x - ghost.offsetWidth / 2, at.y - ghost.offsetHeight / 2);
}

export function hideCoach() {
  cancelAnimationFrame(frame);
  layer.hidden = bar.hidden = true;
  step = null;
  for (const marked of document.querySelectorAll('.coach-pulse')) marked.classList.remove('coach-pulse');
}

/** Call after every render. `active` is true while level 1 is open and unsolved. */
export function coach(state) {
  const previous = step?.key;
  hideCoach();
  if (!state.active || skipped) return false;
  step = nextStep(state);
  layer.hidden = bar.hidden = false;

  const source = step.from && $(step.from);
  if (source) {
    const copy = source.cloneNode(true);
    copy.removeAttribute('data-id');
    copy.tabIndex = -1;
    ghost.replaceChildren(copy);
    ghost.style.width = `${source.offsetWidth}px`;
    source.classList.add('coach-pulse');
  } else {
    ghost.replaceChildren();
  }
  if (step.holes) document.querySelectorAll('#line .machine .hole-type').forEach((hole) => hole.classList.add('coach-pulse'));

  const skip = make('button', { type: 'button', className: 'coach-skip', textContent: 'Überspringen' });
  skip.onclick = () => {
    skipped = true;
    remember('yes');
    hideCoach();
    const replay = document.getElementById('replay');
    replay.hidden = false;
    replay.focus();
  };
  bar.replaceChildren(make('b', { textContent: `${step.number} / 3` }), make('span', { textContent: step.text }), skip);

  // Bring both ends of the move into view, the target last.
  if (previous !== step.key) {
    source?.scrollIntoView({ block: 'nearest' });
    targetOf(step)?.scrollIntoView({ block: 'nearest' });
    started = performance.now();
  }
  frame = requestAnimationFrame(draw);
  return true;
}

export function restartTutorial() {
  hideCoach(); // forget the current step, so that it plays again
  skipped = false;
  remember('no');
}
