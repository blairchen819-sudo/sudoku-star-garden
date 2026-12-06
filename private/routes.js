import { flow } from './sql-flow.js';

export const routes = [
  ['POST', /^\/api\/login$/, null, (store, _, __, body) => store.login(body)],
  ['GET', /^\/api\/profiles$/, 'parent', (store, session) => store.profiles(session)],
  ['PUT', /^\/api\/profiles\/([\w.-]+)\/consent$/, 'parent', (store, session, id, body) => store.consent(session, id, body)],
  ['POST', /^\/api\/profiles\/([\w.-]+)\/game-session$/, 'parent', (store, session, id) => store.gameSession(session, id)],
  ['POST', /^\/api\/profiles\/([\w.-]+)\/account-session$/, 'parent', (store, session, id) => store.accountSession(session, id)],
  ['GET', /^\/api\/profiles\/([\w.-]+)\/play-state$/, 'parent', (store, session, id) => store.parentPlay(session, id)],
  ['POST', /^\/api\/profiles\/([\w.-]+)\/play-import$/, 'parent', (store, session, id, body) => store.importPlay(session, id, body)],
  ['PUT', /^\/api\/profiles\/([\w.-]+)\/play-settings$/, 'parent', (store, session, id, body) => store.playSettings(session, id, body)],
  ['GET', /^\/api\/game\/play-state$/, 'game', (store, session) => store.accountRead(session)],
  ['PUT', /^\/api\/game\/play-state$/, 'game', (store, session, _, body) => store.accountWrite(session, body)],
  ['GET', /^\/api\/profiles\/([\w.-]+)\/(events|export)$/, 'parent', (store, session, id, _, params) => store.query(session, id, params)],
  ['DELETE', /^\/api\/profiles\/([\w.-]+)$/, 'parent', (store, session, id) => {
    return store.deleteProfile(session, id);
  }],
  ['GET', /^\/api\/profiles\/([\w.-]+)\/limits$/, 'parent', (store, session, id) => store.parentLimits(session, id)],
  ['PUT', /^\/api\/profiles\/([\w.-]+)\/limits\/([\w.-]+)$/, 'parent',
    (store, session, id, body, _, game) => store.setLimit(session, id, game, body)],
  ['GET', /^\/api\/profiles\/([\w.-]+)\/paired-device$/, 'parent', (store, session, id) => store.pairedDevices(session, id)],
  ['DELETE', /^\/api\/profiles\/([\w.-]+)\/paired-device\/([a-f0-9]{64})$/, 'parent',
    (store, session, id, _, __, scope) => store.revokeDevice(session, id, scope)],
  ['POST', /^\/api\/profiles\/([\w.-]+)\/paired-device$/, 'parent', (store, session, id, body) => store.bindDevice(session, id, body)],
  ['POST', /^\/api\/game\/away-slots$/, 'game', (store, session) => store.awaySlots(session)],
  ['POST', /^\/api\/game\/away-rounds$/, 'game', (store, session, _, body) => store.redeemAway(session, body)],
  ['GET', /^\/api\/game\/limits$/, 'game', (store, session) => store.gameLimits(session)],
  ['POST', /^\/api\/game\/check$/, 'game', () => ({ authorized: true })],
  ['POST', /^\/api\/game\/rounds$/, 'game', (store, session, _, body) => store.start(session, body)],
  ['POST', /^\/api\/game\/rounds\/([\w.-]+)\/attach$/, 'game', (store, session, id) => store.attach(session, id)],
  ['GET', /^\/api\/game\/dino-seen$/, 'game', flow(function* (store, session) { return { seen: yield store.dinoSeen(session) }; })],
  ['POST', /^\/api\/game\/rounds\/([\w.-]+)\/dino-seen$/, 'game', (store, session, id, body) => store.claimDino(session, id, body)],
  ['POST', /^\/api\/game\/events$/, 'game', flow(function* (store, session, _, body) { return { receipts: yield store.submit(session, body) }; })],
];
