import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizePhone } from '../src/booking.ts';
import { seedDemo } from '../src/demo.ts';
import { MONDAY, SUNDAY, request, setup } from './helpers.ts';

test('слоты помещаются в рабочий день, в выходной их нет', () => {
  const { bookings } = setup();
  const slots = bookings.slots('suspension', MONDAY);
  assert.equal(slots[0], 540);
  assert.equal(slots.at(-1), 19 * 60 - 120);
  assert.deepEqual(bookings.slots('oil', SUNDAY), []);
  assert.deepEqual(bookings.slots('oil', '2026-05-29'), []);
  assert.deepEqual(bookings.slots('oil', '2026-06-15'), []);
});

test('прошедшее сегодня время не предлагается', () => {
  const { bookings, now } = setup();
  now.minutes = 600;
  assert.equal(bookings.slots('oil', MONDAY)[0], 630);
});

test('два бокса принимают две машины, третья получает отказ', () => {
  const { bookings } = setup();
  assert.equal(bookings.create(request(), { source: 'site' }).bay, 1);
  assert.equal(bookings.create(request({ start: 630 }), { source: 'site' }).bay, 2);
  assert.throws(() => bookings.create(request({ start: 630 }), { source: 'site' }), { status: 409 });
  // Встык с первой записью бокс уже свободен.
  assert.equal(bookings.create(request({ start: 660 }), { source: 'site' }).bay, 1);
});

test('время вне сетки и плохие данные отклоняются', () => {
  const { bookings } = setup();
  for (const bad of [{ start: 605 }, { start: '600' }, { date: '2026-02-30' }, { serviceId: 'x' }, { name: ' ' }, { phone: 'abc' }, { car: 'x'.repeat(81) }]) {
    assert.throws(() => bookings.create(request(bad), { source: 'site' }), { name: 'Error' }, JSON.stringify(bad));
  }
  assert.equal(bookings.day(MONDAY).length, 0);
});

test('отмена освобождает время, повторить или вернуть её нельзя', () => {
  const { bookings } = setup();
  bookings.create(request(), { source: 'site' });
  const b = bookings.create(request(), { source: 'site' });
  assert.ok(!bookings.slots('tires', MONDAY).includes(600));
  bookings.cancelByClient(b.token);
  assert.ok(bookings.slots('tires', MONDAY).includes(600));
  assert.throws(() => bookings.cancelByClient(b.token), { status: 409 });
  assert.throws(() => bookings.setStatus(b.id, 'booked'), { status: 409 });
});

test('клиент не может отменить начавшуюся запись', () => {
  const { bookings, now } = setup();
  const b = bookings.create(request(), { source: 'site' });
  now.minutes = 600;
  assert.throws(() => bookings.cancelByClient(b.token), { status: 409 });
});

test('телефон приводится к одному виду', () => {
  assert.equal(normalizePhone('+7 (000) 123-45-67'), '+70001234567');
  assert.throws(() => normalizePhone('12345'));
});

test('демо-данные создаются в любой день недели', () => {
  for (let i = 1; i <= 7; i++) {
    const { bookings, now } = setup();
    now.date = `2026-06-0${i}`;
    now.minutes = 13 * 60;
    seedDemo(bookings);
    assert.ok(bookings.day('2026-06-0' + (i === 7 ? 6 : i)).length > 0);
  }
});

test('невидимые символы не считаются именем и убираются из текста', () => {
  const { bookings } = setup();
  for (const name of ['\u200b', '\u202e \u0000', '\u3164']) {
    assert.throws(() => bookings.create(request({ name }), { source: 'site' }), /Укажите имя/);
  }
  const b = bookings.create(request({ name: ' Ан\u200bна\n\tМария\u202e ' }), { source: 'site' });
  assert.equal(b.name, 'Анна Мария');
});
