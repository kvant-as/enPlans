/* Новогодний режим: падающие снежинки на фоне страницы. Снег идёт ПОД
 * содержимым: таблицы, карточки и окна его закрывают, работе он не мешает.
 * Выключен по умолчанию; выбор пользователя хранится в localStorage
 * ('enplans-newyear' = 'on' | 'off'), переключатель — #newYearToggle
 * в меню (nav-menu-list). Canvas лежит вне #page-content, поэтому
 * AJAX-навигация (page-nav.js) его не трогает. */
(function () {
  'use strict';

  var KEY = 'enplans-newyear';
  var canvas = null, ctx = null, flakes = [], raf = 0, last = 0;
  var w = 0, h = 0, dpr = 1;

  function isOn() {
    // По умолчанию выключен — включается только явным выбором пользователя.
    try { return localStorage.getItem(KEY) === 'on'; } catch (e) { return false; }
  }

  function rand(a, b) { return a + Math.random() * (b - a); }

  function makeFlake(anywhere) {
    // ~25% — шестилучевые «звёздочки», остальное — мягкие точки.
    var star = Math.random() < 0.25;
    var r = star ? rand(4, 8) : rand(1, 2.6);
    return {
      x: rand(0, w),
      y: anywhere ? rand(0, h) : rand(-40, -10),
      r: r,
      star: star,
      vy: rand(18, 42) * (star ? 0.9 : 1) * (0.6 + r / 8),
      sway: rand(8, 26),
      phase: rand(0, Math.PI * 2),
      freq: rand(0.4, 1.1),
      rot: rand(0, Math.PI),
      vr: rand(-0.6, 0.6),
      alpha: rand(0.55, 0.95)
    };
  }

  function count() {
    // Плотность от площади экрана: ~60 на телефоне, ~140 на большом мониторе.
    return Math.max(50, Math.min(150, Math.round((w * h) / 11000)));
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var need = count();
    while (flakes.length < need) flakes.push(makeFlake(true));
    flakes.length = need;
  }

  function colors() {
    // На светлом фоне белый снег не виден — берём холодный голубой.
    return { fill: '120,178,204', glow: 'rgba(120,178,204,0.35)' };
  }

  function drawStar(f, c) {
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(f.rot);
    ctx.strokeStyle = 'rgba(' + c.fill + ',' + f.alpha + ')';
    ctx.lineWidth = Math.max(1, f.r / 5);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (var i = 0; i < 6; i++) {
      var a = (Math.PI / 3) * i;
      var cx = Math.cos(a), sy = Math.sin(a);
      ctx.moveTo(0, 0);
      ctx.lineTo(cx * f.r, sy * f.r);
      // «Веточки» на каждом луче.
      var bx = cx * f.r * 0.55, by = sy * f.r * 0.55, b = f.r * 0.3;
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + Math.cos(a + 0.7) * b, by + Math.sin(a + 0.7) * b);
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + Math.cos(a - 0.7) * b, by + Math.sin(a - 0.7) * b);
    }
    ctx.stroke();
    ctx.restore();
  }

  function frame(t) {
    raf = requestAnimationFrame(frame);
    // Не чаще ~30 кадров в секунду: снег лежит под «стеклом» шапки и меню,
    // и каждый его кадр браузер размывает заново.
    if (last && t - last < 30) return;
    var dt = last ? Math.min((t - last) / 1000, 0.05) : 0;
    last = t;
    var c = colors();
    ctx.clearRect(0, 0, w, h);
    ctx.shadowColor = c.glow;

    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i];
      f.phase += f.freq * dt;
      f.y += f.vy * dt;
      f.x += Math.sin(f.phase) * f.sway * dt;
      f.rot += f.vr * dt;
      if (f.y - f.r > h || f.x < -20 || f.x > w + 20) {
        flakes[i] = makeFlake(false);
        continue;
      }
      if (f.star) {
        ctx.shadowBlur = 4;
        drawStar(f, c);
      } else {
        ctx.shadowBlur = 2;
        ctx.fillStyle = 'rgba(' + c.fill + ',' + f.alpha + ')';
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function start() {
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.className = 'snow-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      // Стили inline — скрипт подключается и в админке (eres-admin),
      // где base.css сайта нет.
      canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;' +
        'pointer-events:none;z-index:-1;';
      document.body.appendChild(canvas);
      ctx = canvas.getContext('2d');
      window.addEventListener('resize', resize);
    }
    canvas.style.display = '';
    flakes = [];
    resize();
    if (!raf && !document.hidden) { last = 0; raf = requestAnimationFrame(frame); }
  }

  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (canvas) { canvas.style.display = 'none'; ctx.clearRect(0, 0, w, h); }
  }

  function syncToggle(on) {
    document.querySelectorAll('[data-newyear-toggle]').forEach(function (el) {
      el.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  function apply(on) {
    on ? start() : stop();
    syncToggle(on);
  }

  document.addEventListener('visibilitychange', function () {
    if (!isOn() || !canvas) return;
    if (document.hidden) { if (raf) cancelAnimationFrame(raf); raf = 0; }
    else if (!raf) { last = 0; raf = requestAnimationFrame(frame); }
  });

  // Делегирование на фазе перехвата (capture): переключатель переживёт
  // перерисовку меню, и его не заглушит stopPropagation в обработчиках меню.
  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-newyear-toggle]');
    if (!btn) return;
    var on = !isOn();
    try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch (err) {}
    apply(on);
  }, true);

  function init() { apply(isOn()); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
