export const games = ['sudoku', 'dino-ten', 'egg-delivery', 'insect-light', 'number-detective'];
export const modes = ['play', 'observation', 'practice', 'teaching'];
export const categories = ['play', 'observation', 'instruction', 'reward'];
export const dayMs = 86400000;

export class RequestError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

export function requireThat(condition, code = 'invalid_input', status = 400) {
  if (!condition) throw new RequestError(status, code);
}

export const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(value);
export const int = value => Number.isSafeInteger(value) && value >= 0 && value <= 86400000;
const signed = value => Number.isSafeInteger(value) && Math.abs(value) <= 1000000;
const bool = value => typeof value === 'boolean';
const one = (...values) => value => values.includes(value);
const list = validator => value => Array.isArray(value) && value.length <= 81 && value.every(validator);
export function shape(value, validators) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value));
  for (const [key, entry] of Object.entries(value)) {
    requireThat(Object.hasOwn(validators, key) && validators[key](entry), 'invalid_field');
  }
}

export function isUtc(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

const shanghai = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });
export function shanghaiDate(utc) {
  return shanghai.format(new Date(utc));
}

const detailsByGame = {
  sudoku: { board: id, cell: int, digit: int, independent: bool, revision_of: id },
  'dino-ten': { cards: list(int), combination: list(int), signature: list(int), duplicate: bool,
    independent_combinations: int, card_count: one(2, 3), reward_card: id, points: int },
  'egg-delivery': { route: id, route_length: int, turns: int, branches: int, step: int, expected_step: int,
    actual_step: int, correct_steps: int, sequence_error: bool, prefix_correct: int, first_error_step: int,
    valid_routes: int, total_routes: int,
    expected_direction: one('up', 'down', 'left', 'right'), direction: one('up', 'down', 'left', 'right') },
  'insect-light': { trial: int, target: one('go', 'no_go'), opportunity: bool, presentation_ms: int,
    window_ms: int, clicked: bool, reaction_ms: int },
  'number-detective': { kind: one('quantity_match', 'comparison', 'number_line', 'tray_compare', 'tray_count'), min: signed,
    max: signed, distractors: list(signed), ticks: list(signed), target: signed, selection: signed,
    correct_item: id, absolute_error: int, level: int, counts: list(int), guesses: list(int), exact: int, watch_ms: int },
};
const hint = { status: one('shown', 'none', 'not_applicable', 'missing'), timing: one('before', 'after'),
  type: one('visual', 'audio', 'rule', 'solution'), reviewed: bool, elapsed_ms: int };
const feedback = { status: one('shown', 'none', 'not_applicable', 'missing'),
  timing: one('before', 'after'), type: one('visual', 'audio', 'correctness'), elapsed_ms: int };
const common = {
  round_id: id, event_id: id, seq: int, phase: one('preview', 'formal', 'lesson', 'practice', 'settlement'),
  category: one(...categories), item_id: id, bank_version: id, difficulty: id, condition: id,
  presentation_order: int, frozen_ref: id, occurred_at_utc: isUtc,
  time_source: one('client', 'client_unreliable', 'missing'),
  event_type: one('start', 'present', 'answer', 'edit', 'erase', 'undo', 'note_add', 'note_remove',
    'preview', 'hide', 'review', 'step', 'hint', 'feedback', 'pause', 'resume', 'end', 'reward'),
  response: value => shape(value, { action: one('tap', 'no_tap', 'select', 'enter', 'erase', 'none'),
    selection: signed, values: list(signed), choice: id }) === undefined,
  outcome: one('correct', 'incorrect', 'unanswered', 'interrupted', 'not_presented', 'missing'),
  hint: value => shape(value, hint) === undefined,
  feedback: value => shape(value, feedback) === undefined,
  end_reason: one('completed', 'manual', 'timeout', 'offline', 'recovered', 'hidden', 'migration', 'expired'),
  active_ms: int, schema_version: one(1, 2),
};

function stableJson(value) {
  if (value == null) return null;
  return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))));
}

export function eventRow(event, round, received) {
  const { game, mode, profile_id } = round;
  shape(event, { ...common, details: value => shape(value, detailsByGame[game]) === undefined });
  for (const field of ['round_id', 'event_id', 'seq', 'phase', 'category', 'bank_version', 'event_type', 'schema_version']) {
    requireThat(Object.hasOwn(event, field), 'missing_field');
  }
  requireThat(event.seq >= 1);
  const timing = event.time_source ?? (event.occurred_at_utc ? 'client' : 'missing');
  requireThat(Boolean(event.occurred_at_utc) === (timing !== 'missing'));
  if (event.category === 'observation') {
    requireThat(mode === 'observation' && event.phase === 'formal' && event.condition && event.frozen_ref &&
      event.item_id && Number.isInteger(event.presentation_order), 'missing_observation_context');
  }
  if (event.category === 'reward') requireThat(mode === 'play' && event.phase === 'settlement');
  if (event.phase === 'formal' && mode === 'observation') requireThat(event.category === 'observation');
  if (event.details?.opportunity === true) {
    requireThat(event.event_type === 'answer' && ['go', 'no_go'].includes(event.details.target) &&
      typeof event.details.clicked === 'boolean' && event.details.window_ms > 0 &&
      event.details.presentation_ms > 0 && !['missing', 'interrupted', 'not_presented'].includes(event.outcome));
  }
  if (event.details?.reaction_ms != null) {
    requireThat(event.category === 'observation' && event.details.opportunity === true &&
      event.details.clicked && event.details.reaction_ms <= event.details.window_ms);
  }
  return {
    profile_id, round_id: event.round_id, event_id: event.event_id, seq: event.seq, game, mode,
    phase: event.phase, category: event.category, item_id: event.item_id ?? null,
    bank_version: event.bank_version, difficulty: event.difficulty ?? null, condition: event.condition ?? null,
    presentation_order: event.presentation_order ?? null, frozen_ref: event.frozen_ref ?? null,
    occurred_at_utc: event.occurred_at_utc ?? null, shanghai_date: shanghaiDate(event.occurred_at_utc ?? received),
    received_at_utc: received, time_source: timing, event_type: event.event_type,
    response: stableJson(event.response), outcome: event.outcome ?? null, hint: stableJson(event.hint),
    feedback: stableJson(event.feedback), end_reason: event.end_reason ?? null, active_ms: event.active_ms ?? null,
    schema_version: event.schema_version, details: stableJson(event.details),
  };
}
