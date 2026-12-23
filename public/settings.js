import { api, duration, h, icon, time } from './common.js';

const DAYS = [[1, 'Понедельник'], [2, 'Вторник'], [3, 'Среда'], [4, 'Четверг'], [5, 'Пятница'], [6, 'Суббота'], [0, 'Воскресенье']];
const ACCENTS = { blue: 'Синий', green: 'Зелёный', brick: 'Кирпичный', plum: 'Сливовый' };
let dirty = false;
export const unsaved = () => dirty;

const steps = (from, to) => Array.from({ length: (to - from) / 30 + 1 }, (_, i) => from + i * 30);
const select = (value, options, label, attrs) => h('select', { 'aria-label': label, ...attrs },
  options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
const field = (label, input) => h('label', {}, label, input);

export async function render(box, { info, refresh }) {
  const data = await api('/api/admin/settings');
  dirty = false;

  const name = h('input', { value: data.name, maxLength: 40 });
  const address = h('input', { value: data.address, maxLength: 120 });
  const phone = h('input', { value: data.phone, type: 'tel', maxLength: 24 });
  const bays = select(data.bays, [1, 2, 3, 4, 5, 6].map((n) => [n, String(n)]));

  const accents = h('div', { className: 'accents', role: 'radiogroup', 'aria-label': 'Цвет' }, Object.entries(ACCENTS).map(([id, title]) =>
    h('label', { className: 'choice' },
      h('input', { type: 'radio', name: 'accent', value: id, checked: id === data.accent }),
      h('span', {}, h('i', { 'data-accent': id }), title))));

  const hours = DAYS.map(([index, title]) => {
    const value = data.hours[index];
    const times = (from, to) => steps(from, to).map((t) => [t, time(t)]);
    const open = select(value?.open ?? 540, times(0, 1410), `${title}, открытие`);
    const close = select(value?.close ?? 1140, times(30, 1440), `${title}, закрытие`);
    const works = h('input', { type: 'checkbox', checked: value !== null, onchange: () => sync() });
    const range = h('span', { className: 'range' }, open, '–', close);
    const off = h('span', { className: 'hint' }, 'Выходной');
    const sync = () => { range.hidden = !works.checked; off.hidden = works.checked; };
    sync();
    return { index, read: () => (works.checked ? { open: Number(open.value), close: Number(close.value) } : null),
      row: h('div', { className: 'hours' }, h('label', { className: 'check' }, works, title), range, off) };
  });

  const status = h('p', { role: 'status', className: 'hint small' });
  const touch = () => {
    dirty = true;
    status.className = 'hint small';
    status.textContent = 'Есть несохранённые изменения';
  };

  let services = [];
  const serviceList = h('div', { className: 'service-list' });
  function addService(s = { id: '', title: '', note: '', minutes: 60, price: 0 }) {
    const title = h('input', { value: s.title, maxLength: 60 });
    const note = h('input', { value: s.note, maxLength: 80 });
    const minutes = select(s.minutes, steps(30, 600).map((m) => [m, duration(m)]));
    const price = h('input', { value: s.price, type: 'number', min: 0, step: 1, inputMode: 'numeric' });
    const item = {
      read: () => ({ id: s.id, title: title.value, note: note.value, minutes: Number(minutes.value), price: price.value === '' ? null : Number(price.value) }),
      row: h('div', { className: 'service-row' },
        field('Работа', title), field('Пояснение', note), field('Длительность', minutes), field(`Цена, ${info.currency}`, price),
        h('button', { type: 'button', className: 'icon-button', 'aria-label': 'Убрать работу', title: 'Убрать работу', onclick: () => {
          services = services.filter((x) => x !== item);
          item.row.remove();
          touch();
        } }, icon('trash'))),
    };
    services.push(item);
    serviceList.append(item.row);
    return title;
  }
  data.services.forEach((s) => addService(s));

  const button = h('button', { className: 'primary' }, 'Сохранить');
  const form = h('form', { className: 'settings', noValidate: true, oninput: touch },
    h('div', { className: 'toolbar' }, h('h1', {}, 'Настройки'), h('div', { className: 'nav' }, status, button)),
    h('div', { className: 'columns' },
      h('div', {},
        h('section', { className: 'card' }, h('h2', {}, 'Сервис'), h('p', { className: 'hint small' }, 'Эти данные видят клиенты'),
          h('div', { className: 'contacts' }, field('Название', name), field('Телефон', phone), field('Адрес', address), field('Сколько боксов', bays))),
        h('section', { className: 'card' }, h('h2', {}, 'Работы и цены'),
          h('p', { className: 'hint small' }, 'Новые цены действуют для новых записей. В старых останется прежняя цена.'),
          serviceList, h('button', { type: 'button', className: 'add', onclick: () => { touch(); addService().focus(); } }, icon('plus'), 'Добавить работу'))),
      h('div', {},
        h('section', { className: 'card' }, h('h2', {}, 'Часы работы'), h('p', { className: 'hint small' }, 'В выходные записаться нельзя'), hours.map((d) => d.row)),
        h('section', { className: 'card' }, h('h2', {}, 'Цвет сайта'), accents))));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const week = Array(7).fill(null);
    for (const d of hours) week[d.index] = d.read();
    button.disabled = true;
    try {
      await api('/api/admin/settings', { method: 'PUT', body: {
        name: name.value, address: address.value, phone: phone.value, bays: Number(bays.value),
        accent: form.elements.accent.value, hours: week, services: services.map((s) => s.read()),
      } });
      dirty = false;
      await refresh();
      await render(box, { info, refresh }); // новым работам сервер выдал номера
      const saved = box.querySelector('.toolbar [role=status]');
      saved.textContent = 'Сохранено. На сайте уже новые данные';
    } catch (error) {
      status.className = 'error';
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  box.replaceChildren(form);
}
