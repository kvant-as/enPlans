// cookie.js

/* Согласие на cookie (баннер и окно настроек — base.html).
   Необходимые cookie работают всегда, функциональные — только после
   согласия. Выбор хранится в необходимом cookie enplans-access в виде
   «v2.f1» / «v2.f0» (f — функциональные). Старое значение «accepted» —
   от прежнего баннера, где согласием считалось «продолжение работы на
   сайте», — действительным согласием не считаем и спрашиваем заново.

   Для других скриптов:
     CookieConsent.allows('functional') — можно ли писать такой cookie;
     CookieConsent.openSettings()       — открыть окно настроек. */
window.CookieConsent = (function () {
    const CONSENT_COOKIE = 'enplans-access';
    const CONSENT_DAYS = 365;
    const VERSION = 'v2';
    // Удаляются при отказе / отзыве согласия.
    // enplans-profile — прежнее имя enplans-info-modal, удаляется тоже.
    const FUNCTIONAL_COOKIES = ['enplans-info-modal', 'enplans-profile', 'stat_indicators_enabled', 'stat_logs_visible', 'stat_logs_large'];

    function readCookie(name) {
        const match = document.cookie.split('; ').find((part) => part.startsWith(name + '='));
        return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
    }

    function writeCookie(name, value, days) {
        const expires = new Date(Date.now() + days * 864e5).toUTCString();
        document.cookie = `${name}=${encodeURIComponent(value)}; expires=${expires}; path=/; SameSite=Lax`;
    }

    function deleteCookie(name) {
        document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; SameSite=Lax`;
    }

    function readChoice() {
        const raw = readCookie(CONSENT_COOKIE);
        const m = raw && raw.match(/^v2\.f([01])$/);
        return m ? { functional: m[1] === '1' } : null;
    }

    let choice = readChoice();

    function allows(category) {
        if (category === 'necessary') return true;
        return !!(choice && choice[category]);
    }

    function save(next) {
        choice = { functional: !!next.functional };
        writeCookie(CONSENT_COOKIE, `${VERSION}.f${choice.functional ? 1 : 0}`, CONSENT_DAYS);
        if (!choice.functional) FUNCTIONAL_COOKIES.forEach(deleteCookie);
        hideBanner();
        closeSettings();
    }

    function banner() { return document.getElementById('cookie-consent-banner'); }
    function dialog() { return document.getElementById('cookie-settings'); }

    function showBanner() {
        const el = banner();
        if (!el) return;
        el.hidden = false;
        requestAnimationFrame(() => el.classList.add('show'));
    }

    function hideBanner() {
        const el = banner();
        if (!el || el.hidden) return;
        el.classList.remove('show');
        setTimeout(() => { el.hidden = true; }, 300);
    }

    let returnFocus = null;

    function openSettings() {
        const dlg = dialog();
        if (!dlg) return;
        const toggle = dlg.querySelector('[data-cookie-category="functional"]');
        // Выбора ещё не было — тумблер включён по умолчанию; иначе — как сохранено.
        if (toggle) toggle.checked = choice ? allows('functional') : true;
        returnFocus = document.activeElement;
        if (typeof dlg.showModal === 'function') dlg.showModal();
        else dlg.setAttribute('open', '');
    }

    function closeSettings() {
        const dlg = dialog();
        if (!dlg || !dlg.open) return;
        if (typeof dlg.close === 'function') dlg.close();
        else dlg.removeAttribute('open');
    }

    function init() {
        const dlg = dialog();
        if (dlg) {
            dlg.addEventListener('close', () => {
                if (returnFocus && document.contains(returnFocus)) returnFocus.focus();
                returnFocus = null;
            });
            // Клик по подложке вокруг окна — закрыть.
            dlg.addEventListener('click', (e) => { if (e.target === dlg) closeSettings(); });
        }

        document.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-cookie-action]');
            if (!btn) return;
            e.preventDefault(); // ссылка «Настройки cookie» в подвале — href="#"
            const action = btn.dataset.cookieAction;
            if (action === 'accept') save({ functional: true });
            else if (action === 'reject') save({ functional: false });
            else if (action === 'settings') openSettings();
            else if (action === 'close') closeSettings();
            else if (action === 'save') {
                const toggle = dialog()?.querySelector('[data-cookie-category="functional"]');
                save({ functional: !!(toggle && toggle.checked) });
            }
        });

        if (!choice) {
            // Прежний баннер мог оставить «accepted» — это не согласие по целям.
            if (readCookie(CONSENT_COOKIE)) deleteCookie(CONSENT_COOKIE);
            setTimeout(showBanner, 400);
        }
    }

    return { init, allows, openSettings, writeCookie, readCookie };
})();

window.initCookieBanner = function() {
    const COOKIE_DAYS = 365;

    const MODAL_CONFIG = {
        'system-welcom-modal-profile': {
            cookieName: 'enplans-info-modal',
            legacyCookieName: 'enplans-profile',   // прежнее имя: уже видевшим окно не показываем снова
            pages: ['/profile'],                   // только сама страница, не /profile/edit
            hasSlides: true,
            delay: 500
        }

    };
    
    // Флаги «окно уже показано» — функциональные cookie: пишем только
    // с согласия, иначе окно просто покажется снова при следующем заходе.
    function setCookie(name, value, days) {
        if (!CookieConsent.allows('functional')) return;
        CookieConsent.writeCookie(name, value || '', days);
    }

    function getCookie(name) {
        return CookieConsent.readCookie(name);
    }

    function checkCurrentPage(pages) {
        const currentPath = window.location.pathname;
        return pages.some(page => {
            if (page === '/') {
                return currentPath === '/' || currentPath === '';
            }
            return currentPath.replace(/\/+$/, '') === page;
        });
    }

    // Перенос флага со старого имени cookie на новое.
    function migrateCookie(config) {
        if (!config.legacyCookieName || !getCookie(config.legacyCookieName)) return;
        if (!getCookie(config.cookieName)) setCookie(config.cookieName, 'shown', COOKIE_DAYS);
        if (getCookie(config.cookieName)) {
            document.cookie = `${config.legacyCookieName}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; SameSite=Lax`;
        }
    }

    function initModal(modalId, config) {
        migrateCookie(config);
        const modal = document.getElementById(modalId);
        if (!modal) return;

        const shouldShowOnPage = checkCurrentPage(config.pages);
        const alreadyShown = getCookie(config.cookieName) ||
            (config.legacyCookieName && getCookie(config.legacyCookieName));

        // Без перезагрузки страницы (page-nav.js) функция вызывается снова —
        // окно показываем один раз.
        if (shouldShowOnPage && !alreadyShown && !modal.dataset.infoShown) {
            modal.dataset.infoShown = 'true';
            setTimeout(() => {
                if (!checkCurrentPage(config.pages)) {
                    delete modal.dataset.infoShown;
                    return;
                }
                modal.style.display = 'flex';
                setTimeout(() => {
                    modal.classList.add('active');
                    
                    if (config.hasSlides) {
                        initSlides();
                    }
                    
                }, 10);
            }, config.delay || 500);
            
            const closeBtn = modal.querySelector('.close');
            if (closeBtn) {
                closeBtn.addEventListener('click', function() {
                    closeModal(modal);
                });
            }
            
            

            const dontShowAgainBtn = modal.querySelector('.close');
            if (dontShowAgainBtn) {
                dontShowAgainBtn.addEventListener('click', function() {
                    setCookie(config.cookieName, 'shown', COOKIE_DAYS);
                    closeModal(modal);
                });
            }
        }
    }
    
    function closeModal(modal) {
        modal.classList.remove('active');
        setTimeout(() => {
            modal.style.display = 'none';
        }, 400);
    }

    function initSlides(modalId = null) {
        const container = modalId ? document.getElementById(modalId) : document;
        const slides = container.querySelectorAll('.modal-slide');
        const prevBtn = container.querySelector('.slide-prev-vertical');
        const nextBtn = container.querySelector('.slide-next-vertical');
        
        if (!slides.length) return;
        
        let currentSlide = 0;
        
        function showSlide(index) {
            slides.forEach(slide => slide.classList.remove('active'));
            slides[index].classList.add('active');
            
            updateSlideCounter(index + 1, slides.length);
            
            currentSlide = index;
        }
        
        function updateSlideCounter(current, total) {
            const activeSlide = slides[current - 1];
            if (activeSlide) {
                const counter = activeSlide.querySelector('.slide-counter');
                if (counter) {
                    counter.textContent = `${current}/${total}`;
                }
            }
        }
        
        function nextSlide() {
            currentSlide = (currentSlide + 1) % slides.length;
            showSlide(currentSlide);
        }
        
        function prevSlide() {
            currentSlide = (currentSlide - 1 + slides.length) % slides.length;
            showSlide(currentSlide);
        }
        
        if (prevBtn) {
            prevBtn.addEventListener('click', prevSlide);
        }
        
        if (nextBtn) {
            nextBtn.addEventListener('click', nextSlide);
        }
        
        showSlide(0);
    }
    
    CookieConsent.init();

    window.initInfoModals = function() {
        for (const [modalId, config] of Object.entries(MODAL_CONFIG)) {
            initModal(modalId, config);
        }
    };
    window.initInfoModals();
};

document.addEventListener('DOMContentLoaded', function() {
    if (typeof window.initCookieBanner === 'function') {
        window.initCookieBanner();
    }
});