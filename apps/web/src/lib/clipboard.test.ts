// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText } from './clipboard.js';

// On plain HTTP (a LAN instance) there's no Clipboard API: copying falls back to selecting the text
// and the older copy command, inside the open dialog so its focus trap can't take the selection.

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('copyText', () => {
  it('falls back to the copy command without the Clipboard API, inside the open dialog', async () => {
    vi.stubGlobal('isSecureContext', false);
    const dialog = Object.assign(document.createElement('div'), { role: 'dialog' });
    dialog.setAttribute('role', 'dialog');
    const button = document.createElement('button');
    dialog.append(button);
    document.body.append(dialog);
    button.focus();
    let copied: { text: string; inDialog: boolean } | null = null;
    document.execCommand = vi.fn(() => {
      const el = document.activeElement as HTMLTextAreaElement;
      copied = { text: el.value, inDialog: dialog.contains(el) };
      return true;
    });
    expect(await copyText('fsc_token')).toBe(true);
    expect(copied).toEqual({ text: 'fsc_token', inDialog: true });
    expect(dialog.querySelector('textarea')).toBeNull();
  });

  it('says when it couldn’t', async () => {
    vi.stubGlobal('isSecureContext', false);
    document.execCommand = vi.fn(() => false);
    expect(await copyText('x')).toBe(false);
  });
});
