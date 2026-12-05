const bit = (digit) => 1 << (digit - 1);
const single = (mask) => mask !== 0 && (mask & (mask - 1)) === 0;
const popcounts = Uint8Array.from({ length: 1 << 9 }, (_, mask) => mask.toString(2).replaceAll('0', '').length);
const full = (size) => (1 << size) - 1;

export function shuffled(values, random) {
  const order = [...values];
  for (let end = order.length - 1; end > 0; end -= 1) {
    const next = random(end + 1);
    [order[end], order[next]] = [order[next], order[end]];
  }
  return order;
}

export function seededRandom(seed) {
  let state = seed >>> 0;
  return (bound) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % bound;
  };
}

// Search chooses a blank with fewest legal values. With an empty grid and an
// RNG it constructs a fresh complete answer; without an RNG it counts answers.
export function search(clues, layout, { limit = 2, random } = {}) {
  const { size, cells, rowAt, colAt, boxAt } = layout;
  const grid = Uint8Array.from(clues);
  const rows = new Uint16Array(size);
  const cols = new Uint16Array(size);
  const boxes = new Uint16Array(size);
  const all = full(size);
  let first;
  let found = 0;
  for (const i of cells) {
    if (!grid[i]) continue;
    const mark = bit(grid[i]);
    const [row, col, box] = [rowAt[i], colAt[i], boxAt[i]];
    if ((rows[row] | cols[col] | boxes[box]) & mark) return { found };
    rows[row] |= mark;
    cols[col] |= mark;
    boxes[box] |= mark;
  }

  function visit() {
    let cell = -1;
    let options = all;
    for (const i of cells) {
      if (grid[i]) continue;
      const mask = all & ~(rows[rowAt[i]] | cols[colAt[i]] | boxes[boxAt[i]]);
      if (!mask) return;
      if (cell === -1 || popcounts[mask] < popcounts[options]) {
        cell = i;
        options = mask;
        if (single(mask)) break;
      }
    }
    if (cell === -1) {
      if (!found) first = Array.from(grid);
      found += 1;
      return;
    }

    const [row, col, box] = [rowAt[cell], colAt[cell], boxAt[cell]];
    const digits = [];
    for (let mask = options; mask; mask &= mask - 1) digits.push(32 - Math.clz32(mask & -mask));
    for (const digit of random ? shuffled(digits, random) : digits) {
      const mark = bit(digit);
      grid[cell] = digit;
      rows[row] |= mark;
      cols[col] |= mark;
      boxes[box] |= mark;
      visit();
      rows[row] ^= mark;
      cols[col] ^= mark;
      boxes[box] ^= mark;
      if (found >= limit) break;
    }
    grid[cell] = 0;
  }

  visit();
  return { found, first };
}

// The current project tiers require the same priority order: naked singles,
// hidden singles in rows/columns/boxes, then pointing from a box onto a line.
export function techniqueTier(clues, layout) {
  const { cells, size, units, peers, boxes, rows, cols, rowAt, colAt, boxAt } = layout;
  const candidates = new Uint16Array(cells.length);
  const placed = Uint8Array.from(clues);
  let blanks = placed.filter((value) => !value).length;
  let tier = 1;
  for (const i of cells) {
    if (placed[i]) continue;
    const used = peers[i].reduce((mask, peer) => placed[peer] ? mask | bit(placed[peer]) : mask, 0);
    candidates[i] = full(size) & ~used;
  }

  function assign(cell, mark) {
    placed[cell] = 32 - Math.clz32(mark);
    candidates[cell] = 0;
    blanks -= 1;
    for (const peer of peers[cell]) candidates[peer] &= ~mark;
  }

  function hiddenSingle() {
    for (const unit of units) {
      let once = 0;
      let repeated = 0;
      for (const cell of unit) {
        repeated |= once & candidates[cell];
        once |= candidates[cell];
      }
      const marks = once & ~repeated;
      if (marks) {
        const mark = marks & -marks;
        return [unit.find((cell) => candidates[cell] & mark), mark];
      }
    }
    return null;
  }

  function pointing() {
    let changed = false;
    for (let box = 0; box < boxes.length; box += 1) {
      for (let mark = 1; mark <= full(size); mark <<= 1) {
        const matches = boxes[box].filter((cell) => candidates[cell] & mark);
        if (matches.length < 2) continue;
        const row = rowAt[matches[0]];
        const col = colAt[matches[0]];
        const line = matches.every((cell) => rowAt[cell] === row) ? rows[row]
          : matches.every((cell) => colAt[cell] === col) ? cols[col] : [];
        for (const cell of line) {
          if (boxAt[cell] !== box && (candidates[cell] & mark)) {
            candidates[cell] &= ~mark;
            changed = true;
          }
        }
      }
    }
    return changed;
  }

  while (blanks) {
    const cell = candidates.findIndex(single);
    if (cell !== -1) {
      assign(cell, candidates[cell]);
      continue;
    }
    const hidden = hiddenSingle();
    if (hidden) {
      assign(...hidden);
      tier = Math.max(tier, 2);
      continue;
    }
    if (!pointing()) return null;
    tier = 3;
  }
  return tier;
}
