// NumericInputHandler определён и инициализируется в base.js (который
// подключается раньше) — здесь раньше была устаревшая копия этого же
// объекта, которая просто молча перезаписывала var NumericInputHandler
// из base.js (ничего своего не вызывала — ни одного NumericInputHandler.init
// во всём plan.js), из-за чего на КАЖДОЙ странице сайта реально работала
// эта, более старая и багованная версия: она прогоняла значение через
// parseFloat/toFixed на каждое нажатие клавиши, из-за чего ввести, например,
// "-0,5" посимвольно было невозможно (после "-0" toFixed схлопывал в "0,0").

class PlanEvents {
    constructor(token, eventType) {
        this.token = token;
        this.eventType = eventType;
        this.init();
    }

    async init() {
        await this.loadEvents();
        // Ушли в другой раздел плана (page-nav.js), пока шла загрузка.
        if (this.destroyed) return;
        this.initTableContextMenu();
        this.initCollapseSections();
        this.initColumnResize();
        this.initAjaxForms();
        this.initUsdRateModal();
        this.initTeoCellClicks();
        const table = document.getElementById('eventTable');
        if (table) this.cellEditor = new EventCellEditor(this, table);
    }

    initTeoCellClicks() {
        const table = document.getElementById('eventTable');
        if (!table) return;

        // Каждая <tr> таблицы уже имеет свой click-листенер
        // (TableContextMenu.onRowLeftClick — выбор строки + открытие модалки
        // редактирования), который сам вызывает event.stopPropagation() и
        // делает это раньше, чем событие дошло бы всплытием до делегированного
        // листенера на #eventTable. Поэтому здесь используется фаза
        // перехвата (capture) — она выполняется до того, как событие вообще
        // достигнет строки, и stopPropagation() на этом этапе гарантированно
        // не даёт клику по скрепке/загрузке открыть модалку редактирования.
        table.addEventListener('click', (e) => {
            const btn = e.target.closest('.teo-cell-icon');
            const uploadLabel = e.target.closest('.teo-cell-upload');
            if (!btn && !uploadLabel) return;

            e.stopPropagation();

            if (btn) {
                e.preventDefault();
                this.openTeoFiles(btn);
            }
            // для uploadLabel preventDefault не вызывается — нужно, чтобы
            // клик по <label> штатно открыл системный диалог выбора файла
        }, true);

        table.addEventListener('change', async (e) => {
            const input = e.target.closest('.teo-cell-upload-input');
            if (!input) return;

            const label = input.closest('.teo-cell-upload');
            const eventId = label?.dataset.teoUploadId;
            if (!eventId || !input.files.length) return;

            await this.uploadTeoFiles(eventId, [...input.files]);
            input.value = '';
        });
    }

    // Один файл открывается сразу, из нескольких — выбор в меню под скрепкой.
    openTeoFiles(btn) {
        const wasOpen = this.teoMenuButton === btn;
        this.closeTeoMenu?.();
        if (wasOpen) return;

        const eventId = btn.dataset.teoId;
        const files = [...this.originalEvents, ...this.eventsWithChanges]
            .find((row) => String(row.id) === eventId)?.teo_files || [];
        const open = (file) => window.TeoViewer?.open(`/plans/plan/event/${eventId}/teo/${file.id}`, file.name);
        if (files.length < 2) {
            if (files.length) open(files[0]);
            return;
        }

        const menu = document.createElement('div');
        menu.className = 'teo-file-menu';
        menu.setAttribute('role', 'group');
        menu.setAttribute('aria-label', 'Файлы ТЭО');
        files.forEach((file) => {
            const item = document.createElement('button');
            item.type = 'button';
            item.title = file.name;
            const ext = document.createElement('span');
            ext.className = 'teo-file-menu-ext';
            ext.textContent = file.name.split('.').pop().toUpperCase();
            const name = document.createElement('span');
            name.className = 'teo-file-menu-name';
            name.textContent = file.name;
            item.append(ext, name);
            item.addEventListener('click', () => {
                this.closeTeoMenu();
                open(file);
            });
            menu.append(item);
        });
        document.body.append(menu);

        const anchor = btn.getBoundingClientRect();
        const { offsetWidth: width, offsetHeight: height } = menu;
        const below = anchor.bottom + 6;
        menu.style.left = `${Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8))}px`;
        menu.style.top = `${below + height > window.innerHeight - 8 ? Math.max(8, anchor.top - height - 6) : below}px`;

        const controller = new AbortController();
        const { signal } = controller;
        this.teoMenuButton = btn;
        btn.setAttribute('aria-expanded', 'true');
        this.closeTeoMenu = () => {
            controller.abort();
            menu.remove();
            btn.setAttribute('aria-expanded', 'false');
            this.teoMenuButton = null;
            this.closeTeoMenu = null;
        };
        document.addEventListener('click', (e) => {
            if (!menu.contains(e.target) && !btn.contains(e.target)) this.closeTeoMenu();
        }, { signal, capture: true });
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            this.closeTeoMenu();
            btn.focus();
        }, { signal });
        // Меню стоит на месте, а таблица из-под него уехала бы.
        document.addEventListener('scroll', (e) => {
            if (!menu.contains(e.target)) this.closeTeoMenu();
        }, { signal, capture: true });
        window.addEventListener('resize', () => this.closeTeoMenu(), { signal });
        menu.firstElementChild.focus({ preventScroll: true });
    }

    async uploadTeoFiles(eventId, files) {
        await this.withScrollPreserved(async () => {
            const formData = new FormData();
            files.forEach((file) => formData.append('teo_file', file));
            const data = await postAjax(`/plans/plan/event/${eventId}/teo`, formData);
            this.notify(data.message, data.success);
            if (data.success) await this.refreshTable();
        });
    }

    async fetchEvents() {
        const response = await fetch(`/api/events/${this.token}?type=${this.eventType}`);
        return response.json();
    }

    applyEvents(data) {
        this.originalEvents = data.original_events;
        this.eventsWithChanges = data.events_with_changes;
        this.periodMetrics = data.period_metrics;
        this.totalMetrics = data.total_metrics;
        this.directions = data.directions;
        this.canEdit = data.can_edit;
    }

    // После правки ячейки: обновляет изменившиеся ячейки на месте. Строки не
    // пересоздаются, поэтому выделение, прокрутка и открытое поле сохраняются.
    async patchTable() {
        const request = this.patchRequest = (this.patchRequest || 0) + 1;
        let data = null;
        try {
            data = await this.fetchEvents();
        } catch (e) {
            console.error('[PlanEvents] patch error', e);
        }
        if (this.destroyed || request !== this.patchRequest) return;
        if (!data?.success) {
            this.notify('Значение сохранено, но таблица не обновилась. Обновите страницу.', false);
            return;
        }
        this.applyEvents(data);

        const key = (row) => row.dataset.id || row.className;
        const pairs = [];
        for (const [id, render] of [
            ['non-local-content', 'renderOriginalEvents'],
            ['local-content', 'renderEventsWithChanges'],
            ['other-content', 'updateTotalMetrics'],
        ]) {
            const fresh = document.createElement('tbody');
            this[render](fresh);
            const shown = new Map(Array.from(document.getElementById(id).rows, (row) => [key(row).replace(' active-row', ''), row]));
            const rows = Array.from(fresh.rows);
            // Состав строк изменился (правил кто-то ещё) — рисуем заново.
            if (rows.length !== shown.size || rows.some((row) => !shown.has(key(row)))) {
                await this.refreshTable();
                return;
            }
            rows.forEach((row) => pairs.push([shown.get(key(row)), row]));
        }

        pairs.forEach(([row, fresh]) => {
            Array.from(fresh.cells).forEach((cell, i) => {
                const td = row.cells[i];
                td.title = cell.title;
                td.classList.toggle('cell-editable', cell.classList.contains('cell-editable'));
                // Номер по порядку (i = 0) зависит от сортировки на экране.
                if ((i === 0 && row.dataset.id) || td.classList.contains('is-editing') || td.innerHTML === cell.innerHTML) return;
                td.innerHTML = cell.innerHTML;
                this.flashCell(td);
            });
        });
        window.eventTableMenu?.updateButtonsState();
    }

    flashCell(td) {
        td.classList.remove('cell-updated');
        void td.offsetWidth;
        td.classList.add('cell-updated');
        td.addEventListener('animationend', () => td.classList.remove('cell-updated'), { once: true });
    }

    async loadEvents() {
        try {
            const data = await this.fetchEvents();
            if (this.destroyed) return;

            if (data.success) {
                this.applyEvents(data);
                
                this.renderOriginalEvents();
                this.renderEventsWithChanges();
                this.updateTotalMetrics();
            } else {
                this.showError('Ошибка загрузки данных');
            }
        } catch (error) {
            console.error('Error loading events:', error);
            this.showError('Ошибка загрузки данных');
        }
    }

    getPartNumber() {
        return this.eventType === 'saving' ? '2' : '3';
    }

    renderOriginalEvents(tbody = document.getElementById('non-local-content')) {
        if (!tbody) return;
        
        tbody.innerHTML = '';
        
        if (!this.originalEvents || this.originalEvents.length === 0) {
            const emptyMessage = this.eventType === 'saving' 
                ? 'Нет мероприятий по экономии ТЭР (первоначальная редакция)' 
                : 'Нет мероприятий по увеличению использования местных ТЭР (первоначальная редакция)';
            tbody.innerHTML = `<tr class="no-results-row"><td colspan="20">${emptyMessage}</tr>`;
            return;
        }
        
        this.originalEvents.forEach((row, index) => {
            const tr = this.createEventRow(row, index);
            tbody.appendChild(tr);
        });
        
        this.addTotalRow(tbody, this.originalEvents, false);
    }

    renderEventsWithChanges(tbody = document.getElementById('local-content')) {
        if (!tbody) return;
        
        tbody.innerHTML = '';
        
        if (!this.eventsWithChanges || this.eventsWithChanges.length === 0) {
            const emptyMessage = this.eventType === 'saving'
                ? 'Отсутствуют мероприятия по экономии ТЭР (включенные в план при внесении в него изменений)'
                : 'Отсутствуют мероприятия по увеличению использования местных ТЭР (включенные в план при внесении в него изменений)';
            tbody.innerHTML = `<tr class="no-results-row"><td colspan="20">${emptyMessage}</tr>`;
            return;
        }
        
        this.eventsWithChanges.forEach((row, index) => {
            const tr = this.createEventRow(row, index);
            tbody.appendChild(tr);
        });
        
        this.addTotalRow(tbody, this.eventsWithChanges, true);
    }

    createEventRow(row, index) {
        const tr = document.createElement('tr');
        tr.className = 'menu-row';
        tr.setAttribute('data-id', row.id);
        const cell = (field, html, align = 'end', about = '') => {
            const reason = row.locked?.[field];
            const editable = this.canEdit && !reason;
            const title = [about, editable ? 'Чтобы изменить, щёлкните дважды' : this.canEdit && reason].filter(Boolean).join('. ');
            return `<td style="text-align: ${align};" data-field="${field}"${editable ? ' class="cell-editable"' : ''} title="${this.escapeHtml(title)}">${html}</td>`;
        };
        
        tr.innerHTML = `
            <td style="text-align: center;">${index + 1}</td>
            ${cell('id_direction', this.escapeHtml(row.display_code || row.direction_code), 'center', row.direction_name)}
            ${cell('name', this.escapeHtml(row.name), 'start')}
            <td style="text-align: start;">${this.escapeHtml(row.unit_name)}</td>
            ${cell('Volume', this.formatWhole(row.Volume))}
            ${cell('EffTut', this.formatNumber(row.EffTut))}
            ${cell('EffRub', this.formatWhole(row.EffRub))}
            ${cell('ExpectedQuarter', row.ExpectedQuarter || '', 'center')}
            ${cell('EffCurrYear', this.formatNumber(row.EffCurrYear))}
            ${cell('Payback', this.formatWhole(row.Payback))}
            ${cell('ObchVolumeFin', this.formatWhole(row.ObchVolumeFin))}
            ${cell('VolumeFinCurrentYear', this.formatWhole(row.VolumeFinCurrentYear))}
            ${cell('BudgetState', this.formatWhole(row.BudgetState))}
            ${cell('BudgetRep', this.formatWhole(row.BudgetRep))}
            ${cell('BudgetLoc', this.formatWhole(row.BudgetLoc))}
            ${cell('BudgetOther', this.formatWhole(row.BudgetOther))}
            ${cell('MoneyOwn', this.formatWhole(row.MoneyOwn))}
            ${cell('MoneyLoan', this.formatWhole(row.MoneyLoan))}
            ${cell('MoneyOther', this.formatWhole(row.MoneyOther))}
            <td style="text-align: center;" class="teo-cell no-print-col">${this.renderTeoCell(row)}</td>
        `;

        return tr;
    }

    teoPaperclipSvg() {
        return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="16" height="16">`
            + `<path d="M21.44 11.05l-9.19 9.19a5.5 5.5 0 0 1-7.78-7.78l9.19-9.19a3.5 3.5 0 0 1 4.95 4.95l-9.19 9.19a1.5 1.5 0 0 1-2.12-2.12l8.49-8.49"/>`
            + `</svg>`;
    }

    renderTeoCell(row) {
        const files = row.teo_files || [];
        if (files.length) {
            const title = this.escapeHtml(files.length === 1 ? files[0].name : `Файлы ТЭО: ${files.length}`);
            const popup = files.length > 1 ? ' aria-haspopup="true" aria-expanded="false"' : '';
            return `<button type="button" class="teo-cell-icon" data-teo-id="${row.id}" title="${title}" aria-label="${title}"${popup}>`
                + this.teoPaperclipSvg()
                + `</button>`;
        }

        // Файл не прикреплён — ячейка внешне пустая, но кликабельная зона
        // (скрытый input[type=file]) позволяет прикрепить ТЭО прямо из
        // таблицы, без открытия модалки редактирования.
        return `<label class="teo-cell-upload" data-teo-upload-id="${row.id}" title="Прикрепить файлы ТЭО">`
            + `<input type="file" class="teo-cell-upload-input" accept=".doc,.docx,.pdf" multiple>`
            + this.teoPaperclipSvg()
            + `</label>`;
    }

    getSectionTitle(isCorrected) {
        const partNumber = this.getPartNumber();
        if (this.eventType === 'saving') {
            if (isCorrected) {
                return `Итого по разделу 2.2`;
            } else {
                return `Итого по разделу 2.1`;
            }
        } else {
            if (isCorrected) {
                return `Итого по разделу 3.2`;
            } else {
                return `Итого по разделу 3.1`;
            }
        }
    }

    addTotalRow(tbody, events, isCorrected = false) {
        if (events.length === 0) return;

        const sectionTitle = this.getSectionTitle(isCorrected);
        const totalRow = document.createElement('tr');

        totalRow.className = 'total-row';
        totalRow.style.borderBottom = '1px solid var(--border-color) !important;';
        totalRow.innerHTML = `
            <td colspan="3">${sectionTitle}</td>
            <td style="text-align: end;">-</td>
            <td style="text-align: end;">-</td>
            <td style="text-align: end;">${this.formatNumber(this.sumEvents(events, 'EffTut'))}</td>
            <td style="text-align: end;">${this.formatWhole(this.sumEvents(events, 'EffRub'))}</td>
            <td style="text-align: end;">-</td>
            <td style="text-align: end;">${this.formatNumber(this.sumEvents(events, 'EffCurrYear'))}</td>
            <td style="text-align: end;">-</td>
            <td style="text-align: end;">${this.formatWhole(this.sumEvents(events, 'ObchVolumeFin'))}</td>
            <td style="text-align: end;">${this.formatWhole(this.sumEvents(events, 'VolumeFinCurrentYear'))}</td>
            <td style="text-align: end;">${this.formatWhole(this.sumEvents(events, 'BudgetState'))}</td>
            <td style="text-align: end;">${this.formatWhole(this.sumEvents(events, 'BudgetRep'))}</td>
            <td style="text-align: end;">${this.formatWhole(this.sumEvents(events, 'BudgetLoc'))}</td>
            <td style="text-align: end;">${this.formatWhole(this.sumEvents(events, 'BudgetOther'))}</td>
            <td style="text-align: end;">${this.formatWhole(this.sumEvents(events, 'MoneyOwn'))}</td>
            <td style="text-align: end;">${this.formatWhole(this.sumEvents(events, 'MoneyLoan'))}</td>
            <td style="text-align: end;">${this.formatWhole(this.sumEvents(events, 'MoneyOther'))}</td>
            <td></td>
        `;
        tbody.appendChild(totalRow);
    }

    sumEvents(events, field) {
        return events.reduce((sum, event) => sum + (parseFloat(event[field]) || 0), 0);
    }

    updateTotalMetrics(otherContent = document.getElementById('other-content')) {
        if (!otherContent) return;
        
        otherContent.innerHTML = '';
        
        const allEvents = [...(this.originalEvents || []), ...(this.eventsWithChanges || [])];
        const partNumber = this.getPartNumber();
        
        const totalRow = document.createElement('tr');
        totalRow.className = 'total-row';

        const borderStyle = 'border-top: 1px solid #f1f5f9;';
        const endAlign = 'text-align: end;';

        const cells = [
            { text: `Всего по части ${partNumber}, в том числе:`, colSpan: 3 },
            { text: '-' },
            { text: '-' },
            { text: this.formatNumber(this.sumEvents(allEvents, 'EffTut')) },
            { text: this.formatWhole(this.sumEvents(allEvents, 'EffRub')) },
            { text: '-' },
            { text: this.formatNumber(this.sumEvents(allEvents, 'EffCurrYear')) },
            { text: '-' },
            { text: this.formatWhole(this.sumEvents(allEvents, 'ObchVolumeFin')) },
            { text: this.formatWhole(this.sumEvents(allEvents, 'VolumeFinCurrentYear')) },
            { text: this.formatWhole(this.sumEvents(allEvents, 'BudgetState')) },
            { text: this.formatWhole(this.sumEvents(allEvents, 'BudgetRep')) },
            { text: this.formatWhole(this.sumEvents(allEvents, 'BudgetLoc')) },
            { text: this.formatWhole(this.sumEvents(allEvents, 'BudgetOther')) },
            { text: this.formatWhole(this.sumEvents(allEvents, 'MoneyOwn')) },
            { text: this.formatWhole(this.sumEvents(allEvents, 'MoneyLoan')) },
            { text: this.formatWhole(this.sumEvents(allEvents, 'MoneyOther')) },
            { text: '' }
        ];

        totalRow.innerHTML = cells.map((cell, index) => {
            const styles = `${borderStyle} ${endAlign}`;
            const colspan = cell.colSpan ? ` colspan="${cell.colSpan}"` : '';
            const isFirst = index === 0;
            const align = isFirst ? '' : endAlign;
            return `<td${colspan} style="${borderStyle} ${align}">${cell.text}</td>`;
        }).join('');

        otherContent.appendChild(totalRow);
        
        const periods = [
            { code: '0001', name: 'Январь-Март' },
            { code: '0002', name: 'Январь-Июнь' },
            { code: '0003', name: 'Январь-Сентябрь' },
            { code: '0004', name: 'Январь-Декабрь' }
        ];
        
        periods.forEach(period => {
            const periodData = this.periodMetrics && this.periodMetrics[period.code];
            const eventId = periodData ? periodData.id : null;
            const effValue = periodData ? periodData.eff_curr_year : 0;

            const row = document.createElement('tr');
            row.className = 'menu-row';
            if (eventId) {
                row.setAttribute('data-id', eventId);
            }
            row.setAttribute('data-period-code', period.code);
            row.setAttribute('data-period-name', period.name);
            const isAuto = period.code === '0004';
            const canEditPeriod = this.canEdit && eventId && !isAuto;
            const periodTitle = canEditPeriod ? 'Чтобы изменить, щёлкните дважды'
                : this.canEdit && isAuto ? 'Считается автоматически: сумма графы 9 по мероприятиям' : '';
            row.innerHTML = `
                <td colspan="8">${period.name}</td>
                <td style="text-align: end;" class="period-eff-value${canEditPeriod ? ' cell-editable' : ''}" data-field="EffCurrYear" title="${periodTitle}">${this.formatNumber(effValue)}</td>
                <td colspan="11"></td>
            `;
            
            otherContent.appendChild(row);
        });
    }

    initTableContextMenu() {
        const eventTable = document.getElementById('eventTable');
        
        if (eventTable && typeof TableContextMenu !== 'undefined') {
            window.eventTableMenu?.destroy();

            window.eventTableMenu = new TableContextMenu('eventTable', 'MenuMainTable', {
                contextEditButtonId: 'contextEditButton',
                contextDeleteButtonId: 'contextDeleteButton',
                tableEditButtonId: 'tableEditButton',
                tableDeleteButtonId: 'tableDeleteButton',
                removeCallback: (rowId) => this.deleteEventAjax(rowId),
                removeUrlTemplate: '/plans/plan/delete-eventes/{id}',
                immutableCodes: [],
                immutableEditCodes: ['0004'],
                immutableDeleteCodes: ['0001', '0002', '0003', '0004'],
                codeColumnIndex: 11,
                hideCodeColumn: true,
                additionalContainers: ['other-content']
            });
        }
    }

    // Добавление/редактирование/удаление мероприятия раньше были обычными
    // POST-формами с редиректом на ту же страницу — из-за этого после
    // сохранения строки в конце длинной таблицы страница перезагружалась
    // целиком и прокрутка сбрасывалась в начало (см. тот же фикс для
    // показателей в indicator-calc.js). Теперь эти действия шлются через
    // fetch, а обновляется только сама таблица (см. refreshTable).
    initAjaxForms() {
        const addForm = document.getElementById('addEventForm');
        if (addForm) {
            addForm.addEventListener('submit', (e) => {
                e.preventDefault();
                this.submitEventForm(addForm, 'AddEventModal');
            });
        }

        const editForm = document.getElementById('editEventeForm');
        if (editForm) {
            editForm.addEventListener('submit', (e) => {
                e.preventDefault();

                // При редактировании периодной (квартальной) строки значение
                // берётся из отдельного поля-инпута и переносится в скрытое
                // поле формы перед отправкой.
                const editType = document.getElementById('edit-event-type')?.value;
                if (editType === 'period') {
                    const effCurrYearInput = document.getElementById('period-EffCurrYear-edit');
                    const hiddenEffCurrYear = document.getElementById('change-EffCurrYear-edit-model');
                    if (effCurrYearInput && hiddenEffCurrYear) {
                        hiddenEffCurrYear.value = effCurrYearInput.value.replace(/\s/g, '').replace(',', '.');
                    }
                }

                this.submitEventForm(editForm, 'EditEventModal');
            });
        }
    }

    initUsdCalendar(input, formatDate, loadRate) {
        const toggle = document.getElementById('usd-date-toggle');
        const calendar = document.getElementById('usd-calendar');
        const nav = calendar.querySelector('.usd-calendar-nav');
        const [prev, month, year, next] = nav.querySelectorAll('button');
        const options = document.getElementById('usd-calendar-options');
        const days = calendar.querySelector('.usd-calendar-days');
        const label = toggle.querySelector('span');
        label.textContent = formatDate(input.value);

        // Даты банка — календарные дни без сдвига на часовой пояс браузера.
        const min = Date.parse(input.min);
        const max = Date.parse(input.max);
        const clamp = time => Math.max(min, Math.min(time, max));
        const iso = time => new Date(time).toISOString().slice(0, 10);
        const fullDate = new Intl.DateTimeFormat('ru', { dateStyle: 'full', timeZone: 'UTC' });
        const firstYear = new Date(min).getUTCFullYear();
        const lastYear = new Date(max).getUTCFullYear();
        const years = Array.from({ length: lastYear - firstYear + 1 }, (_, i) => lastYear - i);
        const months = Array.from({ length: 12 }, (_, m) => {
            const name = new Date(2000, m, 1).toLocaleString('ru', { month: 'long' });
            return name[0].toUpperCase() + name.slice(1);
        });

        const render = time => {
            const date = new Date(clamp(time));
            const y = date.getUTCFullYear();
            const m = date.getUTCMonth();
            year.value = y;
            month.value = m;
            document.getElementById('usd-calendar-year-value').textContent = y;
            document.getElementById('usd-calendar-month-value').textContent = months[m];
            prev.disabled = Date.UTC(y, m, 1) <= min;
            next.disabled = Date.UTC(y, m + 1, 1) > max;
            days.replaceChildren();
            const count = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
            for (let d = 1; d <= count; d++) {
                const stamp = Date.UTC(y, m, d);
                const day = document.createElement('button');
                day.type = 'button';
                day.textContent = d;
                day.dataset.date = iso(stamp);
                day.disabled = stamp < min || stamp > max;
                day.tabIndex = d === date.getUTCDate() ? 0 : -1;
                day.setAttribute('aria-label', fullDate.format(stamp));
                day.setAttribute('aria-pressed', String(day.dataset.date === input.value));
                if (stamp === max) day.setAttribute('aria-current', 'date');
                if (d === 1) day.style.gridColumnStart = new Date(stamp).getUTCDay() || 7;
                days.append(day);
            }
        };
        const changeMonth = offset => render(Date.UTC(+year.value, +month.value + offset, 1));
        prev.onclick = () => changeMonth(-1);
        next.onclick = () => changeMonth(1);
        let picker = null;
        const closeOptions = () => {
            if (!picker) return;
            picker.setAttribute('aria-expanded', 'false');
            options.hidden = true;
            picker = null;
        };
        const openOptions = button => {
            const wasOpen = picker === button;
            closeOptions();
            if (wasOpen) return;
            picker = button;
            picker.setAttribute('aria-expanded', 'true');
            options.setAttribute('aria-labelledby', picker.id + '-label');
            options.replaceChildren();
            const values = picker === month ? months : years;
            values.forEach((text, i) => {
                const item = document.createElement('button');
                item.type = 'button';
                item.setAttribute('role', 'option');
                item.textContent = text;
                item.value = picker === month ? i : text;
                item.tabIndex = -1;
                item.setAttribute('aria-selected', String(item.value === picker.value));
                if (picker === month) {
                    item.disabled = Date.UTC(+year.value, i + 1, 0) < min || Date.UTC(+year.value, i, 1) > max;
                }
                options.append(item);
            });
            options.hidden = false;
            const selected = options.querySelector('[aria-selected="true"]');
            selected.focus({ preventScroll: true });
            options.scrollTop = selected.offsetTop - (options.clientHeight - selected.offsetHeight) / 2;
        };
        for (const button of [month, year]) {
            button.onclick = () => openOptions(button);
            button.onkeydown = event => {
                if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
                event.preventDefault();
                openOptions(button);
            };
        }
        options.onclick = event => {
            if (!picker || event.target === options) return;
            picker.value = event.target.value;
            changeMonth(0);
            picker.focus();
            closeOptions();
        };
        options.onkeydown = event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                picker.focus();
                closeOptions();
                return;
            }
            const items = [...options.querySelectorAll('button:enabled')];
            const index = items.indexOf(event.target);
            const target = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: items.length - 1 }[event.key];
            if (target === undefined) return;
            event.preventDefault();
            items[target]?.focus();
        };
        const dismissOptions = event => {
            if (!options.contains(event.target) && !event.target.closest('.usd-calendar-picker')) closeOptions();
        };
        calendar.addEventListener('pointerdown', dismissOptions);
        calendar.addEventListener('focusin', dismissOptions);
        const choose = value => {
            calendar.hidePopover();
            toggle.focus();
            if (value === input.value) return;
            input.value = value;
            label.textContent = formatDate(value);
            loadRate();
        };
        calendar.querySelector('.usd-calendar-today').onclick = () => choose(input.max);
        days.onclick = event => {
            if (event.target.dataset.date) choose(event.target.dataset.date);
        };
        const focusDay = () => days.querySelector('[tabindex="0"]').focus({ preventScroll: true });
        days.onkeydown = event => {
            const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
            if (!step) return;
            event.preventDefault();
            render(Date.parse(event.target.dataset.date) + step * 86400000);
            focusDay();
        };
        // В верхнем слое календарь не обрезается краями модального окна.
        calendar.addEventListener('beforetoggle', event => {
            closeOptions();
            if (event.newState === 'open') {
                calendar.style.visibility = 'hidden';
                render(input.valueAsNumber || max);
            }
        });
        calendar.addEventListener('toggle', event => {
            if (event.newState !== 'open') return;
            const rect = toggle.getBoundingClientRect();
            const limit = (pos, space) => Math.max(8, Math.min(pos, space - 8));
            calendar.style.left = limit(rect.left, innerWidth - calendar.offsetWidth) + 'px';
            const space = innerHeight - calendar.offsetHeight;
            const top = rect.bottom + 6 <= space - 8 ? rect.bottom + 6
                : rect.top >= calendar.offsetHeight + 14 ? rect.top - calendar.offsetHeight - 6
                : space / 2;
            calendar.style.top = limit(top, space) + 'px';
            calendar.style.visibility = 'visible';
            focusDay();
        });
        window.addEventListener('resize', () => calendar.hidePopover());
        return () => calendar.hidePopover();
    }

    // Окно «Курс доллара»: официальный курс на выбранную дату или введённый
    // вручную, после сохранения сервер пересчитывает мероприятия плана.
    initUsdRateModal() {
        const button = document.getElementById('usdRateButton');
        const modal = document.getElementById('usdRateModal');
        if (!button || !modal) return;

        const form = document.getElementById('usdRateForm');
        const input = document.getElementById('usd-rate-input');
        const dateInput = document.getElementById('usd-rate-date');
        const manualButton = document.getElementById('usdRateManual');
        const byDateButton = document.getElementById('usdRateByDate');
        const autoPane = document.getElementById('usdRateAutoPane');
        const autoValue = document.getElementById('usd-rate-auto-value');
        const autoNote = document.getElementById('usd-rate-auto-note');
        const recalc = document.getElementById('usdRecalc');
        const recalcTitle = document.getElementById('usd-recalc-title');
        const submitButton = form.querySelector('button[type="submit"]');
        const errorBox = document.getElementById('usd-rate-error');
        const shown = document.getElementById('plan-usd-rate');
        const shownDate = document.getElementById('plan-usd-rate-date');
        const format = (rate) => Number(rate).toFixed(4).replace('.', ',');
        const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const showError = (text) => {
            errorBox.textContent = text || '';
            errorBox.style.display = text ? 'block' : 'none';
        };

        const formatDate = (iso) => iso.split('-').reverse().join('.');

        let loadedDate = null;
        let isByDate = true;
        let isSaving = false;
        const updateSubmit = () => {
            submitButton.disabled = isSaving || (isByDate && loadedDate !== dateInput.value);
        };
        const failRate = (text, canRetry) => {
            autoNote.textContent = text;
            autoPane.dataset.state = canRetry ? 'failed' : 'invalid';
        };

        const loadRate = async () => {
            const day = dateInput.value;
            loadedDate = null;
            updateSubmit();
            if (!day || !dateInput.validity.valid) {
                failRate(`Выберите дату с ${formatDate(dateInput.min)} по ${formatDate(dateInput.max)}`, false);
                return;
            }
            autoPane.dataset.state = 'loading';
            autoNote.textContent = 'Узнаём курс в банке';
            let data = null;
            try {
                // Пауза — чтобы при быстром ответе монета не мелькала.
                [data] = await Promise.all([
                    fetch(`/api/usd-rate?date=${day}`).then((response) => response.json()),
                    pause(700),
                ]);
            } catch (e) {
                data = null;
            }
            // Пока ждали ответ, выбрали другую дату.
            if (dateInput.value !== day) return;
            if (data?.success) {
                loadedDate = day;
                autoValue.textContent = format(data.usd_rate);
                autoNote.textContent = `за 1 $ на ${formatDate(day)}`;
                autoPane.dataset.state = 'ready';
            } else {
                failRate(data?.message || 'Не удалось получить курс. Проверьте соединение и повторите.', true);
            }
            updateSubmit();
        };

        const hideCalendar = this.initUsdCalendar(dateInput, formatDate, loadRate);
        const setMode = (byDate) => {
            hideCalendar();
            isByDate = byDate;
            form.classList.toggle('is-manual', !byDate);
            manualButton.setAttribute('aria-pressed', String(!byDate));
            byDateButton.setAttribute('aria-pressed', String(byDate));
            showError('');
            updateSubmit();
            if (byDate && loadedDate !== dateInput.value) loadRate();
            if (!byDate) input.focus();
        };

        // Окно мероприятия, из которого открыли курс: на это время оно
        // скрывается, а потом возвращается с теми же введёнными данными.
        let returnTo = null;
        const open = (from) => {
            if (isSaving) return;
            returnTo = from;
            returnTo?.classList.remove('active');
            modal.classList.add('active');
            input.value = /\d/.test(shown.textContent) ? shown.textContent.trim() : '';
            setMode(true);
        };
        const close = () => {
            hideCalendar();
            modal.classList.remove('active');
            returnTo?.classList.add('active');
            returnTo = null;
        };
        button.addEventListener('click', () => open(null));
        document.querySelectorAll('.currency-edit').forEach((item) => {
            item.disabled = false;
            item.addEventListener('click', () => open(item.closest('.modal')));
        });
        modal.querySelector('.close').addEventListener('click', close);
        manualButton.addEventListener('click', () => setMode(false));
        byDateButton.addEventListener('click', () => setMode(true));
        document.getElementById('usdRateRetry').addEventListener('click', loadRate);
        input.addEventListener('input', () => showError(''));

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (submitButton.disabled) return;
            showError('');
            isSaving = true;
            updateSubmit();
            recalcTitle.textContent = 'Пересчитываем план';
            recalc.classList.add('is-active');
            try {
                const formData = new FormData(form);
                formData.delete(isByDate ? 'usd_rate' : 'rate_date');
                // Ошибку показываем сразу, успех — когда анимация успела
                // сыграть и таблица уже обновлена.
                const minimum = pause(1400);
                const data = await postAjax(form.action, formData);
                if (!data.success) {
                    if (isByDate) {
                        failRate(data.message, true);
                    } else {
                        showError(data.message);
                    }
                    return;
                }
                shown.textContent = format(data.usd_rate);
                shownDate.textContent = data.rate_date ? ` на ${data.rate_date}` : '';
                // Окна мероприятий считают по курсу, загруженному раньше.
                await Promise.all([
                    window.eventModalManager?.fetchPlanRates(),
                    window.editEventManager?.applyNewRate(),
                ]);
                if (document.getElementById('eventTable')) {
                    await this.withScrollPreserved(() => this.refreshTable());
                }
                await minimum;
                recalcTitle.textContent = 'План пересчитан';
                recalc.classList.add('is-done');
                await pause(900);
                close();
                this.notify(data.message, true);
                await pause(300);
            } finally {
                recalc.classList.remove('is-active', 'is-done');
                isSaving = false;
                updateSubmit();
            }
        });
    }

    async submitEventForm(form, modalId) {
        if (form.dataset.saving) return;
        form.dataset.saving = '1';
        await this.withScrollPreserved(async () => {
            // Кнопок отправки в форме несколько — нужна та, что на экране.
            const submitBtn = Array.from(form.querySelectorAll('button[type="submit"]')).find((button) => button.offsetParent);
            const wasDisabled = submitBtn ? submitBtn.disabled : null;
            const submitBtnText = submitBtn?.querySelector('.btn-text');
            const originalBtnText = submitBtnText?.textContent;
            if (submitBtn) submitBtn.disabled = true;

            try {
                const data = await postAjax(form.action, new FormData(form), {
                    onProgress: (percent) => {
                        if (submitBtnText) {
                            submitBtnText.textContent = percent < 100
                                ? `Загрузка... ${percent}%`
                                : 'Сохранение...';
                        }
                    },
                });

                this.notify(data.message, data.success);

                if (data.success) {
                    const modal = document.getElementById(modalId);
                    if (modal) modal.classList.remove('active');
                    // Раньше страница целиком перезагружалась после отправки,
                    // из-за чего модалка сама "сбрасывалась" на первый шаг.
                    // Теперь модалка не пересоздаётся — сбрасываем шаги
                    // мастера вручную, иначе при повторном открытии он
                    // окажется там же, где был при закрытии (а у EditEventModal
                    // счётчик шага внутри EventModal вообще не совпадёт с тем,
                    // что показывает showEventStep(), и "Далее" перестанет
                    // работать).
                    if (modalId === 'AddEventModal') {
                        form.reset();
                        window.addEventModalWizard?.resetForm();
                    } else if (modalId === 'EditEventModal') {
                        window.editEventModalWizard?.resetForm();
                    }

                    if (!document.getElementById('eventTable')) {
                        // Самое первое мероприятие плана этого типа — на
                        // странице ещё нет самой таблицы (она рендерится
                        // только когда есть хотя бы одно мероприятие), её
                        // некуда AJAX-обновлять. Перезагружаем страницу —
                        // сервер отрисует уже появившуюся таблицу.
                        window.location.reload();
                        return;
                    }
                    await this.refreshTable();
                }
            } catch (e) {
                // Ответ сервера postAjax разбирает сам — сюда попадает только
                // сбой при обновлении страницы после него.
                console.error('[PlanEvents] submit error', e);
                this.notify('Не удалось обновить таблицу. Обновите страницу и проверьте, сохранилось ли мероприятие.', false);
            } finally {
                delete form.dataset.saving;
                if (submitBtn) submitBtn.disabled = wasDisabled;
                if (submitBtnText && originalBtnText !== undefined) submitBtnText.textContent = originalBtnText;
            }
        });
    }

    async deleteEventAjax(id) {
        await this.withScrollPreserved(async () => {
            const data = await postAjax(`/plans/plan/delete-eventes/${id}`, new FormData());
            this.notify(data.message, data.success);
            if (data.success) await this.refreshTable();
        });
    }

    async withScrollPreserved(fn) {
        const scrollY = window.scrollY;
        let active = true;

        const onScroll = () => {
            if (active && window.scrollY !== scrollY) {
                window.scrollTo(0, scrollY);
            }
        };
        window.addEventListener('scroll', onScroll);

        try {
            return await fn();
        } finally {
            if (window.scrollY !== scrollY) window.scrollTo(0, scrollY);
            setTimeout(() => {
                active = false;
                window.removeEventListener('scroll', onScroll);
            }, 1500);
        }
    }

    notify(message, success) {
        if (typeof messageFlash !== 'undefined' && message) {
            messageFlash.addMessage(message, success ? 'success' : 'error');
        } else if (message && !success) {
            alert(message);
        }
    }

    // Общее место обновления таблицы после add/edit/delete: перерисовывает
    // только тело таблицы (loadEvents), затем заново навешивает контекстное
    // меню — оно завязано на конкретные DOM-узлы строк, которые
    // renderOriginalEvents/renderEventsWithChanges каждый раз создают заново.
    async refreshTable() {
        await this.loadEvents();
        this.initTableContextMenu();
    }

    initCollapseSections() {
        if (typeof TableCollapseManager !== 'undefined') {
            TableCollapseManager.init();
        }
    }

    initColumnResize() {
        const table = document.querySelector('.main-table');
        if (!table) return;
        
        const thElements = table.querySelectorAll('th.resizable');
        let isResizing = false;
        let startX = 0;
        let startWidth = 0;
        let currentTh = null;

        thElements.forEach(th => {
            const resizer = th.querySelector('.resizer');
            if (resizer) {
                resizer.addEventListener('mousedown', function(e) {
                    isResizing = true;
                    startX = e.clientX;
                    startWidth = th.offsetWidth;
                    currentTh = th;
                    document.body.style.cursor = 'col-resize';
                    e.preventDefault();
                });
            }
        });

        document.addEventListener('mousemove', function(e) {
            if (isResizing && currentTh) {
                const newWidth = startWidth + (e.clientX - startX);
                currentTh.style.width = newWidth + 'px';
                currentTh.style.minWidth = newWidth + 'px';
            }
        });

        document.addEventListener('mouseup', function() {
            if (isResizing) {
                isResizing = false;
                document.body.style.cursor = '';
                currentTh = null;
            }
        });
    }

    formatNumber(value) {
        if (value === null || value === undefined || value === '') {
            return '0,00';
        }
        
        let strValue = String(value).trim().replace(/\s/g, '');
        
        if (strValue === '') {
            return '0,00';
        }
        
        strValue = strValue.replace(',', '.');
        
        const num = parseFloat(strValue);
        
        if (isNaN(num) || !isFinite(num)) {
            return '0,00';
        }
        
        return groupDigits(num.toFixed(2).replace('.', ','));
    }

    // Рубли, объём и срок окупаемости — без добавления знаков после запятой.
    formatWhole(value) {
        return groupDigits(String(value || 0).replace('.', ','));
    }

    escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        // innerHTML экранирует <, > и & в тексте, но не кавычки — а
        // результат этой функции местами подставляется и внутрь HTML-
        // атрибутов (например data-teo-name="${name}"), где значение может
        // быть неконтролируемым вводом пользователя (оригинальное имя
        // загруженного файла) — без этого кавычка в имени файла сломала бы
        // атрибут и позволила бы внедрить произвольный HTML/JS.
        return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    showError(message) {
        const container = document.querySelector('.table-container');
        if (container) {
            container.innerHTML = `<div class="error-message" style="text-align: center; padding: 40px; color: red;">${message}</div>`;
        }
    }
}

// Правка одной ячейки таблицы мероприятий двойным щелчком. Какие поля закрыты
// и почему, решает сервер (event_locked_fields), он же проверяет значение.
class EventCellEditor {
    // Знаков после запятой в числовых графах.
    static DECIMALS = { EffTut: 2, EffCurrYear: 2, Payback: 1 };
    static QUARTERS = ['1', '2', '3', '4', '1-2', '1-3', '1-4', '2-3', '2-4', '3-4'];

    constructor(plan, table) {
        this.plan = plan;
        this.active = null;

        table.addEventListener('dblclick', (e) => {
            // Пальцем в ячейку не попасть — на телефоне правка через окно.
            if (!window.matchMedia('(hover: hover)').matches) return;
            const td = e.target.closest('td[data-field]');
            if (!td || td.contains(this.active?.editor)) return;
            this.open(td, e);
        });
    }

    async open(td, event = null) {
        if (this.active && !await this.commit()) return;
        if (!td.isConnected || !this.plan.canEdit) return;
        const tr = td.parentElement;
        if (!td.classList.contains('cell-editable')) {
            const reason = td.title;
            if (reason && typeof messageFlash !== 'undefined') messageFlash.addMessage(reason, 'info');
            return;
        }
        window.getSelection()?.removeAllRanges();
        if (event && !tr.classList.contains('active-row')) window.eventTableMenu?.onRowLeftClick(event, tr);

        const field = td.dataset.field;
        if (field === 'id_direction') {
            this.openDirections(td, tr);
            return;
        }
        const editor = document.createElement('div');
        editor.className = 'cell-editor';
        // Щелчки внутри поля не должны выделять строку и открывать её меню.
        ['click', 'dblclick', 'contextmenu'].forEach((type) => editor.addEventListener(type, (e) => e.stopPropagation()));
        const cell = this.active = { td, tr, field, editor, initial: this.currentValue(tr, field) };
        cell.value = cell.initial;

        if (field === 'ExpectedQuarter') this.buildQuarter(cell);
        else this.buildInput(cell);

        cell.error = document.createElement('div');
        cell.error.className = 'cell-editor-error';
        cell.error.setAttribute('role', 'alert');
        cell.error.hidden = true;
        editor.append(cell.error);
        editor.addEventListener('keydown', (e) => this.onKey(e, cell));

        // Число в поле стоит там же, где стояло в ячейке.
        editor.firstElementChild.style.padding = getComputedStyle(td).padding;
        td.classList.add('is-editing');
        td.append(editor);
        cell.resize?.();
        cell.control.focus({ preventScroll: true });
        td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    // Графа 2: код выбирают из списка направлений, он сохраняется сразу.
    openDirections(td, tr) {
        new DirectionPicker(td, this.rowData(tr)?.id_direction, async ({ id }) => {
            const formData = new FormData();
            formData.append('event_type', this.plan.eventType);
            formData.append('edit_type', 'cell');
            formData.append('field', 'id_direction');
            formData.append('value', id);
            const data = await postAjax(`/plans/plan/edit-event/${tr.dataset.id}`, formData);
            if (this.plan.destroyed) return;
            if (data.success) this.afterSave(td, tr, data);
            else this.plan.notify((data.message || 'Не удалось сохранить').replace('Мероприятие не сохранено. ', ''), false);
        });
    }

    afterSave(td, tr, data) {
        this.plan.flashCell(td);
        if (data.notice) this.plan.notify(data.notice, true);
        this.plan.patchTable();
        // Окно правки заполнено при выделении строки — в нём старое значение.
        if (tr.classList.contains('active-row')) (tr.dataset.periodCode ? Edit_Period_modal : Edit_Evente_modal)();
    }

    rowData(tr) {
        return [...this.plan.originalEvents, ...this.plan.eventsWithChanges].find((row) => String(row.id) === tr.dataset.id);
    }

    currentValue(tr, field) {
        const code = tr.dataset.periodCode;
        const value = code ? this.plan.periodMetrics[code]?.eff_curr_year : this.rowData(tr)?.[field];
        if (field === 'name' || field === 'ExpectedQuarter') return value || '';
        return groupDigits(Number(value || 0).toFixed(EventCellEditor.DECIMALS[field] || 0).replace('.', ','));
    }

    label(cell) {
        return `${cell.tr.dataset.periodName || this.rowData(cell.tr)?.name || ''}, графа ${this.column(cell)}`;
    }

    column(cell) {
        return cell.tr.dataset.periodCode ? 9 : cell.td.cellIndex + 1;
    }

    buildInput(cell) {
        const isName = cell.field === 'name';
        const input = document.createElement(isName ? 'textarea' : 'input');
        input.className = 'cell-editor-input';
        input.value = cell.initial;
        input.autocomplete = 'off';
        input.setAttribute('aria-label', this.label(cell));
        cell.control = input;
        cell.editor.append(input);

        if (isName) {
            input.rows = 1;
            input.maxLength = 4000;
            cell.resize = () => {
                input.style.height = 'auto';
                input.style.height = `${Math.max(input.scrollHeight, cell.td.clientHeight)}px`;
            };
            input.addEventListener('input', () => cell.resize());
        } else {
            const settings = { allowNegative: false, decimalPlaces: EventCellEditor.DECIMALS[cell.field] || 0, defaultValue: '0' };
            input.inputMode = settings.decimalPlaces ? 'decimal' : 'numeric';
            input.addEventListener('input', (e) => NumericInputHandler.handleInput(e, settings));
            input.addEventListener('focus', (e) => NumericInputHandler.handleFocus(e, settings));
        }
        input.addEventListener('input', () => {
            cell.value = isName ? input.value.replace(/\s*\n\s*/g, ' ') : input.value;
            this.showError(cell, '');
        });
        input.addEventListener('blur', () => {
            // Ушли в другое окно или вкладку — это не щелчок мимо.
            if (this.active !== cell || document.activeElement === input) return;
            // То же неверное значение второй раз не отправляем.
            if (cell.failed !== undefined && cell.failed === cell.value) return;
            this.commit({ refocus: false });
        });
    }

    buildQuarter(cell) {
        const isSingle = Number(this.rowData(cell.tr)?.Volume) === 1;
        const box = document.createElement('div');
        box.className = 'cell-editor-input cell-editor-quarter';
        box.textContent = cell.initial;
        const popup = document.createElement('div');
        popup.className = 'quarter-popup show';
        popup.setAttribute('role', 'listbox');
        popup.setAttribute('aria-label', this.label(cell));
        const grid = document.createElement('div');
        grid.className = 'quarter-grid';
        EventCellEditor.QUARTERS.forEach((value) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'quarter-btn';
            button.textContent = value;
            button.setAttribute('role', 'option');
            button.setAttribute('aria-selected', String(value === cell.initial));
            button.classList.toggle('selected', value === cell.initial);
            // При объёме внедрения 1 срок — один квартал, не диапазон.
            if (isSingle && value.includes('-')) {
                button.disabled = true;
                button.classList.add('quarter-btn-disabled');
            }
            button.addEventListener('click', () => {
                cell.value = value;
                box.textContent = value;
                this.commit();
            });
            grid.append(button);
        });
        popup.append(grid);
        cell.editor.append(box, popup);
        cell.control = grid.querySelector('.selected:not(:disabled)') || grid.querySelector('button:not(:disabled)');
        // Ничего не выбрали и ушли — оставляем как было.
        cell.editor.addEventListener('focusout', () => setTimeout(() => {
            if (this.active === cell && !cell.saving && document.hasFocus() && !cell.editor.contains(document.activeElement)) this.close(cell);
        }));
    }

    async onKey(e, cell) {
        if (e.isComposing) return;
        const isQuarter = cell.field === 'ExpectedQuarter';
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            if (!cell.saving) this.close(cell);
        } else if (e.key === 'Enter' && !isQuarter) {
            e.preventDefault();
            this.commit();
        } else if (e.key === 'Tab') {
            e.preventDefault();
            const cells = [...cell.tr.querySelectorAll('td.cell-editable')];
            const next = cells[cells.indexOf(cell.td) + (e.shiftKey ? -1 : 1)];
            if (await this.commit() && next && !this.active) this.open(next);
        } else if (isQuarter) {
            const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 }[e.key];
            if (!step) return;
            e.preventDefault();
            const buttons = [...cell.editor.querySelectorAll('.quarter-btn:not(:disabled)')];
            buttons[buttons.indexOf(document.activeElement) + step]?.focus();
        }
    }

    // Сохраняет открытую ячейку. false — значение не принято, поле осталось открытым.
    commit({ refocus = true } = {}) {
        const cell = this.active;
        if (!cell) return Promise.resolve(true);
        cell.saving = cell.saving || this.save(cell, refocus).finally(() => { cell.saving = null; });
        return cell.saving;
    }

    async save(cell, refocus) {
        const { tr, field, editor } = cell;
        const isText = field === 'name' || field === 'ExpectedQuarter';
        const plain = (value) => (isText ? value.trim() : value.replace(/\s/g, '').replace(',', '.'));
        let value = plain(cell.value);
        const initial = plain(cell.initial);
        if (isText ? value === initial : Number(value || 0) === Number(initial)) {
            this.close(cell);
            return true;
        }
        if (field === 'name') value = value.charAt(0).toUpperCase() + value.slice(1);

        const formData = new FormData();
        formData.append('event_type', this.plan.eventType);
        if (tr.dataset.periodCode) {
            formData.append('edit_type', 'period');
            formData.append('EffCurrYear', value || '0');
        } else {
            formData.append('edit_type', 'cell');
            formData.append('field', field);
            formData.append('value', value);
        }
        editor.classList.add('is-saving');
        cell.control.readOnly = true;
        const data = await postAjax(`/plans/plan/edit-event/${tr.dataset.id}`, formData);
        editor.classList.remove('is-saving');
        cell.control.readOnly = false;
        if (this.plan.destroyed) return false;

        if (!data.success) {
            cell.failed = cell.value;
            this.showError(cell, (data.message || 'Не удалось сохранить').replace('Мероприятие не сохранено. ', ''));
            if (refocus) cell.control.focus({ preventScroll: true });
            return false;
        }

        // До ответа с пересчётом показываем то, что ввели.
        if (isText) cell.td.textContent = value;
        else {
            const number = Number(value || 0);
            cell.td.textContent = EventCellEditor.DECIMALS[field] === 2 ? this.plan.formatNumber(number) : this.plan.formatWhole(number);
        }
        this.close(cell);
        this.afterSave(cell.td, tr, data);
        return true;
    }

    showError(cell, text) {
        cell.error.textContent = text;
        cell.error.hidden = !text;
        cell.editor.classList.toggle('is-invalid', Boolean(text));
    }

    close(cell) {
        if (this.active === cell) this.active = null;
        cell.td.classList.remove('is-editing');
        cell.editor.remove();
    }
}

// Список кодов направлений (графа 2), на странице он один: #directionPicker.
// Открывается под полем окна мероприятия или под ячейкой таблицы.
class DirectionPicker {
    // Ширина, при которой наименование направления читается в две-три строки.
    static WIDTH = 640;

    static find(id) {
        const option = document.querySelector(`#directionPicker [data-id="${id}"]`);
        return option && DirectionPicker.data(option);
    }

    static data({ dataset }) {
        return { id: dataset.id, code: dataset.code, name: dataset.name, isDouble: dataset.double === 'true' };
    }

    constructor(anchor, selectedId, onSelect) {
        DirectionPicker.current?.close();
        DirectionPicker.current = this;
        this.anchor = anchor;
        this.onSelect = onSelect;
        this.panel = document.getElementById('directionPicker');
        this.home = this.panel.parentElement;
        this.search = this.panel.querySelector('input');
        this.empty = this.panel.querySelector('.direction-picker-empty');
        this.options = [...this.panel.querySelectorAll('.direction-option')];
        this.options.forEach((option) => option.setAttribute('aria-selected', String(option.dataset.id === String(selectedId))));

        // Поверх окон и вне таблицы: её прокрутка список не обрежет.
        document.body.append(this.panel);
        this.panel.hidden = false;
        this.showState(true);
        this.search.value = '';
        this.filter();
        this.place();
        this.activate(this.options.find((option) => option.getAttribute('aria-selected') === 'true') || this.options[0], 'center');

        const { signal } = this.listeners = new AbortController();
        const isMouse = window.matchMedia('(hover: hover)').matches;
        const inside = (target) => target instanceof Node && this.panel.contains(target);
        const isOutside = (target) => !inside(target) && !this.anchor.contains(target);
        this.search.addEventListener('input', () => {
            this.filter();
            this.place();
        }, { signal });
        this.panel.addEventListener('keydown', (e) => this.onKey(e), { signal });
        this.panel.addEventListener('click', (e) => {
            const option = e.target.closest('.direction-option');
            if (option) this.choose(option);
        }, { signal });
        this.panel.addEventListener('focusout', (e) => {
            if (e.relatedTarget && isOutside(e.relatedTarget)) this.close();
        }, { signal });
        document.addEventListener('pointerdown', (e) => {
            if (isOutside(e.target)) this.close();
        }, { signal, capture: true });
        // Список стоит на месте, а строка из-под него уехала бы. На телефоне
        // прокрутку вызывает и клавиатура — там список держится за поле.
        document.addEventListener('scroll', (e) => {
            if (inside(e.target)) return;
            if (isMouse) this.close();
            else this.place();
        }, { signal, capture: true });
        window.addEventListener('resize', () => this.place(), { signal });
        window.visualViewport?.addEventListener('resize', () => this.place(), { signal });

        if (isMouse) this.search.focus({ preventScroll: true });
    }

    showState(isOpen) {
        this.anchor.classList.toggle('is-picking', isOpen);
        if (this.anchor.hasAttribute('aria-haspopup')) this.anchor.setAttribute('aria-expanded', String(isOpen));
    }

    // Под полем, а если снизу мало места — над ним.
    place() {
        const anchor = this.anchor.getBoundingClientRect();
        const { clientWidth, clientHeight } = document.documentElement;
        const below = (window.visualViewport?.height || clientHeight) - anchor.bottom - 14;
        const above = anchor.top - 14;
        const isAbove = below < 260 && above > below;
        const width = Math.min(Math.max(anchor.width, DirectionPicker.WIDTH), clientWidth - 16);
        Object.assign(this.panel.style, {
            width: `${width}px`,
            left: `${Math.max(8, Math.min(anchor.left, clientWidth - width - 8))}px`,
            top: isAbove ? 'auto' : `${anchor.bottom + 6}px`,
            bottom: isAbove ? `${clientHeight - anchor.top + 6}px` : 'auto',
            maxHeight: `${Math.max(180, Math.min(400, isAbove ? above : below))}px`,
        });
    }

    filter() {
        const query = this.search.value.trim().toLowerCase();
        this.options.forEach((option) => {
            option.hidden = !`${option.dataset.code} ${option.dataset.name}`.toLowerCase().includes(query);
        });
        const first = this.options.find((option) => !option.hidden);
        this.empty.hidden = Boolean(first);
        this.activate(first);
    }

    activate(option, block = 'nearest') {
        this.active?.classList.remove('is-active');
        this.active = option;
        if (!option) {
            this.search.removeAttribute('aria-activedescendant');
            return;
        }
        option.classList.add('is-active');
        option.scrollIntoView({ block });
        this.search.setAttribute('aria-activedescendant', option.id);
    }

    onKey(e) {
        if (e.isComposing) return;
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (step) {
            e.preventDefault();
            const shown = this.options.filter((option) => !option.hidden);
            this.activate(shown[shown.indexOf(this.active) + step] || this.active);
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (this.active) this.choose(this.active);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            this.close();
            this.anchor.focus?.({ preventScroll: true });
        }
    }

    choose(option) {
        const isSame = option.getAttribute('aria-selected') === 'true';
        this.close();
        this.anchor.focus?.({ preventScroll: true });
        if (!isSame) this.onSelect(DirectionPicker.data(option));
    }

    close() {
        this.active?.classList.remove('is-active');
        this.listeners.abort();
        this.panel.hidden = true;
        this.home.append(this.panel);
        this.showState(false);
        if (DirectionPicker.current === this) DirectionPicker.current = null;
    }
}

class EventModal {
    constructor(modalId) {
        this.modal = document.getElementById(modalId);
        if (!this.modal) return;

        this.progressBar = this.modal.querySelector('#modal-progress-bar');

        this.stepEls = Array.from(this.modal.querySelectorAll('[id^="step"]'))
            .filter(el => /^step\d+$/.test(el.id))
            .sort((a, b) => parseInt(a.id.slice(4), 10) - parseInt(b.id.slice(4), 10));

        this.totalSteps = this.stepEls.length || 1;
        this.currentStep = 1;

        this.buttons = {
            step1Next: this.modal.querySelector('#step1-next-btn'),
            step2Back: this.modal.querySelector('#step2-back-btn'),
            step2Next: this.modal.querySelector('#step2-next-btn'),
            step3Back: this.modal.querySelector('#step3-back-btn'),
            step3Next: this.modal.querySelector('#step3-next-btn')
        };

        this.init();
    }

    init() {
        this.buttons.step1Next?.addEventListener('click', () => this.nextStep());
        this.buttons.step2Back?.addEventListener('click', () => this.prevStep());
        this.buttons.step2Next?.addEventListener('click', () => this.nextStep());
        this.buttons.step3Back?.addEventListener('click', () => this.prevStep());
        this.buttons.step3Next?.addEventListener('click', () => this.submitForm());
    }

    activeStepEl() {
        return this.stepEls[this.currentStep - 1];
    }

    updateProgressBar() {
        if (!this.progressBar) return;
        const progress = (this.currentStep / this.totalSteps) * 100;
        this.progressBar.style.width = progress + '%';
    }

    nextStep() {
        if (this.currentStep >= this.totalSteps) return;
        this.activeStepEl().style.display = 'none';
        this.currentStep++;
        this.activeStepEl().style.display = 'block';
        this.updateProgressBar();
    }

    prevStep() {
        if (this.currentStep <= 1) return;
        this.activeStepEl().style.display = 'none';
        this.currentStep--;
        this.activeStepEl().style.display = 'block';
        this.updateProgressBar();
    }

    validateStep1() { return true; }
    validateStep2() { return true; }

    submitForm() {}

    close() {
        this.modal.style.display = 'none';
    }

    resetForm() {
        this.stepEls.forEach((el, i) => el.style.display = i === 0 ? 'block' : 'none');
        this.currentStep = 1;
        this.updateProgressBar();
    }
}

class TableContextMenu {
    constructor(tableId, menuId, options = {}) {
        this.table = document.getElementById(tableId);
        this.menu = document.getElementById(menuId);
        this.selectedRow = null;
        
        this.contextDeleteButton = options.contextDeleteButtonId ? document.getElementById(options.contextDeleteButtonId) : null;
        this.contextEditButton = options.contextEditButtonId ? document.getElementById(options.contextEditButtonId) : null;
        
        this.tableDeleteButton = options.tableDeleteButtonId ? document.getElementById(options.tableDeleteButtonId) : null;
        this.tableEditButton = options.tableEditButtonId ? document.getElementById(options.tableEditButtonId) : null;
        
        this.editCallback = options.editCallback || null;
        this.removeCallback = options.removeCallback || null;
        this.removeUrlTemplate = options.removeUrlTemplate || null;
        
        this.immutableCodes = options.immutableCodes || [];
        this.immutableEditCodes = options.immutableEditCodes || [];
        this.immutableDeleteCodes = options.immutableDeleteCodes || [];
        this.codeColumnIndex = options.codeColumnIndex || 0;
        this.hideCodeColumn = options.hideCodeColumn !== false;
        this.additionalContainers = options.additionalContainers || [];

        if (!this.table) return;

        // Чужой план: меню правки на странице нет или его кнопки выключены.
        // Строки тогда только выделяются — щелчком и стрелками.
        const actions = [this.contextEditButton, this.contextDeleteButton].filter(Boolean);
        this.readOnly = !this.menu || actions.every((button) => button.disabled);
        this.init();
    }

    // Снимает все обработчики. Строки таблицы после сохранения создаются
    // заново, а кнопки над ней остаются: без этого старое меню продолжало
    // бы отвечать на щелчки вместе с новым.
    destroy() {
        this.listeners?.abort();
        this.selectedRow = null;
    }

    init() {
        this.listeners = new AbortController();
        const { signal } = this.listeners;

        if (this.hideCodeColumn) {
            this.hideCodeColumnInTable();
        }

        const selectors = ['tbody.rows tr.menu-row', 'tr.group-header'];
        this.additionalContainers.forEach(containerId => {
            const container = document.getElementById(containerId);
            if (container) {
                selectors.push(`#${containerId} tr.menu-row`);
                if (!container.classList.contains('rows')) {
                    selectors.push(`#${containerId}.rows tr.menu-row`);
                }
                selectors.push(`#${containerId} tr`);
            }
        });
        
        // Одним запросом: строка, подходящая под несколько селекторов,
        // должна получить обработчик один раз.
        this.table.querySelectorAll(selectors.join(', ')).forEach(row => {
            row.addEventListener('contextmenu', (event) => this.onRowRightClick(event, row), { signal });
            row.addEventListener('click', (event) => this.onRowLeftClick(event, row), { signal });
        });

        document.addEventListener('click', (event) => {
            if (this.menu && !this.menu.contains(event.target)) {
                this.hideMenu();
            }
        }, { signal });

        document.addEventListener('keydown', (event) => this.onArrowKey(event), { signal });

        if (this.contextEditButton) {
            this.contextEditButton.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (this.isRowActive() && this.editCallback && !this.isEditDisabled(this.selectedRow)) {
                    this.editCallback(this.selectedRow.dataset.id);
                }
            }, { signal });
        }

        if (this.contextDeleteButton) {
            this.contextDeleteButton.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (this.isRowActive() && !this.isDeleteDisabled(this.selectedRow)) {
                    this.showConfirmModal(this.selectedRow.dataset.id);
                }
            }, { signal });
        }

        if (this.tableEditButton) {
            this.tableEditButton.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (this.isRowActive() && this.editCallback && !this.isEditDisabled(this.selectedRow)) {
                    this.editCallback(this.selectedRow.dataset.id);
                }
            }, { signal });
        }

        if (this.tableDeleteButton) {
            this.tableDeleteButton.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (this.isRowActive() && !this.isDeleteDisabled(this.selectedRow)) {
                    this.showConfirmModal(this.selectedRow.dataset.id);
                }
            }, { signal });
        }

        this.updateButtonsState();
    }

    hideCodeColumnInTable() {
        const headerCells = this.table.querySelectorAll('thead th');
        if (headerCells.length > this.codeColumnIndex) {
            headerCells[this.codeColumnIndex].classList.add('hidden-column');
        }
        
        const rows = this.table.querySelectorAll('tbody tr');
        rows.forEach(row => {
            const cells = row.querySelectorAll('td');
            if (cells.length > this.codeColumnIndex) {
                cells[this.codeColumnIndex].classList.add('hidden-column');
            }
        });
    }

    getRowCode(row) {
        const periodCode = row.getAttribute('data-period-code');
        if (periodCode) {
            return periodCode;
        }
        
        const cells = row.querySelectorAll('td');
        if (cells.length > this.codeColumnIndex) {
            return cells[this.codeColumnIndex].textContent.trim();
        }
        return null;
    }

    isEditDisabled(row) {
        if (!row) return true;
        const rowCode = this.getRowCode(row);
        return this.immutableCodes.includes(rowCode) || this.immutableEditCodes.includes(rowCode);
    }

    isDeleteDisabled(row) {
        if (!row) return true;
        const rowCode = this.getRowCode(row);
        return this.immutableCodes.includes(rowCode) || this.immutableDeleteCodes.includes(rowCode);
    }

    isRowActive() {
        return this.selectedRow && this.selectedRow.classList.contains('active-row');
    }

    updateButtonsState() {
        const isActive = this.isRowActive();
        const isEditDisabled = this.isEditDisabled(this.selectedRow);
        const isDeleteDisabled = this.isDeleteDisabled(this.selectedRow);

        // Кнопки постоянной панели инструментов (Добавить/Редактировать/
        // Удалить над таблицей) — не всплывающее окно, их по-прежнему
        // просто гасим, а не убираем из разметки.
        [this.tableEditButton, this.tableDeleteButton].forEach(button => {
            if (!button) return;
            const disabled = !isActive || (button === this.tableEditButton ? isEditDisabled : isDeleteDisabled);
            button.classList.toggle('btn-disabled', disabled);
        });

        // Пункты всплывающего контекстного меню — если действие для строки
        // недоступно, пункт вообще не показываем (а не показываем серым).
        if (this.contextEditButton) {
            this.contextEditButton.style.display = (isActive && !isEditDisabled) ? '' : 'none';
        }
        if (this.contextDeleteButton) {
            this.contextDeleteButton.style.display = (isActive && !isDeleteDisabled) ? '' : 'none';
        }
    }

    onRowLeftClick(event, row) {
        event.stopPropagation();
        // Второй щелчок двойного не должен снимать выделение.
        if (event.type === 'click' && event.detail > 1) return;
        
        if (!this.isSelectable(row)) {
            return;
        }
        
        if (row.classList.contains('active-row')) {
            row.classList.remove('active-row');
            this.selectedRow = null;
            this.updateButtonsState();
            this.hideContextMenu();
            return;
        }
        
        this.table.querySelectorAll('.active-row').forEach(r => {
            r.classList.remove('active-row');
        });
        
        row.classList.add('active-row');
        this.selectedRow = row;

        if (this.readOnly) return;
        
        const isPeriodRow = row.closest('#other-content') !== null;
        
        setTimeout(() => {
            if (isPeriodRow) {
                if (typeof Edit_Period_modal === 'function') {
                    Edit_Period_modal();
                }
            } else {
                const editEventModal = document.getElementById('EditEventModal');
                if (editEventModal) {
                    if (typeof Edit_Evente_modal === 'function') {
                        Edit_Evente_modal();
                    }
                }
            }
        }, 10);

        const editIndicatorModal = document.getElementById('EditIndicatorModal');
        if (editIndicatorModal) {
            if (typeof Edit_indicator_modal === 'function') {
                Edit_indicator_modal();
            }
        }

        this.updateButtonsState();
        this.hideContextMenu();
    }

    // Для правки строке нужен id записи; для просмотра хватает того, что это
    // строка данных (у незаполненных периодов id нет).
    isSelectable(row) {
        if (this.readOnly) return row.classList.contains('menu-row');
        return Boolean(row.dataset.id) && row.dataset.id !== 'null';
    }

    // Стрелки вверх/вниз переводят выделение на соседнюю строку. Пока строка
    // не выбрана, стрелки прокручивают страницу как обычно.
    onArrowKey(event) {
        const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
        if (!step || !this.isRowActive()) return;
        if (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
        if (event.target.closest?.('input, textarea, select, [contenteditable="true"], [role="listbox"], [role="menu"]')) return;
        if (document.querySelector('.modal.active, .modal.active-delay')) return;

        event.preventDefault();
        const rows = Array.from(this.table.querySelectorAll('tr.menu-row'))
            .filter((row) => row.offsetParent !== null && this.isSelectable(row));
        const next = rows[rows.indexOf(this.selectedRow) + step];
        if (!next) return;

        this.onRowLeftClick(event, next);
        this.scrollRowIntoView(next);
    }

    // Шапка и заголовок раздела закреплены и закрывают строки, поэтому обычного
    // scrollIntoView мало.
    scrollRowIntoView(row) {
        const rect = row.getBoundingClientRect();
        const section = row.parentElement.previousElementSibling?.querySelector('.group-header');
        const top = this.table.tHead.getBoundingClientRect().bottom + (section?.offsetHeight || 0);
        const bottom = window.innerHeight - 20;
        if (rect.top < top) window.scrollBy({ top: rect.top - top, behavior: 'instant' });
        else if (rect.bottom > bottom) window.scrollBy({ top: rect.bottom - bottom, behavior: 'instant' });
    }

    onRowRightClick(event, row) {
        if (this.readOnly) return;   // обычное меню браузера
        event.preventDefault();
        event.stopPropagation();

        const hasDataId = row.getAttribute('data-id') && row.getAttribute('data-id') !== 'null';
        
        if (!hasDataId) {
            this.updateButtonsState();
            return;
        }

        if (this.selectedRow && this.selectedRow !== row) {
            this.selectedRow.classList.remove('active-row');
        }

        row.classList.add('active-row');
        this.selectedRow = row;

        if (!this.isDeleteDisabled(row) && this.removeUrlTemplate) {
            const removeForm = this.menu.querySelector('form#removeForm');
            if (removeForm) {
                removeForm.action = this.removeUrlTemplate.replace('{id}', row.dataset.id);
            }
        }
        
        const isPeriodRow = row.closest('#other-content') !== null;
        
        if (isPeriodRow) {
            if (typeof Edit_Period_modal === 'function') {
                Edit_Period_modal();
            }
        } else {
            const editEventModal = document.getElementById('EditEventModal');
            if (editEventModal) {
                if (typeof Edit_Evente_modal === 'function') {
                    Edit_Evente_modal();
                }
            }
        }

        const editIndicatorModal = document.getElementById('EditIndicatorModal');
        if (editIndicatorModal) {
            if (typeof Edit_indicator_modal === 'function') {
                Edit_indicator_modal();
            }
        }
        
        this.updateButtonsState();

        // Ни редактировать, ни удалить эту строку нельзя — всплывающему
        // меню в этом случае показывать нечего.
        if (this.isEditDisabled(row) && this.isDeleteDisabled(row)) {
            this.hideContextMenu();
            return;
        }

        this.showMenu(event.pageX, event.pageY);
    }

    showMenu(x, y) {
        this.menu.style.top = `${y}px`;
        this.menu.style.left = `${x}px`;
        this.menu.style.display = 'flex';
    }

    hideMenu() {
        this.hideContextMenu();
    }
    
    hideContextMenu() {
        if (this.menu) this.menu.style.display = 'none';
    }

    showConfirmModal(rowId) {
        if (this.isDeleteDisabled(this.selectedRow)) {
            return;
        }

        const modal = document.getElementById('confirmModal');
        if (!modal) return;

        const yesBtn = modal.querySelector('#confirmYes');
        const noBtn = modal.querySelector('#confirmNo');
        const textEl = modal.querySelector('#modal-text');
        const textSecondEl = modal.querySelector('#modal-text-second');
        const yesTextEl = yesBtn.querySelector('#confirm-yes-text');

        if (textEl) textEl.textContent = 'Вы действительно хотите удалить данные?';
        if (textSecondEl) textSecondEl.textContent = 'Это действие нельзя будет отменить.';
        if (yesTextEl) yesTextEl.textContent = 'Да, удалить';

        modal.classList.add('active');
        modal._currentForm = null;

        yesBtn.onclick = null;
        noBtn.onclick = null;

        yesBtn.onclick = () => {
            modal.classList.remove('active');
            
            if (this.removeCallback) {
                this.removeCallback(rowId);
            } else if (this.removeUrlTemplate) {
                this.submitForm(this.removeUrlTemplate.replace('{id}', rowId));
            }
        };

        noBtn.onclick = () => {
            modal.classList.remove('active');
        };
    }

    submitForm(url) {
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = url;
        form.style.display = 'none';
        
        const csrfToken = document.querySelector('meta[name="csrf-token"]');
        if (csrfToken) {
            const csrfInput = document.createElement('input');
            csrfInput.type = 'hidden';
            csrfInput.name = 'csrf_token'; 
            csrfInput.value = csrfToken.content;
            form.appendChild(csrfInput);
        }

        document.body.appendChild(form);
        form.submit();
    }
}

const TableCollapseManager = (function() {
    let isInitialized = false;
    let groupHeaders = [];

    function toggleContent(header) {
        const targetId = header.getAttribute('data-target');
        const target = document.getElementById(targetId);
        
        if (target) {
            if (target.style.display === 'none') {
                target.style.display = 'table-row-group';
                const arrow = header.querySelector('.dropdown-arrow');
                if (arrow) {
                    arrow.style.transform = 'rotate(0deg)';
                    arrow.style.transition = 'transform 0.3s ease';
                }
            } else {
                target.style.display = 'none';
                const arrow = header.querySelector('.dropdown-arrow');
                if (arrow) {
                    arrow.style.transform = 'rotate(-90deg)';
                    arrow.style.transition = 'transform 0.3s ease';
                }
                keepHeaderVisible(header);
            }
        }
    }

    // Раздел свернули из середины: таблица стала короче, и его заголовок
    // оказался бы выше шапки. Возвращаем его на место под шапкой.
    function keepHeaderVisible(header) {
        const section = header.parentElement;
        const box = header.closest('.table-container');
        if (!box) return;

        section.style.position = 'static';
        section.style.transform = '';
        const top = section.getBoundingClientRect().top;
        section.style.position = '';

        const style = box.style;
        const limit = parseFloat(style.getPropertyValue('--head-top')) + parseFloat(style.getPropertyValue('--head-height'));
        if (top < limit) window.scrollBy({ top: top - limit, behavior: 'instant' });
        syncTableHead();
    }
    
    function initHeaders() {
        groupHeaders = document.querySelectorAll('.group-header');
        
        groupHeaders.forEach(header => {
            if (header.dataset.collapseBound) return;
            header.dataset.collapseBound = 'true';
            header.style.cursor = 'pointer';
            
            const isCollapsed = header.getAttribute('data-collapsed') === 'true';
            const targetId = header.getAttribute('data-target');
            const target = document.getElementById(targetId);
            
            if (isCollapsed && target) {
                target.style.display = 'none';
                const arrow = header.querySelector('.dropdown-arrow');
                if (arrow) {
                    arrow.style.transform = 'rotate(-90deg)';
                    arrow.style.transition = 'transform 0.3s ease';
                }
            }
            
            header.addEventListener('click', function() {
                toggleContent(this);
            });
            
            header.addEventListener('mouseenter', function() {
                this.style.backgroundColor = '#f5f5f5';
            });
            
            header.addEventListener('mouseleave', function() {
                this.style.backgroundColor = '';
            });
        });
    }
    
    return {
        // Вызывается и после AJAX-перехода (page-nav.js): таблица уже другая,
        // обработанные заголовки пропускает initHeaders.
        init: function(options = {}) {
            const config = {
                autoInit: options.autoInit !== false,
                initiallyCollapsed: options.initiallyCollapsed || [],
                ...options
            };
            
            if (config.autoInit) {
                this.initializeAll();
            }
            
            if (config.initiallyCollapsed && config.initiallyCollapsed.length > 0) {
                config.initiallyCollapsed.forEach(sectionId => {
                    this.collapseSection(sectionId);
                });
            }
            
            isInitialized = true;
        },
        
        initializeAll: function() {
            initHeaders();
        },
        
        collapseSection: function(sectionId) {
            const header = document.querySelector(`[data-target="${sectionId}"]`);
            const target = document.getElementById(sectionId);
            
            if (header && target && target.style.display !== 'none') {
                toggleContent(header);
            }
        },
        
        expandSection: function(sectionId) {
            const header = document.querySelector(`[data-target="${sectionId}"]`);
            const target = document.getElementById(sectionId);
            
            if (header && target && target.style.display === 'none') {
                toggleContent(header);
            }
        },
        
        toggleSection: function(sectionId) {
            const header = document.querySelector(`[data-target="${sectionId}"]`);
            if (header) {
                toggleContent(header);
            }
        },
        
        getSectionState: function(sectionId) {
            const target = document.getElementById(sectionId);
            return target ? target.style.display !== 'none' : null;
        },
        
        destroy: function() {
            groupHeaders.forEach(header => {
                const newHeader = header.cloneNode(true);
                delete newHeader.dataset.collapseBound;
                header.parentNode.replaceChild(newHeader, header);
            });
            
            groupHeaders = [];
            isInitialized = false;
        },
        
        isInitialized: function() {
            return isInitialized;
        },
        
        getSections: function() {
            const sections = [];
            groupHeaders.forEach(header => {
                const targetId = header.getAttribute('data-target');
                sections.push({
                    id: targetId,
                    header: header,
                    content: document.getElementById(targetId),
                    isExpanded: this.getSectionState(targetId)
                });
            });
            return sections;
        }
    };
})();

// Логика отправки плана на рассмотрение (SendModalPreview / CertificateUploadHandler)
// перенесена на отдельную страницу — см. website/static/js/plan_send.js и
// website/templates/plan_send.html. Раньше это было модальное окно поверх
// plan_tasks.html.

function initDeletePlanConfirmModal() {
    if (document.querySelector('[data-modal-trigger="deletePlanconfirm"]')) {
        initConfirmModal({
            triggerButton: '[data-modal-trigger="deletePlanconfirm"]',
            modalId: 'confirmModal',
            yesId: 'confirmYes',
            noId: 'confirmNo',
            textId: 'modal-text',
            modalText: 'Вы уверены, что хотите безвозвратно удалить этот план?',
            textSecondId: 'modal-text-second',
            modalTextSecond: 'Это действие нельзя будет отменить.',
            yesText: 'Да, удалить'
        });
    }
}

// Скелетон списка планов вместо крутилки: карточки повторяют разметку
// настоящей (components.html :: plan_item) — год, организация, УНП, статус,
// шесть показателей и справа кнопки (или чекбокс на странице экспорта).
function plansSkeletonHTML(count = 4, withCheckbox = false) {
    const footer = Array.from({ length: 6 }, () => `
        <div class="plan-cont-column-footer-element">
            <span class="sk sk-circle sk-icon"></span>
            <span class="sk sk-value"></span>
        </div>`).join('');
    const side = withCheckbox
        ? '<span class="sk sk-check"></span>'
        : '<div class="sk-actions"><span class="sk sk-btn"></span><span class="sk sk-btn"></span></div>';
    const card = `
        <div class="plan-cont plan-cont-skeleton" aria-hidden="true">
            <div class="plan-cont-column">
                <div class="plan-cont-column-header">
                    <span class="sk sk-year"></span>
                    <span class="sk sk-org"></span>
                    <span class="sk sk-chip"></span>
                    <span class="sk sk-status"></span>
                </div>
                <div class="plan-cont-column-footer">${footer}</div>
            </div>
            <div class="plan-cont-column">${side}</div>
        </div>`;
    return `<div class="plans-area plans-skeleton" role="status" aria-label="Загрузка планов">${card.repeat(count)}</div>`;
}

/* ---------- Пагинация списка планов (/plans, /export) ----------
   Разметка — components.html :: plans_pagination. Общая для PlansLoader
   и ExportPlansLoader: у загрузчика нужны currentPage, totalPages,
   totalCount, perPage, goToPage(n), setPerPage(n). */
const PER_PAGE_OPTIONS = [10, 25, 50, 100];
const DEFAULT_PER_PAGE = 10;

function perPageFromUrl() {
    const n = parseInt(new URLSearchParams(window.location.search).get('per_page'));
    return PER_PAGE_OPTIONS.includes(n) ? n : DEFAULT_PER_PAGE;
}

function scrollToPlansList(containerId) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.pageYOffset - 120;
    if (top < window.pageYOffset) window.scrollTo({ top: Math.max(top, 0) });
}

// Номера страниц: первая, последняя, текущая ±1, между ними «…».
function pageNumbers(current, total) {
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    const pages = new Set([1, total, current - 1, current, current + 1]);
    if (current <= 4) [2, 3, 4, 5].forEach((p) => pages.add(p));
    if (current >= total - 3) [total - 4, total - 3, total - 2, total - 1].forEach((p) => pages.add(p));
    const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
    const out = [];
    sorted.forEach((p, i) => {
        if (i && p - sorted[i - 1] > 1) out.push(null);
        out.push(p);
    });
    return out;
}

function renderPlansPagination(loader) {
    const area = document.getElementById('pagination-area');
    if (!area) return;
    const total = loader.totalCount || 0;

    // Страница из адреса больше, чем есть (например, после смены фильтра
    // в другой вкладке) — уходим на последнюю.
    if (total > 0 && loader.currentPage > loader.totalPages) {
        loader.currentPage = loader.totalPages;
        setTimeout(() => loader.loadPlans(), 0);
        return;
    }

    // Выбор «по N» нужен, только если планов больше минимального N.
    area.hidden = total <= PER_PAGE_OPTIONS[0];
    if (area.hidden) return;

    const value = area.querySelector('#per-page-value');
    if (value) value.textContent = loader.perPage;
    area.querySelectorAll('[data-per-page-value]').forEach((opt) => {
        const on = Number(opt.dataset.perPageValue) === loader.perPage;
        opt.classList.toggle('selected', on);
        opt.setAttribute('aria-selected', on ? 'true' : 'false');
    });

    const nav = area.querySelector('.pagination-container');
    nav.hidden = loader.totalPages <= 1;
    const pages = area.querySelector('#pagination-pages');
    if (pages) {
        pages.innerHTML = pageNumbers(loader.currentPage, loader.totalPages).map((p) => {
            if (p === null) return '<span class="page-gap" aria-hidden="true">…</span>';
            const current = p === loader.currentPage;
            return `<button type="button" class="page-num${current ? ' active' : ''}" data-page="${p}"` +
                `${current ? ' aria-current="page"' : ''} aria-label="Страница ${p}">${p}</button>`;
        }).join('');
    }
    const prev = area.querySelector('#prev-page-btn');
    const next = area.querySelector('#next-page-btn');
    if (prev) prev.disabled = loader.currentPage <= 1;
    if (next) next.disabled = loader.currentPage >= loader.totalPages;

    const info = area.querySelector('#pagination-info');
    if (info) {
        const from = (loader.currentPage - 1) * loader.perPage + 1;
        const to = Math.min(loader.currentPage * loader.perPage, total);
        info.textContent = `${from}–${to} из ${total}`;
    }
}

function initPlansPagination(loader) {
    const area = document.getElementById('pagination-area');
    if (!area || area.dataset.bound) return;
    area.dataset.bound = 'true';

    const select = area.querySelector('.per-page-select');
    const toggle = select.querySelector('.per-page-toggle');
    const options = [...select.querySelectorAll('[data-per-page-value]')];

    function open(isOpen) {
        select.classList.toggle('open', isOpen);
        toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        if (isOpen) (options.find((o) => Number(o.dataset.perPageValue) === loader.perPage) || options[0]).focus();
    }

    function choose(opt) {
        open(false);
        toggle.focus();
        loader.setPerPage(Number(opt.dataset.perPageValue));
    }

    // Кнопки внутри формы экспорта — не даём им ничего отправить.
    area.addEventListener('click', (e) => {
        const btn = e.target.closest('button, [data-per-page-value]');
        if (!btn) return;
        e.preventDefault();
        if (btn === toggle) return open(!select.classList.contains('open'));
        if (btn.dataset.perPageValue) return choose(btn);
        if (btn.dataset.page) return loader.goToPage(Number(btn.dataset.page));
        if (btn.id === 'prev-page-btn') return loader.goToPage(loader.currentPage - 1);
        if (btn.id === 'next-page-btn') return loader.goToPage(loader.currentPage + 1);
    });

    options.forEach((opt, i) => {
        opt.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                choose(opt);
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                options[(i + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length].focus();
            } else if (e.key === 'Escape' || e.key === 'Tab') {
                open(false);
                if (e.key === 'Escape') toggle.focus();
            }
        });
    });

    document.addEventListener('click', (e) => {
        if (!select.contains(e.target)) open(false);
    }, true);
}

function sentSortFromUrl(params) {
    const value = params.get('sent_sort');
    return value === 'asc' || value === 'desc' ? value : '';
}

function initSentSort(loader) {
    const root = document.getElementById('plan-sent-sort');
    if (!root) return;
    const toggle = root.querySelector('.dropdown-toggle');
    const label = root.querySelector('.selected-option');
    const items = [...root.querySelectorAll('.dropdown-item')];

    const close = () => {
        root.classList.remove('active');
        toggle.setAttribute('aria-expanded', 'false');
    };
    const open = () => {
        root.closest('.filters-area').querySelectorAll('.custom-dropdown.active').forEach(other => {
            other.classList.remove('active');
            other.querySelector('.dropdown-toggle').setAttribute('aria-expanded', 'false');
        });
        root.classList.add('active');
        toggle.setAttribute('aria-expanded', 'true');
        root.querySelector('[aria-checked="true"]').focus({ preventScroll: true });
    };
    loader.syncSentSort = () => {
        close();
        for (const item of items) {
            const checked = item.dataset.value === loader.sentSort;
            item.setAttribute('aria-checked', String(checked));
            if (checked) label.textContent = loader.sentSort ? item.textContent.trim() : label.dataset.default;
        }
    };
    loader.syncSentSort();

    // Сохраняем фокус внутри меню до click, в том числе в Safari.
    root.addEventListener('mousedown', event => {
        if (event.target.closest('button')) event.preventDefault();
    });
    toggle.addEventListener('click', () => root.classList.contains('active') ? close() : open());
    root.addEventListener('focusout', event => {
        if (!root.contains(event.relatedTarget)) close();
    });
    root.addEventListener('keydown', event => {
        if (event.key === 'Escape' && root.classList.contains('active')) {
            event.stopPropagation();
            close();
            toggle.focus();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const index = items.indexOf(event.target);
            if (index < 0) return open();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            items[(index + step + items.length) % items.length].focus();
        }
    });
    for (const item of items) {
        item.addEventListener('click', () => {
            close();
            toggle.focus();
            if (loader.sentSort === item.dataset.value) return;
            loader.sentSort = item.dataset.value;
            loader.syncSentSort();
            loader.currentPage = 1;
            loader.loadPlans();
        });
    }
}

class PlansLoader {
    constructor(options = {}) {
        this.currentStatus = options.initialStatus || 'all';
        this.currentYear = options.initialYear || 'all';
        this.currentRegion = options.initialRegion || 'all';
        // Поиск из адреса (?search_name=… и т.п.) — поле уже заполнено шаблоном.
        const urlParams = new URLSearchParams(window.location.search);
        this.sentSort = sentSortFromUrl(urlParams);
        this.currentSearchName = urlParams.get('search_name') || '';
        this.currentSearchYnp = urlParams.get('search_ynp') || '';
        this.currentSearchApproverOrg = urlParams.get('search_approver_org') || '';
        this.currentPage = parseInt(urlParams.get('page')) || 1;
        this.totalPages = 1;
        this.totalCount = 0;
        this.isLoading = false;
        this.searchTimeout = null;
        this.perPage = perPageFromUrl();
        this.isAuditor = options.isAuditor || false;

        this.containerId = options.containerId || 'plans-container';
        this.searchNameId = options.searchNameId || 'search-name';
        this.searchYnp = options.searchYnp || 'search-ynp';
        this.searchApproverOrgId = options.searchApproverOrgId || 'search-approver-org';
        this.paginationAreaId = 'pagination-area';
        this.prevPageBtnId = 'prev-page-btn';
        this.nextPageBtnId = 'next-page-btn';
        this.currentPageSpanId = 'current-page';
        this.totalPagesSpanId = 'total-pages';
        
        this.init();
    }
    
    updateUrl() {
        const params = new URLSearchParams();
        if (this.sentSort) params.set('sent_sort', this.sentSort);
        
        if (this.currentStatus && this.currentStatus !== 'all') {
            params.set('status', this.currentStatus);
        }
        if (this.currentYear && this.currentYear !== 'all') {
            params.set('year', this.currentYear);
        }
        if (this.currentRegion && this.currentRegion !== 'all') {
            params.set('region', this.currentRegion);
        }
        if (this.currentSearchName) {
            params.set('search_name', this.currentSearchName);
        }
        if (this.currentSearchYnp) {
            params.set('search_ynp', this.currentSearchYnp);
        }
        if (this.currentSearchApproverOrg) {
            params.set('search_approver_org', this.currentSearchApproverOrg);
        }
        if (this.perPage !== DEFAULT_PER_PAGE) {
            params.set('per_page', this.perPage);
        }
        if (this.currentPage > 1) {
            params.set('page', this.currentPage);
        }

        const newUrl = params.toString() ? `${window.location.pathname}?${params.toString()}` : window.location.pathname;
        // Тот же адрес — новая запись в истории не нужна (иначе «Назад»
        // после загрузки страницы ведёт на ту же страницу).
        if (newUrl === window.location.pathname + window.location.search) return;
        window.history.pushState({}, '', newUrl);
    }

    // Страницу ушли AJAX-навигацией (page-nav.js): больше не реагируем
    // на popstate и не пишем результаты загрузки в DOM новой страницы.
    destroy() {
        this.destroyed = true;
    }

    async loadPlans() {
        if (this.destroyed) return;
        if (this.isLoading) {
            this.reloadPending = true;
            return;
        }

        this.isLoading = true;
        const container = document.getElementById(this.containerId);

        if (container) {
            container.innerHTML = plansSkeletonHTML();
        }

        this.updateUrl();

        try {
            let url = `/api/plans?page=${this.currentPage}&per_page=${this.perPage}&status=${this.currentStatus}&year=${this.currentYear}&region=${this.currentRegion}&sent_sort=${this.sentSort}&show_checkboxes=${this.showCheckboxes || false}`;
            if (this.currentSearchName) {
                url += `&search_name=${encodeURIComponent(this.currentSearchName)}`;
            }
            if (this.currentSearchYnp) {
                url += `&search_ynp=${encodeURIComponent(this.currentSearchYnp)}`;
            }
            if (this.currentSearchApproverOrg) {
                url += `&search_approver_org=${encodeURIComponent(this.currentSearchApproverOrg)}`;
            }

            const response = await fetch(url);
            const data = await response.json();
            if (this.destroyed || this.reloadPending) return;

            if (data.success) {
                if (container) {
                    container.innerHTML = `<div class="plans-area">${data.html}</div>`;
                }

                this.totalPages = data.pagination.total_pages || 1;
                this.currentPage = data.pagination.current_page || 1;
                this.totalCount = data.pagination.total_count || 0;

                this.updatePagination();
                this.updateCountsDisplay(data.counts);
                this.revealActiveStatTile();   // с числами плашки стали шире
                this.attachCheckboxListeners();
                initDeletePlanConfirmModal();

                if (typeof initStatusProgress === 'function') {
                    setTimeout(initStatusProgress, 100);
                }
            }
        } catch (error) {
            console.error('Error loading plans:', error);
            if (container) {
                container.innerHTML = '<div class="plans-error" style="text-align: center; padding: 40px; color: red;">Ошибка загрузки планов</div>';
            }
        } finally {
            this.isLoading = false;
            if (this.reloadPending) {
                this.reloadPending = false;
                this.loadPlans();
            }
        }
    }

    updatePagination() {
        renderPlansPagination(this);
    }

    // «Показывать по N» внизу списка.
    setPerPage(perPage) {
        if (!PER_PAGE_OPTIONS.includes(perPage) || perPage === this.perPage) return;
        this.perPage = perPage;
        this.currentPage = 1;
        this.loadPlans();
    }
    
    updateCountsDisplay(counts) {
        if (!counts) return;
        
        const statAll = document.querySelector('.stat-number');
        const statDraft = document.querySelector('.stat-number-redac');
        const statControl = document.querySelector('.stat-number-control');
        const statSigning = document.querySelector('.stat-number-signing');
        const statSent = document.querySelector('.stat-number-sent');
        const statError = document.querySelector('.stat-number-eror');
        const statApproved = document.querySelector('.stat-number-sub');
        const statSogl = document.querySelector('.stat-number-sogl');
        const statInTransit = document.querySelector('.stat-number-transit');
        const statReview = document.querySelector('.stat-number-review');

        if (statAll) statAll.textContent = counts.all || '-';
        if (statDraft) statDraft.textContent = counts.draft || '-';
        if (statControl) statControl.textContent = counts.control || '-';
        if (statSigning) statSigning.textContent = counts.signing || '-';
        if (statSent) statSent.textContent = counts.sent || '-';
        if (statError) statError.textContent = counts.error || '-';
        if (statApproved) statApproved.textContent = counts.approved || '-';
        if (statSogl) statSogl.textContent = counts.sogl || '-';
        if (statInTransit) statInTransit.textContent = counts.in_transit || '-';
        // «На рассмотрении» чужих планов у гибридной организации
        // (get_filtered_plans: status 'review').
        if (statReview) statReview.textContent = counts.review || '-';
    }
    
    attachCheckboxListeners() {
        const checkboxes = document.querySelectorAll('.plans-area input[type="checkbox"]');
        checkboxes.forEach(cb => {
            cb.removeEventListener('change', this.handleCheckboxChange);
            cb.addEventListener('change', this.handleCheckboxChange.bind(this));
        });
    }
    
    handleCheckboxChange(e) {
        const checkbox = e.target;
        const planId = checkbox.value;
        
        if (checkbox.checked) {
            this.selectedPlans.add(planId);
        } else {
            this.selectedPlans.delete(planId);
        }
        
        this.updateSelectAllButton();
        this.updateExportButton();
    }
    
    updateSelectAllButton() {
        const selectAllBtn = document.getElementById('selectAllBtn');
        const clearAllBtn = document.getElementById('clearAllBtn');
        
        if (selectAllBtn && clearAllBtn) {
            if (this.selectedPlans && this.selectedPlans.size > 0) {
                selectAllBtn.style.display = 'none';
                clearAllBtn.style.display = 'flex';
            } else {
                selectAllBtn.style.display = 'flex';
                clearAllBtn.style.display = 'none';
            }
        }
    }
    
    updateExportButton() {
        const exportBtn = document.getElementById('exportBtn');
        if (exportBtn) {
            exportBtn.disabled = !(this.selectedPlans && this.selectedPlans.size > 0 && this.selectedFormat);
        }
    }
    
    goToPage(page) {
        if (page < 1 || page > this.totalPages || page === this.currentPage) return;
        this.currentPage = page;
        this.loadPlans();
        scrollToPlansList(this.containerId);
    }
    
    goToPrevPage() {
        if (this.currentPage > 1) {
            this.goToPage(this.currentPage - 1);
        }
    }
    
    goToNextPage() {
        if (this.currentPage < this.totalPages) {
            this.goToPage(this.currentPage + 1);
        }
    }
    
    handleSearch() {
        if (this.searchTimeout) {
            clearTimeout(this.searchTimeout);
        }
        this.searchTimeout = setTimeout(() => {
            this.currentSearchName = document.getElementById(this.searchNameId)?.value || '';
            this.currentSearchYnp = document.getElementById(this.searchYnp)?.value || '';
            this.currentSearchApproverOrg = document.getElementById(this.searchApproverOrgId)?.value || '';
            this.currentPage = 1;
            this.updateUrl();
            this.loadPlans();
        }, 500);
    }

    initFilters() {
        initSentSort(this);
        const searchNameInput = document.getElementById(this.searchNameId);
        const searchOkpoInput = document.getElementById(this.searchYnp);
        const searchApproverOrgInput = document.getElementById(this.searchApproverOrgId);

        if (searchNameInput) {
            searchNameInput.addEventListener('input', () => this.handleSearch());
        }
        if (searchOkpoInput) {
            searchOkpoInput.addEventListener('input', () => this.handleSearch());
        }
        if (searchApproverOrgInput) {
            searchApproverOrgInput.addEventListener('input', () => this.handleSearch());
        }

        const statusDropdown = document.querySelector('[data-filter-type="status"]');
        const yearDropdown = document.querySelector('[data-filter-type="year"]');
        const regionDropdown = document.querySelector('[data-filter-type="region"]');
        
        if (statusDropdown) {
            const toggleBtn = statusDropdown.querySelector('.dropdown-toggle');
            const items = statusDropdown.querySelectorAll('.dropdown-item');

            if (toggleBtn) {
                toggleBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    if (yearDropdown) yearDropdown.classList.remove('active');
                    if (regionDropdown) regionDropdown.classList.remove('active');
                    statusDropdown.classList.toggle('active');
                });
            }

            items.forEach(item => {
                item.addEventListener('click', (e) => {
                    e.stopPropagation();
                    statusDropdown.classList.remove('active');
                    this.applyStatusFilter(item.dataset.value);
                });
            });
        }

        const statTiles = document.querySelectorAll('.stat-and-dot[data-value]');
        statTiles.forEach(tile => {
            tile.addEventListener('click', () => {
                this.applyStatusFilter(tile.dataset.value);
            });
        });
        
        if (yearDropdown) {
            const toggleBtn = yearDropdown.querySelector('.dropdown-toggle');
            const items = yearDropdown.querySelectorAll('.dropdown-item');
            const selectedSpan = document.getElementById('selected-year');
            
            if (toggleBtn) {
                toggleBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    if (statusDropdown) statusDropdown.classList.remove('active');
                    if (regionDropdown) regionDropdown.classList.remove('active');
                    yearDropdown.classList.toggle('active');
                });
            }
            
            items.forEach(item => {
                item.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const value = item.dataset.value;
                    this.currentYear = value;
                    this.currentPage = 1;
                    if (selectedSpan) {
                        if (value === 'all') {
                            selectedSpan.textContent = 'Год';
                        } else {
                            selectedSpan.textContent = value;
                        }
                    }
                    yearDropdown.classList.remove('active');
                    this.updateUrl();
                    this.loadPlans();
                });
            });
        }
        
        if (regionDropdown) {
            const toggleBtn = regionDropdown.querySelector('.dropdown-toggle');
            const items = regionDropdown.querySelectorAll('.dropdown-item');
            const selectedSpan = document.getElementById('selected-region');
            
            if (toggleBtn) {
                toggleBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    if (statusDropdown) statusDropdown.classList.remove('active');
                    if (yearDropdown) yearDropdown.classList.remove('active');
                    regionDropdown.classList.toggle('active');
                });
            }
            
            items.forEach(item => {
                item.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const value = item.dataset.value;
                    this.currentRegion = value;
                    this.currentPage = 1;
                    if (selectedSpan) selectedSpan.textContent = item.textContent;
                    regionDropdown.classList.remove('active');
                    this.updateUrl();
                    this.loadPlans();
                });
            });
        }

        document.addEventListener('click', (e) => {
            if (statusDropdown && !statusDropdown.contains(e.target)) {
                statusDropdown.classList.remove('active');
            }
            if (yearDropdown && !yearDropdown.contains(e.target)) {
                yearDropdown.classList.remove('active');
            }
            if (regionDropdown && !regionDropdown.contains(e.target)) {
                regionDropdown.classList.remove('active');
            }
        });
        
        initPlansPagination(this);

        const ownPath = window.location.pathname;
        window.addEventListener('popstate', (event) => {
            // «Назад» на другую страницу (/export, /profile) обрабатывает
            // page-nav.js — фильтры этого списка тут ни при чём.
            if (this.destroyed || window.location.pathname !== ownPath) return;
            const params = new URLSearchParams(window.location.search);
            const newSort = sentSortFromUrl(params);
            const newStatus = params.get('status') || 'all';
            const newYear = params.get('year') || 'all';
            const newRegion = params.get('region') || 'all';
            const newSearchName = params.get('search_name') || '';
            const newSearchOkpo = params.get('search_ynp') || '';
            const newSearchApproverOrg = params.get('search_approver_org') || '';
            const newPage = parseInt(params.get('page')) || 1;
            const newPerPage = perPageFromUrl();

            if (newStatus !== this.currentStatus || newYear !== this.currentYear || newRegion !== this.currentRegion ||
                newSearchName !== this.currentSearchName || newSearchOkpo !== this.currentSearchYnp ||
                newSort !== this.sentSort || newSearchApproverOrg !== this.currentSearchApproverOrg ||
                newPage !== this.currentPage || newPerPage !== this.perPage) {

                this.sentSort = newSort;
                this.syncSentSort?.();
                this.currentStatus = newStatus;
                this.currentYear = newYear;
                this.currentRegion = newRegion;
                this.currentSearchName = newSearchName;
                this.currentSearchYnp = newSearchOkpo;
                this.currentSearchApproverOrg = newSearchApproverOrg;
                this.currentPage = newPage;
                this.perPage = newPerPage;

                if (searchNameInput) searchNameInput.value = newSearchName;
                if (searchOkpoInput) searchOkpoInput.value = newSearchOkpo;
                syncOrgSearch();
                if (searchApproverOrgInput) searchApproverOrgInput.value = newSearchApproverOrg;

                this.updateFilterDisplay();
                this.loadPlans();
            }
        });
    }
    
    updateFilterDisplay() {
        let statusMap;
        
        if (this.isAuditor) {
            statusMap = {
                'all': 'Статус',
                'sent': 'На рассмотрении',
                'in_transit': 'В ожидании',
                'sogl': 'Согласованные',
                'error': 'Есть ошибки',
                'approved': 'Утвержденные'
            };
        } else {
            statusMap = {
                'all': 'Статус',
                'draft': 'В редакции',
                'control': 'Контроль пройден',
                'signing': 'На подписании',
                'sent': 'На согласовании',
                'in_transit': 'В ожидании',
                'review': 'На рассмотрении',
                'sogl': 'Согласованные',
                'error': 'Есть ошибки',
                // раньше здесь было «Согласованные» — у вкладки
                // approved подпись «Утвержденные»
                'approved': 'Утвержденные'
            };
        }
        
        const regionMap = {
            'all': 'Регион',
            '1': 'Брестское областное управление',
            '2': 'Витебское областное управление',
            '3': 'Гомельское областное управление',
            '4': 'Гродненское областное управление',
            '5': 'Управление г. Минск',
            '6': 'Минское областное управление',
            '7': 'Могилевское областное управление'
        };
        
        const selectedStatusSpan = document.getElementById('selected-status');
        if (selectedStatusSpan) {
            // Клик по тайлу в stats-track (в отличие от клика по пункту
            // дропдауна) не несёт готовый текст метки — раньше брался из
            // statusMap, который не знал про 'signing' (а подпись для
            // signing ещё и зависит от роли — см. components.html), из-за
            // чего подпись в filters-area не обновлялась. Берём текст из
            // самого пункта дропдауна (он уже отрендерен сервером с нужной
            // по роли подписью) и используем statusMap только как фолбэк.
            const statusDropdownItem = document.querySelector(
                `.custom-dropdown[data-filter-type="status"] .dropdown-item[data-value="${this.currentStatus}"]`
            );
            if (statusDropdownItem) {
                selectedStatusSpan.textContent = statusDropdownItem.textContent.trim();
            } else if (statusMap[this.currentStatus]) {
                selectedStatusSpan.textContent = statusMap[this.currentStatus];
            }
        }

        const selectedYearSpan = document.getElementById('selected-year');
        if (selectedYearSpan) {
            if (this.currentYear === 'all') {
                selectedYearSpan.textContent = 'Год';
            } else {
                selectedYearSpan.textContent = this.currentYear;
            }
        }
        
        const selectedRegionSpan = document.getElementById('selected-region');
        if (selectedRegionSpan && regionMap[this.currentRegion]) {
            selectedRegionSpan.textContent = regionMap[this.currentRegion];
        }

        this.updateActiveStatTile();
    }

    updateActiveStatTile() {
        document.querySelectorAll('.stat-and-dot[data-value]').forEach(tile => {
            tile.classList.toggle('active', tile.dataset.value === this.currentStatus);
        });
        this.revealActiveStatTile();
    }

    // На телефоне статусы — лента: подвинуть её так, чтобы выбранный был виден
    // целиком и посередине. Двигаем саму ленту, а не страницу (scrollIntoView).
    revealActiveStatTile() {
        const track = document.querySelector('.stats-track');
        const tile = track?.querySelector('.stat-and-dot.active');
        if (!tile || track.scrollWidth <= track.clientWidth) return;
        const t = track.getBoundingClientRect();
        const r = tile.getBoundingClientRect();
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        track.scrollTo({
            left: track.scrollLeft + r.left - t.left - (t.width - r.width) / 2,
            behavior: reduced ? 'auto' : 'smooth',
        });
    }

    applyStatusFilter(value) {
        this.currentStatus = value;
        this.currentPage = 1;
        this.updateFilterDisplay();
        this.updateUrl();
        this.loadPlans();
    }

    init() {
        this.selectedPlans = new Set();
        this.selectedFormat = null;
        this.initFilters();
        this.updateFilterDisplay();
        this.loadPlans();
    }
}

class ExportPlansLoader {
    constructor(options = {}) {
        this.preselectPlanId = options.preselectPlanId ? String(options.preselectPlanId) : null;
        this.preselectFormat = options.preselectFormat || null;

        this.currentStatus = options.initialStatus || 'all';
        this.currentYear = options.preselectYear ? String(options.preselectYear) : (options.initialYear || 'all');
        this.currentRegion = options.initialRegion || 'all';
        // Поиск из адреса (?search_name=… и т.п.) — поле уже заполнено шаблоном.
        const urlParams = new URLSearchParams(window.location.search);
        this.sentSort = sentSortFromUrl(urlParams);
        this.currentSearchName = urlParams.get('search_name') || '';
        this.currentSearchYnp = urlParams.get('search_ynp') || '';
        this.currentSearchApproverOrg = urlParams.get('search_approver_org') || '';
        this.currentPage = parseInt(urlParams.get('page')) || 1;
        this.totalPages = 1;
        this.totalCount = 0;
        this.isLoading = false;
        this.searchTimeout = null;
        this.perPage = perPageFromUrl();
        this.selectedPlans = new Set();
        this.selectedFormat = null;
        this.exportInProgress = false;
        this.currentTaskId = null;
        this.progressInterval = null;
        this.isInitialLoad = true;

        if (this.preselectPlanId) {
            this.selectedPlans.add(this.preselectPlanId);
        }
        
        this.containerId = options.containerId || 'plans-container';
        this.loadMoreBtnId = options.loadMoreBtnId || 'load-more-btn';
        this.searchNameId = options.searchNameId || 'search-name';
        this.searchYnp = options.searchYnp || 'search-ynp';
        this.searchApproverOrgId = options.searchApproverOrgId || 'search-approver-org';
        this.selectAllId = options.selectAllId || 'selectAllBtn';
        this.clearAllId = 'clearAllBtn';
        this.exportFormId = options.exportFormId || 'exportForm';
        this.paginationAreaId = 'pagination-area';
        this.prevPageBtnId = 'prev-page-btn';
        this.nextPageBtnId = 'next-page-btn';
        this.currentPageSpanId = 'current-page';
        this.totalPagesSpanId = 'total-pages';
        
        this.init();
    }
    
    updateUrl() {
        const params = new URLSearchParams();
        if (this.sentSort) params.set('sent_sort', this.sentSort);
        
        if (this.currentStatus && this.currentStatus !== 'all') {
            params.set('status', this.currentStatus);
        }
        if (this.currentYear && this.currentYear !== 'all') {
            params.set('year', this.currentYear);
        }
        if (this.currentRegion && this.currentRegion !== 'all') {
            params.set('region', this.currentRegion);
        }
        if (this.currentSearchName) {
            params.set('search_name', this.currentSearchName);
        }
        if (this.currentSearchYnp) {
            params.set('search_ynp', this.currentSearchYnp);
        }
        if (this.currentSearchApproverOrg) {
            params.set('search_approver_org', this.currentSearchApproverOrg);
        }
        if (this.perPage !== DEFAULT_PER_PAGE) {
            params.set('per_page', this.perPage);
        }
        if (this.currentPage > 1) {
            params.set('page', this.currentPage);
        }

        const newUrl = params.toString() ? `${window.location.pathname}?${params.toString()}` : window.location.pathname;

        if (this.isInitialLoad) {
            window.history.replaceState(window.history.state, '', newUrl);
            this.isInitialLoad = false;
        } else if (newUrl !== window.location.pathname + window.location.search) {
            window.history.pushState({}, '', newUrl);
        }
    }

    // Страницу ушли AJAX-навигацией (page-nav.js): останавливаем опрос
    // прогресса экспорта и больше не трогаем DOM новой страницы.
    destroy() {
        this.destroyed = true;
        if (this.progressInterval) {
            clearInterval(this.progressInterval);
            this.progressInterval = null;
        }
    }

    async loadPlans(reset = true) {
        if (this.destroyed) return;
        if (this.isLoading) {
            this.reloadPending = true;
            return;
        }
        
        this.isLoading = true;
        const container = document.getElementById(this.containerId);
        
        if (reset && container) {
            container.innerHTML = plansSkeletonHTML(4, true);
        }
        
        this.updateUrl();
        
        try {
            let url = `/api/plans?page=${this.currentPage}&per_page=${this.perPage}&status=${this.currentStatus}&year=${this.currentYear}&region=${this.currentRegion}&sent_sort=${this.sentSort}&show_checkboxes=${this.showCheckboxes || true}`;
            if (this.currentSearchName) {
                url += `&search_name=${encodeURIComponent(this.currentSearchName)}`;
            }
            if (this.currentSearchYnp) {
                url += `&search_ynp=${encodeURIComponent(this.currentSearchYnp)}`;
            }
            if (this.currentSearchApproverOrg) {
                url += `&search_approver_org=${encodeURIComponent(this.currentSearchApproverOrg)}`;
            }

            const response = await fetch(url);
            const data = await response.json();
            if (this.destroyed || this.reloadPending) return;

            if (data.success) {
                if (container) {
                    container.innerHTML = `<div class="plans-area">${data.html}</div>`;
                }

                this.totalPages = data.pagination.total_pages || 1;
                this.currentPage = data.pagination.current_page || 1;
                this.totalCount = data.pagination.total_count || 0;

                this.updatePagination();
                this.attachCheckboxListeners();
                this.applyPreselectPlanCheckbox();
                this.updateButtons();
                this.updateExportButton();

                if (typeof initStatusProgress === 'function') {
                    setTimeout(initStatusProgress, 100);
                }
            }
        } catch (error) {
            console.error('Error loading plans:', error);
            if (reset && container) {
                container.innerHTML = '<div class="plans-error" style="text-align: center; padding: 40px; color: red;">Ошибка загрузки планов</div>';
            }
        } finally {
            this.isLoading = false;
            if (this.reloadPending) {
                this.reloadPending = false;
                this.loadPlans();
            }
        }
    }
    
    updatePagination() {
        renderPlansPagination(this);
    }

    // «Показывать по N» внизу списка.
    setPerPage(perPage) {
        if (!PER_PAGE_OPTIONS.includes(perPage) || perPage === this.perPage) return;
        this.perPage = perPage;
        this.currentPage = 1;
        this.loadPlans();
    }
    
    attachCheckboxListeners() {
        const checkboxes = document.querySelectorAll('.plans-area input[type="checkbox"]');
        checkboxes.forEach(cb => {
            cb.removeEventListener('change', this.handleCheckboxChange);
            cb.addEventListener('change', this.handleCheckboxChange.bind(this));
        });
        this.updateButtons();
        this.updateExportButton();
    }

    applyPreselectPlanCheckbox() {
        // Планы, отмеченные на других страницах выборки, остаются выбранными
        // (selectedPlans) — при возврате на страницу снова ставим галочки.
        document.querySelectorAll('.plans-area input[type="checkbox"]').forEach((cb) => {
            if (this.selectedPlans.has(cb.value)) cb.checked = true;
        });
        if (!this.preselectPlanId) return;
        const checkbox = document.querySelector(`.plans-area input[type="checkbox"][value="${this.preselectPlanId}"]`);
        if (checkbox) {
            checkbox.checked = true;
        }
        // Плана может не быть на текущей странице/с текущими фильтрами —
        // экспорт всё равно должен сработать, т.к. id уже в selectedPlans
        // (добавлен в конструкторе), чекбокс здесь только для визуальной синхронизации.
    }

    handleCheckboxChange(e) {
        const checkbox = e.target;
        const planId = checkbox.value;
        
        if (checkbox.checked) {
            this.selectedPlans.add(planId);
        } else {
            this.selectedPlans.delete(planId);
        }
        
        this.updateButtons();
        this.updateExportButton();
    }
    
    updateButtons() {
        const selectAllBtn = document.getElementById(this.selectAllId);
        const clearAllBtn = document.getElementById(this.clearAllId);
        
        if (selectAllBtn && clearAllBtn) {
            if (this.selectedPlans.size > 0) {
                selectAllBtn.style.display = 'none';
                clearAllBtn.style.display = 'flex';
            } else {
                selectAllBtn.style.display = 'flex';
                clearAllBtn.style.display = 'none';
            }
        }
        
        this.updateExportButton();
    }
    
    updateExportButton() {
        const exportBtn = document.getElementById('exportBtn');
        if (exportBtn) {
            exportBtn.disabled = this.selectedPlans.size === 0 || !this.selectedFormat;
        }
    }
    
    selectAll() {
        const checkboxes = document.querySelectorAll('.plans-area input[type="checkbox"]');
        
        checkboxes.forEach(cb => {
            cb.checked = true;
            const planId = cb.value;
            this.selectedPlans.add(planId);
        });
        
        this.updateButtons();
        this.updateExportButton();
    }
    
    clearAll() {
        const checkboxes = document.querySelectorAll('.plans-area input[type="checkbox"]');
        
        checkboxes.forEach(cb => {
            cb.checked = false;
            const planId = cb.value;
            this.selectedPlans.delete(planId);
        });
        
        this.updateButtons();
        this.updateExportButton();
    }
    
    goToPage(page) {
        if (page < 1 || page > this.totalPages || page === this.currentPage) return;
        this.currentPage = page;
        this.loadPlans(true);
        scrollToPlansList(this.containerId);
    }
    
    goToPrevPage() {
        if (this.currentPage > 1) {
            this.goToPage(this.currentPage - 1);
        }
    }
    
    goToNextPage() {
        if (this.currentPage < this.totalPages) {
            this.goToPage(this.currentPage + 1);
        }
    }
    
    handleSearch() {
        if (this.searchTimeout) {
            clearTimeout(this.searchTimeout);
        }
        this.searchTimeout = setTimeout(() => {
            this.currentSearchName = document.getElementById(this.searchNameId)?.value || '';
            this.currentSearchYnp = document.getElementById(this.searchYnp)?.value || '';
            this.currentSearchApproverOrg = document.getElementById(this.searchApproverOrgId)?.value || '';
            this.currentPage = 1;
            this.updateUrl();
            this.loadPlans(true);
        }, 500);
    }

    initFormatSelection() {
        const formatItems = document.querySelectorAll('.export-choose');
        formatItems.forEach(item => {
            if (item.classList.contains('disabled')) return;
            
            item.removeEventListener('click', this.formatClickHandler);
            this.formatClickHandler = () => {
                const format = item.dataset.format;
                formatItems.forEach(el => el.classList.remove('active'));
                item.classList.add('active');
                this.selectedFormat = format;
                
                const exportForm = document.getElementById(this.exportFormId);
                if (exportForm) {
                    exportForm.action = `/export-to/${format}`;
                }
                
                this.updateExportButton();
            };
            item.addEventListener('click', this.formatClickHandler);
        });
    }
    
    initFilters() {
        initSentSort(this);
        const searchNameInput = document.getElementById(this.searchNameId);
        const searchOkpoInput = document.getElementById(this.searchYnp);
        const searchApproverOrgInput = document.getElementById(this.searchApproverOrgId);

        if (searchNameInput) {
            searchNameInput.addEventListener('input', () => this.handleSearch());
        }
        if (searchOkpoInput) {
            searchOkpoInput.addEventListener('input', () => this.handleSearch());
        }
        if (searchApproverOrgInput) {
            searchApproverOrgInput.addEventListener('input', () => this.handleSearch());
        }

        const statusDropdown = document.querySelector('[data-filter-type="status"]');
        const yearDropdown = document.querySelector('[data-filter-type="year"]');
        const regionDropdown = document.querySelector('[data-filter-type="region"]');

        if (statusDropdown) {
            const toggleBtn = statusDropdown.querySelector('.dropdown-toggle');
            const items = statusDropdown.querySelectorAll('.dropdown-item');
            const selectedSpan = document.getElementById('selected-status');
            
            if (toggleBtn) {
                toggleBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (yearDropdown) yearDropdown.classList.remove('active');
                    if (regionDropdown) regionDropdown.classList.remove('active');
                    statusDropdown.classList.toggle('active');
                });
            }
            
            items.forEach(item => {
                item.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const value = item.dataset.value;
                    this.currentStatus = value;
                    this.currentPage = 1;
                    if (selectedSpan) selectedSpan.textContent = item.textContent;
                    statusDropdown.classList.remove('active');
                    this.updateUrl();
                    this.loadPlans(true);
                });
            });
        }
        
        if (yearDropdown) {
            const toggleBtn = yearDropdown.querySelector('.dropdown-toggle');
            const items = yearDropdown.querySelectorAll('.dropdown-item');
            const selectedSpan = document.getElementById('selected-year');
            
            if (toggleBtn) {
                toggleBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (statusDropdown) statusDropdown.classList.remove('active');
                    if (regionDropdown) regionDropdown.classList.remove('active');
                    yearDropdown.classList.toggle('active');
                });
            }
            
            items.forEach(item => {
                item.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const value = item.dataset.value;
                    this.currentYear = value;
                    this.currentPage = 1;
                    if (selectedSpan) {
                        if (value === 'all') {
                            selectedSpan.textContent = 'Год';
                        } else {
                            selectedSpan.textContent = value;
                        }
                    }
                    yearDropdown.classList.remove('active');
                    this.updateUrl();
                    this.loadPlans(true);
                });
            });
        }
        
        if (regionDropdown) {
            const toggleBtn = regionDropdown.querySelector('.dropdown-toggle');
            const items = regionDropdown.querySelectorAll('.dropdown-item');
            const selectedSpan = document.getElementById('selected-region');
            
            if (toggleBtn) {
                toggleBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (statusDropdown) statusDropdown.classList.remove('active');
                    if (yearDropdown) yearDropdown.classList.remove('active');
                    regionDropdown.classList.toggle('active');
                });
            }
            
            items.forEach(item => {
                item.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const value = item.dataset.value;
                    this.currentRegion = value;
                    this.currentPage = 1;
                    if (selectedSpan) selectedSpan.textContent = item.textContent;
                    regionDropdown.classList.remove('active');
                    this.updateUrl();
                    this.loadPlans(true);
                });
            });
        }
        
        document.addEventListener('click', (e) => {
            if (statusDropdown && !statusDropdown.contains(e.target)) {
                statusDropdown.classList.remove('active');
            }
            if (yearDropdown && !yearDropdown.contains(e.target)) {
                yearDropdown.classList.remove('active');
            }
            if (regionDropdown && !regionDropdown.contains(e.target)) {
                regionDropdown.classList.remove('active');
            }
        });
        
        initPlansPagination(this);

        const ownPath = window.location.pathname;
        window.addEventListener('popstate', (event) => {
            // «Назад» на другую страницу (/plans, /profile) обрабатывает
            // page-nav.js — фильтры этого списка тут ни при чём.
            if (this.destroyed || window.location.pathname !== ownPath) return;
            const params = new URLSearchParams(window.location.search);
            const newSort = sentSortFromUrl(params);
            const newStatus = params.get('status') || 'all';
            const newYear = params.get('year') || 'all';
            const newRegion = params.get('region') || 'all';
            const newSearchName = params.get('search_name') || '';
            const newSearchOkpo = params.get('search_ynp') || '';
            const newSearchApproverOrg = params.get('search_approver_org') || '';
            const newPage = parseInt(params.get('page')) || 1;
            const newPerPage = perPageFromUrl();

            if (newStatus !== this.currentStatus || newYear !== this.currentYear || newRegion !== this.currentRegion ||
                newSearchName !== this.currentSearchName || newSearchOkpo !== this.currentSearchYnp ||
                newSort !== this.sentSort || newSearchApproverOrg !== this.currentSearchApproverOrg ||
                newPage !== this.currentPage || newPerPage !== this.perPage) {

                this.sentSort = newSort;
                this.syncSentSort?.();
                this.currentStatus = newStatus;
                this.currentYear = newYear;
                this.currentRegion = newRegion;
                this.currentSearchName = newSearchName;
                this.currentSearchYnp = newSearchOkpo;
                this.currentSearchApproverOrg = newSearchApproverOrg;
                this.currentPage = newPage;
                this.perPage = newPerPage;

                if (searchNameInput) searchNameInput.value = newSearchName;
                if (searchOkpoInput) searchOkpoInput.value = newSearchOkpo;
                syncOrgSearch();
                if (searchApproverOrgInput) searchApproverOrgInput.value = newSearchApproverOrg;

                this.updateFilterDisplay();
                this.loadPlans(true);
            }
        });
        
        const loadMoreBtn = document.getElementById(this.loadMoreBtnId);
        if (loadMoreBtn) {
            loadMoreBtn.addEventListener('click', function(e) {
                e.preventDefault();
                this.loadPlans(false);
            }.bind(this));
        }
    }
    
    updateFilterDisplay() {
        const statusMap = {
            'all': 'Статус',
            'draft': 'В редакции',
            'control': 'Контроль пройден',
            'signing': 'На подписании',
            'sent': 'На согласовании',
            'error': 'Есть ошибки',
            'approved': 'Согласованные'
        };
        
        const regionMap = {
            'all': 'Регион',
            '1': 'Брестское областное управление',
            '2': 'Витебское областное управление',
            '3': 'Гомельское областное управление',
            '4': 'Гродненское областное управление',
            '5': 'Управление г. Минск',
            '6': 'Минское областное управление',
            '7': 'Могилевское областное управление'
        };
        
        const selectedStatusSpan = document.getElementById('selected-status');
        if (selectedStatusSpan) {
            // Клик по тайлу в stats-track (в отличие от клика по пункту
            // дропдауна) не несёт готовый текст метки — раньше брался из
            // statusMap, который не знал про 'signing' (а подпись для
            // signing ещё и зависит от роли — см. components.html), из-за
            // чего подпись в filters-area не обновлялась. Берём текст из
            // самого пункта дропдауна (он уже отрендерен сервером с нужной
            // по роли подписью) и используем statusMap только как фолбэк.
            const statusDropdownItem = document.querySelector(
                `.custom-dropdown[data-filter-type="status"] .dropdown-item[data-value="${this.currentStatus}"]`
            );
            if (statusDropdownItem) {
                selectedStatusSpan.textContent = statusDropdownItem.textContent.trim();
            } else if (statusMap[this.currentStatus]) {
                selectedStatusSpan.textContent = statusMap[this.currentStatus];
            }
        }

        const selectedYearSpan = document.getElementById('selected-year');
        if (selectedYearSpan) {
            if (this.currentYear === 'all') {
                selectedYearSpan.textContent = 'Год';
            } else {
                selectedYearSpan.textContent = this.currentYear;
            }
        }
        
        const selectedRegionSpan = document.getElementById('selected-region');
        if (selectedRegionSpan && regionMap[this.currentRegion]) {
            selectedRegionSpan.textContent = regionMap[this.currentRegion];
        }
    }
    
    // Окно формирования файла: листы плана ложатся в стопку, по готовности
    // стопка разворачивается и становится файлом (стили — .export-progress-modal).
    showExportProgress(isArchive) {
        document.getElementById('export-progress-modal')?.remove();
        const sheets = {
            title: '<i class="w40"></i><i class="w70 strong"></i><i class="w55"></i>',
            table: '<b></b>',
            chart: '<u style="height:35%"></u><u style="height:60%"></u><u style="height:45%"></u><u style="height:80%"></u>',
            text: '<i class="w70 strong"></i><i></i><i></i><i class="w55"></i><i></i><i class="w40"></i>'
        };
        const modal = document.createElement('div');
        modal.id = 'export-progress-modal';
        modal.className = 'export-progress-modal active';
        modal.innerHTML = `
            <div class="modal-content">
                <div class="export-scene" aria-hidden="true">
                    <div class="export-stage">
                        <div class="export-shadow"></div>
                        <div class="export-base"></div><div class="export-base"></div><div class="export-base"></div>
                        ${Object.entries(sheets).map(([name, html]) => `<div class="export-sheet is-${name}">${html}</div>`).join('')}
                        <div class="export-cover">
                            <span>${isArchive ? 'ZIP' : this.selectedFormat.toUpperCase()}</span>
                            <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path pathLength="1" d="M12 25l8 8 16-18"/></svg>
                        </div>
                    </div>
                </div>
                <div role="status">
                    <p class="export-title">${isArchive ? 'Формируем архив' : 'Формируем файл'}</p>
                    <p class="progress-text">Собираем данные</p>
                </div>
                <div class="progress-bar-container"><div class="progress-bar-fill"></div></div>
            </div>
        `;
        document.body.appendChild(modal);
    }
    
    updateExportProgress({ progress = 0, done = 0, total = 0 }) {
        const modal = document.getElementById('export-progress-modal');
        if (!modal || !total) return;
        // Полоса медленно подходит к следующему шагу и не доходит до него,
        // пока план не готов.
        modal.querySelector('.progress-bar-fill').style.width = `${progress + 80 / total * 0.8}%`;
        if (total > 1) modal.querySelector('.progress-text').textContent = `Готово планов: ${done} из ${total}`;
    }
    
    finishExportProgress() {
        const modal = document.getElementById('export-progress-modal');
        if (!modal) return;
        // Останавливаем листы там, где они сейчас, чтобы они доехали до
        // места плавно, а не скачком.
        const parts = modal.querySelectorAll('.export-stage, .export-sheet');
        const now = Array.from(parts, el => [getComputedStyle(el).transform, getComputedStyle(el).opacity]);
        parts.forEach((el, i) => {
            el.style.animation = 'none';
            [el.style.transform, el.style.opacity] = now[i];
        });
        modal.offsetWidth;
        modal.classList.add('is-done');
        parts.forEach(el => { el.style.transform = el.style.opacity = ''; });
        modal.querySelector('.progress-bar-fill').style.width = '100%';
        modal.querySelector('.export-title').textContent = 'Файл готов';
        modal.querySelector('.progress-text').textContent = 'Скачивание началось';
    }
    
    hideExportProgress() {
        document.getElementById('export-progress-modal')?.remove();
    }
    
    showNotification(message, type) {
        if (typeof window.showNotification === 'function') {
            window.showNotification(message, type);
        } else {
            alert(message);
        }
    }
    
    async startAsyncExport() {
        if (this.selectedPlans.size === 0 || !this.selectedFormat) {
            this.showNotification('Выберите планы и формат экспорта', 'warning');
            return;
        }
        
        if (this.exportInProgress) {
            this.showNotification('Экспорт уже выполняется', 'warning');
            return;
        }
        
        const formData = new FormData();
        formData.append('format', this.selectedFormat);
        if (document.getElementById('export-documents')?.checked) {
            formData.append('include_documents', '1');
        }
        this.selectedPlans.forEach(planId => formData.append('ids', planId));
        
        const csrfToken = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content');
        if (csrfToken) {
            formData.append('csrf_token', csrfToken);
        }
        
        this.showExportProgress(formData.has('include_documents') || this.selectedPlans.size > 1);
        this.exportInProgress = true;
        
        try {
            const response = await fetch('/export/start', {
                method: 'POST',
                body: formData,
                headers: {
                    'X-Requested-With': 'XMLHttpRequest'
                }
            });
            
            const data = await response.json();
            
            if (data.success) {
                this.currentTaskId = data.task_id;
                this.pollExportStatus();
            } else {
                this.hideExportProgress();
                this.showNotification(data.error || 'Ошибка при запуске экспорта', 'error');
                this.exportInProgress = false;
            }
        } catch (error) {
            console.error('Error starting export:', error);
            this.hideExportProgress();
            this.showNotification('Ошибка сети при запуске экспорта', 'error');
            this.exportInProgress = false;
        }
    }
    
    pollExportStatus() {
        if (this.progressInterval) {
            clearInterval(this.progressInterval);
        }
        
        this.progressInterval = setInterval(async () => {
            if (!this.currentTaskId) {
                clearInterval(this.progressInterval);
                return;
            }
            
            try {
                const response = await fetch(`/export/status/${this.currentTaskId}`);
                const data = await response.json();
                
                if (data.success) {
                    if (data.status === 'completed') {
                        clearInterval(this.progressInterval);
                        this.finishExportProgress();
                        window.location.href = `/export/download/${this.currentTaskId}`;
                        setTimeout(() => {
                            this.hideExportProgress();
                            this.exportInProgress = false;
                            this.currentTaskId = null;
                        }, 2200);
                    } else if (data.status === 'error') {
                        clearInterval(this.progressInterval);
                        this.hideExportProgress();
                        this.showNotification(data.error || 'Ошибка при экспорте', 'error');
                        this.exportInProgress = false;
                        this.currentTaskId = null;
                    } else {
                        this.updateExportProgress(data);
                    }
                }
            } catch (error) {
                console.error('Error polling status:', error);
                clearInterval(this.progressInterval);
                this.hideExportProgress();
                this.showNotification('Ошибка при проверке статуса экспорта', 'error');
                this.exportInProgress = false;
                this.currentTaskId = null;
            }
        }, 1000);
    }
    
    initFormSubmit() {
        const exportBtn = document.getElementById('exportBtn');
        if (exportBtn) {
            exportBtn.removeEventListener('click', this.formSubmitHandler);
            this.formSubmitHandler = (e) => {
                e.preventDefault();
                this.startAsyncExport();
            };
            exportBtn.addEventListener('click', this.formSubmitHandler);
        }
    }
    
    init() {
        const container = document.getElementById(this.containerId);
        if (!container) return;
        
        this.initFilters();
        
        const selectAllBtn = document.getElementById(this.selectAllId);
        if (selectAllBtn) {
            selectAllBtn.removeEventListener('click', this.selectAllHandler);
            this.selectAllHandler = () => this.selectAll();
            selectAllBtn.addEventListener('click', this.selectAllHandler);
        }
        
        const clearAllBtn = document.getElementById(this.clearAllId);
        if (clearAllBtn) {
            clearAllBtn.removeEventListener('click', this.clearAllHandler);
            this.clearAllHandler = () => this.clearAll();
            clearAllBtn.addEventListener('click', this.clearAllHandler);
        }
        
        this.initFormatSelection();
        this.applyPreselectFormat();
        this.initFormSubmit();
        this.isInitialLoad = true;
        this.loadPlans(true);
    }

    applyPreselectFormat() {
        if (!this.preselectFormat) return;
        const item = document.querySelector(`.export-choose[data-format="${this.preselectFormat}"]`);
        if (item && !item.classList.contains('disabled')) {
            item.click();
        }
    }
}

function initEditableHeaders() {
    const LABEL_OPTIONS = ['отчет', 'оценка', 'прогноз'];
    const editIcons = document.querySelectorAll('.edit-header-icon');
    const planYearAttr = document.querySelector('#indicatorsTable')?.dataset?.planYear;
    const planYear = planYearAttr ? parseInt(planYearAttr, 10) : null;

    // Карточки "Добавление/Редактирование показателя" рисуют свои подписи
    // года (value-label) один раз при загрузке страницы из plan.column_configs
    // — без этой синхронизации они оставались бы со старым наименованием
    // (отчет/оценка/прогноз) до перезагрузки страницы, даже если шапку
    // таблицы только что переименовали через этот же дропдаун.
    function syncModalValueLabels(yearNum, newLabel) {
        if (planYear === null) return;
        let slot = null;
        if (yearNum === planYear - 2) slot = 'before';
        else if (yearNum === planYear - 1) slot = 'prev';
        else if (yearNum === planYear) slot = 'current';
        if (!slot) return;

        const labelText = `${newLabel} ${yearNum} г.`;
        const addLabel = document.getElementById(`add-value-label-${slot}`);
        const editLabel = document.getElementById(`edit-value-label-${slot}`);
        if (addLabel) addLabel.textContent = labelText;
        if (editLabel) editLabel.textContent = labelText;
    }

    // .table-container скроллится (overflow: auto), поэтому меню дропдауна,
    // позиционированное как потомок ячейки заголовка, обрезалось бы рамкой
    // контейнера. Вместо этого рендерим меню отдельным элементом в
    // document.body с position:fixed и координатами, посчитанными от
    // кнопки-триггера — тогда оно всегда поверх таблицы и никогда не режется.
    let closeActiveDropdown = null;

    editIcons.forEach(icon => {
        icon.addEventListener('click', (e) => {
            e.stopPropagation();
            if (closeActiveDropdown) closeActiveDropdown();

            const th = icon.closest('.colspan-header');
            const link = th.querySelector('a');
            const currentText = link.textContent;
            const configId = icon.dataset.configId;
            const currentYear = icon.dataset.year;
            const currentLabel = icon.dataset.label;

            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'dropdown-toggle header-label-toggle';
            toggle.innerHTML = `
                <span class="selected-option">${currentLabel}</span>
                <svg class="dropdown-arrow" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
            `;

            const menu = document.createElement('div');
            menu.className = 'dropdown-menu-filter header-label-menu';
            menu.innerHTML = LABEL_OPTIONS.map(opt => `<div class="dropdown-item" data-value="${opt}">${opt}</div>`).join('');

            link.textContent = '';
            link.appendChild(toggle);
            document.body.appendChild(menu);
            toggle.classList.add('active');

            function positionMenu() {
                const rect = toggle.getBoundingClientRect();
                menu.style.top = `${rect.bottom + 4}px`;
                menu.style.left = `${rect.left}px`;
                menu.style.minWidth = `${rect.width}px`;
            }
            positionMenu();
            requestAnimationFrame(() => menu.classList.add('is-open'));

            function cleanup(restoreText) {
                closeActiveDropdown = null;
                document.removeEventListener('click', outsideClickHandler);
                document.removeEventListener('scroll', scrollHandler, true);
                window.removeEventListener('resize', positionMenu);
                if (menu.parentNode) menu.parentNode.removeChild(menu);
                link.textContent = restoreText;
            }

            const saveChanges = async (newLabel) => {
                if (newLabel === currentLabel) {
                    cleanup(currentText);
                    return;
                }
                try {
                    const response = await fetch(`/plans/plan/update-column-label/${window.planToken}`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'X-CSRFToken': document.querySelector('meta[name="csrf-token"]').getAttribute('content')
                        },
                        body: JSON.stringify({
                            config_id: configId,
                            label: newLabel
                        })
                    });

                    const data = await response.json();
                    if (data.success) {
                        cleanup(`${currentYear} г. ${newLabel}`);
                        icon.dataset.label = newLabel;
                        syncModalValueLabels(parseInt(currentYear, 10), newLabel);
                    } else {
                        cleanup(currentText);
                    }
                } catch (error) {
                    console.error('Error:', error);
                    cleanup(currentText);
                }
            };

            menu.querySelectorAll('.dropdown-item').forEach(item => {
                item.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    saveChanges(item.dataset.value);
                });
            });

            function outsideClickHandler(ev) {
                if (!menu.contains(ev.target) && !toggle.contains(ev.target)) {
                    cleanup(currentText);
                }
            }
            function scrollHandler() {
                cleanup(currentText);
            }

            closeActiveDropdown = () => cleanup(currentText);

            setTimeout(() => {
                document.addEventListener('click', outsideClickHandler);
                document.addEventListener('scroll', scrollHandler, true);
                window.addEventListener('resize', positionMenu);
            }, 0);
        });
    });
}

// Список планов (/plans) или выбор планов для экспорта (/export).
// Вызывается на DOMContentLoaded и после AJAX-перехода (page-nav.js),
// который перед этим вызывает destroyPlansListPage() для старой страницы.
function initPlansListPage() {
    const plans_container = document.getElementById('plans-container');
    if(plans_container){
        initOrgSearch();
        const selectAllBtn = document.getElementById('selectAllBtn');
        if (selectAllBtn) {
            window.exportPlansLoader = new ExportPlansLoader({
                initialStatus: window.initialStatus || 'all',
                initialYear: window.initialYear || 'all',
                preselectPlanId: window.preselectPlanId || null,
                preselectFormat: window.preselectFormat || null,
                preselectYear: window.preselectYear || null,
                containerId: 'plans-container',
                loadMoreBtnId: 'load-more-btn',
                searchNameId: 'search-name',
                searchYnp: 'search-ynp',
                selectAllId: 'selectAllBtn',
                exportFormId: 'exportForm'
            });
        } else {
            window.plansLoader = new PlansLoader({
                initialStatus: window.initialStatus || 'all',
                initialYear: window.initialYear || 'all',
                containerId: 'plans-container',
                loadMoreBtnId: 'load-more-btn',
                searchNameId: 'search-name',
                searchYnp: 'search-ynp'
            });
        }
    }
}

// Поиск организации в filters-area: одно поле + выпадающий список «по
// чему искать» (filters_section в components.html). Загрузчики планов
// слушают скрытые поля #search-name / #search-approver-org / #search-ynp —
// видимое поле пишет значение в скрытое поле выбранного типа и шлёт ему 'input'.
const ORG_SEARCH_FIELDS = { name: 'search-name', approver: 'search-approver-org', ynp: 'search-ynp' };

function orgSearchHidden(field) {
    return document.getElementById(ORG_SEARCH_FIELDS[field]);
}

function setOrgSearchField(root, field) {
    const input = root.querySelector('.org-search-input');
    const label = root.querySelector('.org-search-type .selected-option');
    root.dataset.field = field;
    root.querySelectorAll('.org-search-type .dropdown-item').forEach((item) => {
        const on = item.dataset.field === field;
        item.classList.toggle('selected', on);
        item.setAttribute('aria-selected', on ? 'true' : 'false');
        if (!on) return;
        if (label) label.textContent = item.dataset.label;
        if (input) {
            input.placeholder = item.dataset.placeholder;
            input.setAttribute('aria-label', item.dataset.placeholder);
        }
    });
    if (input) input.inputMode = field === 'ynp' ? 'numeric' : 'text';
}

function initOrgSearch() {
    const root = document.querySelector('[data-org-search]');
    if (!root || root.dataset.bound) return;
    root.dataset.bound = 'true';
    const input = root.querySelector('.org-search-input');
    const dropdown = root.querySelector('.org-search-type');
    const toggle = dropdown.querySelector('.dropdown-toggle');
    const items = [...dropdown.querySelectorAll('.dropdown-item')];

    function push(field) {
        const hidden = orgSearchHidden(field);
        if (!hidden) return;
        hidden.value = input.value.trim();
        hidden.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function open(isOpen) {
        if (isOpen) {
            // Остальные фильтры закрываем — как они сами делают между собой.
            document.querySelectorAll('.custom-dropdown.active').forEach((d) => d.classList.remove('active'));
        }
        dropdown.classList.toggle('active', isOpen);
        toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        if (isOpen) (items.find((i) => i.dataset.field === root.dataset.field) || items[0]).focus();
    }

    function choose(field) {
        open(false);
        const prev = root.dataset.field;
        if (field !== prev) {
            setOrgSearchField(root, field);
            // Введённый текст переезжает на новый тип поиска.
            const old = orgSearchHidden(prev);
            if (old) old.value = '';
            if (input.value.trim()) push(field);
        }
        input.focus();
    }

    toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        open(!dropdown.classList.contains('active'));
    });

    items.forEach((item, i) => {
        item.addEventListener('click', (e) => {
            e.stopPropagation();
            choose(item.dataset.field);
        });
        item.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                choose(item.dataset.field);
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
            } else if (e.key === 'Escape' || e.key === 'Tab') {
                open(false);
                if (e.key === 'Escape') toggle.focus();
            }
        });
    });

    // Capture: тогглы других фильтров гасят всплытие клика.
    document.addEventListener('click', (e) => {
        if (!dropdown.contains(e.target)) open(false);
    }, true);

    input.addEventListener('input', () => push(root.dataset.field));
    setOrgSearchField(root, root.dataset.field || 'name');
}

// После «Назад/Вперёд» загрузчик выставил скрытые поля из URL —
// подтягиваем видимое поле и активную вкладку.
function syncOrgSearch() {
    const root = document.querySelector('[data-org-search]');
    if (!root) return;
    const input = root.querySelector('.org-search-input');
    const field = Object.keys(ORG_SEARCH_FIELDS).find((f) => orgSearchHidden(f)?.value) || root.dataset.field || 'name';
    setOrgSearchField(root, field);
    if (input) input.value = orgSearchHidden(field)?.value || '';
}

// Перед AJAX-переходом из раздела плана (page-nav.js): загрузки таблиц
// старого раздела не должны дорисоваться в новый.
function destroyPlanPageContent() {
    ['planEvents', 'planIndicators'].forEach((key) => {
        if (window[key]) window[key].destroyed = true;
        window[key] = null;
    });
    DirectionPicker.current?.close();
    // Иначе таблица, которой уже нет на странице, продолжит перехватывать стрелки.
    ['eventTableMenu', 'indicatorsTableMenu'].forEach((key) => {
        window[key]?.destroy();
        window[key] = null;
    });
}

function destroyPlansListPage() {
    ['plansLoader', 'exportPlansLoader'].forEach((key) => {
        if (window[key] && typeof window[key].destroy === 'function') window[key].destroy();
        window[key] = null;
    });
}

// Модалка «Сменить организацию» (base.html, change_orgUser_modal — профиль).
function initOrgUserModal() {
    const orgUserModal = document.getElementById('orgUserModal');
    const trigger = document.getElementById('orgUserbutton');
    if (!orgUserModal || !trigger || trigger.dataset.modalBound) return;
    trigger.dataset.modalBound = 'true';
    handleModal(orgUserModal, trigger, orgUserModal.querySelector('.close'));
}

// Шапка таблиц частей 1–3 закрепляется под меню плана, пока таблица не
// закончится; сама таблица по высоте не ограничена.
function syncTableHead() {
    const box = document.querySelector('.table-container');
    const table = box?.querySelector('.main-table');
    const head = table?.tHead;
    if (!head) return;

    // На телефоне разделы плана — внизу экрана, их не считаем.
    // 8 — отступ от меню, такой же, как между самими панелями меню.
    const menuBottom = 8 + Math.max(0, ...Array.from(
        document.querySelectorAll('.fixed-header, .plan-header-bar-wrap, .plan-version-switcher, .header-cont.planed'),
        (el) => el.getBoundingClientRect())
        .filter((rect) => rect.top < window.innerHeight / 2)
        .map((rect) => rect.bottom));

    // На низком экране вся шапка не оставит места строкам — закрепляем
    // только её нижнюю строку с номерами столбцов (+1 — линия над ней).
    const height = head.offsetHeight;
    const cut = window.innerHeight - menuBottom - height < 200 ? height - head.rows[head.rows.length - 1].offsetHeight - 1 : 0;
    const top = menuBottom - cut;
    const boxTop = box.getBoundingClientRect().top;
    const passed = top - boxTop;
    const wide = table.offsetWidth > box.clientWidth + 1;

    box.classList.toggle('is-wide', wide);
    box.classList.toggle('is-stuck', boxTop < menuBottom);
    box.style.setProperty('--head-top', `${top}px`);
    box.style.setProperty('--head-height', `${height}px`);
    head.style.transform = wide && passed > 0
        ? `translateY(${Math.min(passed, table.offsetHeight - height)}px)` : '';
    table.querySelectorAll('tbody:has(> .group-header)').forEach((section) => {
        const shift = Math.min(passed + height - section.offsetTop,
            table.offsetHeight - section.offsetTop - section.offsetHeight);
        section.style.transform = wide && shift > 0 ? `translateY(${shift}px)` : '';
    });
    // Меню полупрозрачное: часть шапки, ушедшую под него, закрываем фоном.
    box.style.setProperty('--head-cut', `${Math.max(0, menuBottom - head.getBoundingClientRect().top)}px`);

    const bar = box.nextElementSibling;
    if (bar?.classList.contains('table-hscroll')) {
        bar.hidden = !wide;
        bar.firstElementChild.style.width = `${table.offsetWidth}px`;
    }
}

window.addEventListener('scroll', syncTableHead, { passive: true });
window.addEventListener('resize', syncTableHead);

function initTableHead() {
    const box = document.querySelector('.table-container');
    const table = box?.querySelector('.main-table');
    if (!table || box.nextElementSibling?.classList.contains('table-hscroll')) return;

    // Полоса прокрутки вбок всегда у нижнего края экрана: иначе за ней
    // пришлось бы листать до конца таблицы.
    const bar = document.createElement('div');
    bar.className = 'table-hscroll';
    bar.setAttribute('aria-hidden', 'true');
    bar.appendChild(document.createElement('div'));
    box.after(bar);
    bar.addEventListener('scroll', () => { box.scrollLeft = bar.scrollLeft; }, { passive: true });
    box.addEventListener('scroll', () => { bar.scrollLeft = box.scrollLeft; }, { passive: true });

    const observer = new ResizeObserver(syncTableHead);
    observer.observe(table);
    observer.observe(box);
    syncTableHead();
}

// Инициализация содержимого страницы (страницы плана: показатели,
// мероприятия, кнопки действий, модалки). Вызывается на DOMContentLoaded
// и после AJAX-перехода между разделами плана (page-nav.js).
function initPlanPageContent() {
    initTableHead();

    const tokencolumnIndicator = document.querySelector('#indicatorsTable')?.dataset?.token;
    if (tokencolumnIndicator) {
        window.planToken = tokencolumnIndicator;
        initEditableHeaders();
    }

    // Обработка отправки editEventeForm (включая перенос значения периодного
    // поля EffCurrYear перед отправкой) теперь выполняется через AJAX внутри
    // PlanEvents.initAjaxForms() — см. ниже, где создаётся window.planEvents.

    if (document.getElementById('indicatorsTable') && document.getElementById('indicators-tbody')) {
        const token = document.getElementById('indicatorsTable')?.dataset?.token;
        if (token) {
            window.planIndicators = new PlanIndicators(token);
        }
    }
    
    // #eventTable рендерится только когда в плане уже ЕСТЬ хотя бы одно
    // мероприятие этого типа (has_events в plan_bp.py) — модалка же
    // "Добавить мероприятие" существует всегда. Раньше PlanEvents (а вместе
    // с ним и AJAX-перехват сабмита формы, см. initAjaxForms) создавался
    // только при наличии таблицы — из-за этого самое первое мероприятие
    // плана отправлялось обычной навигацией браузера, а не через fetch, и
    // прикреплённый файл ТЭО до сервера не доходил (enctype у формы не был
    // указан — см. тот же фикс в шаблоне). Методы рендера таблицы сами
    // по себе no-op, если нужных элементов в DOM нет, поэтому PlanEvents
    // безопасно создавать и без таблицы — только чтобы заработал AJAX-сабмит.
    const addEventForm = document.getElementById('addEventForm');
    if (document.getElementById('eventTable') || addEventForm) {
        const token = document.getElementById('eventTable')?.dataset?.token
            || document.getElementById('plan-token')?.value;
        const eventType = document.getElementById('eventTable')?.dataset?.eventType
            || addEventForm?.querySelector('[name="event_type"]')?.value
            || (window.location.pathname.includes('saving') ? 'saving' : 'increase');
        if (token) {
            window.planEvents = new PlanEvents(token, eventType);
        }
    }

    // sentPlanButton теперь просто ссылка на /plans/plan/send/<token>
    // (plan_tasks.html) — своей логики тут больше нет, см. plan_send.js.

    if (document.getElementById('editPlanButton')) {
        initConfirmModal({
            triggerId: 'editPlanButton',
            formId: 'editPlanForm',
            modalId: 'confirmModal',
            yesId: 'confirmYes',
            noId: 'confirmNo',
            textId: 'modal-text',
            modalText: 'Вы действительно хотите отредактировать данные плана?',
            textSecondId: 'modal-text-second',
            modalTextSecond: 'Это действие нельзя будет отменить.',
            yesText: 'Да, редактировать'
        });
    }

    if (document.getElementById('controlPlanButton')) {
        const form = document.getElementById('controlPlanForm');
        const progress = document.getElementById('planControlProgress');
        progress?.addEventListener('cancel', event => event.preventDefault());
        form?.addEventListener('submit', async event => {
            if (event.defaultPrevented || !progress?.showModal) return;
            event.preventDefault();
            if (progress.open) return;
            progress.showModal();
            const closeProgress = () => progress.close();
            window.addEventListener('pagehide', closeProgress, { once: true });
            try {
                // Проверяем сразу. Переход откладываем, чтобы сообщения сервера
                // отобразились на странице результата, а не в фоновом запросе.
                const [response] = await Promise.all([
                    fetch(form.action, { method: 'POST', body: new FormData(form), redirect: 'manual' }),
                    new Promise(resolve => setTimeout(resolve, 5000)),
                ]);
                if (response.type !== 'opaqueredirect') throw new Error('Unexpected control response');
                if (progress.open && form.isConnected) window.location.reload();
            } catch {
                window.removeEventListener('pagehide', closeProgress);
                if (!progress.open) return;
                progress.close();
                const message = 'Не удалось получить результат контроля. Обновите страницу, чтобы проверить статус плана.';
                if (typeof window.showNotification === 'function') window.showNotification(message, 'error');
                else alert(message);
            }
        });
        const planType = form?.dataset?.planType;
        
        let modalText, modalTextSecond;
        
        if (planType === 'org_small') {
            modalText = 'Вами было указано что вы заполняете план <strong>до 25 тыс. т.</strong>';
            modalTextSecond = 'Вы действительно хотите пройти контроль плана? План сменит статус.';
        } else if (planType === 'org_large') {
            modalText = 'Вами было указано что вы заполняете план <strong>более 25 тыс. т.</strong>';
            modalTextSecond = 'Вы действительно хотите пройти контроль плана? План сменит статус.';
        } else {
            modalText = 'Вы действительно хотите пройти контроль?';
            modalTextSecond = 'План сменит статус.';
        }
        
        initConfirmModal({
            triggerId: 'controlPlanButton',
            formId: 'controlPlanForm',
            modalId: 'confirmModal',
            yesId: 'confirmYes',
            noId: 'confirmNo',
            textId: 'modal-text',
            textSecondId: 'modal-text-second',
            modalText: modalText,
            modalTextSecond: modalTextSecond,
            yesText: 'Да, пройти контроль'
        });
    }

    if (document.querySelector('[data-modal-trigger="deletePlan"]')) {
        initConfirmModal({
            triggerButton: '[data-modal-trigger="deletePlan"]',
            modalId: 'confirmModal',
            yesId: 'confirmYes',
            noId: 'confirmNo',
            textId: 'modal-text',
            modalText: 'Вы уверены, что хотите безвозвратно удалить этот план?',
            textSecondId: 'modal-text-second',
            modalTextSecond: 'Это действие нельзя будет отменить.',
            yesText: 'Да, удалить'
        });
    }

    initDeletePlanConfirmModal();

    // Отправка сообщения больше не требует подтверждения — шлётся сразу по
    // клику/Enter через AJAX (см. plan_actions.html), без промежуточного
    // "Вы действительно хотите отправить?".

    if (document.getElementById('to_deletePlanButton')) {
        initConfirmModal({
            triggerId: 'to_deletePlanButton',
            formId: 'to_deletePlanForm',
            modalId: 'confirmModal',
            yesId: 'confirmYes',
            noId: 'confirmNo',
            textId: 'modal-text',
            modalText: 'Вы действительно хотите сменить статус плана на "Есть ошибки"?',
            textSecondId: 'modal-text-second',
            modalTextSecond: 'План сменит статус для последующего исправления ошибок.',
            yesText: 'Да, есть ошибки'
        });
    }

    if (document.getElementById('confirmPlanButton')) {
        initConfirmModal({
            triggerId: 'confirmPlanButton',
            formId: 'confirmPlanForm',
            modalId: 'confirmModal',
            yesId: 'confirmYes',
            noId: 'confirmNo',
            textId: 'modal-text',
            modalText: 'Вы действительно хотите одобрить план?',
            textSecondId: 'modal-text-second',
            modalTextSecond: 'План сменит статус и не будет подлежать последующей редакции или удалению со всех сторон.',
            yesText: 'Да, одобрить'
        });
    }

    if (document.getElementById('cancelSentPlanButton')) {
        initConfirmModal({
            triggerId: 'cancelSentPlanButton',
            formId: 'cancelsentPlanForm',
            modalId: 'confirmModal',
            yesId: 'confirmYes',
            noId: 'confirmNo',
            textId: 'modal-text',
            modalText: 'Вы действительно хотите отменить отправку плана?',
            textSecondId: 'modal-text-second',
            modalTextSecond: 'План вернётся в статус "В редакции", путь согласования будет прерван.',
            yesText: 'Да, отменить отправку'
        });
    }

    if (document.getElementById('cancel_auditPlanButton')) {
        initConfirmModal({
            triggerId: 'cancel_auditPlanButton',
            formId: 'cancel_auditPlanForm',
            modalId: 'confirmModal',
            yesId: 'confirmYes',
            noId: 'confirmNo',
            textId: 'modal-text',
            modalText: 'Вы действительно хотите отменить изменения в статусе плана?',
            textSecondId: 'modal-text-second',
            modalTextSecond: 'План сменит статус обратно на "На рассмотрении". Отменить изменния можно только в течении 3-ех месяцев.',
            yesText: 'Да, отменить'
        });
    }

    if (document.getElementById('editprofileButton')) {
        initConfirmModal({
            triggerId: 'editprofileButton',
            formId: 'editprofileForm',
            modalId: 'confirmModal',
            yesId: 'confirmYes',
            noId: 'confirmNo',
            textId: 'modal-text',
            modalText: 'Вы действительно хотите отредактировать данные профиля?',
            textSecondId: 'modal-text-second',
            modalTextSecond: 'Это действие нельзя будет отменить.',
            yesText: 'Да, редактировать'
        });

        const editPhoneList = document.getElementById('edit-phone-group-list');
        if (editPhoneList) {
            const editPhoneHidden = document.getElementById('edit-telephone');
            const editAddPhoneBtn = document.getElementById('edit-add-phone-row');
            const editProfileButton = document.getElementById('editprofileButton');

            const editPhoneInput = new PhoneGroupInput(editPhoneList, editPhoneHidden, editAddPhoneBtn, {
                maxCount: 2,
                inputClass: 'app-input',
                onChange: () => {
                    if (editProfileButton) {
                        editProfileButton.disabled = !editPhoneInput.validate();
                    }
                }
            });

            if (editProfileButton) {
                editProfileButton.disabled = !editPhoneInput.validate();
            }
        }
    }

    const ticketsContainer = document.querySelector('.tickets-container');
    if (ticketsContainer) {
        function customSmoothScroll(element, targetPosition, duration = 800) {
            if (!element) return;
            
            const startPosition = element.scrollTop;
            const distance = targetPosition - startPosition;
            let startTime = null;

            function animation(currentTime) {
                if (startTime === null) startTime = currentTime;
                const timeElapsed = currentTime - startTime;
                const progress = Math.min(timeElapsed / duration, 1);
                
                const ease = progress < 0.5 
                    ? 4 * progress * progress * progress 
                    : 1 - Math.pow(-2 * progress + 2, 3) / 2;
                
                element.scrollTop = startPosition + distance * ease;
                
                if (timeElapsed < duration) {
                    requestAnimationFrame(animation);
                }
            }

            requestAnimationFrame(animation);
        }
        
        customSmoothScroll(ticketsContainer, ticketsContainer.scrollHeight);
    }

    
    const addEventModal = document.getElementById('AddEventModal');
    const addEventModal1 = new EventModal('AddEventModal');
    window.addEventModalWizard = addEventModal1;
    if (addEventModal && addEventModal1) {
        handleModal(addEventModal, document.getElementById('AddEventsModalBtn'), addEventModal.querySelector('.close'));
    }

    const editEventModal = document.getElementById('EditEventModal');
    const eventModal = new EventModal('EditEventModal');
    window.editEventModalWizard = eventModal;

    if (editEventModal && eventModal) {
        const tableEditButton = document.getElementById('tableEditButton');
        const contextEditButton = document.getElementById('contextEditButton');
        const closeButton = editEventModal.querySelector('.close');
        
        if (tableEditButton && closeButton) {
            handleModal(editEventModal, tableEditButton, closeButton);
        }
        
        if (contextEditButton && closeButton) {
            handleModal(editEventModal, contextEditButton, closeButton);
        }
    }

    const addIndicatorModal = document.getElementById('AddIndicatorModal');
    const IndicatorModal = new EventModal('AddIndicatorModal');
    window.addIndicatorModalWizard = IndicatorModal;
    if (addIndicatorModal && IndicatorModal) {
        handleModal(addIndicatorModal, document.getElementById('AddIndicatorModalButton'), addIndicatorModal.querySelector('.close'));
    }

    const editIndicatorModal = document.getElementById('EditIndicatorModal');
    if (editIndicatorModal) {
        // Кнопок «Редактировать» может не быть (нет прав / нет таблицы) —
        // раньше handleModal падал на null.
        const closeLink = editIndicatorModal.querySelector('.close');
        ['tableEditButton', 'contextEditButton'].forEach((id) => {
            const btn = document.getElementById(id);
            if (btn && closeLink) handleModal(editIndicatorModal, btn, closeLink);
        });
    }
}

document.addEventListener('DOMContentLoaded', function() {
    initPlanPageContent();
    initPlansListPage();

    // Кнопка «Выйти» — в шапке base.html, вне подменяемого контента.
    if (document.getElementById('logoutButton')) {
        initConfirmModal({
            triggerId: 'logoutButton',
            formId: 'logout_form',
            modalId: 'confirmModal',
            yesId: 'confirmYes',
            noId: 'confirmNo',
            textId: 'modal-text',
            modalText: 'Вы действительно хотите выйти из системы EnPlans?',
            textSecondId: 'modal-text-second',
            modalTextSecond: 'Это действие нельзя будет отменить. Убедитесь, что вы сохранили свою работу.',
            yesText: 'Да, выйти'
        });
    }

    initOrgUserModal();
});
