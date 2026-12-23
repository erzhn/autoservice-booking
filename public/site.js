import { $, api, day, duration, h, icon, money, plural, setAccent, time } from './common.js';

const form = $('form');
const submit = $('submit');
const state = { service: null, date: null, start: null };
let datePicked = false;
let info;
let slotRequest = 0;

function radio(name, value, checked, disabled, onchange, ...content) {
  return h('label', { className: 'choice' },
    h('input', { type: 'radio', name, value, checked, disabled, onchange }), h('span', {}, ...content));
}

function renderServices() {
  $('services').replaceChildren(...info.services.map((s) =>
    radio('service', s.id, false, false, () => { state.service = s; chooseService(); },
      h('i', {}, icon(s.id)),
      h('span', {}, h('b', {}, s.title), h('small', {}, `${duration(s.minutes)}. ${s.note}`)),
      h('strong', {}, money(s.price, info.currency)))));
}

/** free: сколько окон в каждый день. Пока работа не выбрана, показываем месяц. */
function renderDays(free) {
  const week = info.days.slice(0, 7).map((d) => h('span', { 'aria-hidden': 'true' }, day(d.date, { weekday: 'short' })));
  $('days').replaceChildren(...week, ...info.days.map((d) => {
    const count = free?.find((f) => f.date === d.date)?.free;
    const note = !d.open ? 'выходной' : count === undefined ? day(d.date, { month: 'short' })
      : count ? plural(count, 'окно', 'окна', 'окон') : 'занято';
    const choice = radio('date', d.date, d.date === state.date, !d.open,
      () => { state.date = d.date; datePicked = true; loadSlots(); },
      h('b', {}, day(d.date, { day: 'numeric' })), h('small', {}, note));
    choice.classList.toggle('full', d.open && count === 0);
    choice.querySelector('input').setAttribute('aria-label', `${day(d.date)}, ${note}`);
    return choice;
  }));
}

async function chooseService() {
  const { service } = state;
  loadSlots();
  try {
    const free = await api(`/api/days?service=${service.id}`);
    if (service !== state.service) return;
    // День ещё не выбирали, а на предложенный мест нет: берём ближайший свободный.
    const current = free.find((d) => d.date === state.date);
    const next = free.find((d) => d.free);
    const move = !datePicked && !current?.free && next;
    if (move) state.date = next.date;
    renderDays(free);
    if (move) loadSlots();
  } catch { /* без числа окон записаться всё равно можно */ }
}

async function loadSlots() {
  state.start = null;
  renderTicket();
  const box = $('slots');
  if (!state.service) return box.replaceChildren(h('p', { className: 'hint' }, 'Сначала выберите работу, и здесь появится свободное время.'));
  const request = ++slotRequest;
  try {
    const slots = await api(`/api/slots?service=${state.service.id}&date=${state.date}`);
    if (request !== slotRequest) return; // пришёл ответ на устаревший выбор
    const group = (title, list) => list.length && [h('p', { className: 'hint' }, title),
      h('div', {}, list.map((t) => radio('start', t, false, false, () => { state.start = t; renderTicket(); }, time(t))))];
    box.replaceChildren(...(slots.length
      ? [group('До обеда', slots.filter((t) => t < 720)), group('После обеда', slots.filter((t) => t >= 720))].filter(Boolean).flat()
      : [h('p', { className: 'hint' }, 'На этот день всё занято. Выберите другой.')]));
  } catch (error) {
    if (request === slotRequest) box.replaceChildren(h('p', { className: 'error' }, error.message));
  }
}

const line = (label, value, empty) => h('div', {}, h('dt', {}, label), h('dd', { className: value ? '' : 'empty' }, value || empty));

function renderTicket() {
  const s = state.service;
  const chosen = s && state.start !== null;
  $('ticket').replaceChildren(
    line('Работа', s?.title, 'Не выбрана'), line('День', state.date && day(state.date), 'Не выбран'),
    line('Время', chosen && `${time(state.start)}–${time(state.start + s.minutes)}`, 'Не выбрано'),
    line('Клиент', form.name.value.trim(), 'Не указан'), line('Машина', form.car.value.trim(), 'Не указана'));
  $('ticket-price').textContent = s ? money(s.price, info.currency) : money(0, info.currency);
  // Короткая строка для телефона: там карточка превращается в нижнюю панель.
  $('ticket-when').textContent = chosen
    ? `${day(state.date, { day: 'numeric', month: 'short' })}, ${time(state.start)}`
    : s ? 'Выберите время' : 'Выберите работу';
}

/** Ворота гаража: закрыты, если бокс занят или сервис не работает. */
function renderHero() {
  const { open, bays, nearest, today } = info.live;
  // Больше трёх боксов в один ряд не помещаются.
  $('garage').classList.toggle('rows', bays.length > 3);
  $('garage').style.setProperty('--per-row', String(Math.ceil(bays.length / 2)));
  $('garage').replaceChildren(...bays.map(({ busyUntil }, i) => {
    const free = open && busyUntil === null;
    const label = free ? 'Свободен' : open ? `Занят до ${time(busyUntil)}` : 'Закрыто';
    return h('div', { className: `door ${free ? 'open' : ''}` },
      h('small', {}, `Бокс ${i + 1}. ${label}`),
      h('span', { className: 'bay', 'aria-hidden': 'true' }, h('i', {}), h('b', {}, String(i + 1))));
  }));
  const when = nearest && (nearest.date === today ? 'сегодня' : day(nearest.date));
  $('nearest').textContent = nearest
    ? `Ближайшее время: ${when} в ${time(nearest.start)}`
    : `Свободного времени нет. Позвоните: ${info.phone}`;
}

/** Страница готовой записи. Ссылка с кодом остаётся в адресной строке. */
function renderBooking(b, message = '') {
  const active = b.status === 'booked';
  const error = h('p', { className: 'error', role: 'alert' }, message);
  const heading = { booked: `${b.name}, вы записаны`, cancelled: 'Запись отменена', done: 'Работа выполнена', no_show: 'Визит не состоялся' }[b.status];
  const title = h('h1', { tabIndex: -1 }, heading);
  const good = active || b.status === 'done';
  $('intro').hidden = true;
  $('main').className = 'result card';
  $('main').replaceChildren(
    h('span', { className: `mark ${good ? 'good' : 'bad'}` }, icon(good ? 'check' : 'close')),
    title,
    h('p', { className: 'hint' }, active ? `Ждём вас по адресу ${info.address}.` : 'Можно выбрать другое время.'),
    h('p', { className: `visit ${active ? '' : 'past'}` }, h('span', {}, day(b.date)), h('b', {}, `${time(b.start)}–${time(b.end)}, бокс ${b.bay}`)),
    h('dl', {}, line('Работа', b.service), line('Машина', b.car), line(active ? 'К оплате после работы' : 'Цена', money(b.price, info.currency))),
    active ? h('p', { className: 'hint small' }, 'Сохраните ссылку на эту страницу: по ней можно отменить запись.') : '',
    error,
    h('div', { className: 'actions' },
      h('a', { className: 'button', href: '/' }, 'Новая запись'),
      active && h('button', { className: 'danger', onclick: async (event) => {
        if (!confirm('Отменить запись? Время смогут занять другие клиенты.')) return;
        event.target.disabled = true;
        try { renderBooking(await api(`/api/bookings/${b.token}/cancel`, { method: 'POST' })); }
        catch (e) { error.textContent = e.message; event.target.disabled = false; }
      } }, 'Отменить запись')));
  document.body.classList.remove('loading'); // на скрытый заголовок фокус не встанет
  title.focus();
}

form.addEventListener('input', () => {
  $('error').textContent = ''; // человек уже исправляет то, о чём мы предупредили
  renderTicket();
});
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = $('error');
  error.textContent = '';
  if (!state.service) return void (error.textContent = 'Выберите работу');
  if (state.start === null) return void (error.textContent = 'Выберите время');
  const empty = [form.name, form.phone, form.car].find((input) => !input.value.trim());
  if (empty) {
    error.textContent = 'Заполните имя, телефон и машину';
    return empty.focus();
  }
  submit.disabled = true;
  try {
    const booking = await api('/api/bookings', { method: 'POST', body: {
      serviceId: state.service.id, date: state.date, start: state.start,
      name: form.name.value, phone: form.phone.value, car: form.car.value,
    } });
    history.pushState(null, '', `#${booking.token}`);
    renderBooking(booking);
    scrollTo(0, 0);
  } catch (e) {
    if (e.status === 409) chooseService();
    error.textContent = e.message;
  } finally {
    submit.disabled = false;
  }
});
addEventListener('popstate', () => location.reload());

try {
  info = await api('/api/info');
  setAccent(info.accent);
  $('demo-note').hidden = !info.demo;
  renderHero();
  document.title = `Запись в автосервис «${info.name}»`;
  $('shop-name').textContent = info.name;
  $('shop-address').textContent = info.address;
  $('shop-phone').querySelector('span').textContent = info.phone;
  $('shop-phone').setAttribute('aria-label', `Позвонить: ${info.phone}`); // на телефоне виден только значок
  $('shop-phone').href = `tel:${info.phone.replace(/[^+\d]/g, '')}`;
  state.date = info.days.find((d) => d.open)?.date;
  renderServices();
  renderDays();
  loadSlots();
  if (location.hash.length > 1) {
    const booking = await api(`/api/bookings/${encodeURIComponent(location.hash.slice(1))}`).catch((e) => {
      throw e.status === 404 ? new Error('Запись не найдена. Проверьте, что ссылка скопирована целиком') : e;
    });
    renderBooking(booking);
  }
} catch (e) {
  $('error').textContent = e.message;
}
document.body.classList.remove('loading');
