/** Создаёт элемент. Текст вставляется безопасно, без разбора HTML. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

export const $ = (id) => document.getElementById(id);

export async function api(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new Error('Нет связи с сервером. Попробуйте ещё раз');
  }
  const data = await response.json().catch(() => ({ error: 'Сервер ответил непонятно. Попробуйте ещё раз' }));
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}

export const time = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export const day = (date, options = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

export const money = (value, currency) => `${value.toLocaleString('ru-RU')} ${currency}`;

export function duration(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours && `${hours}\u00a0ч`, rest && `${rest}\u00a0мин`].filter(Boolean).join(' ');
}

/** Цвет запоминаем, чтобы при следующем открытии страница не мигала. */
export function setAccent(accent) {
  document.documentElement.dataset.accent = accent;
  try { localStorage.setItem('accent', accent); } catch { /* хранилище отключено */ }
}
