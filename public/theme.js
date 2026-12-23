// Подключается в <head> обычным скриптом: тема нужна до первой отрисовки.
(() => {
  const root = document.documentElement;
  const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const saved = read('theme');
  if (saved === 'dark' || saved === 'light') root.dataset.theme = saved;
  root.dataset.accent = read('accent') || 'blue';

  const system = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => (root.dataset.theme ? root.dataset.theme === 'dark' : system.matches);
  const label = () => {
    for (const button of document.querySelectorAll('[data-theme-toggle]')) {
      button.querySelector('span').textContent = isDark() ? 'Светлая тема' : 'Тёмная тема';
    }
  };
  document.addEventListener('DOMContentLoaded', label);
  system.addEventListener('change', label);
  document.addEventListener('click', (event) => {
    if (!event.target.closest('[data-theme-toggle]')) return;
    root.dataset.theme = isDark() ? 'light' : 'dark';
    try { localStorage.setItem('theme', root.dataset.theme); } catch { /* хранилище отключено */ }
    label();
  });
})();
