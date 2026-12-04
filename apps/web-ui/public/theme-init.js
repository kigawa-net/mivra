/* Apply the saved theme before the first paint to avoid a light flash.
 * Kept as an external file so the enforced `script-src 'self'` CSP allows it. */
(function () {
  try {
    var mode = localStorage.getItem('mivra-theme') || 'system';
    var dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    var theme = mode === 'system' ? (dark ? 'dark' : 'light') : mode;
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  } catch (e) {
    /* localStorage may be unavailable; fall back to the CSS default. */
  }
})();
