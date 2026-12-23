import * as clients from './clients.js';
import * as settings from './settings.js';
import * as stats from './stats.js';
import { $, api, day, duration, h, money, plural, setAccent, time } from './common.js';

const VIEWS = { stats, clients, settings };
const SCALE = 1.2; // пикселей в минуте
const STATUS = { booked: 'Ждём', done: 'Выполнено', no_show: 'Не приехал', cancelled: 'Отменена' };
const SOURCE = { site: 'Сайт', telegram: 'Telegram', admin: 'По телефону' };
let info;
let current = null;
let selectedId = null;
let selectedShown = '';
/** Есть ли место для карточки записи сбоку. На узком экране она открывается окном. */
const wide = matchMedia('(min-width: 1200px)');
let loadId = 0;

const shift = (date, days) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

let view = null;
let routeId = 0;

/** Можно ли уйти из раздела: несохранённые настройки жалко терять. */
const mayLeave = () => view !== 'settings' || !settings.unsaved() || confirm('Уйти без сохранения? Изменения пропадут.');

/** Открывает раздел из адреса: #stats, #clients/001234567 и так далее. */
async function route() {
  const [name, param] = location.hash.slice(1).split('/');
  const next = VIEWS[name] ? name : 'schedule';
  if (next !== 'settings' && !mayLeave()) {
    history.replaceState(null, '', '#settings');
    return;
  }
  const same = view === next;
  const id = ++routeId;
  view = next;
  if (!same || !wide.matches) scrollTo(0, 0);
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === `#${next}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const other = $('view-other');
  const show = () => {
    $('view-schedule').hidden = next !== 'schedule';
    other.hidden = next === 'schedule';
  };
  if (next === 'schedule') {
    show();
    await load();
    if (current) showPanel();
    return;
  }
  // Раздел сначала рисуется целиком и только потом заменяет прежний: страница не прыгает.
  const box = h('div');
  try {
    await VIEWS[next].render(box, { info, param, refresh, fail, book: openAdd });
  } catch (error) { fail(error, box); }
  if (id !== routeId || view !== next) return; // пока грузили, открыли другой раздел или вышли
  other.replaceChildren(box);
  show();
  showPanel();
  if (same) other.querySelector('tr [aria-current]')?.focus({ preventScroll: true });
}

function showPanel() {
  if (view === null) return;
  $('login').hidden = true;
  $('panel').hidden = false;
}

function fail(error, box) {
  if (error.status === 401) return showLogin();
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
  selectedId = null;
  selectedShown = '';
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
  const cancelled = bookings.length - active.length;
  const waiting = active.filter((b) => b.status === 'booked');
  const count = (status) => active.filter((b) => b.status === status).length;
  const total = active.filter((b) => b.status !== 'no_show').reduce((sum, b) => sum + b.price, 0);
  $('summary').replaceChildren(...[
    line('Ждём', plural(waiting.length, 'машину', 'машины', 'машин')),
    line('Выполнено', String(count('done'))), line('Не приехали', String(count('no_show'))),
    cancelled && line('Отменили', String(cancelled)),
    line('Ожидаемая выручка', money(total, info.currency))].filter(Boolean));
  if (!active.some((b) => b.id === selectedId)) {
    const next = date === now.date ? waiting.find((b) => b.end_min > now.minutes) : null;
    selectedId = (next ?? waiting[0] ?? active[0])?.id ?? null;
  }
  renderSelected(active);

  // График могли сократить уже после записи: такие машины всё равно показываем.
  const hours = (current.hours || active.length) && {
    open: Math.min(current.hours?.open ?? 1440, ...active.map((b) => Math.floor(b.start_min / 60) * 60)),
    close: Math.max(current.hours?.close ?? 0, ...active.map((b) => b.end_min)),
  };
  const bays = Math.max(current.bays, ...active.map((b) => b.bay));
  if (!hours) return $('schedule-grid').replaceChildren(h('p', { className: 'hint' }, 'Выходной. Записи на этот день закрыты.'));
  const top = (m) => `${(m - hours.open) * SCALE}px`;
  const height = `${(hours.close - hours.open) * SCALE}px`;
  const showNow = date === now.date && now.minutes >= hours.open && now.minutes <= hours.close;
  const marks = [];
  for (let t = hours.open; t <= hours.close; t += 60) {
    // Метку часа рядом с текущим временем прячем, чтобы цифры не слиплись.
    if (!showNow || Math.abs(t - now.minutes) > 14) marks.push(h('span', { style: `top:${top(t)}` }, time(t)));
  }
  if (showNow) marks.push(h('span', { className: 'now-label', style: `top:${top(now.minutes)}` }, time(now.minutes)));

  const job = (b, attrs = {}, place = '') => h('button', {
    className: `job ${b.status} ${b.end_min - b.start_min <= 30 && !place ? 'short' : ''}`,
    'aria-pressed': String(wide.matches && b.id === selectedId),
    'aria-label': `${time(b.start_min)}, ${b.car}, ${b.service_title}, бокс ${b.bay}, ${STATUS[b.status].toLowerCase()}`,
    'data-id': b.id, onclick: () => select(b), ...attrs,
  }, h('span', {}, h('i', {}, time(b.start_min)), h('b', {}, b.car)),
  h('small', {}, [b.service_title, place, !place && b.status !== 'booked' && STATUS[b.status].toLowerCase()].filter(Boolean).join(', ')));

  const column = (bay) => h('section', { 'aria-label': `Бокс ${bay}` },
    h('h2', {}, `Бокс ${bay}`),
    h('div', { className: 'lane', style: `height:${height};--hour:${60 * SCALE}px` },
      showNow && h('i', { className: 'now', style: `top:${top(now.minutes)}` }),
      active.filter((b) => b.bay === bay).map((b) =>
        job(b, { style: `top:${top(b.start_min)};height:${(b.end_min - b.start_min) * SCALE - 4}px` }))));

  // На телефоне вместо сетки показываем список: CSS оставляет видимым что-то одно.
  const group = (title, list) => list.length > 0 && [h('h2', {}, title), list.map((b) => job(b, {}, `бокс ${b.bay}`))];
  const focused = document.activeElement.closest('#schedule-grid .job');
  const place = focused?.closest('.agenda') ? '.agenda' : '.schedule';
  $('schedule-grid').replaceChildren(
    h('div', { className: 'schedule' },
      h('div', { className: 'marks', style: `height:${height}` }, marks),
      Array.from({ length: bays }, (_, i) => column(i + 1))),
    h('div', { className: 'agenda' },
      active.length ? '' : h('p', { className: 'hint' }, 'Записей на этот день пока нет.'),
      ...[group('Ждём', waiting), group('Завершены', active.filter((b) => b.status !== 'booked'))].filter(Boolean).flat(2)));
  // Кнопки созданы заново: возвращаем фокус на ту же запись, чтобы не сбить работу с клавиатуры.
  if (focused) $('schedule-grid').querySelector(`${place} [data-id="${focused.dataset.id}"]`)?.focus({ preventScroll: true });
}

const line = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, value));

function select(b) {
  selectedId = b.id;
  if (wide.matches) return render();
  const dialog = $('details');
  dialog.replaceChildren(...details(b, () => dialog.close()),
    h('button', { className: 'close', onclick: () => dialog.close() }, 'Закрыть'));
  dialog.showModal();
}

function renderSelected(active) {
  const b = wide.matches && active.find((x) => x.id === selectedId);
  const box = $('selected');
  box.hidden = !b;
  // Расписание обновляется само. Карточку без изменений не трогаем, чтобы не сбить нажатие.
  const shown = b ? JSON.stringify([b, info.currency]) : '';
  if (shown === selectedShown) return;
  selectedShown = shown;
  box.replaceChildren(...(b ? details(b) : []));
}

function details(b, close = () => {}) {
  const error = h('p', { className: 'error', role: 'alert' });
  const set = (status, label, className = '') => h('button', { className, onclick: async () => {
    if (status === 'cancelled' && !confirm('Отменить запись? Вернуть её будет нельзя.')) return;
    try {
      await api(`/api/admin/bookings/${b.id}`, { method: 'PATCH', body: { status } });
      close();
      load();
    } catch (e) { error.textContent = e.message; }
  } }, label);
  return [
    h('span', { className: `badge ${b.status}` }, STATUS[b.status]),
    h('h2', {}, h('a', { href: `#clients/${b.phone.slice(-9)}`, onclick: close }, b.name)),
    h('p', { className: 'phone' }, h('a', { href: `tel:${b.phone}` }, b.phone)),
    h('dl', {},
      line('Машина', b.car), line('Работа', b.service_title), line('Время', `${time(b.start_min)}–${time(b.end_min)}`),
      line('Место', `Бокс ${b.bay}`), line('Откуда', SOURCE[b.source]), line('К оплате', money(b.price, info.currency))),
    error,
    h('div', { className: 'actions' },
      b.status === 'booked'
        ? [set('done', 'Выполнено', 'primary'), set('no_show', 'Не приехал'), set('cancelled', 'Отменить', 'danger')]
        : set('booked', 'Вернуть в ожидание')),
  ];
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

async function openAdd(client = {}) {
  addForm.reset();
  addError.textContent = '';
  try { info = await api('/api/info'); } catch { /* оставляем прежний список дней */ }
  addForm.serviceId.replaceChildren(...info.services.map((s) => h('option', { value: s.id }, `${s.title}, ${duration(s.minutes)}`)));
  const days = info.days.filter((d) => d.open);
  addForm.date.replaceChildren(...days.map((d) =>
    h('option', { value: d.date, selected: d.date === current?.date }, day(d.date, { weekday: 'short', day: 'numeric', month: 'short' }))));
  for (const key of ['name', 'phone', 'car']) addForm[key].value = client[key] ?? '';
  $('add-dialog').showModal();
  loadAddSlots();
}
$('add').addEventListener('click', () => openAdd());
addForm.serviceId.addEventListener('change', loadAddSlots);
addForm.date.addEventListener('change', loadAddSlots);
addForm.querySelector('[data-close]').addEventListener('click', () => $('add-dialog').close());
addForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  addError.textContent = '';
  const body = Object.fromEntries(new FormData(addForm));
  const submit = addForm.querySelector('.primary');
  submit.disabled = true; // второй щелчок не должен создать вторую запись
  try {
    await api('/api/admin/bookings', { method: 'POST', body: { ...body, start: Number(body.start) } });
    $('add-dialog').close();
    await load(body.date);
    if (view !== 'schedule') location.hash = '#schedule';
  } catch (e) {
    addError.textContent = e.message;
    if (e.status === 409) loadAddSlots();
  } finally {
    submit.disabled = false;
  }
});

$('prev').addEventListener('click', () => load(shift(current.date, -1)));
$('next').addEventListener('click', () => load(shift(current.date, 1)));
$('today').addEventListener('click', () => load(current.now.date));
$('logout').addEventListener('click', async () => {
  if (!mayLeave()) return;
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

// Закрытие вкладки, обновление страницы и «Открыть сайт»: вопрос задаёт сам браузер.
addEventListener('beforeunload', (event) => { if (view === 'settings' && settings.unsaved()) event.preventDefault(); });

wide.addEventListener('change', () => { if (view === 'schedule' && current) render(); });

// Новые записи с сайта и из бота появляются сами.
setInterval(() => { if (view === 'schedule' && !document.hidden) load(); }, 15_000);

info = await api('/api/info');
setAccent(info.accent);
$('shop-name').textContent = info.name;
addEventListener('hashchange', route);
route();
