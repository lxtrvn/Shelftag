// Standalone compatibility shims for Putty runtime hooks
import React, { useState, useEffect, useRef } from 'react';

export function useSyncedValue(key, defaultValue) {
  const [val, setVal] = useState(() => {
    try {
      const saved = localStorage.getItem('_putty_synced_' + key);
      return saved ? JSON.parse(saved) : defaultValue;
    } catch {
      return defaultValue;
    }
  });

  const update = (next) => {
    setVal((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      try {
        localStorage.setItem('_putty_synced_' + key, JSON.stringify(resolved));
      } catch (err) {
        console.warn('Sync storage failed:', err);
      }
      return resolved;
    });
  };

  return [val, update];
}

export function useSyncedText(key, defaultValue = '') {
  const [text, setText] = useState(() => {
    try {
      const saved = localStorage.getItem('_putty_text_' + key);
      return saved !== null ? saved : defaultValue;
    } catch {
      return defaultValue;
    }
  });

  const update = (next) => {
    setText((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      try {
        localStorage.setItem('_putty_text_' + key, resolved);
      } catch (err) {
        console.warn('Text storage failed:', err);
      }
      return resolved;
    });
  };

  return [text, update];
}

export function useLocalStorage(key, defaultValue) {
  const [val, setVal] = useState(() => {
    try {
      const saved = localStorage.getItem('_putty_' + key);
      return saved ? JSON.parse(saved) : defaultValue;
    } catch {
      return defaultValue;
    }
  });

  const update = (next) => {
    setVal((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      try {
        localStorage.setItem('_putty_' + key, JSON.stringify(resolved));
      } catch (err) {
        console.warn('Local storage failed:', err);
      }
      return resolved;
    });
  };

  return [val, update];
}

export function usePresence() {
  return {
    users: [
      {
        id: 'local_user',
        name: 'Local Developer',
        color: { bg: 'hsl(199, 89%, 48%)', fg: '#ffffff' },
        avatar: null,
        online: true,
      },
    ],
    self: {
      id: 'local_user',
      name: 'Local Developer',
      color: { bg: 'hsl(199, 89%, 48%)', fg: '#ffffff' },
      avatar: null,
      online: true,
    },
  };
}

export function useAssets() {
  return {
    status: 'ready',
    files: [],
    url: (key) => key,
    get: async () => ({ ok: false, error: { message: 'Asset store unavailable in static mode' } }),
    put: async () => ({ ok: false, error: { message: 'Asset store unavailable in static mode' } }),
    remove: async () => ({ ok: true, value: {} }),
  };
}

export function asset(key) {
  return key;
}
