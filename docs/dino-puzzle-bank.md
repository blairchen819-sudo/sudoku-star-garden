# 恐龙凑十题库

浏览器侧从 `dist/library/dino-two.js` 与 `dist/library/dino-three.js` 导入 `DINO_TWO_BANK` / `DINO_THREE_BANK`。每库 **120** 题，每题 **6** 张牌；入门（2 张）数值 1–9 且恰有 **2** 种答案，进阶（3 张）数值 1–8 且 **2 或 3** 种答案；同库内按牌面多重集去重，且至少 **4** 种不同数字。

固定种子 `0xd1a20408`，生成结果可复现。

```bash
node scripts/dino-puzzle-bank.mjs generate
node scripts/dino-puzzle-bank.mjs verify
node --test tests/dino-puzzles.test.js
```

`verify` 会检查题量、去重、答案条数与求和、不同数字规则，并对照同种子重新生成结果。