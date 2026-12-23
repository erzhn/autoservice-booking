import { api, day, h, money } from './common.js';

const PERIODS = { 7: 'Неделя', 30: '30 дней', 91: '13 недель' };
const SOURCE = { site: 'Сайт', telegram: 'Telegram', admin: 'По телефону' };
const WEEKDAY = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const percent = (v) => `${Math.round(v * 100)}%`;
const short = (date) => day(date, { day: 'numeric', month: 'short' });
let period = 30;

/** Круглая верхняя граница оси. */
function ceiling(max) {
  if (max <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 4, 5, 6, 8, 10].map((n) => n * power).find((n) => n >= max);
}

const empty = () => h('p', { className: 'hint' }, 'За этот период данных нет.');

/** Колонки с подсказкой. items: { label, axis, value, partial }. partial: период ещё идёт. */
function columns(items, { max, format, every = 1 }) {
  const tip = h('div', { className: 'tip', hidden: true });
  const peak = Math.max(...items.map((i) => i.value ?? 0));
  if (peak <= 0) return empty();
  const top = items.findIndex((i) => i.value === peak);
  const plot = h('div', { className: 'plot' },
    [1, 0.5, 0].map((part) => h('span', { className: 'grid', style: `bottom:${part * 100}%` }, h('small', {}, format(max * part)))),
    h('div', { className: 'cols' }, items.map((item, i) =>
      h('div', {
        className: 'col',
        onpointerenter: (event) => {
          const col = event.currentTarget;
          tip.replaceChildren(h('b', {}, item.value === null ? 'Выходной' : format(item.value)), h('span', {}, item.label));
          tip.hidden = false;
          const middle = col.offsetLeft + col.offsetWidth / 2;
          const half = tip.offsetWidth / 2;
          tip.style.left = `${Math.max(half, Math.min(col.parentElement.offsetWidth - half, middle))}px`;
        },
        onpointerleave: () => { tip.hidden = true; },
      },
      h('i', { className: item.partial ? 'partial' : '', style: `height:${((item.value ?? 0) / max) * 100}%` },
        i === top && h('b', { className: i < 2 ? 'start' : i > items.length - 3 ? 'end' : '' }, format(item.value))),
      i % every === 0 && h('small', {}, item.axis))), tip));
  return plot;
}

const table = (head, rows) => h('details', {},
  h('summary', {}, 'Показать таблицей'),
  h('div', { className: 'scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, head.map((t) => h('th', {}, t)))),
    h('tbody', {}, rows.map((row) => h('tr', {}, row.map((t) => h('td', {}, t))))))));

/** Горизонтальные полосы: значение подписано у каждой. */
function bars(items) {
  const max = Math.max(1, ...items.map((i) => i.value));
  if (!items.length) return empty();
  return h('ul', { className: 'bars' }, items.map((item) => h('li', {},
    h('span', {}, item.name), h('span', { className: 'track' }, h('i', { style: `width:${(item.value / max) * 100}%` })),
    h('span', { className: 'value' }, item.text))));
}

/** 13 недель показываем по неделям: 91 колонку не прочитать. */
function revenueItems(daily) {
  if (daily.length <= 31) {
    return daily.map((d, i) => ({ label: day(d.date), axis: short(d.date), value: d.revenue, partial: i === daily.length - 1 }));
  }
  return Array.from({ length: daily.length / 7 }, (_, i) => {
    const week = daily.slice(i * 7, i * 7 + 7);
    return {
      label: `${short(week[0].date)} – ${short(week[6].date)}`, axis: short(week[0].date),
      value: week.reduce((sum, d) => sum + d.revenue, 0), partial: i === daily.length / 7 - 1,
    };
  });
}

export async function render(box, { info, fail }) {
  const cash = (v) => money(Math.round(v), info.currency);
  const body = h('div', { className: 'stats' });
  let request = 0;

  async function show() {
    const id = ++request;
    const data = await api(`/api/admin/stats?days=${period}`);
    if (id !== request) return;
    const { current: now, previous: was } = data;
    const tile = (label, format, key) => h('div', { className: 'card' },
      h('span', {}, label), h('b', {}, format(now[key])), h('small', {}, `было ${format(was[key])}`));
    const items = revenueItems(data.daily);
    const card = (title, className, ...content) => h('section', { className: `card ${className}` }, h('h2', {}, title), ...content);
    body.replaceChildren(
      h('div', { className: 'tiles' },
        tile('Выручка', cash, 'revenue'), tile('Выполнено работ', String, 'done'), tile('Средний чек', cash, 'average'),
        tile('Загрузка боксов', percent, 'load'), tile('Не приехали', percent, 'noShow')),
      card(items.length === data.daily.length ? 'Выручка по дням' : 'Выручка по неделям', 'full',
        items.some((i) => i.value > 0) && h('p', { className: 'hint' }, 'Светлый столбец: период ещё не закончился'),
        columns(items, { max: ceiling(Math.max(...items.map((i) => i.value))), format: cash, every: Math.ceil(items.length / 7) }),
        table(['Период', 'Выручка'], items.map((i) => [i.label, cash(i.value)]))),
      card('Что приносит деньги', '', bars(data.services.map((s) => ({ name: s.name, value: s.revenue, text: cash(s.revenue) })))),
      card('Сколько работ сделано', '', bars([...data.services].sort((a, b) => b.count - a.count).map((s) => ({ name: s.name, value: s.count, text: String(s.count) })))),
      card('Загрузка по дням недели', '',
        columns(data.weekdays.map((d) => ({ label: WEEKDAY[d.weekday], axis: WEEKDAY[d.weekday], value: d.open ? d.load : null })), { max: 1, format: percent }),
        table(['День', 'Загрузка'], data.weekdays.map((d) => [WEEKDAY[d.weekday], d.open ? percent(d.load) : 'Выходной']))),
      card('Откуда записываются', '', bars(data.sources.map((s) => ({ name: SOURCE[s.name], value: s.count, text: String(s.count) })))));
  }

  const buttons = Object.entries(PERIODS).map(([days, label]) => h('button', {
    'aria-pressed': String(Number(days) === period),
    onclick: async (event) => {
      period = Number(days);
      for (const b of buttons) b.setAttribute('aria-pressed', String(b === event.currentTarget));
      try { await show(); } catch (error) { fail(error, body); }
    },
  }, label));
  await show();
  box.replaceChildren(h('div', { className: 'toolbar' }, h('h1', {}, 'Аналитика'), h('div', { className: 'segmented' }, buttons)), body);
}
