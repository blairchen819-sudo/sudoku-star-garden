import { flow } from './sql-flow.js';
import { dayMs, eventRow, games, shanghaiDate } from './events.js';

export const roles = [
  { username: 'synthetic-alpha', password: 'Local-Synthetic-Alpha-41!' },
  { username: 'synthetic-beta', password: 'Local-Synthetic-Beta-72!' },
];

export function seedSynthetic(store, now = Date.now(), { accountSync = false } = {}) {
  return store.transaction(flow(function* () {
    if (yield store.sql.get('SELECT 1 FROM families LIMIT 1')) return;
    const todayShanghai = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
    const noonShanghai = Date.parse(todayShanghai + 'T04:00:00.000Z');
    for (const [familyIndex, role] of roles.entries()) {
      const { family, profile } = yield store.createFamily(role.username, role.password);
      if (accountSync) {
        if (familyIndex === 0) yield store.sql.run("INSERT INTO profiles (id, family_id) VALUES ('synthetic-alpha-extra', ?)", family);
        continue;
      }
      // Insert fixture round starts while leaving both profiles at default consent off.
      // Historical rows represent simulated previously consented sessions.
      for (const day of [2, 1]) {
        for (const [gameIndex, game] of games.entries()) {
          const started = new Date(noonShanghai - day * dayMs + gameIndex * 60000).toISOString();
          const roundId = `fixture-${familyIndex}-${day}-${game}`;
          const round = { profile_id: profile, round_id: roundId, game, mode: 'observation', started_at_utc: started };
          yield store.sql.run('INSERT INTO rounds VALUES (?, ?, ?, ?, ?, ?, NULL, 0)', profile, roundId, game, round.mode, started, shanghaiDate(started));
          const received = new Date(Date.parse(started) + 3000).toISOString();
          for (const event of fixtureEvents(round)) yield store.insertEvent(eventRow(event, round, received));
        }
      }
      const started = new Date(noonShanghai - dayMs + 3600000).toISOString();
      for (const mode of ['play', 'teaching']) {
        const round = { profile_id: profile, round_id: 'fixture-extra-' + mode, game: 'dino-ten', mode };
        yield store.sql.run('INSERT INTO rounds VALUES (?, ?, ?, ?, ?, ?, NULL, 0)', profile, round.round_id, round.game, mode, started, shanghaiDate(started));
        const teaching = mode === 'teaching';
        yield store.insertEvent(eventRow({
          round_id: round.round_id, event_id: 'fixture-extra-event-' + mode, seq: 1,
          phase: teaching ? 'lesson' : 'settlement', category: teaching ? 'instruction' : 'reward',
          bank_version: 'fixture-v1', schema_version: 1, occurred_at_utc: started,
          event_type: teaching ? 'answer' : 'reward', outcome: 'correct',
          details: teaching ? { combination: [2, 8] } : { points: 5, reward_card: 'fixture-card' },
        }, round, started));
      }
    }
  }));
}

function fixtureEvents(round) {
  const day = Number(round.round_id.split('-')[2]);
  const details = {
    sudoku: { board: 'fixture-board', cell: 4, digit: 2 },
    'dino-ten': { cards: [2, 8, 3, 7, 1, 5], combination: [2, 8], signature: [2, 8], card_count: 2 },
    'egg-delivery': { route: 'fixture-route', route_length: 4, turns: 1, branches: 1, step: 1, expected_step: 2, actual_step: 2 },
    'insect-light': { target: day === 2 ? 'go' : 'no_go', opportunity: true, presentation_ms: 400,
      window_ms: 700, clicked: day === 1, ...(day === 1 ? { reaction_ms: 300 } : {}) },
    'number-detective': { kind: 'number_line', min: 0, max: 20, ticks: [0, 10, 20], target: 12, selection: 11, absolute_error: 1 },
  };
  const base = {
    round_id: round.round_id, phase: 'formal', category: 'observation', item_id: 'fixture-item',
    bank_version: 'fixture-v' + day, condition: 'condition-' + day, presentation_order: 1,
    frozen_ref: 'fixture-seed-' + day, difficulty: 'intro', schema_version: day,
  };
  return [
    { ...base, event_id: round.round_id + '-1', seq: 1, event_type: 'present', occurred_at_utc: round.started_at_utc },
    { ...base, event_id: round.round_id + '-2', seq: 2, event_type: 'answer',
      occurred_at_utc: new Date(Date.parse(round.started_at_utc) + 600).toISOString(),
      outcome: round.game === 'insect-light' ? (day === 2 ? 'unanswered' : 'incorrect') : 'correct',
      hint: { status: 'not_applicable' }, details: details[round.game] },
    { ...base, event_id: round.round_id + '-4', seq: 4, event_type: 'end',
      outcome: 'interrupted', end_reason: 'offline', time_source: 'missing' },
  ];
}
