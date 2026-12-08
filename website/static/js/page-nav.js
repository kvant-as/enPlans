/* AJAX-навигация по вкладкам navigation-container (macros/components.html ::
   navigation_header): переход между /plans, /export и /profile без
   перезагрузки страницы.

   Как работает:
   - пункт меню с data-nav-href → fetch той же страницы, что отдаёт сервер
     при обычном переходе (отдельных partial-роутов нет);
   - из ответа берётся #page-content (обёртка {% block content %} в
     base.html) и подменяется на текущей странице, плюс <title> и
     flash-сообщения;
   - <script> из нового контента выполняются заново по порядку;
     DOMContentLoaded-обработчики, которые они вешают, вызываются сразу
     после них (как при обычной загрузке);
   - обработчики, навешанные на document/window скриптами страницы,
     снимаются при уходе с неё (AbortController), чтобы не копились;
   - затем повторно вызываются инициализаторы из base.js/plan.js, которые
     при обычной загрузке срабатывают на DOMContentLoaded.

   Если что-то идёт не так (редирект на логин, ошибка сервера, другая
   страница) — обычный переход по ссылке. */
(function () {
    'use strict';

    const AJAX_PATHS = ['/plans', '/export', '/profile'];
    // Разделы плана (macros/components.html :: plan_navigation_header).
    const PLAN_SECTION_RE = /^\/plans\/plan\/(tasks|indicators|events-saving|events-increase|actions|signatures)\/[^/]+$/;
    // Модалки, которые base.html выводит вне #page-content только для части
    // страниц (change_orgUser_modal — профиль).
    const BODY_LEVEL_IDS = ['orgUserModal'];
    // Затемнение контента включается не сразу — быстрый ответ не мигает.
    const LOADING_DELAY = 150;

    let inflight = null;   // AbortController текущего fetch
    let pageScope = null;  // AbortController обработчиков текущей AJAX-страницы
    let renderedPath = normPath(window.location.pathname);

    function normPath(path) {
        return path.replace(/\/+$/, '') || '/';
    }

    function isAjaxPath(path) {
        const p = normPath(path);
        return AJAX_PATHS.includes(p) || PLAN_SECTION_RE.test(p);
    }

    function isAjaxUrl(url) {
        const u = new URL(url, window.location.href);
        return u.origin === window.location.origin && isAjaxPath(u.pathname);
    }

    function canNavigateFromHere() {
        return !!document.getElementById('page-content') && isAjaxPath(renderedPath);
    }

    // Внешние скрипты, уже выполненные на этой странице (обычная загрузка
    // или прошлые AJAX-переходы).
    function scriptKey(src) {
        const u = new URL(src, window.location.href);
        return u.origin + u.pathname;
    }
    const executedScripts = new Set(
        Array.from(document.scripts).filter((s) => s.src).map((s) => scriptKey(s.src))
    );
    const scriptSources = new Map();

    function showFlashes(doc) {
        const el = doc.getElementById('flash-data');
        if (!el || typeof messageFlash === 'undefined') return;
        let list = [];
        try { list = JSON.parse(el.textContent || '[]') || []; } catch (e) { return; }
        list.forEach(([category, message]) => messageFlash.addMessage(message, category));
    }

    /* ---------- Плашка активной вкладки (как в iOS) ----------
       Одна .nav-pill на .navigation-container переезжает к выбранной
       вкладке (стили — base.css, «ПЛАШКА АКТИВНОЙ ВКЛАДКИ»). Работает и
       для меню плана (обычные переходы): плашка успевает поехать, пока
       грузится новая страница. */
    function placePill(container, animate, target) {
        const pill = container.querySelector(':scope > .nav-pill');
        if (!pill) return;
        if (target) container.pillTarget = target;
        // Пока грузится страница по обычному переходу, плашка стоит на
        // нажатой вкладке, даже если меню перестроилось (ресайз).
        const item = target || (container.pillTarget && container.pillTarget.isConnected && container.pillTarget) ||
            container.querySelector('.nav-item.active');
        if (!item || !item.offsetWidth) {
            pill.style.opacity = '0';
            return;
        }
        if (!animate) pill.classList.add('no-anim');
        pill.style.width = item.offsetWidth + 'px';
        pill.style.height = item.offsetHeight + 'px';
        pill.style.transform = `translate(${item.offsetLeft}px, ${item.offsetTop}px)`;
        pill.style.borderRadius = getComputedStyle(item).borderRadius;
        pill.style.opacity = '1';
        if (!animate) {
            void pill.offsetWidth; // применить позицию без анимации
            pill.classList.remove('no-anim');
        }
    }

    function initNavPills(root) {
        (root || document).querySelectorAll('.navigation-container').forEach((container) => {
            if (container.querySelector(':scope > .nav-pill')) return;
            const pill = document.createElement('span');
            pill.className = 'nav-pill';
            pill.setAttribute('aria-hidden', 'true');
            container.prepend(pill);
            container.classList.add('has-pill');
            placePill(container, false);
            // Ширина вкладок меняется при ресайзе и после загрузки шрифтов.
            if ('ResizeObserver' in window) {
                new ResizeObserver(() => placePill(container, false)).observe(container);
            }
        });
    }

    function highlightNav(path) {
        document.querySelectorAll('.navigation-container').forEach((container) => {
            const items = container.querySelectorAll('[data-nav-href]');
            if (!items.length) return;
            let activeItem = null;
            items.forEach((item) => {
                const on = normPath(item.dataset.navHref) === normPath(path);
                item.classList.toggle('active', on);
                if (on) activeItem = item;
            });
            // Точка-индикатор под иконкой — к новой вкладке.
            const dot = container.querySelector('.active-indicator');
            const wrapper = activeItem && activeItem.querySelector('.nav-icon-wrapper');
            if (dot && wrapper) wrapper.appendChild(dot);
            container.pillTarget = null;
            placePill(container, true);
        });
    }

    // На время выполнения скриптов новой страницы: обработчики на
    // document/window получают signal текущей страницы, а DOMContentLoaded
    // (и load) копятся и вызываются после всех скриптов.
    function captureListeners(signal) {
        const pending = [];
        function patch(target, lateEvent) {
            const orig = EventTarget.prototype.addEventListener;
            target.addEventListener = function (type, listener, options) {
                if (type === lateEvent) {
                    pending.push(listener);
                    return;
                }
                let opts = typeof options === 'boolean' ? { capture: options } : Object.assign({}, options);
                if (!opts.signal) opts.signal = signal;
                return orig.call(this, type, listener, opts);
            };
        }
        patch(document, 'DOMContentLoaded');
        patch(window, 'load');
        return {
            flush() {
                pending.splice(0).forEach((listener) => {
                    try {
                        if (typeof listener === 'function') listener.call(document, new Event('DOMContentLoaded'));
                        else if (listener && typeof listener.handleEvent === 'function') listener.handleEvent(new Event('DOMContentLoaded'));
                    } catch (e) {
                        console.error('[page-nav] page init failed:', e);
                    }
                });
            },
            release() {
                delete document.addEventListener;
                delete window.addEventListener;
            }
        };
    }

    // Внешний скрипт, который уже выполнялся. Библиотеки (teo-viewer,
    // mammoth, ecp-mock-modal, indicator-calc) только объявляют классы и
    // функции — второй раз их не запускаем. Скрипты с инициализацией на
    // DOMContentLoaded (event-calc, PlanStatControl) запускаем снова, но
    // `class X {` на верхнем уровне меняем на `X = class X {`: повторное
    // объявление класса — SyntaxError, а присваивание — нет.
    async function rerunLoadedScript(old) {
        const key = scriptKey(old.src);
        let source = scriptSources.get(key);
        if (source === undefined) {
            try {
                const res = await fetch(old.src, { credentials: 'same-origin' });
                source = res.ok ? await res.text() : '';
            } catch (e) {
                source = '';
            }
            scriptSources.set(key, source);
        }
        if (!source || !/DOMContentLoaded/.test(source)) {
            old.remove();
            return;
        }
        const script = document.createElement('script');
        script.textContent = source.replace(/^class\s+([A-Za-z_$][\w$]*)/gm, '$1 = class $1') +
            `\n//# sourceURL=${old.src}`;
        try {
            old.replaceWith(script);
        } catch (e) {
            console.error('[page-nav] script re-run failed:', old.src, e);
        }
    }

    // Скрипты, вставленные через innerHTML/importNode, браузер не
    // выполняет — пересоздаём каждый. Внешние ждём по onload, чтобы
    // сохранить порядок (profile.js → cabinet.js и т.д.).
    function runScripts(scripts) {
        return scripts.reduce((chain, old) => chain.then(() => new Promise((resolve) => {
            const type = (old.getAttribute('type') || '').trim().toLowerCase();
            if (type && type !== 'text/javascript' && type !== 'module' && type !== 'application/javascript') {
                resolve();
                return;
            }
            if (old.src && executedScripts.has(scriptKey(old.src))) {
                rerunLoadedScript(old).then(resolve, resolve);
                return;
            }
            if (old.src) executedScripts.add(scriptKey(old.src));
            const script = document.createElement('script');
            Array.from(old.attributes).forEach((attr) => script.setAttribute(attr.name, attr.value));
            if (old.src) {
                script.async = false;
                script.onload = script.onerror = () => resolve();
                old.replaceWith(script);
            } else {
                script.textContent = old.textContent;
                try {
                    old.replaceWith(script);
                } catch (e) {
                    console.error('[page-nav] inline script failed:', e);
                }
                resolve();
            }
        })), Promise.resolve());
    }

    // Инициализаторы, которые при обычной загрузке висят на
    // DOMContentLoaded в base.js/plan.js (сами файлы повторно не грузятся).
    function reinitSharedScripts(insertedIds) {
        const steps = [
            // Разделы плана: показатели, мероприятия, кнопки и модалки (plan.js).
            () => PLAN_SECTION_RE.test(renderedPath) && typeof initPlanPageContent === 'function' && initPlanPageContent(),
            () => typeof initPlansListPage === 'function' && initPlansListPage(),
            () => typeof initPageDropdownMenus === 'function' && initPageDropdownMenus(),
            () => typeof initProfileTabs === 'function' && initProfileTabs(),
            () => typeof initFilterDropdownPositioning === 'function' && initFilterDropdownPositioning(),
            () => typeof initOrgCodeCopy === 'function' && initOrgCodeCopy(),
            () => typeof initOrgUserModal === 'function' && initOrgUserModal(),
            () => {
                // Поиск организаций в только что вставленной модалке
                // «Сменить организацию» (base.js создаёт его на
                // DOMContentLoaded, только если модалка уже была).
                if (insertedIds.includes('orgUserModal') && typeof MultiTypeSearchManager === 'function') {
                    new MultiTypeSearchManager();
                }
            },
        ];
        steps.forEach((step) => {
            try { step(); } catch (e) { console.error('[page-nav] reinit failed:', e); }
        });
    }

    function sameNavItems(a, b) {
        const hrefs = (nav) => Array.from(nav.querySelectorAll('[data-nav-href]'), (i) => i.dataset.navHref).join('|');
        return hrefs(a) !== '' && hrefs(a) === hrefs(b);
    }

    async function swap(doc, newContent) {
        if (typeof destroyPlansListPage === 'function') destroyPlansListPage();
        if (typeof destroyPlanPageContent === 'function') destroyPlanPageContent();
        if (pageScope) pageScope.abort();
        pageScope = new AbortController();

        const insertedIds = [];
        const main = document.querySelector('main');
        BODY_LEVEL_IDS.forEach((id) => {
            const incoming = doc.getElementById(id);
            if (incoming && !document.getElementById(id) && main) {
                main.before(document.importNode(incoming, true));
                insertedIds.push(id);
            }
        });

        const content = document.getElementById('page-content');

        // Контекстное меню строк таблицы (base.html, context_menu) есть только
        // на «Показателях» и «Мероприятиях» и лежит вне #page-content — без
        // этого после перехода, например, с «Заданий» его не было, и правый
        // клик по строке ничего не показывал до перезагрузки страницы.
        // Меняем целиком: состояние кнопок (disabled) зависит от плана.
        const oldMenu = document.getElementById('MenuMainTable');
        const newMenu = doc.getElementById('MenuMainTable');
        if (newMenu) {
            const imported = document.importNode(newMenu, true);
            if (oldMenu) oldMenu.replaceWith(imported);
            else content.before(imported);
        } else if (oldMenu) {
            oldMenu.remove();
        }

        const fragment = document.createDocumentFragment();
        Array.from(newContent.childNodes).forEach((node) => fragment.appendChild(document.importNode(node, true)));
        // Меню разделов оставляем то же самое (активная вкладка уже
        // переключена highlightNav) — иначе плашка оборвёт анимацию.
        const oldNav = content.querySelector('.navigation-container');
        const newNav = fragment.querySelector('.navigation-container');
        let keptNav = null;
        let pillSnap = null;
        if (oldNav && newNav && sameNavItems(oldNav, newNav)) {
            // Перенос узла в DOM обрывает CSS-переход — запоминаем, где
            // плашка сейчас, и после вставки продолжаем с этого места.
            const pill = oldNav.querySelector(':scope > .nav-pill');
            if (pill) {
                const cs = getComputedStyle(pill);
                pillSnap = { pill, transform: cs.transform, width: cs.width, height: cs.height };
            }
            newNav.replaceWith(oldNav);
            keptNav = oldNav;
        }
        content.replaceChildren(fragment);
        if (pillSnap) {
            const { pill } = pillSnap;
            pill.classList.add('no-anim');
            pill.style.transform = pillSnap.transform;
            pill.style.width = pillSnap.width;
            pill.style.height = pillSnap.height;
            void pill.offsetWidth;
            pill.classList.remove('no-anim');
            placePill(keptNav, true);
        }
        initNavPills(content);
        document.title = doc.title;

        const capture = captureListeners(pageScope.signal);
        try {
            await runScripts(Array.from(content.querySelectorAll('script')));
            capture.flush();
            reinitSharedScripts(insertedIds);
        } finally {
            capture.release();
        }
    }

    async function go(url, opts = {}) {
        const target = new URL(url, window.location.href);
        if (!canNavigateFromHere() || !isAjaxUrl(target.href)) {
            window.location.href = target.href;
            return;
        }

        if (inflight) inflight.abort();
        const ctrl = inflight = new AbortController();
        const loadingTimer = setTimeout(() => document.body.classList.add('page-nav-loading'), LOADING_DELAY);
        highlightNav(target.pathname);

        try {
            const res = await fetch(target.href, {
                signal: ctrl.signal,
                credentials: 'same-origin',
                headers: { 'Accept': 'text/html' },
            });
            const finalUrl = new URL(res.url || target.href);
            const isHtml = (res.headers.get('content-type') || '').includes('text/html');
            // Редирект (логин, заполнение профиля) или ошибка — пусть
            // браузер покажет это обычным переходом.
            if (!res.ok || !isHtml || !isAjaxUrl(finalUrl.href)) {
                window.location.href = finalUrl.href;
                return;
            }

            const html = await res.text();
            if (ctrl !== inflight) return;

            const doc = new DOMParser().parseFromString(html, 'text/html');
            const newContent = doc.getElementById('page-content');
            if (!newContent) {
                window.location.href = finalUrl.href;
                return;
            }

            // Адрес меняем ДО запуска скриптов страницы — загрузчики планов
            // читают фильтры из location.search.
            const newUrl = finalUrl.pathname + finalUrl.search + finalUrl.hash;
            const current = window.location.pathname + window.location.search + window.location.hash;
            if (opts.push !== false && newUrl !== current) {
                window.history.pushState({ pageNav: true }, '', newUrl);
            } else {
                window.history.replaceState({ pageNav: true }, '', newUrl);
            }
            renderedPath = normPath(finalUrl.pathname);

            await swap(doc, newContent);
            if (opts.push !== false) window.scrollTo(0, 0);
            showFlashes(doc);
        } catch (e) {
            if (e.name === 'AbortError') return;
            console.error('[page-nav] navigation failed, falling back to full load:', e);
            window.location.href = target.href;
        } finally {
            clearTimeout(loadingTimer);
            if (ctrl === inflight) {
                inflight = null;
                document.body.classList.remove('page-nav-loading');
            }
        }
    }

    document.addEventListener('click', (e) => {
        const item = e.target.closest('[data-nav-href]');
        if (!item) return;
        const href = item.dataset.navHref;
        e.preventDefault();
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
            window.open(href, '_blank');
            return;
        }
        go(href);
    });

    // Вкладки с обычным переходом (меню плана, onclick → location.href):
    // плашка едет к нажатой вкладке, пока грузится новая страница.
    document.addEventListener('click', (e) => {
        const item = e.target.closest('.navigation-container .nav-item');
        if (!item || item.hasAttribute('data-nav-href') || item.classList.contains('active') ||
            item.classList.contains('disabled-tab') || e.ctrlKey || e.metaKey || e.shiftKey) return;
        placePill(item.closest('.navigation-container'), true, item);
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => initNavPills());
    } else {
        initNavPills();
    }

    // Средняя кнопка мыши — в новой вкладке, как у обычной ссылки.
    document.addEventListener('auxclick', (e) => {
        const item = e.button === 1 && e.target.closest('[data-nav-href]');
        if (!item) return;
        e.preventDefault();
        window.open(item.dataset.navHref, '_blank');
    });

    // «Назад»/«Вперёд» между страницами. Смена фильтров на той же
    // странице — забота загрузчиков планов (plan.js).
    window.addEventListener('popstate', () => {
        const path = normPath(window.location.pathname);
        if (path === renderedPath) return;
        if (isAjaxUrl(window.location.href) && document.getElementById('page-content')) {
            go(window.location.href, { push: false });
        } else {
            window.location.reload();
        }
    });

    window.PageNav = { go, showFlashes, initNavPills };
})();
