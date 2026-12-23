export interface LocalTime {
  date: string; // YYYY-MM-DD
  minutes: number; // от полуночи
}
export type Clock = () => LocalTime;

/** Часы сервиса: не зависят от часового пояса сервера. */
export function shopClock(timeZone: string): Clock {
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' });
  return () => {
    const [date = '', time = ''] = format.format(new Date()).split(' ');
    const [h = 0, m = 0] = time.split(':').map(Number);
    return { date, minutes: h * 60 + m };
  };
}

export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** Сколько минут от a до b. */
export function minutesBetween(a: LocalTime, b: LocalTime): number {
  const days = (Date.parse(`${b.date}T00:00:00Z`) - Date.parse(`${a.date}T00:00:00Z`)) / 86_400_000;
  return days * 1440 + b.minutes - a.minutes;
}

export const formatTime = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export const formatDay = (date: string) =>
  new Intl.DateTimeFormat('ru-RU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(new Date(`${date}T00:00:00Z`));
