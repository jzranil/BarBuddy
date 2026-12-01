import { useSyncExternalStore } from 'react';

// App-wide font size: 'small' | 'medium' | 'large' (Settings → Appearance).
// Applied as <html data-font-size="…">; index.css scales the whole interface
// with CSS zoom, since most text sizes are set inline in px.
// Remembered per browser, like the theme (src/lib/theme.js).

const STORAGE_KEY = 'bb-font-size';
const SIZES = ['small', 'medium', 'large'];
const listeners = new Set();

function readSize() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return SIZES.includes(saved) ? saved : 'medium';
  } catch {
    return 'medium';
  }
}

let size = readSize();

function apply() {
  document.documentElement.dataset.fontSize = size;
  listeners.forEach((listener) => listener());
}

export function initFontSize() {
  apply();
}

export function setFontSize(next) {
  if (!SIZES.includes(next)) return;
  size = next;

  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Storage unavailable (private mode); the size still applies for this visit
  }

  apply();
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Returns [size, setFontSize]
export function useFontSize() {
  return [useSyncExternalStore(subscribe, () => size), setFontSize];
}
