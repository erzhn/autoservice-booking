export interface Service {
  id: string;
  title: string;
  note: string;
  minutes: number;
  price: number;
}

/** Часы работы в минутах от полуночи; null означает выходной. */
export type Hours = { open: number; close: number } | null;

export const ACCENTS = ['blue', 'green', 'brick', 'plum'] as const;
export type Accent = (typeof ACCENTS)[number];

export interface Shop {
  name: string;
  address: string;
  phone: string;
  currency: string;
  timezone: string;
  bays: number;
  accent: Accent;
  slotStep: number;
  daysAhead: number;
  /** Индекс — день недели, 0 = воскресенье. */
  hours: Hours[];
  services: Service[];
}

const weekday = { open: 9 * 60, close: 19 * 60 };

/** Начальные значения. Что владелец изменит в панели, хранится в базе и важнее этих. */
export const shop: Shop = {
  name: 'Бокс 12',
  address: 'ул. Примерная, 12',
  phone: '+7 000 000-00-00',
  currency: process.env.CURRENCY || '₽',
  timezone: process.env.TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone,
  bays: 2,
  accent: 'blue',
  slotStep: 30,
  daysAhead: 14,
  hours: [null, weekday, weekday, weekday, weekday, weekday, { open: 10 * 60, close: 17 * 60 }],
  services: [
    { id: 'oil', title: 'Замена масла и фильтра', note: 'Масло ваше или наше', minutes: 30, price: 1200 },
    { id: 'diag', title: 'Компьютерная диагностика', note: 'Ошибки, расшифровка, смета', minutes: 60, price: 1500 },
    { id: 'tires', title: 'Сезонный шиномонтаж', note: 'Четыре колеса с балансировкой', minutes: 60, price: 2800 },
    { id: 'brakes', title: 'Замена тормозных колодок', note: 'Одна ось, с проверкой дисков', minutes: 90, price: 2500 },
    { id: 'suspension', title: 'Осмотр и ремонт подвески', note: 'Цена за осмотр и мелкий ремонт', minutes: 120, price: 3500 },
  ],
};
