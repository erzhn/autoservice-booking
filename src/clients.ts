import type { Booking, Bookings } from './booking.ts';
import { BookingError } from './errors.ts';

export interface Client {
  key: string;
  name: string;
  phone: string;
  cars: string[];
  visits: number;
  spent: number;
  missed: number;
  last: string;
  note: string;
}

// Один человек может написать номер как +7…, 8… или без кода, поэтому сравниваем последние 9 цифр.
const KEY = 'substr(phone, -9)';

const SELECT = `
  SELECT ${KEY} AS key, name, phone, MAX(date || printf('%04d', start_min)) AS latest,
    json_group_array(DISTINCT car) AS cars,
    SUM(status = 'done') AS visits,
    SUM(CASE WHEN status = 'done' THEN price ELSE 0 END) AS spent,
    SUM(status = 'no_show') AS missed,
    COALESCE((SELECT note FROM client_notes WHERE client_notes.key = substr(bookings.phone, -9)), '') AS note
  FROM bookings`;

/** Клиенты не хранятся отдельно: они собираются из записей и не могут с ними разойтись. */
const toClient = ({ latest, cars, ...row }: any): Client => ({ ...row, last: latest.slice(0, 10), cars: JSON.parse(cars) });

/** Номер целиком или его часть. Код страны (+7 или 8) в записи и в поиске может отличаться. */
function phoneMatches(client: Client, digits: string) {
  const phone = client.phone.replace(/\D/g, '');
  return phone.includes(digits) || client.key === digits.slice(-9)
    || (/^[78]\d/.test(digits) && phone.replace(/^[78]/, '').startsWith(digits.slice(1)));
}

export function listClients(bookings: Bookings, query = ''): { total: number; clients: Client[] } {
  const all = bookings.db.prepare(`${SELECT} GROUP BY ${KEY} ORDER BY latest DESC`).all().map(toClient);
  // Фильтруем здесь: LIKE в SQLite различает регистр кириллицы.
  const words = query.trim().toLocaleLowerCase('ru');
  const digits = /^[+\d\s().-]+$/.test(words) ? words.replace(/\D/g, '') : '';
  const found = all.filter((c) => {
    const text = [c.name, ...c.cars, c.phone].join('\n').toLocaleLowerCase('ru');
    return digits ? phoneMatches(c, digits) || text.includes(words) : words.split(/\s+/).every((word) => text.includes(word));
  });
  return { total: found.length, clients: found.slice(0, 100) };
}

export function getClient(bookings: Bookings, key: string): { client: Client; history: Booking[] } {
  const row = bookings.db.prepare(`${SELECT} WHERE ${KEY} = ? GROUP BY ${KEY}`).get(key);
  if (!row) throw new BookingError('Клиент не найден', 404);
  const history = bookings.db
    .prepare(`SELECT * FROM bookings WHERE ${KEY} = ? ORDER BY date DESC, start_min DESC`)
    .all(key) as unknown as Booking[];
  return { client: toClient(row), history };
}

export function saveNote(bookings: Bookings, key: string, value: unknown): Client {
  const note = typeof value === 'string' ? value.trim() : '';
  if (note.length > 1000) throw new BookingError('Слишком длинная заметка, максимум 1000 символов');
  getClient(bookings, key);
  bookings.db
    .prepare('INSERT INTO client_notes (key, note) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET note = excluded.note')
    .run(key, note);
  return getClient(bookings, key).client;
}
