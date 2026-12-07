// Headless full-matrix browser verification for EDU-INSECT-LIGHT-1207-01 (Chromium & WebKit).
// Usage: node scripts/insect-light-browser-check.mjs [chromium|webkit|all]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { createInsectLight, insectLevelRules, planInsect } from '../dist/insect-light.js';
import { INSECT_BANK_VERSION, insectObservationBank } from '../dist/games-common.js';
import { insectBank, nextUnseenInsectSequence } from '../dist/library/insect-sequences.js';
import { FAMILY_SAVE_KEY, readFamily, serializeFamily } from '../dist/family.js';
import { applyDraw } from '../dist/dino-album.js';
import { monthlyProgress, recordCompletion } from '../dist/rewards.js';
import { STAR_CARD_IDS, starResultFor } from '../dist/star-album.js';
import { ensureRound } from '../dist/progress.js';
import { openStore } from '../private/store.js';
import { privateServer } from '../private/server.js';
import { roles, seedSynthetic } from '../private/seed.js';

const requested = process.argv[2] ?? 'all';
const engines = requested === 'all' ? ['chromium', 'webkit'] : [requested];
const distRoot = new URL('../dist/', import.meta.url);
const mimeTypes = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  webp: 'image/webp',
  mp3: 'audio/mpeg',
  svg: 'image/svg+xml',
  txt: 'text/plain',
  json: 'application/json',
};

function startStaticDistServer() {
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (!/^[\w./-]+$/.test(rel) || rel.includes('..')) {
      res.writeHead(404).end();
      return;
    }
    try {
      const body = await readFile(new URL(rel, distRoot));
      res.writeHead(200, {
        'Content-Type': mimeTypes[rel.split('.').at(-1)] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return server;
}

async function waitInsectPlan(page, { storageExpr = `localStorage.getItem(${JSON.stringify(FAMILY_SAVE_KEY)})`, mode = null, level = null } = {}) {
  await page.locator('.insect-target[data-live]').waitFor();
  return page.evaluate(({ storageExpr, mode, level }) => {
    const family = JSON.parse(eval(storageExpr));
    const round = family.protection.rounds.findLast(r =>
      r.game === 'insect-light' && (!mode || (mode === 'observation' ? r.mode === 'observation' : r.mode !== 'observation')));
    if (level != null && round?.plan?.level !== level) return null;
    return round?.plan ?? null;
  }, { storageExpr, mode, level });
}

async function driveTrial(page, {
  shouldTap = false,
  tapAtMs = 150,
  expectedGoal = null,
  expectedWindowMs = 1800,
  verifyWindowHeld = false,
  advance = (p, ms) => p.clock.runFor(ms),
} = {}) {
  const target = page.locator('.insect-target[data-live]');
  await target.waitFor();
  const goal = await target.getAttribute('data-signal');
  if (expectedGoal) assert.equal(goal, expectedGoal);
  if (verifyWindowHeld) {
    assert.equal(await page.locator('.insect-sign-word').innerText(), goal === 'go' ? '点' : '等');
    assert.equal(await page.locator('.insect-sign-icon svg path').count(), 1);
  }
  await advance(page, tapAtMs);
  if (shouldTap) {
    await target.click();
    if (verifyWindowHeld) {
      assert.equal(await target.getAttribute('data-press'), '');
      const holdCheckMs = Math.min(700, Math.max(150, expectedWindowMs - tapAtMs - 450));
      await advance(page, holdCheckMs);
      // Response window must NOT be shortened by tap or press feedback.
      assert.equal(await page.locator('.insect-target[data-live]').count(), 1);
      assert.equal(await page.locator('.insect-target').getAttribute('data-signal'), goal);
      const tail = Math.max(60, expectedWindowMs - tapAtMs - holdCheckMs);
      if (tail > 80) await advance(page, tail - 50);
      await advance(page, 80);
    } else {
      const tail = Math.max(60, expectedWindowMs - tapAtMs);
      if (tail > 80) await advance(page, tail - 50);
      await advance(page, 80);
    }
  } else {
    if (verifyWindowHeld) {
      const holdCheckMs = Math.min(700, Math.max(150, expectedWindowMs - tapAtMs - 450));
      await advance(page, holdCheckMs);
      assert.equal(await page.locator('.insect-target[data-live]').count(), 1);
      const tail = Math.max(60, expectedWindowMs - tapAtMs - holdCheckMs);
      if (tail > 80) await advance(page, tail - 50);
      await advance(page, 80);
    } else {
      const tail = Math.max(60, expectedWindowMs - tapAtMs);
      if (tail > 80) await advance(page, tail - 50);
      await advance(page, 80);
    }
  }
  await page.locator('.insect-target:not([data-live])').waitFor();
  return goal;
}

async function completeTutorial(page, advance = (p, ms) => p.clock.runFor(ms)) {
  await page.getByRole('button', { name: '今日挑战', exact: true }).click();
  await page.getByRole('button', { name: '开始练习', exact: true }).click();
  // Wait for Go trial and tap it.
  await page.locator('.insect-target[data-signal="go"][data-live]').waitFor();
  await advance(page, 120);
  await page.locator('.insect-target').click();
  await page.getByRole('button', { name: '练习等一等', exact: true }).click();
  // First tap early on Stop to verify explicit retry guidance.
  await page.locator('.insect-target[data-signal="stop"][data-live]').waitFor();
  await advance(page, 120);
  await page.locator('.insect-target').click();
  await page.locator('.insect-title').getByText('再等一等').waitFor();
  await page.getByRole('button', { name: '再试一次', exact: true }).click();
  // Wait out full Stop window without tapping.
  await page.locator('.insect-target[data-signal="stop"][data-live]').waitFor();
  await advance(page, 1900);
  await page.locator('.insect-title').getByText('点和等，你都会了！').waitFor();
  await page.getByRole('button', { name: '回到今日挑战', exact: true }).click();
}

async function playLevel(page, {
  goals,
  windowMs,
  gapMs = 450,
  hitCount = goals.filter(g => g === 'go').length,
  falseTapCount = 0,
  tapAtMs = 140,
  verifyFirstWindow = false,
  testGapAndDragOut = false,
  seenBugs = null,
  advance = (p, ms) => p.clock.runFor(ms),
}) {
  let greensTapped = 0;
  let redsTapped = 0;
  for (let i = 0; i < goals.length; i++) {
    const goal = goals[i];
    await page.locator(`.insect-target[data-signal="${goal}"][data-live]`).waitFor();
    if (seenBugs) {
      const bugSrc = await page.locator('.insect-bug').getAttribute('src');
      seenBugs.add(new URL(bugSrc).pathname);
    }
    if (testGapAndDragOut && i === 0 && goal === 'go') {
      // Drag-out from target to stage corner must NOT trigger tap.
      const targetBox = await page.locator('.insect-target').boundingBox();
      await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(2, 2);
      await page.mouse.up();
      assert.equal(await page.locator('.insect-target').getAttribute('data-press'), null);
    }
    let tap = false;
    if (goal === 'go' && greensTapped < hitCount) {
      tap = true;
      greensTapped++;
    } else if (goal === 'stop' && redsTapped < falseTapCount) {
      tap = true;
      redsTapped++;
    }
    await driveTrial(page, {
      shouldTap: tap,
      tapAtMs,
      expectedGoal: goal,
      expectedWindowMs: windowMs,
      verifyWindowHeld: verifyFirstWindow && i === 0,
      advance,
    });
    if (tap && testGapAndDragOut && i === 0) {
      // Second tap on same trial or during gap must be ignored.
      await page.locator('.insect-target').click({ force: true }).catch(() => {});
    }
    if (i + 1 < goals.length) {
      await advance(page, gapMs + 30);
    }
  }
}

async function runPublicMatrix(engine) {
  const browser = await playwrightEngine(engine).launch({ headless: true });
  const server = startStaticDistServer();
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const base = `http://127.0.0.1:${server.address().port}/`;
  const errors = [];

  try {
    // 1. Check sequence inventory: >= 32 valid sequences per tier L1..L8 and 128 observation sequences.
    for (let level = 1; level <= 8; level++) {
      assert.ok(insectBank(level).practice.length >= 32, `Level ${level} pool >= 32`);
      const seen = [];
      for (let day = 0; day < 40; day++) {
        const picked = nextUnseenInsectSequence({ mode: 'practice', level, seen, fallbackSeed: 120700 + day });
        assert.ok(picked && picked.goals.length === insectLevelRules(level, 'practice').trials);
        seen.push({ item_id: picked.id });
      }
      assert.equal(new Set(seen.map(s => s.item_id)).size, 40);
    }
    assert.equal(insectObservationBank().length, 128);

    // 2. Test all 3 iPad viewports (768x1024, 820x1180, 1024x768) + non-color code + reduced motion + 3 SVGs.
    for (const [label, viewport, reducedMotion] of [
      ['768x1024 portrait', { width: 768, height: 1024 }, 'no-preference'],
      ['820x1180 portrait', { width: 820, height: 1180 }, 'no-preference'],
      ['1024x768 landscape', { width: 1024, height: 768 }, 'reduce'],
    ]) {
      const context = await browser.newContext({ viewport, hasTouch: true, reducedMotion });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.on('pageerror', err => errors.push(`${engine} ${label}: ${err.message}`));
      await page.clock.install({ time: new Date('2026-12-07T02:00:00Z') });
      await page.goto(base + '#insect-light');
      await page.locator('.insect-shell').waitFor();

      assert.equal(await page.locator('#new-game-options').isHidden(), true, 'old options hidden on insect-light');
      const layoutMetrics = await page.evaluate(() => {
        const doc = document.documentElement;
        const stage = document.querySelector('.insect-stage').getBoundingClientRect();
        const panel = document.querySelector('.insect-panel').getBoundingClientRect();
        const target = document.querySelector('.insect-target').getBoundingClientRect();
        const overlap = !(stage.right <= panel.left || panel.right <= stage.left ||
          stage.bottom <= panel.top || panel.bottom <= stage.top);
        return {
          overflowX: doc.scrollWidth > window.innerWidth,
          targetWidth: target.width,
          targetHeight: target.height,
          overlap,
          panelInViewport: panel.bottom <= window.innerHeight && panel.right <= window.innerWidth,
          stageInViewport: stage.bottom <= window.innerHeight && stage.right <= window.innerWidth,
        };
      });
      assert.equal(layoutMetrics.overflowX, false, `${label} no horizontal overflow`);
      assert.equal(layoutMetrics.overlap, false, `${label} stage/panel non-overlapping`);
      assert.ok(layoutMetrics.targetWidth >= 180 && layoutMetrics.targetHeight >= 180, `${label} big touch target`);
      assert.ok(layoutMetrics.stageInViewport && layoutMetrics.panelInViewport, `${label} fits viewport`);

      // Verify all 3 original SVGs load cleanly.
      const svgCheck = await page.evaluate(async () => Promise.all(
        ['ladybug', 'dragonfly', 'bee'].map(name => new Promise(resolve => {
          const img = new Image();
          img.onload = () => resolve({ name, ok: img.naturalWidth > 0 && img.naturalHeight > 0 });
          img.onerror = () => resolve({ name, ok: false });
          img.src = `/media/insect/${name}.svg`;
        })),
      ));
      assert.ok(svgCheck.every(entry => entry.ok), JSON.stringify(svgCheck));

      await completeTutorial(page);
      assert.equal(await page.evaluate(k => JSON.parse(localStorage.getItem(k)).protection.rounds.length, FAMILY_SAVE_KEY), 0);

      await page.getByRole('button', { name: '今日挑战', exact: true }).click();
      await page.getByRole('button', { name: '开始', exact: true }).click();

      // Measure same-position go vs stop signal geometry and verify grayscale readability.
      await page.evaluate(() => { document.querySelector('.insect-shell').style.filter = 'grayscale(100%)'; });
      const goals = (await waitInsectPlan(page, { mode: 'practice' })).sequence.goals;
      let goGeom = null;
      let stopGeom = null;
      const seenBugs = new Set();
      let greens = 0;
      for (let i = 0; i < goals.length; i++) {
        const goal = goals[i];
        await page.locator(`.insect-target[data-signal="${goal}"][data-live]`).waitFor();
        seenBugs.add(new URL(await page.locator('.insect-bug').getAttribute('src')).pathname);
        const geom = await page.evaluate(() => {
          const sig = document.querySelector('.insect-signal').getBoundingClientRect();
          const word = document.querySelector('.insect-sign-word');
          return {
            left: sig.left, top: sig.top, width: sig.width, height: sig.height,
            text: word.textContent,
            fontSize: getComputedStyle(word).fontSize,
            pathD: document.querySelector('.insect-sign-icon svg path').getAttribute('d'),
          };
        });
        if (goal === 'go' && !goGeom) goGeom = geom;
        if (goal === 'stop' && !stopGeom) stopGeom = geom;
        const tap = goal === 'go' && greens < 8; // exact 8/9 boundary pass
        if (tap) greens++;
        await driveTrial(page, {
          shouldTap: tap,
          tapAtMs: 160,
          expectedGoal: goal,
          expectedWindowMs: 1800,
          verifyWindowHeld: i < 2,
        });
        if (i + 1 < goals.length) await page.clock.runFor(480);
      }
      assert.ok(goGeom && stopGeom);
      assert.equal(goGeom.text, '点');
      assert.equal(stopGeom.text, '等');
      assert.notEqual(goGeom.pathD, stopGeom.pathD);
      assert.equal(goGeom.fontSize, stopGeom.fontSize);
      assert.ok(Math.abs(goGeom.top - stopGeom.top) <= 2 && Math.abs(goGeom.left - stopGeom.left) <= 2, 'signal plaque same position');
      assert.equal(seenBugs.size, 3, 'all 3 original insects appear');

      if (reducedMotion === 'reduce') {
        assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.insect-target')).transitionDuration), '0s');
      }
      await page.locator('.insect-title').getByText('又过一关！').waitFor();
      await page.getByRole('button', { name: '结束今天', exact: true }).click();
      await page.getByRole('button', { name: '结束并结算', exact: true }).click();
      await page.locator('.insect-meter').getByText('1 分').waitFor();
      await context.close();
      console.log(`PASS ${engine} · viewport ${label} (${reducedMotion}) · 3 SVGs · non-color same-pos plaque · 8/9 pass`);
    }

    // 3. Test failure boundaries: 7/9 -> 0 points, 9/9 + 1/3 red -> 0 points.
    for (const [label, opts] of [
      ['7/9 miss boundary = 0 pts', { hitCount: 7, falseTapCount: 0 }],
      ['9/9 + 1/3 false red tap = 0 pts', { hitCount: 9, falseTapCount: 1 }],
    ]) {
      const ctx = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true });
      const page = await ctx.newPage();
      page.setDefaultTimeout(10000);
      page.on('pageerror', err => errors.push(`${engine} ${label}: ${err.message}`));
      await page.clock.install({ time: new Date('2026-12-07T03:00:00Z') });
      await page.goto(base + '#insect-light');
      await completeTutorial(page);
      await page.getByRole('button', { name: '今日挑战', exact: true }).click();
      await page.getByRole('button', { name: '开始', exact: true }).click();
      const goals = (await waitInsectPlan(page, { mode: 'practice' })).sequence.goals;
      await playLevel(page, { goals, windowMs: 1800, ...opts, testGapAndDragOut: true });
      await page.locator('.insect-title').getByText('今天结束啦').waitFor();
      await page.locator('.insect-meter').getByText('0 分').waitFor();
      await ctx.close();
      console.log(`PASS ${engine} · ${label}`);
    }

    // 4. Test Level 1 -> Level 6 failure = 5 points (fast vs slow identical), same-day lock, next-day fresh L1 sequence.
    const scoresBySpeed = [];
    for (const [speedLabel, tapAtMs] of [['fast-80ms', 80], ['slow-680ms', 680]]) {
      const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true });
      const page = await ctx.newPage();
      page.setDefaultTimeout(10000);
      page.on('pageerror', err => errors.push(`${engine} ${speedLabel}: ${err.message}`));
      await page.clock.install({ time: new Date('2026-12-07T04:00:00Z') });
      await page.goto(base + '#insect-light');
      await completeTutorial(page);
      await page.getByRole('button', { name: '今日挑战', exact: true }).click();
      await page.getByRole('button', { name: '开始', exact: true }).click();
      const seenDay1 = [];
      for (let lvl = 1; lvl <= 5; lvl++) {
        const plan = await waitInsectPlan(page, { mode: 'practice', level: lvl });
        assert.equal(plan.level, lvl);
        assert.equal(plan.window_ms, insectLevelRules(lvl, 'practice').window_ms);
        assert.equal(plan.gap_ms, 450);
        seenDay1.push(plan.sequence.id);
        await playLevel(page, { goals: plan.sequence.goals, windowMs: plan.window_ms, tapAtMs });
        await page.locator('.insect-title').getByText('又过一关！').waitFor();
        await page.getByRole('button', { name: `挑战第 ${lvl + 1} 关`, exact: true }).click();
      }
      // Level 6: fail intentionally -> 5 points total.
      const plan6 = await waitInsectPlan(page, { mode: 'practice', level: 6 });
      assert.equal(plan6.level, 6);
      assert.equal(plan6.window_ms, 1200);
      await playLevel(page, { goals: plan6.sequence.goals, windowMs: 1200, hitCount: 0, falseTapCount: 1, tapAtMs });
      await page.locator('.insect-title').getByText('今天结束啦').waitFor();
      await page.locator('.insect-meter').getByText('5 分').waitFor();
      const savedDay1 = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), FAMILY_SAVE_KEY);
      const day1Score = monthlyProgress(savedDay1.rewards, Date.parse('2026-12-07T04:00:00Z')).available;
      assert.equal(day1Score, 5);
      scoresBySpeed.push(day1Score);

      // Reload & lobby reentry on same day stays locked at 5 points.
      await page.reload();
      await page.locator('.insect-meter').getByText('5 分').waitFor();
      await page.getByRole('button', { name: '今日挑战', exact: true }).waitFor({ state: 'hidden' });

      // Advance clock to next Shanghai day -> unlocks L1 with a fresh sequence.
      await page.clock.fastForward(24 * 3600 * 1000);
      await page.reload();
      await page.getByRole('button', { name: '今日挑战', exact: true }).click();
      await page.getByRole('button', { name: '开始', exact: true }).click();
      const day2Plan = await waitInsectPlan(page, { mode: 'practice', level: 1 });
      assert.equal(day2Plan.level, 1);
      assert.notEqual(day2Plan.sequence.id, seenDay1[0], 'next day draws a fresh L1 sequence');
      await ctx.close();
      console.log(`PASS ${engine} · ${speedLabel} L1-L5 pass + L6 fail = 5 pts, same-day locked, next-day new L1`);
    }
    assert.deepEqual(scoresBySpeed, [5, 5]);

    // 5. Legacy save preservation + other 4 games + mid-trial pause/visibility interruption replacement.
    const ctxLegacy = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true });
    const legacyPage = await ctxLegacy.newPage();
    legacyPage.setDefaultTimeout(10000);
    legacyPage.on('pageerror', err => errors.push(`${engine} legacy: ${err.message}`));
    const oldSave = readFamily(null, true);
    const baseTime = Date.parse('2026-12-07T05:00:00Z');
    recordCompletion(oldSave.rewards, 'legacy-sudoku-1', 120, baseTime - 86400000, 'sudoku');
    oldSave.score = 120;
    oldSave.dino.album = applyDraw(oldSave.dino.album, 'legacy-dino-1', 2, [0, 0]).album;
    const warmRound = ensureRound(oldSave, 'warmup');
    oldSave.constellations = {
      seed: '0'.repeat(32),
      draws: { [warmRound.id]: { id: STAR_CARD_IDS[0], rule: 'v2' } },
    };
    const serialized = serializeFamily(oldSave);
    await legacyPage.addInitScript(({ k, v }) => {
      if (!localStorage.getItem(k)) localStorage.setItem(k, v);
    }, { k: FAMILY_SAVE_KEY, v: serialized });
    await legacyPage.clock.install({ time: new Date(baseTime) });
    await legacyPage.goto(base);
    await legacyPage.locator('#lobby a[href="#sudoku"]').click();
    await legacyPage.locator('#score').getByText('120').waitFor();
    await legacyPage.locator('#star-album-open[data-ready]:visible').waitFor();
    await legacyPage.locator('#star-album-open').click();
    await legacyPage.locator('#star-album[open]').waitFor();
    await legacyPage.locator('#star-album-close').click();
    for (const [route, sel] of [
      ['#dino', '#dino-two'],
      ['#egg-delivery', '#new-game-options button'],
      ['#number-detective', '#new-game-options button'],
    ]) {
      await legacyPage.locator('#choose-lobby').click();
      await legacyPage.locator(`#lobby a[href="${route}"]`).click();
      await legacyPage.locator(sel).waitFor();
    }

    // Verify visibility/pause mid-trial in insect-light replaces trial so total effective opportunities stay 12.
    await legacyPage.locator('#choose-lobby').click();
    await legacyPage.locator('#lobby a[href="#insect-light"]').click();
    await completeTutorial(legacyPage);
    await legacyPage.getByRole('button', { name: '今日挑战', exact: true }).click();
    await legacyPage.getByRole('button', { name: '开始', exact: true }).click();
    await legacyPage.locator('.insect-target[data-live]').waitFor();
    await legacyPage.clock.runFor(200);
    await legacyPage.getByRole('button', { name: '暂停', exact: true }).click();
    await legacyPage.locator('.insect-title').getByText('先歇一下').waitFor();
    await legacyPage.getByRole('button', { name: '继续', exact: true }).click();
    const afterResume = await legacyPage.evaluate(k =>
      JSON.parse(localStorage.getItem(k)).protection.rounds.findLast(r => r.game === 'insect-light'), FAMILY_SAVE_KEY);
    // Interrupted slot stays at index 0 with attempt=1 & interruptions=1 so remaining effective opportunities stay 12.
    assert.deepEqual(
      [afterResume.snapshot.index, afterResume.snapshot.interruptions, afterResume.snapshot.attempt, afterResume.plan.sequence.goals.length],
      [0, 1, 1, 12],
    );

    // A fresh challenge saved before its first snapshot resumes after a refresh instead of ending as unsafe.
    await legacyPage.evaluate(k => {
      const save = JSON.parse(localStorage.getItem(k));
      const round = save.protection.rounds.findLast(r => r.game === 'insect-light');
      delete round.snapshot;
      localStorage.setItem(k, JSON.stringify(save));
    }, FAMILY_SAVE_KEY);
    await legacyPage.reload();
    await legacyPage.locator('.insect-target[data-live]').waitFor();
    assert.equal(await legacyPage.getByText('上一局无法安全恢复，已结束。').count(), 0);
    const resumedFresh = await legacyPage.evaluate(k =>
      JSON.parse(localStorage.getItem(k)).protection.rounds.findLast(r => r.game === 'insect-light'), FAMILY_SAVE_KEY);
    assert.ok(!resumedFresh.end_reason);

    // An old-bank round that the current server reserved (day-end deadline) restarts as a new level 1.
    await legacyPage.evaluate(k => {
      const save = JSON.parse(localStorage.getItem(k));
      const round = save.protection.rounds.findLast(r => r.game === 'insect-light');
      round.plan = { mode: 'practice', bank_version: 'insect-1', difficulty: 'low', item_id: 'insect-0101010101',
        window_ms: 1800, gap_ms: 450, sequence: { id: 'insect-0101010101', goals: Array(10).fill('go') } };
      round.item_ids = ['insect-0101010101'];
      round.deadline = Date.parse(`${round.started_shanghai_date}T00:00:00.000+08:00`) + 86_400_000;
      delete round.snapshot;
      localStorage.setItem(k, JSON.stringify(save));
    }, FAMILY_SAVE_KEY);
    await legacyPage.reload();
    await legacyPage.locator('.insect-target[data-live]').waitFor();
    const upgraded = await legacyPage.evaluate(k =>
      JSON.parse(localStorage.getItem(k)).protection.rounds.findLast(r => r.game === 'insect-light'), FAMILY_SAVE_KEY);
    assert.equal(upgraded.plan.bank_version, INSECT_BANK_VERSION);
    assert.equal(upgraded.plan.level, 1);
    assert.deepEqual(upgraded.item_ids, [upgraded.plan.sequence.id]);
    await ctxLegacy.close();
    console.log(`PASS ${engine} · legacy save + 4 other games + mid-trial pause replacement + fresh-round refresh`);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}

async function runFamilyAccountMatrix(engine) {
  const tmpDir = await mkdtemp(join(tmpdir(), 'insect-light-family-check-'));
  const keyfile = join(tmpDir, 'server.key');
  const certfile = join(tmpDir, 'server.crt');
  execFileSync(process.env.OPENSSL_BIN ?? 'openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', keyfile, '-out', certfile,
  ], { stdio: 'ignore' });
  const tls = { key: await readFile(keyfile), cert: await readFile(certfile) };

  let currentTime = Date.parse('2026-12-07T15:50:00Z'); // 23:50 Asia/Shanghai on 2026-12-07
  const clock = () => currentTime;
  const store = openStore(':memory:', clock, { accountSync: true });
  await seedSynthetic(store, currentTime, { accountSync: true });
  const server = privateServer(store, { tls }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `https://127.0.0.1:${server.address().port}`;
  const browser = await playwrightEngine(engine).launch({ headless: true });
  const errors = [];
  const httpErrors = [];
  let pageA;
  let pageB;
  let pageParent;

  try {
    const [ctxA, ctxB, ctxParent] = await Promise.all([
      browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 768, height: 1024 }, hasTouch: true }),
      browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 820, height: 1180 }, hasTouch: true }),
      browser.newContext({ ignoreHTTPSErrors: true, acceptDownloads: true }),
    ]);
    [pageA, pageB, pageParent] = await Promise.all([ctxA.newPage(), ctxB.newPage(), ctxParent.newPage()]);
    for (const p of [pageA, pageB, pageParent]) {
      p.setDefaultTimeout(15000);
      p.on('pageerror', err => errors.push(`${engine} family: ${err.message}`));
      await p.clock.install({ time: currentTime });
    }

    async function api(ctx, path, method = 'GET', data, token) {
      const res = await ctx.request.fetch(base + '/api' + path, {
        method, data, headers: token ? { Authorization: 'Bearer ' + token } : {},
      });
      return { status: res.status(), body: await res.json() };
    }

    let playStateSettlement = null;
    for (const [label, p] of [['A', pageA], ['B', pageB]]) {
      p.on('response', async res => {
        if (res.status() >= 400) httpErrors.push({ page: label, status: res.status(), url: res.url(), body: await res.text().catch(() => '') });
      });
    }
    pageA.on('request', req => {
      if (req.method() === 'PUT' && req.url().endsWith('/api/game/play-state')) {
        const body = req.postDataJSON();
        if (body?.snapshot?.protection?.rounds?.some(r => r.game === 'insect-light' && r.mode !== 'observation' && r.end_reason)) {
          playStateSettlement = body;
        }
      }
    });

    // Parent logs in on Device A, gives consent, enters family game; Device B logs in and enters same profile.
    await pageParent.goto(base);
    await pageParent.locator('[name=username]').fill(roles[0].username);
    await pageParent.locator('[name=password]').fill(roles[0].password);
    await pageParent.getByRole('button', { name: '登录' }).click();
    await pageParent.locator('#parent:not([aria-busy])').waitFor();
    await pageParent.getByRole('button', { name: '同意采集' }).click();
    await pageParent.locator('#profile').getByText(/已同意/).waitFor();
    const parentToken = (await api(ctxParent, '/login', 'POST', roles[0])).body.token;
    const profiles = (await api(ctxParent, '/profiles', 'GET', undefined, parentToken)).body;
    const profileId = profiles[0].id;

    // Enter family game on Device A & Device B (independent sessions/grants, same profile).
    for (const p of [pageA, pageB]) {
      await p.goto(base);
      await p.locator('[name=username]').fill(roles[0].username);
      await p.locator('[name=password]').fill(roles[0].password);
      await p.getByRole('button', { name: '登录' }).click();
      await p.locator('#parent:not([aria-busy])').waitFor();
      await p.getByRole('button', { name: '进入家庭游戏' }).click();
      await p.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    }

    async function advance(page, ms) {
      currentTime += ms;
      await page.clock.runFor(ms);
      currentTime = Math.max(currentTime, await page.evaluate(() => Date.now()));
    }

    // 1. Device A completes 24-trial independent observation (miss 2 greens, false-tap 1 red, + 1 pause mid-trial).
    await pageA.locator('#lobby a[href="#insect-light"]').click();
    await pageA.getByRole('button', { name: '家长观察', exact: true }).click();
    await pageA.getByRole('button', { name: '进入观察', exact: true }).click();
    await pageA.getByRole('button', { name: '开始', exact: true }).click();
    const obs1Plan = await waitInsectPlan(pageA, { storageExpr: 'syntheticGame.storage.getItem()', mode: 'observation' });
    assert.equal(obs1Plan.trials, 24);
    assert.equal(obs1Plan.go, 18);
    assert.equal(obs1Plan.stop, 6);
    assert.equal(obs1Plan.window_ms, 1800);

    let goMissed = 0;
    let stopFalseTapped = 0;
    let didPauseOnce = false;
    for (let i = 0; i < 25; i++) {
      // Stop if observation finished.
      if (await pageA.locator('.insect-title').getByText('观察结束').isVisible()) break;
      const target = pageA.locator('.insect-target[data-live]');
      await target.waitFor();
      const goal = await target.getAttribute('data-signal');
      if (!didPauseOnce && i === 3) {
        didPauseOnce = true;
        await advance(pageA, 100);
        await pageA.getByRole('button', { name: '暂停', exact: true }).click();
        await pageA.locator('.insect-title').getByText('先歇一下').waitFor();
        await pageA.getByRole('button', { name: '继续', exact: true }).click();
        await advance(pageA, 480);
        continue;
      }
      let tap = false;
      if (goal === 'go') {
        if (goMissed < 2) goMissed++;
        else tap = true;
      } else if (stopFalseTapped < 1) {
        tap = true;
        stopFalseTapped++;
      }
      await driveTrial(pageA, { shouldTap: tap, tapAtMs: 140, expectedWindowMs: 1800, advance });
      await advance(pageA, 480);
    }
    await pageA.locator('.insect-title').getByText('观察结束').waitFor();
    await pageA.locator('.insect-meter').getByText('绿灯漏点 2 / 18').waitFor();
    await pageA.locator('.insect-meter').getByText('红灯误点 1 / 6').waitFor();
    await pageA.evaluate(() => syntheticGame.sync());

    // 2. Device A passes L1 (1 pt) then loses L2 -> authoritative 1 pt, idempotent across devices & duplicate PUT.
    await pageA.getByRole('button', { name: '回到今日挑战', exact: true }).click();
    await completeTutorial(pageA, advance);
    await pageA.getByRole('button', { name: '今日挑战', exact: true }).click();
    await pageA.getByRole('button', { name: '开始', exact: true }).click();
    const day1PlayPlan = await waitInsectPlan(pageA, { storageExpr: 'syntheticGame.storage.getItem()', mode: 'practice', level: 1 });
    await playLevel(pageA, { goals: day1PlayPlan.sequence.goals, windowMs: 1800, tapAtMs: 120, advance });
    await pageA.locator('.insect-title').getByText('又过一关！').waitFor();
    await pageA.getByRole('button', { name: '挑战第 2 关', exact: true }).click();
    const l2Plan = await waitInsectPlan(pageA, { storageExpr: 'syntheticGame.storage.getItem()', mode: 'practice', level: 2 });
    await playLevel(pageA, { goals: l2Plan.sequence.goals, windowMs: 1600, hitCount: 0, falseTapCount: 1, tapAtMs: 120, advance });
    await pageA.locator('.insect-title').getByText('今天结束啦').waitFor();
    await pageA.locator('.insect-meter').getByText('1 分').waitFor();
    await pageA.evaluate(() => syntheticGame.sync());

    // Verify duplicate PUT /game/play-state is idempotent and tampered score is refused.
    assert.ok(playStateSettlement, 'captured authoritative play-state settlement');
    const grantAToken = await pageA.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')).token);
    const dupRes = await api(ctxA, '/game/play-state', 'PUT', playStateSettlement, grantAToken);
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.body.duplicate, true);
    const tampered = structuredClone(playStateSettlement);
    tampered.snapshot.score = 99;
    const tamperedRes = await api(ctxA, '/game/play-state', 'PUT', tampered, grantAToken);
    assert.equal(tamperedRes.status, 409);

    // Sync Device B -> sees 1 pt and daily challenge locked!
    await pageB.evaluate(() => syntheticGame.sync());
    await pageB.locator('#lobby a[href="#insect-light"]').click();
    await pageB.locator('.insect-meter').getByText('1 分').waitFor();
    assert.equal(await pageB.getByRole('button', { name: '今日挑战', exact: true }).isVisible(), false);

    // 3. Cross Shanghai midnight (+15 min -> 2026-12-08 00:05 Asia/Shanghai):
    // Device B starts observation (must receive unseen item_id != obs1) and strict daily_limit=1 blocks play after obs.
    currentTime += 15 * 60 * 1000;
    for (const p of [pageA, pageB, pageParent]) await p.clock.setSystemTime(currentTime);
    await api(ctxParent, `/profiles/${profileId}/limits/insect-light`, 'PUT', { daily_limit: 1, observation_limit: 1, paused: false }, parentToken);
    await pageB.locator('#choose-lobby').click();
    await pageB.locator('#lobby a[href="#insect-light"]').click();
    await pageB.getByRole('button', { name: '家长观察', exact: true }).click();
    await pageB.getByRole('button', { name: '进入观察', exact: true }).click();
    await pageB.getByRole('button', { name: '开始', exact: true }).click();
    const obs2Plan = await waitInsectPlan(pageB, { storageExpr: 'syntheticGame.storage.getItem()', mode: 'observation' });
    assert.notEqual(obs2Plan.sequence.id, obs1Plan.sequence.id, 'cross-device day 2 observation picks unseen sequence');
    await pageB.getByRole('button', { name: '暂停', exact: true }).click();
    await pageB.getByRole('button', { name: '结束这次', exact: true }).click();
    await pageB.locator('dialog.insect-sheet').getByRole('button', { name: '结束这次', exact: true }).click();

    // Parent strict daily_limit = 1: observation already consumed the 1 total daily round -> today's challenge blocked.
    await pageB.getByRole('button', { name: '回到今日挑战', exact: true }).click();
    await pageB.getByRole('button', { name: '今日挑战', exact: true }).click();
    await pageB.getByRole('button', { name: '开始', exact: true }).click();
    await pageB.locator('.insect-hint').getByText(/开局次数已用完/).waitFor();

    // 4. Advance to Day 3 (+24h with fresh grant), start play, pass L1 (1 pt), parent sets paused=true -> settles 1 pt safely.
    currentTime += 24 * 3600 * 1000;
    for (const p of [pageA, pageB, pageParent]) await p.clock.setSystemTime(currentTime);
    const parentToken2 = (await api(ctxParent, '/login', 'POST', roles[0])).body.token;
    const putLimitsRes = await api(ctxParent, `/profiles/${profileId}/limits/insect-light`, 'PUT', { daily_limit: 3, observation_limit: 1, paused: false }, parentToken2);
    assert.equal(putLimitsRes.status, 200);
    await pageB.goto(base);
    await pageB.locator('[name=username]').fill(roles[0].username);
    await pageB.locator('[name=password]').fill(roles[0].password);
    await pageB.getByRole('button', { name: '登录' }).click();
    await pageB.locator('#parent:not([aria-busy])').waitFor();
    await pageB.getByRole('button', { name: '进入家庭游戏' }).click();
    await pageB.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    await pageB.locator('#lobby a[href="#insect-light"]').click();
    await pageB.getByRole('button', { name: '今日挑战', exact: true }).click();
    await pageB.getByRole('button', { name: '开始', exact: true }).click();
    const day3Plan = await waitInsectPlan(pageB, { storageExpr: 'syntheticGame.storage.getItem()', mode: 'practice', level: 1 });
    await playLevel(pageB, { goals: day3Plan.sequence.goals, windowMs: 1800, tapAtMs: 120, advance });
    await pageB.locator('.insect-title').getByText('又过一关！').waitFor();
    await pageB.evaluate(() => syntheticGame.sync());
    const pauseRes = await api(ctxParent, `/profiles/${profileId}/limits/insect-light`, 'PUT', { daily_limit: 3, observation_limit: 1, paused: true }, parentToken2);
    assert.equal(pauseRes.status, 200);
    await pageB.evaluate(() => syntheticGame.refreshQuota());
    await pageB.getByRole('button', { name: '挑战第 2 关', exact: true }).click();
    await pageB.locator('.insect-title').getByText('今天结束啦').waitFor();
    await pageB.locator('.insect-meter').getByText('1 分').waitFor();
    await pageB.evaluate(() => syntheticGame.sync());
    const stateAfterPause = await pageB.evaluate(() => JSON.parse(syntheticGame.storage.getItem()));
    assert.equal(monthlyProgress(stateAfterPause.rewards, currentTime).available, 2, '1 pt from day 1 + 1 pt from day 3 parent_pause');

    // Query cross-day observation events from parent API and verify denominators & separation.
    const queried = await api(ctxParent, `/profiles/${profileId}/events?from=2026-12-07&to=2026-12-08&game=insect-light&mode=observation`, 'GET', undefined, parentToken2);
    assert.equal(queried.status, 200);
    const obs1Events = queried.body.events.filter(e => e.item_id === obs1Plan.sequence.id && e.event_type === 'answer');
    const goEffective = obs1Events.filter(e => e.details?.target === 'go' && e.details?.opportunity === true);
    const stopEffective = obs1Events.filter(e => e.details?.target === 'no_go' && e.details?.opportunity === true);
    const interrupted = obs1Events.filter(e => e.details?.opportunity === false && e.outcome === 'interrupted');
    assert.equal(goEffective.length, 18);
    assert.equal(stopEffective.length, 6);
    assert.equal(interrupted.length, 1);
    assert.equal(goEffective.filter(e => e.outcome === 'unanswered').length, 2);
    assert.equal(stopEffective.filter(e => e.outcome === 'incorrect').length, 1);
    assert.ok(queried.body.events.some(e => e.item_id === obs2Plan.sequence.id && e.shanghai_date === '2026-12-08'));

    assert.deepEqual(errors, []);
    console.log(`PASS ${engine} · family account dual-device sync, idempotent score, cross-day unseen observation (18/6 + interruption), strict daily_limit`);
  } catch (err) {
    console.error('FAMILY FAIL STATE:', {
      pageAStatus: await pageA.locator('#private-status').textContent().catch(() => null),
      pageB: {
        title: await pageB.locator('.insect-title').textContent().catch(() => null),
        hint: await pageB.locator('.insect-hint').textContent().catch(() => null),
        meter: await pageB.locator('.insect-meter').textContent().catch(() => null),
        notice: await pageB.locator('[role="status"]').textContent().catch(() => null),
        privateStatus: await pageB.locator('#private-status').textContent().catch(() => null),
        buttons: await pageB.locator('button').allTextContents().catch(() => null),
        round: await pageB.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).protection.rounds.findLast(r => r.game === 'insect-light')).catch(() => null),
      },
      httpErrors,
    });
    throw err;
  } finally {
    await browser.close();
    server.close();
    server.closeAllConnections();
    store.db.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
}

function playwrightEngine(name) {
  if (name === 'chromium') return chromium;
  if (name === 'webkit') return webkit;
  throw new RangeError('Unknown engine: ' + name);
}

const only = process.env.INSECT_CHECK_ONLY ?? 'all';
for (const engine of engines) {
  if (only === 'all' || only === 'public') await runPublicMatrix(engine);
  if (only === 'all' || only === 'family') await runFamilyAccountMatrix(engine);
}
console.log(`ALL INSECT-LIGHT MATRIX CHECKS PASSED (${engines.join(', ')})`);
