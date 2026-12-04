import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
// Self-hosted variable fonts so the UI looks the same on every OS and offline.
import '@fontsource-variable/inter';
import '@fontsource-variable/noto-sans-jp';
import App from './App';
import './style.css';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Push simply stays unavailable; the in-page toast still works.
    });
  });
  // A push click on an already-open tab navigates it to the new message.
  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data as { type?: unknown; url?: unknown } | null;
    if (data?.type === 'mivra:open' && typeof data.url === 'string' && data.url.startsWith('/')) {
      window.location.assign(data.url);
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>,
);
