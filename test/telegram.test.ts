import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bot } from '../src/telegram.ts';
import { MONDAY, request, setup } from './helpers.ts';

function botSetup() {
  const context = setup();
  const sent: { chat_id: number; text: string; reply_markup?: any }[] = [];
  const net: { error: Error | null } = { error: null }; // сбой связи с Telegram
  const bot = new Bot(context.bookings, async (method, params) => {
    if (net.error) throw net.error;
    if (method === 'sendMessage') sent.push(params as never);
  }, 999);
  const say = (text: string, chat = 5) => bot.handle({ message: { chat: { id: chat }, from: { first_name: 'Анна' }, text } });
  const press = (data: string, chat = 5) => bot.handle({ callback_query: { id: '1', data, message: { chat: { id: chat } } } });
  const last = (chat = 5) => sent.filter((m) => m.chat_id === chat).at(-1)!;
  return { ...context, bot, net, sent, say, press, last };
}

async function book(t: ReturnType<typeof botSetup>, start = 720) {
  await t.say('/start');
  await t.press('service:tires');
  await t.press(`day:${MONDAY}`);
  await t.press(`time:${MONDAY}:${start}`);
  await t.say('+7 000 123-45-67');
  await t.say('Kia Rio');
}

test('полная запись через бота, владелец получает уведомление', async () => {
  const t = botSetup();
  await book(t);
  const [b] = t.bookings.day(MONDAY);
  assert.equal(b?.source, 'telegram');
  assert.equal(b?.name, 'Анна');
  assert.match(t.last().text, /Вы записаны/);
  assert.match(t.last(999).text, /Новая запись[\s\S]*\+70001234567/);
});

test('если время заняли, бот предлагает другое', async () => {
  const t = botSetup();
  await t.press('service:tires');
  await t.press(`day:${MONDAY}`);
  await t.press(`time:${MONDAY}:720`);
  await t.say('+70001234567');
  t.bookings.create(request({ start: 720 }), { source: 'site' });
  t.bookings.create(request({ start: 720 }), { source: 'site' });
  await t.say('Kia Rio');
  assert.match(t.last().text, /Свободное время/);
  const offered = t.last().reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert.ok(offered.length > 0 && !offered.includes(`time:${MONDAY}:720`));
});

test('неверный телефон можно ввести ещё раз', async () => {
  const t = botSetup();
  await t.press('service:oil');
  await t.press(`day:${MONDAY}`);
  await t.press(`time:${MONDAY}:720`);
  await t.say('не скажу');
  assert.match(t.last().text, /Проверьте номер/);
  await t.say('+70001234567');
  await t.say('Kia Rio');
  assert.equal(t.bookings.day(MONDAY).length, 1);
});

test('чужую запись отменить нельзя, свою можно', async () => {
  const t = botSetup();
  await book(t);
  const id = t.bookings.day(MONDAY)[0]!.id;
  await t.press(`cancel:${id}`, 6);
  assert.equal(t.bookings.day(MONDAY)[0]!.status, 'booked');
  await t.press(`cancel:${id}`);
  assert.equal(t.bookings.day(MONDAY)[0]!.status, 'cancelled');
  assert.match(t.last(999).text, /Клиент отменил/);
});

const cancelNotices = (t: ReturnType<typeof botSetup>) => t.sent.filter((m) => m.text.startsWith('Сервис отменил'));

test('владелец отменил запись: клиент получает сообщение, владелец нет', async () => {
  const t = botSetup();
  await book(t);
  const toOwner = t.sent.filter((m) => m.chat_id === 999).length;
  t.bookings.setStatus(t.bookings.day(MONDAY)[0]!.id, 'cancelled');
  assert.deepEqual(cancelNotices(t).map((m) => m.chat_id), [5]);
  assert.match(t.last().text, /12:00[\s\S]*Kia Rio[\s\S]*\/start/);
  assert.ok(t.last().text.includes(t.bookings.shop.phone));
  assert.equal(t.sent.filter((m) => m.chat_id === 999).length, toOwner);
});

test('об отмене не пишем, если клиент отменил сам, записан не через бота, визит прошёл или статус другой', async () => {
  const t = botSetup();
  await book(t);
  await t.press(`cancel:${t.bookings.day(MONDAY)[0]!.id}`);
  t.bookings.setStatus(t.bookings.create(request({ start: 720 }), { source: 'site' }).id, 'cancelled');
  await book(t, 780);
  await book(t, 900);
  const at = (start: number) => t.bookings.day(MONDAY).find((b) => b.start_min === start)!;
  t.bookings.setStatus(at(780).id, 'done');
  t.now.minutes = at(900).end_min;
  t.bookings.setStatus(at(900).id, 'cancelled');
  assert.equal(cancelNotices(t).length, 0);
});

test('сообщение об отмене повторяется после сбоя связи, но не дублируется', async () => {
  const t = botSetup();
  await book(t);
  t.net.error = new Error('нет связи');
  t.bookings.setStatus(t.bookings.day(MONDAY)[0]!.id, 'cancelled');
  await t.bot.retryCancellations();
  t.net.error = null;
  assert.equal(cancelNotices(t).length, 0);
  await Promise.all([t.bot.retryCancellations(), t.bot.retryCancellations()]);
  await t.bot.retryCancellations();
  assert.equal(cancelNotices(t).length, 1);
});

test('клиенту, который заблокировал бота, об отмене не повторяем', async () => {
  const t = botSetup();
  await book(t);
  t.net.error = Object.assign(new Error('Forbidden'), { code: 403 });
  t.bookings.setStatus(t.bookings.day(MONDAY)[0]!.id, 'cancelled');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(t.bot.unsent.size, 0);
});

test('напоминание приходит один раз, за два часа', async () => {
  const t = botSetup();
  await book(t);
  const count = () => t.sent.filter((m) => m.text.startsWith('Напоминаем')).length;
  await t.bot.sendReminders();
  assert.equal(count(), 0);
  t.now.minutes = 600;
  await t.bot.sendReminders();
  await t.bot.sendReminders();
  assert.equal(count(), 1);
});

test('старая кнопка времени записывает на день из своего списка', async () => {
  const t = botSetup();
  const button = () => t.last().reply_markup.inline_keyboard.flat().find((b: any) => b.text === '12:00').callback_data;
  await t.press('service:tires');
  await t.press(`day:${MONDAY}`);
  const monday = button();
  await t.press('day:2026-06-02');
  await t.press(monday);
  await t.say('+70001234567');
  await t.say('Kia Rio');
  assert.equal(t.bookings.day(MONDAY).length, 1);
  assert.equal(t.bookings.day('2026-06-02').length, 0);
});

test('новое время после ввода телефона: бот спрашивает телефон заново, а не пишет его в машину', async () => {
  const t = botSetup();
  await t.press('service:tires');
  await t.press(`day:${MONDAY}`);
  await t.press(`time:${MONDAY}:720`);
  await t.say('+70001234567');
  await t.press(`time:${MONDAY}:780`);
  await t.say('+70001234567');
  assert.match(t.last().text, /Какая у вас машина/);
  await t.say('Kia Rio');
  const [b] = t.bookings.day(MONDAY);
  assert.equal(b?.car, 'Kia Rio');
  assert.equal(b?.start_min, 780);
});

test('кнопка времени без даты из прежней версии показывает свободное время', async () => {
  const t = botSetup();
  await t.press('service:tires');
  await t.press('time:720');
  assert.match(t.last().text, /Выберите день/);
  await t.press(`day:${MONDAY}`);
  await t.press('time:720');
  assert.match(t.last().text, /Свободное время/);
});

test('напоминание повторяется после сбоя связи и не дублируется', async () => {
  const t = botSetup();
  await book(t);
  const count = () => t.sent.filter((m) => m.text.startsWith('Напоминаем')).length;
  t.now.minutes = 600;
  t.net.error = new Error('нет связи');
  await t.bot.sendReminders();
  t.net.error = null;
  assert.equal(count(), 0);
  // Прошлая отправка ещё идёт, а таймер сработал снова.
  await Promise.all([t.bot.sendReminders(), t.bot.sendReminders()]);
  await t.bot.sendReminders();
  assert.equal(count(), 1);
});

test('клиенту, который заблокировал бота, напоминание не повторяется', async () => {
  const t = botSetup();
  await book(t);
  t.now.minutes = 600;
  t.net.error = Object.assign(new Error('Forbidden'), { code: 403 });
  await t.bot.sendReminders();
  assert.equal(t.bookings.dueReminders().length, 0);
});

test('напоминание обещаем, только если до визита больше двух часов', async () => {
  const t = botSetup();
  await book(t, 540); // сейчас 08:00
  assert.match(t.last().text, /Вы записаны/);
  assert.doesNotMatch(t.last().text, /Напомню/);
  await book(t, 720);
  assert.match(t.last().text, /Напомню за два часа/);
});

test('слишком длинное или невидимое имя в Telegram не мешает записаться', async () => {
  for (const [name, saved] of [['Ж'.repeat(64), 'Ж'.repeat(60)], [`${'Ж'.repeat(59)}😀`, 'Ж'.repeat(59)], ['\u200b', 'Клиент']]) {
    const t = botSetup();
    await book(t);
    t.bookings.setStatus(t.bookings.day(MONDAY)[0]!.id, 'cancelled');
    await t.press('service:oil');
    await t.press(`time:${MONDAY}:900`);
    await t.say('+70001234567');
    await t.bot.handle({ message: { chat: { id: 5 }, from: { first_name: name }, text: 'Kia Rio' } });
    assert.equal(t.bookings.day(MONDAY).find((b) => b.start_min === 900)?.name, saved);
  }
});
