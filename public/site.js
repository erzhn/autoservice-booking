import { $, api, day, duration, h, money, setAccent, time } from './common.js';

const form = $('form');
const submit = $('submit');
const state = { service: null, date: null, start: null };
let info;
let slotRequest = 0;

function radio(name, value, checked, disabled, onchange, ...content) {
  return h('label', { className: 'choice' },
    h('input', { type: 'radio', name, value, checked, disabled, onchange }), h('span', {}, ...content));
}

function renderServices() {
  $('services').replaceChildren(...info.services.map((s) =>
    radio('service', s.id, false, false, () => { state.service = s; loadSlots(); },
      h('b', {}, s.title), h('small', {}, `${s.note}. ${duration(s.minutes)}`), h('strong', {}, money(s.price, info.currency)))));
}

function renderDays() {
  $('days').replaceChildren(...info.days.map((d) =>
    radio('date', d.date, d.date === state.date, !d.open, () => { state.date = d.date; loadSlots(); },
      h('small', {}, day(d.date, { weekday: 'short' })), h('b', {}, day(d.date, { day: 'numeric' })),
      h('small', {}, d.open ? day(d.date, { month: 'short' }) : 'вых.'))));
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
    box.replaceChildren(...(slots.length
      ? slots.map((t) => radio('start', t, false, false, () => { state.start = t; renderTicket(); }, time(t)))
      : [h('p', { className: 'hint' }, 'На этот день всё занято. Выберите другой.')]));
  } catch (error) {
    if (request === slotRequest) box.replaceChildren(h('p', { className: 'error' }, error.message));
  }
}

const line = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, value || ''));

function ticketBody(values) {
  return [
    h('h2', {}, 'Заказ-наряд'),
    h('dl', {},
      line('Работа', values.service), line('День', values.date && day(values.date)),
      line('Время', values.start != null && `${time(values.start)}–${time(values.end)}`),
      line('Клиент', values.name), line('Машина', values.car)),
    h('p', { className: 'total' }, h('span', {}, 'К оплате'), h('b', {}, values.price ? money(values.price, info.currency) : '')),
  ];
}

function renderTicket() {
  const s = state.service;
  $('ticket').replaceChildren(...ticketBody({
    service: s?.title, price: s?.price, date: state.date, start: state.start,
    end: s && state.start + s.minutes, name: form.name.value, car: form.car.value,
  }), h('p', { className: 'hint' }, 'Оплата в сервисе после работы.'));
}

/** Ворота гаража: закрыты, если бокс занят или сервис не работает. */
function renderHero() {
  const { open, bays, nearest, today } = info.live;
  $('garage').replaceChildren(...bays.map(({ busyUntil }, i) => {
    const free = open && busyUntil === null;
    const label = free ? 'Свободен' : open ? `Занят до ${time(busyUntil)}` : 'Закрыто';
    return h('div', { className: `door ${free ? 'open' : ''}` },
      h('span', { className: 'bay' }, h('i', {}), h('b', { 'aria-hidden': 'true' }, String(i + 1))),
      h('small', {}, `Бокс ${i + 1}. ${label}`));
  }));
  const when = nearest && (nearest.date === today ? 'сегодня' : day(nearest.date));
  $('nearest').textContent = nearest
    ? `Ближайшее свободное время: ${when} в ${time(nearest.start)}`
    : `Свободного времени нет. Позвоните: ${info.phone}`;
}

/** Страница готовой записи. Ссылка с кодом остаётся в адресной строке. */
function renderBooking(b, message = '') {
  const active = b.status === 'booked';
  const label = { booked: 'Записан', cancelled: 'Отменена', done: 'Выполнено', no_show: 'Не приехал' }[b.status];
  const error = h('p', { className: 'error', role: 'alert' }, message);
  const title = h('h1', { tabIndex: -1 }, active ? 'Вы записаны' : b.status === 'cancelled' ? 'Запись отменена' : 'Ваша запись');
  $('intro').hidden = true;
  $('main').className = 'result';
  $('main').replaceChildren(
    title,
    h('p', { className: 'lead' }, active
      ? `Ждём вас по адресу ${info.address}, бокс ${b.bay}. Сохраните ссылку на эту страницу: по ней можно отменить запись.`
      : 'Можно выбрать другое время.'),
    h('div', { className: 'ticket' }, ...ticketBody(b), h('span', { className: `stamp ${b.status}` }, label)),
    error,
    h('div', { className: 'actions' },
      h('a', { className: 'button', href: '/' }, 'Новая запись'),
      active && h('button', { className: 'danger', onclick: async (event) => {
        if (!confirm('Отменить запись? Время смогут занять другие клиенты.')) return;
        event.target.disabled = true;
        try { renderBooking(await api(`/api/bookings/${b.token}/cancel`, { method: 'POST' })); }
        catch (e) { error.textContent = e.message; event.target.disabled = false; }
      } }, 'Отменить запись')));
  title.focus();
}

form.addEventListener('input', renderTicket);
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
    error.textContent = e.message;
    if (e.status === 409) loadSlots();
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
  $('shop-phone').textContent = info.phone;
  $('shop-phone').href = `tel:${info.phone.replace(/[^+\d]/g, '')}`;
  state.date = info.days.find((d) => d.open)?.date;
  renderServices();
  renderDays();
  loadSlots();
  if (location.hash.length > 1) renderBooking(await api(`/api/bookings/${encodeURIComponent(location.hash.slice(1))}`));
} catch (e) {
  $('error').textContent = e.message;
}
