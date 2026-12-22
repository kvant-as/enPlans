/* Переходы между страницами сайта без перезагрузки: меню, шапка, подвал,
   кнопки «Назад» и обычные ссылки <a href>.

   Как работает:
   - элемент с data-nav-href или ссылка → fetch той же страницы, что отдаёт сервер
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
     при обычной загрузке срабатывают на DOMContentLoaded;
   - сверху страницы идёт линия загрузки (progress).

   Новая страница на base.html: добавьте её адрес в PAGE_RES, иначе переход
   на неё будет обычным. Из скриптов: PageNav.go('/адрес').

   Страницы регистрации меняются так же, а формы с data-nav-form отправляются через fetch, и показывается та страница, на
   которую сервер перенаправил (/sign → /code → /param/personal → …).

   Если что-то идёт не так (сменился вход, ошибка сервера, адреса нет в
   PAGE_RES — админ-панель, файлы, выход) — обычный переход по ссылке. */
(function () {
    'use strict';

    // Страницы, которые собраны на base.html.
    const PAGE_RES = [
        /^\/$/,
        /^\/FAQ$/,
        /^\/news(\/\d+)?$/,
        /^\/(plans|create-plan|export|stats)$/,
        /^\/plans\/plan-edit\/[^/]+$/,
        /^\/plans\/plan\/send\/[^/]+$/,
        /^\/profile(\/edit)?$/,
        /^\/(change-email|complete-profile|forgot-password)$/,
        /^\/reset-password\/[^/]+$/,
    ];
    // Разделы плана (macros/components.html :: plan_navigation_header).
    const PLAN_SECTION_RE = /^\/plans\/plan\/(tasks|indicators|events-saving|events-increase|actions|signatures)\/[^/]+$/;
    // Регистрация: почта и пароль → код из письма → этапы /param/<этап>.
    const AUTH_PATHS = ['/login', '/sign', '/code', '/resend-code', '/param'];
    const REG_STEP_RE = /^\/param\/[a-z]+$/;
    // Элементы вне #page-content, которые зависят от открытого плана:
    // контекстное меню строк таблицы и вопрос о потреблении. Меняем целиком.
    const PAGE_LEVEL_IDS = ['MenuMainTable', 'planTypeModal'];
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

    function isAjaxUrl(url) {
        const u = new URL(url, window.location.href);
        const p = normPath(u.pathname);
        return u.origin === window.location.origin && (
            AUTH_PATHS.includes(p) || REG_STEP_RE.test(p) || PLAN_SECTION_RE.test(p) ||
            PAGE_RES.some((re) => re.test(p)));
    }

    function canNavigateFromHere() {
        return !!document.getElementById('page-content');
    }

    // Шапка зависит от того, кто вошёл, и при подмене контента не меняется —
    // если вход, имя или организация изменились, нужна обычная загрузка.
    function accountKey(doc) {
        const info = doc.querySelector('#user-profile-panel .account-info-item');
        return (doc.getElementById('notifBtn') ? '1' : '0') + (info ? info.textContent.replace(/\s+/g, ' ').trim() : '');
    }
    function sameAuthState(doc) {
        return accountKey(doc) === accountKey(document);
    }

    // Токен форм живёт ограниченное время, а страница теперь открыта дольше
    // — обновляем его и там, где разметка при переходе не меняется.
    function refreshCsrf(doc) {
        const fresh = doc.querySelector('meta[name="csrf-token"]');
        const meta = document.querySelector('meta[name="csrf-token"]');
        if (!fresh || !meta) return;
        meta.content = fresh.content;
        document.querySelectorAll('input[name="csrf_token"]').forEach((input) => { input.value = fresh.content; });
    }

    /* ---------- Линия загрузки сверху ----------
       Как на сайте «Квант-АС»: выезжает, замедляясь к 70% ширины, а когда
       страница готова — уезжает назад и гаснет. Движение — в base.css
       (.page-progress), здесь только включаем и выключаем. */
    const PROGRESS_MIN_MS = 220;  // чтобы на быстром переходе линия не мигала
    const progress = (function () {
        const bar = document.createElement('div');
        bar.className = 'page-progress';
        bar.setAttribute('aria-hidden', 'true');
        document.body.appendChild(bar);
        let startedAt = 0;
        let timer = null;

        function hide() {
            clearTimeout(timer);
            bar.classList.remove('is-loading');
        }

        return {
            start() {
                clearTimeout(timer);
                startedAt = Date.now();
                bar.classList.add('is-loading');
            },
            done() {
                clearTimeout(timer);
                timer = setTimeout(hide, Math.max(0, PROGRESS_MIN_MS - (Date.now() - startedAt)));
            },
            hide,
        };
    })();

    // Стили, подключённые внутри страницы (faq.css), ждём до подмены —
    // иначе она мелькнёт без оформления. media=print — пока не применяются.
    async function loadPageStyles(newContent) {
        const links = Array.from(newContent.querySelectorAll('link[rel="stylesheet"]'));
        return Promise.all(links.map((old) => new Promise((resolve) => {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.media = 'print';
            link.href = old.getAttribute('href');
            link.dataset.pageStyle = '';
            link.onload = link.onerror = () => resolve(link);
            setTimeout(() => resolve(link), 3000);
            document.head.appendChild(link);
            old.remove();
        })));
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
            const items = Array.from(container.querySelectorAll('[data-nav-href]'));
            // Уходим на страницу не из этого меню — вкладку не трогаем.
            if (!items.some((item) => normPath(item.dataset.navHref) === normPath(path))) return;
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
            // Общие для разделов поля и таблицы (base.js) — до plan.js, как
            // и при обычной загрузке.
            () => typeof initNumericInputs === 'function' && initNumericInputs(),
            () => typeof initDirectionsTable === 'function' && initDirectionsTable(),
            () => typeof initApprovalAdminForms === 'function' && initApprovalAdminForms(),
            () => typeof initSections === 'function' && initSections(),
            // План, его создание и правка, профиль: кнопки и модалки (plan.js).
            () => typeof initPlanPageContent === 'function' && initPlanPageContent(),
            // Поля пароля и кода, этапы регистрации, проверка форм.
            () => typeof initAuthPage === 'function' && initAuthPage(),
            () => typeof initPageEffects === 'function' && initPageEffects(),
            () => typeof window.initInfoModals === 'function' && window.initInfoModals(),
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

    // Открытые поверх страницы окна при переходе закрываем.
    function closeOverlays() {
        document.querySelectorAll('body > .modal.active').forEach((modal) => modal.classList.remove('active'));
        const welcome = document.getElementById('system-welcom-modal-profile');
        if (welcome) welcome.style.display = 'none';
        document.body.classList.remove('faq-lightbox-open');
        try {
            if (typeof closeSidebar === 'function') closeSidebar();
            if (window.TeoViewer && document.getElementById('teoViewerDrawer')) window.TeoViewer.close();
        } catch (e) { console.error('[page-nav] overlay close failed:', e); }
    }

    async function swap(doc, newContent) {
        const styles = await loadPageStyles(newContent);
        closeOverlays();
        if (typeof destroyPlansListPage === 'function') destroyPlansListPage();
        if (typeof destroyPlanPageContent === 'function') destroyPlanPageContent();
        if (typeof destroyAuthPage === 'function') destroyAuthPage();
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

        PAGE_LEVEL_IDS.forEach((id) => {
            const current = document.getElementById(id);
            const incoming = doc.getElementById(id);
            if (incoming) {
                const imported = document.importNode(incoming, true);
                if (current) current.replaceWith(imported);
                else main.before(imported);
            } else if (current) {
                current.remove();
            }
        });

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
        document.querySelectorAll('link[data-page-style]').forEach((link) => {
            if (!styles.includes(link)) link.remove();
        });
        styles.forEach((link) => { link.media = 'all'; });
        content.replaceChildren(fragment);
        refreshCsrf(doc);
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

    /* ---------- Прокрутка ----------
       Положение хранится в history.state: «Назад» возвращает на то же
       место, хотя страница загружается заново. */
    let scrollTimer = null;
    function saveScroll() {
        clearTimeout(scrollTimer);
        window.history.replaceState(Object.assign({}, window.history.state, { scrollY: Math.round(window.scrollY) }), '');
    }
    window.addEventListener('scroll', () => {
        clearTimeout(scrollTimer);
        scrollTimer = setTimeout(() => { if (!inflight) saveScroll(); }, 150);
    }, { passive: true });

    // Списки догружаются после показа страницы, поэтому ждём, пока высоты
    // хватит (до 1,5 с), и бросаем, если пользователь начал листать сам.
    function restoreScroll(top) {
        const deadline = Date.now() + 1500;
        let cancelled = false;
        const cancel = () => { cancelled = true; };
        ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach((type) =>
            window.addEventListener(type, cancel, { once: true, passive: true }));
        (function attempt() {
            if (cancelled) return;
            window.scrollTo({ top, behavior: 'instant' });
            if (Math.abs(window.scrollY - top) > 2 && Date.now() < deadline) setTimeout(attempt, 100);
        })();
    }

    function sectionScroll() {
        if (typeof initSectionScroll === 'function') initSectionScroll();
    }

    let swapDone = Promise.resolve();

    // opts.body — отправка формы (POST); без него — обычный переход.
    // Возвращает false, если форму отправить не удалось.
    async function go(url, opts = {}) {
        const target = new URL(url, window.location.href);
        // Якорь на открытой странице — просто прокрутка.
        if (!opts.body && opts.push !== false && target.hash && target.origin === window.location.origin &&
            normPath(target.pathname) === renderedPath && target.search === window.location.search) {
            if (window.location.hash === target.hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
            else window.location.hash = target.hash;
            sectionScroll();
            return;
        }
        progress.start();
        if (!canNavigateFromHere() || !isAjaxUrl(target.href)) {
            window.location.href = target.href;
            return;
        }

        if (inflight) inflight.abort();
        const ctrl = inflight = new AbortController();
        let leaving = false;  // дальше — обычная загрузка, линию не убираем
        function leave(href) {
            leaving = true;
            window.location.href = href;
        }
        const loadingTimer = setTimeout(() => document.body.classList.add('page-nav-loading'), LOADING_DELAY);
        highlightNav(target.pathname);

        try {
            let res;
            const request = fetch(target.href, {
                method: opts.body ? 'POST' : 'GET',
                body: opts.body,
                signal: ctrl.signal,
                credentials: 'same-origin',
                headers: { 'Accept': 'text/html' },
            });
            try {
                res = await request;
            } catch (e) {
                if (opts.body && e.name !== 'AbortError') return submitFailed();
                throw e;
            }
            const finalUrl = new URL(res.url || target.href);
            // В res.url якоря нет.
            if (!finalUrl.hash) finalUrl.hash = target.hash;
            const isHtml = (res.headers.get('content-type') || '').includes('text/html');
            // Форму повторно не отправляем и введённое не теряем.
            if (opts.body && (!res.ok || !isHtml)) return submitFailed();
            // Ошибка или страница не из PAGE_RES (админ-панель) — пусть
            // браузер покажет это обычным переходом.
            if (!res.ok || !isHtml || !isAjaxUrl(finalUrl.href)) {
                // Сообщения из ответа на форму («Добро пожаловать…») сервер
                // второй раз не отдаст — сохраняем до загрузки страницы.
                if (opts.body) showFlashes(new DOMParser().parseFromString(await res.text(), 'text/html'));
                leave(finalUrl.href);
                return;
            }

            const html = await res.text();
            if (ctrl !== inflight) return;

            const doc = new DOMParser().parseFromString(html, 'text/html');
            const newContent = doc.getElementById('page-content');
            if (!newContent || !sameAuthState(doc)) {
                // Сообщения сервер уже отдал в этом ответе — сохраняем,
                // чтобы они показались после загрузки.
                showFlashes(doc);
                leave(finalUrl.href);
                return;
            }

            // Сервер вернул на тот же этап — отказ (занятая почта, неверный
            // код): показываем причину, введённое в форме не трогаем.
            if (opts.body && [finalUrl, target].every((u) => normPath(u.pathname) === renderedPath)) {
                showFlashes(doc);
                return;
            }

            // Скрипты прошлой страницы должны доработать до подмены.
            await swapDone;
            if (ctrl !== inflight) return;

            // Адрес меняем ДО запуска скриптов страницы — загрузчики планов
            // читают фильтры из location.search.
            const newUrl = finalUrl.pathname + finalUrl.search + finalUrl.hash;
            const current = window.location.pathname + window.location.search + window.location.hash;
            const savedScroll = (window.history.state && window.history.state.scrollY) || 0;
            if (opts.push !== false && newUrl !== current) {
                saveScroll();
                window.history.pushState({ pageNav: true }, '', newUrl);
            } else {
                window.history.replaceState({ pageNav: true, scrollY: savedScroll }, '', newUrl);
            }
            renderedPath = normPath(finalUrl.pathname);

            const swapping = swap(doc, newContent);
            swapDone = swapping.catch(() => {});
            await swapping;
            if (opts.push !== false) {
                window.scrollTo({ top: 0, behavior: 'instant' });
                sectionScroll();
            } else {
                restoreScroll(savedScroll);
            }
            if (opts.body) focusFirstField();
            showFlashes(doc);
        } catch (e) {
            if (e.name === 'AbortError') return;
            console.error('[page-nav] navigation failed, falling back to full load:', e);
            leave(target.href);
        } finally {
            clearTimeout(loadingTimer);
            if (ctrl === inflight) {
                inflight = null;
                document.body.classList.remove('page-nav-loading');
                if (!leaving) progress.done();
            }
        }
    }

    function submitFailed() {
        if (typeof messageFlash !== 'undefined') {
            messageFlash.addMessage('Не удалось отправить форму. Проверьте соединение и попробуйте ещё раз.', 'error');
        }
        return false;
    }

    // После отправки формы страница сменилась — ставим курсор в первое поле.
    function focusFirstField() {
        const field = document.querySelector('#page-content input:not([type="hidden"]):not([disabled])');
        if (field) field.focus({ preventScroll: true });
    }

    // Обработчики самой формы (проверка полей, таймер повторной отправки)
    // срабатывают раньше и могут отменить отправку.
    document.addEventListener('submit', async (e) => {
        const form = e.target.closest('form[data-nav-form]');
        if (!form || e.defaultPrevented || !canNavigateFromHere() || !isAjaxUrl(form.action)) return;
        e.preventDefault();
        if (form.dataset.sending) return;
        form.dataset.sending = 'true';
        const button = e.submitter || form.querySelector('button[type="submit"]');
        const body = new FormData(form);
        if (button) button.disabled = true;
        try {
            await go(form.action, { body });
        } finally {
            delete form.dataset.sending;
            if (button) button.disabled = false;
        }
    });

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

    // Обычные ссылки <a href>. Обработчики самой страницы срабатывают
    // раньше и могут отменить переход.
    document.addEventListener('click', (e) => {
        const link = e.target.closest('a[href]');
        if (!link || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        if ((link.target && link.target !== '_self') || link.hasAttribute('download')) return;
        if ((link.getAttribute('href') || '').startsWith('#') || !isAjaxUrl(link.href)) return;
        e.preventDefault();
        go(link.href);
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
        if (path === renderedPath) {
            // «Назад» во время загрузки другой страницы — остаёмся здесь.
            if (inflight) {
                inflight.abort();
                highlightNav(path);
            }
            return;
        }
        if (isAjaxUrl(window.location.href) && document.getElementById('page-content')) {
            go(window.location.href, { push: false });
        } else {
            window.location.reload();
        }
    });

    // Возврат из кэша браузера: линия осталась от обычного перехода.
    window.addEventListener('pageshow', (e) => { if (e.persisted) progress.hide(); });

    window.PageNav = { go, showFlashes, initNavPills };
})();
