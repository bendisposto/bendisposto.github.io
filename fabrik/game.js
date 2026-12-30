// Game logic without DOM: talks to the Wasm checker, evaluates and prints Java.
//
// A pipeline is a list of nodes `{ id, args: [node | null], choices: {} }`.

import { STEPS, FUNCTIONS, JAVA_PRELUDE } from './levels.js';

const CAPACITY = 16 * 1024;

export function checkText(module, text) {
  const wasm = new WebAssembly.Instance(module, {}).exports;
  wasm.__wasm_call_ctors?.();
  const bytes = new TextEncoder().encode(text);
  const input = wasm.blood_alloc(bytes.length, 16) >>> 0;
  const output = wasm.blood_alloc(CAPACITY, 16) >>> 0;
  if (!input || !output) throw new Error('out of memory');
  new Uint8Array(wasm.memory.buffer).set(bytes, input);
  const length = Number(wasm.generics_check(input, bytes.length, output, CAPACITY));
  if (length === 0) throw new Error('checker returned nothing');
  return new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, output, length));
}

export const block = (node) => STEPS[node.id] ?? FUNCTIONS[node.id];

export const newNode = (id) => ({ id, args: (STEPS[id] ?? FUNCTIONS[id]).params.map(() => null), choices: {} });

const ORDER = ['A', 'B', 'C', 'E', 'T', 'U', 'R'];

/** Type variables of a block, inputs before results. */
export function variables(id) {
  const signature = (STEPS[id] ?? FUNCTIONS[id]).sig.join(' ');
  return [...new Set([...signature.matchAll(/\?(\w+)/g)].map((match) => match[1]))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
}

/**
 * Type-checks a pipeline. Returns the first error (or null) and, per node,
 * what the checker inferred. With `useChoices`, the types the student put into
 * the sockets are constraints, as explicit type arguments are in Java.
 */
export function check(module, level, pipeline, { useChoices = false } = {}) {
  const lines = [level.goal.type];
  const order = [];
  const visit = (node, previous, wanted) => {
    if (!node) {
      order.push(null);
      lines.push('_');
      return;
    }
    order.push(node);
    if (node === 'source') {
      lines.push(level.source.type);
      return;
    }
    // A predicate reference is also a Function<T, Boolean>, depending on the slot.
    const { asFunction } = block(node);
    let signature = (asFunction && wanted?.startsWith('Function') ? [asFunction] : block(node).sig).join('\t');
    if (useChoices) signature = signature.replace(/\?(\w+)!?/g, (variable, name) => node.choices[name] ?? variable);
    lines.push(signature);
    const isStep = node.id in STEPS;
    if (isStep) previous.visit();
    const { sig } = block(node);
    node.args.forEach((arg, i) => visit(arg, undefined, sig[sig.length - node.args.length + i]));
  };
  const visitStep = (index) => {
    if (index < 0) return visit('source');
    visit(pipeline[index], { visit: () => visitStep(index - 1) });
  };
  visitStep(pipeline.length - 1);

  const report = checkText(module, lines.join('\n')).trimEnd().split('\n');
  const [verdict, kind, node, param, expected, actual] = report[0].split('\t');
  const error = verdict === 'ok' ? null
    : { kind, node: order[Number(node)], param: Number(param), expected, actual };
  const inferred = new Map();
  for (const line of report.slice(1)) {
    const [, index, type, ...bindings] = line.split('\t');
    inferred.set(order[Number(index)], {
      type,
      bindings: Object.fromEntries(bindings.map((binding) => binding.split('='))),
    });
  }
  return { error, inferred };
}

/** All nodes of a pipeline including nested function arguments. */
export function allNodes(pipeline) {
  const nodes = [];
  const walk = (node) => {
    if (!node) return;
    nodes.push(node);
    node.args.forEach(walk);
  };
  pipeline.forEach(walk);
  return nodes;
}

const evaluate = (node) => block(node).run(...node.args.map(evaluate));

/** Values after each step. Only call this on a well-typed pipeline. */
export function run(level, pipeline) {
  let value = level.source.value;
  return pipeline.map((node) => (value = STEPS[node.id].run(value, ...node.args.map(evaluate))));
}

/** Formats like Java's toString. */
export function show(value) {
  if (Array.isArray(value)) return `[${value.map(show).join(', ')}]`;
  if (value && typeof value === 'object') {
    if (value.optional) return value.optional.length ? `Optional[${show(value.optional[0])}]` : 'Optional.empty';
    return value.name ?? value.title;
  }
  return String(value);
}

const expression = (node) => (node ? block(node).code(...node.args.map(expression)) : '/* ? */');

export function javaLine(level, pipeline) {
  let code = level.source.code;
  for (const node of pipeline) code = STEPS[node.id].code(code, ...node.args.map(expression));
  return `${level.goal.type} result = ${code};`;
}

export function javaProgram(level, pipeline) {
  const helpers = [...new Set(allNodes(pipeline).map((node) => block(node).helper).filter(Boolean))];
  return `import java.util.*;
import java.util.function.*;
import java.util.stream.*;

${JAVA_PRELUDE}

public class Main {
${helpers.map((helper) => `    ${helper}`).join('\n')}
    public static void main(String[] args) {
${level.source.java}
${javaLine(level, pipeline)}
System.out.println(result);
    }
}
`;
}
