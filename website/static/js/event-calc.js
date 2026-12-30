class EventModalManager {
    constructor() {
        this.EditEventModal = document.getElementById('EditEventModal');
        this.AddEventModal = document.getElementById('AddEventModal');
        this.planUsdRate = null;
        this.costPerToeUsd = null;
        this.ratesLoaded = false;
        this.ratesLoading = false;
        this.debug = false;
        
        this.updateCalculations = this.updateCalculations.bind(this);
        this.onRowClick = this.onRowClick.bind(this);
        this.step2NextHandler = this.step2NextHandler.bind(this);
        this.step3BackHandler = this.step3BackHandler.bind(this);
        this.searchHandler = this.searchHandler.bind(this);
        this.directionRowClickHandler = this.directionRowClickHandler.bind(this);
        
        if (this.AddEventModal) {
            this.initAddEventModal();
        }
    }

    log(...args) {
        if (this.debug) {
            console.log('[EventModalManager]', ...args);
        }
    }

    formatNumber(value, decimalPlaces = 2) {
        if (isNaN(value) || value === null || value === '') {
            if (decimalPlaces === 0) return '0';
            if (decimalPlaces === 1) return '0,0';
            return '0,00';
        }
        if (decimalPlaces === 0) return groupDigits(Math.round(value));
        return groupDigits(value.toFixed(decimalPlaces === 1 ? 1 : 2).replace('.', ','));
    }

    parseNumber(value) {
        if (!value) return 0;
        const str = value.toString().replace(/\s/g, '');
        if (str === '') return 0;
        return parseFloat(str.replace(',', '.')) || 0;
    }

    getActiveRow() {
        let activeRow = document.querySelector('.rows .active-row');
        if (!activeRow) {
            const allRowsContainers = document.querySelectorAll('.rows');
            for (const container of allRowsContainers) {
                const row = container.querySelector('.active-row');
                if (row) {
                    activeRow = row;
                    break;
                }
            }
        }
        return activeRow;
    }

    getPlanToken() {
        const hiddenToken = document.getElementById('plan-token');
        if (hiddenToken && hiddenToken.value) {
            return hiddenToken.value;
        }

        const eventTable = document.getElementById('eventTable');
        if (eventTable && eventTable.dataset.token) {
            return eventTable.dataset.token;
        }

        const modalForm = document.querySelector('#AddEventModal form');
        if (modalForm) {
            const actionUrl = modalForm.getAttribute('action');
            if (actionUrl) {
                const match = actionUrl.match(/\/create-event\/([a-zA-Z0-9]+)/);
                if (match && match[1]) {
                    return match[1];
                }
            }
        }

        return null;
    }

    getPeriodNameByCode(code) {
        const names = {
            '0001': 'Январь-Март',
            '0002': 'Январь-Июнь',
            '0003': 'Январь-Сентябрь',
            '0004': 'Январь-Декабрь'
        };
        return names[code] || code;
    }

    displayRates(usdRate, costPerToe) {
        const usdDisplay = document.getElementById('usd-rate-display');
        const costDisplay = document.getElementById('cost-per-toe-display');
        const editUsdDisplay = document.getElementById('edit-usd-rate-display');
        const editCostDisplay = document.getElementById('edit-cost-per-toe-display');
        
        const displayValue = (element, value, isUsd = false) => {
            if (!element) return;
            if (value !== null && value !== undefined && value > 0) {
                if (isUsd) {
                    element.textContent = value.toFixed(4).replace('.', ',');
                } else {
                    element.textContent = value.toFixed(2).replace('.', ',');
                }
            } else {
                element.textContent = '--';
            }
        };

        displayValue(usdDisplay, usdRate, true);
        displayValue(costDisplay, costPerToe, false);
        displayValue(editUsdDisplay, usdRate, true);
        displayValue(editCostDisplay, costPerToe, false);
    }

    async fetchPlanRates() {
        if (this.ratesLoading) return false;
        this.ratesLoading = true;

        try {
            const token = this.getPlanToken();
            if (!token) {
                this.displayRates(null, null);
                this.ratesLoaded = false;
                this.ratesLoading = false;
                return false;
            }

            const url = `/api/plan-rates/${token}`;
            const response = await fetch(url);
            
            if (!response.ok) {
                this.displayRates(null, null);
                this.ratesLoaded = false;
                this.ratesLoading = false;
                return false;
            }

            const data = await response.json();

            if (data.success) {
                this.planUsdRate = data.usd_rate && data.usd_rate > 0 ? data.usd_rate : null;
                this.costPerToeUsd = data.cost_per_toe_usd && data.cost_per_toe_usd > 0 ? data.cost_per_toe_usd : null;

                if (this.planUsdRate === null && this.costPerToeUsd === null) {
                    this.displayRates(null, null);
                    this.ratesLoaded = false;
                    this.ratesLoading = false;
                    return false;
                }

                this.displayRates(this.planUsdRate, this.costPerToeUsd);
                this.ratesLoaded = true;
                this.ratesLoading = false;
                this.updateCalculations();
                return true;
            } else {
                this.displayRates(null, null);
                this.ratesLoaded = false;
                this.ratesLoading = false;
                return false;
            }
        } catch (error) {
            this.displayRates(null, null);
            this.ratesLoaded = false;
            this.ratesLoading = false;
            return false;
        }
    }

    getSelectedDirectionType() {
        const selectedRow = document.querySelector('#AddEventModal .modal-table-main tbody tr.active-row');
        if (!selectedRow) return null;
        
        const economCheckbox = selectedRow.querySelector('td:nth-child(5) input');
        const increaseCheckbox = selectedRow.querySelector('td:nth-child(6) input');
        
        const isEconom = economCheckbox?.checked || false;
        const isIncrease = increaseCheckbox?.checked || false;
        
        if (isEconom && isIncrease) return 'double';
        if (isEconom) return 'econom';
        if (isIncrease) return 'increase';
        return null;
    }

    getSelectedDirectionCode() {
        const selectedRow = document.querySelector('#AddEventModal .modal-table-main tbody tr.active-row');
        if (!selectedRow) return null;
        const codeCell = selectedRow.querySelector('td:nth-child(2)');
        return codeCell ? codeCell.textContent.trim() : null;
    }

    showEffCurrYearWarning(message) {
        let warningSpan = document.getElementById('eff-curr-year-warning');
        
        if (!warningSpan) {
            const effCurrYearInput = document.querySelector('#AddEventModal input[name="EffCurrYear"]');
            if (effCurrYearInput && effCurrYearInput.parentNode) {
                const parentDiv = effCurrYearInput.parentNode;
                const relativeDiv = parentDiv.querySelector('.position-relative');
                
                if (relativeDiv) {
                    warningSpan = document.createElement('span');
                    warningSpan.id = 'eff-curr-year-warning';
                    warningSpan.className = 'text-danger small mt-1';
                    warningSpan.style.display = 'none';
                    warningSpan.style.fontSize = '12px';
                    warningSpan.style.marginTop = '5px';
                    relativeDiv.appendChild(warningSpan);
                } else {
                    warningSpan = document.createElement('span');
                    warningSpan.id = 'eff-curr-year-warning';
                    warningSpan.className = 'text-danger small';
                    warningSpan.style.display = 'none';
                    warningSpan.style.fontSize = '12px';
                    warningSpan.style.marginTop = '5px';
                    warningSpan.style.color = '#dc3545';
                    effCurrYearInput.insertAdjacentElement('afterend', warningSpan);
                }
            }
        }
        
        if (warningSpan) {
            warningSpan.textContent = message || 'Эффект в текущем году не может превышать общий эффект';
            warningSpan.style.display = 'block';
            
            setTimeout(() => {
                if (warningSpan) {
                    warningSpan.style.display = 'none';
                }
            }, 4000);
        }
    }

    validateEffCurrYear() {
        const effTutInput = document.querySelector('#AddEventModal input[name="EffTut"]');
        const effCurrYearInput = document.querySelector('#AddEventModal input[name="EffCurrYear"]');
        const warningSpan = document.getElementById('eff-curr-year-warning');
        
        if (!effTutInput || !effCurrYearInput) return;
        
        const effTut = this.parseNumber(effTutInput.value);
        let effCurrYear = this.parseNumber(effCurrYearInput.value);
        
        if (effCurrYear > effTut) {
            effCurrYear = effTut;
            effCurrYearInput.value = this.formatNumber(effCurrYear, 2);
            
            if (warningSpan) {
                warningSpan.textContent = `Эффект в текущем году (${this.formatNumber(effCurrYear, 2)} т у.т.) не может превышать общий эффект (${this.formatNumber(effTut, 2)} т у.т.)`;
                warningSpan.style.display = 'block';
            }
            
            effCurrYearInput.classList.add('is-invalid');
            setTimeout(() => {
                if (warningSpan) {
                    warningSpan.style.display = 'none';
                }
                effCurrYearInput.classList.remove('is-invalid');
            }, 7000);
        } else {
            if (warningSpan) {
                warningSpan.style.display = 'none';
            }
            effCurrYearInput.classList.remove('is-invalid');
        }
    }

    validateObchVolumeFin() {
        const obchVolumeFinInput = document.querySelector('#AddEventModal input[name="ObchVolumeFin"]');
        const volumeFinCurrentYearInput = document.querySelector('#AddEventModal input[name="VolumeFinCurrentYear"]');
        const warningSpan = document.getElementById('obch-volume-fin-warning');
        
        if (!obchVolumeFinInput || !volumeFinCurrentYearInput) return;
        
        const obchVolumeFin = this.parseNumber(obchVolumeFinInput.value);
        const volumeFinCurrentYear = this.parseNumber(volumeFinCurrentYearInput.value);
        
        if (obchVolumeFin < volumeFinCurrentYear) {
            obchVolumeFinInput.value = this.formatNumber(volumeFinCurrentYear, 0);
            
            if (warningSpan) {
                warningSpan.textContent = `Общий объем финансирования (${this.formatNumber(obchVolumeFin, 0)} руб.) не может быть меньше объема финансирования в текущем году (${this.formatNumber(volumeFinCurrentYear, 0)} руб.)`;
                warningSpan.style.display = 'block';
            }
            
            obchVolumeFinInput.classList.add('is-invalid');
            setTimeout(() => {
                if (warningSpan) {
                    warningSpan.style.display = 'none';
                }
                obchVolumeFinInput.classList.remove('is-invalid');
            }, 7000);
        } else {
            if (warningSpan) {
                warningSpan.style.display = 'none';
            }
            obchVolumeFinInput.classList.remove('is-invalid');
        }
    }

    updateFinancingFieldsReadonly(isDouble, eventType, directionCode) {
        const budgetFields = ['BudgetState', 'BudgetRep', 'BudgetLoc', 'BudgetOther', 'MoneyOwn', 'MoneyLoan', 'MoneyOther'];
        const VolumeFinCurrentYearInput = document.querySelector('#AddEventModal input[name="VolumeFinCurrentYear"]');
        const paybackInput = document.querySelector('#AddEventModal input[name="Payback"]');
        const ObchVolumeFinInput = document.querySelector('#AddEventModal input[name="ObchVolumeFin"]');
        const effRubInput = document.querySelector('#AddEventModal input[name="EffRub"]');
        // [3] Код 1013 в Части 2 — графы 7 (EffRub) и 10 (Payback) заполняются
        // напрямую юрлицом, не по формуле. [4] В Части 3 графа 10 — тоже
        // всегда вручную, для всех направлений.
        const isManualEffRub = eventType === 'saving' && directionCode === '1013';
        
        if (isDouble && eventType === 'saving') {
            budgetFields.forEach(fieldName => {
                const input = document.querySelector(`#AddEventModal input[name="${fieldName}"]`);
                if (input) {
                    input.value = '0';
                    input.readOnly = true;
                    input.disabled = true;
                }
            });
            if (VolumeFinCurrentYearInput) {
                VolumeFinCurrentYearInput.value = '0';
                VolumeFinCurrentYearInput.readOnly = true;
            }
            if (paybackInput) {
                paybackInput.value = '0,0';
                paybackInput.readOnly = true;
            }
            if (ObchVolumeFinInput) {
                ObchVolumeFinInput.value = '0';
                ObchVolumeFinInput.readOnly = true;
            }
            if (effRubInput) {
                effRubInput.readOnly = true;
            }
        } else if (isDouble && eventType === 'increase') {
            budgetFields.forEach(fieldName => {
                const input = document.querySelector(`#AddEventModal input[name="${fieldName}"]`);
                if (input) {
                    input.readOnly = false;
                    input.disabled = false;
                }
            });
            if (VolumeFinCurrentYearInput) {
                VolumeFinCurrentYearInput.readOnly = true;
            }
            if (paybackInput) {
                paybackInput.readOnly = true;
            }
            if (ObchVolumeFinInput) {
                ObchVolumeFinInput.readOnly = false;
                ObchVolumeFinInput.disabled = false;
            }
            if (effRubInput) {
                effRubInput.readOnly = false;
            }
        } else {
            budgetFields.forEach(fieldName => {
                const input = document.querySelector(`#AddEventModal input[name="${fieldName}"]`);
                if (input) {
                    input.readOnly = false;
                    input.disabled = false;
                }
            });
            if (VolumeFinCurrentYearInput) {
                VolumeFinCurrentYearInput.readOnly = true;
            }
            if (paybackInput) {
                paybackInput.readOnly = !(isManualEffRub || eventType === 'increase');
            }
            if (ObchVolumeFinInput) {
                ObchVolumeFinInput.readOnly = false;
                ObchVolumeFinInput.disabled = false;
            }
            if (effRubInput) {
                effRubInput.readOnly = !(eventType === 'increase' || isManualEffRub);
            }
        }
    }

    updateCalculations() {
        // readOnly-переключение и ветки Части 3 / кода 1013 ниже не зависят
        // от курса валют (графы 7/10 там заполняются вручную) — раньше весь
        // метод выходил сразу, если курсы ещё не загрузились (например, у
        // совсем нового плана, когда добавляется самое первое мероприятие),
        // и поле "срок окупаемости" так и оставалось readonly навсегда.
        // Поэтому проверка курсов перенесена ниже, к тем веткам, которым
        // они реально нужны (формулы графы 7/9 для обычной Части 2).
        this.validateEffCurrYear();
        this.validateObchVolumeFin();

        const eventTypeInput = document.querySelector('#AddEventModal input[name="event_type"]');
        const eventType = eventTypeInput ? eventTypeInput.value : null;

        const directionType = this.getSelectedDirectionType();
        const isDouble = (directionType === 'double');
        const directionCode = this.getSelectedDirectionCode();
        const isManualEffRub = eventType === 'saving' && directionCode === '1013';

        this.updateFinancingFieldsReadonly(isDouble, eventType, directionCode);

        if (eventType === 'increase') {
            const budgetState = this.parseNumber(document.querySelector('#AddEventModal input[name="BudgetState"]')?.value);
            const budgetRep = this.parseNumber(document.querySelector('#AddEventModal input[name="BudgetRep"]')?.value);
            const budgetLoc = this.parseNumber(document.querySelector('#AddEventModal input[name="BudgetLoc"]')?.value);
            const budgetOther = this.parseNumber(document.querySelector('#AddEventModal input[name="BudgetOther"]')?.value);
            const moneyOwn = this.parseNumber(document.querySelector('#AddEventModal input[name="MoneyOwn"]')?.value);
            const moneyLoan = this.parseNumber(document.querySelector('#AddEventModal input[name="MoneyLoan"]')?.value);
            const moneyOther = this.parseNumber(document.querySelector('#AddEventModal input[name="MoneyOther"]')?.value);

            const VolumeFinCurrentYear = budgetState + budgetRep + budgetLoc + budgetOther + moneyOwn + moneyLoan + moneyOther;

            const VolumeFinCurrentYearInput = document.querySelector('#AddEventModal input[name="VolumeFinCurrentYear"]');
            if (VolumeFinCurrentYearInput) {
                VolumeFinCurrentYearInput.value = this.formatNumber(VolumeFinCurrentYear, 0);
            }

            const effRubInput = document.querySelector('#AddEventModal input[name="EffRub"]');
            if (effRubInput) {
                effRubInput.readOnly = false;
            }

            // [4] Графа 10 (срок окупаемости) в Части 3 заполняется юрлицом
            // напрямую для всех направлений — авторасчёт больше не
            // перезаписывает значение (readOnly уже снят в
            // updateFinancingFieldsReadonly выше), и ни эта ветка, ни она не
            // зависят от курса валют, поэтому работают с самого первого
            // мероприятия, даже пока курсы ещё не подгрузились.
            return;
        }

        if (isManualEffRub) {
            // [3] Код 1013 — графы 7 и 10 вводятся юрлицом напрямую,
            // авторасчёт их не трогает, курсы валют тут не нужны.
            const effRubInput = document.querySelector('#AddEventModal input[name="EffRub"]');
            const paybackInput = document.querySelector('#AddEventModal input[name="Payback"]');
            if (effRubInput) effRubInput.readOnly = false;
            if (paybackInput) paybackInput.readOnly = false;
            return;
        }

        if (!this.ratesLoaded) return;
        if (this.planUsdRate === null || this.costPerToeUsd === null) return;

        if (isDouble && eventType === 'saving') {
            const effTut = this.parseNumber(document.querySelector('#AddEventModal input[name="EffTut"]')?.value);
            const effRub = Math.round(effTut * this.costPerToeUsd * this.planUsdRate);
            
            const effRubInput = document.querySelector('#AddEventModal input[name="EffRub"]');
            if (effRubInput) {
                effRubInput.value = this.formatNumber(effRub, 0);
                effRubInput.readOnly = true;
            }
            
            const VolumeFinCurrentYearInput = document.querySelector('#AddEventModal input[name="VolumeFinCurrentYear"]');
            if (VolumeFinCurrentYearInput) {
                VolumeFinCurrentYearInput.value = '0';
            }
            const paybackInput = document.querySelector('#AddEventModal input[name="Payback"]');
            if (paybackInput) {
                paybackInput.value = '0,0';
            }
            const ObchVolumeFinInput = document.querySelector('#AddEventModal input[name="ObchVolumeFin"]');
            if (ObchVolumeFinInput) {
                ObchVolumeFinInput.value = '0';
            }
            return;
        }
        
        if (eventType === 'saving') {
            const budgetState = this.parseNumber(document.querySelector('#AddEventModal input[name="BudgetState"]')?.value);
            const budgetRep = this.parseNumber(document.querySelector('#AddEventModal input[name="BudgetRep"]')?.value);
            const budgetLoc = this.parseNumber(document.querySelector('#AddEventModal input[name="BudgetLoc"]')?.value);
            const budgetOther = this.parseNumber(document.querySelector('#AddEventModal input[name="BudgetOther"]')?.value);
            const moneyOwn = this.parseNumber(document.querySelector('#AddEventModal input[name="MoneyOwn"]')?.value);
            const moneyLoan = this.parseNumber(document.querySelector('#AddEventModal input[name="MoneyLoan"]')?.value);
            const moneyOther = this.parseNumber(document.querySelector('#AddEventModal input[name="MoneyOther"]')?.value);

            const VolumeFinCurrentYear = budgetState + budgetRep + budgetLoc + budgetOther + moneyOwn + moneyLoan + moneyOther;

            const VolumeFinCurrentYearInput = document.querySelector('#AddEventModal input[name="VolumeFinCurrentYear"]');
            if (VolumeFinCurrentYearInput) {
                VolumeFinCurrentYearInput.value = this.formatNumber(VolumeFinCurrentYear, 0);
            }

            const effRubInput = document.querySelector('#AddEventModal input[name="EffRub"]');
            const paybackInput = document.querySelector('#AddEventModal input[name="Payback"]');

            const effTut = this.parseNumber(document.querySelector('#AddEventModal input[name="EffTut"]')?.value);
            const effRub = Math.round(effTut * this.costPerToeUsd * this.planUsdRate);
            if (effRubInput) {
                effRubInput.value = this.formatNumber(effRub, 0);
                effRubInput.readOnly = true;
            }

            const ObchVolumeFin = this.parseNumber(document.querySelector('#AddEventModal input[name="ObchVolumeFin"]')?.value);

            let payback = 0;
            if (effRub > 0) {
                payback = ObchVolumeFin / effRub;
                if (payback < 0.1 && payback > 0) {
                    payback = 0.1;
                }
            }
            if (paybackInput) {
                paybackInput.value = this.formatNumber(payback, 1);
            }
            return;
        }
    }

    bindEventCalculations() {
        const fieldsToWatch = [
            '#AddEventModal input[name="EffTut"]',
            '#AddEventModal input[name="EffRub"]',
            '#AddEventModal input[name="EffCurrYear"]',
            '#AddEventModal input[name="BudgetState"]',
            '#AddEventModal input[name="BudgetRep"]',
            '#AddEventModal input[name="BudgetLoc"]',
            '#AddEventModal input[name="BudgetOther"]',
            '#AddEventModal input[name="MoneyOwn"]',
            '#AddEventModal input[name="MoneyLoan"]',
            '#AddEventModal input[name="MoneyOther"]',
            '#AddEventModal input[name="ObchVolumeFin"]',
            '#AddEventModal input[name="VolumeFinCurrentYear"]'
        ];
        
        fieldsToWatch.forEach(selector => {
            const elements = document.querySelectorAll(selector);
            elements.forEach(el => {
                el.removeEventListener('input', this.updateCalculations);
                el.addEventListener('input', this.updateCalculations);
            });
        });
        
        const rows = document.querySelectorAll('#AddEventModal .modal-table-main tbody tr');
        rows.forEach(row => {
            row.removeEventListener('click', this.onRowClick);
            row.addEventListener('click', this.onRowClick);
        });
    }

    onRowClick() {
        setTimeout(this.updateCalculations, 50);
    }

    step2NextHandler() {
        setTimeout(this.updateCalculations, 100);
    }

    step3BackHandler() {
        setTimeout(this.updateCalculations, 100);
    }

    initStep2NextButton() {
        const step2NextBtn = document.querySelector('#AddEventModal #step2-next-btn');
        if (step2NextBtn) {
            step2NextBtn.removeEventListener('click', this.step2NextHandler);
            step2NextBtn.addEventListener('click', this.step2NextHandler);
        }
    }

    initStep3BackButton() {
        const step3BackBtn = document.querySelector('#AddEventModal #step3-back-btn');
        if (step3BackBtn) {
            step3BackBtn.removeEventListener('click', this.step3BackHandler);
            step3BackBtn.addEventListener('click', this.step3BackHandler);
        }
    }

    initModalOpen() {
        if (!this.AddEventModal) return;
        
        const observer = new MutationObserver((mutations) => {
            mutations.forEach((mutation) => {
                if (mutation.type === 'attributes' && mutation.attributeName === 'style') {
                    if (this.AddEventModal.style.display !== 'none') {
                        setTimeout(() => {
                            if (!this.ratesLoaded) {
                                this.fetchPlanRates();
                            }
                            this.bindEventCalculations();
                            this.updateCalculations();
                        }, 100);
                    }
                }
            });
        });
        observer.observe(this.AddEventModal, { attributes: true });
    }

    searchHandler(e) {
        const searchTerm = e.target.value.toLowerCase();
        const rows = document.querySelectorAll('#AddEventModal .modal-table-main tbody tr');
        
        rows.forEach(row => {
            const code = row.querySelector('td:nth-child(2)')?.textContent.toLowerCase() || '';
            const name = row.querySelector('td:nth-child(3)')?.textContent.toLowerCase() || '';
            
            if (code.includes(searchTerm) || name.includes(searchTerm)) {
                row.style.display = '';
            } else {
                row.style.display = 'none';
            }
        });
    }

    initSearchDirections() {
        const searchInput = document.querySelector('#AddEventModal [data-action="search-directions"]');
        if (!searchInput) return;
        
        searchInput.removeEventListener('input', this.searchHandler);
        searchInput.addEventListener('input', this.searchHandler);
    }

    directionRowClickHandler(e) {
        const row = e.currentTarget;
        
        const allRows = document.querySelectorAll('#AddEventModal .modal-table-main tbody tr');
        allRows.forEach(r => r.classList.remove('active-row'));
        row.classList.add('active-row');
        
        const nextButton = document.getElementById('step1-next-btn');
        if (nextButton) {
            nextButton.disabled = false;
        }
        
        const idDirection = row.querySelector('td:first-child')?.textContent;
        const directionInput = document.querySelector('#AddEventModal input[name="id_direction"]');
        if (directionInput && idDirection) {
            directionInput.value = idDirection;
        }
    }

    initDirectionRowClick() {
        const rows = document.querySelectorAll('#AddEventModal .modal-table-main tbody tr');
        rows.forEach(row => {
            row.removeEventListener('click', this.directionRowClickHandler);
            row.addEventListener('click', this.directionRowClickHandler);
        });
    }

    initAddEventModal() {
        this.fetchPlanRates();
        this.bindEventCalculations();
        this.initStep2NextButton();
        this.initStep3BackButton();
        this.initModalOpen();
        this.initSearchDirections();
        this.initDirectionRowClick();
        
        setTimeout(() => {
            this.updateCalculations();
        }, 500);
    }

    editPeriodModal() {
        const activeRow = this.getActiveRow();
        if (!activeRow) return;

        const periodCode = activeRow.getAttribute('data-period-code');
        if (!periodCode || !['0001', '0002', '0003', '0004'].includes(periodCode)) return;

        const idEvent = activeRow.getAttribute('data-id');
        if (!idEvent) return;

        this.showPeriodStep();
        this.setPeriodName(activeRow, periodCode);
        this.loadPeriodData(idEvent);
    }

    showPeriodStep() {
        const stepsedit = document.getElementById('steps-edit');
        const periodStep = document.getElementById('period-step');
        const editTypeInput = document.getElementById('edit-event-type');

        if (stepsedit) stepsedit.style.display = 'none';
        if (periodStep) periodStep.style.display = 'block';
        if (editTypeInput) editTypeInput.value = 'period';
    }

    setPeriodName(activeRow, periodCode) {
        const periodName = activeRow.getAttribute('data-period-name') ||
                          activeRow.querySelector('td:first-child')?.textContent.trim() ||
                          this.getPeriodNameByCode(periodCode);
        
        const periodNameDisplay = document.getElementById('period-name-display');
        if (periodNameDisplay) {
            periodNameDisplay.textContent = periodName;
        }
    }

    async loadPeriodData(idEvent) {
        try {
            const response = await fetch(`/api/get-event/${idEvent}`);
            const data = await response.json();
            if (this.getActiveRow()?.getAttribute('data-id') !== String(idEvent)) return;

            if (data.error) throw new Error(data.error);

            const effCurrYearInput = document.getElementById('period-EffCurrYear-edit');
            if (effCurrYearInput) {
                let value = data.EffCurrYear || 0;
                value = parseFloat(value);
                if (isNaN(value)) value = 0;
                effCurrYearInput.value = groupDigits(value.toFixed(2).replace('.', ','));
            }

            const form = document.getElementById('editEventeForm');
            if (form) {
                form.action = `/plans/plan/edit-event/${idEvent}`;

                const allInputs = form.querySelectorAll('#steps-edit input, #steps-edit select, #steps-edit textarea');
                allInputs.forEach(input => input.disabled = true);

                const periodInputs = form.querySelectorAll('#period-step input, #period-step select, #period-step textarea');
                periodInputs.forEach(input => input.disabled = false);
            }
        } catch (error) {
            alert('Ошибка при загрузке данных периода: ' + error.message);
        }
    }

    editEventModal() {
        const activeRow = this.getActiveRow();
        console.log('activeRow:', activeRow);
        if (!activeRow) {
            console.log('editEventModal: activeRow не найдена, выход');
            return;
        }

        const idEvent = activeRow.getAttribute('data-id');
        console.log('idEvent:', idEvent);
        if (!idEvent) {
            console.log('editEventModal: idEvent не найден, выход');
            return;
        }

        const periodCode = activeRow.getAttribute('data-period-code');
        console.log('periodCode:', periodCode);
        const isPeriod = periodCode && ['0001', '0002', '0003', '0004'].includes(periodCode);

        if (isPeriod) {
            this.editPeriodModal();
            return;
        }

        this.showEventStep();
        this.disableNextButton(true);

        Promise.all([
            fetch(`/api/get-event/${idEvent}`).then(r => {
                return r.json();
            }),
            this.fetchPlanRates()
        ]).then(([eventData, rates]) => {
            // Пока шёл ответ, могли выбрать другую строку — её данные
            // нельзя затирать запоздавшими.
            if (this.getActiveRow()?.getAttribute('data-id') !== idEvent) return;
            console.log('editEventModal: данные получены');
            if (eventData.error) {
                console.log('editEventModal: eventData.error:', eventData.error);
                throw new Error(eventData.error);
            }

            const isIncrease = eventData.is_increase === true;
            const isDoubleEffect = eventData.is_double_effect === true;

            this._currentEventType = isIncrease ? 'increase' : 'saving';
            this._currentDirectionCode = eventData.direction_code;
            this._isDoubleEffect = isDoubleEffect;
            
            console.log('editEventModal: _currentEventType =', this._currentEventType);
            console.log('editEventModal: _isDoubleEffect =', this._isDoubleEffect);
            
            this.setEventFields(eventData);
            this.setFormAction(idEvent);
            this.initDirectionField(eventData);
            this.applyDirectionRules();
            this.rememberRateFields(idEvent);

            this.disableNextButton(false);
            if (this.planUsdRate !== null && this.costPerToeUsd !== null) {
                this.initEditCalculations();
            } else {
                console.log('editEventModal: курсы не загружены, пропуск расчетов');
            }
            
        }).catch(error => {
            alert('Ошибка при загрузке данных мероприятия: ' + error.message);
            this.disableNextButton(false);
        });
    }

    // Графа 2: код можно сменить, остальные значения строки остаются.
    initDirectionField(data) {
        const field = document.getElementById('edit-direction-field');
        const input = document.getElementById('edit-direction-id');
        const show = ({ id, code, name }) => {
            input.value = id;
            document.getElementById('edit-direction-code').textContent = code;
            document.getElementById('edit-direction-name').textContent = name;
            field.title = name || '';
        };
        show({ id: data.id_direction, code: data.direction_code, name: data.direction_name });

        field.onclick = () => {
            if (DirectionPicker.current?.anchor === field) {
                DirectionPicker.current.close();
                return;
            }
            new DirectionPicker(field, input.value, (direction) => {
                show(direction);
                this._currentDirectionCode = direction.code;
                this._isDoubleEffect = direction.isDouble;
                this.applyDirectionRules();
                this.updateEditCalculations?.();
            });
        };
    }

    // Какие графы закрыты при выбранном направлении. На сервере эти правила —
    // в event_locked_fields.
    applyDirectionRules() {
        const isIncrease = this._currentEventType === 'increase';
        const noFinance = this._isDoubleEffect && !isIncrease;
        const isManualCode = this._currentDirectionCode === '1013' && !isIncrease;

        this.lockEditFields('rub', ['EffRub', 'Payback'], !isIncrease && !isManualCode);
        this.lockEditFields('finance', ['ObchVolumeFin', 'BudgetState', 'BudgetRep', 'BudgetLoc', 'BudgetOther',
            'MoneyOwn', 'MoneyLoan', 'MoneyOther'], noFinance, '0');

        const hint = document.getElementById('edit-direction-hint');
        hint.textContent = noFinance ? 'Финансирование и срок окупаемости по этому коду указывают в части 3, здесь графы 10–19 равны нулю.'
            : isManualCode ? 'По этому коду графы 7 и 10 заполняют вручную.' : '';
        hint.hidden = !hint.textContent;
    }

    // Введённое в графы запоминаем: если вернуть прежний код, заполнять их
    // заново не нужно.
    lockEditFields(group, names, locked, lockedValue = null) {
        const state = this._editLocks = this._editLocks || {};
        const { locked: wasLocked, typed } = state[group] || {};
        const inputs = names.map((name) => document.getElementById(`change-${name}-edit-model`));
        state[group] = { locked, typed: wasLocked === false && locked ? inputs.map((input) => input.value) : typed };

        inputs.forEach((input, i) => {
            if (wasLocked && !locked && typed) input.value = typed[i];
            if (locked && lockedValue !== null) input.value = lockedValue;
            input.readOnly = locked;
        });
    }

    showEventStep() {
        const modalTitle = document.getElementById('modal-title');
        const step1 = document.getElementById('step1');
        const step2 = document.getElementById('step2');
        const periodStep = document.getElementById('period-step');
        const editType = document.getElementById('edit-event-type');
        const progressBarContainer = document.querySelector('.progress-modal-bar-container');
        const modalProgressBar = document.getElementById('modal-progress-bar');
        const stepsedit = document.getElementById('steps-edit');

        if (modalTitle) modalTitle.textContent = 'Редактирование мероприятия';
        if (stepsedit) stepsedit.style.display = 'block';
        if (step1) step1.style.display = 'block';
        if (step2) step2.style.display = 'none';
        if (periodStep) periodStep.style.display = 'none';
        if (progressBarContainer) progressBarContainer.style.display = '';
        if (modalProgressBar) modalProgressBar.style.width = '50%';
        if (editType) editType.value = 'full';

        const form = document.getElementById('editEventeForm');
        if (form) {
            const allInputs = form.querySelectorAll('#steps-edit input, #steps-edit select, #steps-edit textarea');
            allInputs.forEach(input => input.disabled = false);
        }
    }

    disableNextButton(disabled) {
        document.querySelectorAll('#EditEventModal #step1-next-btn, #edit-step1-save').forEach((button) => {
            button.disabled = disabled;
        });
    }

    setEventFields(data) {
        const fields = {
            'change-name-edit-model': data.name || '',
            'change-Volume-edit-model': groupDigits(data.Volume || ''),
            // Раньше при отсутствии значения подставлялась пустая строка, а
            // оба поля обязательны — форму было невозможно отправить, пока
            // пользователь не введёт их вручную. Остальные числовые поля
            // ниже уже подставляют ноль по умолчанию — делаем так же.
            'change-EffTut-edit-model': data.EffTut ? this.formatNumber(parseFloat(data.EffTut), 2) : '0,00',
            'change-EffRub-edit-model': data.EffRub ? this.formatNumber(parseFloat(data.EffRub), 0) : '0',
            'change-EffCurrYear-edit-model': data.EffCurrYear ? this.formatNumber(parseFloat(data.EffCurrYear), 2) : '0,00',
            'change-Payback-edit-model': data.Payback ? this.formatNumber(parseFloat(data.Payback), 1) : '0,0',
            'change-ObchVolumeFin-edit-model': groupDigits(data.ObchVolumeFin || '0'),
            'change-VolumeFinCurrentYear-edit-model': data.VolumeFinCurrentYear ? this.formatNumber(parseFloat(data.VolumeFinCurrentYear), 0) : '0',
            'change-BudgetState-edit-model': groupDigits(data.BudgetState || '0'),
            'change-BudgetRep-edit-model': groupDigits(data.BudgetRep || '0'),
            'change-BudgetLoc-edit-model': groupDigits(data.BudgetLoc || '0'),
            'change-BudgetOther-edit-model': groupDigits(data.BudgetOther || '0'),
            'change-MoneyOwn-edit-model': groupDigits(data.MoneyOwn || '0'),
            'change-MoneyLoan-edit-model': groupDigits(data.MoneyLoan || '0'),
            'change-MoneyOther-edit-model': groupDigits(data.MoneyOther || '0')
        };

        Object.entries(fields).forEach(([id, value]) => {
            const element = document.getElementById(id);
            if (element) {
                element.value = value;
            }
        });

        if (data.ExpectedQuarter) {
            if (window.editQuarterSelector) {
                window.editQuarterSelector.setValue(data.ExpectedQuarter);
            }
        }

        const localRadio = document.getElementById('edit-event-category-local');
        const correctedRadio = document.getElementById('edit-event-category-corrected');
        
        if (localRadio && correctedRadio) {
            if (data.is_local === true) {
                localRadio.checked = true;
            } else if (data.is_corrected === true) {
                correctedRadio.checked = true;
            } else {
                localRadio.checked = true;
            }
        }

        window.editTeoField?.set(data.teo_files || [], data.id);

        // setEventFields подставляет Volume программно — events input/change
        // на поле при этом не срабатывают, поэтому ограничение квартала
        // (см. initVolumeQuarterRestriction) нужно применить явно здесь же.
        window.editQuarterSelector?.setSingleQuarterOnly(parseInt(data.Volume, 10) === 1);
    }

    setFormAction(idEvent) {
        const form = document.getElementById('editEventeForm');
        if (form) {
            form.action = `/plans/plan/edit-event/${idEvent}`;
        }
    }

    validateEditEffCurrYear() {
        const effTutInput = document.getElementById('change-EffTut-edit-model');
        const effCurrYearInput = document.getElementById('change-EffCurrYear-edit-model');
        const warningSpan = document.getElementById('eff-curr-year-warning');
        
        if (!effTutInput || !effCurrYearInput) return;
        
        const effTut = this.parseNumber(effTutInput.value);
        let effCurrYear = this.parseNumber(effCurrYearInput.value);
        
        if (effCurrYear > effTut) {
            effCurrYear = effTut;
            effCurrYearInput.value = this.formatNumber(effCurrYear, 2);
            
            if (warningSpan) {
                warningSpan.textContent = `Эффект в текущем году (${this.formatNumber(effCurrYear, 2)} т у.т.) не может превышать общий эффект (${this.formatNumber(effTut, 2)} т у.т.)`;
                warningSpan.style.display = 'block';
            }
            
            effCurrYearInput.classList.add('is-invalid');
            setTimeout(() => {
                if (warningSpan) {
                    warningSpan.style.display = 'none';
                }
                effCurrYearInput.classList.remove('is-invalid');
            }, 7000);
        } else {
            if (warningSpan) {
                warningSpan.style.display = 'none';
            }
            effCurrYearInput.classList.remove('is-invalid');
        }
    }

    validateEditObchVolumeFin() {
        const obchVolumeFinInput = document.getElementById('change-ObchVolumeFin-edit-model');
        const volumeFinCurrentYearInput = document.getElementById('change-VolumeFinCurrentYear-edit-model');
        const warningSpan = document.getElementById('edit-obch-volume-fin-warning');
        
        if (!obchVolumeFinInput || !volumeFinCurrentYearInput) return;
        
        const obchVolumeFin = this.parseNumber(obchVolumeFinInput.value);
        const volumeFinCurrentYear = this.parseNumber(volumeFinCurrentYearInput.value);
        
        if (obchVolumeFin < volumeFinCurrentYear) {
            obchVolumeFinInput.value = this.formatNumber(volumeFinCurrentYear, 0);
            
            if (warningSpan) {
                warningSpan.textContent = `Общий объем финансирования (${this.formatNumber(obchVolumeFin, 0)} руб.) не может быть меньше объема финансирования в текущем году (${this.formatNumber(volumeFinCurrentYear, 0)} руб.)`;
                warningSpan.style.display = 'block';
            }
            
            obchVolumeFinInput.classList.add('is-invalid');
            setTimeout(() => {
                if (warningSpan) {
                    warningSpan.style.display = 'none';
                }
                obchVolumeFinInput.classList.remove('is-invalid');
            }, 7000);
        } else {
            if (warningSpan) {
                warningSpan.style.display = 'none';
            }
            obchVolumeFinInput.classList.remove('is-invalid');
        }
    }

    // Графы 7 и 10 в том виде, в каком они пришли с сервера.
    rememberRateFields(idEvent) {
        this._idEvent = idEvent;
        this._rateFields = ['change-EffRub-edit-model', 'change-Payback-edit-model']
            .map((id) => document.getElementById(id))
            .filter(Boolean)
            .map((input) => ({ input, loaded: input.value }));
    }

    // Курс сменили, пока открыто мероприятие. Сервер уже пересчитал графы 7
    // и 10: берём новые значения, если пользователь не исправил их сам.
    async applyNewRate() {
        if (!this._idEvent) return;
        await this.fetchPlanRates();
        try {
            const data = await fetch(`/api/get-event/${this._idEvent}`).then((r) => r.json());
            if (data.error) return;
            const values = [
                this.formatNumber(parseFloat(data.EffRub || 0), 0),
                this.formatNumber(parseFloat(data.Payback || 0), 1),
            ];
            this._rateFields.forEach((field, i) => {
                if (field.input.value !== field.loaded) return;
                field.input.value = field.loaded = values[i];
            });
        } catch (e) {
            console.error('[EventModalManager] applyNewRate', e);
        }
        if (this.planUsdRate !== null && this.costPerToeUsd !== null) this.initEditCalculations();
    }

    initEditCalculations() {
        const self = this;
        
        const validateEditFields = () => {
            self.validateEditEffCurrYear();
            self.validateEditObchVolumeFin();
        };

        const updateEditCalculations = this.updateEditCalculations = () => {
            // Обработчики прежних открытий окна остаются на полях — считать
            // должен только последний, со своим мероприятием и курсом.
            if (window.editEventManager && window.editEventManager !== self) return;
            let eventType = self._currentEventType;
            if (!eventType) {
                const eventTypeInput = document.getElementById('edit-event-type');
                eventType = eventTypeInput ? eventTypeInput.value : null;
            }
            
            const isDoubleEffect = self._isDoubleEffect || false;
            
            const budgetState = self.parseNumber(document.getElementById('change-BudgetState-edit-model')?.value);
            const budgetRep = self.parseNumber(document.getElementById('change-BudgetRep-edit-model')?.value);
            const budgetLoc = self.parseNumber(document.getElementById('change-BudgetLoc-edit-model')?.value);
            const budgetOther = self.parseNumber(document.getElementById('change-BudgetOther-edit-model')?.value);
            const moneyOwn = self.parseNumber(document.getElementById('change-MoneyOwn-edit-model')?.value);
            const moneyLoan = self.parseNumber(document.getElementById('change-MoneyLoan-edit-model')?.value);
            const moneyOther = self.parseNumber(document.getElementById('change-MoneyOther-edit-model')?.value);

            const effRubInput = document.getElementById('change-EffRub-edit-model');
            const effTutInput = document.getElementById('change-EffTut-edit-model');
            const VolumeFinCurrentYearInput = document.getElementById('change-VolumeFinCurrentYear-edit-model');
            const paybackInput = document.getElementById('change-Payback-edit-model');
            const ObchVolumeFinInput = document.getElementById('change-ObchVolumeFin-edit-model');
            
            let VolumeFinCurrentYear = 0;
            let effRub = 0;
            let ObchVolumeFin = self.parseNumber(ObchVolumeFinInput?.value);
            
            if (isDoubleEffect && eventType === 'saving') {
                VolumeFinCurrentYear = 0;
                ObchVolumeFin = 0;
                
                const effTut = self.parseNumber(effTutInput?.value);
                effRub = Math.round(effTut * self.costPerToeUsd * self.planUsdRate);
                
                if (effRubInput) {
                    effRubInput.value = self.formatNumber(effRub, 0);
                }
                
                if (VolumeFinCurrentYearInput) {
                    VolumeFinCurrentYearInput.value = '0';
                }
                
                if (paybackInput) {
                    paybackInput.value = '0,0';
                }
                
                if (ObchVolumeFinInput) {
                    ObchVolumeFinInput.value = '0';
                }
                
                return;
            }
            
            // [3] Код 1013 в Части 2 — графы 7 (EffRub) и 10 (Payback)
            // заполняются юрлицом напрямую, не по формуле.
            const isManualEffRub = self._currentDirectionCode === '1013';

            if (eventType === 'increase') {
                VolumeFinCurrentYear = budgetState + budgetRep + budgetLoc + budgetOther + moneyOwn + moneyLoan + moneyOther;
                ObchVolumeFin = self.parseNumber(ObchVolumeFinInput?.value);

                if (VolumeFinCurrentYearInput) {
                    VolumeFinCurrentYearInput.value = self.formatNumber(VolumeFinCurrentYear, 0);
                    VolumeFinCurrentYearInput.readOnly = true;
                }

                if (effRubInput) {
                    effRubInput.readOnly = false;
                    effRubInput.disabled = false;
                }

                // [4] Графа 10 в Части 3 — тоже вручную, авторасчёт её не трогает.
                if (paybackInput) {
                    paybackInput.readOnly = false;
                }

                validateEditFields();
                return;
            }

            if (isManualEffRub) {
                VolumeFinCurrentYear = budgetState + budgetRep + budgetLoc + budgetOther + moneyOwn + moneyLoan + moneyOther;

                if (VolumeFinCurrentYearInput) {
                    VolumeFinCurrentYearInput.value = self.formatNumber(VolumeFinCurrentYear, 0);
                    VolumeFinCurrentYearInput.readOnly = true;
                }
                if (effRubInput) {
                    effRubInput.readOnly = false;
                    effRubInput.disabled = false;
                }
                if (paybackInput) {
                    paybackInput.readOnly = false;
                }

                validateEditFields();
                return;
            }

            VolumeFinCurrentYear = budgetState + budgetRep + budgetLoc + budgetOther + moneyOwn + moneyLoan + moneyOther;

            const effTut = self.parseNumber(effTutInput?.value);
            effRub = Math.round(effTut * self.costPerToeUsd * self.planUsdRate);
            ObchVolumeFin = self.parseNumber(ObchVolumeFinInput?.value);

            if (effRubInput) {
                effRubInput.value = self.formatNumber(effRub, 0);
                effRubInput.readOnly = true;
                effRubInput.disabled = false;
            }

            if (VolumeFinCurrentYearInput) {
                VolumeFinCurrentYearInput.value = self.formatNumber(VolumeFinCurrentYear, 0);
                VolumeFinCurrentYearInput.readOnly = true;
            }

            if (ObchVolumeFin < VolumeFinCurrentYear) {
                ObchVolumeFin = VolumeFinCurrentYear;
                if (ObchVolumeFinInput) {
                    ObchVolumeFinInput.value = self.formatNumber(ObchVolumeFin, 0);
                }
            }

            let payback = 0;
            if (effRub > 0) {
                payback = ObchVolumeFin / effRub;
                if (payback < 0.1 && payback > 0) {
                    payback = 0.1;
                }
            }

            if (paybackInput) {
                paybackInput.value = self.formatNumber(payback, 1);
                paybackInput.readOnly = true;
            }

            validateEditFields();
        };

        const editFields = [
            'change-EffTut-edit-model',
            'change-EffRub-edit-model',
            'change-BudgetState-edit-model', 
            'change-BudgetRep-edit-model',
            'change-BudgetLoc-edit-model', 
            'change-BudgetOther-edit-model',
            'change-MoneyOwn-edit-model', 
            'change-MoneyLoan-edit-model',
            'change-MoneyOther-edit-model',
            'change-VolumeFinCurrentYear-edit-model',
            'change-EffCurrYear-edit-model',
            'change-ObchVolumeFin-edit-model'
        ];

        editFields.forEach(fieldId => {
            const input = document.getElementById(fieldId);
            if (input) {
                input.removeEventListener('input', updateEditCalculations);
                input.addEventListener('input', updateEditCalculations);
            }
        });
        
        const effTutInput = document.getElementById('change-EffTut-edit-model');
        if (effTutInput) {
            effTutInput.removeEventListener('input', validateEditFields);
            effTutInput.addEventListener('input', validateEditFields);
        }

        const obchVolumeFinInput = document.getElementById('change-ObchVolumeFin-edit-model');
        if (obchVolumeFinInput) {
            obchVolumeFinInput.removeEventListener('input', validateEditFields);
            obchVolumeFinInput.addEventListener('input', validateEditFields);
        }

        setTimeout(updateEditCalculations, 100);
        setTimeout(updateEditCalculations, 300);
    }
}

class QuarterSelector {
    constructor(options = {}) {
        this.inputId = options.inputId || 'expected-quarter-input';
        this.popupId = options.popupId || 'quarter-popup';
        this.defaultValue = options.defaultValue || '1-4';
        this.onSelect = options.onSelect || null;
        
        // field — видимый div, input — скрытое поле, которое уходит в форму.
        this.field = document.getElementById(this.inputId);
        this.popup = document.getElementById(this.popupId);
        
        if (!this.field || !this.popup) {
            return;
        }
        this.input = this.field.parentElement.querySelector('input[name="ExpectedQuarter"]');
        
        this.init();
    }
    
    init() {
        this.field.addEventListener('click', this.togglePopup.bind(this));
        this.field.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            this.togglePopup(e);
        });
        // Скрытое поле form.reset() не очищает.
        this.input.form.addEventListener('reset', () => {
            this.setSingleQuarterOnly(false);
            this.setValue(this.defaultValue);
        });
        
        const buttons = this.popup.querySelectorAll('.quarter-btn');
        buttons.forEach(btn => {
            btn.addEventListener('click', this.selectQuarter.bind(this));
        });
        
        document.addEventListener('click', this.handleOutsideClick.bind(this));
        
        if (this.defaultValue) this.setValue(this.defaultValue);
    }
    
    togglePopup(e) {
        e.stopPropagation();
        this.setOpen(!this.popup.classList.contains('show'));
    }

    setOpen(open) {
        this.popup.classList.toggle('show', open);
        this.field.setAttribute('aria-expanded', String(open));
    }
    
    handleOutsideClick(e) {
        const wrapper = this.field.closest('.quarter-selector-wrapper');
        if (!wrapper.contains(e.target)) this.setOpen(false);
    }
    
    selectQuarter(e) {
        const btn = e.currentTarget;
        const value = btn.dataset.value;
        
        this.setValue(value);
        this.setOpen(false);
        
        if (this.onSelect && typeof this.onSelect === 'function') {
            this.onSelect(value);
        }
    }
    
    highlightSelected(value) {
        const buttons = this.popup.querySelectorAll('.quarter-btn');
        buttons.forEach(btn => {
            btn.classList.remove('selected');
            if (btn.dataset.value === value) {
                btn.classList.add('selected');
            }
        });
    }
    
    setValue(value) {
        this.input.value = value;
        this.field.textContent = value;
        this.highlightSelected(value);
    }

    getValue() {
        return this.input.value;
    }

    // При объёме внедрения = 1 мероприятие не может внедряться "в течение"
    // нескольких кварталов — варианты-диапазоны (1-2, 1-3 и т.д.)
    // становятся недоступны, остаются только конкретные 1/2/3/4. Если на
    // момент включения ограничения уже был выбран диапазон — сбрасываем
    // выбор, чтобы не остался недопустимый вариант.
    setSingleQuarterOnly(restrict) {
        const buttons = this.popup.querySelectorAll('.quarter-btn');
        let currentIsRange = this.input.value && this.input.value.includes('-');

        buttons.forEach(btn => {
            const isRange = btn.dataset.value.includes('-');
            if (restrict && isRange) {
                btn.disabled = true;
                btn.classList.add('quarter-btn-disabled');
            } else {
                btn.disabled = false;
                btn.classList.remove('quarter-btn-disabled');
            }
        });

        if (restrict && currentIsRange) {
            this.setValue('');
        }
    }
    
    destroy() {
        this.field.removeEventListener('click', this.togglePopup);
        document.removeEventListener('click', this.handleOutsideClick);
    }
}

function Edit_Period_modal() {
    const manager = new EventModalManager();
    manager.editPeriodModal();
}

function Edit_Evente_modal() {
    const manager = new EventModalManager();
    window.editEventManager = manager;
    manager.editEventModal();
}

function getPlanToken() {
    const manager = new EventModalManager();
    return manager.getPlanToken();
}

async function fetchEditPlanRates() {
    const manager = new EventModalManager();
    return await manager.fetchPlanRates();
}

function initEditCalculations(usdRate, costPerToe) {
    const manager = new EventModalManager();
    manager.planUsdRate = usdRate;
    manager.costPerToeUsd = costPerToe;
    manager.ratesLoaded = true;
    manager.initEditCalculations();
}

function setValueIfExists(elementId, value) {
    const element = document.getElementById(elementId);
    if (element) {
        element.value = value;
    }
}

function validateAndEnableButton() {
    const addModal = document.getElementById('AddEventModal');
    if (addModal && addModal.style.display !== 'none') {
        const addFields = addModal.querySelectorAll('#step2 [name="name"], #step2 [name="Volume"], #step2 [name="ExpectedQuarter"]');
        const addButton = addModal.querySelector('#step2-next-btn[data-action="next-step-2"]');
        
        if (addFields.length === 3 && addButton) {
            const allFilled = Array.from(addFields).every(field => {
                const value = field.value.trim();
                if (field.name === 'name') return value !== '';
                if (field.name === 'Volume') return value !== '' && parseFloat(value) > 0;
                if (field.name === 'ExpectedQuarter') return value !== '';
                return false;
            });
            addButton.disabled = !allFilled;
        }
    }
    
    const editModal = document.getElementById('EditEventModal');
    if (editModal && editModal.style.display !== 'none') {
        const editType = document.getElementById('edit-event-type')?.value;
        
        if (editType === 'period') {
            const editButton = editModal.querySelector('#step1-next-btn');
            if (editButton) {
                editButton.disabled = false;
            }
            return;
        }
        
        const editFields = editModal.querySelectorAll('#step1 [name="name"], #step1 [name="Volume"], #step1 [name="ExpectedQuarter"]');
        const editButton = editModal.querySelector('#step1-next-btn');
        
        if (editFields.length === 3 && editButton) {
            const allFilled = Array.from(editFields).every(field => {
                const value = field.value.trim();
                if (field.name === 'name') return value !== '';
                if (field.name === 'Volume') return value !== '' && parseFloat(value) > 0;
                if (field.name === 'ExpectedQuarter') return value !== '';
                return false;
            });
            editButton.disabled = !allFilled;
            const saveButton = document.getElementById('edit-step1-save');
            if (saveButton && !saveButton.form.dataset.saving) saveButton.disabled = !allFilled;
        }
    }
}

document.querySelectorAll('.capitalize-first-input').forEach(input => {
    input.addEventListener('input', function(e) {
        if (this.value.length > 1) {
            this.value = this.value.charAt(0).toUpperCase() + this.value.slice(1);
        } else if (this.value.length === 1) {
            this.value = this.value.toUpperCase();
        }
    });
});

document.addEventListener('DOMContentLoaded', function() {
    if (document.getElementById('AddEventModal') || document.getElementById('EditEventModal')) {
        window.eventModalManager = new EventModalManager();
    }
 
    const addQuarterSelector = new QuarterSelector({
        inputId: 'expected-quarter-input',
        popupId: 'quarter-popup',
        defaultValue: '1-4'
    });
    
    const editQuarterSelector = new QuarterSelector({
        inputId: 'edit-expected-quarter-input',
        popupId: 'edit-quarter-popup',
        defaultValue: '1-4'
    });
    
    window.addQuarterSelector = addQuarterSelector;
    window.editQuarterSelector = editQuarterSelector;

    document.addEventListener('input', function(e) {
        if (e.target.matches('[name="name"], [name="Volume"], [name="ExpectedQuarter"]')) {
            clearInterval(window.eventValidateTimer);
            window.eventValidateTimer = setInterval(validateAndEnableButton, 300);
        }
    });

    initTeoFields();
    initVolumeQuarterRestriction();
});

// [5] При объёме внедрения = 1 — варианты квартала-диапазона (1-2, 1-3...)
// должны быть недоступны, только конкретный квартал. Следим за полем
// "Объём внедрения" в обеих модалках и переключаем ограничение в
// соответствующем QuarterSelector.
function initVolumeQuarterRestriction() {
    function bind(volumeInputId, getSelector) {
        const input = document.getElementById(volumeInputId);
        if (!input) return;

        const apply = () => {
            const selector = getSelector();
            if (!selector) return;
            selector.setSingleQuarterOnly(parseInt(input.value.replace(/\s/g, ''), 10) === 1);
        };

        input.addEventListener('input', apply);
        input.addEventListener('change', apply);
        apply();
    }

    bind('add-volume-input', () => window.addQuarterSelector);
    bind('change-Volume-edit-model', () => window.editQuarterSelector);
}

// Поле "[20] ТЭО" в модалках добавления/редактирования мероприятия: список
// файлов и область загрузки под ним. saved — уже на сервере (клик открывает
// TeoViewer, корзина удаляет сразу), picked — выбраны сейчас и уйдут вместе
// с формой.
class TeoField {
    constructor(prefix) {
        this.root = document.getElementById(`${prefix}-teo-field`);
        this.input = this.root.querySelector('.teo-file-input');
        this.maxFiles = Number(this.root.dataset.maxFiles);
        this.maxMb = Number(this.root.dataset.maxMb);
        this.set([], null);

        this.input.addEventListener('change', () => this.pick([...this.input.files]));
        this.input.form.addEventListener('reset', () => this.set([], null));
    }

    set(saved, eventId) {
        this.saved = saved;
        this.eventId = eventId;
        this.picked = [];
        this.update();
    }

    pick(files) {
        const errors = [];
        files.forEach((file) => {
            const isSame = (f) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified;
            if (this.picked.some(isSame)) return;
            if (!/\.(docx?|pdf)$/i.test(file.name)) {
                errors.push(`«${file.name}»: подходят только DOC, DOCX и PDF`);
            } else if (file.size > this.maxMb * 1024 * 1024) {
                errors.push(`«${file.name}»: больше ${this.maxMb} МБ`);
            } else if (this.saved.length + this.picked.length >= this.maxFiles) {
                errors.push(`«${file.name}» не добавлен: можно не больше ${this.maxFiles} файлов`);
            } else {
                this.picked.push(file);
            }
        });
        this.update();
        errors.forEach((text) => window.planEvents?.notify(text, false));
    }

    // Диалог выбора заменяет прошлый набор файлов, поэтому в input каждый раз
    // кладём полный список выбранных.
    update() {
        const transfer = new DataTransfer();
        this.picked.forEach((file) => transfer.items.add(file));
        this.input.files = transfer.files;

        const list = this.root.querySelector('.teo-file-list');
        list.replaceChildren(
            ...this.saved.map((file) => this.card(file.name, 'Прикреплён', () => this.removeSaved(file), () => {
                window.TeoViewer?.open(this.teoUrl(file), file.name);
            })),
            ...this.picked.map((file) => this.card(file.name, 'Загрузится при сохранении', () => {
                this.picked = this.picked.filter((f) => f !== file);
                this.update();
            })),
        );
        this.root.querySelector('.teo-dropzone').hidden = this.saved.length + this.picked.length >= this.maxFiles;
    }

    card(name, status, onRemove, onOpen) {
        const card = this.root.querySelector('template').content.firstElementChild.cloneNode(true);
        let nameEl = card.querySelector('.teo-file-card-name');
        if (onOpen) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = nameEl.className;
            button.addEventListener('click', onOpen);
            nameEl.replaceWith(button);
            nameEl = button;
        }
        nameEl.textContent = name;
        nameEl.title = name;
        card.querySelector('.teo-file-card-status').textContent = status;
        const remove = card.querySelector('.teo-file-card-action-danger');
        remove.title = 'Удалить файл';
        remove.setAttribute('aria-label', `Удалить файл ${name}`);
        remove.addEventListener('click', onRemove);
        return card;
    }

    teoUrl(file) {
        return `/plans/plan/event/${this.eventId}/teo/${file.id}`;
    }

    async removeSaved(file) {
        if (!confirm(`Удалить файл «${file.name}»?`)) return;
        const eventId = this.eventId;
        const data = await postAjax(this.teoUrl(file), new FormData(), { method: 'DELETE' });
        window.planEvents?.notify(data.message, data.success);
        if (!data.success) return;
        if (this.eventId === eventId) {
            this.saved = this.saved.filter((f) => f !== file);
            this.update();
        }
        window.planEvents?.refreshTable();
    }
}

function initTeoFields() {
    if (document.getElementById('add-teo-field')) window.addTeoField = new TeoField('add');
    if (document.getElementById('edit-teo-field')) window.editTeoField = new TeoField('edit');
}
