'use strict';

/* ============================================================
 * 月收支 — P2：查看 ＋ 單筆記帳
 * 連線設定（網址、token）只存在 localStorage，不寫進程式碼。
 * 加上 ?demo=1 會使用假資料（含寫入流程），不連線。
 * ============================================================ */

const CFG_KEY = 'moneyApp.cfg.v1';
const PREF_KEY = 'moneyApp.pref.v1';
const DEVICE_KEY = 'moneyApp.device.v1';
const QUEUE_KEY = 'moneyApp.queue.v1';
const DEMO = new URLSearchParams(location.search).get('demo') === '1';
const $ = (id) => document.getElementById(id);

const CATEGORIES = ['午餐', '晚餐', '零食', '飲料', '食材', '水果', '慶祝', '衣服', '車錢', '其他'];
const PAY_METHODS = ['現金', '悠遊卡', '大戶', '元大', 'GOGO', 'FlyGo', '兆豐', 'iLEO', 'i享樂', '幸福M', '煮', '請'];

const state = { months: [], ym: null, summary: null, days: null, onlyFilled: true, busy: false, trend: null, trendYm: null, trendState: '', budget: null, budgetYear: null, budgetState: '' };
const NO_AMOUNT_PAY = ['煮', '請'];           // 不填金額，只記付款方式
const NO_AMOUNT_CATS = ['午餐', '晚餐'];
const noAmountPay = (p) => NO_AMOUNT_PAY.includes(p);
const amtText = (a) => (a == null ? '' : '$' + money(a));
const form = { date: todayStr(), category: '午餐', pay: '現金', amount: '', note: '', msg: '' };

/* ---------- 小工具 ---------- */
function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  if (props) for (const k of Object.keys(props)) {
    if (k === 'class') node.className = props[k];
    else if (k === 'text') node.textContent = props[k];
    else node.setAttribute(k, props[k]);
  }
  for (const kid of kids) if (kid != null) node.append(kid);
  return node;
}
const money = (n) => (n == null ? '—' : (Math.round(n * 100) / 100).toLocaleString('zh-TW'));
const pct = (r) => (r == null ? 0 : Math.max(0, r));
function level(rate) { return rate >= 1 ? 'over' : rate >= 0.8 ? 'warn' : ''; }
function fmtYm(ym) { return ym.slice(0, 4) + ' 年 ' + Number(ym.slice(4)) + ' 月'; }
function weekday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return '日一二三四五六'[new Date(y, m - 1, d).getDay()];
}
/** 「12/16（三）」 */
const mdw = (s) => s.slice(5).replace('-', '/') + '（' + weekday(s) + '）';
/** 日期欄的標籤：「日期（星期三）」 */
const dateLabel = (s) => '日期' + (s ? '（星期' + weekday(s) + '）' : '');
function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
const ymOf = (dateStr) => dateStr.slice(0, 4) + dateStr.slice(5, 7);
let toastTimer = null;
function toast(text) {
  const t = $('toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

/* ---------- 設定與偏好 ---------- */
function loadCfg() { try { return JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch (e) { return {}; } }
function saveCfg(cfg) { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); }
function loadPref() {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY)) || {};
    if (PAY_METHODS.includes(p.pay) && !noAmountPay(p.pay)) form.pay = p.pay;   // 煮／請不記住，避免下次開啟時其他類別被停用
    if (CATEGORIES.includes(p.category)) form.category = p.category;
  } catch (e) { /* 忽略 */ }
}
function savePref() { localStorage.setItem(PREF_KEY, JSON.stringify({ pay: noAmountPay(form.pay) ? '現金' : form.pay, category: form.category })); }

/* ---------- 裝置名稱、送出編號 ---------- */
function deviceName() {
  const saved = localStorage.getItem(DEVICE_KEY);
  if (saved) return saved;                       // 空白就用預設，避免紀錄裡裝置欄是空的
  return /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? '手機' : '電腦';
}
function newReqId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  const a = new Uint8Array(16); crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}
const WRITE_ACTIONS = ['addExpense', 'addNote', 'updateExpense', 'deleteExpense', 'setReconcile', 'setIncome', 'setFlow', 'deleteFlow', 'createMonth'];
/** 這些錯誤代表「沒送到或不確定有沒有送到」，同一個 reqId 重送是安全的。 */
const isOfflineErr = (err) => err.code === 'network' || err.code === 'bad_response';

/* ---------- API ---------- */
async function api(action, params) {
  if (WRITE_ACTIONS.includes(action)) params = Object.assign({ device: deviceName() }, params || {});
  if (DEMO) return demoApi(action, params || {});
  const cfg = loadCfg();
  if (!cfg.url || !cfg.token) { const e = new Error('no_config'); e.code = 'no_config'; throw e; }
  // 逾時保護：45 秒沒有回應就當作連線失敗，畫面不會永遠卡在「處理中」。
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 45000);
  let res, data;
  try {
    try {
      res = await fetch(cfg.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ token: cfg.token, action: action }, params || {})),
        redirect: 'follow',
        signal: ctl.signal
      });
    } catch (err) { const e = new Error('network'); e.code = 'network'; throw e; }
    try { data = await res.json(); } catch (err) { const e = new Error(ctl.signal.aborted ? 'network' : 'bad_response'); e.code = ctl.signal.aborted ? 'network' : 'bad_response'; throw e; }
  } finally { clearTimeout(timer); }
  if (!data.ok) { const e = new Error(data.error || 'api_error'); e.code = data.error || 'api_error'; e.data = data; throw e; }
  return data;
}

/* ---------- 畫面狀態 ---------- */
function showLoading() {
  const sk = () => el('div', { class: 'skeleton' });
  $('paneSummary').replaceChildren(el('div', { class: 'card' }, sk(), sk(), sk(), sk()));
  $('paneDays').replaceChildren(el('div', { class: 'card' }, sk(), sk(), sk(), sk(), sk()));
}
function showState(title, text, buttons) {
  const box = el('div', { class: 'state' }, el('h2', { text: title }), el('p', { text: text }));
  (buttons || []).forEach((b) => box.append(b));
  $('paneSummary').replaceChildren(el('div', { class: 'card' }, box));
  $('paneDays').replaceChildren();
}
function errorState(err) {
  const retry = el('button', { class: 'btn', text: '重試' });
  retry.onclick = () => load();
  const setup = el('button', { class: 'btn ghost', text: '開啟設定' });
  setup.onclick = openSettings;
  const map = {
    no_config: ['尚未設定連線', '請先輸入 Web App 網址與 token。', [setup]],
    unauthorized: ['token 不正確', '請確認設定裡的 token。', [setup]],
    network: ['連不上伺服器', '請檢查網路，或確認網址是否正確。', [retry, setup]],
    bad_response: ['收到無法辨識的回應', '網址可能不是 /exec 結尾，或部署尚未完成。', [retry, setup]],
    sheet_not_found: ['找不到這個月份的分頁', '請改選其他月份。', [retry]]
  };
  const m = map[err.code] || ['發生錯誤', String(err.code || err.message), [retry]];
  showState(m[0], m[1], m[2]);
}
const WRITE_ERRORS = {
  write_disabled: '伺服器尚未開啟寫入（指令碼屬性 WRITE_ENABLED）。',
  bad_amount: '金額不正確：需大於 0。',
  amount_not_allowed: '「煮」「請」不填金額。',
  bad_note: '備註不正確：最多 100 字，不能以 = + - @ 開頭，也不能只有數字或日期。',
  note_required: '請先輸入備註。',
  expect_required: '網頁版本太舊，請按 Ctrl+Shift+R 重新整理後再試。',
  stale: '這一格剛剛被改過，已重新載入最新內容，請再確認。',
  nothing_to_update: '這一格已經沒有資料了。',
  nothing_to_delete: '這一格已經沒有資料了。',
  pay_mismatch: '付款方式不同，不能累加。',
  cannot_accumulate: '這一筆不能累加。',
  formula_too_long: '累加的算式太長了。',
  cell_not_number: '這格的金額不是數字，不能處理。',
  note_cell_not_text: '這天的附註不是文字，不能接寫。',
  note_too_long: '這天的附註已經太長，無法再加。',
  bad_category_for_pay: '「煮」「請」只能用在午餐或晚餐。',
  bad_date: '日期不正確。',
  bad_category: '類別不正確。',
  bad_pay: '付款方式不正確。',
  sheet_not_found: '找不到這個月份的分頁。',
  date_not_found: '分頁裡找不到這個日期。',
  cell_is_formula: '這一格是公式，不能寫入。',
  busy: '伺服器忙碌中，請稍後再試。',
  forbidden_column: '設定錯誤：目標欄位不允許寫入。',
  unauthorized: 'token 不正確，請到設定檢查。',
  no_config: '尚未設定連線。',
  network: '連不上伺服器，這次操作沒有完成。請確認網路後，到「明細」看過再重試。',
  bad_response: '收到無法辨識的回應，無法確認是否已寫入，請先到「明細」查看再決定要不要重送。',
  bad_req_id: '送出編號不正確，請重新整理後再試。',
  readonly_year: '舊年度的資料是唯讀的。',
  year_not_found: '年度總表裡找不到這一年。',
  layout_mismatch: '年度總表的版面和預期不同，為了安全不寫入。',
  cell_not_status: '這格不是對帳狀態格，不能切換。',
  bad_status: '狀態只能是 未、對帳、轉帳。',
  bad_row: '這一列不能切換。',
  queue_full: '待送出的資料太多了，請先連上網路送出。'
};

/* ---------- 載入 ---------- */
async function loadMonths() {
  const r = await api('months');
  state.months = r.months;
  const sel = $('monthSelect');
  sel.replaceChildren(...state.months.map((ym) => el('option', { value: ym, text: fmtYm(ym) })));
  if (!state.ym || !state.months.includes(state.ym)) state.ym = state.months[0] || null;
  sel.value = state.ym || '';
  updateNav();
}
async function fetchMonthData() {
  const [s, m] = await Promise.all([api('summary', { ym: state.ym }), api('month', { ym: state.ym })]);
  state.summary = s;
  state.trend = null; state.trendState = '';
  state.days = m.days;
}
async function load() {
  showLoading();
  try {
    if (!state.months.length) await loadMonths();
    if (!state.ym) { showState('沒有可用的月份', '找不到任何顯示中的月收支分頁。'); return; }
    await fetchMonthData();
    render();
  } catch (err) { errorState(err); }
}
function updateNav() {
  const i = state.months.indexOf(state.ym);
  $('prevBtn').disabled = i < 0 || i >= state.months.length - 1;
  $('nextBtn').disabled = i <= 0;
  $('monthSelect').value = state.ym || '';
}
function gotoMonth(ym) { state.ym = ym; updateNav(); load(); }

/* ---------- 繪製 ---------- */
function render() { renderAdd(); renderSummary(); renderDays(); renderAccts(); renderFlow(); renderInv(); renderOth(); renderOv(); }

function renderSummary() {
  const s = state.summary;
  const t = s.total;
  const rate = t.usedRate;
  const lv = level(rate);

  const hero = el('div', { class: 'card hero' },
    el('div', { class: 'sub', text: fmtYm(s.ym) + ' 已花' }),
    el('div', { class: 'big num', text: '$' + money(t.spent) }),
    el('div', { class: 'bar ' + lv }, el('i', { style: 'width:' + Math.min(100, pct(rate) * 100) + '%' })),
    el('div', { class: 'sub' },
      '預算 $' + money(t.budget) + '　',
      el('span', { class: 'pill ' + lv, text: (t.remaining != null && t.remaining < 0 ? '超支 $' + money(-t.remaining) : '剩 $' + money(t.remaining)) }),
      '　已用 ' + Math.round(pct(rate) * 100) + '%')
  );

  const cats = el('div', { class: 'cats' });
  s.categories.filter((c) => (c.budget || 0) > 0 || (c.spent || 0) > 0).forEach((c) => {
    const l = level(c.usedRate);
    cats.append(el('div', { class: 'cat' },
      el('div', { class: 'row' },
        el('span', { class: 'name', text: c.name }),
        el('span', { class: 'amt num', text: '$' + money(c.spent) + ' / $' + money(c.budget) })),
      el('div', { class: 'bar ' + l }, el('i', { style: 'width:' + Math.min(100, pct(c.usedRate) * 100) + '%' }))));
  });
  const catsCard = el('div', { class: 'card cats-card' }, el('h2', { text: '各類別預算' }), cats);

  const colorOf = (name) => CHART_COLORS[CATEGORIES.indexOf(name)] || CHART_COLORS[9];
  const spentCats = s.categories.filter((c) => (c.spent || 0) > 0).map((c) => ({ name: c.name, value: c.spent, color: colorOf(c.name) }));
  const donutCard = el('div', { class: 'card' }, el('h2', { text: '各類別花費占比' }),
    spentCats.length ? chartDonut(spentCats, '$' + money(t.spent), fmtYm(s.ym).replace(' 年 ', '/').replace(' 月', '')) : el('p', { class: 'note', text: '本月還沒有花費' }));

  const dailyCard = el('div', { class: 'card' }, el('h2', { text: '每日花費' }),
    state.days.some((d) => d.total > 0) ? chartDaily(state.days) : el('p', { class: 'note', text: '本月還沒有花費' }),
    el('p', { class: 'chartnote', text: '以各筆加總為準；游標停在長條上（手機長按）可看當天金額。' }));

  const payCard = el('div', { class: 'card' }, el('h2', { text: '付款方式占比' }),
    (s.byType.cash || s.byType.card || s.byType.easycard)
      ? chartShare([{ name: '現金', value: s.byType.cash || 0, color: CHART_COLORS[0] }, { name: '信用卡', value: s.byType.card || 0, color: CHART_COLORS[3] }, { name: '悠遊卡', value: s.byType.easycard || 0, color: CHART_COLORS[1] }])
      : el('p', { class: 'note', text: '本月沒有資料' }));
  const maxPay = Math.max(1, ...s.payTotals.map((p) => p.amount || 0));
  if (s.payTotals.length) {
    const rows = el('div', { class: 'paybars' });
    s.payTotals.forEach((p) => rows.append(el('div', null,
      el('div', { class: 'row' }, el('span', { text: p.name }), el('span', { class: 'num', text: '$' + money(p.amount) })),
      el('div', { class: 'bar' }, el('i', { style: 'width:' + Math.min(100, (p.amount || 0) / maxPay * 100) + '%' })))));
    payCard.append(rows);
  }

  // 小數字：筆數、每餐平均、超過 100 元的餐數（只算有金額的，「煮」「請」不算）
  let cnt = 0; const meals = [];
  state.days.forEach((d) => d.entries.forEach((e) => { if (e.amount != null) { cnt++; if (e.category === '午餐' || e.category === '晚餐') meals.push(e.amount); } }));
  const mealAvg = meals.length ? Math.round(meals.reduce((a, b) => a + b, 0) / meals.length) : null;
  const over100 = meals.filter((a) => a > 100).length;
  const kpiCard = el('div', { class: 'card' }, el('h2', { text: '本月小數字' }),
    el('div', { class: 'kpis' },
      el('div', null, el('b', { class: 'num', text: String(cnt) }), el('span', { text: '記帳筆數' })),
      el('div', null, el('b', { class: 'num', text: mealAvg == null ? '—' : '$' + money(mealAvg) }), el('span', { text: '平均每餐' })),
      el('div', null, el('b', { class: 'num', text: over100 + ' / ' + meals.length }), el('span', { text: '超過 $100 的餐' }))));

  const trendCard = el('div', { class: 'card' }, el('h2', { text: '近 6 個月比較' }), el('div', { id: 'trendBox' }));

  $('paneSummary').replaceChildren(hero, catsCard, donutCard, dailyCard, payCard, kpiCard, trendCard);
  paintTrend();
  ensureTrend();
}

function renderDays() {
  const today = todayStr();
  const toggle = el('input', { type: 'checkbox', id: 'onlyFilled' });
  toggle.checked = state.onlyFilled;
  toggle.onchange = () => { state.onlyFilled = toggle.checked; renderDays(); };
  const total = state.days.reduce((a, d) => a + d.total, 0);
  const anyMismatch = state.days.some((d) => d.totalMismatch);

  const list = el('ul', { class: 'days' });
  const shown = state.days.filter((d) => !state.onlyFilled || d.entries.length > 0);
  shown.slice().reverse().forEach((d) => {
    const li = el('li', { class: 'day' + (d.date === today ? ' today' : '') + (d.entries.length ? '' : ' empty') });
    li.append(el('div', { class: 'head' },
      el('span', { class: 'date num', text: d.date.slice(5).replace('-', '/') + '（' + weekday(d.date) + '）' }),
      el('span', { class: 'total num', text: d.entries.length ? '$' + money(d.total) : '—' })));
    if (d.entries.length) {
      const chips = el('div', { class: 'chips' });
      d.entries.forEach((e) => {
        const chip = el('button', { type: 'button', class: 'chip chipbtn', 'aria-label': '編輯 ' + e.category, title: e.formula ? '累加算式 ' + e.formula : '點一下可修改或刪除' },
          e.category + ' ', e.amount == null ? null : el('b', { class: 'num', text: money(e.amount) }), e.pay ? (e.amount == null ? '' : ' · ') + e.pay : '');
        chip.onclick = () => openEdit(d.date, e);
        chips.append(chip);
      });
      li.append(chips);
    }
    if (d.note) li.append(el('div', { class: 'daynote', text: '備註：' + d.note }));
    if (d.totalMismatch) li.append(el('div', { class: 'mismatch', text: '試算表這天的合計是 $' + money(d.sheetTotal) + '，與各筆加總不同（試算表公式差異）' }));
    list.append(li);
  });
  if (!shown.length) list.append(el('li', { class: 'state', text: '這個月還沒有記帳' }));

  $('paneDays').replaceChildren(el('div', { class: 'card' },
    el('h2', { text: '逐日明細（各筆加總 $' + money(total) + '）' }),
    anyMismatch ? el('p', { class: 'mismatch', text: '有幾天試算表 X 欄的合計與各筆不同，網頁以各筆加總為準。' }) : null,
    el('div', { class: 'toolbar' }, el('label', null, toggle, '只顯示有記帳的日子')),
    el('div', { class: 'days-scroll' }, list)));
}

/* ---------- 跨月比較（獨立載入，不拖慢主畫面） ---------- */
function paintTrend() {
  const box = $('trendBox');
  if (!box) return;
  if (state.trendState === 'err') { box.replaceChildren(el('p', { class: 'note', text: state.trendMsg })); return; }
  if (!state.trend) { box.replaceChildren(el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' })); return; }
  const months = state.trend;
  if (months.length < 2) { box.replaceChildren(el('p', { class: 'note', text: '可比較的月份不足。' })); return; }
  const colorOf = (name) => CHART_COLORS[CATEGORIES.indexOf(name)] || CHART_COLORS[9];
  box.replaceChildren(
    chartTrend(months, colorOf),
    el('ul', { class: 'legend compact' }, ...CATEGORIES.map((c) => el('li', null, el('i', { class: 'dot', style: 'background:' + colorOf(c) }), el('span', { text: c })))),
    el('p', { class: 'chartnote', text: '虛線是該月預算，柱頂數字是該月已花。' }));
}
async function ensureTrend() {
  if (state.trend || state.trendState === 'loading' || !state.ym) return;
  const ym = state.ym;
  state.trendState = 'loading';
  try {
    const r = await api('trend', { ym: ym, n: 6 });
    if (state.ym !== ym) return;                      // 期間換月份了，丟掉
    state.trend = r.months; state.trendState = '';
  } catch (err) {
    state.trendState = 'err';
    state.trendMsg = err.code === 'unknown_action' ? '伺服器還沒更新到 p4.0，跨月比較暫時看不到。' : '跨月資料讀取失敗（' + (err.code || err.message) + '）。';
  }
  paintTrend();
}

/* ---------- 帳戶與對帳（年度總表「收支管理」） ---------- */
const budgetYearOf = () => Number(state.ym.slice(0, 4));
const budgetMonthOf = () => Number(state.ym.slice(4));
async function ensureBudget(force) {
  if (!state.ym) return;
  const y = budgetYearOf();
  if (!force && state.budget && state.budgetYear === y) return;
  if (state.budgetState === 'loading') return;
  state.budgetState = 'loading';
  try {
    const r = await api('budgetYear', { year: y });
    state.budget = r; state.budgetYear = y; state.budgetState = '';
  } catch (err) {
    state.budget = null; state.budgetYear = null; state.budgetState = 'err';
    state.budgetMsg = err.code === 'unknown_action' ? '伺服器還沒更新到 p5.0，帳戶頁暫時看不到。'
      : err.code === 'year_not_found' ? y + ' 年在「收支管理」裡還沒有區塊。'
      : '讀取失敗（' + (err.code || err.message) + '）。';
  }
  renderAccts();
}
const STATUS_CLASS = { '未': 's-no', '對帳': 's-ok', '轉帳': 's-tr' };
function renderAccts() {
  const pane = $('paneAccts');
  if (!pane || !state.ym) return;
  if (state.budgetState === 'err') { pane.replaceChildren(el('div', { class: 'card' }, el('h2', { text: '帳戶與對帳' }), el('p', { class: 'note', text: state.budgetMsg }))); return; }
  if (!state.budget || state.budgetYear !== budgetYearOf()) {
    pane.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' })));
    ensureBudget();
    return;
  }
  const b = state.budget, m = budgetMonthOf(), i = m - 1, y = b.year;
  const cards = [];
  const ro = !b.writable;
  if (ro) cards.push(el('p', { class: 'ro-note', text: y + ' 年是舊年度版面（欄位是「花費」），只能查看，不能修改。' }));

  // 收入
  const incCard = el('div', { class: 'card' }, el('h2', { text: y + ' 年 ' + m + ' 月　收入' }));
  [['salary', '薪水', b.income.salary[i]], ['other', '其他收入', b.income.other[i]]].forEach(([kind, label, v]) => {
    const btn = el('button', { type: 'button', class: 'btn ghost tiny', text: v == null ? '登錄' : '修改' });
    btn.disabled = ro;
    btn.onclick = () => openIncome(kind, label, v);
    incCard.append(el('div', { class: 'inc' }, el('span', { text: label }), el('span', { class: 'num', text: v == null ? '—' : '$' + money(v) }), ro ? el('span') : btn));
  });
  incCard.append(el('div', { class: 'inc' }, el('span', { text: '合計' }), el('span', { class: 'num', text: b.income.total && b.income.total[i] != null ? '$' + money(b.income.total[i]) : '—' }), el('span')));
  cards.push(incCard);

  // 各帳戶
  const list = el('ul', { class: 'accts' });
  b.accounts.forEach((a) => {
    const plan = a.plan[i], st = a.status[i], v2 = a.v2[i];
    const hasMonth = plan != null || st != null || (ro && typeof v2 === 'number');
    if (!hasMonth) return;
    const title = (a.name || '（未命名）') + (a.card ? ' · ' + a.card : '');
    const right = el('div', { class: 'amt num', text: plan == null ? '—' : '$' + money(plan) });
    const li = el('li', { class: a.subtotal ? 'subtotal' : '' },
      el('div', { class: 'nm', text: title }), right);
    const subtxt = [a.use, a.note].filter(Boolean).join('　');
    if (subtxt) li.append(el('div', { class: 'sub', text: subtxt }));
    if (st) {
      const btn = el('button', { type: 'button', class: 'stbtn ' + STATUS_CLASS[st], text: st, 'aria-label': title + ' 狀態：' + st + '，點一下可變更' });
      btn.onclick = () => openStatus(a, i, st);
      li.append(el('div', { style: 'grid-column:2;justify-self:end' }, btn));
    } else if (ro && typeof v2 === 'number') {
      li.append(el('div', { class: 'sub num', style: 'grid-column:2;text-align:right', text: '花費 $' + money(v2) }));
    }
    list.append(li);
  });
  cards.push(el('div', { class: 'card' }, el('h2', { text: m + ' 月　各帳戶預計（每月 10 日）' + (ro ? '' : '與對帳狀態') }),
    list.children.length ? list : el('p', { class: 'note', text: '這個月沒有資料。' })));

  // 總計
  const kv = el('dl', { class: 'kv' });
  [['預計總計', b.totals.plan[i]], ['月餘額（收入 − 預計）', b.totals.balance && b.totals.balance[i]], ['總餘額', b.totals.allBalance && b.totals.allBalance[i]]].forEach(([k, v]) => {
    kv.append(el('dt', { text: k }), el('dd', { class: 'num', text: v == null ? '—' : (v < 0 ? '−$' + money(-v) : '$' + money(v)) }));
  });
  cards.push(el('div', { class: 'card' }, el('h2', { text: '總計（試算表公式算出，唯讀）' }), kv));

  // 全年矩陣
  const det = el('details', { class: 'card' }, el('summary', { text: '全年矩陣（預計金額；小字是對帳狀態）' }));
  const tbl = el('table', { class: 'matrix' });
  const head = el('tr', null, el('th', { text: '帳戶' }));
  for (let k = 1; k <= 12; k++) head.append(el('th', { class: k === m ? 'cur' : '', text: k + '月' }));
  tbl.append(head);
  b.accounts.forEach((a) => {
    const tr = el('tr', null, el('td', { text: (a.name || '·') + (a.card ? ' · ' + a.card : '') }));
    for (let k = 0; k < 12; k++) {
      const td = el('td', { class: k === i ? 'cur' : '', text: a.plan[k] == null ? '' : money(a.plan[k]) });
      if (a.status[k]) td.append(el('span', { class: 'st', text: a.status[k] }));
      tr.append(td);
    }
    tbl.append(tr);
  });
  det.append(el('div', { class: 'matrix-wrap' }, tbl));
  cards.push(det);
  pane.replaceChildren(...cards);
}

const acctEdit = { account: null, i: 0, cur: null };
function openStatus(a, i, cur) {
  acctEdit.account = a; acctEdit.i = i; acctEdit.cur = cur;
  const b = state.budget;
  $('statusTitle').textContent = (a.name || '') + (a.card ? ' · ' + a.card : '') + '　' + b.year + '/' + (i + 1);
  $('statusCur').textContent = '目前：' + cur + (a.plan[i] != null ? '　預計 $' + money(a.plan[i]) : '');
  $('statusMsg').textContent = '';
  $('statusOpts').replaceChildren(...['未', '對帳', '轉帳'].map((s) => {
    const btn = el('button', { type: 'button', class: 'btn' + (s === cur ? ' cur' : ' ghost'), text: s });
    btn.onclick = () => saveStatus(s);
    return btn;
  }));
  $('statusDlg').showModal();
}
async function saveStatus(status) {
  if (status === acctEdit.cur) { $('statusDlg').close(); return; }
  const opts = [...$('statusOpts').children]; opts.forEach((o) => { o.disabled = true; });
  $('statusMsg').textContent = '處理中，請稍候…';
  try {
    await api('setReconcile', { year: state.budget.year, month: acctEdit.i + 1, row: acctEdit.account.row, status: status, expect: acctEdit.cur, reqId: newReqId() });
    $('statusDlg').close();
    toast('已改為「' + status + '」：' + acctEdit.account.name);
    await ensureBudget(true);
  } catch (err) {
    $('statusMsg').textContent = WRITE_ERRORS[err.code] || ('失敗：' + (err.code || err.message));
    opts.forEach((o) => { o.disabled = false; });
    if (err.code === 'stale' || isOfflineErr(err)) { ensureBudget(true); }
  }
}
$('statusClose').onclick = () => $('statusDlg').close();

const incEdit = { kind: null, cur: null };
function openIncome(kind, label, cur) {
  incEdit.kind = kind; incEdit.cur = cur;
  $('incomeTitle').textContent = state.budget.year + '/' + budgetMonthOf() + '　' + label;
  $('incomeCur').textContent = '目前：' + (cur == null ? '（空白）' : '$' + money(cur));
  $('incomeAmount').value = cur == null ? '' : String(cur);
  $('incomeMsg').textContent = '';
  $('incomeSave').disabled = false;
  $('incomeDlg').showModal();
}
$('incomeAmount').oninput = () => { const a = $('incomeAmount'); a.value = a.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1'); $('incomeMsg').textContent = ''; };
$('incomeForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const raw = $('incomeAmount').value.trim(), amount = Number(raw);
  if (!raw || !isFinite(amount) || amount < 0) { $('incomeMsg').textContent = '請輸入 0 以上的金額。'; return; }
  if (Math.round(amount * 100) / 100 !== amount) { $('incomeMsg').textContent = '金額最多兩位小數。'; return; }
  if (amount === incEdit.cur) { $('incomeMsg').textContent = '沒有任何變更。'; return; }
  $('incomeSave').disabled = true; $('incomeMsg').textContent = '處理中，請稍候…';
  try {
    await api('setIncome', { year: state.budget.year, month: budgetMonthOf(), kind: incEdit.kind, amount: amount, expect: incEdit.cur, reqId: newReqId() });
    $('incomeDlg').close();
    toast('已登錄：$' + money(amount));
    await ensureBudget(true);
  } catch (err) {
    $('incomeMsg').textContent = WRITE_ERRORS[err.code] || ('失敗：' + (err.code || err.message));
    $('incomeSave').disabled = false;
    if (err.code === 'stale' || isOfflineErr(err)) { ensureBudget(true); }
  }
});
$('incomeClose').onclick = () => $('incomeDlg').close();
$('incomeCancel').onclick = () => $('incomeDlg').close();

/* ---------- 帳戶金流（帳戶金流YYYYMM） ---------- */
const flow = { ym: null, data: null, state: '', errYm: null, msg: '', sel: null, showAll: false, busy: false, form: { date: '', col: null, side: 'out', amount: '', msg: '' } };
const FLOW_ERRORS = {
  network: '連不上伺服器，這次操作不一定有完成。畫面會再讀一次試算表，請確認後再決定要不要重記。',
  date_not_found: '這個月沒有這一天。',
  cell_is_formula: '這一格是公式或文字，網頁不會改它，請直接在試算表處理。',
  account_not_writable: '這個帳戶的欄位版面特殊，網頁不能寫入。',
  layout_mismatch: '帳戶金流的版面和預期不同（欄位可能被移動過），為了安全不寫入。',
  recalc_mismatch: '寫入後小計沒有照預期變動，已自動還原這一格。請到試算表確認公式。',
  nothing_to_delete: '這一格已經是空的。',
  sheet_not_found: '這個月沒有帳戶金流分頁。',
  bad_account: '帳戶資料不正確，請重新整理後再試。',
  bad_side: '請選擇收入或支出。',
  bad_date: '日期不正確。'
};
const flowMsgOf = (code) => FLOW_ERRORS[code] || WRITE_ERRORS[code] || null;
const sideText = (s) => (s === 'in' ? '收入' : '支出');
const flowAcct = (col) => (flow.data ? flow.data.accounts.find((a) => a.col === col) || null : null);
const flowCheckBadge = (c) => (c === 'OK' ? el('span', { class: 'badge ok', text: 'OK' }) : (typeof c === 'number' ? el('span', { class: 'badge diff', text: '差額 ' + (c < 0 ? '−' : '+') + '$' + money(Math.abs(c)) }) : null));
const FLOW_FIELDS = ['plan', 'planIn', 'opening', 'subIn', 'subOut', 'balance', 'check'];

function flowDefaults() {
  const d = flow.data; if (!d || !d.accounts.length || !d.days.length) return;
  const dates = d.days.map((x) => x.date);
  if (!dates.includes(flow.form.date)) { const t = todayStr(); flow.form.date = dates.includes(t) ? t : dates[0]; }
  if (!flowAcct(flow.sel)) flow.sel = (d.accounts.find((a) => d.entries.some((e) => e.col === a.col)) || d.accounts[0]).col;
  if (!flowAcct(flow.form.col)) flow.form.col = flow.sel;
}
async function ensureFlow(force) {
  if (!state.ym) return;
  if (!force && flow.data && flow.ym === state.ym) return;
  if (flow.state === 'loading') return;
  const ym = state.ym;
  flow.state = 'loading';
  try {
    const r = await api('flowMonth', { ym: ym });
    flow.data = r; flow.ym = ym; flow.state = ''; flow.msg = '';
    flowDefaults();
  } catch (err) {
    if (flow.data && flow.ym === ym) { flow.state = ''; return; }     // 已經有畫面：重新讀取失敗就保留原畫面，不要換成錯誤卡
    flow.data = null; flow.ym = null; flow.state = 'err'; flow.errYm = ym;
    flow.msg = err.code === 'unknown_action' ? '伺服器還沒更新到 p6.0，金流頁暫時看不到。'
      : err.code === 'sheet_not_found' ? fmtYm(ym) + ' 沒有帳戶金流分頁。'
      : err.code === 'network' ? '連不上伺服器，請確認網路後重試。'
      : '讀取失敗（' + (err.code || err.message) + '）。';
  }
  renderFlow();
}
function flowVisible(a) {
  const d = flow.data;
  return flow.showAll || a.col === flow.sel || d.entries.some((e) => e.col === a.col) || (a.balance != null && a.balance !== 0) || (a.subIn || 0) !== 0 || (a.subOut || 0) !== 0;
}
function renderFlow() {
  const pane = $('paneFlow');
  if (!pane || !state.ym) return;
  if (flow.state === 'err' && flow.errYm === state.ym) {
    const retry = el('button', { type: 'button', class: 'btn', text: '重試' });
    retry.onclick = () => { flow.state = ''; renderFlow(); };
    pane.replaceChildren(el('div', { class: 'card' }, el('h2', { text: '帳戶金流' }), el('p', { class: 'note', text: flow.msg }), retry));
    return;
  }
  if (!flow.data || flow.ym !== state.ym) {
    pane.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' })));
    if (!pane.hidden && flow.state !== 'loading') { flow.state = ''; ensureFlow(); }
    return;
  }
  const d = flow.data, f = flow.form;
  const cards = [];

  // 1. 帳戶一覽
  const list = el('ul', { class: 'flowacc' });
  const shown = d.accounts.filter(flowVisible);
  shown.forEach((a) => {
    const row = el('button', { type: 'button', class: 'row', 'aria-current': String(a.col === flow.sel) },
      el('span', { class: 'nm', text: a.name }),
      el('span', { class: 'bal num', text: a.balance == null ? '—' : (a.balance < 0 ? '−$' + money(-a.balance) : '$' + money(a.balance)) }));
    const b = flowCheckBadge(a.check); if (b) row.append(b); else row.append(el('span'));
    row.onclick = () => { flow.sel = a.col; f.col = a.col; f.msg = ''; renderFlow(); };
    list.append(el('li', null, row));
  });
  const hidden = d.accounts.length - shown.length;
  const head = el('div', { class: 'toolbar' }, el('h2', { style: 'margin:0', text: Number(state.ym.slice(4)) + ' 月　帳戶餘額' }));
  const tog = el('button', { type: 'button', class: 'btn ghost tiny', text: flow.showAll ? '只看有紀錄的' : (hidden ? '顯示全部（另有 ' + hidden + ' 個）' : '') });
  tog.onclick = () => { flow.showAll = !flow.showAll; renderFlow(); };
  if (flow.showAll || hidden) head.append(tog);
  const note = el('p', { class: 'note', style: 'margin:8px 0 0', text: '餘額與核對由試算表公式算出。點一個帳戶，下方看它的逐日進出。' + (d.skipped.length ? '（' + d.skipped.join('、') + ' 欄位版面特殊，網頁不顯示。）' : '') });
  cards.push(el('div', { class: 'card' }, head, list, note));

  // 2. 記一筆
  const acct = flowAcct(f.col) || d.accounts[0];
  const sel = el('select', { id: 'flowAcct', 'aria-label': '帳戶' });
  d.accounts.forEach((a) => sel.append(el('option', { value: String(a.col), text: a.name })));
  sel.value = String(acct.col);
  sel.onchange = () => { f.col = Number(sel.value); flow.sel = f.col; f.msg = ''; renderFlow(); };
  const date = el('input', { type: 'date', id: 'flowDate', value: f.date, min: d.days[0].date, max: d.days[d.days.length - 1].date, required: '' });
  date.onchange = () => { f.date = date.value; f.msg = ''; setFlowMsg(''); $('flowDateLabel').textContent = dateLabel(date.value); };
  const amount = el('input', { type: 'text', id: 'flowAmount', class: 'amount', inputmode: 'decimal', autocomplete: 'off', placeholder: '0', 'aria-label': '金額' });
  amount.value = f.amount;
  amount.oninput = () => {
    const cleaned = amount.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
    if (cleaned !== amount.value) amount.value = cleaned;
    f.amount = cleaned; f.msg = ''; setFlowMsg('');
  };
  const seg = el('div', { class: 'grid', style: 'grid-template-columns:1fr 1fr', role: 'group', 'aria-label': '收入或支出' },
    optButton('收入', f.side === 'in', () => { f.side = 'in'; renderFlow(); }),
    optButton('支出', f.side === 'out', () => { f.side = 'out'; renderFlow(); }));
  const form = el('form', { class: 'form', id: 'flowForm', novalidate: '' },
    el('div', { class: 'field' }, el('label', { for: 'flowAcct', text: '帳戶' }), sel),
    el('div', { class: 'field' }, el('label', { for: 'flowDate', id: 'flowDateLabel', text: dateLabel(f.date) }), date),
    el('div', { class: 'field' }, el('span', { class: 'lbl', text: '收入或支出' }), seg),
    el('div', { class: 'field' }, el('label', { for: 'flowAmount', text: '金額' }), amount),
    el('div', { class: 'formmsg', id: 'flowMsg', role: 'alert', text: f.msg }),
    el('button', { type: 'submit', class: 'btn', id: 'flowSave', text: '記錄' }));
  form.onsubmit = (ev) => { ev.preventDefault(); submitFlow('add'); };
  cards.push(el('div', { class: 'card' }, el('h2', { text: '記一筆進出' }), form));

  // 3. 選中帳戶的逐日進出
  const a = flowAcct(flow.sel) || acct;
  const kv = el('dl', { class: 'kv' });
  [['預計支出', a.plan], ['預計存入', a.planIn], ['期初餘額', a.opening], ['本月收入', a.subIn], ['本月支出', a.subOut], ['月底餘額', a.balance]].forEach(([k, v]) => {
    kv.append(el('dt', { text: k }), el('dd', { class: 'num', text: v == null ? '—' : (v < 0 ? '−$' + money(-v) : '$' + money(v)) }));
  });
  const chk = flowCheckBadge(a.check);
  if (chk) kv.append(el('dt', { text: '核對' }), el('dd', null, chk));
  const mine = d.entries.filter((e) => e.col === a.col);
  const byDate = {};
  mine.forEach((e) => { (byDate[e.date] = byDate[e.date] || []).push(e); });
  const fl = el('ul', { class: 'fl' });
  d.days.filter((x) => byDate[x.date]).forEach((x) => {
    const chips = el('div', { class: 'chips' });
    byDate[x.date].sort((p, q) => (p.side === q.side ? 0 : p.side === 'in' ? -1 : 1)).forEach((e) => {
      const label = sideText(e.side) + ' ' + (e.amount == null ? '' : '$' + money(e.amount));
      if (e.locked) chips.append(el('span', { class: 'chip', title: '公式或文字格，只能在試算表改', text: '🔒 ' + label }));
      else {
        const c = el('button', { type: 'button', class: 'chip chipbtn ' + e.side, title: e.formula ? '算式 ' + e.formula : '點一下可修改或刪除', 'aria-label': '編輯 ' + a.name + ' ' + x.date + ' ' + label, text: label + (e.formula ? '＊' : '') });
        c.onclick = () => openFlowEdit(e);
        chips.append(c);
      }
    });
    fl.append(el('li', null, el('span', { class: 'fd', text: x.date.slice(5).replace('-', '/') + '（' + weekday(x.date) + '）' }), chips));
  });
  cards.push(el('div', { class: 'card' }, el('h2', { text: a.name + '　逐日進出' }), kv,
    fl.children.length ? fl : el('p', { class: 'note', style: 'margin-top:12px', text: '這個帳戶這個月還沒有紀錄。' }),
    mine.some((e) => e.formula) ? el('p', { class: 'note', style: 'margin:8px 0 0', text: '＊ 這格是累加算式。' }) : null));

  // 4. 全月表格（唯讀）
  const cols = d.accounts.filter((x) => d.entries.some((e) => e.col === x.col));
  if (cols.length) {
    const det = el('details', { class: 'card' }, el('summary', { text: '全月表格（有紀錄的帳戶；+ 收入、− 支出）' }));
    const tbl = el('table', { class: 'matrix' });
    const hr = el('tr', null, el('th', { text: '日期' }));
    cols.forEach((x) => hr.append(el('th', { text: x.name })));
    tbl.append(hr);
    d.days.forEach((x) => {
      const rowEs = d.entries.filter((e) => e.date === x.date);
      if (!rowEs.length) return;
      const tr = el('tr', null, el('td', { text: x.date.slice(8).replace(/^0/, '') + '日（' + weekday(x.date) + '）' }));
      cols.forEach((c) => {
        const td = el('td');
        rowEs.filter((e) => e.col === c.col).forEach((e) => td.append(el('span', { class: 'mx ' + e.side, text: (e.side === 'in' ? '+' : '−') + money(e.amount) })));
        tr.append(td);
      });
      tbl.append(tr);
    });
    det.append(el('div', { class: 'matrix-wrap' }, tbl));
    cards.push(det);
  }
  pane.replaceChildren(...cards);
}
function setFlowMsg(t) { const m = $('flowMsg'); if (m) m.textContent = t; flow.form.msg = t; }

function applyFlowResult(r, removed, added) {
  const d = flow.data; if (!d) return;
  const a = flowAcct(r.account.col);
  if (a) FLOW_FIELDS.forEach((k) => { a[k] = r.account[k]; });
  if (removed) d.entries = d.entries.filter((e) => !(e.date === removed.date && e.col === removed.col && e.side === removed.side));
  if (added) d.entries.push(added);
}
async function submitFlow(mode, expect) {
  if (flow.busy) return;
  const f = flow.form, a = flowAcct(f.col);
  if (!a) return;
  const amount = Number(f.amount);
  if (!f.amount || !isFinite(amount) || amount <= 0) { setFlowMsg('請輸入大於 0 的金額。'); return; }
  if (Math.round(amount * 100) / 100 !== amount) { setFlowMsg('金額最多兩位小數。'); return; }
  if (!f.date) { setFlowMsg('請選擇日期。'); return; }
  flow.busy = true;
  const save = $('flowSave'); if (save) save.disabled = true;
  setFlowMsg('處理中，請稍候…（伺服器偶爾會慢幾秒）');
  const payload = { date: f.date, col: a.col, name: a.name, side: f.side, amount: amount, reqId: newReqId() };
  if (mode && mode !== 'add') { payload.mode = mode; payload.expect = expect; }
  try {
    const r = await api('setFlow', payload);
    if (r.duplicate) await ensureFlow(true);
    else applyFlowResult(r, { date: f.date, col: a.col, side: f.side }, { row: r.written.row, date: f.date, col: a.col, side: f.side, amount: r.written.amount, formula: r.written.formula, locked: false });
    f.amount = ''; f.msg = ''; flow.sel = a.col;
    toast('已記：' + a.name + ' ' + sideText(f.side) + ' $' + money(amount) + (r.account && r.account.balance != null ? '，餘額 $' + money(r.account.balance) : '') + (r.mode === 'accumulate' ? '（累加）' : (r.replaced ? '（已覆蓋）' : '')));
  } catch (err) {
    if (err.code === 'cell_not_empty' && err.data) {
      f.msg = '';
      flow.busy = false;
      renderFlow();
      askFlowOverwrite(err.data.existing, amount, a);
      return;
    }
    f.msg = flowMsgOf(err.code) || ('寫入失敗：' + (err.code || err.message));
    if (err.code === 'stale') { toast(WRITE_ERRORS.stale); ensureFlow(true); }
    else if (isOfflineErr(err)) ensureFlow(true);          // 不確定有沒有寫進去：重新讀，以試算表為準
  } finally {
    flow.busy = false;
  }
  renderFlow();
}
function askFlowOverwrite(existing, amount, a) {
  const f = flow.form;
  const day = mdw(f.date);
  const total = Math.round((existing.amount + amount) * 100) / 100;
  const lines = [
    day + ' 的「' + a.name + '　' + sideText(f.side) + '」已經有資料。', '',
    '原本：$' + money(existing.amount) + (existing.formula ? '　算式 ' + existing.formula : ''),
    '這次：$' + money(amount), '',
    '・覆蓋：改成 $' + money(amount) + '，原本的 $' + money(existing.amount) + ' 會消失',
    '・累加：合計 $' + money(total) + '（' + (existing.formula ? existing.formula.slice(1) : money(existing.amount)) + '+' + money(amount) + '）'
  ];
  $('confirmTitle').textContent = '這格已經有資料';
  $('confirmText').textContent = lines.join('\n');
  $('confirmOk').textContent = '覆蓋';
  $('confirmAcc').hidden = false;
  const dlg = $('confirmDlg');
  dlg.returnValue = '';
  dlg.onclose = () => {
    if (dlg.returnValue === 'overwrite') submitFlow('overwrite', existing.amount);
    else if (dlg.returnValue === 'accumulate') submitFlow('accumulate', existing.amount);
  };
  dlg.showModal();
}

/* 修改／刪除一筆進出 */
const flowEdit = { entry: null, armed: false };
function setFlowEditBusy(b) {
  ['flowDelete', 'flowCancel', 'flowSaveEdit'].forEach((id) => { $(id).disabled = b; });
  if (b) $('flowEditMsg').textContent = '處理中，請稍候…（伺服器偶爾會慢幾秒）';
}
function openFlowEdit(e) {
  flowEdit.entry = e; flowEdit.armed = false;
  const a = flowAcct(e.col);
  $('flowTitle').textContent = a.name + '　' + e.date.slice(5).replace('-', '/') + '（' + weekday(e.date) + '）' + sideText(e.side);
  $('flowCur').textContent = '目前：$' + money(e.amount) + (e.formula ? '　算式 ' + e.formula + '。儲存修改會把算式改成單一數字。' : '');
  $('flowEditAmount').value = String(e.amount);
  $('flowEditAmount').oninput = () => { const x = $('flowEditAmount'); x.value = x.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1'); $('flowEditMsg').textContent = ''; };
  $('flowEditMsg').textContent = '';
  $('flowDelete').textContent = '刪除';
  setFlowEditBusy(false);
  $('flowEditMsg').textContent = '';
  $('flowDlg').showModal();
}
function flowEditFail(err) {
  if (err.code === 'stale') { $('flowDlg').close(); toast(WRITE_ERRORS.stale); ensureFlow(true); return; }
  $('flowEditMsg').textContent = flowMsgOf(err.code) || ('失敗：' + (err.code || err.message));
  setFlowEditBusy(false);
  if (isOfflineErr(err)) ensureFlow(true);
}
async function saveFlowEdit() {
  const e = flowEdit.entry, a = flowAcct(e.col);
  const raw = $('flowEditAmount').value.trim(), amount = Number(raw);
  if (!raw || !isFinite(amount) || amount <= 0) { $('flowEditMsg').textContent = '請輸入大於 0 的金額。'; return; }
  if (Math.round(amount * 100) / 100 !== amount) { $('flowEditMsg').textContent = '金額最多兩位小數。'; return; }
  if (amount === e.amount && !e.formula) { $('flowEditMsg').textContent = '沒有任何變更。'; return; }
  setFlowEditBusy(true);
  try {
    const r = await api('setFlow', { date: e.date, col: e.col, name: a.name, side: e.side, amount: amount, mode: 'overwrite', expect: e.amount, reqId: newReqId() });
    $('flowDlg').close();
    if (r.duplicate) await ensureFlow(true);
    else applyFlowResult(r, e, { row: r.written.row, date: e.date, col: e.col, side: e.side, amount: r.written.amount, formula: null, locked: false });
    toast('已修改：' + a.name + ' ' + sideText(e.side) + ' $' + money(amount));
    renderFlow();
  } catch (err) { flowEditFail(err); }
}
async function deleteFlowEntry() {
  const e = flowEdit.entry, a = flowAcct(e.col);
  if (!flowEdit.armed) {
    flowEdit.armed = true;
    $('flowDelete').textContent = '再按一次，確認刪除';
    $('flowEditMsg').textContent = '會清空這一格（$' + money(e.amount) + '），小計與餘額會跟著變。';
    return;
  }
  setFlowEditBusy(true);
  try {
    const r = await api('deleteFlow', { date: e.date, col: e.col, name: a.name, side: e.side, expect: e.amount, reqId: newReqId() });
    $('flowDlg').close();
    if (r.duplicate) await ensureFlow(true); else applyFlowResult(r, e, null);
    toast('已刪除：' + a.name + ' ' + sideText(e.side) + ' $' + money(e.amount));
    renderFlow();
  } catch (err) { flowEditFail(err); }
}
$('flowEditForm').addEventListener('submit', (ev) => { ev.preventDefault(); saveFlowEdit(); });
$('flowDelete').onclick = deleteFlowEntry;
$('flowCancel').onclick = () => $('flowDlg').close();
$('flowClose').onclick = () => $('flowDlg').close();

/* ---------- 記帳表單 ---------- */
function optButton(label, pressed, onClick) {
  const b = el('button', { type: 'button', class: 'opt', 'aria-pressed': String(pressed), text: label });
  b.onclick = onClick;
  return b;
}
function renderAdd() {
  const catGrid = el('div', { class: 'grid catgrid', role: 'group', 'aria-label': '類別' });
  CATEGORIES.forEach((c) => {
    const b = optButton(c, form.category === c, () => { form.category = c; form.msg = ''; savePref(); renderAdd(); });
    if (noAmountPay(form.pay) && !NO_AMOUNT_CATS.includes(c)) { b.disabled = true; b.title = '「' + form.pay + '」只能用在午餐或晚餐'; }
    catGrid.append(b);
  });
  const payGrid = el('div', { class: 'grid paygrid', role: 'group', 'aria-label': '付款方式' });
  PAY_METHODS.forEach((p) => payGrid.append(optButton(p, form.pay === p, () => {
    form.pay = p; form.msg = '';
    if (noAmountPay(p)) { form.amount = ''; if (!NO_AMOUNT_CATS.includes(form.category)) form.category = '午餐'; }
    savePref(); renderAdd();
  })));

  const date = el('input', { type: 'date', id: 'fDate', value: form.date, required: '' });
  date.onchange = () => { form.date = date.value; form.msg = ''; $('fDateLabel').textContent = dateLabel(date.value); renderRecent(); };
  const amount = el('input', { type: 'text', id: 'fAmount', class: 'amount', inputmode: 'decimal', autocomplete: 'off', placeholder: '0', 'aria-label': '金額' });
  amount.value = form.amount;
  if (noAmountPay(form.pay)) { amount.disabled = true; amount.placeholder = '不用填金額'; }
  amount.oninput = () => {
    const cleaned = amount.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
    if (cleaned !== amount.value) amount.value = cleaned;
    form.amount = cleaned; form.msg = ''; $('fMsg').textContent = '';
  };
  const note = el('input', { type: 'text', id: 'fNote', maxlength: '100', autocomplete: 'off', placeholder: '例如：多肉、員旅（選填）', 'aria-label': '備註' });
  note.value = form.note;
  note.oninput = () => { form.note = note.value; form.msg = ''; $('fMsg').textContent = ''; };
  const noteOnly = el('button', { type: 'button', class: 'btn ghost', id: 'fNoteOnly', text: '只加備註（不記消費）' });
  noteOnly.disabled = state.busy;
  noteOnly.onclick = submitNoteOnly;
  const submit = el('button', { type: 'submit', class: 'btn submit', id: 'fSubmit', text: state.busy ? '送出中…' : '記一筆' });
  submit.disabled = state.busy;

  const f = el('form', { class: 'form', novalidate: '' },
    el('div', { class: 'field' }, el('label', { for: 'fDate', id: 'fDateLabel', text: dateLabel(form.date) }), date),
    el('div', { class: 'field' }, el('span', { class: 'lbl', text: '類別' }), catGrid),
    el('div', { class: 'field' }, el('label', { for: 'fAmount', text: '金額' }), amount),
    el('div', { class: 'field' }, el('span', { class: 'lbl', text: '付款方式' }), payGrid),
    el('div', { class: 'field' }, el('label', { for: 'fNote', text: '備註（選填，記在當天的附註欄）' }), note, noteOnly),
    el('div', { class: 'formmsg', id: 'fMsg', role: 'alert', text: form.msg }),
    submit);
  f.onsubmit = (e) => { e.preventDefault(); submitExpense(); };

  const recent = el('ul', { class: 'recent', id: 'recent' });
  $('paneAdd').replaceChildren(
    el('div', { class: 'card' }, el('h2', { text: '記一筆' }), f),
    el('div', { class: 'card' }, el('h2', { id: 'recentTitle', text: '' }), recent));
  renderRecent();
}
function renderRecent() {
  const box = $('recent');
  if (!box) return;
  const day = (state.days || []).find((d) => d.date === form.date);
  $('recentTitle').textContent = mdw(form.date) + ' 這天的紀錄';
  box.replaceChildren();
  if (!day || (!day.entries.length && !day.note)) { box.append(el('li', { class: 'muted', text: '這天還沒有紀錄' })); return; }
  day.entries.forEach((e) => box.append(swipeRow(day.date, e)));
  if (day.entries.length) box.append(el('li', { class: 'swipe-hint muted', text: '點一下可修改；手機上往左滑可直接修改或刪除。' }));
  if (day.note) box.append(el('li', { class: 'daynote' }, el('span', { text: '備註：' + day.note })));
}

async function submitExpense(mode, expect) {
  if (state.busy) return;
  const noAmount = noAmountPay(form.pay);
  const amount = noAmount ? null : Number(form.amount);
  if (!form.date) { setMsg('請選擇日期。'); return; }
  if (!noAmount) {
    if (!form.amount || !isFinite(amount) || amount <= 0) { setMsg('請輸入大於 0 的金額。'); return; }
    if (Math.round(amount * 100) / 100 !== amount) { setMsg('金額最多兩位小數。'); return; }
  }

  state.busy = true; renderAddKeepInput();
  let queued = false;
  try {
    if (!mode && pendingCount()) await flushQueue();        // 先補送舊的，維持順序
    const payload = { date: form.date, category: form.category, pay: form.pay, reqId: newReqId() };
    if (mode) { payload.mode = mode; payload.expect = expect; }
    if (!noAmount) payload.amount = amount;
    if (form.note.trim()) payload.note = form.note.trim();
    let r = null;
    try { r = await api('addExpense', payload); }
    catch (err) {
      // 沒網路或不確定有沒有送到：一般新增先存在本機，之後用同一個編號補送（重送不會重複記）。
      if (!mode && isOfflineErr(err)) { enqueue('addExpense', payload); queued = true; } else throw err;
    }
    const what = form.category + (noAmount ? '' : ' $' + money(amount)) + '（' + form.pay + '）';
    form.amount = ''; form.note = ''; form.msg = '';
    if (queued) toast('連不上伺服器，已先存在這台裝置：' + what + '。恢復連線會自動補送。');
    else if (r.duplicate) toast('這筆先前已經送出，沒有重複記：' + what);
    else toast('已記：' + what + (mode === 'accumulate' && r.written ? '，累加後共 $' + money(r.written.amount) : (r.replaced ? '，已覆蓋舊資料' : '')));
    if (noAmount) { form.pay = '現金'; savePref(); }   // 記完「煮」「請」自動切回現金，下一筆才不會卡住
    if (!queued) {
      const targetYm = ymOf(form.date);
      if (targetYm !== state.ym && state.months.includes(targetYm)) { state.ym = targetYm; updateNav(); }
      await fetchMonthData();
    }
    state.busy = false;
    if (queued) renderAdd(); else render();
    updateQueueBar();
    $('fAmount') && $('fAmount').focus();
  } catch (err) {
    state.busy = false;
    if (err.code === 'cell_not_empty' && err.data) {
      renderAddKeepInput();
      askOverwrite(err.data.existing, amount, err.data.canAccumulate === true);
      return;
    }
    if (err.code === 'stale') { await refreshAfterChange(); }
    form.msg = WRITE_ERRORS[err.code] || ('寫入失敗：' + (err.code || err.message));
    renderAddKeepInput();
  }
}
async function submitNoteOnly() {
  if (state.busy) return;
  const note = form.note.trim();
  if (!form.date) { setMsg('請選擇日期。'); return; }
  if (!note) { setMsg('請先輸入備註。'); return; }
  state.busy = true; renderAddKeepInput();
  let queued = false;
  try {
    if (pendingCount()) await flushQueue();
    const payload = { date: form.date, note: note, reqId: newReqId() };
    let r = null;
    try { r = await api('addNote', payload); }
    catch (err) { if (isOfflineErr(err)) { enqueue('addNote', payload); queued = true; } else throw err; }
    form.note = ''; form.msg = '';
    if (queued) toast('連不上伺服器，備註已先存在這台裝置，恢復連線會自動補送。');
    else if (r.duplicate) toast('這筆備註先前已經送出，沒有重複加');
    else toast(r.written && r.written.note === null ? '這句備註已經在了，沒有重複加' : '已加備註：' + note);
    if (!queued) await fetchMonthData();
    state.busy = false;
    if (queued) renderAdd(); else render();
    updateQueueBar();
  } catch (err) {
    state.busy = false;
    form.msg = WRITE_ERRORS[err.code] || ('寫入失敗：' + (err.code || err.message));
    renderAddKeepInput();
  }
}

/* ---------- 離線暫存 ---------- */
// 只暫存「新增」與「只加備註」。覆蓋、累加、修改、刪除要對照目前內容，不暫存。
let memQueue = [];     // 示範模式只放記憶體，不碰真正的暫存
const qGet = () => { if (DEMO) return memQueue; try { return JSON.parse(localStorage.getItem(QUEUE_KEY)) || []; } catch (e) { return []; } };
const qSet = (q) => { if (DEMO) { memQueue = q; return; } localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); };
const pendingCount = () => qGet().filter((i) => !i.error).length;
const QUEUE_MAX = 100;
function queueLabel(action, p) {
  const day = mdw(p.date);
  if (action === 'addNote') return day + ' 備註：' + p.note;
  return day + ' ' + p.category + (p.amount == null ? '' : ' $' + money(p.amount)) + '（' + p.pay + '）';
}
function enqueue(action, payload) {
  const q = qGet();
  if (q.length >= QUEUE_MAX) { const e = new Error('queue_full'); e.code = 'queue_full'; throw e; }
  const params = Object.assign({}, payload); delete params.reqId;
  q.push({ reqId: payload.reqId, action: action, params: params, label: queueLabel(action, payload), ts: Date.now() });
  qSet(q);
}
const RETRY_LATER = ['network', 'bad_response', 'no_config', 'unauthorized', 'busy', 'server_error'];
const QUEUE_ERR = {
  cell_not_empty: '這一格已經有資料了，請移除後重新記一次，並選擇覆蓋或累加。',
  sheet_not_found: '找不到那個月份的分頁。',
  date_not_found: '分頁裡找不到那個日期。'
};
let flushing = false;
async function flushQueue(manual) {
  if (flushing || !pendingCount()) return;
  flushing = true;
  let sent = 0, failed = 0, stopped = false;
  try {
    for (const item of qGet().slice()) {
      if (item.error) continue;
      try {
        await api(item.action, Object.assign({}, item.params, { reqId: item.reqId }));
        qSet(qGet().filter((x) => x.reqId !== item.reqId));
        sent++;
      } catch (err) {
        if (RETRY_LATER.includes(err.code)) { stopped = true; break; }     // 連不上：留著，下次再送
        qSet(qGet().map((x) => (x.reqId === item.reqId ? Object.assign({}, x, { error: err.code || 'error' }) : x)));
        failed++;
      }
    }
  } finally { flushing = false; }
  updateQueueBar();
  if (sent) {
    toast('已補送 ' + sent + ' 筆離線記帳' + (failed ? '，另有 ' + failed + ' 筆需要你處理' : ''));
    if (!state.busy) await refreshAfterChange();
  } else if (manual) {
    toast(stopped ? '還是連不上伺服器，稍後再試。' : (failed ? '有 ' + failed + ' 筆需要你處理，請按「查看」。' : '沒有待送出的資料。'));
  }
}
function updateQueueBar() {
  const q = qGet(), bad = q.filter((i) => i.error).length, wait = q.length - bad;
  const bar = $('queueBar');
  bar.hidden = q.length === 0;
  $('queueText').textContent = wait ? '有 ' + wait + ' 筆記帳尚未送出（已存在這台裝置）' + (bad ? '，另有 ' + bad + ' 筆需要處理' : '') : bad + ' 筆離線記帳需要處理';
  $('queueRetry').hidden = wait === 0;
  if ($('queueDlg').open) renderQueueList();
}
function renderQueueList() {
  const q = qGet();
  const ul = $('queueList');
  ul.replaceChildren(...q.map((i) => {
    const rm = el('button', { type: 'button', class: 'btn ghost small', text: '移除' });
    rm.onclick = () => { qSet(qGet().filter((x) => x.reqId !== i.reqId)); updateQueueBar(); if (!qGet().length) $('queueDlg').close(); };
    return el('li', { class: i.error ? 'bad' : '' },
      el('div', null, el('span', { text: i.label }),
        el('span', { class: 'st', text: i.error ? (QUEUE_ERR[i.error] || WRITE_ERRORS[i.error] || '無法送出：' + i.error) : '等待送出' })),
      rm);
  }));
  if (!q.length) ul.append(el('li', null, '沒有待送出的資料'));
}
$('queueView').onclick = () => { renderQueueList(); $('queueDlg').showModal(); };
$('queueClose').onclick = () => $('queueDlg').close();
$('queueRetry').onclick = () => flushQueue(true);
$('queueRetry2').onclick = () => flushQueue(true);
window.addEventListener('online', () => flushQueue());
setInterval(() => { if (pendingCount() && !state.busy) flushQueue(); }, 60000);

function setMsg(text) { form.msg = text; const m = $('fMsg'); if (m) m.textContent = text; }
function renderAddKeepInput() { renderAdd(); const a = $('fAmount'); if (a) a.value = form.amount; const n = $('fNote'); if (n) n.value = form.note; }

/** 「$150（現金）」「「煮」」；累加過的會多顯示算式。 */
function entryDesc(e) {
  if (e.amount == null) return '「' + (e.pay || '空白') + '」';
  return '$' + money(e.amount) + (e.pay ? '（' + e.pay + '）' : '') + (e.formula ? '　算式 ' + e.formula : '');
}
function askOverwrite(existing, newAmount, canAccumulate) {
  const day = mdw(form.date);
  const mine = newAmount == null ? '「' + form.pay + '」' : '$' + money(newAmount) + '（' + form.pay + '）';
  const lines = [
    day + ' 的「' + existing.category + '」已經有資料。', '',
    '原本：' + entryDesc(existing),
    '這次：' + mine, '',
    '・覆蓋：改成 ' + mine + '，原本的 ' + (existing.amount == null ? '內容' : '$' + money(existing.amount)) + ' 會消失'
  ];
  if (canAccumulate) {
    const total = Math.round((existing.amount + newAmount) * 100) / 100;
    lines.push('・累加：合計 $' + money(total) + '（' + (existing.formula ? existing.formula.slice(1) : money(existing.amount)) + '+' + money(newAmount) + '）');
  }
  $('confirmText').textContent = lines.join('\n');
  $('confirmOk').textContent = '覆蓋';
  $('confirmAcc').hidden = !canAccumulate;
  const dlg = $('confirmDlg');
  dlg.returnValue = '';
  const expect = { amount: existing.amount, pay: existing.pay };
  dlg.onclose = () => {
    if (dlg.returnValue === 'overwrite') submitExpense('overwrite', expect);
    else if (dlg.returnValue === 'accumulate') submitExpense('accumulate', expect);
  };
  dlg.showModal();
}

/* ---------- 左滑出現「修改／刪除」 ---------- */
const SWIPE_W = 128;      // 兩顆按鈕的總寬度
let openSwipe = null;
function closeSwipe() { if (openSwipe) { openSwipe.classList.remove('swiped'); openSwipe.querySelector('.swipe-actions').setAttribute('inert', ''); openSwipe = null; } }
document.addEventListener('pointerdown', (ev) => { if (openSwipe && !openSwipe.contains(ev.target)) closeSwipe(); });
function swipeRow(date, entry) {
  const body = el('div', { class: 'swipe-body', tabindex: '0', role: 'button', title: '點一下可修改或刪除；往左滑有快捷按鈕' },
    el('span', { text: entry.category + (entry.pay ? ' · ' + entry.pay : '') }),
    el('b', { class: 'num', text: amtText(entry.amount) }));
  const bEdit = el('button', { type: 'button', class: 'sa-edit', text: '修改' });
  const bDel = el('button', { type: 'button', class: 'sa-del', text: '刪除' });
  const actions = el('div', { class: 'swipe-actions', inert: '' }, bEdit, bDel);
  const li = el('li', { class: 'swipe' }, actions, body);
  bEdit.onclick = () => { closeSwipe(); openEdit(date, entry); };
  bDel.onclick = () => { closeSwipe(); openEdit(date, entry, { armDelete: true }); };   // 仍要在視窗裡再按一次才會刪
  body.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openEdit(date, entry); } };

  let sx = 0, sy = 0, base = 0, dragging = false, decided = false, moved = false, pid = null;
  body.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    sx = ev.clientX; sy = ev.clientY; base = li.classList.contains('swiped') ? -SWIPE_W : 0;
    dragging = true; decided = false; moved = false; pid = ev.pointerId;
  });
  body.addEventListener('pointermove', (ev) => {
    if (!dragging || ev.pointerId !== pid) return;
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    if (!decided) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      decided = true;
      if (Math.abs(dy) > Math.abs(dx)) { dragging = false; return; }      // 縱向捲動，不處理
      try { body.setPointerCapture(pid); } catch (e) { /* 忽略 */ }
      li.classList.add('dragging');
      if (openSwipe && openSwipe !== li) closeSwipe();
    }
    moved = true;
    const x = Math.max(-SWIPE_W, Math.min(0, base + dx));
    body.style.transform = 'translateX(' + x + 'px)';
  });
  const end = (ev) => {
    if (!dragging || ev.pointerId !== pid) return;
    dragging = false;
    li.classList.remove('dragging');
    if (!moved) return;
    const m = /translateX\((-?[\d.]+)px\)/.exec(body.style.transform);
    const x = m ? Number(m[1]) : 0;
    body.style.transform = '';
    const open = x < -SWIPE_W / 2;
    li.classList.toggle('swiped', open);
    actions[open ? 'removeAttribute' : 'setAttribute']('inert', '');
    openSwipe = open ? li : (openSwipe === li ? null : openSwipe);
    setTimeout(() => { moved = false; }, 0);
  };
  body.addEventListener('pointerup', end);
  body.addEventListener('pointercancel', end);
  body.addEventListener('click', () => {
    if (moved) return;                                 // 剛滑完，不當成點擊
    if (li.classList.contains('swiped')) { closeSwipe(); return; }
    openEdit(date, entry);
  });
  return li;
}

/* ---------- 修改／刪除 ---------- */
const edit = { date: null, entry: null, armed: false };
async function refreshAfterChange() {
  try { await fetchMonthData(); } catch (e) { /* 失敗時保留畫面 */ }
  render();
}
function openEdit(date, entry, opts) {
  edit.date = date; edit.entry = entry; edit.armed = false;
  $('editTitle').textContent = mdw(date) + ' 的「' + entry.category + '」';
  $('editCur').textContent = '目前：' + entryDesc(entry) + (entry.formula ? '。儲存修改會把算式改成單一數字。' : '');
  const pay = $('editPay');
  const pays = PAY_METHODS.includes(entry.pay) || !entry.pay ? PAY_METHODS : PAY_METHODS.concat([entry.pay]);
  pay.replaceChildren(...pays.map((p) => el('option', { value: p, text: p })));
  pay.value = entry.pay || '現金';
  const amt = $('editAmount');
  amt.value = entry.amount == null ? '' : String(entry.amount);
  const sync = () => { const na = noAmountPay(pay.value); amt.disabled = na; if (na) amt.value = ''; };
  pay.onchange = sync; sync();
  amt.oninput = () => { amt.value = amt.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1'); $('editMsg').textContent = ''; };
  $('editMsg').textContent = '';
  $('editDelete').textContent = '刪除';
  setEditBusy(false);
  $('editDlg').showModal();
  if (opts && opts.armDelete) deleteEdit();      // 左滑「刪除」：先顯示確認說明，還要再按一次才會真的刪
}
function setEditBusy(b) {
  ['editDelete', 'editCancel', 'editSave'].forEach((id) => { $(id).disabled = b; });
  if (b) $('editMsg').textContent = '處理中，請稍候…（伺服器偶爾會慢幾秒）';
}
function editFail(err) {
  if (err.code === 'stale') {
    $('editDlg').close();
    toast(WRITE_ERRORS.stale);
    refreshAfterChange();
    return;
  }
  $('editMsg').textContent = WRITE_ERRORS[err.code] || ('失敗：' + (err.code || err.message));
  setEditBusy(false);
  if (isOfflineErr(err)) refreshAfterChange();     // 不確定有沒有成功：重新讀一次，畫面以試算表為準
}
async function saveEdit() {
  const e = edit.entry, pay = $('editPay').value, na = noAmountPay(pay);
  const raw = $('editAmount').value.trim(), amount = na ? null : Number(raw);
  if (!na) {
    if (!raw || !isFinite(amount) || amount <= 0) { $('editMsg').textContent = '請輸入大於 0 的金額。'; return; }
    if (Math.round(amount * 100) / 100 !== amount) { $('editMsg').textContent = '金額最多兩位小數。'; return; }
  }
  if (na && !NO_AMOUNT_CATS.includes(e.category)) { $('editMsg').textContent = '「煮」「請」只能用在午餐或晚餐。'; return; }
  if (!e.formula && pay === e.pay && amount === e.amount) { $('editMsg').textContent = '沒有任何變更。'; return; }
  setEditBusy(true);
  try {
    const payload = { date: edit.date, category: e.category, pay: pay, expect: { amount: e.amount, pay: e.pay }, reqId: newReqId() };
    if (!na) payload.amount = amount;
    await api('updateExpense', payload);
    $('editDlg').close();
    toast('已修改：' + e.category + (na ? '' : ' $' + money(amount)) + '（' + pay + '）');
    await refreshAfterChange();
  } catch (err) { editFail(err); }
}
async function deleteEdit() {
  const e = edit.entry;
  if (!edit.armed) {
    edit.armed = true;
    $('editDelete').textContent = '再按一次：確認刪除';
    $('editMsg').textContent = '會清空「' + e.category + '」的金額與付款方式這兩格（' + entryDesc(e) + '），備註不受影響。';
    return;
  }
  setEditBusy(true);
  try {
    await api('deleteExpense', { date: edit.date, category: e.category, expect: { amount: e.amount, pay: e.pay }, reqId: newReqId() });
    $('editDlg').close();
    toast('已刪除：' + e.category + ' ' + entryDesc(e));
    await refreshAfterChange();
  } catch (err) { editFail(err); }
}
$('editForm').addEventListener('submit', (ev) => { ev.preventDefault(); saveEdit(); });
$('editDelete').onclick = deleteEdit;
$('editCancel').onclick = () => $('editDlg').close();
$('editClose').onclick = () => $('editDlg').close();
$('confirmClose').onclick = () => $('confirmDlg').close(); // returnValue 維持空字串＝取消

/* ---------- 分頁切換（手機） ---------- */
const TABS = { add: ['paneAdd', 'tabAdd'], summary: ['paneSummary', 'tabSummary'], days: ['paneDays', 'tabDays'], accts: ['paneAccts', 'tabAccts'], flow: ['paneFlow', 'tabFlow'], inv: ['paneInv', 'tabInv'], oth: ['paneOth', 'tabOth'], ov: ['paneOv', 'tabOv'] };
let currentTab = 'add';
const VIEW_KEY = 'moneyApp.view.v1';
let viewMode = localStorage.getItem(VIEW_KEY) === 'overview' ? 'overview' : 'tabs';
function selectTab(which, jump) {
  currentTab = which;
  const overview = viewMode === 'overview';
  Object.keys(TABS).forEach((k) => {
    $(TABS[k][0]).hidden = overview ? false : k !== which;
    $(TABS[k][1]).setAttribute('aria-selected', String(k === which));
  });
  if (overview) {
    if (jump) scrollToPane($(TABS[which][0]));
  } else window.scrollTo(0, 0);
  if (overview || which === 'flow') renderFlow();
  if (overview || which === 'inv') renderInv();
  if (overview || which === 'oth') renderOth();
  if (overview || which === 'ov') renderOv();
}
/** 總覽模式跳到某個區塊：扣掉固定在上方的標題列（電腦版再扣分頁列），框線上的名稱標籤才不會被蓋住。 */
function scrollToPane(pane) {
  const header = document.querySelector('header.top'), nav = document.querySelector('nav.tabs');
  const headerH = header.getBoundingClientRect().height;
  nav.style.top = headerH + 'px';
  const navSticky = getComputedStyle(nav).position === 'sticky';
  const off = headerH + (navSticky ? nav.getBoundingClientRect().height : 0) + 24;
  window.scrollTo({ top: Math.max(0, pane.getBoundingClientRect().top + window.scrollY - off), behavior: 'smooth' });
}
function syncPaneVisibility() { selectTab(currentTab, false); }
function applyView(initial) {
  document.body.dataset.view = viewMode;
  document.querySelector('nav.tabs').style.top = document.querySelector('header.top').getBoundingClientRect().height + 'px';
  $('viewTabs').setAttribute('aria-pressed', String(viewMode === 'tabs'));
  $('viewOverview').setAttribute('aria-pressed', String(viewMode === 'overview'));
  $('viewTabs').classList.toggle('in', viewMode === 'tabs');
  $('viewOverview').classList.toggle('in', viewMode === 'overview');
  syncPaneVisibility();
  if (!initial) render();
}
function setView(mode) { viewMode = mode; localStorage.setItem(VIEW_KEY, mode); applyView(); }

/* ---------- 設定對話框 ---------- */
function openSettings() {
  const cfg = loadCfg();
  $('cfgUrl').value = cfg.url || '';
  $('cfgToken').value = cfg.token || '';
  $('cfgDevice').value = deviceName();
  $('verifyOut').textContent = '';
  $('auditOut').textContent = '';
  $('settings').showModal();
}
async function runVerify() {
  const out = $('verifyOut');
  if (!state.ym) { out.textContent = '請先載入月份。'; return; }
  out.textContent = '檢查中…';
  try {
    const r = await api('verify', { ym: state.ym });
    const lines = [fmtYm(r.ym) + '：' + (r.clean ? '✔ 各類別、總計與付款方式小計都一致' : '✘ 有差異')];
    r.categoryDiffs.forEach((c) => lines.push('類別「' + c.name + '」：試算表 ' + money(c.sheet) + '，加總 ' + money(c.computed) + '（差 ' + money(c.diff) + '）'));
    r.payTotalDiffs.forEach((p) => lines.push('付款方式「' + p.name + '」：試算表 ' + money(p.sheet) + '，加總 ' + money(p.computed) + '（差 ' + money(p.diff) + '）'));
    if (r.rowTotalMismatches.length) lines.push('逐日合計與各筆不同的日子：' + r.rowTotalMismatches.map((x) => mdw(x.date)).join('、') + '（試算表 X 欄公式差異）');
    out.textContent = lines.join('\n');
  } catch (err) { out.textContent = '檢查失敗：' + (err.code || err.message); }
}


/* ---------- 投資（唯讀）：長期理財存股／短期投資／爸媽股票 ---------- */
const inv = { data: null, state: '', msg: '', sheet: 'long', open: null, showEmpty: false };
const INV_TABS = { long: '長期存股', short: '短期', parents: '爸媽' };
const invN = (n, d) => (n == null ? '—' : Number(n).toLocaleString('zh-TW', { maximumFractionDigits: d === undefined ? 0 : d }));
const invPct = (n) => (n == null ? '—' : (Math.abs(n) < 10 ? (n * 100).toFixed(1) : n.toFixed(1)) + '%');
const invSigned = (n) => (n == null ? '—' : (n < 0 ? '−$' : '+$') + invN(Math.abs(n)));
async function ensureInv(force) {
  if (inv.state === 'loading') return;
  if (inv.data && !force) return;
  inv.state = 'loading';
  try { inv.data = await api('stocks'); inv.state = ''; inv.msg = ''; }
  catch (err) {
    if (inv.data) { inv.state = ''; return; }
    inv.state = 'err';
    inv.msg = err.code === 'unknown_action' ? '伺服器還沒更新到 p8.0，投資頁暫時看不到。' : err.code === 'network' ? '連不上伺服器，請確認網路後重試。' : '讀取失敗（' + (err.code || err.message) + '）。';
  }
  renderInv();
}
function invHeld(b) { return b.shares != null && Math.abs(b.shares) > 1e-9; }
function invKey(b) { return b.sheet + ':' + b.row; }
function invMain(b) {
  // 右上角的主要數字：長期＝含息損益；短期／爸媽＝獲利
  if (b.key === 'long') return { label: '含息損益', v: b.labels['含息損益'] };
  return { label: '獲利', v: b.profit };
}
function invCard(b) {
  const m = invMain(b), open = inv.open === invKey(b);
  const head = el('button', { type: 'button', class: 'head', 'aria-expanded': String(open) },
    el('span', { class: 'nm', text: b.name }),
    el('span', { class: 'pl ' + (m.v == null ? '' : (m.v < 0 ? 'down' : 'up')), text: invSigned(m.v) }),
    el('span', { class: 'sub2', text: [b.group, b.type, b.account].filter(Boolean).join('・') + (invHeld(b) ? '　持有 ' + invN(b.shares, 2) + ' 股' : '　已無持股') }),
    el('span', { class: 'sub2', style: 'text-align:right', text: m.label }));
  head.onclick = () => { inv.open = open ? null : invKey(b); renderInv(); };
  const card = el('li', { class: 'inv' }, head);
  if (!open) return card;
  const kv = el('dl', { class: 'kv' });
  const add = (k, v) => { kv.append(el('dt', { text: k }), el('dd', { text: v })); };
  if (b.labels['現值'] != null) add('現值', '$' + invN(b.labels['現值'], 2));
  add('持有股數', invN(b.shares, 2));
  if (b.key === 'long') {
    add('平均每股成本', b.avgCost == null ? '—' : '$' + invN(b.avgCost, 2));
    add('成交金額合計', '$' + invN(b.cost));
    if (b.targetShares != null) add('目標股數', invN(b.targetShares));
    if (b.labels['不含息損益'] != null) add('不含息損益', invSigned(b.labels['不含息損益']));
    if (b.labels['股息'] != null) add('累計股息', '$' + invN(b.labels['股息']));
    if (b.labels['年化報酬率'] != null) add('年化報酬率', invPct(b.labels['年化報酬率']));
  } else {
    add('成本', '$' + invN(b.cost));
    if (b.labels['價值'] != null) add('價值', '$' + invN(b.labels['價值']));
    if (b.labels['損益'] != null) add('損益', invPct(b.labels['損益']));
  }
  const trs = el('div', null);
  const kinds = Object.keys(b.kinds || {}).map((k) => k + ' ' + b.kinds[k]).join('、');
  trs.append(el('p', { class: 'note', style: 'margin:0 0 4px', text: '共 ' + b.tradeCount + ' 筆交易' + (kinds ? '（' + kinds + '）' : '') + '，最近 ' + b.recent.length + ' 筆：' }));
  b.recent.forEach((t) => {
    trs.append(el('div', { class: 'tr' },
      el('span', { class: 'k', text: t.date ? t.date.slice(2).replace(/-/g, '/') + '（' + weekday(t.date) + '）' : '—' }),
      el('span', { text: t.kind + (t.shares != null ? '　' + invN(t.shares, 2) + ' 股' : '') + (t.price != null ? ' @ ' + invN(t.price, 2) : '') }),
      el('span', { class: 'num', text: t.settle == null ? '' : (t.settle < 0 ? '−' : '') + '$' + invN(Math.abs(t.settle)) })));
  });
  card.append(el('div', { class: 'detail' }, kv, trs, el('p', { class: 'note', style: 'margin:0', text: '網頁只讀不寫。要記交易請直接在試算表「' + b.sheet + '」第 ' + b.row + ' 列起的區塊處理。' })));
  return card;
}
function renderInv() {
  const pane = $('paneInv');
  if (!pane) return;
  if (inv.state === 'err') {
    const retry = el('button', { type: 'button', class: 'btn', text: '重試' });
    retry.onclick = () => { inv.state = ''; inv.data = null; renderInv(); };
    pane.replaceChildren(el('div', { class: 'card' }, el('h2', { text: '投資' }), el('p', { class: 'note', text: inv.msg }), retry));
    return;
  }
  if (!inv.data) {
    pane.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' })));
    if (!pane.hidden && inv.state !== 'loading') ensureInv();
    return;
  }
  const segs = el('div', { class: 'segs', role: 'group', 'aria-label': '投資分頁' });
  inv.data.sheets.forEach((s) => {
    const n = s.blocks.filter(invHeld).length;
    const b = el('button', { type: 'button', class: 'chipbtn' + (inv.sheet === s.key ? ' in' : ''), 'aria-pressed': String(inv.sheet === s.key), text: (INV_TABS[s.key] || s.sheet) + '（' + n + '）' });
    b.onclick = () => { inv.sheet = s.key; inv.open = null; renderInv(); };
    segs.append(b);
  });
  const cur = inv.data.sheets.find((s) => s.key === inv.sheet) || inv.data.sheets[0];
  const head = el('div', { class: 'toolbar' }, el('h2', { style: 'margin:0', text: cur.sheet }));
  const empty = cur.blocks.filter((b) => !invHeld(b)).length;
  if (empty) {
    const tg = el('button', { type: 'button', class: 'btn ghost tiny', text: inv.showEmpty ? '隱藏已無持股' : '顯示已無持股（' + empty + '）' });
    tg.onclick = () => { inv.showEmpty = !inv.showEmpty; renderInv(); };
    head.append(tg);
  }
  const list = el('ul', { class: 'invlist' });
  if (cur.missing) list.append(el('li', { class: 'note', text: '找不到「' + cur.sheet + '」分頁。' }));
  cur.blocks.filter((b) => inv.showEmpty || invHeld(b)).forEach((b) => list.append(invCard(b)));
  if (!list.children.length && !cur.missing) list.append(el('li', { class: 'note', text: '沒有持有中的標的。' }));
  const refresh = el('button', { type: 'button', class: 'btn ghost tiny', text: '重新讀取' });
  refresh.onclick = () => { inv.data = null; inv.state = ''; renderInv(); };
  pane.replaceChildren(el('div', { class: 'card' }, segs, head, list, el('div', { style: 'margin-top:10px' }, refresh,
    el('p', { class: 'note', style: 'margin:8px 0 0', text: '數字全部來自試算表公式，網頁不修改投資分頁。現值要先在試算表更新。' }))));
}


/* ---------- 其他帳本（唯讀）：黃金屋／勞退自提／OU和郵局的帳／特殊事項紀錄／裝潢項目初估 ---------- */
const oth = { data: null, state: '', msg: '', sub: 'gold', open: {} };
const OTH_TABS = { gold: '黃金屋', pension: '勞退', ou: 'OU郵局', special: '特殊事項', reno: '裝潢' };
async function ensureOth() {
  if (oth.state === 'loading' || oth.data) return;
  oth.state = 'loading';
  try { oth.data = await api('others'); oth.state = ''; oth.msg = ''; }
  catch (err) {
    oth.state = 'err';
    oth.msg = err.code === 'unknown_action' ? '伺服器還沒更新到 p9.0，這一頁暫時看不到。' : err.code === 'network' ? '連不上伺服器，請確認網路後重試。' : '讀取失敗（' + (err.code || err.message) + '）。';
  }
  renderOth();
}
const othOpen = (k) => !!oth.open[k];
function othToggle(k) { oth.open[k] = !oth.open[k]; renderOth(); }
function othSection(key, title, right, body) {
  const open = othOpen(key);
  const head = el('button', { type: 'button', class: 'head', 'aria-expanded': String(open) },
    el('span', { class: 'nm', text: title }), el('span', { class: 'pl', text: right || '' }));
  head.onclick = () => othToggle(key);
  const card = el('li', { class: 'inv' }, head);
  if (open && body) card.append(el('div', { class: 'detail' }, body));
  return card;
}
function othKv(pairs) {
  const kv = el('dl', { class: 'kv' });
  pairs.forEach((p) => { if (p[1] !== null && p[1] !== undefined) kv.append(el('dt', { text: p[0] }), el('dd', { text: p[1] })); });
  return kv;
}
const othMoney = (n) => (n == null ? '—' : (n < 0 ? '−$' : '$') + invN(Math.abs(n), 2));
function othRows(list, fn) {
  const box = el('div', null);
  list.forEach((x) => { const r = fn(x); if (r) box.append(r); });
  return box;
}
function othTrow(a, b, c) { return el('div', { class: 'tr' }, el('span', { class: 'k', text: a }), el('span', { text: b }), el('span', { class: 'num', text: c || '' })); }
const othD = (d) => (d ? d.slice(2).replace(/-/g, '/') + '（' + weekday(d) + '）' : '—');
function othGold(it) {
  const list = el('ul', { class: 'invlist' });
  it.blocks.forEach((b, i) => {
    const rows = othRows(b.recent, (t) => othTrow(othD(t.date), t.kind + (t.grams != null ? '　' + invN(t.grams, 2) + ' 克' : '') + (t.price != null ? ' @ ' + invN(t.price, 2) : ''), t.paid == null ? '' : '$' + invN(t.paid)));
    list.append(othSection('gold' + i, b.name, b.labels['獲利'] == null ? '' : invSigned(b.labels['獲利']), el('div', { style: 'display:grid;gap:10px' },
      othKv([['現價', b.labels['現價'] == null ? null : '$' + invN(b.labels['現價'], 2)], ['持有克數', invN(b.grams, 2)], ['目標克數', invN(b.targetGrams, 2)], ['克數差額', b.gapGrams == null ? null : invN(b.gapGrams, 2)],
        ['扣款合計', '$' + invN(b.paid)], ['平均每克成本', b.avgPerGram == null ? null : '$' + invN(b.avgPerGram, 2)], ['獲利率', b.labels['獲利率'] == null ? null : invPct(b.labels['獲利率'])]]),
      el('p', { class: 'note', style: 'margin:0', text: '共 ' + b.tradeCount + ' 筆交易，最近 ' + b.recent.length + ' 筆：' }), rows)));
  });
  return list;
}
function othPension(it) {
  const list = el('ul', { class: 'invlist' });
  list.append(el('li', { class: 'note', style: 'margin:0 0 4px', text: '累計（試算表 B1，只加總單筆小於 1 萬的金額）：' + (it.cumulative == null ? '—' : '$' + invN(it.cumulative)) }));
  it.years.forEach((y) => {
    list.append(othSection('pen' + y.year, y.year + ' 年', (y.total == null ? '—' : '$' + invN(y.total)) + '　' + y.count + ' 筆', othRows(y.months, (m) => othTrow(othD(m.date), '', m.amount == null ? '' : '$' + invN(m.amount)))));
  });
  return list;
}
function othOu(it) {
  const list = el('ul', { class: 'invlist' });
  if (it.total) list.append(el('li', { class: 'note', style: 'margin:0 0 4px', text: '帳面總計 ' + othMoney(it.total.total) + (it.total.note ? '（' + it.total.note + '）' : '') + '；對帳：' + (it.total.match === true ? '✔ 相符' : it.total.match === false ? '✘ 不符' : '試算表未算出') }));
  it.sections.forEach((s, i) => {
    list.append(othSection('ou' + i, s.name, '小計 ' + othMoney(s.subtotal), el('div', { style: 'display:grid;gap:8px' },
      el('p', { class: 'note', style: 'margin:0', text: '共 ' + s.count + ' 筆；小計前預留空白列 ' + s.blankRows + ' 列。最近 ' + s.recent.length + ' 筆：' }),
      othRows(s.recent, (t) => othTrow(othD(t.date), t.item + (t.source ? '（' + t.source + '）' : '') + (t.note ? ' ' + t.note : ''), (t.income != null ? '+$' + invN(t.income) : '') + (t.expense != null ? '−$' + invN(t.expense) : ''))))));
  });
  return list;
}
function othSpecial(it) {
  const list = el('ul', { class: 'invlist' });
  it.sections.forEach((s, i) => {
    list.append(othSection('sp' + i, s.name, s.items.length + ' 項', s.items.length ? othRows(s.items, (t) => othTrow(t.name, t.note + (t.wait ? '　【' + t.wait + '】' : ''), t.amount == null ? '' : '$' + invN(t.amount))) : el('p', { class: 'note', style: 'margin:0', text: '沒有項目。' })));
  });
  return list;
}
function othReno(it) {
  const list = el('ul', { class: 'invlist' });
  it.groups.forEach((g, i) => {
    list.append(othSection('rn' + i, (g.isTotal ? '全部合計' : g.name), '初估 ' + othMoney(g.price) + (g.confirmed ? '　已確定 ' + othMoney(g.confirmed) : ''),
      g.items.length ? othRows(g.items, (t) => othTrow((t.checked ? '✔' : '　') + (t.need != null ? ' ' + t.need + '分' : ''), t.name + (t.note ? '　' + t.note : ''), t.price == null ? '' : '$' + invN(t.price))) : null));
  });
  return list;
}
function renderOth() {
  const pane = $('paneOth');
  if (!pane) return;
  if (oth.state === 'err') {
    const retry = el('button', { type: 'button', class: 'btn', text: '重試' });
    retry.onclick = () => { oth.state = ''; oth.data = null; renderOth(); };
    pane.replaceChildren(el('div', { class: 'card' }, el('h2', { text: '其他帳本' }), el('p', { class: 'note', text: oth.msg }), retry));
    return;
  }
  if (!oth.data) {
    pane.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' })));
    if (!pane.hidden && oth.state !== 'loading') ensureOth();
    return;
  }
  const segs = el('div', { class: 'segs', role: 'group', 'aria-label': '其他帳本' });
  Object.keys(OTH_TABS).forEach((k) => {
    const b = el('button', { type: 'button', class: 'chipbtn' + (oth.sub === k ? ' in' : ''), 'aria-pressed': String(oth.sub === k), text: OTH_TABS[k] });
    b.onclick = () => { oth.sub = k; renderOth(); };
    segs.append(b);
  });
  const it = oth.data.items.find((x) => x.key === oth.sub);
  let body;
  if (!it || it.missing) body = el('p', { class: 'note', text: '找不到「' + (it ? it.sheet : OTH_TABS[oth.sub]) + '」分頁。' });
  else body = ({ gold: othGold, pension: othPension, ou: othOu, special: othSpecial, reno: othReno })[oth.sub](it);
  const refresh = el('button', { type: 'button', class: 'btn ghost tiny', text: '重新讀取' });
  refresh.onclick = () => { oth.data = null; oth.state = ''; renderOth(); };
  pane.replaceChildren(el('div', { class: 'card' }, segs, el('h2', { style: 'margin:0 0 8px', text: it ? it.sheet : '' }), body,
    el('div', { style: 'margin-top:10px' }, refresh, el('p', { class: 'note', style: 'margin:8px 0 0', text: '這一頁只讀不寫，要新增或修改請直接在試算表處理。' }))));
}


/* ---------- 資產總覽（唯讀）：帳戶金流右側彙總區＋投資、黃金、勞退 ---------- */
const ov = { data: null, ym: null, state: '', msg: '' };
const OV_GROUPS = [
  ['存款', ['存款總額', '實際存款', '定存單', '每月定存單', '年利息', '緊急備用', '我的存款']],
  ['投資', ['投資基金', '投資存款', '存股成本', '短線成本', '總成本', '獲利', '股市拉回', '已入股市', '待存長存金', '待存短投金', '爸爸股票價值']],
  ['借入與暫放', ['借入股市', '借入黃金', '媽錢暫放']],
  ['買房', ['買房存款', '買房總額', '媽媽買房的錢', '簽約202', '用印202', '完稅316']]
];
async function ensureOv() {
  if (!state.ym || ov.state === 'loading') return;
  const ym = state.ym;
  if (ov.data && ov.ym === ym) return;
  ov.state = 'loading';
  try { ov.data = await api('overview', { ym: ym }); ov.ym = ym; ov.state = ''; ov.msg = ''; }
  catch (err) {
    ov.data = null; ov.ym = ym; ov.state = 'err';
    ov.msg = err.code === 'unknown_action' ? '伺服器還沒更新到 p10.0，資產頁暫時看不到。' : err.code === 'sheet_not_found' ? fmtYm(ym) + ' 沒有帳戶金流分頁。' : err.code === 'network' ? '連不上伺服器，請確認網路後重試。' : '讀取失敗（' + (err.code || err.message) + '）。';
  }
  renderOv();
}
function renderOv() {
  const pane = $('paneOv');
  if (!pane || !state.ym) return;
  if (ov.ym === state.ym && ov.state === 'err') {
    const retry = el('button', { type: 'button', class: 'btn', text: '重試' });
    retry.onclick = () => { ov.state = ''; ov.ym = null; renderOv(); };
    pane.replaceChildren(el('div', { class: 'card' }, el('h2', { text: '資產總覽' }), el('p', { class: 'note', text: ov.msg }), retry));
    return;
  }
  if (!ov.data || ov.ym !== state.ym) {
    pane.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' })));
    if (!pane.hidden && ov.state !== 'loading') ensureOv();
    return;
  }
  const d = ov.data, byLabel = {};
  d.pairs.forEach((p) => { if (!(p.label in byLabel)) byLabel[p.label] = p.value; });
  const inv_ = d.invest || {};
  const headline = [
    ['存款總額', byLabel['存款總額']], ['實際存款', byLabel['實際存款']],
    ['長期存股市值', inv_.long ? inv_.long.value : null], ['黃金市值', d.gold ? d.gold.value : null],
    ['勞退自提累計', d.pension ? d.pension.total : null], ['爸媽股票價值', inv_.parents ? inv_.parents.value : null]
  ].filter((x) => x[1] !== null && x[1] !== undefined);
  const tiles = el('div', { class: 'ovgrid' });
  headline.forEach((x) => tiles.append(el('div', { class: 'ovtile' }, el('span', { class: 'k', text: x[0] }), el('span', { class: 'v num', text: othMoney(x[1]) }))));
  const cards = [el('div', { class: 'card' }, el('h2', { text: Number(state.ym.slice(4)) + ' 月資產總覽' }), tiles,
    el('p', { class: 'note', style: 'margin:10px 0 0', text: '這些項目彼此有重疊，不要直接相加。市值＝持股（克數）× 試算表上的現值，現值要先在試算表更新。' + (inv_.long && inv_.long.noPrice ? '有 ' + inv_.long.noPrice + ' 檔長期存股沒有現值，未計入。' : '') }))];
  const used = {};
  const group = (title, pairs) => { if (pairs.length) cards.push(el('div', { class: 'card' }, el('h2', { text: title }), othKv(pairs.map((p) => [p[0], othMoney(p[1])])))); };
  OV_GROUPS.forEach((g) => group(g[0], g[1].concat(g[0] === '借入與暫放' ? Object.keys(byLabel).filter((k) => k.endsWith('借款') && !g[1].includes(k)) : []).filter((k) => k in byLabel).map((k) => { used[k] = 1; return [k, byLabel[k]]; })));
  group('其他', Object.keys(byLabel).filter((k) => !used[k]).map((k) => [k, byLabel[k]]));
  const inv2 = [];
  if (inv_.long) inv2.push(['長期存股成交金額（持有中）', inv_.long.cost]);
  if (inv_.short) inv2.push(['短期持股成本（持有中）', inv_.short.cost]);
  if (d.gold) inv2.push(['黃金扣款合計', d.gold.paid]);
  group('持股成本', inv2.filter((x) => x[1] !== null));
  const refresh = el('button', { type: 'button', class: 'btn ghost tiny', text: '重新讀取' });
  refresh.onclick = () => { ov.data = null; ov.state = ''; renderOv(); };
  cards.push(el('div', null, refresh, el('p', { class: 'note', style: 'margin:8px 0 0', text: '這一頁只讀不寫。內容是敏感資料，請勿把網址分享出去。' })));
  pane.replaceChildren(...cards);
}

/* ---------- 啟動 ---------- */
$('tabAdd').onclick = () => selectTab('add', true);
$('tabSummary').onclick = () => selectTab('summary', true);
$('tabDays').onclick = () => selectTab('days', true);
$('tabAccts').onclick = () => selectTab('accts', true);
$('tabFlow').onclick = () => selectTab('flow', true);
$('tabInv').onclick = () => selectTab('inv', true);
$('tabOth').onclick = () => selectTab('oth', true);
$('tabOv').onclick = () => selectTab('ov', true);
$('settingsBtn').onclick = openSettings;
$('cfgCancel').onclick = () => $('settings').close();
$('cfgClose').onclick = () => $('settings').close();
$('cfgClear').onclick = () => { localStorage.removeItem(CFG_KEY); $('cfgUrl').value = ''; $('cfgToken').value = ''; };
$('verifyBtn').onclick = runVerify;
$('viewTabs').onclick = () => setView('tabs');
$('viewOverview').onclick = () => setView('overview');
$('auditBtn').onclick = async () => {
  const out = $('auditOut');
  out.textContent = '讀取中…';
  try {
    const r = await api('auditLog', { limit: 20 });
    if (!r.enabled) { out.textContent = '操作紀錄尚未開啟（伺服器指令碼屬性 AUDIT_LOG 設為 true 才會記錄）。'; return; }
    if (!r.rows.length) { out.textContent = '還沒有紀錄。'; return; }
    out.textContent = r.rows.map((x) => x.time.slice(5, 16) + '　' + x.action + '　' + (/^\d{4}-\d\d-\d\d$/.test(x.date) ? mdw(x.date) : x.date.slice(5).replace('-', '/')) + ' ' + x.category +
      (x.before || x.after ? '\n　' + (x.before ? x.before : '（無）') + ' → ' + (x.after ? x.after : '（清空）') : '') + (x.device ? '　[' + x.device + ']' : '')).join('\n');
  } catch (err) { out.textContent = '讀取失敗：' + (err.code || err.message); }
};
const MK_ERRORS = {
  prev_not_found: '找不到上個月的分頁，沒有建立任何東西。', date_mismatch: '建好後日期檢查不對（可能是時區），已把新分頁刪除。',
  ref_error: '新分頁出現 #REF! 錯誤，已把新分頁刪除。', sheetmonth_mismatch: '新分頁的月份公式檢查不對，已把新分頁刪除。',
  write_disabled: '伺服器尚未開啟寫入。', busy: '伺服器忙碌，稍後再試。', network: '連不上伺服器，這次不一定有建成。請稍後再按一次（已存在的不會重複建立）。'
};
let mkArmed = null;
$('mkBtn').onclick = async () => {
  const out = $('mkOut'), btn = $('mkBtn');
  try {
    if (!mkArmed) {
      out.textContent = '讀取中…';
      const r = await api('months');
      if (!r.months.length) { out.textContent = '找不到任何月份分頁。'; return; }
      const latest = r.months[0], y = +latest.slice(0, 4), m = +latest.slice(4);
      const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
      mkArmed = ny + String(nm).padStart(2, '0');
      btn.textContent = '再按一次，確認建立 ' + fmtYm(mkArmed);
      out.textContent = '將建立「收支' + mkArmed + '」與「帳戶金流' + mkArmed + '」，建好會自動檢查，不對就刪除新分頁。';
      setTimeout(() => { if (mkArmed) { mkArmed = null; btn.textContent = '建立下個月分頁'; } }, 8000);
      return;
    }
    const ym = mkArmed; mkArmed = null; btn.disabled = true; btn.textContent = '建立中…';
    out.textContent = '建立中，約需十幾秒…';
    const r = await api('createMonth', { ym: ym, reqId: newReqId() });
    out.textContent = r.duplicate ? '這個請求已處理過。' : r.results.map((x) => x.name + '：' + (x.created ? '✔ 已建立' : '已存在，沒有重複建立')).join('\n');
    state.months = []; load();
  } catch (err) {
    const d = err.data && err.data.results ? '\n' + err.data.results.map((x) => x.name + '：' + (x.created ? '已建立' : x.existed ? '已存在' : '失敗（' + x.error + '）')).join('\n') : '';
    out.textContent = '沒有完成：' + (MK_ERRORS[err.code] || err.code || err.message) + d;
  } finally { btn.disabled = false; if (!mkArmed) btn.textContent = '建立下個月分頁'; }
};
$('settingsForm').onsubmit = () => {
  saveCfg({ url: $('cfgUrl').value.trim(), token: $('cfgToken').value.trim() });
  localStorage.setItem(DEVICE_KEY, $('cfgDevice').value.trim().slice(0, 20));
  state.months = []; state.ym = null;
  setTimeout(load, 0);
};
$('monthSelect').onchange = (e) => gotoMonth(e.target.value);
$('prevBtn').onclick = () => { const i = state.months.indexOf(state.ym); if (i < state.months.length - 1) gotoMonth(state.months[i + 1]); };
$('nextBtn').onclick = () => { const i = state.months.indexOf(state.ym); if (i > 0) gotoMonth(state.months[i - 1]); };
window.matchMedia('(min-width: 768px)').addEventListener('change', syncPaneVisibility);

if (DEMO) $('demoBanner').hidden = false;
loadPref();
renderAdd();
applyView(true);
updateQueueBar();
load().then(() => flushQueue());
if ('serviceWorker' in navigator && !DEMO && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

/* ============================================================
 * 示範資料（?demo=1）。全部是虛構數字，只用來檢查版面與流程。
 * 寫入只改瀏覽器記憶體，重新整理就恢復。
 * ============================================================ */
const demoStore = {};
const demoMonths = new Set(['202612', '202611', '202610']);
function demoMonthStore(ym) {
  if (demoStore[ym]) return demoStore[ym];
  const y = Number(ym.slice(0, 4)), m = Number(ym.slice(4));
  const dim = new Date(y, m, 0).getDate();
  let seed = Number(ym) % 997;
  const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  const pays = ['現金', '悠遊卡', '大戶', 'GOGO', '兆豐'];
  const days = [];
  for (let d = 1; d <= dim; d++) {
    const entries = [];
    if (rnd() > 0.25 && d <= 16) {
      [['午餐', 90, 160], ['晚餐', 80, 200], ['飲料', 40, 80], ['零食', 50, 110]].forEach(([c, lo, hi]) => {
        if (rnd() > (c === '午餐' || c === '晚餐' ? 0.15 : 0.7)) {
          entries.push({ category: c, amount: Math.round(lo + rnd() * (hi - lo)), pay: pays[Math.floor(rnd() * pays.length)] });
        }
      });
    }
    days.push({ date: ym.slice(0, 4) + '-' + ym.slice(4) + '-' + String(d).padStart(2, '0'), row: 5 + d, entries });
  }
  return (demoStore[ym] = { days });
}
function demoDays(ym) {
  return demoMonthStore(ym).days.map((d) => {
    const total = d.entries.reduce((a, e) => a + (e.amount || 0), 0);
    return Object.assign({}, d, { total, sheetTotal: total, totalMismatch: d.date.endsWith('-07') && total > 0 });
  });
}
const demoSeen = new Set();
const demoBudget = {};
const demoFlowStore = {};
function demoApi(action, params) {
  const budgets = [['午餐', 3000], ['晚餐', 3000], ['零食', 200], ['飲料', 500], ['食材', 300], ['水果', 500], ['慶祝', 0], ['衣服', 0], ['車錢', 0], ['其他', 1000]];
  return new Promise((resolve0, reject) => setTimeout(() => {
    let resolve = resolve0;
    const fail = (code, data) => { const e = new Error(code); e.code = code; e.data = Object.assign({ ok: false, error: code }, data || {}); reject(e); };
    if (window.__demoOffline) return fail('network');      // 測試用：在主控台設 window.__demoOffline = true 模擬斷網
    if (params.reqId) {
      if (demoSeen.has(params.reqId)) return resolve({ ok: true, duplicate: true });
      const orig = resolve;
      resolve = (v) => { if (v && v.ok) demoSeen.add(params.reqId); orig(v); };
    }
    if (action === 'flowMonth' || action === 'setFlow' || action === 'deleteFlow') {
      const ymv = action === 'flowMonth' ? params.ym : params.date.slice(0, 4) + params.date.slice(5, 7);
      if (!/^\d{6}$/.test(String(ymv)) || +ymv.slice(0, 4) < 2020 || +ymv.slice(0, 4) > 2027) return fail('sheet_not_found');
      if (!demoFlowStore[ymv]) {
        const y = +ymv.slice(0, 4), m = +ymv.slice(4), dim = new Date(y, m, 0).getDate();
        const pad = (n) => String(n).padStart(2, '0');
        const days = []; for (let d = 1; d <= dim; d++) days.push({ row: 5 + d, date: ymv.slice(0, 4) + '-' + pad(m) + '-' + pad(d) });
        const E = (d, col, side, amount, extra) => Object.assign({ row: 5 + d, date: ymv.slice(0, 4) + '-' + pad(m) + '-' + pad(d), col: col, side: side, amount: amount, formula: null, locked: false }, extra || {});
        demoFlowStore[ymv] = {
          ym: ymv, days: days, skipped: ['信用卡 /投資'],
          accounts: [
            { col: 2, name: '大戶(悠遊卡)', opening: 12000, plan: 3000, planIn: 3000 }, { col: 4, name: '元大銀行', opening: 50000, plan: 8000, planIn: 8000 },
            { col: 6, name: '兆豐銀行', opening: 30000, plan: 0, planIn: 0 }, { col: 8, name: 'NewNew Bank', opening: 0, plan: null, planIn: null },
            { col: 15, name: 'Line', opening: 5000, plan: null, planIn: null }, { col: 17, name: 'MegaLite', opening: 0, plan: null, planIn: null }
          ],
          entries: [E(1, 2, 'in', 5000), E(3, 2, 'out', 120), E(5, 4, 'out', 3500), E(8, 4, 'in', 40000), E(12, 2, 'out', 450, { formula: '=300+150' }), E(14, 6, 'out', 999, { locked: true }), E(20, 2, 'out', 85), E(20, 2, 'in', 200), E(9, 15, 'in', 1000)]
        };
      }
      const S = demoFlowStore[ymv];
      const summarize = (a) => {
        const sub = (side) => Math.round(S.entries.filter((e) => e.col === a.col && e.side === side).reduce((s, e) => s + (e.amount || 0), 0) * 100) / 100;
        const si = sub('in'), so = sub('out');
        const check = a.col === 6 ? -120 : (a.col === 8 ? null : 'OK');
        return { plan: a.plan, planIn: a.planIn, opening: a.opening, subIn: si, subOut: so, balance: a.opening + si - so, check: check };
      };
      const toOut = (a) => Object.assign({ col: a.col, name: a.name }, summarize(a));
      if (action === 'flowMonth') return resolve({ ok: true, ym: ymv, accounts: S.accounts.map(toOut), skipped: S.skipped.slice(), days: S.days.slice(), entries: JSON.parse(JSON.stringify(S.entries)), openingDate: null });
      const acc = S.accounts.find((a) => a.col === params.col);
      if (!acc || acc.name !== params.name) return fail('layout_mismatch');
      const day = S.days.find((x) => x.date === params.date);
      if (!day) return fail('date_not_found');
      const idx = S.entries.findIndex((e) => e.date === params.date && e.col === params.col && e.side === params.side);
      const cur = idx >= 0 ? S.entries[idx] : null;
      if (cur && cur.locked) return fail('cell_is_formula');
      if (action === 'deleteFlow') {
        if (!cur) return fail('nothing_to_delete');
        if (cur.amount !== params.expect) return fail('stale', { existing: { amount: cur.amount, formula: cur.formula } });
        S.entries.splice(idx, 1);
        return resolve({ ok: true, check: 'ok', deleted: { date: params.date, name: acc.name, side: params.side, amount: cur.amount, formula: cur.formula }, account: toOut(acc) });
      }
      const mode = params.mode || 'add';
      if (cur && mode === 'add') return fail('cell_not_empty', { existing: { amount: cur.amount, formula: cur.formula }, canAccumulate: true });
      if (mode !== 'add' && (!cur || cur.amount !== params.expect)) return fail('stale', { existing: cur ? { amount: cur.amount, formula: cur.formula } : null });
      let amount = params.amount, formula = null;
      if (mode === 'accumulate') { amount = Math.round((cur.amount + params.amount) * 100) / 100; formula = '=' + (cur.formula ? cur.formula.slice(1) : cur.amount) + '+' + params.amount; }
      const rep = cur ? { amount: cur.amount, formula: cur.formula } : null;
      const ent = { row: day.row, date: params.date, col: params.col, side: params.side, amount: amount, formula: formula, locked: false };
      if (idx >= 0) S.entries[idx] = ent; else S.entries.push(ent);
      return resolve({ ok: true, mode: cur ? mode : 'add', check: 'ok', written: { date: params.date, name: acc.name, side: params.side, amount: amount, formula: formula, row: day.row, col: params.col }, replaced: rep, account: toOut(acc) });
    }
    if (action === 'budgetYear') {
      const y = params.year;
      if (y < 2020 || y > 2027) return fail('year_not_found');
      const writable = y >= 2026;
      const mk = (base) => Array.from({ length: 12 }, (_, k) => base + k * 10);
      const st = ['轉帳', '轉帳', '對帳', '轉帳', '轉帳', '轉帳', '轉帳', '轉帳', '轉帳', '轉帳', '轉帳', '未'];
      demoBudget[y] = demoBudget[y] || {
        ok: true, year: y, kind: writable ? 'reconcile' : 'spent', writable,
        income: { salary: mk(45000), other: [100, null, 500, null, null, null, null, null, null, null, null, null], total: mk(45100) },
        accounts: [
          { row: 180, name: '元大', card: '如來卡', use: '一般', note: '弘法護持金', subtotal: false, plan: mk(2000), v2: writable ? st.slice() : mk(1900), status: writable ? st.slice() : Array(12).fill(null) },
          { row: 181, name: '兆豐', card: '兆豐卡', use: '網購', note: '所有網購', subtotal: false, plan: mk(3000), v2: writable ? st.slice() : mk(2900), status: writable ? st.slice() : Array(12).fill(null) },
          { row: 182, name: '總卡費', card: '', use: '', note: '', subtotal: true, plan: mk(5000), v2: Array(12).fill(null), status: Array(12).fill(null) },
          { row: 183, name: '國泰', card: '簽帳卡', use: '轉帳', note: '房租', subtotal: false, plan: mk(5500), v2: Array(12).fill(null), status: Array(12).fill(null) }
        ],
        totals: { plan: mk(10500), balance: mk(34600), balanceAfter: null, allBalance: mk(20000) }
      };
      return resolve(JSON.parse(JSON.stringify(demoBudget[y])));
    }
    if (action === 'setReconcile' || action === 'setIncome') {
      const d = demoBudget[params.year];
      if (!d || !d.writable) return fail('readonly_year');
      const i = params.month - 1;
      if (action === 'setReconcile') {
        const a = d.accounts.find((x) => x.row === params.row);
        if (!a || a.status[i] == null) return fail('cell_not_status');
        if (a.status[i] !== params.expect) return fail('stale', { existing: a.status[i] });
        a.status[i] = params.status; a.v2[i] = params.status;
      } else {
        const arr = d.income[params.kind];
        if ((arr[i] == null ? null : arr[i]) !== params.expect) return fail('stale', { existing: arr[i] });
        arr[i] = params.amount;
      }
      return resolve({ ok: true });
    }
    if (action === 'trend') {
      const out = [];
      let y = Number(params.ym.slice(0, 4)), m = Number(params.ym.slice(4));
      for (let k = 0; k < 6; k++) {
        const key = String(y) + String(m).padStart(2, '0');
        const st = demoMonthStore(key);
        const cats = ['午餐', '晚餐', '零食', '飲料', '食材', '水果', '慶祝', '衣服', '車錢', '其他'].map((n) => ({ name: n, spent: st.days.reduce((a, d) => a + d.entries.filter((e) => e.category === n).reduce((b, e) => b + (e.amount || 0), 0), 0) }));
        out.unshift({ ym: key, spent: cats.reduce((a, c) => a + c.spent, 0), budget: 9000, categories: cats });
        m--; if (m === 0) { m = 12; y--; }
      }
      return resolve({ ok: true, ym: params.ym, months: out });
    }
    if (action === 'others') {
      const D = (d) => d;
      return resolve({ ok: true, items: [
        { key: 'gold', sheet: '黃金屋', blocks: [{ row: 1, name: '示範銀行A', labels: { '現價': 2600.5, '獲利': 1200, '獲利率': 0.08 }, targetGrams: 10, grams: 5, paid: 13000, gapGrams: 5, avgPerGram: 2600, tradeCount: 2, recent: [{ date: D('2025-06-01'), kind: '買進', price: 2550, grams: 2, paid: 5100 }, { date: D('2024-03-01'), kind: '買進', price: 2633, grams: 3, paid: 7900 }] }] },
        { key: 'pension', sheet: '勞退自提', cumulative: 120000, pending: 0, years: [{ year: 2026, total: 18000, count: 12, months: [{ date: '2026-01-05', amount: 1500 }, { date: '2026-02-05', amount: 1500 }] }, { year: 2025, total: 18000, count: 12, months: [{ date: '2025-12-05', amount: 1500 }] }] },
        { key: 'ou', sheet: 'OU和郵局的帳', total: { row: 80, total: 500000, note: '(示範總額)', bank: 500000, match: true }, sections: [{ name: '示範段落一', row: 41, subtotal: 300000, count: 12, blankRows: 2, recent: [{ date: '2026-11-01', income: 20000, expense: null, item: '示範收入', source: '示範', note: '' }, { date: '2026-10-01', income: null, expense: 5000, item: '示範支出', source: '', note: '備註' }] }, { name: '示範段落二', row: 48, subtotal: 200000, count: 6, blankRows: 0, recent: [] }] },
        { key: 'special', sheet: '特殊事項紀錄', sections: [{ name: '已完成', row: 2, items: [{ name: '示範事項', amount: 1000, note: '完成', wait: '' }] }, { name: '正在進行', row: 20, items: [{ name: '示範課程', amount: 5000, note: '進行中', wait: '待安排' }] }, { name: '待安排存款', row: 40, items: [] }] },
        { key: 'reno', sheet: '裝潢項目初估', groups: [{ name: '工程', isTotal: false, price: 80000, confirmed: 30000, items: [{ name: '全室地板', price: 50000, need: 5, checked: true, note: '確認三間房' }, { name: '油漆', price: 30000, need: 3, checked: false, note: '' }] }, { name: '全部', isTotal: true, price: 80000, confirmed: 30000, items: [] }] }] });
    }
    if (action === 'overview') {
      const P = (label, value) => ({ label: label, value: value });
      return resolve({ ok: true, ym: params.ym, pairs: [P('存款總額', 1200000), P('實際存款', 900000), P('投資基金', 100000), P('存股成本', 200000), P('借入股市', 50000), P('媽錢暫放', 30000), P('買房存款', 400000), P('示範其他', 100)], invest: { long: { count: 2, cost: 318980, value: 340770, noPrice: 1 }, short: { count: 2, cost: 165000, value: null }, parents: { count: 2, cost: 102000, value: 190000 } }, gold: { grams: 5, paid: 13000, value: 13002 }, pension: { total: 90000 } });
    }
    if (action === 'stocks') {
      const T = (date, kind, price, shares, settle) => ({ row: 0, date: date, kind: kind, price: price, shares: shares, amount: null, fee: null, settle: settle, pl: null });
      const L = (row, name, type, shares, price, pl, plx, div, xirr, avg, cost) => ({ sheet: '長期理財存股', key: 'long', row: row, endRow: row + 40, group: '', account: '元大', name: name, type: type, shares: shares, cost: cost, avgCost: avg, targetShares: 10000, gap: 10000 - shares, labels: { '現值': price, '含息損益': pl, '不含息損益': plx, '股息': div, '年化報酬率': xirr }, tradeCount: 12, kinds: { 買進: 9, 配息: 3 }, recent: [T('2026-12-10', '買進', 150.5, 100, 15065), T('2026-11-20', '配息', 1.2, null, -120), T('2026-11-10', '買進', 148, 100, 14815)] });
      const S = (row, grp, name, shares, cost, profit, key) => ({ sheet: key === 'parents' ? '爸媽股票' : '短期投資', key: key || 'short', row: row, endRow: row + 8, group: grp, account: key === 'parents' ? '永豐大戶(爸)' : '兆豐', name: name, type: '台股', shares: shares, cost: cost, profit: profit, labels: key === 'parents' ? { '現值': 50, '價值': 50 * shares, '損益': 0.052 } : {}, tradeCount: 4, kinds: { 買進: 2, 賣出: 2 }, recent: [T('2026-10-05', '賣出', 80, 500, -39900), T('2026-09-01', '買進', 75, 500, 37600)] });
      return resolve({ ok: true, sheets: [
        { key: 'long', sheet: '長期理財存股', blocks: [L(7, '0050 示範ETF', '定期定額ETF', 1500, 152.3, 21000, 12500, 8500, 0.082, 138.2, 207300), L(56, '0056 示範高股息', '定期定額ETF', 3200, 35.1, -1200, -5200, 4000, 0.031, 34.9, 111680), L(300, '9999 已出清示範', '台股', 0, null, null, null, null, null, null, 0)] },
        { key: 'short', sheet: '短期投資', blocks: [S(2, '長期', '2330 示範晶圓', 200, 120000, null), S(15, '短期', '1234 示範短線', 0, 0, 3200), S(29, '短期', '5678 示範電子', 1000, 45000, -800)] },
        { key: 'parents', sheet: '爸媽股票', blocks: [S(2, '長期', '1111 示範紙業', 3000, 90000, 5400, 'parents'), S(10, '短期', '2222 示範基金', 800, 12000, 300, 'parents')] }] });
    }
    if (action === 'createMonth') {
      if (!/^\d{6}$/.test(String(params.ym))) return fail('bad_ym');
      const ex = demoMonths.has(params.ym);
      demoMonths.add(params.ym);
      return resolve({ ok: true, ym: params.ym, created: ex ? [] : ['收支' + params.ym, '帳戶金流' + params.ym], results: ['收支', '帳戶金流'].map((k) => ex ? { name: k + params.ym, existed: true } : { name: k + params.ym, created: true }) });
    }
    if (action === 'auditLog') return resolve({ ok: true, enabled: true, rows: [{ time: '2026-12-17 10:00:00', action: '新增', date: '2026-12-16', category: '午餐', before: '', after: '$116（GOGO）', device: '電腦' }] });
    if (action === 'months') return resolve({ ok: true, months: [...demoMonths].sort().reverse() });
    if (action === 'addExpense') {
      const store = demoMonthStore(params.date.slice(0, 4) + params.date.slice(5, 7));
      const day = store.days.find((d) => d.date === params.date);
      if (!day) return fail('date_not_found');
      const na = noAmountPay(params.pay);
      if (params.mode === 'accumulate') {
        const c0 = day.entries.find((e) => e.category === params.category);
        if (!c0 || c0.amount == null) return fail('cannot_accumulate');
        if (c0.pay !== params.pay) return fail('pay_mismatch');
        c0.formula = (c0.formula || '=' + c0.amount) + '+' + params.amount; c0.amount = Math.round((c0.amount + params.amount) * 100) / 100;
        return resolve({ ok: true, written: { amount: c0.amount, formula: c0.formula } });
      }
      if (na) {
        if (params.amount != null) return fail('amount_not_allowed');
        if (!NO_AMOUNT_CATS.includes(params.category)) return fail('bad_category_for_pay');
      } else if (!(params.amount > 0)) return fail('bad_amount');
      const amt = na ? null : params.amount;
      if (params.note) day.note = day.note ? (day.note.split('；').includes(params.note) ? day.note : day.note + '；' + params.note) : params.note;
      const cur = day.entries.find((e) => e.category === params.category);
      if (cur && !params.mode) return fail('cell_not_empty', { canAccumulate: !na && cur.amount != null && cur.pay === params.pay, existing: { category: cur.category, amount: cur.amount, pay: cur.pay, formula: cur.formula || null } });
      const replaced = cur ? { amount: cur.amount, pay: cur.pay } : null;
      if (cur) { cur.amount = amt; cur.pay = params.pay; } else day.entries.push({ category: params.category, amount: amt, pay: params.pay });
      return resolve({ ok: true, replaced });
    }
    if (action === 'updateExpense' || action === 'deleteExpense') {
      const store = demoMonthStore(params.date.slice(0, 4) + params.date.slice(5, 7));
      const day = store.days.find((d) => d.date === params.date);
      if (!day) return fail('date_not_found');
      const cur = day.entries.find((e) => e.category === params.category);
      if (!cur) return fail(action === 'updateExpense' ? 'nothing_to_update' : 'nothing_to_delete');
      if (!params.expect || cur.amount !== (params.expect.amount === undefined ? null : params.expect.amount) || cur.pay !== params.expect.pay) return fail('stale', { existing: cur });
      if (action === 'deleteExpense') { day.entries.splice(day.entries.indexOf(cur), 1); return resolve({ ok: true, deleted: cur }); }
      const na = noAmountPay(params.pay);
      cur.amount = na ? null : params.amount; cur.pay = params.pay; cur.formula = null;
      return resolve({ ok: true });
    }
    if (action === 'addNote') {
      const store = demoMonthStore(params.date.slice(0, 4) + params.date.slice(5, 7));
      const day = store.days.find((d) => d.date === params.date);
      if (!day) return fail('date_not_found');
      if (!params.note) return fail('note_required');
      const had = day.note && day.note.split('；').includes(params.note);
      if (!had) day.note = day.note ? day.note + '；' + params.note : params.note;
      return resolve({ ok: true, written: { date: params.date, note: had ? null : day.note } });
    }
    if (action === 'verify') return resolve({ ok: true, ym: params.ym, clean: true, categoryDiffs: [], payTotalDiffs: [], rowTotalMismatches: [] });
    const ym = params.ym || '202612';
    const days = demoDays(ym);
    if (action === 'month') return resolve({ ok: true, ym, days });
    const spent = {};
    budgets.forEach(([n]) => (spent[n] = 0));
    days.forEach((d) => d.entries.forEach((e) => { spent[e.category] += (e.amount || 0); }));
    const categories = budgets.map(([name, budget]) => ({ name, budget, spent: spent[name], remaining: budget - spent[name], usedRate: budget ? spent[name] / budget : 0 }));
    const tb = categories.reduce((a, c) => a + c.budget, 0), ts = categories.reduce((a, c) => a + c.spent, 0);
    resolve({
      ok: true, ym,
      total: { budget: tb, spent: ts, remaining: tb - ts, usedRate: ts / tb },
      categories,
      byType: { cash: Math.round(ts * 0.4), card: Math.round(ts * 0.5), easycard: Math.round(ts * 0.1) },
      payTotals: [['元大', 0.1], ['GOGO', 0.25], ['大戶', 0.2], ['兆豐', 0.1], ['iLeo', 0.05]].map(([name, f]) => ({ name, amount: Math.round(ts * f) }))
    });
  }, 200));
}
