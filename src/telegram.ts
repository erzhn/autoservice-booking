import { BookingError, normalizePhone, type Booking, type BookingEvent, type Bookings } from './booking.ts';
import { clean } from './errors.ts';
import { formatDay, formatTime, isDate } from './time.ts';

export type Api = (method: string, params: Record<string, unknown>) => Promise<any>;

interface Draft {
  serviceId: string;
  date?: string;
  start?: number;
  phone?: string;
}

interface Button {
  text: string;
  callback_data: string;
}

export function telegramApi(token: string): Api {
  return async (method, params) => {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(40_000),
    });
    const body = (await response.json()) as { ok: boolean; result: unknown; description?: string; error_code?: number };
    if (!body.ok) throw Object.assign(new Error(`Telegram ${method}: ${body.description}`), { code: body.error_code });
    return body.result;
  };
}

const rows = (buttons: Button[], perRow: number) =>
  Array.from({ length: Math.ceil(buttons.length / perRow) }, (_, i) => buttons.slice(i * perRow, (i + 1) * perRow));

/** Клиент заблокировал бота или чата нет: повторять бесполезно. */
const unreachable = (error: unknown) => [400, 403].includes((error as { code?: number }).code ?? 0);

/** Имя в Telegram бывает любым. Из-за него клиент не должен остаться без записи. */
const clientName = (name: unknown) =>
  clean(String(name ?? '')).slice(0, 60).replace(/[\ud800-\udbff]$/, '').trim() || 'Клиент'; // не режем эмодзи пополам

export class Bot {
  bookings: Bookings;
  api: Api;
  ownerChat: number | null;
  drafts = new Map<number, Draft>();
  reminding = false;
  /** Отмены, о которых не удалось сообщить клиенту. Повторяем раз в минуту. */
  unsent = new Set<Booking>();

  constructor(bookings: Bookings, api: Api, ownerChat: number | null = null) {
    this.bookings = bookings;
    this.api = api;
    this.ownerChat = ownerChat;
    bookings.onEvent((event) => {
      if (event.type === 'cancelled_by_owner') return void this.notifyClient(event.booking);
      this.notifyOwner(event).catch((error) => console.error('Не удалось уведомить владельца:', error.message));
    });
  }

  private send(chat: number, text: string, markup?: object) {
    return this.api('sendMessage', { chat_id: chat, text, ...(markup && { reply_markup: markup }) });
  }

  private describe(b: Booking) {
    return `${b.service_title}\n${formatDay(b.date)}, ${formatTime(b.start_min)}, бокс ${b.bay}\n${b.car}`;
  }

  private async notifyOwner({ type, booking }: BookingEvent) {
    // О записях, которые владелец внёс сам, не сообщаем.
    if (this.ownerChat === null || booking.source === 'admin') return;
    const title = type === 'created' ? 'Новая запись' : 'Клиент отменил запись';
    await this.send(this.ownerChat, `${title}\n\n${this.describe(booking)}\n${booking.name}, ${booking.phone}`);
  }

  private async notifyClient(b: Booking) {
    this.unsent.delete(b);
    // Прошедшие записи владелец отменяет, чтобы навести порядок: клиенту это знать не нужно.
    if (b.chat_id === null || this.bookings.isOver(b)) return;
    try {
      await this.send(b.chat_id, `Сервис отменил вашу запись.\n\n${this.describe(b)}\n\nВыбрать другое время: /start\nТелефон сервиса: ${this.bookings.shop.phone}`);
    } catch (error) {
      console.error('Клиент не узнал об отмене:', (error as Error).message);
      if (!unreachable(error)) this.unsent.add(b);
    }
  }

  async retryCancellations() {
    for (const b of [...this.unsent]) await this.notifyClient(b);
  }

  async handle(update: any): Promise<void> {
    const query = update.callback_query;
    const message = update.message;
    const chat: number | undefined = query?.message?.chat.id ?? message?.chat.id;
    if (chat === undefined) return;
    try {
      if (query) {
        await this.api('answerCallbackQuery', { callback_query_id: query.id });
        await this.onButton(chat, String(query.data ?? ''));
      } else {
        await this.onMessage(chat, message);
      }
    } catch (error) {
      if (!(error instanceof BookingError)) throw error;
      await this.send(chat, error.message);
      // Пока клиент думал, время заняли: сразу показываем свободное.
      const draft = this.drafts.get(chat);
      if (error.status === 409 && draft?.date) await this.askTime(chat, draft);
    }
  }

  private async onMessage(chat: number, message: any) {
    const text: string = (message.text ?? '').trim();
    if (text === '/id') return this.send(chat, `Номер этого чата: ${chat}`);
    if (text === '/my') return this.showBookings(chat);
    if (text.startsWith('/')) return this.askService(chat);

    const draft = this.drafts.get(chat);
    if (!draft || draft.start === undefined) return this.askService(chat);

    if (!draft.phone) {
      draft.phone = normalizePhone(message.contact?.phone_number ?? text);
      return this.send(chat, 'Какая у вас машина? Напишите марку, модель и номер.', { remove_keyboard: true });
    }
    const booking = this.bookings.create(
      { ...draft, date: draft.date, start: draft.start, phone: draft.phone, name: clientName(message.from?.first_name), car: text },
      { source: 'telegram', chatId: chat },
    );
    this.drafts.delete(chat);
    const promise = booking.reminded ? '' : 'Напомню за два часа. '; // до визита меньше двух часов
    return this.send(chat, `Вы записаны.\n\n${this.describe(booking)}\n\n${promise}Посмотреть или отменить: /my`);
  }

  private async onButton(chat: number, data: string) {
    const [action, value = '', minutes] = data.split(':');
    if (action === 'cancel') {
      const booking = this.bookings.upcomingForChat(chat).find((b) => String(b.id) === value);
      if (!booking) throw new BookingError('Запись не найдена', 404);
      this.bookings.cancelByClient(booking.token);
      return this.send(chat, 'Запись отменена. Новая запись: /start');
    }
    if (action === 'service') {
      const draft: Draft = { serviceId: this.bookings.service(value).id };
      this.drafts.set(chat, draft);
      return this.askDay(chat, draft);
    }
    const draft = this.drafts.get(chat);
    if (!draft) return this.askService(chat);
    if (action === 'day' && isDate(value)) {
      draft.date = value;
      return this.askTime(chat, draft);
    }
    if (action === 'time') {
      // В кнопках прежней версии нет даты: показываем свежий список.
      if (!isDate(value)) return draft.date ? this.askTime(chat, draft) : this.askDay(chat, draft);
      draft.date = value;
      draft.start = Number(minutes);
      draft.phone = undefined;
      return this.send(chat, 'Оставьте телефон: нажмите кнопку или напишите номер.', {
        keyboard: [[{ text: 'Отправить мой номер', request_contact: true }]],
        resize_keyboard: true,
        one_time_keyboard: true,
      });
    }
  }

  private askService(chat: number) {
    this.drafts.delete(chat);
    const { services, currency, name } = this.bookings.shop;
    const buttons = services.map((s) => ({ text: `${s.title}, ${s.price} ${currency}`, callback_data: `service:${s.id}` }));
    return this.send(chat, `Автосервис «${name}». На что вас записать?`, { inline_keyboard: rows(buttons, 1) });
  }

  private askDay(chat: number, draft: Draft) {
    const buttons = this.bookings.days()
      .filter((d) => d.open && this.bookings.slots(draft.serviceId, d.date).length > 0)
      .slice(0, 9)
      .map((d) => ({ text: formatDay(d.date), callback_data: `day:${d.date}` }));
    if (!buttons.length) return this.send(chat, `Свободного времени нет. Позвоните нам: ${this.bookings.shop.phone}`);
    return this.send(chat, 'Выберите день', { inline_keyboard: rows(buttons, 3) });
  }

  private askTime(chat: number, draft: Draft) {
    draft.start = undefined;
    draft.phone = undefined;
    const slots = this.bookings.slots(draft.serviceId, draft.date);
    if (!slots.length) return this.askDay(chat, draft);
    const buttons = slots.map((t) => ({ text: formatTime(t), callback_data: `time:${draft.date}:${t}` }));
    return this.send(chat, `Свободное время, ${formatDay(draft.date!)}`, { inline_keyboard: rows(buttons, 4) });
  }

  private async showBookings(chat: number) {
    const list = this.bookings.upcomingForChat(chat);
    if (!list.length) return this.send(chat, 'Предстоящих записей нет. Записаться: /start');
    for (const b of list) {
      await this.send(chat, this.describe(b), {
        inline_keyboard: [[{ text: 'Отменить запись', callback_data: `cancel:${b.id}` }]],
      });
    }
  }

  async sendReminders() {
    if (this.reminding) return; // прошлая отправка ещё идёт
    this.reminding = true;
    try {
      for (const b of this.bookings.dueReminders()) {
        try {
          await this.send(b.chat_id!, `Напоминаем: сегодня в ${formatTime(b.start_min)} ждём вас.\n\n${this.describe(b)}\n\nНе получается? Отмените: /my`);
        } catch (error) {
          console.error('Напоминание не отправлено:', (error as Error).message);
          if (!unreachable(error)) continue; // попробуем через минуту
        }
        this.bookings.markReminded(b.id);
      }
    } finally {
      this.reminding = false;
    }
  }

  async run() {
    setInterval(() => {
      void this.sendReminders();
      void this.retryCancellations();
    }, 60_000).unref();
    let offset = 0;
    while (true) {
      try {
        const updates = await this.api('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'callback_query'] });
        for (const update of updates) {
          offset = update.update_id + 1;
          await this.handle(update).catch((error) => console.error('Ошибка бота:', error.message));
        }
      } catch (error) {
        console.error('Нет связи с Telegram:', (error as Error).message);
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
  }
}
