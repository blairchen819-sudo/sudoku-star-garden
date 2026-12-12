// Drives the 数字小侦探 tray screen the way a child does: look, wait for the lids, pick, then count.
// `advance(ms)` moves an installed page clock; without it the helpers wait in real time.
const shell = scope => scope.locator('.detective-shell');

export const detectivePhase = scope => shell(scope).getAttribute('data-phase');

export async function waitDetective(scope, phase, timeout) {
  await scope.locator(`.detective-shell[data-phase="${phase}"]`).waitFor({ timeout });
}

// The shell ignores taps for a moment after each new screen.
export async function pressDetective(page, name, { advance, scope = page, touch = false } = {}) {
  const button = shell(scope).getByRole('button', { name, exact: true });
  await button.waitFor();
  if (advance) await advance(400);
  else await page.waitForTimeout(400);
  await (touch ? button.tap() : button.click());
}

export const trayCounts = scope => scope.locator('.detective-tray')
  .evaluateAll(trays => trays.map(tray => tray.querySelectorAll('.detective-piece').length));

// Opens the level if needed, remembers both trays while they are open and picks once they cover.
export async function lookAndPick(page, { advance, scope = page, touch = false, pick = 'more', lookFor = 7_000 } = {}) {
  if (await detectivePhase(scope) !== 'watch') await pressDetective(page, '开始看线索', { advance, scope, touch });
  await waitDetective(scope, 'watch');
  const counts = await trayCounts(scope);
  if (advance) await advance(lookFor);
  await waitDetective(scope, 'compare', 15_000);
  const more = counts[0] > counts[1] ? 0 : 1;
  const tray = scope.locator(`.detective-tray[data-side="${pick === 'more' ? more : 1 - more}"]`);
  await (touch ? tray.tap() : tray.click());
  if (pick === 'more') {
    await waitDetective(scope, 'offer');
  } else {
    // A wrong pick shows both trays and retries the level with a new pair.
    await waitDetective(scope, 'reveal');
    await pressDetective(page, '再试这关', { advance, scope, touch });
    await waitDetective(scope, 'ready');
  }
  return counts;
}

export async function countBoth(page, counts, { advance, scope = page, touch = false } = {}) {
  await pressDetective(page, '挑战加分', { advance, scope, touch });
  await waitDetective(scope, 'numbers');
  const pad = scope.locator('.detective-pad');
  for (const count of counts) {
    const key = pad.getByRole('button', { name: String(count), exact: true });
    await (touch ? key.tap() : key.click());
  }
  await pressDetective(page, '提交两盘答案', { advance, scope, touch });
  await waitDetective(scope, 'reveal');
}

export async function skipBonus(page, options = {}) {
  await pressDetective(page, '跳过加分', options);
  await waitDetective(options.scope ?? page, 'reveal');
}

// Plays from the current level to the end with both counts right: 2 points a level.
export async function playRound(page, options = {}) {
  const scope = options.scope ?? page;
  for (;;) {
    const counts = await lookAndPick(page, options);
    await countBoth(page, counts, options);
    const last = await shell(scope).getByRole('button', { name: '查看本局成绩', exact: true }).count();
    await pressDetective(page, last ? '查看本局成绩' : '下一关', options);
    if (last) break;
  }
  await waitDetective(scope, 'done');
}

export async function endRound(page, options = {}) {
  const scope = options.scope ?? page;
  await pressDetective(page, '结束本局', options);
  const confirm = scope.locator('dialog.detective-sheet').getByRole('button', { name: '结束并结算' });
  await (options.touch ? confirm.tap() : confirm.click());
  await waitDetective(scope, 'done');
}

// 家长观察 keeps the earlier question rounds at 0 points.
export async function openObservation(page, difficulty = '入门观察', { scope = page, touch = false } = {}) {
  const observe = shell(scope).getByRole('button', { name: '家长观察', exact: true });
  await (touch ? observe.tap() : observe.click());
  const choice = scope.locator('dialog.detective-sheet').getByRole('button', { name: difficulty });
  await (touch ? choice.tap() : choice.click());
  await scope.locator('#new-game-play .edu-game').waitFor();
}
