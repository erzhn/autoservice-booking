import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Bookings } from './booking.ts';
import { shop } from './config.ts';
import { resetDemo, seedDemo } from './demo.ts';
import { createApp } from './server.ts';
import { Bot, telegramApi } from './telegram.ts';
import { shopClock } from './time.ts';

const localDemo = process.argv.includes('--demo');
// DEMO=true нужен для открытого демо на хостинге.
const demo = localDemo || process.env.DEMO === 'true';
const port = Number(process.env.PORT) || 3000;
const dbPath = demo ? ':memory:' : process.env.DB_PATH || 'data/bookings.db';
if (!demo) mkdirSync(dirname(dbPath), { recursive: true });

const bookings = new Bookings(shop, shopClock(shop.timezone), dbPath);
if (demo) {
  seedDemo(bookings);
  setInterval(() => resetDemo(bookings, shop), 60 * 60_000).unref();
}

let password = demo ? 'demo' : process.env.ADMIN_PASSWORD;
if (!password) {
  password = randomBytes(9).toString('base64url');
  console.log(`ADMIN_PASSWORD не задан. Пароль до перезапуска: ${password}`);
}

const token = process.env.TELEGRAM_BOT_TOKEN;
if (token && !demo) {
  const owner = Number(process.env.OWNER_CHAT_ID);
  void new Bot(bookings, telegramApi(token), owner || null).run();
  console.log('Telegram-бот запущен');
}

const app = createApp(bookings, { password, demo, secureCookie: process.env.SECURE_COOKIE === 'true', proxies: Number(process.env.TRUST_PROXY) || 0 });
// npm run demo доступно только с этого компьютера.
app.listen(port, localDemo ? '127.0.0.1' : undefined, () => {
  console.log(`Сайт: http://localhost:${port}\nПанель: http://localhost:${port}/admin`);
});
