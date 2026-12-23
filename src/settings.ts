import { randomBytes } from 'node:crypto';
import { ACCENTS, type Accent, type Hours, type Service, type Shop } from './config.ts';
import { BookingError, text } from './errors.ts';

/** То, что владелец меняет сам. Остальное задаёт разработчик в config.ts. */
export type Settings = Pick<Shop, 'name' | 'address' | 'phone' | 'bays' | 'accent' | 'hours' | 'services'>;

export const pickSettings = ({ name, address, phone, bays, accent, hours, services }: Shop): Settings =>
  ({ name, address, phone, bays, accent, hours, services });

function whole(value: unknown, min: number, max: number, message: string, step = 1): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max || value % step) {
    throw new BookingError(message);
  }
  return value;
}

function parseHours(value: any): Hours {
  if (value === null) return null;
  const message = 'Проверьте часы работы: закрытие должно быть позже открытия';
  const open = whole(value?.open, 0, 1410, message, 30);
  return { open, close: whole(value?.close, open + 30, 1440, message, 30) };
}

function parseService(value: any): Service {
  const title = text(value?.title, 'Укажите название каждой работы', 60);
  return {
    id: typeof value.id === 'string' && /^[a-z0-9]{1,24}$/.test(value.id) ? value.id : randomBytes(6).toString('hex'),
    title,
    note: typeof value.note === 'string' && value.note.trim() ? text(value.note, '', 80) : '',
    minutes: whole(value.minutes, 30, 600, `Проверьте длительность: ${title}`, 30),
    price: whole(value.price, 0, 10_000_000, `Проверьте цену: ${title}`),
  };
}

/** Номер показываем как написан, но по нему должно быть можно позвонить. */
function parsePhone(value: unknown): string {
  const phone = text(value, 'Укажите телефон', 24);
  if (!/^[+\d\s().-]+$/.test(phone) || phone.replace(/\D/g, '').length < 5) {
    throw new BookingError('Проверьте телефон: нужны цифры, например +7 000 000-00-00');
  }
  return phone;
}

export function parseSettings(input: Record<string, any>): Settings {
  if (!Array.isArray(input.hours) || input.hours.length !== 7) throw new BookingError('Проверьте часы работы');
  if (!Array.isArray(input.services) || !input.services.length) throw new BookingError('Нужна хотя бы одна работа');
  if (input.services.length > 40) throw new BookingError('Слишком много работ, максимум 40');
  if (!ACCENTS.includes(input.accent)) throw new BookingError('Выберите цвет из списка');
  const services = input.services.map(parseService);
  if (new Set(services.map((s: Service) => s.id)).size !== services.length) throw new BookingError('Работы повторяются');
  return {
    name: text(input.name, 'Укажите название', 40),
    address: text(input.address, 'Укажите адрес', 120),
    phone: parsePhone(input.phone),
    bays: whole(input.bays, 1, 6, 'Боксов может быть от 1 до 6'),
    accent: input.accent as Accent,
    hours: input.hours.map(parseHours),
    services,
  };
}
