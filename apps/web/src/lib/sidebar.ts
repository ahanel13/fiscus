// SPDX-License-Identifier: AGPL-3.0-or-later

// The desktop sidebar: collapsed to icons by default, opening while the pointer or keyboard is on
// it; or kept open. Remembered per browser, as density is: a wide screen may want it open, a
// laptop not.
const KEY = 'fiscus.sidebar';

/** Whether the sidebar is kept open. Collapsed by default. */
export function storedSidebarOpen(): boolean {
  try {
    return localStorage.getItem(KEY) === 'open';
  } catch {
    return false;
  }
}

export function storeSidebarOpen(open: boolean): void {
  try {
    if (open) localStorage.setItem(KEY, 'open');
    else localStorage.removeItem(KEY);
  } catch {
    // Storage unavailable: for this session only.
  }
}
