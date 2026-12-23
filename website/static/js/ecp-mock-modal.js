/* Окно "Проверка ЭЦП". Способ "Аппаратный ключ" остаётся чисто визуальным
 * макетом (выключен). Способ "Сертификат ЭЦП" отправляет файл на
 * certCheckUrl (website/ecp.py :: check_certificate): сервер сверяет срок,
 * ФИО и УНП и запоминает отметку, без которой подписать нельзя.
 * Разметка — macros/components.html :: ecp_mock_modal(), открывается через
 * new EcpMockModal({modalId, certCheckUrl, onSuccess}).open().
 */
class EcpMockModal {
    constructor(options = {}) {
        const modalId = options.modalId || 'ecpMockModal';

        // Вызывающий код (plan_actions.html и т.п.) создаёт `new EcpMockModal(...)`
        // заново при КАЖДОМ клике на кнопку, открывающую проверку — если
        // пользователь откроет модалку, не завершив проверку, и кликнет
        // кнопку ещё раз, на тот же DOM-элемент модалки навешивался бы ещё
        // один независимый набор обработчиков (_bindCertSlide и т.д.). Один
        // реальный успешный проход тогда вызывал бы onSuccess дважды —
        // именно так дублировались шаги маршрута согласования (handle_sent_status
        // вызывался параллельно дважды). Поэтому здесь — синглтон на
        // modalId: повторное создание не перепривязывает слушатели, а
        // просто обновляет certCheckUrl/onSuccess у уже существующего
        // инстанса и возвращает его.
        EcpMockModal._instances = EcpMockModal._instances || new Map();
        const existing = EcpMockModal._instances.get(modalId);
        // Окно могло уйти со страницы при AJAX-переходе (page-nav.js) —
        // тогда создаём новый экземпляр для новой разметки.
        if (existing && existing.modal && existing.modal.isConnected) {
            existing.onSuccess = typeof options.onSuccess === 'function' ? options.onSuccess : function () {};
            existing.certCheckUrl = options.certCheckUrl || null;
            if (options.closeOnOverlay !== undefined) existing.overlayCloseEnabled = options.closeOnOverlay !== false;
            return existing;
        }

        this.modalId = modalId;
        this.modal = document.getElementById(this.modalId);
        this.onSuccess = typeof options.onSuccess === 'function' ? options.onSuccess : function () {};
        this.certCheckUrl = options.certCheckUrl || null;
        if (!this.modal) return;

        this.slides = Array.from(this.modal.querySelectorAll('[data-ecp-slide]'));
        this.closeBtn = this.modal.querySelector('.modal-header .close');
        this.overlayCloseEnabled = options.closeOnOverlay !== false;
        this.timers = [];
        // Номер текущей проверки: ответ сервера, пришедший после закрытия
        // окна или выбора другого файла, не должен ничего подписать.
        this.checkId = 0;

        this._bindChoiceSlide();
        this._bindKeySlide();
        this._bindCertSlide();
        this._bindBack();
        this._bindClose();

        EcpMockModal._instances.set(modalId, this);
    }

    open() {
        if (!this.modal) return;
        this._clearTimers();
        this._setFile(null);
        this._showSlide('choice');
        this.modal.classList.add('active');
    }

    close() {
        if (!this.modal) return;
        this.modal.classList.remove('active');
        this.checkId += 1;
        this._clearTimers();
    }

    _clearTimers() {
        this.timers.forEach((t) => clearTimeout(t));
        this.timers = [];
    }

    _setTimeout(fn, delay) {
        const id = setTimeout(fn, delay);
        this.timers.push(id);
        return id;
    }

    _showSlide(name) {
        this.slides.forEach((s) => s.classList.toggle('active', s.dataset.ecpSlide === name));
    }

    _bindChoiceSlide() {
        this.modal.querySelectorAll('[data-ecp-method]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const method = btn.dataset.ecpMethod;
                if (method === 'key') {
                    this._showSlide('key');
                    this._runKeyAnimation();
                } else if (method === 'cert') {
                    this._showSlide('cert');
                }
            });
        });
    }

    _runKeyAnimation() {
        const statusEl = this.modal.querySelector('[data-ecp-key-status]');
        const stick = this.modal.querySelector('.ecp-key-stick');
        if (stick) {
            stick.classList.remove('inserted');
            // Перезапуск CSS-анимации при повторном открытии слайда.
            void stick.offsetWidth;
            stick.classList.add('inserted');
        }

        const steps = [
            { text: 'Подключите ключ ЭЦП к компьютеру…', delay: 0 },
            { text: 'Ключ обнаружен…', delay: 1500 },
            { text: 'Запуск программы подписи…', delay: 2700 },
            { text: 'Подпись подтверждена', delay: 3900 },
        ];
        steps.forEach(({ text, delay }) => {
            this._setTimeout(() => { if (statusEl) statusEl.textContent = text; }, delay);
        });
        this._setTimeout(() => this._succeed(), 4700);
    }

    _cert(name) {
        return this.modal.querySelector(`[data-ecp-cert-${name}]`);
    }

    // Что показать на шаге «Файл сертификата»: 'empty' — зона выбора,
    // 'picked' — карточка файла, 'checking' — анимация ключа,
    // 'error' — карточка файла и причина отказа.
    _setCertView(view) {
        const checking = view === 'checking';
        const checkBtn = this._cert('check-btn');
        this._cert('label').hidden = checking;
        this._cert('drop').hidden = view !== 'empty';
        this._cert('file').hidden = view === 'empty' || checking;
        this._cert('file').classList.toggle('is-error', view === 'error');
        this._cert('checking').hidden = !checking;
        this._cert('checking').classList.remove('is-ok');
        this._cert('error').hidden = view !== 'error';
        this._cert('note').hidden = checking || view === 'error';
        checkBtn.disabled = view === 'empty';
        checkBtn.classList.toggle('is-checking', checking);
        checkBtn.querySelector('.btn-text').textContent = view === 'error' ? 'Проверить ещё раз' : 'Проверить ЭЦП';
        const stick = this._cert('checking').querySelector('.ecp-key-stick');
        stick.classList.remove('inserted');
        if (checking) {
            // Перезапуск CSS-анимации при повторной проверке.
            void stick.offsetWidth;
            stick.classList.add('inserted');
        }
    }

    _setFile(file) {
        this.checkId += 1;
        this.file = file || null;
        this._cert('input').value = '';
        this._cert('name').textContent = file ? file.name : '';
        this._cert('name').title = file ? file.name : '';
        this._cert('size').textContent = file ? `${Math.max(1, Math.round(file.size / 1024))} КБ` : '';
        this._setCertView(file ? 'picked' : 'empty');
    }

    _showCertError(title, text) {
        this._cert('error-title').textContent = title;
        this._cert('error-text').textContent = text;
        this._setCertView('error');
    }

    _bindKeySlide() {
        // Анимация запускается из _bindChoiceSlide при выборе способа —
        // отдельных обработчиков на самом слайде не требуется.
    }

    _bindCertSlide() {
        const dropArea = this._cert('drop');
        const fileInput = this._cert('input');

        dropArea.addEventListener('dragover', (e) => {
            e.preventDefault();
            dropArea.classList.add('drag-over');
        });
        dropArea.addEventListener('dragleave', () => dropArea.classList.remove('drag-over'));
        dropArea.addEventListener('drop', (e) => {
            e.preventDefault();
            dropArea.classList.remove('drag-over');
            if (e.dataTransfer.files.length) this._setFile(e.dataTransfer.files[0]);
        });
        fileInput.addEventListener('change', () => {
            if (fileInput.files.length) this._setFile(fileInput.files[0]);
        });
        this._cert('remove').addEventListener('click', () => this._setFile(null));
        this._cert('check-btn').addEventListener('click', () => this._checkCert());
    }

    async _checkCert() {
        if (!this.file || this._cert('check-btn').classList.contains('is-checking')) return;
        this.checkId += 1;
        const checkId = this.checkId;
        const isStale = () => checkId !== this.checkId || !this.modal.classList.contains('active');
        const statusEl = this._cert('status');
        statusEl.textContent = 'Проверка сертификата…';
        this._setCertView('checking');

        const csrfToken = document.querySelector('meta[name="csrf-token"]')?.content || '';
        const formData = new FormData();
        formData.append('certificate', this.file);
        if (csrfToken) formData.append('csrf_token', csrfToken);

        // Сама проверка на сервере — доли секунды, но нарочно растягиваем
        // минимум до ~2с, чтобы пользователь успел увидеть, что
        // сертификат действительно проверяется, а не просто принимается.
        const minDuration = new Promise((resolve) => setTimeout(resolve, 2000));

        try {
            const [response] = await Promise.all([
                fetch(this.certCheckUrl, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: csrfToken ? { 'X-CSRFToken': csrfToken } : {},
                    body: formData,
                }),
                minDuration,
            ]);
            const data = await response.json();
            if (isStale()) return;

            if (response.ok && data.valid) {
                statusEl.textContent = 'Сертификат действителен';
                this._cert('checking').classList.add('is-ok');
                const ownerEl = this.modal.querySelector('[data-ecp-owner]');
                if (ownerEl) ownerEl.textContent = `${data.owner}, действует до ${data.valid_to}`;
                this._setTimeout(() => this._succeed(), 700);
            } else {
                this._showCertError('Сертификат не прошёл проверку', data.error || 'Выберите другой файл.');
            }
        } catch (error) {
            console.error('[EcpMockModal] certificate check error', error);
            if (isStale()) return;
            this._showCertError('Не удалось проверить сертификат', 'Проверьте соединение и попробуйте ещё раз.');
        }
    }

    _bindBack() {
        this.modal.querySelectorAll('[data-ecp-back-btn]').forEach((btn) => {
            btn.addEventListener('click', () => {
                this._clearTimers();
                this._setFile(null);
                this._showSlide('choice');
            });
        });
    }

    _bindClose() {
        if (this.closeBtn) {
            this.closeBtn.addEventListener('click', () => this.close());
        }
    }

    _succeed() {
        this._showSlide('success');
        this._setTimeout(() => {
            this.close();
            this.onSuccess();
        }, 1200);
    }
}

window.EcpMockModal = EcpMockModal;
