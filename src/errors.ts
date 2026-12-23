/** Ошибка, текст которой можно показать пользователю. */
export class BookingError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function text(value: unknown, message: string, max: number): string {
  const clean = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!clean) throw new BookingError(message);
  if (clean.length > max) throw new BookingError(`Слишком длинный текст, максимум ${max} символов`);
  return clean;
}
