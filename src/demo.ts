import type { Bookings, Source } from './booking.ts';
import type { Shop } from './config.ts';
import { BookingError } from './errors.ts';
import { addDays, weekdayOf } from './time.ts';

type Row = [service: string, start: number, source: Source];

// День для показа.
const PLAN: Row[] = [
  ['tires', 540, 'site'], ['brakes', 570, 'telegram'], ['oil', 630, 'telegram'], ['suspension', 690, 'admin'],
  ['diag', 720, 'site'], ['tires', 840, 'telegram'], ['oil', 900, 'site'], ['brakes', 960, 'admin'], ['diag', 1020, 'telegram'],
];

const PEOPLE = `Марина/Kia Rio,Олег/Toyota Camry,Тимур/Honda Fit,Андрей/Subaru Forester,Елена/Hyundai Solaris,Руслан/Lexus RX,
Светлана/Volkswagen Polo,Виктор/Lada Vesta,Алина/Mazda 3,Денис/Skoda Octavia,Ольга/Nissan Juke,Павел/Ford Focus,Ирина/Kia Sportage,
Максим/BMW 320,Наталья/Toyota RAV4,Артур/Audi A4,Юлия/Hyundai Creta,Игорь/Mitsubishi Outlander,Камила/Chevrolet Cruze,Роман/Lada Granta,
Дарья/Renault Duster,Станислав/Mazda CX-5,Вера/Opel Astra,Кирилл/Honda CR-V,Полина/Suzuki Vitara,Борис/УАЗ Патриот,Лилия/Kia Ceed,
Георгий/Toyota Corolla,Анна/Peugeot 308,Фёдор/Nissan X-Trail,Диана/Haval Jolion,Степан/Volvo XC60,Жанна/Geely Coolray,Антон/Lexus ES,
Эльвира/Citroen C4,Григорий/Subaru Outback`.replace(/\n/g, '').split(',').map((s) => s.split('/') as [string, string]);

const CLIENTS = 420;

/** Генератор с постоянным зерном: демо каждый раз одинаковое. */
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

/** Стирает всё, что оставили посетители, и заполняет демо заново. */
export function resetDemo(bookings: Bookings, shop: Shop) {
  bookings.db.exec('DELETE FROM bookings; DELETE FROM client_notes; DELETE FROM settings;');
  bookings.shop = shop;
  seedDemo(bookings);
}

/** Вымышленные записи за полгода, чтобы расписание и аналитика не были пустыми. */
export function seedDemo(bookings: Bookings) {
  const now = bookings.clock();
  const next = random(12);
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const add = (serviceId: string, date: string, start: number, person: number, source: Source) => {
    const round = Math.floor(person / PEOPLE.length);
    const [name] = PEOPLE[person % PEOPLE.length]!;
    const [, car] = PEOPLE[(person + round * 5) % PEOPLE.length]!;
    const phone = `+70000000${String(person).padStart(3, '0')}`;
    return bookings.create({ serviceId, date, start, name, car, phone }, { source, allowPast: true });
  };

  for (let offset = -185; offset < -1; offset++) {
    const date = addDays(now.date, offset);
    const hours = bookings.shop.hours[weekdayOf(date)];
    if (!hours) continue;
    const demand = 0.5 + (offset + 185) / 800 + (weekdayOf(date) >= 5 ? 0.15 : 0);
    for (let t = hours.open; t < hours.close; t += 60) {
      for (let bay = 0; bay < bookings.shop.bays; bay++) {
        const service = bookings.service(pick(['oil', 'oil', 'oil', 'tires', 'tires', 'diag', 'diag', 'brakes', 'suspension']));
        if (next() > demand || t + service.minutes > hours.close) continue;
        // Степень делает часть клиентов постоянными.
        const person = Math.floor(next() ** 1.2 * CLIENTS);
        const source = pick<Source>(['site', 'site', 'telegram', 'telegram', 'telegram', 'admin']);
        try {
          const { id } = add(service.id, date, t, person, source);
          const fate = next();
          bookings.setStatus(id, fate < 0.05 ? 'cancelled' : fate < 0.12 ? 'no_show' : 'done');
        } catch (error) {
          if (!(error instanceof BookingError)) throw error; // бокс занят предыдущей работой
        }
      }
    }
  }

  for (let offset = -1; offset <= 4; offset++) {
    const date = addDays(now.date, offset);
    const hours = bookings.shop.hours[weekdayOf(date)];
    if (!hours) continue;
    PLAN.forEach(([serviceId, start, source], i) => {
      if (start < hours.open || start + bookings.service(serviceId).minutes > hours.close) return;
      if (offset > 0 && (i + offset) % 3 === 0) return;
      const booking = add(serviceId, date, start, i + (offset + 1) * PLAN.length, source);
      const past = date < now.date || (date === now.date && booking.end_min <= now.minutes);
      if (past) bookings.setStatus(booking.id, i === 4 ? 'no_show' : 'done');
    });
  }
}
