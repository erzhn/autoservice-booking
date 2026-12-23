import { api, day, h, money, time } from './common.js';

const STATUS = { booked: 'Ждём', done: 'Выполнено', no_show: 'Не приехал', cancelled: 'Отменена' };
const date = (value) => day(value, { day: 'numeric', month: 'short', year: 'numeric' });

export async function render(box, context) {
  await (context.param ? card(box, context) : list(box, context));
}

async function list(box, { info, fail }) {
  const results = h('div');
  let request = 0;
  let timer;

  async function search(query) {
    const id = ++request;
    const { total, clients } = await api(`/api/admin/clients?q=${encodeURIComponent(query)}`);
    if (id !== request) return;
    if (!clients.length) {
      results.replaceChildren(h('p', { className: 'hint' }, query ? 'Никого не нашли. Проверьте имя, телефон или машину.' : 'Клиенты появятся здесь после первой записи.'));
      return;
    }
    results.replaceChildren(
      h('p', { className: 'summary' }, total > clients.length ? `Показаны ${clients.length} из ${total}` : `Клиентов: ${total}`),
      h('div', { className: 'scroll' }, h('table', { className: 'clients' },
        h('thead', {}, h('tr', {}, ['Клиент', 'Машина', 'Визиты', 'Потратил', 'Последняя запись'].map((t) => h('th', {}, t)))),
        h('tbody', {}, clients.map((c) => h('tr', {},
          h('td', {}, h('a', { href: `#clients/${c.key}` }, c.name), h('small', {}, c.phone)),
          h('td', {}, c.cars.join(', ')), h('td', {}, String(c.visits)),
          h('td', {}, money(c.spent, info.currency)), h('td', {}, date(c.last))))))));
  }

  const input = h('input', {
    type: 'search', placeholder: 'Имя, телефон или машина', 'aria-label': 'Поиск клиента',
    oninput: () => {
      clearTimeout(timer);
      timer = setTimeout(() => search(input.value).catch((error) => fail(error, results)), 200);
    },
  });
  await search('');
  box.replaceChildren(h('div', { className: 'toolbar' }, h('h1', {}, 'Клиенты'), h('div', { className: 'search' }, input)), results);
}

async function card(box, { info, param }) {
  const { client, history } = await api(`/api/admin/clients/${encodeURIComponent(param)}`);
  const status = h('p', { role: 'status', className: 'hint' });
  const note = h('textarea', { rows: 4, maxLength: 1000, value: client.note, placeholder: 'Например: приезжает со своим маслом' });
  const save = async (event) => {
    event.preventDefault();
    status.className = 'hint';
    status.textContent = '';
    try {
      await api(`/api/admin/clients/${client.key}`, { method: 'PUT', body: { note: note.value } });
      status.textContent = 'Заметка сохранена';
    } catch (error) {
      status.className = 'error';
      status.textContent = error.message;
    }
  };
  box.replaceChildren(
    h('p', {}, h('a', { href: '#clients' }, '← Все клиенты')),
    h('div', { className: 'toolbar' }, h('h1', {}, client.name), h('a', { className: 'button', href: `tel:${client.phone}` }, client.phone)),
    h('p', { className: 'summary' },
      h('span', {}, 'Визитов ', h('b', {}, String(client.visits))), h('span', {}, 'Потратил ', h('b', {}, money(client.spent, info.currency))),
      h('span', {}, 'Не приехал ', h('b', {}, String(client.missed))), h('span', {}, 'Машины: ', h('b', {}, client.cars.join(', ')))),
    h('form', { className: 'note', onsubmit: save },
      h('label', {}, 'Заметка, её видите только вы', note), h('button', {}, 'Сохранить заметку'), status),
    h('h2', { className: 'section' }, 'История'),
    h('div', { className: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Когда', 'Работа', 'Машина', 'Цена', 'Статус'].map((t) => h('th', {}, t)))),
      h('tbody', {}, history.map((b) => h('tr', {},
        [`${date(b.date)}, ${time(b.start_min)}`, b.service_title, b.car, money(b.price, info.currency), STATUS[b.status]].map((t) => h('td', {}, t))))))));
}
