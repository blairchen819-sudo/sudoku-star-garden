import {
  combinedStarAlbum, normalizeStarAlbum, randomStarSeed, starCardFor,
  validStarSeed, weightedDrawForLedger,
} from './star-album.js';
import { starLedgerProjection, updateStarLedger } from './star-ledger.js';
import { describeStarDraw, setupStars } from './star-view.js';

export function setupFamilyStars(saveKey, privateGame, onOpen) {
  const albumKey = saveKey + ':constellations';
  let album;
  let pending = {};
  const view = setupStars({
    getAlbum: () => album,
    getPendingMessage: () => Object.keys(pending).length ? '卡片抽取待家庭档案确认。' : '',
    onOpenChange: open => { if (open) onOpen(); },
  });
  const opener = document.getElementById('star-album-open');
  view.setOpener(opener);
  opener.dataset.ready = '';

  function refresh(family) {
    const raw = localStorage.getItem(albumKey);
    let saved;
    try { saved = JSON.parse(raw); } catch { /* Start with the account's recoverable history. */ }
    const epoch = privateGame.account ? privateGame.accountEpoch : undefined;
    const { base, seed, ledger } = saved?.epoch === epoch ? saved ?? {} : {};
    const accountStars = privateGame.readStars?.();
    const source = accountStars?.legacy ?? family.constellations;
    const legacy = base ?? normalizeStarAlbum(source);
    const authoritativeSeed = seed ?? validStarSeed(legacy.seed) ?? randomStarSeed();
    const prior = ledger ?? { pending: [], counts: {}, draws: {}, last: null };
    const confirmed = accountStars?.confirmed ?? {};
    if (!privateGame.account) {
      const oldIds = new Set(family.constellations?.pending ?? []);
      const ids = new Set([...oldIds, ...(family.constellationsV2?.pending ?? [])]);
      const completed = new Set(family.completed);
      for (const month of Object.values(family.rewards.months)) {
        for (const row of month.completions) {
          if (row.source === 'sudoku' && row.points > 0 && ids.has(row.roundId) && completed.has(row.roundId)) {
            confirmed[row.roundId] = { at: row.at, legacy: oldIds.has(row.roundId) };
          }
        }
      }
    }
    const result = updateStarLedger(prior, Object.keys(confirmed), (id, current) => {
      const { at, legacy: oldRule } = confirmed[id];
      if (oldRule || Object.hasOwn(legacy.draws, id)) {
        return { id: legacy.draws[id]?.id ?? starCardFor(authoritativeSeed, id), at, rule: 'legacy' };
      }
      return { ...weightedDrawForLedger(authoritativeSeed, id, current, legacy), at };
    });
    const legacyPending = new Set([...(base?.pending ?? []),
      ...(privateGame.account && Array.isArray(source?.pending) ? source.pending : [])]);
    const savedBase = normalizeStarAlbum(legacy);
    const stillPending = [...legacyPending].filter(id => !Object.hasOwn(result.ledger.draws, id));
    if (stillPending.length) savedBase.pending = stillPending;
    const snapshot = JSON.stringify({ epoch, base: savedBase, seed: authoritativeSeed, ledger: result.ledger });
    if (privateGame.closed?.()) return new Map();
    if (raw !== snapshot) localStorage.setItem(albumKey, snapshot);
    privateGame.clearStars?.(Object.keys(confirmed));
    album = combinedStarAlbum({ ...family, constellations: legacy, constellationsV2: starLedgerProjection(result.ledger) });
    pending = accountStars?.pending ?? {};
    view.refresh();
    return result.applied;
  }

  return {
    key: albumKey, refresh,
    message: id => pending[id] ? '卡片抽取待家庭档案确认。' : describeStarDraw(album?.draws[id]),
    showDraw: (id, target) => view.showDraw(album.draws[id], target),
  };
}
