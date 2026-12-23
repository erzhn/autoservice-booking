import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { BookingError, type Booking, type Bookings } from './booking.ts';
import { getClient, listClients, saveNote } from './clients.ts';
import { pickSettings } from './settings.ts';
import { stats } from './stats.ts';
import { isDate, weekdayOf } from './time.ts';

export interface ServerOptions {
  password: string;
  demo?: boolean;
  secureCookie?: boolean;
  /** Сколько своих прокси стоит перед сервером. 0 — заголовку X-Forwarded-For не верим. */
  proxies?: number;
}

const PAGES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html'],
  '/admin': ['admin.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/common.js': ['common.js', 'text/javascript'],
  '/site.js': ['site.js', 'text/javascript'],
  '/admin.js': ['admin.js', 'text/javascript'],
  '/theme.js': ['theme.js', 'text/javascript'],
  '/stats.js': ['stats.js', 'text/javascript'],
  '/clients.js': ['clients.js', 'text/javascript'],
  '/settings.js': ['settings.js', 'text/javascript'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
const PUBLIC = new URL('../public/', import.meta.url);
const SESSION_MS = 12 * 60 * 60 * 1000;

const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

/** Адрес клиента. Записи левее своих прокси мог подделать кто угодно, поэтому считаем справа. */
export function clientIp(socketIp: string, forwarded: string | undefined, proxies: number): string {
  if (!proxies || !forwarded) return socketIp;
  return forwarded.split(',').map((s) => s.trim()).at(-proxies) || socketIp;
}

/** Не больше limit обращений за windowMs с одного адреса. */
function limiter(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  return (key: string) => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    const entry = hits.get(key);
    if (!entry || entry.reset < now) hits.set(key, { count: 1, reset: now + windowMs });
    else if (++entry.count > limit) throw new BookingError('Слишком много попыток. Подождите немного', 429);
  };
}

/** Клиенту не отдаём внутренние поля: id, chat_id и прочее. */
const forClient = (b: Booking) => ({
  token: b.token, service: b.service_title, price: b.price, date: b.date,
  start: b.start_min, end: b.end_min, bay: b.bay, name: b.name, car: b.car, status: b.status,
});

const forAdmin = ({ token: _token, chat_id: _chat, reminded: _reminded, ...rest }: Booking) => rest;

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new BookingError('Нужен JSON', 415);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 30_000) throw new BookingError('Слишком большой запрос', 413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object') return body;
  } catch { /* ниже общий ответ */ }
  throw new BookingError('Неверный запрос');
}

export function createApp(bookings: Bookings, options: ServerOptions) {
  const sessions = new Map<string, number>();
  const limitLogin = limiter(10, 15 * 60_000);
  const limitBooking = limiter(options.demo ? 200 : 20, 60 * 60_000);
  const digest = (s: string) => createHash('sha256').update(s).digest();
  const secret = digest(options.password);

  const sessionId = (req: IncomingMessage) => /(?:^|;\s*)session=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1];
  const requireAdmin = (req: IncomingMessage) => {
    const id = sessionId(req);
    if (!id || (sessions.get(id) ?? 0) < Date.now()) throw new BookingError('Войдите в панель', 401);
  };
  const cookie = (value: string, maxAge: number) =>
    `session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${options.secureCookie ? '; Secure' : ''}`;

  async function route(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    const { shop } = bookings; // настройки могли измениться
    const url = URL.parse(req.url ?? '/', 'http://localhost');
    if (!url) throw new BookingError('Не найдено', 404);
    const path = url.pathname;
    const ip = clientIp(req.socket.remoteAddress ?? '', req.headers['x-forwarded-for']?.toString(), options.proxies ?? 0);
    const key = `${req.method} ${path}`;

    if (key === 'GET /api/info') {
      const { name, address, phone, currency, accent, services } = shop;
      return { name, address, phone, currency, accent, services, live: bookings.live(), days: bookings.days(), demo: Boolean(options.demo) };
    }
    if (key === 'GET /api/days') return bookings.freeByDay(url.searchParams.get('service'));
    if (key === 'GET /api/slots') {
      return bookings.slots(url.searchParams.get('service'), url.searchParams.get('date'));
    }
    if (key === 'POST /api/bookings') {
      const body = await readJson(req);
      limitBooking(ip);
      return forClient(bookings.create(body as never, { source: 'site' }));
    }
    const own = /^\/api\/bookings\/([a-f0-9]{32})(\/cancel)?$/.exec(path);
    if (own?.[1] && !own[2] && req.method === 'GET') return forClient(bookings.byToken(own[1]));
    if (own?.[1] && own[2] && req.method === 'POST') return forClient(bookings.cancelByClient(own[1]));

    if (key === 'POST /api/admin/login') {
      if (!options.demo) limitLogin(ip); // пароль демо и так известен всем
      const { password } = await readJson(req);
      if (typeof password !== 'string' || !timingSafeEqual(digest(password), secret)) {
        throw new BookingError('Неверный пароль', 401);
      }
      for (const [old, expires] of sessions) if (expires < Date.now()) sessions.delete(old);
      const id = randomBytes(32).toString('hex');
      sessions.set(id, Date.now() + SESSION_MS);
      res.setHeader('Set-Cookie', cookie(id, SESSION_MS / 1000));
      return { ok: true };
    }
    if (path.startsWith('/api/admin/')) {
      requireAdmin(req);
      if (key === 'POST /api/admin/logout') {
        sessions.delete(sessionId(req)!);
        res.setHeader('Set-Cookie', cookie('', 0));
        return { ok: true };
      }
      if (key === 'GET /api/admin/day') {
        const now = bookings.clock();
        const date = url.searchParams.get('date') ?? now.date;
        if (!isDate(date)) throw new BookingError('Неверная дата');
        return { date, now, bays: shop.bays, hours: shop.hours[weekdayOf(date)] ?? null, bookings: bookings.day(date).map(forAdmin) };
      }
      if (key === 'POST /api/admin/bookings') {
        return forAdmin(bookings.create((await readJson(req)) as never, { source: 'admin' }));
      }
      if (key === 'GET /api/admin/stats') {
        const days = Number(url.searchParams.get('days'));
        if (![7, 30, 91].includes(days)) throw new BookingError('Такого периода нет');
        return stats(bookings, days);
      }
      if (key === 'GET /api/admin/settings') return pickSettings(shop);
      if (key === 'PUT /api/admin/settings') return bookings.saveSettings(await readJson(req));
      if (key === 'GET /api/admin/clients') return listClients(bookings, url.searchParams.get('q') ?? '');
      const client = /^\/api\/admin\/clients\/(\d{9})$/.exec(path)?.[1];
      if (client && req.method === 'GET') {
        const { client: found, history } = getClient(bookings, client);
        return { client: found, history: history.map(forAdmin) };
      }
      if (client && req.method === 'PUT') return saveNote(bookings, client, (await readJson(req)).note);
      const id = /^\/api\/admin\/bookings\/(\d+)$/.exec(path)?.[1];
      if (id && req.method === 'PATCH') return forAdmin(bookings.setStatus(Number(id), (await readJson(req)).status));
    }
    throw new BookingError('Не найдено', 404);
  }

  return createServer(async (req, res) => {
    for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value);
    try {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      const page = PAGES[path];
      if (page && (req.method === 'GET' || req.method === 'HEAD')) {
        const body = await readFile(new URL(page[0], PUBLIC));
        res.writeHead(200, { 'Content-Type': `${page[1]}; charset=utf-8`, 'Cache-Control': 'no-cache' }).end(body);
        return;
      }
      const result = await route(req, res);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(result));
    } catch (error) {
      const known = error instanceof BookingError;
      if (!known) console.error(error);
      res.writeHead(known ? error.status : 500, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: known ? error.message : 'Ошибка сервера' }));
    }
  });
}
