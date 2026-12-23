import { shop } from '../src/config.ts';
import { Bookings } from '../src/booking.ts';
import type { LocalTime } from '../src/time.ts';

export const MONDAY = '2026-06-01';
export const SUNDAY = '2026-06-07';

/** Сервис с управляемыми часами: понедельник, 08:00. */
export function setup() {
  const now: LocalTime = { date: MONDAY, minutes: 8 * 60 };
  const bookings = new Bookings({ ...shop, bays: 2 }, () => ({ ...now }));
  return { bookings, now };
}

export const request = (over = {}) => ({
  serviceId: 'tires', date: MONDAY, start: 600, name: 'Иван', phone: '+7 (000) 123-45-67', car: 'Kia Rio', ...over,
});
