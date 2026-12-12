// Old guest play saved its progress unprefixed in this origin's localStorage. The
// family shell only reads it: nothing here writes, merges or uploads the guest save.
import { exportPlaySave, FAMILY_SAVE_KEY, readFamily } from '/play/family.js';
import { LEGACY_SAVE_KEY, SAVE_KEY, V2_SAVE_KEY, V3_SAVE_KEY, V4_SAVE_KEY } from '/play/progress.js';
import { monthlyProgress } from '/play/rewards.js';

export const guestSaveKeys = [FAMILY_SAVE_KEY, SAVE_KEY, V4_SAVE_KEY, V3_SAVE_KEY, V2_SAVE_KEY, LEGACY_SAVE_KEY];

export function findGuestSave(storage = localStorage) {
  for (const key of guestSaveKeys) {
    const raw = storage.getItem(key);
    if (raw === null) continue;
    try {
      const family = readFamily(raw, key !== FAMILY_SAVE_KEY);
      const months = Object.values(family.rewards.months);
      return {
        key, raw, file: exportPlaySave(family), score: family.score,
        available: monthlyProgress(family.rewards).available,
        redemptions: months.reduce((total, month) => total + month.redemptions.length, 0),
      };
    } catch {
      return { key, raw, file: raw };
    }
  }
  return null;
}

export function showGuestArchive(doc = document, storage = localStorage) {
  const guest = findGuestSave(storage);
  const section = doc.getElementById('guest-archive');
  if (!guest || !section) return null;
  doc.getElementById('guest-archive-summary').textContent = Number.isSafeInteger(guest.score)
    ? `总积分 ${guest.score} 分，本月可用 ${guest.available} 分，兑换记录 ${guest.redemptions} 条。`
    : '这份旧存档无法读取，下载会保存它的原始内容。';
  doc.getElementById('guest-archive-download').onclick = () => {
    const url = URL.createObjectURL(new Blob([guest.file], { type: 'application/json' }));
    const link = doc.createElement('a');
    link.href = url;
    link.download = Number.isSafeInteger(guest.score) ? 'star-sudoku-play-save.json' : 'star-sudoku-guest-raw.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  section.hidden = false;
  return guest;
}
