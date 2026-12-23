import assert from 'node:assert/strict';
import { get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { resetDemo } from '../src/demo.ts';
import { clientIp, createApp } from '../src/server.ts';
import { MONDAY, request, setup } from './helpers.ts';

const { bookings } = setup();
const app = createApp(bookings, { password: 'test-password' });
let base = '';
before(async () => {
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
after(() => { app.close(); app.closeAllConnections(); });

const send = (path: string, body: unknown, method = 'POST', cookie = '') =>
  fetch(base + path, { method, headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) });

test('клиент записывается, видит запись и отменяет её', async () => {
  const response = await send('/api/bookings', request());
  assert.equal(response.status, 200);
  const booking: any = await response.json();
  assert.equal(booking.id, undefined);
  assert.equal(booking.phone, undefined);
  assert.equal((await fetch(`${base}/api/bookings/${booking.token}`)).status, 200);
  const cancelled: any = await (await send(`/api/bookings/${booking.token}/cancel`, {})).json();
  assert.equal(cancelled.status, 'cancelled');
  assert.equal((await fetch(`${base}/api/bookings/${'0'.repeat(32)}`)).status, 404);
});

test('число свободных окон совпадает со списком времени', async () => {
  const days: any = await (await fetch(`${base}/api/days?service=tires`)).json();
  assert.equal(days.length, 14);
  const slots: any = await (await fetch(`${base}/api/slots?service=tires&date=${MONDAY}`)).json();
  assert.equal(days[0].date, MONDAY);
  assert.equal(days[0].free, slots.length);
  assert.equal(days[6].free, 0); // воскресенье, выходной
  assert.equal((await fetch(`${base}/api/days?service=nope`)).status, 400);
});

test('панель закрыта без входа', async () => {
  assert.equal((await fetch(`${base}/api/admin/day`)).status, 401);
  assert.equal((await send('/api/admin/bookings', request())).status, 401);
  assert.equal((await send('/api/admin/bookings/1', { status: 'done' }, 'PATCH')).status, 401);
  for (const path of ['stats?days=7', 'settings', 'clients', 'clients/001234567']) {
    assert.equal((await fetch(`${base}/api/admin/${path}`)).status, 401, path);
  }
  assert.equal((await send('/api/admin/settings', {}, 'PUT')).status, 401);
  assert.equal((await send('/api/admin/login', { password: 'wrong' })).status, 401);
});

test('владелец входит, ведёт записи и выходит', async () => {
  const login = await send('/api/admin/login', { password: 'test-password' });
  const header = login.headers.get('set-cookie') ?? '';
  assert.match(header, /HttpOnly; SameSite=Strict/);
  const cookie = header.split(';')[0]!;
  const created: any = await (await send('/api/admin/bookings', request({ start: 720 }), 'POST', cookie)).json();
  assert.equal(created.source, 'admin');
  assert.equal((await send(`/api/admin/bookings/${created.id}`, { status: 'done' }, 'PATCH', cookie)).status, 200);
  const day: any = await (await fetch(`${base}/api/admin/day?date=${MONDAY}`, { headers: { cookie } })).json();
  assert.equal(day.bookings.find((b: any) => b.id === created.id).status, 'done');
  assert.equal('token' in day.bookings[0], false);
  for (const path of ['stats?days=30', 'settings', 'clients?q=kia', 'clients/001234567']) {
    assert.equal((await fetch(`${base}/api/admin/${path}`, { headers: { cookie } })).status, 200, path);
  }
  assert.equal((await fetch(`${base}/api/admin/stats?days=99999999`, { headers: { cookie } })).status, 400);
  await send('/api/admin/logout', {}, 'POST', cookie);
  assert.equal((await fetch(`${base}/api/admin/day`, { headers: { cookie } })).status, 401);
});

/** fetch исправляет адрес сам, поэтому странные адреса отправляем напрямую. */
const rawStatus = (path: string) => new Promise((resolve, reject) => {
  get({ host: '127.0.0.1', port: (app.address() as AddressInfo).port, path }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
});

test('плохие запросы не роняют сервер', async () => {
  assert.equal((await fetch(`${base}/api/bookings`, { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(`${base}/api/bookings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
  assert.equal((await fetch(`${base}/..%2fpackage.json`)).status, 404);
  for (const path of ['//', '/\\', 'http://[']) assert.equal(await rawStatus(path), 404, path);
  assert.equal((await fetch(`${base}/`)).status, 200);
});

test('подбор пароля ограничен', async () => {
  let status = 0;
  for (let i = 0; i < 11; i++) status = (await send('/api/admin/login', { password: 'wrong' })).status;
  assert.equal(status, 429);
});

test('адрес клиента нельзя подделать заголовком', () => {
  assert.equal(clientIp('10.0.0.1', '1.1.1.1', 0), '10.0.0.1');
  assert.equal(clientIp('10.0.0.1', '1.1.1.1, 2.2.2.2', 1), '2.2.2.2');
  assert.equal(clientIp('10.0.0.1', undefined, 1), '10.0.0.1');
});

test('сброс демо стирает следы посетителей', () => {
  const { bookings: demo } = setup();
  const original = demo.shop;
  demo.saveSettings({ ...original, name: 'Чужое имя' });
  const visitor = demo.create(request(), { source: 'site' });
  resetDemo(demo, original);
  assert.equal(demo.shop.name, original.name);
  assert.throws(() => demo.byToken(visitor.token), { status: 404 });
  assert.ok(demo.day(MONDAY).length > 0);
});
