import { LEVELS, puzzleFor } from '../dist/puzzles.js';

export const expectedTiers = { warmup: 1, easy: 1, medium: 2, hard: 3, easy6: 1, medium6: 2, hard6: 3 };

const range = (length) => Array.from({ length }, (_, i) => i);

export function geometry({ size, boxRows, boxCols }) {
  const digits = range(size).map((i) => i + 1);
  const cells = range(size ** 2);
  const rows = range(size).map((row) => range(size).map((col) => row * size + col));
  const cols = range(size).map((col) => rows.map((row) => row[col]));
  const boxAt = cells.map((i) =>
    Math.floor(Math.floor(i / size) / boxRows) * (size / boxCols) + Math.floor(i % size / boxCols));
  const boxes = range(size).map((box) => cells.filter((i) => boxAt[i] === box));
  const rowAt = cells.map((i) => Math.floor(i / size));
  const colAt = cells.map((i) => i % size);
  const units = [...rows, ...cols, ...boxes];
  const peers = cells.map((i) => [...new Set([...rows[rowAt[i]], ...cols[colAt[i]], ...boxes[boxAt[i]]])]
    .filter((peer) => peer !== i));
  return { size, boxRows, boxCols, digits, cells, rows, cols, boxes, units, peers, rowAt, colAt, boxAt };
}

function permutations(elements) {
  if (!elements.length) return [[]];
  return elements.flatMap((element, i) =>
    permutations(elements.filter((_, j) => i !== j)).map((rest) => [element, ...rest]));
}

function axisOrders(size, boxSpan) {
  const groupOrders = permutations(range(size / boxSpan));
  const insideOrders = permutations(range(boxSpan));
  return groupOrders.flatMap((order) => order.reduce((prefixes, group) =>
    prefixes.flatMap((prefix) => insideOrders.map((inside) =>
      [...prefix, ...inside.map((i) => group * boxSpan + i)])), [[]]));
}

function layoutTransforms({ size, boxRows, boxCols }) {
  const rows = axisOrders(size, boxRows);
  const cols = axisOrders(size, boxCols);
  const transposes = boxRows === boxCols ? [false, true] : [false];
  return transposes.flatMap((transpose) => rows.flatMap((r) => cols.map((c) => r.flatMap((row) =>
    c.map((col) => transpose ? col * size + row : row * size + col)))));
}

export function normalizedSolution(grid, indexes) {
  const digits = [];
  let highest = 0;
  return indexes.map((i) => digits[grid[i]] ??= ++highest).join('');
}

function transformMask(mask, transform) {
  let result = 0;
  for (let i = 0; i < transform.length; i += 1) {
    result |= ((mask >> transform[i]) & 1) << i;
  }
  return result;
}

export function warmupClassifier() {
  const layout = geometry(LEVELS.warmup);
  const { digits, cells, peers } = layout;
  const transforms = layoutTransforms(layout);
  const solutions = [];
  const working = [];
  function enumerate(index) {
    if (index === cells.length) {
      solutions.push([...working]);
      return;
    }
    for (const digit of digits) {
      if (peers[index].some((peer) => peer < index && working[peer] === digit)) continue;
      working[index] = digit;
      enumerate(index + 1);
    }
  }
  enumerate(0);
  const classes = new Map();
  for (const solution of solutions) {
    const normalized = normalizedSolution(solution, cells);
    if (classes.has(normalized)) continue;
    const orbit = transforms.map((transform) => normalizedSolution(solution, transform));
    const representative = Array.from([...orbit].sort()[0], Number);
    for (const transform of transforms) {
      const form = normalizedSolution(representative, transform);
      if (!classes.has(form)) classes.set(form, { representative: representative.join(''), inverses: [] });
      const inverse = [];
      transform.forEach((source, dest) => { inverse[source] = dest; });
      classes.get(form).inverses.push(inverse);
    }
  }
  const canonicalSolutions = [...new Set([...classes.values()].map(({ representative }) => representative))];
  function classify(clues, solution) {
    const normalized = normalizedSolution(solution, cells);
    const { representative, inverses } = classes.get(normalized);
    const mask = clues.reduce((code, value, i) => code | (Number(Boolean(value)) << i), 0);
    const canonical = Math.min(...inverses.map((inverse) => transformMask(mask, inverse)));
    return `${representative}:${canonical}`;
  }
  function classifyMask(clues) {
    const mask = clues.reduce((code, value, i) => code | (Number(Boolean(value)) << i), 0);
    return Math.min(...transforms.map((transform) => transformMask(mask, transform)));
  }
  return { classify, classifyMask, layout, solutions, canonicalSolutions };
}

export function legacyPuzzles() {
  return Object.entries(LEVELS).flatMap(([level, { size }]) =>
    range(4).map((serial) => ({ size, level, ...puzzleFor(level, serial) })));
}

// Every listed statistic survives digit relabeling and geometry-preserving
// line permutations. For square boxes, taking the lesser of both orientations
// also preserves transposition. A collision is discarded conservatively.
export function layoutInvariant(clues, layout, includeDigits = true) {
  const { size, boxRows, boxCols, cells, rows, cols, boxes, rowAt, colAt, boxAt, digits } = layout;
  const count = (unit) => unit.reduce((total, i) => total + Number(Boolean(clues[i])), 0);
  const rowCounts = rows.map(count);
  const colCounts = cols.map(count);
  const boxCounts = boxes.map(count);
  const byDigit = digits.map((digit) => cells.filter((i) => clues[i] === digit));
  const ordered = (values) => values.map((value) => JSON.stringify(value)).sort();
  const axis = (counts, axisSpan, lines, perpendicularSpan) =>
    ordered(Array.from({ length: size / axisSpan }, (_, group) =>
      ordered(Array.from({ length: axisSpan }, (_, offset) => {
        const lineIndex = group * axisSpan + offset;
        const line = lines[lineIndex];
        const across = Array.from({ length: size / perpendicularSpan }, (_, stack) =>
          count(line.slice(stack * perpendicularSpan, (stack + 1) * perpendicularSpan))).sort();
        return [counts[lineIndex], across];
      }))));
  const rowGroups = axis(rowCounts, boxRows, rows, boxCols);
  const colGroups = axis(colCounts, boxCols, cols, boxRows);
  const boxGroups = ordered(boxCounts);
  function key(transpose) {
    const throughCell = (i) => {
      const row = rowCounts[rowAt[i]];
      const col = colCounts[colAt[i]];
      return transpose ? [col, row, boxCounts[boxAt[i]]] : [row, col, boxCounts[boxAt[i]]];
    };
    const boxesByLines = ordered(boxes.map((box) => ordered(box.filter((i) => clues[i]).map(throughCell))));
    const digitGroups = includeDigits ? ordered(byDigit.map((group) => ordered(group.map(throughCell)))) : [];
    const lineGroups = transpose ? [colGroups, rowGroups] : [rowGroups, colGroups];
    return JSON.stringify([lineGroups, boxGroups, boxesByLines, digitGroups]);
  }
  return boxRows === boxCols ? [key(false), key(true)].sort()[0] : key(false);
}

export function catalogClassifier(size) {
  if (size === 4) {
    const { classify, classifyMask } = warmupClassifier();
    return { equivalence: classify, layout: classifyMask };
  }
  const layout = geometry(Object.values(LEVELS).find((level) => level.size === size));
  return {
    equivalence: (clues) => layoutInvariant(clues, layout),
    layout: (clues) => layoutInvariant(clues, layout, false),
  };
}
