class PlanStatControl {
    static reportLabels = { '12-tek': '12-ТЭК', '4-tek': '4-ТЭК' };
    static logTabs = { mismatch: 'Не совпадает', missing: 'Нет в плане', other: 'Прочее' };

    constructor(tableId, isRegionManagement, isAdmin) {
        this.table = document.getElementById(tableId);
        if (!this.table) {
            console.error('[STAT CONTROL] table not found', tableId);
            return;
        }
        this.isRegionManagement = isRegionManagement || false;
        this.isAdmin = isAdmin || false;
        
        if (!this.isRegionManagement && !this.isAdmin) {
            console.log('[STAT CONTROL] Access denied - not region management or admin');
            return;
        }
        
        this.tbody = this.table.querySelector('tbody');
        this.organizationId = Number(this.table.dataset.organizationId);
        this.planYear = Number(this.table.dataset.planYear);
        this.tooltipElement = null;
        this.mapping = null;
        this.statData = null;
        this.statYears = [];
        this.natYearColumns = {};
        this.tutYearColumns = {};
        this.logContainer = null;
        this.logs = [];
        this.logTab = null;
        this.comparedCount = 0;
        this.indicatorsEnabled = this.getCookie('stat_indicators_enabled') !== 'false';
        this.logsVisible = this.getCookie('stat_logs_visible') === 'true';
        this.logsLarge = this.getCookie('stat_logs_large') === 'true';
        this.isInitialized = false;
        this.hasStatData = false;
        this.load();
    }

    getCookie(name) {
        const value = '; ' + document.cookie;
        const parts = value.split('; ' + name + '=');
        if (parts.length === 2) return parts.pop().split(';').shift();
        return null;
    }

    setCookie(name, value, days) {
        // Настройки панели — функциональные cookie, только с согласия
        // (cookie.js :: CookieConsent). Без него настройка живёт до
        // перезагрузки страницы.
        if (window.CookieConsent && !window.CookieConsent.allows('functional')) return;
        days = days || 365;
        const date = new Date();
        date.setTime(date.getTime() + (days * 24 * 60 * 60 * 1000));
        document.cookie = name + '=' + value + '; expires=' + date.toUTCString() + '; path=/';
    }

    // group — вкладка окна «Информация» (logTabs). note — строка или части,
    // где каждая вторая (число) выделяется жирным.
    addLog(group, name, note = '', value = '') {
        this.logs.push({ group, name, note, value });
    }

    emptyLogText(group) {
        if (group === 'missing') return 'Все показатели из статистики есть в плане';
        if (group === 'other') return 'Других замечаний нет';
        return this.comparedCount ? 'Все значения совпадают' : 'Показатели не сравнивались, причина на вкладке «Прочее»';
    }

    renderLogs() {
        if (!this.logContainer) return;
        const count = (group) => this.logs.filter(log => log.group === group).length;
        const groups = Object.keys(PlanStatControl.logTabs);
        // Пока вкладку не выбрали, открыта первая, где есть замечания.
        const active = this.logTab || groups.find(count) || groups[0];
        const node = (tag, className, text) => {
            const el = document.createElement(tag);
            el.className = className;
            el.textContent = text;
            return el;
        };

        this.logContainer.querySelectorAll('.stat-log-tab').forEach(tab => {
            tab.setAttribute('aria-pressed', String(tab.dataset.group === active));
            tab.querySelector('span').textContent = count(tab.dataset.group);
        });

        const list = this.logContainer.querySelector('.stat-log-list');
        list.replaceChildren(...this.logs.filter(log => log.group === active).map(log => {
            const row = node('li', 'stat-log-row', '');
            const text = node('div', '', log.name);
            if (log.note) {
                const note = node('div', 'stat-log-note', '');
                note.append(...[].concat(log.note).map((part, i) => (i % 2 ? node('b', '', part) : part)));
                text.append(note);
            }
            row.append(text);
            if (log.value) row.append(node('div', `stat-log-value${active === 'mismatch' ? ' is-diff' : ''}`, log.value));
            return row;
        }));
        if (!list.children.length) list.append(node('li', 'stat-log-empty', this.emptyLogText(active)));
    }

    showLogContainer() {
        if (!this.logContainer) return;
        this.logContainer.classList.remove('hidden');
        this.logContainer.style.display = 'block';
        void this.logContainer.offsetWidth;
        this.logContainer.classList.add('visible');
        this.logsVisible = true;
        this.setCookie('stat_logs_visible', 'true');
        this.setLogSwitch(true);
    }

    hideLogContainer() {
        if (!this.logContainer) return;
        this.logContainer.classList.remove('visible');
        this.logContainer.classList.add('hidden');
        setTimeout(() => {
            // Успели включить снова, пока окно исчезало.
            if (this.logsVisible) return;
            this.logContainer.style.display = 'none';
            this.logContainer.classList.remove('hidden');
        }, 300);
        this.logsVisible = false;
        this.setCookie('stat_logs_visible', 'false');
        this.setLogSwitch(false);
    }

    setLogSwitch(on) {
        const logSwitch = document.getElementById('statLogToggleBtn');
        if (logSwitch) logSwitch.checked = on;
    }

    // Содержимое страницы: при переходе без перезагрузки (page-nav.js) окна
    // исчезают вместе с ней, а не копятся в body.
    pageRoot() {
        return this.table.closest('#page-content') || document.body;
    }

    createLogContainer() {
        if (this.logContainer) return;
        
        this.logContainer = document.createElement('div');
        this.logContainer.className = 'stat-log-popup';
        this.logContainer.style.display = 'none';
        
        this.logContainer.innerHTML = `
            <div class="stat-log-header">
                <span class="stat-log-title">Информация</span>
                <button type="button" class="stat-log-size-btn">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path class="stat-log-size-grow" d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>
                        <path class="stat-log-size-shrink" d="M19 11h-6V5M13 11l7-7M5 13h6v6M11 13l-7 7"/>
                    </svg>
                </button>
                <button type="button" class="stat-log-clear-btn" title="Закрыть" aria-label="Закрыть">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M18 6L6 18"/>
                        <path d="M6 6L18 18"/>
                    </svg>
                </button>
            </div>
            <div class="stat-log-tabs">
                ${Object.entries(PlanStatControl.logTabs).map(([group, label]) => `
                    <button type="button" class="stat-log-tab" data-group="${group}">${label} <span></span></button>
                `).join('')}
            </div>
            <ul class="stat-log-list" tabindex="0"></ul>
        `;
        
        this.pageRoot().appendChild(this.logContainer);
        
        const clearBtn = this.logContainer.querySelector('.stat-log-clear-btn');
        clearBtn.addEventListener('click', () => {
            this.hideLogContainer();
        });
        this.logContainer.querySelector('.stat-log-size-btn').addEventListener('click', () => {
            this.setLogSize(!this.logsLarge);
            this.setCookie('stat_logs_large', String(this.logsLarge));
        });
        this.setLogSize(this.logsLarge);
        this.logContainer.querySelectorAll('.stat-log-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                this.logTab = tab.dataset.group;
                this.renderLogs();
                this.logContainer.querySelector('.stat-log-list').scrollTop = 0;
            });
        });
    }

    setLogSize(large) {
        this.logsLarge = large;
        this.logContainer.classList.toggle('is-large', large);
        const button = this.logContainer.querySelector('.stat-log-size-btn');
        button.title = large ? 'Уменьшить окно' : 'Увеличить окно';
        button.setAttribute('aria-label', button.title);
    }

    initUI() {
        const logSwitch = document.getElementById('statLogToggleBtn');
        if (logSwitch) {
            // Окно было открыто в прошлый раз — открываем снова.
            if (this.logsVisible) this.showLogContainer();
            logSwitch.disabled = false;
            logSwitch.addEventListener('change', () => {
                if (logSwitch.checked) this.showLogContainer();
                else this.hideLogContainer();
            });
        }

        const indicatorSwitch = document.getElementById('statIndicatorToggleBtn');
        if (!indicatorSwitch) return;
        const emptyHint = document.getElementById('statIndicatorEmpty');
        if (emptyHint) emptyHint.hidden = this.hasStatData;
        if (!this.hasStatData) return;
        indicatorSwitch.checked = this.indicatorsEnabled;
        indicatorSwitch.disabled = false;
        indicatorSwitch.addEventListener('change', () => {
            this.indicatorsEnabled = indicatorSwitch.checked;
            this.setCookie('stat_indicators_enabled', String(this.indicatorsEnabled));
            this.toggleIndicators(this.indicatorsEnabled);
        });
    }

    toggleIndicators(enabled) {
        const indicators = document.querySelectorAll('.stat-indicator');
        indicators.forEach(ind => {
            ind.style.display = enabled ? 'block' : 'none';
        });
        // Drives both the red background (existing CSS) and the red text
        // (#indicatorsTable.stat-indicators-on .stat-cell.mismatch) from a
        // single class, so a mismatch's number is only red when the red
        // background/indicator dot is actually visible — otherwise it's
        // plain black, still clickable and still logged.
        this.table.classList.toggle('stat-indicators-on', enabled);
        if (enabled) {
            document.querySelectorAll('.stat-cell.match, .stat-cell.mismatch').forEach(el => {
                el.style.backgroundColor = '';
            });
        } else {
            document.querySelectorAll('.stat-cell.match, .stat-cell.mismatch').forEach(el => {
                el.style.backgroundColor = 'transparent';
            });
        }
    }

    async load() {
        try {
            const response = await fetch(`/api/stat-data/${this.organizationId}`);
            const data = await response.json();
            
            await this.waitForTableReady();
            this.createLogContainer();
            
            if (!data.success) {
                console.error('stat error', data.message);
                this.hasStatData = false;
                this.addLog('other', 'Статистика по этой организации не загружена');
                this.initUI();
                this.renderLogs();
                return;
            }
            
            this.hasStatData = true;
            this.mapping = data.mapping;
            this.statData = data.data;
            this.statPeriods = data.periods || {};
            this.statYears = data.years.map(Number).filter(y => y < this.planYear);
            
            this.buildYearColumns();
            this.initUI();
            this.check();
            this.toggleIndicators(this.indicatorsEnabled);
            this.isInitialized = true;
        } catch (e) {
            console.error('[STAT CONTROL] load error', e);
            this.hasStatData = false;
            this.addLog('other', 'Не удалось загрузить статистику', 'Обновите страницу');
            await this.waitForTableReady();
            this.createLogContainer();
            this.initUI();
            this.renderLogs();
        }
    }

    waitForTableReady() {
        return new Promise((resolve) => {
            const checkTable = () => {
                if (!this.table.isConnected) return;
                const rows = this.tbody?.querySelectorAll('tr') || [];
                const hasRealRows = rows.length > 0 && !rows[0].textContent.includes('loading-spinner');
                const hasDataCode = rows.length > 0 && rows[0].dataset.code !== undefined;
                
                if (hasRealRows && hasDataCode) {
                    resolve();
                } else {
                    setTimeout(checkTable, 300);
                }
            };
            checkTable();
        });
    }

    buildYearColumns() {
        // Для каждого прогнозного года запоминаем ОБА индекса ячейки в
        // <tbody> — "в нат. велич." и соседний с ним "в т у.т.". У строк
        // <tbody> перед этими столбцами есть один служебный скрытый <td>
        // (порядковый номер), которого нет в самой последней строке
        // заголовка — поэтому номер столбца из заголовка ("3" = "в нат.
        // велич." года 1) без изменений даёт нужный индекс ячейки в
        // <tbody>: cells[3] в теле — это и есть "в нат. велич.", а
        // cells[4] — "в т у.т." того же года.
        this.natYearColumns = {};
        this.tutYearColumns = {};

        const headerRow = this.table.querySelector('thead tr:last-child');
        if (!headerRow) {
            console.warn('[STAT CONTROL] no header row with column numbers');
            return;
        }

        const ths = headerRow.querySelectorAll('th');

        ths.forEach((th) => {
            const colNumber = parseInt(th.textContent.trim());
            if (isNaN(colNumber)) return;

            let year = null;
            if (colNumber === 3) year = this.planYear - 2;
            else if (colNumber === 5) year = this.planYear - 1;
            else if (colNumber === 7) year = this.planYear;

            if (year !== null) {
                this.natYearColumns[year] = colNumber + 1;
                this.tutYearColumns[year] = colNumber + 2;
            }
        });
    }

    check() {
        // Проверка идёт заново и после правки показателя — без повторов.
        this.logs = [];
        this.comparedCount = 0;
        const years = this.statYears.filter(year => this.natYearColumns[year] !== undefined);
        if (years.length === 0) {
            this.addLog('other', `В статистике нет данных за ${this.planYear - 2} и ${this.planYear - 1} годы`);
        }
        this.logSkippedReports(years);

        Object.entries(this.mapping).forEach(([planCode, mappingItem]) => {
            const fullName = (mappingItem.name || planCode).replace(/,?\s*в том числе:?\s*$/i, '');
            const indicatorName = fullName.charAt(0).toUpperCase() + fullName.slice(1);
            const planRows = this.findPlanRows(planCode);
            const planTr = planRows[0];
            if (!planTr) {
                // Без числа в статистике показателю и незачем быть в плане.
                years.filter(year => this.isComparable(year, mappingItem.report)).forEach(year => {
                    const value = this.getStatValue(year, mappingItem);
                    if (!value) return;
                    this.addLog('missing', indicatorName, this.sourceText(mappingItem.report, year),
                        `${value.toLocaleString('ru-RU', { maximumFractionDigits: 3 })} ${mappingItem.unit || ''}`.trim());
                });
                return;
            }

            // Со статотчётностью (4-тэк/12-тэк) сравнивается значение в
            // "родной" единице измерения показателя. Если сама единица —
            // "т у.т." или "%" (у неё нет отдельной натуральной величины,
            // столбец "в нат. велич." для таких строк показывает "x" —
            // см. indicator-calc.js), сравниваем по столбцу "в т у.т.";
            // для остальных единиц (тонн, тыс. куб. м, тыс. кВт·ч, Гкал
            // и т.п.) — как и раньше, по "в нат. велич.".
            const unitName = this.getUnitName(planTr);
            const isTutUnit = isTutOrPercentUnit(unitName);
            const columns = isTutUnit ? this.tutYearColumns : this.natYearColumns;

            years.forEach(year => {
                if (!this.isComparable(year, mappingItem.report)) return;
                const column = columns[year];
                this.comparedCount += 1;

                // Один вид топлива может стоять в плане несколькими
                // строками — со статистикой сравнивается их сумма.
                const planCells = planRows.map(row => this.getCellValue(row, column));
                const planCell = {
                    value: Number(planCells.reduce((sum, cell) => sum + cell.value, 0).toFixed(3)),
                    decimals: Math.max(...planCells.map(cell => cell.decimals)),
                };
                const statValue = this.getStatValue(year, mappingItem);

                planRows.forEach((row, index) => {
                    this.paint(row, column, planCell, statValue, year, indicatorName, mappingItem.report, planRows.length, index === 0);
                });
            });
        });

        this.renderLogs();
    }

    // Сравнивать можно только загруженный отчёт за полный год: иначе все
    // показатели выглядели бы расхождением.
    isComparable(year, report) {
        return Boolean(this.statData[year]?.[report]) && !this.statPeriods[year]?.[report];
    }

    logSkippedReports(years) {
        years.forEach(year => {
            Object.entries(PlanStatControl.reportLabels).forEach(([report, label]) => {
                if (this.isComparable(year, report)) return;
                const period = this.statPeriods[year]?.[report];
                if (period) this.addLog('other', `${label} за ${year} год не сравнивается`, `Загружен только за ${period}`);
                else this.addLog('other', `${label} за ${year} год не загружен`);
            });
        });
    }

    sourceText(report, year) {
        return `${PlanStatControl.reportLabels[report] || report}, ${year}\u00a0г.`;
    }

    formatNumber(value, decimals) {
        return value.toLocaleString('ru-RU', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    }

    formatDiff(plan, stat, decimals) {
        const diff = plan - stat;
        return (diff > 0 ? '+' : '−') + this.formatNumber(Math.abs(diff), decimals);
    }

    getUnitName(row) {
        const cells = row.querySelectorAll('td');
        return cells[3] ? cells[3].textContent.trim() : '';
    }

    findPlanRows(code) {
        return Array.from(this.tbody?.querySelectorAll('tr') || [])
            .filter(row => String(row.dataset.code) === String(code));
    }

    getStatValue(year, mappingItem) {
        const reportType = mappingItem.report;
        const values = this.statData[year]?.[reportType];
        if (!values) return 0;
        
        let result = 0;
        let total = 0;
        
        if (mappingItem.row.includes('+')) {
            const rows = mappingItem.row.split('+');
            rows.forEach(row => {
                const found = values.find(x => String(x.row) === String(row.trim()) && String(x.column) === String(mappingItem.col));
                if (found) total += Number(found.value);
            });
        } else {
            const found = values.find(x => String(x.row) === String(mappingItem.row) && String(x.column) === String(mappingItem.col));
            if (found) total = Number(found.value);
        }
        
        if (mappingItem.subtract && mappingItem.subtract.length > 0) {
            let subtract = 0;
            mappingItem.subtract.forEach(sub => {
                const [row, col] = sub.split('_');
                const found = values.find(x => String(x.row) === String(row) && String(x.column) === String(col));
                if (found) subtract += Number(found.value);
            });
            result = total - subtract;
        } else {
            result = total;
        }
        
        return Math.round(result * 1000) / 1000;
    }

    getCellValue(row, column) {
        const cells = row.querySelectorAll('td');
        const cell = cells[column];
        if (!cell) return { value: 0, decimals: 0 };
        const text = cell.textContent.trim();
        const fractionMatch = text.match(/,(\d+)/);
        return {
            value: this.normalize(text),
            // сколько знаков после запятой реально показано в плане —
            // округляем статистику до той же точности перед сравнением
            // (иначе, например, план "487" т.к. отображается с округлением
            // до целых, никогда бы не совпал со статистикой "487,5")
            decimals: fractionMatch ? fractionMatch[1].length : 0,
        };
    }

    normalize(value) {
        if (!value || value === 'x' || value === 'X') return 0;
        return Number(String(value).replace(/\s/g, '').replace(',', '.'));
    }

    paint(row, column, planCell, stat, year, indicatorName, report, rowCount, log = true) {
        const cells = row.querySelectorAll('td');
        const cell = cells[column];
        if (!cell) return;

        const plan = planCell.value;
        const statRounded = Number(stat.toFixed(planCell.decimals));

        cell.style.position = 'relative';
        cell.removeAttribute('title');

        const existingIndicator = cell.querySelector('.stat-indicator');
        if (existingIndicator) {
            existingIndicator.remove();
        }

        const indicator = document.createElement('div');
        indicator.className = 'stat-indicator';
        cell.appendChild(indicator);

        if (Number(plan) === statRounded) {
            cell.classList.add('stat-cell', 'match');
            cell.classList.remove('mismatch');
            indicator.title = 'Совпадает';
        } else {
            cell.classList.add('stat-cell', 'mismatch');
            cell.classList.remove('match');

            if (log) {
                const { decimals } = planCell;
                this.addLog('mismatch', indicatorName,
                    ['План ', this.formatNumber(plan, decimals), ', статистика ', this.formatNumber(statRounded, decimals), `. ${this.sourceText(report, year)}`],
                    this.formatDiff(plan, statRounded, decimals));
            }

            const showTooltip = (e) => {
                this.showTooltip({ stat: statRounded, plan, decimals: planCell.decimals, year, report, rowCount }, e);
            };
            
            const updatePosition = (e) => {
                this.updateTooltipPosition(e);
            };
            
            const hideTooltip = () => {
                this.hideTooltip();
            };
            
            cell.removeEventListener('mouseenter', showTooltip);
            cell.removeEventListener('mousemove', updatePosition);
            cell.removeEventListener('mouseleave', hideTooltip);
            
            cell.addEventListener('mouseenter', showTooltip);
            cell.addEventListener('mousemove', updatePosition);
            cell.addEventListener('mouseleave', hideTooltip);
        }
        
        if (!this.indicatorsEnabled) {
            indicator.style.display = 'none';
        }
    }

    createTooltip() {
        if (this.tooltipElement) return;
        this.tooltipElement = document.createElement('div');
        this.tooltipElement.className = 'stat-tooltip';
        this.tooltipElement.innerHTML = `
            <div class="stat-tooltip-main">
                <span>По статистике <b data-stat="value"></b></span>
                <span class="stat-tooltip-diff" data-stat="diff"></span>
            </div>
            <div class="stat-tooltip-note" data-stat="total"></div>
            <div class="stat-tooltip-note" data-stat="source"></div>
        `;
        this.pageRoot().appendChild(this.tooltipElement);
    }

    // Название показателя и число плана не повторяем: они видны в таблице.
    // Исключение — топливо, записанное несколькими строками: сверяется сумма.
    showTooltip({ stat, plan, decimals, year, report, rowCount }, event) {
        this.createTooltip();
        const set = (name, text) => { this.tooltipElement.querySelector(`[data-stat="${name}"]`).textContent = text; };

        const diff = plan - stat;
        let diffText = this.formatDiff(plan, stat, decimals);
        if (stat) {
            const percent = Math.abs(diff / stat) * 100;
            diffText += percent < 0.05
                ? ' (менее 0,1 %)'
                : ` (${diff > 0 ? '+' : '−'}${percent.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} %)`;
        }
        set('value', this.formatNumber(stat, decimals));
        set('diff', diffText);
        set('total', rowCount > 1 ? `В плане всего: ${this.formatNumber(plan, decimals)}` : '');
        set('source', this.sourceText(report, year));

        this.tooltipElement.style.display = 'block';
        this.updateTooltipPosition(event);
    }

    // Справа от ячейки, по её середине: соседние строки столбца остаются
    // видны. Не помещается — слева.
    updateTooltipPosition(event) {
        if (!this.tooltipElement) return;
        const cell = event.currentTarget.getBoundingClientRect();
        const { width, height } = this.tooltipElement.getBoundingClientRect();
        const gap = 6;
        const left = cell.right + gap + width > window.innerWidth ? cell.left - gap - width : cell.right + gap;
        const top = cell.top + (cell.height - height) / 2;
        this.tooltipElement.style.left = `${Math.max(gap, left)}px`;
        this.tooltipElement.style.top = `${Math.max(gap, Math.min(top, window.innerHeight - height - gap))}px`;
    }

    hideTooltip() {
        if (this.tooltipElement) {
            this.tooltipElement.style.display = 'none';
        }
    }

    // Таблица показателей теперь обновляется без перезагрузки страницы
    // (см. PlanIndicators в indicator-calc.js) — renderIndicatorsTable()
    // каждый раз пересоздаёт все <tr> заново, стирая индикаторы/классы,
    // которые paint() расставил на старых узлах. Вызывается извне после
    // такого обновления, чтобы перерисовать сравнение на новых строках.
    refresh() {
        if (!this.hasStatData || !this.isInitialized) return;
        this.check();
    }
}

document.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
        const tbody = document.querySelector('#indicators-tbody');
        const rows = tbody?.querySelectorAll('tr');
        const table = document.getElementById('indicatorsTable');
        const isRegionManagement = table?.dataset?.isRegionManagement === 'true';
        const isAdmin = table?.dataset?.isAdmin === 'true';

        if (rows && rows.length > 0 && rows[0].dataset.code) {
            window.planStatControl = new PlanStatControl('indicatorsTable', isRegionManagement, isAdmin);
        } else {
            setTimeout(() => {
                window.planStatControl = new PlanStatControl('indicatorsTable', isRegionManagement, isAdmin);
            }, 1000);
        }
    }, 500);
});