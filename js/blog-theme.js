(() => {
  'use strict';

  const key = 'os-blog-theme';
  const defaultTheme = 'eye';
  const themeColors = new Map([
    ['light', '#ffffff'],
    ['dark', '#131b17'],
    ['eye', '#f5f6f0']
  ]);
  const root = document.documentElement;
  const selector = 'button[data-blog-theme-set]';

  function savedTheme() {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function apply(theme) {
    const selected = themeColors.has(theme) ? theme : defaultTheme;
    root.dataset.blogTheme = selected;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = themeColors.get(selected);
    for (const button of document.querySelectorAll(selector)) {
      button.setAttribute('aria-pressed', String(button.dataset.blogThemeSet === selected));
    }
  }

  if (window.self !== window.top) root.classList.add('blog-embedded');
  apply(savedTheme());

  document.addEventListener('DOMContentLoaded', () => apply(root.dataset.blogTheme), { once: true });
  document.addEventListener('click', event => {
    const button = event.target.closest?.(selector);
    const selected = button?.dataset.blogThemeSet;
    if (!themeColors.has(selected)) return;
    try {
      localStorage.setItem(key, selected);
    } catch {
      // Theme changes still apply in this document when storage is unavailable.
    }
    apply(selected);
  });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) apply(savedTheme());
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) apply(savedTheme());
  });
})();
