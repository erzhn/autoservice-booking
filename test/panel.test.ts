import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bookings } from '../src/booking.ts';
import { getClient, listClients, saveNote } from '../src/clients.ts';
import { pickSettings } from '../src/settings.ts';
import { stats } from '../src/stats.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MONDAY, request, setup } from './helpers.ts';

const past = { source: 'site', allowPast: true } as const;

test('аналитика считает выручку, неявки и загрузку, отмены не учитывает', () => {
  const { bookings } = setup();
  const add = (over: object, status: string) => bookings.setStatus(bookings.create(request(over), past).id, status);
  add({ start: 540 }, 'done'); // шиномонтаж, 2800, 60 минут
  add({ start: 600, serviceId: 'oil' }, 'done'); // 1200, 30 минут
  add({ start: 660, serviceId: 'oil' }, 'no_show');
  add({ start: 720 }, 'cancelled');
  add({ date: '2026-05-25' }, 'done'); // понедельник прошлого периода
  const s = stats(bookings, 7);
  assert.equal(s.current.revenue, 4000);
  assert.equal(s.current.average, 2000);
  assert.equal(s.current.noShow, 1 / 3);
  // 5 будней по 10 часов и суббота 7 часов, два бокса.
  assert.equal(s.current.load, 120 / ((5 * 600 + 420) * 2));
  assert.equal(s.previous.revenue, 2800);
  assert.equal(s.daily.length, 7);
  assert.deepEqual(s.daily.at(-1), { date: MONDAY, revenue: 4000 });
  assert.equal(s.services[0]?.name, 'Сезонный шиномонтаж');
  assert.equal(s.weekdays[0]?.load, 120 / 1200);
  assert.equal(s.weekdays[6]?.open, false);
});

test('пустая аналитика не делит на ноль', () => {
  assert.deepEqual(stats(setup().bookings, 30).current, { revenue: 0, done: 0, average: 0, noShow: 0, load: 0 });
});

test('номера +7 и 8 это один клиент, поиск не зависит от регистра', () => {
  const { bookings } = setup();
  const a = bookings.create(request({ name: 'Иван' }), past);
  bookings.setStatus(a.id, 'done');
  bookings.create(request({ start: 720, name: 'Иван Петров', phone: '8 000 123 45 67', car: 'Lada Vesta' }), past);
  bookings.create(request({ start: 840, name: 'Анна', phone: '+70009999999' }), past);
  const { client, history } = getClient(bookings, '001234567');
  assert.equal(client.name, 'Иван Петров');
  assert.deepEqual([...client.cars].sort(), ['Kia Rio', 'Lada Vesta']);
  assert.equal(client.visits, 1);
  assert.equal(client.spent, 2800);
  assert.equal(history.length, 2);
  assert.equal(listClients(bookings).total, 2);
  assert.equal(listClients(bookings, 'иван').total, 1);
  assert.equal(listClients(bookings, 'vesta').total, 1);
  assert.equal(listClients(bookings, '999-99').total, 1);
  assert.equal(listClients(bookings, 'нет такого').total, 0);
});

test('поиск находит номер в любой записи: +7, 8 или часть', () => {
  for (const phone of ['+7 000 123-45-67', '8 000 123-45-67', '000 123-45-67']) {
    const { bookings } = setup();
    bookings.create(request({ phone, name: 'Анна', car: 'Kia Rio' }), past);
    bookings.create(request({ phone: '+7 555 999-88-77', name: 'Пётр', car: 'Lada Vesta', start: 720 }), past);
    for (const query of ['+7 000 123-45-67', '80001234567', '8 (000) 123-45', '+7 000', '000 123', '45-67', 'анна kia', 'rio анна', 'анна 4567']) {
      const { clients } = listClients(bookings, query);
      assert.deepEqual(clients.map((c) => c.name), ['Анна'], `${phone}: ${query}`);
    }
    for (const query of ['8 000 123-45-68', 'анна vesta', '%']) assert.equal(listClients(bookings, query).total, 0, query);
  }
});

test('заметка сохраняется, для чужого номера её не создать', () => {
  const { bookings } = setup();
  bookings.create(request(), past);
  assert.equal(saveNote(bookings, '001234567', ' Своё масло ').note, 'Своё масло');
  assert.equal(saveNote(bookings, '001234567', '').note, '');
  assert.throws(() => saveNote(bookings, '111111111', 'x'), { status: 404 });
});

test('настройки сразу меняют запись, старые записи хранят свою цену', () => {
  const { bookings } = setup();
  const b = bookings.create(request(), past);
  const next = structuredClone(pickSettings(bookings.shop));
  next.hours[1] = { open: 600, close: 720 };
  next.services = [{ ...next.services[2]!, price: 5000 }, { id: '', title: 'Мойка', note: '', minutes: 30, price: 700 }];
  const saved = bookings.saveSettings(next);
  assert.match(saved.services[1]!.id, /^[a-f0-9]{12}$/);
  assert.deepEqual(bookings.slots('tires', MONDAY), [600, 630, 660]);
  assert.equal(bookings.byToken(b.token).price, 2800);
});

test('плохие настройки отклоняются', () => {
  const { bookings } = setup();
  const good = pickSettings(bookings.shop);
  const service = good.services[0]!;
  const bad: object[] = [
    { name: '' }, { phone: 'позвоните' }, { phone: '+' }, { bays: 0 }, { bays: 1.5 }, { accent: 'red' }, { hours: [] }, { services: [] },
    { hours: Array(7).fill({ open: 600, close: 600 }) },
    { services: [{ ...service, price: -1 }] }, { services: [{ ...service, minutes: 45 }] }, { services: [service, service] },
  ];
  for (const over of bad) assert.throws(() => bookings.saveSettings({ ...good, ...over }), { status: 400 }, JSON.stringify(over));
});

test('бокс с будущей записью убрать нельзя', () => {
  const { bookings } = setup();
  bookings.create(request(), past);
  const second = bookings.create(request(), past);
  const settings = { ...pickSettings(bookings.shop), bays: 1 };
  assert.throws(() => bookings.saveSettings(settings), { status: 409 });
  bookings.setStatus(second.id, 'cancelled');
  assert.equal(bookings.saveSettings(settings).bays, 1);
});

test('настройки переживают перезапуск', () => {
  const dir = mkdtempSync(join(tmpdir(), 'booking-'));
  const { bookings } = setup();
  const open = () => new Bookings(bookings.shop, bookings.clock, join(dir, 'test.db'));
  const first = open();
  first.saveSettings({ ...pickSettings(first.shop), name: 'Новое имя' });
  first.db.close();
  const second = open();
  assert.equal(second.shop.name, 'Новое имя');
  second.db.close();
  rmSync(dir, { recursive: true });
});

test('состояние боксов на сайте', () => {
  const { bookings, now } = setup();
  assert.equal(bookings.live().open, false);
  assert.deepEqual(bookings.live().nearest, { date: MONDAY, start: 540 });
  bookings.create(request(), past);
  now.minutes = 630;
  assert.deepEqual(bookings.live().bays, [{ busyUntil: 660 }, { busyUntil: null }]);
});
