/* ==========================================================================
   Calcultra — application logic (vanilla JavaScript, no eval)
   --------------------------------------------------------------------------
   The calculator is a small state machine:
   - currentEntry       the number currently shown / being typed
   - previousValue      the stored left-hand operand
   - operator           +, -, * or /
   - waitingForOperand  true after an operator, until a new number is typed
   ========================================================================== */

'use strict';

(function () {
    const STORAGE = {
        theme: 'calcultra.theme.v1',
        history: 'calcultra.history.v1'
    };

    const MAX_DIGITS = 15;
    const MAX_HISTORY = 50;
    const OPERATOR_DISPLAY = {
        '+': '+',
        '-': '−',
        '*': '×',
        '/': '÷'
    };

    const elements = {
        result: document.getElementById('result'),
        expression: document.getElementById('expression'),
        statusBadge: document.getElementById('statusBadge'),
        keypad: document.querySelector('.keypad'),
        themeToggle: document.getElementById('themeToggle'),
        themeColor: document.getElementById('themeColor'),
        historyToggle: document.getElementById('historyToggle'),
        historyCount: document.getElementById('historyCount'),
        historyPanel: document.getElementById('historyPanel'),
        historyBackdrop: document.getElementById('historyBackdrop'),
        historyClose: document.getElementById('historyClose'),
        historyList: document.getElementById('historyList'),
        historyEmpty: document.getElementById('historyEmpty'),
        clearHistory: document.getElementById('clearHistory'),
        liveRegion: document.getElementById('liveRegion')
    };

    let state = createInitialState();
    let history = readHistory();
    let lastFocusedElement = null;
    let announceTimer = null;
    let resultAnimationTimer = null;
    let expressionAnimationTimer = null;
    let equalsPulseTimer = null;
    let themeAnimationTimer = null;
    const keyFlashTimers = new WeakMap();

    init();

    function init() {
        applyTheme(readTheme(), { persist: false });
        bindEvents();
        setKeypadStagger();
        renderHistory();
        updateHistoryCount();
        render();
    }

    function setKeypadStagger() {
        Array.from(elements.keypad.querySelectorAll('.key')).forEach(function (key, index) {
            key.style.setProperty('--key-delay', (0.12 + index * 0.022).toFixed(3) + 's');
        });
    }

    /* ---------- Storage helpers ---------- */
    function storageGet(key) {
        try {
            return localStorage.getItem(key);
        } catch (error) {
            return null;
        }
    }

    function storageSet(key, value) {
        try {
            localStorage.setItem(key, value);
            return true;
        } catch (error) {
            return false;
        }
    }

    function readTheme() {
        const saved = storageGet(STORAGE.theme);
        return saved === 'dark' || saved === 'light' ? saved : 'dark';
    }

    function applyTheme(theme, options) {
        const settings = options || {};
        const nextTheme = theme === 'light' ? 'light' : 'dark';
        const action = nextTheme === 'dark' ? 'light' : 'dark';
        const label = 'Switch to ' + action + ' theme';

        document.documentElement.dataset.theme = nextTheme;
        elements.themeToggle.setAttribute('aria-label', label);
        elements.themeToggle.title = label;
        elements.themeColor.content = nextTheme === 'dark' ? '#080808' : '#f5f5f6';

        if (settings.persist !== false) {
            storageSet(STORAGE.theme, nextTheme);
        }
        if (settings.announceChange) {
            announce(nextTheme.charAt(0).toUpperCase() + nextTheme.slice(1) + ' theme enabled');
        }
    }

    /* ---------- Calculator state ---------- */
    function createInitialState() {
        return {
            currentEntry: '0',
            previousValue: null,
            operator: null,
            waitingForOperand: false,
            error: false,
            errorMessage: '',
            completedExpression: '',
            lastOperator: null,
            lastOperand: null,
            justEvaluated: false,
            reusedFromHistory: false,
            percentApplied: false,
            percentOperand: null
        };
    }

    function resetCalculator() {
        state = createInitialState();
    }

    function setError(message) {
        resetCalculator();
        state.error = true;
        state.errorMessage = message;
        announce(message);
    }

    function prepareNewEntry() {
        state.completedExpression = '';
        state.reusedFromHistory = false;
        state.justEvaluated = false;
        state.lastOperator = null;
        state.lastOperand = null;
        state.percentApplied = false;
        state.percentOperand = null;
    }

    function beginFreshEntryIfNeeded() {
        if (state.justEvaluated) {
            state.currentEntry = '0';
            state.previousValue = null;
            state.operator = null;
            state.waitingForOperand = false;
        }
        prepareNewEntry();
    }

    /* ---------- Safe maths and number formatting ---------- */
    function roundResult(value) {
        if (!Number.isFinite(value)) {
            return value;
        }
        if (Object.is(value, -0)) {
            return 0;
        }
        // Trims floating-point noise such as 0.1 + 0.2 = 0.30000000000000004.
        return Number(value.toPrecision(12));
    }

    function calculate(left, right, operator) {
        let result;

        switch (operator) {
            case '+':
                result = left + right;
                break;
            case '-':
                result = left - right;
                break;
            case '*':
                result = left * right;
                break;
            case '/':
                if (right === 0) {
                    throw new Error("Can't divide by zero");
                }
                result = left / right;
                break;
            default:
                throw new Error('Invalid calculation');
        }

        if (!Number.isFinite(result)) {
            throw new Error('That number is too large to display');
        }
        return roundResult(result);
    }

    function parseEntry() {
        const value = Number(state.currentEntry);
        return Number.isFinite(value) ? value : null;
    }

    function countDigits(entry) {
        const matches = String(entry).match(/\d/g);
        return matches ? matches.length : 0;
    }

    function numberToRawString(value) {
        const normalized = roundResult(value);
        return Object.is(normalized, -0) ? '0' : String(normalized);
    }

    function cleanExponential(value) {
        const pieces = value.toExponential(6).split('e');
        const mantissa = pieces[0]
            .replace(/(\.\d*?[1-9])0+$/, '$1')
            .replace(/\.0+$/, '');
        const exponent = Number(pieces[1]);
        return mantissa + 'e' + (exponent >= 0 ? '+' : '') + exponent;
    }

    function formatNumber(value) {
        const numeric = typeof value === 'string' ? Number(value) : value;
        if (!Number.isFinite(numeric)) {
            return '—';
        }

        const normalized = roundResult(numeric);
        const absolute = Math.abs(normalized);

        // Very big and very small values switch to scientific notation.
        if (absolute !== 0 && (absolute >= 1e12 || absolute < 1e-9)) {
            return cleanExponential(normalized);
        }

        return normalized.toLocaleString('en-US', { maximumFractionDigits: 10 });
    }

    function formatEntry(entry) {
        const text = String(entry);

        if (text.includes('e')) {
            const value = Number(text);
            return Number.isFinite(value) ? formatNumber(value) : text;
        }

        const parts = text.split('.');
        let integer = parts[0] || '0';
        const decimal = parts.length > 1 ? parts.slice(1).join('.') : null;
        const isNegative = integer.startsWith('-');

        if (isNegative) {
            integer = integer.slice(1);
        }
        if (integer === '') {
            integer = '0';
        }

        const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
        const prefix = isNegative ? '-' : '';
        return decimal === null ? prefix + grouped : prefix + grouped + '.' + decimal;
    }

    /* ---------- Rendering ---------- */
    function render(options) {
        const settings = options || {};
        const displayText = state.error ? state.errorMessage : formatEntry(state.currentEntry);
        const expressionText = getExpressionText() || '\u00A0';
        const expressionChanged = elements.expression.textContent !== expressionText;

        elements.result.textContent = displayText;
        elements.result.classList.toggle('is-error', state.error);
        elements.result.dataset.length = state.error ? 'error' : getLengthBucket(displayText);
        elements.expression.textContent = expressionText;
        elements.statusBadge.textContent = getStatusText();

        if (settings.animate) {
            animateResult();
        }
        if ((settings.animate || settings.animateExpression) && expressionChanged) {
            animateExpression();
        }
    }

    function getLengthBucket(text) {
        if (text.length > 18) {
            return 'very-long';
        }
        if (text.length > 13) {
            return 'long';
        }
        if (text.length > 9) {
            return 'medium';
        }
        return 'normal';
    }

    function getExpressionText() {
        if (state.error) {
            return 'Please press AC to continue';
        }
        if (state.reusedFromHistory) {
            return 'Reused from history';
        }
        if (state.completedExpression) {
            return state.completedExpression;
        }
        if (state.operator && state.previousValue !== null) {
            const left = formatNumber(state.previousValue);
            const sign = OPERATOR_DISPLAY[state.operator];
            let right = state.waitingForOperand ? '' : formatEntry(state.currentEntry);

            if (state.percentApplied && state.percentOperand !== null) {
                right = formatNumber(state.percentOperand) + '%';
            }
            return (left + ' ' + sign + ' ' + right).trim();
        }
        return '';
    }

    function getStatusText() {
        if (state.error) {
            return 'Error';
        }
        if (state.reusedFromHistory) {
            return 'History';
        }
        if (state.completedExpression) {
            return 'Result';
        }
        if (state.operator) {
            return 'Calculating';
        }
        return 'Ready';
    }

    function animateResult() {
        window.clearTimeout(resultAnimationTimer);
        elements.result.classList.remove('is-updating');
        void elements.result.offsetWidth; // Restart the animation if it is already running.
        elements.result.classList.add('is-updating');
        resultAnimationTimer = window.setTimeout(function () {
            elements.result.classList.remove('is-updating');
        }, 380);
    }

    function animateExpression() {
        window.clearTimeout(expressionAnimationTimer);
        elements.expression.classList.remove('is-updating');
        void elements.expression.offsetWidth;
        elements.expression.classList.add('is-updating');
        expressionAnimationTimer = window.setTimeout(function () {
            elements.expression.classList.remove('is-updating');
        }, 340);
    }

    function announce(message) {
        window.clearTimeout(announceTimer);
        elements.liveRegion.textContent = '';
        announceTimer = window.setTimeout(function () {
            elements.liveRegion.textContent = message;
        }, 60);
    }

    /* ---------- Calculator actions ---------- */
    function inputDigit(digit) {
        if (state.error) {
            resetCalculator();
        }
        beginFreshEntryIfNeeded();

        if (state.waitingForOperand) {
            state.currentEntry = digit;
            state.waitingForOperand = false;
        } else if (state.currentEntry.includes('e')) {
            state.currentEntry = digit;
        } else if (state.currentEntry === '0') {
            state.currentEntry = digit;
        } else if (state.currentEntry === '-0') {
            state.currentEntry = '-' + digit;
        } else if (countDigits(state.currentEntry) >= MAX_DIGITS) {
            announce('Maximum number length reached');
            return;
        } else {
            state.currentEntry += digit;
        }

        render();
    }

    function inputDecimal() {
        if (state.error) {
            resetCalculator();
        }
        beginFreshEntryIfNeeded();

        if (state.waitingForOperand || state.currentEntry.includes('e')) {
            state.currentEntry = '0.';
            state.waitingForOperand = false;
        } else if (!state.currentEntry.includes('.')) {
            state.currentEntry += '.';
        }

        render();
    }

    function toggleSign() {
        if (state.error) {
            return;
        }

        if (state.waitingForOperand) {
            // After an operator, allow entering a negative second operand.
            state.currentEntry = '-0';
            state.waitingForOperand = false;
            state.completedExpression = '';
            state.reusedFromHistory = false;
            state.percentApplied = false;
            state.percentOperand = null;
            render();
            return;
        }

        state.completedExpression = '';
        state.reusedFromHistory = false;
        state.percentApplied = false;
        state.percentOperand = null;

        const value = parseEntry();
        if (value === null) {
            setError('Invalid calculation');
            render({ animate: true });
            return;
        }

        if (value === 0) {
            state.currentEntry = state.currentEntry.startsWith('-') ? '0' : '-0';
        } else {
            state.currentEntry = state.currentEntry.startsWith('-')
                ? state.currentEntry.slice(1)
                : '-' + state.currentEntry;
        }
        render();
    }

    function applyPercent() {
        if (state.error) {
            return;
        }

        state.completedExpression = '';
        state.reusedFromHistory = false;
        state.justEvaluated = false;

        if (state.waitingForOperand) {
            const base = state.previousValue !== null ? state.previousValue : parseEntry();
            if (base === null) {
                setError('Invalid calculation');
                render({ animate: true });
                return;
            }
            const result = roundResult(base / 100);
            if (!Number.isFinite(result)) {
                setError('That number is too large to display');
                render({ animate: true });
                return;
            }
            state.currentEntry = numberToRawString(result);
            state.waitingForOperand = false;
            state.percentApplied = false;
            state.percentOperand = null;
            render();
            return;
        }

        const value = parseEntry();
        if (value === null) {
            setError('Invalid calculation');
            render({ animate: true });
            return;
        }

        let result;
        if ((state.operator === '+' || state.operator === '-') && state.previousValue !== null) {
            // 200 + 10% means "add 10% of 200", so the operand becomes 20.
            result = roundResult(state.previousValue * value / 100);
            state.percentApplied = true;
            state.percentOperand = value;
        } else {
            result = roundResult(value / 100);
            state.percentApplied = false;
            state.percentOperand = null;
        }

        if (!Number.isFinite(result)) {
            setError('That number is too large to display');
            render({ animate: true });
            return;
        }

        state.currentEntry = numberToRawString(result);
        render();
    }

    function chooseOperator(operator) {
        if (state.error) {
            return;
        }

        const currentValue = parseEntry();
        if (currentValue === null) {
            setError('Invalid calculation');
            render({ animate: true });
            return;
        }

        state.completedExpression = '';
        state.reusedFromHistory = false;
        state.justEvaluated = false;
        state.lastOperator = null;
        state.lastOperand = null;

        // Pressing several operators in a row simply replaces the pending one.
        if (state.waitingForOperand && state.operator) {
            state.operator = operator;
            state.percentApplied = false;
            state.percentOperand = null;
            render({ animateExpression: true });
            return;
        }

        if (state.operator && state.previousValue !== null) {
            try {
                const result = calculate(state.previousValue, currentValue, state.operator);
                state.previousValue = result;
                state.currentEntry = numberToRawString(result);
            } catch (error) {
                setError(error.message);
                render({ animate: true });
                return;
            }
        } else {
            state.previousValue = currentValue;
            state.currentEntry = numberToRawString(currentValue);
        }

        state.operator = operator;
        state.waitingForOperand = true;
        state.percentApplied = false;
        state.percentOperand = null;
        render({ animateExpression: true });
    }

    function equals() {
        if (state.error) {
            return;
        }

        let left;
        let right;
        let operator;
        let expression;

        if (state.operator && state.previousValue !== null) {
            left = state.previousValue;
            operator = state.operator;
            right = state.waitingForOperand ? left : parseEntry();

            if (right === null) {
                setError('Invalid calculation');
                render({ animate: true });
                return;
            }

            const rightLabel = state.percentApplied && state.percentOperand !== null
                ? formatNumber(state.percentOperand) + '%'
                : formatNumber(right);
            expression = formatNumber(left) + ' ' + OPERATOR_DISPLAY[operator] + ' ' + rightLabel;
        } else if (state.lastOperator !== null && state.lastOperand !== null) {
            // Repeated "=" keeps applying the previous operation.
            operator = state.lastOperator;
            right = state.lastOperand;
            left = parseEntry();

            if (left === null) {
                setError('Invalid calculation');
                render({ animate: true });
                return;
            }
            expression = formatNumber(left) + ' ' + OPERATOR_DISPLAY[operator] + ' ' + formatNumber(right);
        } else {
            const value = parseEntry();
            state.completedExpression = formatNumber(value === null ? 0 : value) + ' =';
            state.justEvaluated = true;
            render({ animate: true });
            pulseEquals();
            return;
        }

        let result;
        try {
            result = calculate(left, right, operator);
        } catch (error) {
            setError(error.message);
            render({ animate: true });
            return;
        }

        state.currentEntry = numberToRawString(result);
        state.completedExpression = expression;
        state.previousValue = null;
        state.operator = null;
        state.waitingForOperand = false;
        state.justEvaluated = true;
        state.reusedFromHistory = false;
        state.percentApplied = false;
        state.percentOperand = null;
        state.lastOperator = operator;
        state.lastOperand = right;

        addHistory(expression, result);
        render({ animate: true });
        pulseEquals();
        announce(expression + ' equals ' + formatNumber(result));
    }

    function backspace() {
        if (state.error) {
            clearAll();
            return;
        }

        const removeOperator = state.waitingForOperand && state.operator && state.previousValue !== null;
        state.completedExpression = '';
        state.reusedFromHistory = false;
        state.justEvaluated = false;
        state.lastOperator = null;
        state.lastOperand = null;
        state.percentApplied = false;
        state.percentOperand = null;

        if (removeOperator) {
            state.currentEntry = numberToRawString(state.previousValue);
            state.previousValue = null;
            state.operator = null;
            state.waitingForOperand = false;
        } else {
            let entry = state.currentEntry;
            if (entry.includes('e')) {
                const value = parseEntry();
                entry = numberToRawString(value === null ? 0 : value);
            }

            if (entry.length <= 1 || (entry.startsWith('-') && entry.length <= 2)) {
                entry = '0';
            } else {
                entry = entry.slice(0, -1);
                if (entry === '' || entry === '-') {
                    entry = '0';
                }
            }
            state.currentEntry = entry;
        }

        render();
    }

    function clearAll() {
        resetCalculator();
        render({ animate: true });
        announce('Calculator cleared');
    }

    function handleButton(button) {
        const digit = button.dataset.value;
        const operator = button.dataset.operator;
        const action = button.dataset.action;

        flashKey(button);

        if (digit !== undefined) {
            inputDigit(digit);
        } else if (operator) {
            chooseOperator(operator);
        } else {
            switch (action) {
                case 'clear':
                    clearAll();
                    break;
                case 'sign':
                    toggleSign();
                    break;
                case 'percent':
                    applyPercent();
                    break;
                case 'decimal':
                    inputDecimal();
                    break;
                case 'equals':
                    equals();
                    break;
                case 'backspace':
                    backspace();
                    break;
                default:
                    break;
            }
        }
    }

    /* ---------- History ---------- */
    function createId() {
        return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    }

    function readHistory() {
        const raw = storageGet(STORAGE.history);
        if (!raw) {
            return [];
        }

        try {
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) {
                return [];
            }

            return parsed
                .filter(function (entry) {
                    return entry &&
                        typeof entry.expression === 'string' &&
                        typeof entry.display === 'string' &&
                        Number.isFinite(Number(entry.value));
                })
                .slice(0, MAX_HISTORY)
                .map(function (entry) {
                    return {
                        id: typeof entry.id === 'string' ? entry.id : createId(),
                        expression: entry.expression,
                        display: entry.display,
                        value: entry.value,
                        timestamp: typeof entry.timestamp === 'string'
                            ? entry.timestamp
                            : new Date().toISOString()
                    };
                });
        } catch (error) {
            return [];
        }
    }

    function saveHistory() {
        const saved = storageSet(STORAGE.history, JSON.stringify(history));
        if (!saved) {
            announce('History could not be saved on this device');
        }
    }

    function addHistory(expression, result) {
        history.unshift({
            id: createId(),
            expression: expression,
            display: formatNumber(result),
            value: numberToRawString(result),
            timestamp: new Date().toISOString()
        });
        history = history.slice(0, MAX_HISTORY);
        saveHistory();
        renderHistory();
        updateHistoryCount();
    }

    function formatTimestamp(timestamp) {
        const date = new Date(timestamp);
        if (Number.isNaN(date.getTime())) {
            return '';
        }
        return new Intl.DateTimeFormat(undefined, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit'
        }).format(date);
    }

    function renderHistory() {
        const isEmpty = history.length === 0;
        elements.historyEmpty.hidden = !isEmpty;
        elements.historyList.hidden = isEmpty;
        elements.clearHistory.disabled = isEmpty;
        elements.historyList.replaceChildren();

        history.forEach(function (entry, index) {
            const item = document.createElement('li');
            const button = document.createElement('button');
            const expression = document.createElement('span');
            const result = document.createElement('span');
            const meta = document.createElement('div');
            const time = document.createElement('time');
            const reuse = document.createElement('span');

            button.type = 'button';
            button.className = 'history-entry';
            button.dataset.id = entry.id;
            button.style.setProperty(
                '--history-delay',
                (0.1 + Math.min(index, 8) * 0.038).toFixed(3) + 's'
            );

            expression.className = 'history-expression';
            expression.textContent = entry.expression;

            result.className = 'history-result';
            result.textContent = '= ' + entry.display;

            meta.className = 'history-meta';
            time.dateTime = entry.timestamp;
            time.textContent = formatTimestamp(entry.timestamp);
            reuse.className = 'history-reuse';
            reuse.textContent = 'Use result ↗';

            meta.append(time, reuse);
            button.append(expression, result, meta);
            item.append(button);
            elements.historyList.append(item);
        });
    }

    function updateHistoryCount() {
        const count = history.length;
        const visibleCount = count > 99 ? '99+' : String(count);
        const visibleLabel = count === 0 ? 'History' : 'History ' + visibleCount;
        const action = isHistoryOpen() ? 'close panel' : 'open panel';

        elements.historyCount.hidden = count === 0;
        elements.historyCount.textContent = visibleCount;
        elements.historyToggle.setAttribute('aria-label', visibleLabel + ' — ' + action);
    }

    function reuseHistoryResult(entry) {
        const value = Number(entry.value);
        if (!Number.isFinite(value)) {
            return;
        }

        resetCalculator();
        state.currentEntry = numberToRawString(value);
        state.reusedFromHistory = true;
        state.justEvaluated = true;
        render({ animate: true });
        closeHistory();
        announce('Loaded ' + entry.display + ' from history');
    }

    function clearHistory() {
        history = [];
        saveHistory();
        renderHistory();
        updateHistoryCount();
        announce('History cleared');
    }

    /* ---------- History drawer ---------- */
    function isHistoryOpen() {
        return elements.historyPanel.classList.contains('is-open');
    }

    function openHistory() {
        const active = document.activeElement;
        lastFocusedElement = active && active !== document.body && document.contains(active)
            ? active
            : elements.historyToggle;
        elements.historyBackdrop.classList.add('is-visible');
        elements.historyPanel.classList.add('is-open');
        elements.historyPanel.setAttribute('aria-hidden', 'false');
        elements.historyPanel.inert = false;
        elements.historyToggle.setAttribute('aria-expanded', 'true');
        document.body.classList.add('drawer-open');
        updateHistoryCount();
        window.requestAnimationFrame(function () {
            elements.historyClose.focus();
        });
    }

    function closeHistory() {
        if (!isHistoryOpen()) {
            return;
        }

        elements.historyBackdrop.classList.remove('is-visible');
        elements.historyPanel.classList.remove('is-open');
        elements.historyPanel.setAttribute('aria-hidden', 'true');
        elements.historyPanel.inert = true;
        elements.historyToggle.setAttribute('aria-expanded', 'false');
        document.body.classList.remove('drawer-open');
        updateHistoryCount();

        if (lastFocusedElement && document.contains(lastFocusedElement)) {
            lastFocusedElement.focus();
        }
    }

    function trapHistoryFocus(event) {
        const focusable = Array.from(elements.historyPanel.querySelectorAll(
            'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        )).filter(function (element) {
            return element.offsetParent !== null;
        });

        if (focusable.length === 0) {
            event.preventDefault();
            return;
        }

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;

        if (event.shiftKey && (active === first || !elements.historyPanel.contains(active))) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && (active === last || !elements.historyPanel.contains(active))) {
            event.preventDefault();
            first.focus();
        }
    }

    /* ---------- Keyboard support ---------- */
    function bindEvents() {
        elements.keypad.addEventListener('click', function (event) {
            const button = event.target.closest('.key');
            if (button) {
                handleButton(button);
            }
        });

        elements.themeToggle.addEventListener('click', function () {
            const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
            applyTheme(next, { announceChange: true });
            animateThemeIcon();
        });

        elements.historyToggle.addEventListener('click', function () {
            if (isHistoryOpen()) {
                closeHistory();
            } else {
                openHistory();
            }
        });

        elements.historyClose.addEventListener('click', closeHistory);
        elements.historyBackdrop.addEventListener('click', closeHistory);

        elements.clearHistory.addEventListener('click', clearHistory);

        elements.historyList.addEventListener('click', function (event) {
            const button = event.target.closest('.history-entry');
            if (!button) {
                return;
            }
            const entry = history.find(function (item) {
                return item.id === button.dataset.id;
            });
            if (entry) {
                reuseHistoryResult(entry);
            }
        });

        document.addEventListener('keydown', handleDocumentKeydown);
    }

    function handleDocumentKeydown(event) {
        if (isHistoryOpen()) {
            if (event.key === 'Escape') {
                event.preventDefault();
                closeHistory();
            } else if (event.key === 'Tab') {
                trapHistoryFocus(event);
            }
            return;
        }

        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
            return;
        }

        // Let Enter and Space activate focused header buttons normally.
        const target = event.target;
        const nativeControl = target instanceof Element &&
            target.closest('button, a, input, select, textarea');
        if (nativeControl && !target.closest('.key') && (event.key === 'Enter' || event.key === ' ')) {
            return;
        }

        const action = resolveKeyboardKey(event.key);
        if (!action) {
            return;
        }

        event.preventDefault();
        flashKey(findKeyButton(event.key));
        runKeyboardAction(action);
    }

    function resolveKeyboardKey(key) {
        if (/^[0-9]$/.test(key)) {
            return { type: 'digit', value: key };
        }

        switch (key) {
            case '+':
                return { type: 'operator', value: '+' };
            case '-':
                return { type: 'operator', value: '-' };
            case '*':
            case 'x':
            case 'X':
                return { type: 'operator', value: '*' };
            case '/':
                return { type: 'operator', value: '/' };
            case 'Enter':
            case '=':
                return { type: 'action', value: 'equals' };
            case 'Backspace':
                return { type: 'action', value: 'backspace' };
            case 'Escape':
            case 'Delete':
                return { type: 'action', value: 'clear' };
            case '.':
                return { type: 'action', value: 'decimal' };
            case '%':
                return { type: 'action', value: 'percent' };
            default:
                return null;
        }
    }

    function findKeyButton(key) {
        if (/^[0-9]$/.test(key)) {
            return elements.keypad.querySelector('[data-value="' + key + '"]');
        }

        switch (key) {
            case '+':
            case '-':
            case '*':
            case 'x':
            case 'X':
            case '/': {
                const value = key === 'x' || key === 'X' ? '*' : key;
                return elements.keypad.querySelector('[data-operator="' + value + '"]');
            }
            case 'Enter':
            case '=':
                return elements.keypad.querySelector('[data-action="equals"]');
            case 'Backspace':
                return elements.keypad.querySelector('[data-action="backspace"]');
            case 'Escape':
            case 'Delete':
                return elements.keypad.querySelector('[data-action="clear"]');
            case '.':
                return elements.keypad.querySelector('[data-action="decimal"]');
            case '%':
                return elements.keypad.querySelector('[data-action="percent"]');
            default:
                return null;
        }
    }

    function runKeyboardAction(action) {
        if (action.type === 'digit') {
            inputDigit(action.value);
        } else if (action.type === 'operator') {
            chooseOperator(action.value);
        } else {
            switch (action.value) {
                case 'equals':
                    equals();
                    break;
                case 'backspace':
                    backspace();
                    break;
                case 'clear':
                    clearAll();
                    break;
                case 'decimal':
                    inputDecimal();
                    break;
                case 'percent':
                    applyPercent();
                    break;
                default:
                    break;
            }
        }
    }

    function flashKey(button) {
        if (!button) {
            return;
        }

        const previousTimer = keyFlashTimers.get(button);
        if (previousTimer) {
            window.clearTimeout(previousTimer);
        }

        button.classList.add('is-key-active');
        const timer = window.setTimeout(function () {
            button.classList.remove('is-key-active');
            keyFlashTimers.delete(button);
        }, 130);
        keyFlashTimers.set(button, timer);
    }

    function pulseEquals() {
        const button = elements.keypad.querySelector('[data-action="equals"]');
        if (!button) {
            return;
        }

        window.clearTimeout(equalsPulseTimer);
        button.classList.remove('is-celebrating');
        void button.offsetWidth;
        button.classList.add('is-celebrating');
        equalsPulseTimer = window.setTimeout(function () {
            button.classList.remove('is-celebrating');
        }, 680);
    }

    function animateThemeIcon() {
        window.clearTimeout(themeAnimationTimer);
        elements.themeToggle.classList.remove('is-theme-switching');
        void elements.themeToggle.offsetWidth;
        elements.themeToggle.classList.add('is-theme-switching');
        themeAnimationTimer = window.setTimeout(function () {
            elements.themeToggle.classList.remove('is-theme-switching');
        }, 460);
    }
})();
