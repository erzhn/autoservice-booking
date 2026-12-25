import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import type { Service, Shop } from './config.ts';
import { BookingError, text } from './errors.ts';
import { parseSettings, pickSettings, type Settings } from './settings.ts';
import { addDays, isDate, minutesBetween, weekdayOf, type Clock } from './time.ts';

export { BookingError };

export type Status = 'booked' | 'done' | 'no_show' | 'cancelled';
export type Source = 'site' | 'telegram' | 'admin';

export interface Booking {
  id: number;
  token: string;
  service_id: string;
  service_title: string;
  price: number;
  date: string;
  start_min: number;
  end_min: number;
  bay: number;
  name: string;
  phone: string;
  car: string;
  source: Source;
  status: Status;
  chat_id: number | null;
  reminded: number;
}

export interface NewBooking {
  serviceId: unknown;
  date: unknown;
  start: unknown;
  name: unknown;
  phone: unknown;
  car: unknown;
}

export interface CreateOptions {
  source: Source;
  chatId?: number;
  /** Нужно только демо-данным: разрешает записи в прошлом. */
  allowPast?: boolean;
}

export type BookingEvent = { type: 'created' | 'cancelled_by_client' | 'cancelled_by_owner'; booking: Booking };

export const REMIND_BEFORE = 120;

const TRANSITIONS: Record<Status, Status[]> = {
  booked: ['done', 'no_show', 'cancelled'],
  done: ['booked'],
  no_show: ['booked'],
  // Время отменённой записи мог занять другой клиент, поэтому вернуть её нельзя.
  cancelled: [],
};

export class Bookings {
  shop: Shop;
  clock: Clock;
  db: DatabaseSync;
  listeners: ((event: BookingEvent) => void)[] = [];

  constructor(shop: Shop, clock: Clock, path = ':memory:') {
    this.shop = shop;
    this.clock = clock;
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS bookings (
        id INTEGER PRIMARY KEY,
        token TEXT NOT NULL UNIQUE,
        service_id TEXT NOT NULL,
        service_title TEXT NOT NULL,
        price INTEGER NOT NULL,
        date TEXT NOT NULL,
        start_min INTEGER NOT NULL,
        end_min INTEGER NOT NULL,
        bay INTEGER NOT NULL,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        car TEXT NOT NULL,
        source TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'booked',
        chat_id INTEGER,
        reminded INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS bookings_date ON bookings(date);
      CREATE INDEX IF NOT EXISTS bookings_chat ON bookings(chat_id);
      CREATE INDEX IF NOT EXISTS bookings_client ON bookings(substr(phone, -9));
      CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS client_notes (key TEXT PRIMARY KEY, note TEXT NOT NULL);
    `);
    const saved = this.db.prepare('SELECT data FROM settings WHERE id = 1').get() as { data: string } | undefined;
    if (saved) this.shop = { ...shop, ...JSON.parse(saved.data) };
  }

  onEvent(listener: (event: BookingEvent) => void) {
    this.listeners.push(listener);
  }

  private emit(event: BookingEvent) {
    for (const listener of this.listeners) listener(event);
  }

  service(id: unknown): Service {
    const service = this.shop.services.find((s) => s.id === id);
    if (!service) throw new BookingError('Такой услуги нет');
    return service;
  }

  days(): { date: string; open: boolean }[] {
    const today = this.clock().date;
    return Array.from({ length: this.shop.daysAhead }, (_, i) => {
      const date = addDays(today, i);
      return { date, open: this.shop.hours[weekdayOf(date)] != null };
    });
  }

  day(date: string): Booking[] {
    return this.db
      .prepare('SELECT * FROM bookings WHERE date = ? ORDER BY start_min, bay')
      .all(date) as unknown as Booking[];
  }

  between(from: string, to: string): Booking[] {
    return this.db
      .prepare('SELECT * FROM bookings WHERE date BETWEEN ? AND ? ORDER BY date, start_min')
      .all(from, to) as unknown as Booking[];
  }

  saveSettings(input: Record<string, unknown>): Settings {
    const settings = parseSettings(input);
    const stuck = this.db
      .prepare("SELECT 1 FROM bookings WHERE status = 'booked' AND date >= ? AND bay > ?")
      .get(this.clock().date, settings.bays);
    if (stuck) throw new BookingError('В лишних боксах есть будущие записи. Сначала завершите или отмените их', 409);
    this.db
      .prepare('INSERT INTO settings (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
      .run(JSON.stringify(settings));
    this.shop = { ...this.shop, ...settings };
    return pickSettings(this.shop);
  }

  /** Что происходит в боксах прямо сейчас и когда ближайшее свободное время. */
  live() {
    const now = this.clock();
    const hours = this.shop.hours[weekdayOf(now.date)];
    const today = this.day(now.date);
    const shortest = this.shop.services.reduce((a, b) => (b.minutes < a.minutes ? b : a));
    let nearest: { date: string; start: number } | null = null;
    for (const { date } of this.days()) {
      const start = this.slots(shortest.id, date)[0];
      if (start === undefined) continue;
      nearest = { date, start };
      break;
    }
    return {
      today: now.date,
      open: Boolean(hours && now.minutes >= hours.open && now.minutes < hours.close),
      bays: Array.from({ length: this.shop.bays }, (_, i) => {
        const job = today.find(
          (b) => b.bay === i + 1 && b.status === 'booked' && b.start_min <= now.minutes && b.end_min > now.minutes,
        );
        return { busyUntil: job?.end_min ?? null };
      }),
      nearest,
    };
  }

  /** Номер свободного бокса на интервал или null. */
  private freeBay(taken: Booking[], start: number, end: number): number | null {
    for (let bay = 1; bay <= this.shop.bays; bay++) {
      const busy = taken.some(
        (b) => b.bay === bay && b.status !== 'cancelled' && b.start_min < end && b.end_min > start,
      );
      if (!busy) return bay;
    }
    return null;
  }

  slots(serviceId: unknown, date: unknown): number[] {
    const service = this.service(serviceId);
    if (!isDate(date)) throw new BookingError('Неверная дата');
    const now = this.clock();
    const hours = this.shop.hours[weekdayOf(date)];
    if (!hours || date < now.date || date >= addDays(now.date, this.shop.daysAhead)) return [];

    const taken = this.day(date);
    const result: number[] = [];
    for (let t = hours.open; t + service.minutes <= hours.close; t += this.shop.slotStep) {
      if (date === now.date && t <= now.minutes) continue;
      if (this.freeBay(taken, t, t + service.minutes) !== null) result.push(t);
    }
    return result;
  }

  /** Сколько свободных окон на каждый день для выбранной работы. */
  freeByDay(serviceId: unknown): { date: string; free: number }[] {
    return this.days().map(({ date }) => ({ date, free: this.slots(serviceId, date).length }));
  }

  create(input: NewBooking, options: CreateOptions): Booking {
    const service = this.service(input.serviceId);
    const name = text(input.name, 'Укажите имя', 60);
    const car = text(input.car, 'Укажите машину', 80);
    const phone = normalizePhone(input.phone);
    const { date, start } = input;
    if (!isDate(date)) throw new BookingError('Выберите день');
    if (typeof start !== 'number' || !Number.isInteger(start)) throw new BookingError('Выберите время');
    const end = start + service.minutes;

    // Проверка и вставка идут в одной транзакции, чтобы двое не заняли один бокс.
    this.db.exec('BEGIN IMMEDIATE');
    let booking: Booking;
    try {
      const allowed = options.allowPast || this.slots(service.id, date).includes(start);
      const bay = allowed ? this.freeBay(this.day(date), start, end) : null;
      if (bay === null) throw new BookingError('Это время уже занято. Выберите другое', 409);

      const soon = minutesBetween(this.clock(), { date, minutes: start }) <= REMIND_BEFORE;
      booking = this.db
        .prepare(
          `INSERT INTO bookings
             (token, service_id, service_title, price, date, start_min, end_min, bay, name, phone, car, source, chat_id, reminded)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .get(
          randomBytes(16).toString('hex'), service.id, service.title, service.price, date, start, end, bay,
          name, phone, car, options.source, options.chatId ?? null, soon ? 1 : 0,
        ) as unknown as Booking;
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.emit({ type: 'created', booking });
    return booking;
  }

  byToken(token: string): Booking {
    const row = this.db.prepare('SELECT * FROM bookings WHERE token = ?').get(token);
    if (!row) throw new BookingError('Запись не найдена', 404);
    return row as unknown as Booking;
  }

  upcomingForChat(chatId: number): Booking[] {
    const now = this.clock();
    return this.db
      .prepare(
        `SELECT * FROM bookings WHERE chat_id = ? AND status = 'booked'
         AND (date > ? OR (date = ? AND start_min > ?)) ORDER BY date, start_min`,
      )
      .all(chatId, now.date, now.date, now.minutes) as unknown as Booking[];
  }

  cancelByClient(token: string): Booking {
    const current = this.byToken(token);
    if (current.status !== 'booked') throw new BookingError('Эту запись уже нельзя отменить', 409);
    if (minutesBetween(this.clock(), { date: current.date, minutes: current.start_min }) <= 0) {
      throw new BookingError('Время записи уже наступило. Позвоните в сервис', 409);
    }
    const booking = this.changeStatus(current.id, 'cancelled');
    this.emit({ type: 'cancelled_by_client', booking });
    return booking;
  }

  /** Статус ставит владелец. */
  setStatus(id: number, status: unknown): Booking {
    const booking = this.changeStatus(id, status);
    if (booking.status === 'cancelled') this.emit({ type: 'cancelled_by_owner', booking });
    return booking;
  }

  isOver(b: Booking): boolean {
    return minutesBetween(this.clock(), { date: b.date, minutes: b.end_min }) <= 0;
  }

  private changeStatus(id: number, status: unknown): Booking {
    const current = this.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id) as unknown as Booking | undefined;
    if (!current) throw new BookingError('Запись не найдена', 404);
    if (!TRANSITIONS[current.status].includes(status as Status)) {
      throw new BookingError('Такой статус поставить нельзя', 409);
    }
    return this.db
      .prepare('UPDATE bookings SET status = ? WHERE id = ? RETURNING *')
      .get(status as Status, id) as unknown as Booking;
  }

  /** Записи из Telegram, о которых пора напомнить. */
  dueReminders(): Booking[] {
    const now = this.clock();
    const rows = this.db
      .prepare(
        `SELECT * FROM bookings WHERE chat_id IS NOT NULL AND status = 'booked' AND reminded = 0
         AND date BETWEEN ? AND ?`,
      )
      .all(now.date, addDays(now.date, 1)) as unknown as Booking[];
    return rows.filter((b) => {
      const left = minutesBetween(now, { date: b.date, minutes: b.start_min });
      return left > 0 && left <= REMIND_BEFORE;
    });
  }

  markReminded(id: number) {
    this.db.prepare('UPDATE bookings SET reminded = 1 WHERE id = ?').run(id);
  }
}

export function normalizePhone(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  const digits = raw.replace(/\D/g, '');
  if (!/^[+\d\s().-]+$/.test(raw) || digits.length < 9 || digits.length > 15) {
    throw new BookingError('Проверьте номер телефона');
  }
  return (raw.startsWith('+') ? '+' : '') + digits;
}
