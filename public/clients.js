import { api, day, h, icon, money, time } from './common.js';

const STATUS = { booked: 'Ждём', done: 'Выполнено', no_show: 'Не приехал', cancelled: 'Отменена' };
const date = (value) => day(value, { day: 'numeric', month: 'short', year: 'numeric' });
let query = ''; // поиск не сбрасывается, когда открывают карточку

/** Слева список, справа карточка. На телефоне видно что-то одно, см. .split в CSS. */
export async function render(box, context) {
  const side = h('aside', { className: 'card client' });
  const listed = await list(context);
  const key = context.param || listed.first;
  box.replaceChildren(
    h('div', { className: 'toolbar' }, h('h1', {}, 'Клиенты')),
    h('div', { className: `split ${context.param ? 'opened' : ''}` }, listed.element, side));
  if (!key) return void (side.hidden = true);
  try {
    await card(side, { ...context, param: key });
  } catch (error) {
    if (error.status === 401) throw error;
    side.replaceChildren(h('p', { className: 'error', role: 'alert' }, error.message));
  }
}

async function list({ info, param, fail }) {
  const results = h('div');
  let request = 0;
  let timer;
  let first;

  async function search() {
    const id = ++request;
    const { total, clients } = await api(`/api/admin/clients?q=${encodeURIComponent(query)}`);
    if (id !== request) return;
    first = clients[0]?.key;
    if (!clients.length) {
      results.replaceChildren(h('p', { className: 'hint' }, query ? 'Никого не нашли. Проверьте имя, телефон или машину.' : 'Клиенты появятся здесь после первой записи.'));
      return;
    }
    const open = param || first;
    results.replaceChildren(
      h('p', { className: 'hint small' }, total > clients.length ? `Показаны ${clients.length} из ${total}` : `Клиентов: ${total}`),
      h('table', { className: 'clients' },
        h('thead', {}, h('tr', {}, ['Клиент', 'Машина', 'Визиты', 'Сумма', 'Последняя'].map((t) => h('th', {}, t)))),
        h('tbody', {}, clients.map((c) => h('tr', {},
          h('td', {}, h('a', { href: `#clients/${c.key}`, ...(c.key === open && { 'aria-current': 'true' }) }, c.name), h('small', {}, c.phone)),
          h('td', {}, c.cars.join(', ')), h('td', {}, String(c.visits)),
          h('td', {}, money(c.spent, info.currency)), h('td', {}, day(c.last, { day: 'numeric', month: 'short' })))))));
  }

  const input = h('input', {
    type: 'search', value: query, placeholder: 'Имя, телефон или машина', 'aria-label': 'Поиск клиента',
    oninput: () => {
      clearTimeout(timer);
      query = input.value;
      timer = setTimeout(() => search().catch((error) => fail(error, results)), 200);
    },
  });
  await search();
  return { first, element: h('section', { className: 'card list' }, h('div', { className: 'search' }, icon('search'), input), results) };
}

async function card(box, { info, param, book }) {
  const { client, history } = await api(`/api/admin/clients/${encodeURIComponent(param)}`);
  const status = h('p', { role: 'status', className: 'hint small' });
  const note = h('textarea', { rows: 3, maxLength: 1000, value: client.note, placeholder: 'Например: приезжает со своим маслом' });
  const save = async (event) => {
    event.preventDefault();
    status.className = 'hint small';
    status.textContent = '';
    try {
      await api(`/api/admin/clients/${client.key}`, { method: 'PUT', body: { note: note.value } });
      status.textContent = 'Заметка сохранена';
    } catch (error) {
      status.className = 'error';
      status.textContent = error.message;
    }
  };
  const line = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, value));
  box.replaceChildren(
    h('a', { className: 'back', href: '#clients' }, icon('left'), 'Все клиенты'),
    h('h2', {}, client.name),
    h('p', { className: 'phone' }, h('a', { href: `tel:${client.phone}` }, client.phone)),
    h('p', { className: 'hint' }, client.cars.join(', ')),
    h('button', { className: 'primary', onclick: () => book({ name: client.name, phone: client.phone, car: history[0].car }) }, 'Записать'),
    h('dl', {}, line('Визиты', String(client.visits)), line('Оплатил', money(client.spent, info.currency)), line('Не приехал', String(client.missed))),
    h('form', { className: 'note', onsubmit: save },
      h('label', {}, 'Заметка, её видите только вы', note), h('button', {}, 'Сохранить заметку'), status),
    h('h3', {}, 'История'),
    h('ul', { className: 'history' }, history.map((b) => h('li', {},
      h('span', {}, h('b', {}, b.service_title), h('small', {}, `${date(b.date)}, ${time(b.start_min)}`),
        client.cars.length > 1 && h('small', {}, b.car)),
      h('span', {}, h('b', {}, money(b.price, info.currency)), h('small', { className: b.status }, STATUS[b.status]))))));
}
