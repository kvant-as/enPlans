/* Объёмная модель пути согласования в «Помощи» (FAQ#approval-route).
   Здания — обычные блоки с CSS 3D: библиотека не нужна. План стоит у текущей
   организации, кнопки ведут его по маршруту, перетаскивание поворачивает. */
document.addEventListener('DOMContentLoaded', () => {
    const root = document.getElementById('route3d');
    if (!root) return;

    const TILT = 60;
    const START_YAW = -24;
    const PAD = 104;

    const COORD_ROLES = [
        ['Исполнитель или руководитель подразделения', 'выбирает «Согласовать» или «Не согласовать»'],
        ['Руководитель подразделения или организации', 'подписывает решение ЭЦП или возвращает его с пояснением'],
    ];
    // Блок здания: [x, y, z, ширина, глубина, высота, с окнами]
    const STATIONS = [
        {
            name: 'Разработчик', title: 'Организация-разработчик', note: 'Отсюда план начинает путь', x: 0, y: 130,
            action: 'Подписать и отправить',
            roles: [
                ['Исполнитель или руководитель подразделения', 'готовит план и направляет его на подпись'],
                ['Руководитель', 'подписывает план ЭЦП или возвращает на доработку'],
            ],
            blocks: [[16, 34, 0, 72, 48, 24, 1], [16, 34, 24, 20, 48, 10], [42, 34, 24, 20, 48, 10], [68, 34, 24, 20, 48, 10], [22, 16, 0, 11, 11, 62], [42, 16, 0, 11, 11, 50]],
        },
        {
            name: 'Региональное управление', title: 'Региональное управление', note: 'Добавляется в маршрут автоматически', x: 185, y: 10,
            action: 'Согласовать', canReject: true, roles: COORD_ROLES,
            blocks: [[18, 20, 0, 40, 60, 50, 1], [58, 32, 0, 30, 48, 26, 1]],
        },
        {
            name: 'Согласующие', title: 'Согласующие организации', note: 'Их выбирают при отправке. Если организаций несколько, план проходит их по очереди', x: 370, y: 130,
            action: 'Согласовать', canReject: true, roles: COORD_ROLES,
            blocks: [[12, 18, 0, 32, 32, 44, 1], [56, 18, 0, 34, 32, 30, 1], [34, 58, 0, 36, 30, 22, 1]],
        },
        {
            name: 'Департамент', title: 'Департамент по энергоэффективности', note: 'Добавляется автоматически, если потребление ТЭР от 25 тыс. т у.т.', x: 555, y: 10, optional: true,
            action: 'Согласовать', canReject: true, roles: COORD_ROLES,
            blocks: [[14, 18, 0, 76, 66, 14, 1], [32, 30, 14, 40, 40, 62, 1], [42, 40, 76, 20, 20, 8]],
        },
        {
            name: 'Утверждающая', title: 'Утверждающая организация', note: 'Последняя в маршруте', x: 740, y: 130,
            action: 'Утвердить',
            roles: [
                ['Исполнитель', 'проверяет план, нажимает «Утвердить» и направляет на подпись'],
                ['Руководитель подразделения', 'передает план руководителю организации'],
                ['Руководитель организации или заместитель', 'подписывает ЭЦП, и план утвержден'],
            ],
            blocks: [[10, 18, 0, 84, 68, 8], [22, 28, 8, 60, 34, 36, 1], [18, 72, 8, 8, 8, 36], [38, 72, 8, 8, 8, 36], [58, 72, 8, 8, 8, 36], [78, 72, 8, 8, 8, 36], [12, 22, 44, 80, 62, 8], [30, 32, 52, 44, 42, 8]],
        },
    ];

    const stage = root.querySelector('.route3d-stage');
    const next = root.querySelector('[data-route="next"]');
    const reject = root.querySelector('[data-route="reject"]');
    const dept = root.querySelector('[data-route="dept"]');
    const field = (name) => root.querySelector(`[data-route-text="${name}"]`);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');

    const el = (className, parent, style = {}) => {
        const node = document.createElement('div');
        node.className = className;
        Object.assign(node.style, style);
        parent.append(node);
        return node;
    };

    function block(parent, [x, y, z, w, d, h, windows], className = '') {
        const node = el(`r3-block ${className}`, parent, { width: `${w}px`, height: `${d}px`, transform: `translate3d(${x}px, ${y}px, ${z}px)` });
        const wall = windows ? ' r3-windows' : '';
        el('r3-face r3-top', node, { transform: `translateZ(${h}px)` });
        el(`r3-face r3-front${wall}`, node, { width: `${w}px`, height: `${h}px`, top: `${d}px`, transform: 'rotateX(90deg)', transformOrigin: 'top' });
        el(`r3-face r3-front${wall}`, node, { width: `${w}px`, height: `${h}px`, transform: 'rotateX(90deg)', transformOrigin: 'top' });
        el(`r3-face r3-side${wall}`, node, { width: `${h}px`, height: `${d}px`, left: `${w}px`, transform: 'rotateY(-90deg)', transformOrigin: 'left' });
        el(`r3-face r3-side${wall}`, node, { width: `${h}px`, height: `${d}px`, transform: 'rotateY(-90deg)', transformOrigin: 'left' });
        return node;
    }

    stage.replaceChildren();
    const world = el('r3-world', stage);
    const center = (s) => [s.x + PAD / 2, s.y + PAD / 2];
    const mid = [(STATIONS[0].x + STATIONS[4].x + PAD) / 2, (10 + 130 + PAD) / 2];

    function road(from, to) {
        const [x1, y1] = center(STATIONS[from]);
        const [x2, y2] = center(STATIONS[to]);
        const node = el('r3-road', world, {
            width: `${Math.hypot(x2 - x1, y2 - y1)}px`,
            transform: `translate3d(${x1}px, ${y1 - 7}px, 1px) rotateZ(${Math.atan2(y2 - y1, x2 - x1)}rad)`,
        });
        return { from, to, node };
    }
    const roads = [road(0, 1), road(1, 2), road(2, 3), road(3, 4), road(2, 4)];

    STATIONS.forEach((s) => {
        s.node = el('r3-station', world, { transform: `translate3d(${s.x}px, ${s.y}px, 0)` });
        block(s.node, [0, 0, 0, PAD, PAD, 8], 'r3-pad');
        s.blocks.forEach((b) => block(s.node, [b[0], b[1], b[2] + 8, ...b.slice(3)]));
        s.top = 8 + Math.max(...s.blocks.map((b) => b[2] + b[5]));
        // Подпись всегда повёрнута к читателю.
        const label = el('r3-label', s.node, { left: `${PAD / 2}px`, top: `${PAD / 2}px` });
        s.number = document.createElement('b');
        const name = document.createElement('span');
        name.textContent = s.name;
        label.append(s.number, name);
    });

    const plan = el('r3-plan', world);
    const sheet = el('r3-sheet', plan);
    for (let i = 0; i < 4; i += 1) el('r3-sheet-line', sheet);
    const marks = el('r3-sheet-marks', sheet);

    let yaw = START_YAW;
    let at = 0;
    let done = false;
    let returned = '';
    let moving = null;

    const route = () => STATIONS.map((s, i) => i).filter((i) => !STATIONS[i].optional || dept.checked);

    function turn(value) {
        yaw = Math.max(-40, Math.min(14, value));
        world.style.setProperty('--r3-yaw', `${yaw}deg`);
    }

    function fit() {
        const width = stage.clientWidth;
        if (!width) return;
        const scale = Math.min(1, width / 900);
        stage.style.height = `${Math.round(Math.max(220, 480 * scale))}px`;
        world.style.transform = `scale3d(${scale}, ${scale}, ${scale}) rotateX(${TILT}deg) rotateZ(var(--r3-yaw)) translate3d(${-mid[0]}px, ${-mid[1]}px, -30px)`;
        world.style.setProperty('--r3-text', Math.min(2.1, 1 / scale));
    }

    const spot = (i) => { const [x, y] = center(STATIONS[i]); return [x, y, STATIONS[i].top + 14]; };
    const place = ([x, y, z]) => `translate3d(${x}px, ${y}px, ${z}px)`;

    function move(from, to) {
        moving?.cancel();
        const a = spot(from);
        const b = spot(to);
        plan.style.transform = place(b);
        if (from === to || still.matches || !plan.animate) return;
        const frames = [];
        const height = 50 + Math.abs(to - from) * 14;
        for (let i = 0; i <= 16; i += 1) {
            const t = i / 16;
            frames.push({ transform: place([0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * t + (k === 2 ? Math.sin(Math.PI * t) * height : 0))) });
        }
        moving = plan.animate(frames, { duration: 700 + Math.abs(to - from) * 90, easing: 'cubic-bezier(.45, 0, .25, 1)' });
    }

    function render() {
        const path = route();
        const step = path.indexOf(at);
        const s = STATIONS[at];
        STATIONS.forEach((station, i) => {
            const k = path.indexOf(i);
            station.node.classList.toggle('is-off', k < 0);
            station.number.textContent = k + 1;
            station.node.classList.toggle('is-current', i === at && !done);
            station.node.classList.toggle('is-passed', k >= 0 && (k < step || done));
        });
        roads.forEach(({ from, to, node }) => {
            const a = path.indexOf(from);
            node.hidden = a < 0 || path[a + 1] !== to;
            node.classList.toggle('is-passed', a >= 0 && (a < step || done));
        });
        sheet.classList.toggle('is-returned', Boolean(returned));
        sheet.classList.toggle('is-done', done);
        marks.replaceChildren();
        for (let i = 0; i < (done ? path.length : step); i += 1) el('r3-mark', marks);

        field('step').textContent = done ? 'Маршрут пройден' : `Шаг ${step + 1} из ${path.length}`;
        field('title').textContent = done ? 'План утвержден' : s.title;
        field('note').textContent = done
            ? 'Все подписи маршрута собраны, план официально утвержден.'
            : returned || s.note;
        field('note').classList.toggle('is-returned', Boolean(returned));
        const roles = field('roles');
        roles.replaceChildren();
        (done ? [] : s.roles).forEach(([who, what]) => {
            const row = document.createElement('li');
            const name = document.createElement('b');
            name.textContent = who;
            row.append(name, ` ${what}`);
            roles.append(row);
        });
        next.textContent = done ? 'Пройти заново' : s.action;
        reject.style.visibility = done || !s.canReject ? 'hidden' : '';
    }

    function go(to, options = {}) {
        const from = at;
        at = to;
        done = Boolean(options.done);
        returned = options.returned || '';
        move(from, to);
        render();
    }

    next.addEventListener('click', () => {
        const path = route();
        const step = path.indexOf(at);
        if (done) go(0);
        else if (step === path.length - 1) go(at, { done: true });
        else go(path[step + 1]);
    });
    reject.addEventListener('click', () => {
        go(0, { returned: `${STATIONS[at].title}: не согласовано. План вернулся с замечаниями, создана новая версия. После исправления он снова пройдет весь маршрут.` });
        next.focus({ preventScroll: true });
    });
    dept.addEventListener('change', () => go(0));

    let grab = null;
    stage.addEventListener('pointerdown', (e) => {
        if (e.button) return;
        grab = { x: e.clientX, yaw };
        stage.setPointerCapture(e.pointerId);
        stage.classList.add('is-grabbed');
    });
    stage.addEventListener('pointermove', (e) => {
        if (grab) turn(grab.yaw + (e.clientX - grab.x) * 0.25);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((type) => stage.addEventListener(type, () => {
        grab = null;
        stage.classList.remove('is-grabbed');
    }));

    // Статья скрыта, пока её не открыли, — размер узнаём, когда появится.
    new ResizeObserver(fit).observe(stage);
    turn(START_YAW);
    fit();
    go(0);
});