export const LEVELS = Object.freeze({
  warmup: Object.freeze({ label: '热身', size: 4, box: 2, points: 10 }),
  easy: Object.freeze({ label: '简单', size: 9, box: 3, points: 20 }),
  medium: Object.freeze({ label: '进阶', size: 9, box: 3, points: 35 }),
  hard: Object.freeze({ label: '挑战', size: 9, box: 3, points: 50 }),
});

// Original clue/solution pairs. Order and transformation are part of the v1 saved-game format.
const seeds = {
  warmup: [
    ['4031102030100143', '4231132434122143'],
    ['2100040112300302', '2143342112344312'],
    ['4000102024130040', '4231132424133142'],
    ['3140003100044000', '3142243113244213'],
  ],
  easy: [
    ['005000209060720084000004567412580006503640001000031800054000010690012453100006700',
      '745168239369725184821394567412589376583647921976231845254973618697812453138456792'],
    ['306502100010049200200701983780400002000937800009200031070003050000170300034800600',
      '396582174817349265245761983783416592521937846469258731172693458658174329934825617'],
    ['598003012000200890200008300605012009000760500970005040709006200804027600000854000',
      '598673412367241895241598367685412739413769528972385146759136284834927651126854973'],
    ['000417806000028030100500009720006080601300507008700000052000308000005000470839105',
      '239417856564928731187563249725196483641382597398754612952641378813275964476839125'],
  ],
  medium: [
    ['105000076870600300609002004000000283590000047200147000050301408000400035000500001',
      '125834976874695312639712854417956283596283147283147569752361498961428735348579621'],
    ['300000090010270500080100070007859130208000040930600750700080315000004000000030029',
      '372465891419278563586193274647859132258317946931642758724986315193524687865731429'],
    ['000007810000100500060400300008026050046300000020800069000000904487905621000000030',
      '234597816879163542165482397918726453546319278723854169352671984487935621691248735'],
    ['090052600000000035000374010050400360000080000080500700300040806010769500006000001',
      '493152687721698435568374912159427368237986154684513729375241896812769543946835271'],
  ],
  hard: [
    ['719000000008000000060900201102000008000600000030000924021000007943706000680040010',
      '719862435258134796364957281172493568495628173836571924521389647943716852687245319'],
    ['000000090000000504803050602000614905004000000090000003006700200209040070100063040',
      '415326798962187534873459612738614925624935187591872463346798251289541376157263849'],
    ['006317000703008001504600000600080305008040070000000109000204000002000014030000000',
      '986317452723458691514629738671982345398145276245736189157294863862573914439861527'],
    ['030090000040000100700000862000701000103860000000302090095000000060000300800006940',
      '231698457648527139759413862924751683173869524586342791395184276462975318817236945'],
  ],
};

function range(length) {
  return Array.from({ length }, (_, index) => index);
}

function shuffled(length, next) {
  const order = range(length);
  for (let last = length - 1; last > 0; last -= 1) {
    const other = next() % (last + 1);
    [order[last], order[other]] = [order[other], order[last]];
  }
  return order;
}

export function puzzleFor(level, serial = 0) {
  if (!Object.prototype.hasOwnProperty.call(seeds, level) || !Number.isSafeInteger(serial) || serial < 0) {
    throw new RangeError('Invalid puzzle level or serial');
  }

  const { size, box } = LEVELS[level];
  const catalog = seeds[level];
  const [clues, solution] = catalog[serial % catalog.length];
  const id = `v1-${level}-${serial}`;
  if (serial < catalog.length) {
    return { id, clues: Array.from(clues, Number), solution: Array.from(solution, Number) };
  }

  // Permute only whole bands/stacks and rows/columns within them. Transposition and
  // digit relabeling also preserve rows, columns, boxes, uniqueness and difficulty.
  let state = (serial ^ Math.floor(serial / 0x100000000)) >>> 0;
  function next() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    // Mix high and low bits so small bounds in the shuffle still vary.
    return (Math.imul(state ^ (state >>> 16), 0x45d9f3b) ^ (state >>> 7)) >>> 0;
  }
  function axis() {
    return shuffled(box, next).flatMap(group =>
      shuffled(box, next).map(index => group * box + index));
  }
  const rows = axis();
  const columns = axis();
  const digits = [0, ...shuffled(size, next).map(index => index + 1)];
  const transpose = next() % 2 === 0;
  function transform(grid) {
    return rows.flatMap(row => columns.map(column => {
      const index = transpose ? column * size + row : row * size + column;
      return digits[Number(grid[index])];
    }));
  }
  return { id, clues: transform(clues), solution: transform(solution) };
}
