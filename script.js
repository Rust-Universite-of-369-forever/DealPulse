/* ==========================================================================
   DealPulse — script.js (enhanced)
   Режимы работы:
     - Внутри Bitrix24 (placement): реальные данные через BX24.batch()
     - Вне Bitrix24 / при ошибке: демо-режим на mockDealData
   ========================================================================== */

(function () {
  'use strict';

  // ─── HELPERS ────────────────────────────────────────────────────────────
  function daysAgo(n) {
    var d = new Date(); d.setDate(d.getDate() - n); return d.toISOString();
  }
  function act(id, type, subject, date) {
    return { ID: String(id), TYPE_ID: type, SUBJECT: subject, START_TIME: date, COMPLETED: 'N' };
  }
  function task(id, title, status, deadline) {
    return { ID: String(id), TITLE: title, STATUS: status, DEADLINE: deadline };
  }

  // ─── MOCK DATA ──────────────────────────────────────────────────────────
  // Демо: сделка на стадии NEGOTIATION (норма 14 дней), дата перехода — 20 дней назад.
  // Это моделирует превышение нормы, чтобы протестировать инсайты и штрафы в демо-режиме.
  var mockDealData = {
    deal: {
      ID: '1042', TITLE: 'Внедрение CRM — ООО Технопром',
      STAGE_ID: 'NEGOTIATION', OPPORTUNITY: '850000', CURRENCY_ID: 'RUB',
      PROBABILITY: '65', DATE_CREATE: daysAgo(47), DATE_MODIFY: daysAgo(3),
      CLOSEDATE: daysAgo(-14),
      ASSIGNED_BY_ID: '5', CONTACT_ID: '12', COMPANY_ID: '7',
      CATEGORY_ID: '0',
      // Дата перехода на текущую стадию — 20 дней назад (норма для NEGOTIATION = 14)
      _STAGE_DATE: daysAgo(20),
      // UF fields demo
      UF_CRM_1_LINK: 'https://example.com/project',
      UF_CRM_1_BUDGET_APPROVED: '1',
      UF_CRM_1_NEXT_MEETING: daysAgo(-2),
      UF_CRM_1_COMMENT: 'Клиент заинтересован в расширении модуля аналитики',
      UF_CRM_1_PRIORITY: 'HIGH',
      UF_CRM_1_EMPTY_FIELD: ''
    },
    activities: [
      act(1, 'CALL', 'Звонок: обсуждение КП', daysAgo(1)),
      act(2, 'EMAIL', 'Письмо: отправлен договор', daysAgo(2)),
      act(3, 'CALL', 'Звонок: уточнение деталей', daysAgo(4)),
      act(4, 'MEETING', 'Встреча: презентация решения', daysAgo(6)),
      act(5, 'EMAIL', 'Письмо: ответ на вопросы', daysAgo(7)),
      act(6, 'CALL', 'Звонок: первичный контакт', daysAgo(10)),
      act(7, 'EMAIL', 'Письмо: коммерческое предложение', daysAgo(12)),
      act(8, 'MEETING', 'Встреча: демонстрация системы', daysAgo(15)),
      act(9, 'CALL', 'Звонок: follow-up', daysAgo(18)),
      act(10, 'EMAIL', 'Письмо: технические требования', daysAgo(21)),
      act(11, 'CALL', 'Звонок: переговоры о цене', daysAgo(24)),
      act(12, 'MEETING', 'Встреча: знакомство с командой', daysAgo(28)),
      act(13, 'EMAIL', 'Письмо: NDA подписан', daysAgo(31))
    ],
    tasks: [
      task(1, 'Подготовить финальный договор', '2', daysAgo(-3)),
      task(2, 'Согласовать техническое задание', '5', daysAgo(-7)),
      task(3, 'Выставить счёт на предоплату', '2', daysAgo(1)),
      task(4, 'Провести повторную презентацию', '3', daysAgo(2)),
      task(5, 'Передать контакты в юридический отдел', '3', daysAgo(5))
    ],
    responsible: {
      ID: '5', NAME: 'Алексей', LAST_NAME: 'Иванов',
      WORK_POSITION: 'Менеджер по продажам',
      PERSONAL_PHOTO: '', EMAIL: [{ VALUE: 'alexey@technoprom.ru' }]
    },
    contact: { ID: '12', NAME: 'Дмитрий', LAST_NAME: 'Смирнов', POST: 'Директор по развитию' },
    company: { ID: '7', TITLE: 'ООО Технопром' },
    similarDeals: [
      { ID: '980', TITLE: 'Автоматизация склада — ЗАО Логист', OPPORTUNITY: '720000', CURRENCY_ID: 'RUB',
        STAGE_ID: 'WON', PROBABILITY: '100', DATE_CREATE: daysAgo(90), CATEGORY_ID: '0',
        ASSIGNED_BY_ID: '5', _result: 'won' },
      { ID: '1015', TITLE: 'CRM для отдела продаж — ИП Петров', OPPORTUNITY: '950000', CURRENCY_ID: 'RUB',
        STAGE_ID: 'NEGOTIATION', PROBABILITY: '60', DATE_CREATE: daysAgo(35), CATEGORY_ID: '0',
        ASSIGNED_BY_ID: '5', _result: 'open' },
      { ID: '1003', TITLE: 'Внедрение ERP — ООО МашСтрой', OPPORTUNITY: '1100000', CURRENCY_ID: 'RUB',
        STAGE_ID: 'LOSE', PROBABILITY: '0', DATE_CREATE: daysAgo(60), CATEGORY_ID: '0',
        ASSIGNED_BY_ID: '3', _result: 'lost' }
    ]
  };

  // ─── STATE ──────────────────────────────────────────────────────────────
  var state = {
    dealId: null,
    isDemo: false,
    forecastSeed: null,
    heatmapMatrix: null,
    charts: { heatmap: null, forecast: null },
    accOpen: { info: true, uf: false, similar: true },
    stageNames: {}
  };

  // ─── API RATE LIMITER ────────────────────────────────────────────────────
  // Hard cap: 50 BX24 API calls per page session.
  // Each BX24.batch() counts as N calls (one per key in the batch object).
  // BX24.callMethod() counts as 1 call.
  // When the cap is reached all further calls are blocked and a warning
  // banner is shown instead of silently failing.

  var rl = {
    LIMIT: 50,
    used: 0,
    blocked: false,

    // Returns how many "slots" a batch cmd object consumes
    _batchSize: function (cmds) {
      return cmds && typeof cmds === 'object' ? Object.keys(cmds).length : 1;
    },

    // Try to consume `n` slots. Returns true if allowed, false if blocked.
    _consume: function (n) {
      if (this.blocked) return false;
      if (this.used + n > this.LIMIT) {
        this.blocked = true;
        this._showWarning();
        return false;
      }
      this.used += n;
      this._updateCounter();
      return true;
    },

    // Wrapped BX24.batch() — counts keys in cmds object
    batch: function (cmds, cb) {
      var n = this._batchSize(cmds);
      if (!this._consume(n)) {
        console.warn('[DealPulse][RateLimit] batch blocked (' + n + ' calls, used=' + this.used + '/' + this.LIMIT + ')');
        if (typeof cb === 'function') cb({});
        return;
      }
      console.info('[DealPulse][RateLimit] batch +' + n + ' → ' + this.used + '/' + this.LIMIT);
      BX24.batch(cmds, cb);
    },

    // Wrapped BX24.callMethod() — counts as 1 call
    callMethod: function (method, params, cb) {
      if (!this._consume(1)) {
        console.warn('[DealPulse][RateLimit] callMethod blocked (used=' + this.used + '/' + this.LIMIT + ')');
        // Return a fake result object that mirrors BX24's response API
        if (typeof cb === 'function') {
          cb({
            error: function () { return { code: 'RATE_LIMIT', description: 'Client-side API cap reached' }; },
            data:  function () { return []; }
          });
        }
        return;
      }
      console.info('[DealPulse][RateLimit] callMethod ' + method + ' → ' + this.used + '/' + this.LIMIT);
      BX24.callMethod(method, params, cb);
    },

    _updateCounter: function () {
      var el = document.getElementById('dp-api-counter');
      if (!el) return;
      var pct = Math.round((this.used / this.LIMIT) * 100);
      el.textContent = this.used + ' / ' + this.LIMIT;
      var bar = document.getElementById('dp-api-bar-fill');
      if (bar) {
        bar.style.width = Math.min(pct, 100) + '%';
        bar.style.background = pct >= 90 ? '#f85149' : pct >= 70 ? '#d2a21f' : '#388bfd';
      }
    },

    _showWarning: function () {
      this._updateCounter();
      var el = document.getElementById('dp-ratelimit-banner');
      if (el) el.style.display = 'flex';
    },

    reset: function () {
      this.used = 0;
      this.blocked = false;
      var el = document.getElementById('dp-ratelimit-banner');
      if (el) el.style.display = 'none';
      this._updateCounter();
    }
  };

  // ─── DOM HELPERS ────────────────────────────────────────────────────────
  function $(id) { return document.getElementById(id); }

  function showLoader(text) {
    var el = $('dp-loader');
    if (!el) return;
    el.style.display = 'flex'; el.style.opacity = '1';
    if (text) $('dp-loader-text').textContent = text;
  }
  function hideLoader() {
    var el = $('dp-loader');
    if (!el) return;
    el.style.opacity = '0';
    setTimeout(function () { el.style.display = 'none'; }, 300);
  }
  function showError(message) {
    var banner = $('dp-error-banner');
    $('dp-error-text').textContent = message;
    banner.classList.add('show');
  }
  function hideError() { $('dp-error-banner').classList.remove('show'); }

  function openModal(title, html) {
    $('dp-modal-title').textContent = title;
    $('dp-modal-body').innerHTML = html;
    $('dp-modal-backdrop').classList.add('show');
  }
  function closeModal() { $('dp-modal-backdrop').classList.remove('show'); }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmtDate(iso, opts) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleDateString('ru', opts || { day: 'numeric', month: 'long', year: 'numeric' });
    } catch (e) { return iso; }
  }

  function fmtMoney(amount, currency) {
    var sym = { RUB: '₽', USD: '$', EUR: '€' }[currency] || currency || '';
    return Number(amount || 0).toLocaleString('ru') + ' ' + sym;
  }

  // ─── ACCORDION ──────────────────────────────────────────────────────────
  function toggleAcc(key) {
    state.accOpen[key] = !state.accOpen[key];
    var header = $('acc-' + key + '-header');
    var body = $('acc-' + key + '-body');
    if (!header || !body) return;
    if (state.accOpen[key]) {
      header.classList.add('acc-open');
      body.classList.add('acc-open');
    } else {
      header.classList.remove('acc-open');
      body.classList.remove('acc-open');
    }
  }

  // ─── BX24 INIT ──────────────────────────────────────────────────────────
  function init() {
    if (typeof BX24 === 'undefined') {
      console.warn('[DealPulse] BX24 SDK не найден — запуск в демо-режиме');
      runDemo();
      return;
    }
    try {
      BX24.init(function () {
        var info = null;
        try { info = BX24.placement.info(); } catch (e) {
          console.warn('[DealPulse] placement.info() недоступен:', e);
        }
        var dealId = info && info.options && (info.options.ID || info.options.id);
        if (!dealId) {
          console.info('[DealPulse] ID сделки не передан — демо-режим');
          runDemo();
          return;
        }
        state.dealId = dealId;
        loadData(dealId);
      });
    } catch (e) {
      console.error('[DealPulse] BX24.init() выбросил ошибку:', e);
      runDemo();
    }
  }

  function runDemo() {
    state.isDemo = true;
    state.dealId = mockDealData.deal.ID;
    window.dealData = JSON.parse(JSON.stringify(mockDealData));
    hideError();
    renderAll();
    hideLoader();
  }

  // ─── LOAD REAL DATA ─────────────────────────────────────────────────────
  function loadData(dealId) {
    showLoader('Загрузка данных сделки…');
    hideError();

    rl.batch({
      deal: ['crm.deal.get', { id: dealId }],
      activities: ['crm.activity.list', {
        filter: { OWNER_TYPE_ID: 2, OWNER_ID: dealId },
        select: ['ID', 'TYPE_ID', 'PROVIDER_ID', 'START_TIME', 'SUBJECT', 'COMPLETED'],
        order: { START_TIME: 'DESC' }
      }],
      tasks: ['tasks.task.list', {
        filter: { 'UF_CRM_TASK': ['D_' + dealId] },
        select: ['ID', 'TITLE', 'STATUS', 'DEADLINE']
      }]
    }, function (result) {
      try {
        var dealRes = result.deal;
        if (!dealRes || dealRes.error()) {
          throw new Error('Не удалось получить данные сделки: ' + JSON.stringify(dealRes ? dealRes.error() : 'нет ответа'));
        }
        var deal = dealRes.data();
        if (!deal || !deal.ID) throw new Error('Сделка не найдена (ID: ' + dealId + ')');

        var actRes = result.activities;
        var rawAct = (actRes && !actRes.error()) ? actRes.data() : [];
        var typeMap = { '1': 'CALL', '2': 'MEETING', '4': 'EMAIL' };
        var activities = (rawAct || []).map(function (a) {
          return {
            ID: a.ID,
            TYPE_ID: typeMap[String(a.TYPE_ID)] || String(a.TYPE_ID),
            SUBJECT: a.SUBJECT || '',
            START_TIME: a.START_TIME || a.CREATED || new Date().toISOString(),
            COMPLETED: a.COMPLETED
          };
        });
        activities.sort(function (a, b) { return new Date(b.START_TIME) - new Date(a.START_TIME); });

        var tasks = [];
        try {
          var taskRes = result.tasks;
          if (taskRes && !taskRes.error()) {
            var raw = taskRes.data();
            if (raw && Array.isArray(raw.tasks)) tasks = raw.tasks;
            else if (Array.isArray(raw)) tasks = raw;
          }
        } catch (e) {
          console.warn('[DealPulse] Ошибка парсинга задач:', e);
        }

        window.dealData = { deal: deal, activities: activities, tasks: tasks,
          responsible: null, contact: null, company: null, similarDeals: [] };
        state.isDemo = false;

        renderAll();
        hideLoader();

        // Загружаем дополнительные данные после первичного рендера
        loadExtendedData(deal);

      } catch (e) {
        console.error('[DealPulse] Ошибка обработки данных:', e);
        showError('Не удалось загрузить данные сделки: ' + e.message + '. Показаны демо-данные.');
        runDemo();
      }
    });
  }

  // ─── LOAD EXTENDED DATA (responsible, contact, company, similar deals) ──
  function loadExtendedData(deal) {
    if (typeof BX24 === 'undefined') return;

    var batchCmds = {};

    // Ответственный
    if (deal.ASSIGNED_BY_ID) {
      batchCmds.responsible = ['user.get', { ID: deal.ASSIGNED_BY_ID }];
    }
    // Контакт
    if (deal.CONTACT_ID) {
      batchCmds.contact = ['crm.contact.get', { id: deal.CONTACT_ID }];
    }
    // Компания
    if (deal.COMPANY_ID) {
      batchCmds.company = ['crm.company.get', { id: deal.COMPANY_ID }];
    }
    // История изменений стадии
    if (deal.ID) {
      batchCmds.timeline = ['crm.stagehistory.list', {
        entityTypeId: 2, entityId: deal.ID,
        order: { CREATED_TIME: 'DESC' }, limit: 1
      }];
    }

    if (!Object.keys(batchCmds).length) return;

    rl.batch(batchCmds, function (res) {
      // Ответственный
      try {
        var respRes = res.responsible;
        if (respRes && !respRes.error()) {
          var users = respRes.data();
          window.dealData.responsible = Array.isArray(users) ? users[0] : users;
        }
      } catch (e) { console.warn('[DealPulse] responsible error:', e); }

      // Контакт
      try {
        var contactRes = res.contact;
        if (contactRes && !contactRes.error()) {
          window.dealData.contact = contactRes.data();
        }
      } catch (e) { console.warn('[DealPulse] contact error:', e); }

      // Компания
      try {
        var companyRes = res.company;
        if (companyRes && !companyRes.error()) {
          window.dealData.company = companyRes.data();
        }
      } catch (e) { console.warn('[DealPulse] company error:', e); }

      // История стадий — дата перехода
      try {
        var tlRes = res.timeline;
        if (tlRes && !tlRes.error()) {
          var tlData = tlRes.data();
          var items = Array.isArray(tlData) ? tlData : (tlData && tlData.items ? tlData.items : []);
          if (items.length) window.dealData.deal._STAGE_DATE = items[0].CREATED_TIME;
        }
      } catch (e) { console.warn('[DealPulse] timeline error:', e); }

      renderDealInfo();
      renderUfFields();
      loadSimilarDeals(deal);
    });
  }

  // ─── LOAD SIMILAR DEALS ─────────────────────────────────────────────────
  function loadSimilarDeals(deal) {
    if (typeof BX24 === 'undefined') return;

    var amount = Number(deal.OPPORTUNITY || 0);
    var filter = {
      '!=ID': deal.ID,
      STAGE_ID: deal.STAGE_ID || undefined
    };

    // фильтр по ±30% суммы, если указана
    if (amount > 0) {
      filter['>=OPPORTUNITY'] = String(Math.round(amount * 0.7));
      filter['<=OPPORTUNITY'] = String(Math.round(amount * 1.3));
    }
    if (deal.CATEGORY_ID) filter.CATEGORY_ID = deal.CATEGORY_ID;
    if (deal.ASSIGNED_BY_ID) filter.ASSIGNED_BY_ID = deal.ASSIGNED_BY_ID;

    rl.callMethod('crm.deal.list', {
      filter: filter,
      select: ['ID', 'TITLE', 'OPPORTUNITY', 'CURRENCY_ID', 'STAGE_ID', 'PROBABILITY', 'DATE_CREATE', 'CLOSEDATE', 'ASSIGNED_BY_ID'],
      order: { DATE_MODIFY: 'DESC' },
      limit: 8
    }, function (res) {
      try {
        var items = [];
        if (!res.error()) items = res.data() || [];

        // Если по ответственному нашли мало — ищем ещё без него
        if (items.length < 3 && deal.ASSIGNED_BY_ID) {
          var filter2 = {
            '!=ID': deal.ID,
            STAGE_ID: deal.STAGE_ID || undefined
          };
          if (amount > 0) {
            filter2['>=OPPORTUNITY'] = String(Math.round(amount * 0.7));
            filter2['<=OPPORTUNITY'] = String(Math.round(amount * 1.3));
          }
          if (deal.CATEGORY_ID) filter2.CATEGORY_ID = deal.CATEGORY_ID;

          rl.callMethod('crm.deal.list', {
            filter: filter2,
            select: ['ID', 'TITLE', 'OPPORTUNITY', 'CURRENCY_ID', 'STAGE_ID', 'PROBABILITY', 'DATE_CREATE', 'CLOSEDATE'],
            order: { DATE_MODIFY: 'DESC' },
            limit: 5
          }, function (res2) {
            var extra = (!res2.error() ? res2.data() : []) || [];
            // Объединяем без дублей
            var ids = items.map(function (x) { return x.ID; });
            extra.forEach(function (x) { if (ids.indexOf(x.ID) === -1) items.push(x); });
            window.dealData.similarDeals = items.slice(0, 5);
            renderSimilarDeals();
          });
          return;
        }

        window.dealData.similarDeals = items.slice(0, 5);
        renderSimilarDeals();
      } catch (e) {
        console.warn('[DealPulse] similarDeals error:', e);
        renderSimilarDeals();
      }
    });
  }

  // ─── RETRY / REFRESH ────────────────────────────────────────────────────
  function retry() {
    hideError();
    if (state.dealId && typeof BX24 !== 'undefined') {
      showLoader('Повторная загрузка…');
      loadData(state.dealId);
    } else {
      runDemo();
    }
  }

  function refresh() {
    var btn = $('refresh-btn');
    var icon = $('refresh-icon');
    btn.disabled = true;
    icon.style.display = 'inline-block';
    icon.style.animation = 'dp-spin .6s linear infinite';

    var done = function () {
      btn.disabled = false;
      icon.style.animation = '';
    };

    if (typeof BX24 !== 'undefined' && state.dealId && !state.isDemo) {
      rl.batch({
        deal: ['crm.deal.get', { id: state.dealId }],
        activities: ['crm.activity.list', {
          filter: { OWNER_TYPE_ID: 2, OWNER_ID: state.dealId },
          select: ['ID', 'TYPE_ID', 'PROVIDER_ID', 'START_TIME', 'SUBJECT', 'COMPLETED'],
          order: { START_TIME: 'DESC' }
        }],
        tasks: ['tasks.task.list', {
          filter: { 'UF_CRM_TASK': ['D_' + state.dealId] },
          select: ['ID', 'TITLE', 'STATUS', 'DEADLINE']
        }]
      }, function (result) {
        try {
          var dealRes = result.deal;
          if (!dealRes || dealRes.error()) throw new Error('crm.deal.get error');
          var deal = dealRes.data();

          var actRes = result.activities;
          var rawAct = (actRes && !actRes.error()) ? actRes.data() : [];
          var typeMap = { '1': 'CALL', '2': 'MEETING', '4': 'EMAIL' };
          var activities = (rawAct || []).map(function (a) {
            return {
              ID: a.ID,
              TYPE_ID: typeMap[String(a.TYPE_ID)] || String(a.TYPE_ID),
              SUBJECT: a.SUBJECT || '',
              START_TIME: a.START_TIME || a.CREATED || new Date().toISOString(),
              COMPLETED: a.COMPLETED
            };
          });
          activities.sort(function (a, b) { return new Date(b.START_TIME) - new Date(a.START_TIME); });

          var tasks = [];
          var taskRes = result.tasks;
          if (taskRes && !taskRes.error()) {
            var raw = taskRes.data();
            if (raw && Array.isArray(raw.tasks)) tasks = raw.tasks;
            else if (Array.isArray(raw)) tasks = raw;
          }

          // Сохраняем расширенные данные
          var prev = window.dealData || {};
          window.dealData = {
            deal: deal, activities: activities, tasks: tasks,
            responsible: prev.responsible || null,
            contact: prev.contact || null,
            company: prev.company || null,
            similarDeals: prev.similarDeals || []
          };
          renderAll();
          hideError();
          loadExtendedData(deal);
        } catch (e) {
          showError('Не удалось обновить данные: ' + e.message);
        }
        done();
      });
    } else {
      setTimeout(function () {
        state.forecastSeed = null;
        renderAll();
        done();
      }, 400);
    }
  }

  // ─── RENDER ALL ─────────────────────────────────────────────────────────
  function renderAll() {
    var score = calculateDealHealth();
    renderHeader(score);
    renderHeatmap();
    renderForecastChart();
    renderInsights(score);
    renderDealInfo();
    renderUfFields();
    renderSimilarDeals();
    enableNotes();
    loadNotes();
  }


  // ─── НОРМАТИВЫ ДЛИТЕЛЬНОСТИ СТАДИЙ ─────────────────────────────────────
  // Словарь нормативных дней для воронки по умолчанию (CATEGORY_ID = '0').
  // Используется для расчёта превышения нормы без дополнительных API-запросов.
  var STAGE_NORMS = {
    'NEW':          3,
    'IN_WORK':      7,
    'NEGOTIATION':  14,
    'PREPARATION':  10,
    'QUALIFICATION': 5,
    'EXECUTING':    20,
    'WON':          0,   // закрытые стадии — не штрафуем
    'LOSE':         0,
    'LOST':         0,
    'WIN':          0
  };
  // Дефолтное значение, если стадия не найдена в словаре
  var STAGE_NORM_DEFAULT = 10;

  // Возвращает объект { daysOnStage, norm, overloadRatio, isFinished }
  // overloadRatio: 0 = норма, 0.5 = на 50% больше нормы, 1.0 = превышение в 2 раза
  function getStageOverload() {
    var deal = window.dealData.deal;
    var stageId = (deal.STAGE_ID || '').toUpperCase();

    // Закрытые стадии — не штрафуем
    var norm = STAGE_NORMS.hasOwnProperty(stageId) ? STAGE_NORMS[stageId] : STAGE_NORM_DEFAULT;
    if (norm === 0) return { daysOnStage: 0, norm: 0, overloadRatio: 0, isFinished: true };

    // Дата начала текущей стадии: _STAGE_DATE (из crm.stagehistory.list) или DATE_CREATE
    var stageStart = deal._STAGE_DATE
      ? new Date(deal._STAGE_DATE).getTime()
      : new Date(deal.DATE_CREATE || Date.now()).getTime();

    var daysOnStage = Math.max(0, Math.floor((Date.now() - stageStart) / (24 * 3600 * 1000)));
    var overloadRatio = norm > 0 ? Math.max(0, (daysOnStage - norm) / norm) : 0;

    return { daysOnStage: daysOnStage, norm: norm, overloadRatio: overloadRatio, isFinished: false };
  }

  // ─── HEALTH SCORE ───────────────────────────────────────────────────────
  function calculateDealHealth() {
    var d = window.dealData;
    var now = Date.now();
    var week = 7 * 24 * 3600 * 1000;
    var score = 0;

    var recent = d.activities.filter(function (a) { return new Date(a.START_TIME) > now - week; });
    score += Math.min(recent.length * 6, 30);

    var last = d.activities.length ? new Date(d.activities[0].START_TIME).getTime() : 0;
    if ((now - last) / (24 * 3600 * 1000) > 5) score -= 20;

    score += Math.round(parseInt(d.deal.PROBABILITY || 0, 10) * 0.3);

    var overdue = d.tasks.filter(function (t) {
      return t.DEADLINE && new Date(t.DEADLINE) < now && t.STATUS !== '5';
    });
    score -= Math.min(overdue.length * 10, 30);
    score += Math.min(d.tasks.filter(function (t) { return t.STATUS === '2'; }).length * 5, 20);

    // ── Штраф за превышение нормы на стадии ───────────────────────────
    var overload = getStageOverload();
    if (!overload.isFinished) {
      if (overload.overloadRatio >= 1.0) {
        score -= 20; // превышение нормы в 2 раза и более
      } else if (overload.overloadRatio >= 0.5) {
        score -= 10; // превышение нормы на 50–99%
      }
    }

    return Math.max(0, Math.min(100, score));
  }

  // ─── RENDER HEADER ──────────────────────────────────────────────────────
  function renderHeader(score) {
    var d = window.dealData.deal;
    var now = Date.now();
    var created = d.DATE_CREATE ? new Date(d.DATE_CREATE).getTime() : now;
    var daysTotal = Math.max(0, Math.floor((now - created) / (24 * 3600 * 1000)));
    var recentAct = window.dealData.activities.filter(function (a) {
      return new Date(a.START_TIME) > now - 7 * 24 * 3600 * 1000;
    }).length;

    $('deal-name').textContent = d.TITLE || ('Сделка #' + d.ID);
    $('deal-stage').textContent = 'Стадия: ' + (d.STAGE_ID || '—') + (state.isDemo ? '  ·  демо-режим' : '');
    $('m-amount').textContent = fmtMoney(d.OPPORTUNITY, d.CURRENCY_ID);
    $('m-days').textContent = daysTotal;
    $('m-activity').textContent = recentAct;
    $('m-prob').textContent = (d.PROBABILITY || 0) + '%';
    $('score-val').textContent = score;

    var arc = $('score-arc');
    arc.style.strokeDashoffset = String(188.5 - (188.5 * score / 100));

    var color, label, cls;
    if (score >= 60) { color = '#3fb950'; label = 'Хорошо'; cls = 'badge-green'; }
    else if (score >= 35) { color = '#d2a21f'; label = 'Средне'; cls = 'badge-yellow'; }
    else { color = '#f85149'; label = 'Риск'; cls = 'badge-red'; }
    arc.style.stroke = color;

    var badge = $('health-badge');
    badge.textContent = '● ' + label;
    badge.className = 'badge ' + cls;
  }

  // ─── RENDER DEAL INFO ────────────────────────────────────────────────────
  function renderDealInfo() {
    var d = window.dealData;
    var deal = d.deal;

    // ── Ответственный ──────────────────────────────────────────────────
    var resp = d.responsible;
    if (resp) {
      var fullName = [resp.LAST_NAME, resp.NAME, resp.SECOND_NAME].filter(Boolean).join(' ');
      $('resp-name').textContent = fullName || ('Пользователь #' + resp.ID);
      $('resp-role').textContent = resp.WORK_POSITION || resp.UF_DEPARTMENT || '';

      var avatarWrap = $('resp-avatar-wrap');
      var photoUrl = resp.PERSONAL_PHOTO || '';

      if (photoUrl) {
        // photo from user.get can be an object or a URL string
        if (typeof photoUrl === 'object' && photoUrl.src) photoUrl = photoUrl.src;
        if (typeof photoUrl === 'string' && photoUrl.indexOf('http') === 0) {
          avatarWrap.outerHTML = '<img class="resp-avatar" id="resp-avatar-wrap" src="' + escapeHtml(photoUrl) + '" alt="' + escapeHtml(fullName) + '" onerror="this.style.display=\'none\'">';
        } else {
          // Initials fallback
          var initials = ((resp.LAST_NAME || '').charAt(0) + (resp.NAME || '').charAt(0)).toUpperCase();
          var el = $('resp-avatar-wrap');
          if (el) { el.className = 'resp-initials'; el.textContent = initials || '?'; }
        }
      } else {
        var initials2 = ((resp.LAST_NAME || '').charAt(0) + (resp.NAME || '').charAt(0)).toUpperCase();
        var el2 = $('resp-avatar-wrap');
        if (el2) { el2.className = 'resp-initials'; el2.textContent = initials2 || '?'; }
      }
    } else {
      $('resp-name').textContent = deal.ASSIGNED_BY_ID ? 'Пользователь #' + deal.ASSIGNED_BY_ID : '—';
      $('resp-role').textContent = '';
    }

    // ── Контакт / Компания ─────────────────────────────────────────────
    var contact = d.contact;
    var contactEl = $('di-contact');
    if (contact) {
      var cn = [contact.LAST_NAME, contact.NAME].filter(Boolean).join(' ');
      if (contact.POST) cn += ' (' + contact.POST + ')';
      contactEl.textContent = cn || '—';
    } else if (deal.CONTACT_ID) {
      contactEl.textContent = 'Контакт #' + deal.CONTACT_ID;
    } else {
      contactEl.textContent = '—';
    }

    var company = d.company;
    var companyEl = $('di-company');
    if (company) {
      companyEl.textContent = company.TITLE || ('Компания #' + company.ID);
    } else if (deal.COMPANY_ID) {
      companyEl.textContent = 'Компания #' + deal.COMPANY_ID;
    } else {
      companyEl.textContent = '—';
    }

    // ── Даты ───────────────────────────────────────────────────────────
    $('di-created').textContent = fmtDate(deal.DATE_CREATE);
    $('di-modified').textContent = fmtDate(deal.DATE_MODIFY);
    $('di-closedate').textContent = fmtDate(deal.CLOSEDATE);

    // ── Стадия ─────────────────────────────────────────────────────────
    $('di-stage').textContent = deal.STAGE_ID || '—';
    $('di-stage-date').textContent = deal._STAGE_DATE ? fmtDate(deal._STAGE_DATE) : '—';

    // ── Время на текущей стадии (норматив) ─────────────────────────────
    // Строка добавляется динамически (index.html не меняем согласно требованиям)
    if (!$('di-stage-duration')) {
      var stageDateRow = $('di-stage-date');
      if (stageDateRow) {
        var parentRow = stageDateRow.closest('.info-row');
        if (parentRow) {
          var newRow = document.createElement('div');
          newRow.className = 'info-row';
          newRow.innerHTML = '<span class="info-label">Время на стадии</span>'
            + '<span class="info-value" id="di-stage-duration">—</span>';
          parentRow.parentNode.insertBefore(newRow, parentRow.nextSibling);
        }
      }
    }
    var stageEl = $('di-stage-duration');
    if (stageEl) {
      var ov = getStageOverload();
      if (ov.isFinished) {
        stageEl.textContent = '—';
        stageEl.style.color = '';
      } else {
        var durationText = ov.daysOnStage + ' дн.';
        if (ov.norm > 0) {
          durationText += ' из ' + ov.norm;
          if (ov.overloadRatio >= 1.0) {
            durationText += ' ⚠️ превышение в 2×';
            stageEl.style.color = '#f85149';
          } else if (ov.overloadRatio >= 0.5) {
            durationText += ' ⚠️ +' + Math.round(ov.overloadRatio * 100) + '%';
            stageEl.style.color = '#d2a21f';
          } else {
            stageEl.style.color = '#3fb950';
          }
        }
        stageEl.textContent = durationText;
      }
    }

    // ── Сумма ──────────────────────────────────────────────────────────
    $('di-amount').textContent = fmtMoney(deal.OPPORTUNITY, deal.CURRENCY_ID);
  }

  // ─── RENDER UF FIELDS ───────────────────────────────────────────────────
  function renderUfFields() {
    var deal = window.dealData.deal;
    var fields = [];

    Object.keys(deal).forEach(function (key) {
      if (key.indexOf('UF_') !== 0) return;
      var val = deal[key];
      // Skip empty values
      if (val === '' || val === null || val === undefined || val === false) return;
      if (Array.isArray(val) && val.length === 0) return;
      fields.push({ key: key, value: val });
    });

    var countBadge = $('uf-count-badge');
    if (countBadge) countBadge.textContent = fields.length;

    var container = $('uf-fields-list');
    if (!container) return;

    if (!fields.length) {
      container.innerHTML = '<div class="uf-empty">Нет заполненных пользовательских полей</div>';
      return;
    }

    var rows = fields.map(function (f) {
      var label = f.key
        .replace(/^UF_CRM_\d+_/, '')
        .replace(/_/g, ' ')
        .toLowerCase()
        .replace(/^./, function (c) { return c.toUpperCase(); });

      var valHtml = formatUfValue(f.value);
      return '<tr><td>' + escapeHtml(label) + '<br><span style="font-size:10px;opacity:.5">' + escapeHtml(f.key) + '</span></td>'
        + '<td>' + valHtml + '</td></tr>';
    }).join('');

    container.innerHTML = '<table class="uf-table">' + rows + '</table>';
  }

  function formatUfValue(val) {
    if (Array.isArray(val)) {
      return val.map(function (v) { return formatUfValue(v); }).join(', ');
    }
    var str = String(val);

    // URL
    if (/^https?:\/\//i.test(str)) {
      return '<a href="' + escapeHtml(str) + '" target="_blank" rel="noopener">' + escapeHtml(str) + ' ↗</a>';
    }

    // Date
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
      try {
        var d = new Date(str);
        if (!isNaN(d.getTime())) {
          return '<span title="' + escapeHtml(str) + '">' + escapeHtml(d.toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' })) + '</span>';
        }
      } catch (e) {}
    }

    // Boolean
    if (str === '1' || str.toLowerCase() === 'y') return '<span style="color:#3fb950">✓ Да</span>';
    if (str === '0' || str.toLowerCase() === 'n') return '<span style="color:#8b949e">✗ Нет</span>';

    return escapeHtml(str);
  }

  // ─── RENDER SIMILAR DEALS ────────────────────────────────────────────────
  function renderSimilarDeals() {
    var container = $('similar-deals-list');
    if (!container) return;

    var deals = (window.dealData && window.dealData.similarDeals) || [];

    if (!deals.length) {
      container.innerHTML = '<div class="similar-loading" style="color:#484f58">Похожих сделок не найдено</div>';
      return;
    }

    var now = Date.now();
    var html = deals.map(function (sd) {
      var created = sd.DATE_CREATE ? new Date(sd.DATE_CREATE).getTime() : now;
      var daysInWork = Math.max(0, Math.floor((now - created) / (24 * 3600 * 1000)));
      var amount = fmtMoney(sd.OPPORTUNITY, sd.CURRENCY_ID || 'RUB');
      var prob = sd.PROBABILITY || '0';

      var stageId = (sd.STAGE_ID || '').toUpperCase();
      var resultClass = 'sd-open', resultLabel = '● Открыта';
      if (sd._result === 'won' || stageId === 'WON' || stageId.indexOf('WIN') >= 0 || stageId.indexOf('SUCCESS') >= 0) {
        resultClass = 'sd-won'; resultLabel = '✓ Выиграна';
      } else if (sd._result === 'lost' || stageId === 'LOSE' || stageId === 'LOST' || stageId.indexOf('FAIL') >= 0) {
        resultClass = 'sd-lost'; resultLabel = '✕ Проиграна';
      }

      return '<div class="similar-deal-card" onclick="window.dp.openSimilarDeal(\'' + escapeHtml(sd.ID) + '\')">'
        + '<div class="sd-title">' + escapeHtml(sd.TITLE || 'Сделка #' + sd.ID) + '</div>'
        + '<div class="sd-result"><span class="' + resultClass + '">' + resultLabel + '</span></div>'
        + '<div class="sd-meta">'
        + '<span>💰 ' + escapeHtml(amount) + '</span>'
        + '<span>📊 ' + escapeHtml(prob) + '%</span>'
        + '<span>⏱ ' + daysInWork + ' дн.</span>'
        + '<span>🔖 ' + escapeHtml(sd.STAGE_ID || '—') + '</span>'
        + '</div>'
        + '</div>';
    }).join('');

    container.innerHTML = html;
  }

  function openSimilarDeal(dealId) {
    if (typeof BX24 !== 'undefined' && BX24.openSlider) {
      try {
        BX24.openSlider('/crm/deal/details/' + dealId + '/');
        return;
      } catch (e) { console.warn('[DealPulse] openSlider error:', e); }
    }
    // Fallback: показываем модалку с базовой информацией
    var deals = (window.dealData && window.dealData.similarDeals) || [];
    var sd = null;
    for (var i = 0; i < deals.length; i++) { if (deals[i].ID === dealId) { sd = deals[i]; break; } }
    if (!sd) { openModal('Сделка #' + dealId, '<div>Нет данных</div>'); return; }

    var html = '<table>'
      + '<tr><td>ID</td><td>' + escapeHtml(sd.ID) + '</td></tr>'
      + '<tr><td>Название</td><td>' + escapeHtml(sd.TITLE || '—') + '</td></tr>'
      + '<tr><td>Сумма</td><td>' + escapeHtml(fmtMoney(sd.OPPORTUNITY, sd.CURRENCY_ID)) + '</td></tr>'
      + '<tr><td>Стадия</td><td>' + escapeHtml(sd.STAGE_ID || '—') + '</td></tr>'
      + '<tr><td>Вероятность</td><td>' + escapeHtml(sd.PROBABILITY || '0') + '%</td></tr>'
      + '<tr><td>Создана</td><td>' + fmtDate(sd.DATE_CREATE) + '</td></tr>'
      + '</table>';
    openModal('Сделка: ' + escapeHtml(sd.TITLE || '#' + sd.ID), html);
  }

  // ─── RESPONSIBLE MODAL / ACTIONS ─────────────────────────────────────────
  function openResponsibleModal() {
    var resp = window.dealData && window.dealData.responsible;
    if (!resp) return;

    var fullName = [resp.LAST_NAME, resp.NAME, resp.SECOND_NAME].filter(Boolean).join(' ');
    var email = '';
    try {
      var emails = resp.EMAIL || [];
      if (Array.isArray(emails) && emails.length) email = emails[0].VALUE || '';
      else if (typeof emails === 'string') email = emails;
    } catch (e) {}

    var html = '<table>'
      + '<tr><td>Имя</td><td>' + escapeHtml(fullName || '—') + '</td></tr>'
      + (resp.WORK_POSITION ? '<tr><td>Должность</td><td>' + escapeHtml(resp.WORK_POSITION) + '</td></tr>' : '')
      + (email ? '<tr><td>Email</td><td><a href="mailto:' + escapeHtml(email) + '">' + escapeHtml(email) + '</a></td></tr>' : '')
      + (resp.WORK_PHONE ? '<tr><td>Телефон</td><td>' + escapeHtml(resp.WORK_PHONE) + '</td></tr>' : '')
      + '<tr><td>ID</td><td>' + escapeHtml(resp.ID) + '</td></tr>'
      + '</table>'
      + '<div style="margin-top:14px;display:flex;gap:8px">'
      + '<button class="resp-action-btn" style="flex:1;padding:8px;font-size:12px" onclick="window.dp.msgResponsible()">✉ Написать сообщение</button>'
      + '<button class="resp-action-btn" style="flex:1;padding:8px;font-size:12px" onclick="window.dp.openResponsibleProfile()">👤 Открыть профиль</button>'
      + '</div>';
    openModal('👤 ' + (fullName || 'Ответственный'), html);
  }

  function msgResponsible() {
    var resp = window.dealData && window.dealData.responsible;
    if (!resp) return;
    closeModal();

    if (typeof BX24 !== 'undefined' && BX24.openApplication) {
      try {
        BX24.openSlider('/im/open/user/' + resp.ID + '/');
        return;
      } catch (e) {}
    }
    // fallback
    var fullName = [resp.LAST_NAME, resp.NAME].filter(Boolean).join(' ');
    var email = '';
    try {
      var emails = resp.EMAIL || [];
      email = (Array.isArray(emails) && emails.length) ? (emails[0].VALUE || '') : '';
    } catch (e) {}
    if (email) {
      window.open('mailto:' + email);
    } else {
      openModal('Написать сообщение', '<div style="color:#8b949e;font-size:13px">Нет данных для связи с ' + escapeHtml(fullName || 'ответственным') + '.<br>Откройте профиль пользователя в Bitrix24.</div>');
    }
  }

  function openResponsibleProfile() {
    var resp = window.dealData && window.dealData.responsible;
    if (!resp) return;
    closeModal();

    if (typeof BX24 !== 'undefined' && BX24.openSlider) {
      try {
        BX24.openSlider('/company/personal/user/' + resp.ID + '/');
        return;
      } catch (e) {}
    }
    openModal('Профиль', '<div style="color:#8b949e;font-size:13px">Профиль пользователя #' + escapeHtml(resp.ID) + ' недоступен вне Bitrix24.</div>');
  }

  // ─── RENDER HEATMAP ─────────────────────────────────────────────────────
  function renderHeatmap() {
    var activities = window.dealData.activities;
    var types = ['CALL', 'EMAIL', 'MEETING'];
    var typeLabels = { CALL: 'Звонки', EMAIL: 'Письма', MEETING: 'Встречи' };
    var days = 30;
    var now = new Date(); now.setHours(0, 0, 0, 0);

    var matrix = {}, dayLists = {};
    types.forEach(function (t) {
      matrix[t] = []; dayLists[t] = [];
      for (var i = 0; i < days; i++) { matrix[t].push(0); dayLists[t].push([]); }
    });

    activities.forEach(function (a) {
      var type = a.TYPE_ID;
      if (!matrix[type]) return;
      var dd = new Date(a.START_TIME); dd.setHours(0, 0, 0, 0);
      var diff = Math.floor((now - dd) / (24 * 3600 * 1000));
      if (diff >= 0 && diff < days) {
        var idx = days - 1 - diff;
        matrix[type][idx]++;
        dayLists[type][idx].push(a);
      }
    });
    state.heatmapMatrix = { matrix: matrix, dayLists: dayLists, types: types, typeLabels: typeLabels, days: days };

    var total = activities.filter(function (a) {
      return new Date(a.START_TIME) > Date.now() - 30 * 24 * 3600 * 1000;
    }).length;
    $('heatmap-total').textContent = total + ' действий';

    var cats = [], dateLabels = [];
    for (var i = days - 1; i >= 0; i--) {
      var d2 = new Date(); d2.setDate(d2.getDate() - i);
      cats.push(d2.getDate() + '/' + (d2.getMonth() + 1));
      dateLabels.push(d2);
    }
    state.heatmapMatrix.dateLabels = dateLabels;

    if (state.charts.heatmap) { try { state.charts.heatmap.destroy(); } catch (e) {} state.charts.heatmap = null; }

    var chart = new ApexCharts($('heatmap-container'), {
      chart: {
        type: 'heatmap', height: 200, background: 'transparent',
        toolbar: { show: false }, animations: { enabled: true, speed: 600 },
        events: {
          dataPointSelection: function (event, ctx, config) { handleHeatmapClick(config.seriesIndex, config.dataPointIndex); },
          click: function (event, ctx, config) { if (config.dataPointIndex >= 0 && config.seriesIndex >= 0) handleHeatmapClick(config.seriesIndex, config.dataPointIndex); }
        }
      },
      series: types.map(function (t) { return { name: typeLabels[t], data: matrix[t] }; }),
      xaxis: { categories: cats, labels: { show: false }, axisBorder: { show: false }, axisTicks: { show: false } },
      yaxis: { labels: { style: { colors: '#8b949e', fontSize: '11px' } } },
      dataLabels: { enabled: false },
      colors: ['#388bfd'],
      plotOptions: { heatmap: { colorScale: { ranges: [
        { from: 0, to: 0, color: '#1c2128', name: 'нет' },
        { from: 1, to: 1, color: '#388bfd', name: '1' },
        { from: 2, to: 99, color: '#1f6feb', name: '2+' }
      ] } } },
      stroke: { width: 2, colors: ['#0d1117'] },
      tooltip: { theme: 'dark', y: { formatter: function (v) { return v + ' действий'; } } },
      grid: { show: false },
      theme: { mode: 'dark' }
    });
    chart.render();
    state.charts.heatmap = chart;
  }

  function handleHeatmapClick(seriesIndex, dataPointIndex) {
    var hm = state.heatmapMatrix;
    if (!hm) return;
    var type = hm.types[seriesIndex];
    var items = hm.dayLists[type][dataPointIndex];
    var date = hm.dateLabels[dataPointIndex];
    var dateStr = date.toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' });

    var html = '<div style="margin-bottom:8px;color:#8b949e">' + escapeHtml(hm.typeLabels[type]) + ' · ' + escapeHtml(dateStr) + '</div>';
    if (!items || !items.length) {
      html += '<div>Нет активностей этого типа в этот день.</div>';
    } else {
      html += '<div style="display:flex;flex-direction:column;gap:8px">' + items.map(function (a) {
        return '<div style="background:#1c2128;border:1px solid #21262d;border-radius:6px;padding:8px 10px">'
          + '<div style="font-weight:600;margin-bottom:2px">' + escapeHtml(a.SUBJECT || '(без темы)') + '</div>'
          + '<div style="font-size:11px;color:#8b949e">' + escapeHtml(new Date(a.START_TIME).toLocaleString('ru')) + '</div>'
          + '</div>';
      }).join('') + '</div>';
    }
    openModal('Активность за день', html);
  }

  // ─── RENDER FORECAST CHART ──────────────────────────────────────────────
  function renderForecastChart() {
    var prob = parseInt(window.dealData.deal.PROBABILITY || 50, 10);
    var days = 14;
    var cats = [];
    for (var i = days; i >= 0; i--) {
      var d = new Date(); d.setDate(d.getDate() - i);
      cats.push(d.getDate() + '/' + (d.getMonth() + 1));
    }

    var vals, forecast;
    if (state.forecastSeed && state.forecastSeed.prob === prob) {
      vals = state.forecastSeed.vals;
      forecast = state.forecastSeed.forecast;
    } else {
      vals = [];
      var base = Math.max(10, prob - 20);
      for (var j = 0; j <= days; j++) {
        vals.push(Math.round(Math.min(95, Math.max(10, base + (prob - base) * (j / days) + (Math.random() - 0.5) * 8))));
      }
      // Проверяем превышение нормы на стадии — если есть, прогноз идёт вниз
      var fOverload = getStageOverload();
      // Снижение прогноза: -5% при overloadRatio 0.5–0.99, -10% при 1.0+
      var forecastPenalty = 0;
      if (!fOverload.isFinished && fOverload.overloadRatio >= 1.0) {
        forecastPenalty = 10;
      } else if (!fOverload.isFinished && fOverload.overloadRatio >= 0.5) {
        forecastPenalty = 5;
      }

      forecast = [];
      var lastVal = vals[vals.length - 1];
      for (var k = 1; k <= 7; k++) {
        // При наличии перегруза прогноз снижается, иначе растёт как прежде
        var trend = forecastPenalty > 0
          ? (-forecastPenalty / 7) * k   // плавное снижение на penalty за 7 дней
          : k * 1.5;                      // стандартный оптимистичный рост
        forecast.push(Math.min(95, Math.max(10, Math.round(lastVal + trend + (Math.random() - 0.5) * 5))));
      }
      state.forecastSeed = { prob: prob, vals: vals, forecast: forecast, forecastPenalty: forecastPenalty };
    }
    for (var k2 = 1; k2 <= 7; k2++) cats.push('+' + k2 + 'д');

    var allVals = vals.concat(new Array(7).fill(null));
    var forecastVals = new Array(days + 1).fill(null).concat(forecast);

    if (state.charts.forecast) { try { state.charts.forecast.destroy(); } catch (e) {} state.charts.forecast = null; }

    var chart = new ApexCharts($('forecast-chart'), {
      chart: {
        type: 'area', height: 200, background: 'transparent', toolbar: { show: false },
        animations: { enabled: true, speed: 800 },
        events: {
          dataPointSelection: function (event, ctx, config) { handleForecastClick(config.dataPointIndex); }
        }
      },
      series: [
        { name: 'История', data: allVals },
        { name: 'Прогноз', data: forecastVals }
      ],
      xaxis: { categories: cats, labels: { show: false }, axisBorder: { show: false }, axisTicks: { show: false } },
      yaxis: { min: 0, max: 100, labels: { style: { colors: '#8b949e', fontSize: '11px' }, formatter: function (v) { return v + '%'; } } },
      stroke: { curve: 'smooth', width: [2, 2], dashArray: [0, 5] },
      fill: { type: 'gradient', gradient: { shadeIntensity: 1, opacityFrom: 0.3, opacityTo: 0.02, stops: [0, 100] } },
      // Цвет линии прогноза: красный при критическом перегрузе, жёлтый при умеренном
      colors: (function() {
        var fc = (state.forecastSeed && state.forecastSeed.forecastPenalty) || 0;
        var fColor = fc >= 10 ? '#f85149' : fc >= 5 ? '#d2a21f' : '#3fb950';
        return ['#388bfd', fColor];
      }()),
      dataLabels: { enabled: false },
      tooltip: { theme: 'dark', y: { formatter: function (v) { return v ? v + '%' : '—'; } } },
      grid: { borderColor: '#21262d', strokeDashArray: 4 },
      legend: { labels: { colors: '#8b949e' } },
      theme: { mode: 'dark' }
    });
    chart.render();
    state.charts.forecast = chart;
  }

  function handleForecastClick(dataPointIndex) {
    var seed = state.forecastSeed;
    if (!seed) return;
    var days = 14;
    var isForecast = dataPointIndex > days;
    var value, label;

    if (isForecast) {
      value = seed.forecast[dataPointIndex - days - 1];
      var d = new Date(); d.setDate(d.getDate() + (dataPointIndex - days));
      label = d.toLocaleDateString('ru', { day: 'numeric', month: 'long' }) + ' (прогноз)';
    } else {
      value = seed.vals[dataPointIndex];
      var d2 = new Date(); d2.setDate(d2.getDate() - (days - dataPointIndex));
      label = d2.toLocaleDateString('ru', { day: 'numeric', month: 'long' });
    }

    var html = '<table>'
      + '<tr><td>Дата</td><td>' + escapeHtml(label) + '</td></tr>'
      + '<tr><td>Вероятность</td><td>' + value + '%</td></tr>'
      + '<tr><td>Тип точки</td><td>' + (isForecast ? 'Прогноз (расчётный)' : 'Историческое значение') + '</td></tr>'
      + '</table>';
    openModal('Точка графика', html);
  }

  // ─── RENDER INSIGHTS ────────────────────────────────────────────────────
  function renderInsights(score) {
    var d = window.dealData;
    var now = Date.now();
    var insights = [];

    var overdue = d.tasks.filter(function (t) {
      return t.DEADLINE && new Date(t.DEADLINE) < now && t.STATUS !== '5';
    });
    if (overdue.length) {
      overdue.forEach(function (t) {
        var daysLate = Math.floor((now - new Date(t.DEADLINE)) / (24 * 3600 * 1000));
        insights.push({
          type: 'red',
          text: '⚠️ Задача «' + escapeHtml(t.TITLE) + '» просрочена на ' + daysLate + ' дн.',
          detail: 'Задача: ' + (t.TITLE || '—') + '<br>Дедлайн: ' + new Date(t.DEADLINE).toLocaleDateString('ru')
            + '<br>Просрочка: ' + daysLate + ' дн.<br><br>Рекомендация: свяжитесь с ответственным.'
        });
      });
    } else if (d.tasks.length === 0) {
      insights.push({ type: 'yellow', text: '📋 По сделке нет задач. Создайте задачу для следующего шага.',
        detail: 'Нет задач.<br><br>Рекомендация: создайте задачу с конкретным следующим шагом и дедлайном.' });
    } else {
      insights.push({ type: 'green', text: '✅ Все задачи в норме (' + d.tasks.length + ' шт.) — просроченных нет.',
        detail: 'Всего задач: ' + d.tasks.length + '. Просроченных: 0.' });
    }

    var last = d.activities.length ? new Date(d.activities[0].START_TIME).getTime() : 0;
    var silent = (now - last) / (24 * 3600 * 1000);
    if (silent > 5) {
      insights.push({ type: 'yellow', text: '🔔 Нет активности ' + Math.floor(silent) + ' дней. Рекомендуем связаться с клиентом.',
        detail: 'Последняя активность: ' + Math.floor(silent) + ' дн. назад.' });
    } else {
      insights.push({ type: 'green', text: '✅ Последний контакт ' + Math.floor(silent) + ' дн. назад — активность в норме.',
        detail: 'Последняя активность: ' + Math.floor(silent) + ' дн. назад. Это в пределах нормы (≤5 дней).' });
    }

    var recent = d.activities.filter(function (a) { return new Date(a.START_TIME) > now - 7 * 24 * 3600 * 1000; });
    if (recent.length >= 3) {
      insights.push({ type: 'green', text: '📈 ' + recent.length + ' активностей за 7 дней — сделка идёт активно.',
        detail: 'За неделю: ' + recent.length + ' активностей.' });
    } else if (recent.length === 0) {
      insights.push({ type: 'red', text: '📉 Ни одной активности за неделю — сделка под угрозой заморозки.',
        detail: 'За последние 7 дней нет активностей.<br><br>Рекомендация: запланируйте звонок сегодня.' });
    }

    var prob = parseInt(d.deal.PROBABILITY || 0, 10);
    if (prob >= 70) {
      insights.push({ type: 'green', text: '🎯 Вероятность ' + prob + '% — финальная стадия, фокус на договоре.',
        detail: 'Вероятность: ' + prob + '%. Сделка близка к закрытию.' });
    } else if (prob < 40) {
      insights.push({ type: 'yellow', text: '⚡ Вероятность ' + prob + '% — нужно усилить работу по сделке.',
        detail: 'Вероятность: ' + prob + '%. Уточните потребности клиента.' });
    }

    if (score >= 70) {
      insights.push({ type: 'green', text: '💚 Общий пульс отличный (' + score + '/100). Продолжайте в том же темпе.',
        detail: 'Health Score: ' + score + '/100.' });
    } else if (score < 40) {
      insights.push({ type: 'red', text: '🔴 Пульс низкий (' + score + '/100). Требуется немедленное внимание.',
        detail: 'Health Score: ' + score + '/100. Разберите факторы выше.' });
    }

    // ── Инсайт о превышении нормы на стадии ───────────────────────────
    var stageOv = getStageOverload();
    if (!stageOv.isFinished && stageOv.overloadRatio > 0) {
      var stageId = d.deal.STAGE_ID || '—';
      // Читаемое название стадии для русского текста
      var stageNames = {
        'NEW': 'Новая', 'IN_WORK': 'В работе', 'NEGOTIATION': 'Переговоры',
        'PREPARATION': 'Подготовка', 'QUALIFICATION': 'Квалификация', 'EXECUTING': 'Выполнение'
      };
      var stageName = stageNames[stageId.toUpperCase()] || ('«' + stageId + '»');

      if (stageOv.overloadRatio >= 1.0) {
        insights.push({
          type: 'red',
          text: '🚨 Стадия «' + stageName + '» затянута: ' + stageOv.daysOnStage + ' дн. при норме ' + stageOv.norm + '. Срочно ускорьте принятие решения.',
          detail: 'Стадия: ' + stageId
            + '<br>Дней на стадии: ' + stageOv.daysOnStage
            + '<br>Норматив: ' + stageOv.norm + ' дн.'
            + '<br>Превышение: ' + Math.round(stageOv.overloadRatio * 100) + '%'
            + '<br><br>Рекомендация: немедленно свяжитесь с клиентом, уточните блокирующие факторы и поставьте жёсткий дедлайн на следующий шаг.'
        });
      } else {
        insights.push({
          type: 'yellow',
          text: '⏱ Сделка на стадии «' + stageName + '» уже ' + stageOv.daysOnStage + ' дн. (норма — ' + stageOv.norm + '). Рекомендуем ускорить принятие решения.',
          detail: 'Стадия: ' + stageId
            + '<br>Дней на стадии: ' + stageOv.daysOnStage
            + '<br>Норматив: ' + stageOv.norm + ' дн.'
            + '<br>Превышение: ' + Math.round(stageOv.overloadRatio * 100) + '%'
            + '<br><br>Рекомендация: проверьте, нет ли скрытых блокеров. Рассмотрите ускорение переговоров или смену тактики.'
        });
      }
    }

    var map = { red: 'insight-red', yellow: 'insight-yellow', green: 'insight-green' };
    $('insights-list').innerHTML = insights.map(function (ins, idx) {
      return '<div class="insight-card ' + map[ins.type] + '" data-idx="' + idx + '">' + ins.text + '</div>';
    }).join('');

    Array.prototype.forEach.call($('insights-list').querySelectorAll('.insight-card'), function (el) {
      el.addEventListener('click', function () {
        var ins = insights[parseInt(el.getAttribute('data-idx'), 10)];
        openModal('Подробнее', '<div>' + ins.detail + '</div>');
      });
    });
  }

  // ─── NOTES ──────────────────────────────────────────────────────────────
  function notesKey() { return 'deal_notes_' + (window.dealData.deal.ID || 'demo'); }

  function enableNotes() {
    $('notes-text').disabled = false;
    $('save-btn').disabled = false;
  }

  function loadNotes() {
    var key = notesKey();
    var fallback = '';
    try { fallback = localStorage.getItem(key) || ''; } catch (e) {}

    if (typeof BX24 !== 'undefined' && BX24.appOption && !state.isDemo) {
      try {
        BX24.appOption.get(key, function (val) { $('notes-text').value = val || fallback; });
      } catch (e) { $('notes-text').value = fallback; }
    } else {
      $('notes-text').value = fallback;
    }
  }

  function saveNotes() {
    var key = notesKey();
    var value = $('notes-text').value;
    var btn = $('save-btn');
    btn.disabled = true;
    try { localStorage.setItem(key, value); } catch (e) {}

    if (typeof BX24 !== 'undefined' && BX24.appOption && !state.isDemo) {
      try {
        BX24.appOption.set(key, value, function () { btn.disabled = false; showSaveFeedback(true); });
      } catch (e) { btn.disabled = false; showSaveFeedback(true, 'Сохранено локально'); }
    } else {
      btn.disabled = false;
      showSaveFeedback(true, state.isDemo ? 'Сохранено локально (демо-режим)' : 'Сохранено');
    }
  }

  function showSaveFeedback(ok, text) {
    var fb = $('save-feedback');
    fb.textContent = text || (ok ? '✓ Сохранено' : '✕ Ошибка');
    fb.className = 'save-feedback ' + (ok ? 'ok' : 'err');
    fb.style.opacity = '1';
    setTimeout(function () { fb.style.opacity = '0'; }, 2200);
  }

  // ─── PUBLIC API ─────────────────────────────────────────────────────────
  window.dp = {
    refresh: refresh,
    retry: retry,
    saveNotes: saveNotes,
    closeModal: closeModal,
    toggleAcc: toggleAcc,
    openSimilarDeal: openSimilarDeal,
    openResponsibleModal: openResponsibleModal,
    msgResponsible: msgResponsible,
    openResponsibleProfile: openResponsibleProfile,
    resetRateLimit: function () { rl.reset(); }
  };

  // ─── BOOTSTRAP ──────────────────────────────────────────────────────────
  document.addEventListener('DOMContentLoaded', init);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeModal(); });

})();
