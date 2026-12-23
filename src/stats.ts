import type { Booking, Bookings } from './booking.ts';
import { addDays, weekdayOf } from './time.ts';

export interface Totals {
  revenue: number;
  done: number;
  average: number;
  /** Доля неявок среди завершённых записей, 0–1. */
  noShow: number;
  /** Доля занятого времени боксов, 0–1. */
  load: number;
}

const share = (part: number, whole: number) => (whole ? part / whole : 0);
const length = (b: Booking) => b.end_min - b.start_min;
const sum = <T>(list: T[], value: (item: T) => number) => list.reduce((total, item) => total + value(item), 0);

/** Сколько минут работы доступно за день во всех боксах. Считается по текущему графику. */
function capacity(bookings: Bookings, date: string): number {
  const hours = bookings.shop.hours[weekdayOf(date)];
  return hours ? (hours.close - hours.open) * bookings.shop.bays : 0;
}

function totals(bookings: Bookings, dates: string[], list: Booking[]): Totals {
  const done = list.filter((b) => b.status === 'done');
  const missed = list.filter((b) => b.status === 'no_show').length;
  const revenue = sum(done, (b) => b.price);
  return {
    revenue,
    done: done.length,
    average: Math.round(share(revenue, done.length)),
    noShow: share(missed, missed + done.length),
    load: Math.min(1, share(sum(list, length), sum(dates, (d) => capacity(bookings, d)))),
  };
}

/** Сводка за последние days дней, включая сегодня, и за такой же период до них. */
export function stats(bookings: Bookings, days: number) {
  const today = bookings.clock().date;
  const range = (start: string) => Array.from({ length: days }, (_, i) => addDays(start, i));
  const dates = range(addDays(today, 1 - days));
  const before = range(addDays(today, 1 - 2 * days));
  const load = (list: string[]) => bookings.between(list[0]!, list.at(-1)!).filter((b) => b.status !== 'cancelled');
  const current = load(dates);
  const done = current.filter((b) => b.status === 'done');

  const group = (list: Booking[], key: (b: Booking) => string) =>
    [...Map.groupBy(list, key)]
      .map(([name, items]) => ({ name, count: items.length, revenue: sum(items, (b) => b.price) }))
      .sort((a, b) => b.revenue - a.revenue);

  return {
    days,
    current: totals(bookings, dates, current),
    previous: totals(bookings, before, load(before)),
    daily: dates.map((date) => ({ date, revenue: sum(done.filter((b) => b.date === date), (b) => b.price) })),
    services: group(done, (b) => b.service_title),
    sources: group(current, (b) => b.source).sort((a, b) => b.count - a.count),
    // Неделя начинается с понедельника.
    weekdays: [1, 2, 3, 4, 5, 6, 0].map((weekday) => {
      const own = dates.filter((d) => weekdayOf(d) === weekday);
      const minutes = sum(current.filter((b) => weekdayOf(b.date) === weekday), length);
      const total = sum(own, (d) => capacity(bookings, d));
      return { weekday, open: total > 0, load: Math.min(1, share(minutes, total)) };
    }),
  };
}
