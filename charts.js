'use strict';
/* ============================================================
 * 圖表（手刻 SVG，不載入任何外部程式庫）。
 * 顏色用 CSS 變數＋固定色盤，淺色與深色模式都看得清楚。
 * 每個圖都有文字版（圖例、數字），不靠顏色單獨傳達資訊。
 * ============================================================ */

// 十個類別各自固定一色（午餐、晚餐、零食、飲料、食材、水果、慶祝、衣服、車錢、其他）
const CHART_COLORS = ['#2a9d8f', '#e9a23b', '#e76f51', '#6d8fd6', '#8ab17d', '#d66a9a', '#b07cc6', '#4fb0c6', '#a38b5c', '#7f8c9a'];
const NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs, ...kids) {
  const n = document.createElementNS(NS, tag);
  if (attrs) for (const k of Object.keys(attrs)) n.setAttribute(k, attrs[k]);
  for (const kid of kids) if (kid != null) n.append(kid);
  return n;
}
function svgTitle(text) { const t = document.createElementNS(NS, 'title'); t.textContent = text; return t; }
function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v))), f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
const axisNum = (v) => (v >= 1000 ? (Math.round(v / 100) / 10) + 'k' : String(Math.round(v)));
const pctText = (part, total) => (total > 0 ? Math.round((part / total) * 1000) / 10 + '%' : '0%');

/** 甜甜圈圖＋圖例。items: [{name, value, color}] */
function chartDonut(items, centerTop, centerSub) {
  const total = items.reduce((a, i) => a + i.value, 0);
  const r = 42, C = 2 * Math.PI * r;
  const svg = svgEl('svg', { viewBox: '0 0 120 120', role: 'img', 'aria-label': centerSub + ' ' + centerTop });
  svg.append(svgEl('circle', { cx: 60, cy: 60, r: r, fill: 'none', stroke: 'var(--bar)', 'stroke-width': 16 }));
  let acc = 0;
  items.forEach((i) => {
    const len = C * i.value / total, gap = items.length > 1 ? 0.8 : 0;
    const c = svgEl('circle', { cx: 60, cy: 60, r: r, fill: 'none', stroke: i.color, 'stroke-width': 16,
      'stroke-dasharray': Math.max(0, len - gap) + ' ' + (C - Math.max(0, len - gap)), 'stroke-dashoffset': -acc, transform: 'rotate(-90 60 60)' },
      svgTitle(i.name + ' $' + money(i.value) + '（' + pctText(i.value, total) + '）'));
    svg.append(c); acc += len;
  });
  const t1 = svgEl('text', { x: 60, y: 62, 'text-anchor': 'middle', 'font-size': 14, 'font-weight': 700, fill: 'var(--text)' }); t1.textContent = centerTop;
  const t2 = svgEl('text', { x: 60, y: 76, 'text-anchor': 'middle', 'font-size': 8, fill: 'var(--muted)' }); t2.textContent = centerSub;
  svg.append(t1, t2);
  const legend = el('ul', { class: 'legend' }, ...items.map((i) => el('li', null,
    el('i', { class: 'dot', style: 'background:' + i.color }),
    el('span', { class: 'ln', text: i.name }),
    el('span', { class: 'lv num', text: '$' + money(i.value) }),
    el('span', { class: 'lp num', text: pctText(i.value, total) }))));
  return el('div', { class: 'donut' }, el('div', { class: 'donut-svg' }, svg), legend);
}

/** 每日花費長條圖。days: [{date,total}] */
function chartDaily(days) {
  const W = 360, H = 176, L = 34, R = 6, T = 10, B = 22;
  const max = niceMax(Math.max(1, ...days.map((d) => d.total)));
  const plotH = H - T - B, bw = (W - L - R) / days.length;
  const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': '每日花費長條圖' });
  [0, 0.5, 1].forEach((f) => {
    const y = T + plotH * (1 - f);
    svg.append(svgEl('line', { x1: L, x2: W - R, y1: y, y2: y, stroke: 'var(--line)', 'stroke-width': 0.6 }));
    const t = svgEl('text', { x: L - 4, y: y + 3, 'text-anchor': 'end', 'font-size': 9, fill: 'var(--muted)' }); t.textContent = axisNum(max * f);
    svg.append(t);
  });
  days.forEach((d, i) => {
    const h = plotH * d.total / max, x = L + i * bw + 1;
    if (d.total > 0) {
      svg.append(svgEl('rect', { x: x, y: T + plotH - h, width: Math.max(1, bw - 2), height: Math.max(1.5, h), rx: 1.5, fill: 'var(--accent)' },
        svgTitle(mdw(d.date) + ' $' + money(d.total))));
    }
    const day = Number(d.date.slice(8));
    if (day === 1 || day % 5 === 0 || i === days.length - 1) {
      const t = svgEl('text', { x: x + (bw - 2) / 2, y: H - 7, 'text-anchor': 'middle', 'font-size': 9, fill: 'var(--muted)' }); t.textContent = String(day);
      svg.append(t);
    }
  });
  return el('div', { class: 'chart' }, svg);
}

/** 跨月堆疊長條圖。months: [{ym, spent, budget, categories:[{name,spent}]}]；虛線是該月預算。 */
function chartTrend(months, colorOf) {
  const W = 360, H = 200, L = 36, R = 6, T = 10, B = 24;
  const max = niceMax(Math.max(1, ...months.map((m) => Math.max(m.spent || 0, m.budget || 0))));
  const plotH = H - T - B, slot = (W - L - R) / months.length, bw = Math.min(34, slot * 0.6);
  const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': '近幾個月各類別花費' });
  [0, 0.5, 1].forEach((f) => {
    const y = T + plotH * (1 - f);
    svg.append(svgEl('line', { x1: L, x2: W - R, y1: y, y2: y, stroke: 'var(--line)', 'stroke-width': 0.6 }));
    const t = svgEl('text', { x: L - 4, y: y + 3, 'text-anchor': 'end', 'font-size': 9, fill: 'var(--muted)' }); t.textContent = axisNum(max * f);
    svg.append(t);
  });
  months.forEach((m, i) => {
    const x = L + i * slot + (slot - bw) / 2;
    let y = T + plotH;
    m.categories.filter((c) => c.spent > 0).forEach((c) => {
      const h = plotH * c.spent / max; y -= h;
      svg.append(svgEl('rect', { x: x, y: y, width: bw, height: Math.max(0.8, h), fill: colorOf(c.name) },
        svgTitle(fmtYm(m.ym) + ' ' + c.name + ' $' + money(c.spent))));
    });
    if (m.budget > 0) {
      const by = T + plotH * (1 - m.budget / max);
      svg.append(svgEl('line', { x1: x - 4, x2: x + bw + 4, y1: by, y2: by, stroke: 'var(--text)', 'stroke-width': 1.2, 'stroke-dasharray': '3 2' }, svgTitle('預算 $' + money(m.budget))));
    }
    const t = svgEl('text', { x: x + bw / 2, y: H - 9, 'text-anchor': 'middle', 'font-size': 9, fill: 'var(--muted)' }); t.textContent = Number(m.ym.slice(4)) + '月';
    const t2 = svgEl('text', { x: x + bw / 2, y: T + plotH - plotH * (m.spent || 0) / max - 3, 'text-anchor': 'middle', 'font-size': 8, fill: 'var(--text)' }); t2.textContent = axisNum(m.spent || 0);
    svg.append(t, t2);
  });
  return el('div', { class: 'chart' }, svg);
}

/** 橫向堆疊比例條＋圖例。items: [{name, value, color}] */
function chartShare(items) {
  const total = items.reduce((a, i) => a + i.value, 0);
  const bar = el('div', { class: 'sharebar', role: 'img', 'aria-label': '付款類型占比' });
  items.filter((i) => i.value > 0).forEach((i) => bar.append(el('i', { style: 'width:' + (i.value / total * 100) + '%;background:' + i.color, title: i.name + ' $' + money(i.value) })));
  const legend = el('ul', { class: 'legend' }, ...items.map((i) => el('li', null,
    el('i', { class: 'dot', style: 'background:' + i.color }),
    el('span', { class: 'ln', text: i.name }),
    el('span', { class: 'lv num', text: '$' + money(i.value) }),
    el('span', { class: 'lp num', text: pctText(i.value, total) }))));
  return el('div', null, total > 0 ? bar : null, legend);
}
