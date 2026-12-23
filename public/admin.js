import * as clients from './clients.js';
import * as settings from './settings.js';
import * as stats from './stats.js';
import { $, api, day, duration, h, money, setAccent, time } from './common.js';

const VIEWS = { stats, clients, settings };
const SCALE = 1.7; // пикселей в минуте
const STATUS = { booked: 'Ждём', done: 'Выполнено', no_show: 'Не приехал', cancelled: 'Отменена' };
const SOURCE = { site: 'Сайт', telegram: 'Telegram', admin: 'По телефону' };
let info;
let current = null;
let loadId = 0;

const shift = (date, days) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

let view = null;

/** Открывает раздел из адреса: #stats, #clients/001234567 и так далее. */
async function route() {
  const [name, param] = location.hash.slice(1).split('/');
  const next = VIEWS[name] ? name : 'schedule';
  if (view === 'settings' && next !== 'settings' && settings.unsaved() && !confirm('Уйти без сохранения? Изменения пропадут.')) {
    history.replaceState(null, '', '#settings');
    return;
  }
  view = next;
  scrollTo(0, 0);
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === `#${next}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const other = $('view-other');
  $('view-schedule').hidden = next !== 'schedule';
  other.hidden = next === 'schedule';
  if (next === 'schedule') {
    await load();
    if (current) showPanel();
    return;
  }
  // Каждый раздел рисует в свой контейнер: поздний ответ не испортит другой раздел.
  const box = h('div');
  other.replaceChildren(box);
  try {
    await VIEWS[next].render(box, { info, param, refresh, fail });
    showPanel();
  } catch (error) { fail(error, box); }
}

function showPanel() {
  if (view === null) return;
  $('login').hidden = true;
  $('panel').hidden = false;
}

function fail(error, box) {
  if (error.status === 401) return showLogin();
  showPanel();
  box.replaceChildren(h('p', { className: 'error', role: 'alert' }, error.message));
}

/** После сохранения настроек. */
async function refresh() {
  info = await api('/api/info');
  setAccent(info.accent);
  $('shop-name').textContent = info.name;
}

function showLogin() {
  current = null;
  view = null;
  $('view-other').replaceChildren();
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  $('panel').hidden = true;
  $('login').hidden = false;
  $('demo-hint').hidden = !info.demo;
}

async function load(date = current?.date) {
  const request = ++loadId;
  try {
    const data = await api(`/api/admin/day${date ? `?date=${date}` : ''}`);
    if (request !== loadId) return;
    current = data;
    $('board-error').textContent = '';
    render();
  } catch (error) {
    if (error.status === 401) showLogin();
    else $('board-error').textContent = error.message;
  }
}

function render() {
  const { date, now, bookings } = current;
  $('date-title').textContent = day(date);
  $('today').disabled = date === now.date;
  const active = bookings.filter((b) => b.status !== 'cancelled');
  const sum = (list) => money(list.reduce((s, b) => s + b.price, 0), info.currency);
  const cancelled = bookings.length - active.length;
  $('summary').replaceChildren(
    h('span', {}, 'Записей ', h('b', {}, String(active.length))),
    h('span', {}, 'Выполнено на ', h('b', {}, sum(active.filter((b) => b.status === 'done')))),
    h('span', {}, 'Ещё ожидается ', h('b', {}, sum(active.filter((b) => b.status === 'booked')))),
    cancelled ? h('span', {}, 'Отменено ', h('b', {}, String(cancelled))) : '');

  // График могли сократить уже после записи: такие машины всё равно показываем.
  const hours = (current.hours || active.length) && {
    open: Math.min(current.hours?.open ?? 1440, ...active.map((b) => Math.floor(b.start_min / 60) * 60)),
    close: Math.max(current.hours?.close ?? 0, ...active.map((b) => b.end_min)),
  };
  const bays = Math.max(current.bays, ...active.map((b) => b.bay));
  if (!hours) return $('schedule-grid').replaceChildren(h('p', { className: 'hint' }, 'Выходной. Записи на этот день закрыты.'));
  const top = (m) => `${(m - hours.open) * SCALE}px`;
  const height = `${(hours.close - hours.open) * SCALE}px`;
  const marks = [];
  for (let t = hours.open; t < hours.close; t += 60) marks.push(h('span', { style: `top:${top(t)}` }, time(t)));

  const column = (bay) => h('section', { 'aria-label': `Бокс ${bay}` },
    h('h2', {}, `Бокс ${bay}`),
    h('div', { className: 'lane', style: `height:${height};--hour:${60 * SCALE}px` },
      date === now.date && now.minutes >= hours.open && now.minutes <= hours.close
        && h('i', { className: 'now', style: `top:${top(now.minutes)}` }),
      active.filter((b) => b.bay === bay).map((b) =>
        h('button', {
          className: `job ${b.status}`,
          style: `top:${top(b.start_min)};height:${(b.end_min - b.start_min) * SCALE - 3}px`,
          onclick: () => showDetails(b),
        }, h('b', {}, `${time(b.start_min)} ${b.car}`), h('small', {}, b.service_title),
          b.status !== 'booked' && b.end_min - b.start_min > 30 && h('small', {}, STATUS[b.status])))));

  $('schedule-grid').replaceChildren(h('div', { className: 'schedule' },
    h('div', { className: 'marks', style: `height:${height}` }, marks),
    Array.from({ length: bays }, (_, i) => column(i + 1))));
}

function showDetails(b) {
  const dialog = $('details');
  const error = h('p', { className: 'error', role: 'alert' });
  const set = (status, label, className = '') => h('button', { className, onclick: async () => {
    if (status === 'cancelled' && !confirm('Отменить запись? Вернуть её будет нельзя.')) return;
    try {
      await api(`/api/admin/bookings/${b.id}`, { method: 'PATCH', body: { status } });
      dialog.close();
      load();
    } catch (e) { error.textContent = e.message; }
  } }, label);
  const line = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, value));
  dialog.replaceChildren(
    h('h2', {}, b.car),
    h('dl', {},
      line('Работа', b.service_title), line('Время', `${time(b.start_min)}–${time(b.end_min)}, бокс ${b.bay}`),
      line('Клиент', h('a', { href: `#clients/${b.phone.slice(-9)}`, onclick: () => dialog.close() }, b.name)), line('Телефон', h('a', { href: `tel:${b.phone}` }, b.phone)),
      line('Цена', money(b.price, info.currency)), line('Откуда', SOURCE[b.source]), line('Статус', STATUS[b.status])),
    error,
    h('div', { className: 'actions' },
      b.status === 'booked'
        ? [set('done', 'Выполнено', 'primary'), set('no_show', 'Не приехал'), set('cancelled', 'Отменить запись', 'danger')]
        : set('booked', 'Вернуть в ожидание'),
      h('button', { onclick: () => dialog.close() }, 'Закрыть')));
  dialog.showModal();
}

const addForm = $('add-form');
const addError = addForm.querySelector('.error');
let addId = 0;

async function loadAddSlots() {
  const request = ++addId;
  addForm.start.replaceChildren();
  try {
    const slots = await api(`/api/slots?service=${addForm.serviceId.value}&date=${addForm.date.value}`);
    if (request !== addId) return;
    addForm.start.replaceChildren(...(slots.length
      ? slots.map((t) => h('option', { value: t }, time(t)))
      : [h('option', { value: '' }, 'Всё занято')]));
  } catch (e) { addError.textContent = e.message; }
}

$('add').addEventListener('click', async () => {
  addForm.reset();
  addError.textContent = '';
  try { info = await api('/api/info'); } catch { /* оставляем прежний список дней */ }
  addForm.serviceId.replaceChildren(...info.services.map((s) => h('option', { value: s.id }, `${s.title}, ${duration(s.minutes)}`)));
  const days = info.days.filter((d) => d.open);
  addForm.date.replaceChildren(...days.map((d) =>
    h('option', { value: d.date, selected: d.date === current.date }, day(d.date, { weekday: 'short', day: 'numeric', month: 'short' }))));
  $('add-dialog').showModal();
  loadAddSlots();
});
addForm.serviceId.addEventListener('change', loadAddSlots);
addForm.date.addEventListener('change', loadAddSlots);
addForm.querySelector('[data-close]').addEventListener('click', () => $('add-dialog').close());
addForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  addError.textContent = '';
  const body = Object.fromEntries(new FormData(addForm));
  try {
    await api('/api/admin/bookings', { method: 'POST', body: { ...body, start: Number(body.start) } });
    $('add-dialog').close();
    load(body.date);
  } catch (e) {
    addError.textContent = e.message;
    if (e.status === 409) loadAddSlots();
  }
});

$('prev').addEventListener('click', () => load(shift(current.date, -1)));
$('next').addEventListener('click', () => load(shift(current.date, 1)));
$('today').addEventListener('click', () => load(current.now.date));
$('logout').addEventListener('click', async () => {
  try { await api('/api/admin/logout', { method: 'POST' }); showLogin(); }
  catch (e) { $('board-error').textContent = e.message; }
});
$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const error = form.querySelector('.error');
  error.textContent = '';
  try {
    await api('/api/admin/login', { method: 'POST', body: { password: form.password.value } });
    form.reset();
    route();
  } catch (e) { error.textContent = e.message; }
});

// Новые записи с сайта и из бота появляются сами.
setInterval(() => { if (view === 'schedule' && !document.hidden) load(); }, 15_000);

info = await api('/api/info');
setAccent(info.accent);
$('shop-name').textContent = info.name;
addEventListener('hashchange', route);
route();
