/**
 * Dismiss the constellation draw modal after a sudoku win.
 * Product still auto-opens `#star-card-dialog`; legacy walkthroughs must clear it
 * before tapping masthead controls (题库 / 恐龙 / 贴纸册).
 */
export async function dismissStarCardDialog(page) {
  const isOpen = await page.evaluate(
    () => document.getElementById('star-card-dialog')?.open === true,
  );
  if (!isOpen) return false;
  await page.locator('#star-card-close').tap();
  await page.waitForFunction(() => !document.getElementById('star-card-dialog')?.open);
  return true;
}
