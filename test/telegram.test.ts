import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bot } from '../src/telegram.ts';
import { MONDAY, request, setup } from './helpers.ts';

function botSetup() {
  const context = setup();
  const sent: { chat_id: number; text: string; reply_markup?: any }[] = [];
  const bot = new Bot(context.bookings, async (method, params) => {
    if (method === 'sendMessage') sent.push(params as never);
  }, 999);
  const say = (text: string, chat = 5) => bot.handle({ message: { chat: { id: chat }, from: { first_name: 'Анна' }, text } });
  const press = (data: string, chat = 5) => bot.handle({ callback_query: { id: '1', data, message: { chat: { id: chat } } } });
  const last = (chat = 5) => sent.filter((m) => m.chat_id === chat).at(-1)!;
  return { ...context, bot, sent, say, press, last };
}

async function book(t: ReturnType<typeof botSetup>, start = 720) {
  await t.say('/start');
  await t.press('service:tires');
  await t.press(`day:${MONDAY}`);
  await t.press(`time:${start}`);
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
  await t.press('time:720');
  await t.say('+70001234567');
  t.bookings.create(request({ start: 720 }), { source: 'site' });
  t.bookings.create(request({ start: 720 }), { source: 'site' });
  await t.say('Kia Rio');
  assert.match(t.last().text, /Свободное время/);
  const offered = t.last().reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
  assert.ok(!offered.includes('time:720'));
});

test('неверный телефон можно ввести ещё раз', async () => {
  const t = botSetup();
  await t.press('service:oil');
  await t.press(`day:${MONDAY}`);
  await t.press('time:720');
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
