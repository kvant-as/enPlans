/* Обработчики, которые скрипты страницы вешают на document и window.

   При переходах без перезагрузки (page-nav.js) document и window остаются
   прежними, поэтому такие обработчики надо снимать при уходе — иначе после
   возврата клик или отправка формы сработают дважды. Для этого каждому
   передаётся signal страницы.

   Подключается в base.html ДО #page-content и сразу отслеживает первую
   страницу (она открыта обычной загрузкой); после #page-content вызывается
   PageScope.endFirst(). Дальше capture() использует page-nav.js. */
window.PageScope = (function () {
    'use strict';

    const LATE = [[document, 'DOMContentLoaded'], [window, 'load']];

    function run(listener, target, event) {
        if (typeof listener === 'function') listener.call(target, event);
        else if (listener && typeof listener.handleEvent === 'function') listener.handleEvent(event);
    }

    // До вызова release() обработчики на document/window получают signal, а
    // DOMContentLoaded и load отдаются в onLate(listener, target, type).
    function capture(signal, onLate) {
        const add = EventTarget.prototype.addEventListener;
        LATE.forEach(([target, lateType]) => {
            target.addEventListener = function (type, listener, options) {
                if (type === lateType) {
                    onLate(listener, target, type);
                    return;
                }
                const opts = typeof options === 'boolean' ? { capture: options } : Object.assign({}, options);
                if (!opts.signal) opts.signal = signal;
                add.call(this, type, listener, opts);
            };
        });
        return function release() {
            LATE.forEach(([target]) => { delete target.addEventListener; });
        };
    }

    const first = new AbortController();
    // Обычная загрузка: DOMContentLoaded ждём как всегда, но то, что повесят
    // внутри него, тоже относится к первой странице.
    const endFirst = capture(first.signal, (listener, target, type) => {
        EventTarget.prototype.addEventListener.call(target, type, (event) => {
            const release = capture(first.signal, (late) => run(late, target, event));
            try { run(listener, target, event); } finally { release(); }
        });
    });

    return { capture, run, first, endFirst };
})();
