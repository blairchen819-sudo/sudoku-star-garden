import { button, gameFrame } from './games-common.js';
import { createNumberDetective } from './number-detective.js';

export function mountNumberDetective(root, plan, options = {}) {
  const frame = gameFrame(root, '数字小侦探', () => interrupt());
  const game = createNumberDetective(plan, {
    ...options,
    onFinish(summary) {
      document.removeEventListener('visibilitychange', visibility);
      frame.body.replaceChildren();
      frame.exit.disabled = true;
      frame.status.textContent = summary.completed ? '本局完成。' : '本局已中断。';
      options.onFinish?.(summary);
    },
  });
  function interrupt(reason = 'manual_exit') { game.interrupt(reason); }
  function visibility() { if (document.hidden) interrupt('page_hidden'); }
  function answer(value) {
    const result = game.choose(value);
    if (!game.question || result === null) return;
    frame.status.textContent = result ? '答对了。下一题。' : '这一题答错了。下一题。';
    render();
    frame.body.querySelector('h3').focus();
  }
  function render() {
    const question = game.question;
    const prompt = document.createElement('h3');
    prompt.tabIndex = -1;
    const controls = document.createElement('div');
    controls.className = 'edu-controls';
    frame.body.replaceChildren(prompt, controls);
    if (question.type === 'quantity') {
      prompt.textContent = '一共有几个圆？';
      const dots = document.createElement('div');
      dots.className = 'edu-detective-dots';
      dots.setAttribute('role', 'img');
      dots.setAttribute('aria-label', question.answer ? `${question.answer} 个圆` : '没有圆');
      for (let index = 0; index < question.answer; index++) {
        const dot = document.createElement('span');
        dot.setAttribute('aria-hidden', 'true');
        dots.append(dot);
      }
      prompt.after(dots);
    } else if (question.type === 'comparison') {
      prompt.textContent = question.rule === 'larger' ? '哪个数最大？' : '哪个数最小？';
    } else {
      prompt.textContent = `在数轴上找 ${question.target}。`;
      const max = question.range[1];
      const axis = document.createElement('div');
      axis.className = 'edu-number-line';
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = 0;
      slider.max = max;
      slider.step = question.tick_interval;
      slider.value = 0;
      slider.setAttribute('aria-label', '数轴位置');
      axis.append(slider);
      const ticks = document.createElement('div');
      ticks.className = 'edu-number-ticks';
      for (let i = 0; i <= max; i++) {
        const tick = document.createElement('span');
        if (question.labels.includes(i)) tick.textContent = i;
        ticks.append(tick);
      }
      axis.append(ticks);
      prompt.after(axis);
      const submit = button('确认位置', () => answer(slider.valueAsNumber));
      slider.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          submit.click();
        }
      });
      controls.append(submit);
    }
    for (const value of question.options ?? []) controls.append(button(String(value), () => answer(value)));
    if (plan.mode === 'practice') controls.append(button('提示', () => {
      const hint = game.hint();
      if (hint) frame.status.textContent = hint;
    }));
  }
  render();
  document.addEventListener('visibilitychange', visibility);
  visibility();
  return { interrupt };
}
