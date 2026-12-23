/** Ошибка, текст которой можно показать пользователю. */
export class BookingError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Убирает лишние пробелы и невидимые символы: управляющие, нулевой ширины, меняющие направление текста. */
export const clean = (value: string) => value
  .replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}\u115f\u1160\u2800\u3164\uffa0]/gu, '').replace(/ +/g, ' ').trim();

export function text(value: unknown, message: string, max: number): string {
  const result = typeof value === 'string' ? clean(value) : '';
  if (!result) throw new BookingError(message);
  if (result.length > max) throw new BookingError(`Слишком длинный текст, максимум ${max} символов`);
  return result;
}
