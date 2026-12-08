// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Copies text. The Clipboard API only works on HTTPS or localhost, and a LAN instance on plain
 * HTTP is neither, so this falls back to selecting the text and the older copy command. The text
 * it selects is put inside the open dialog, if any, so a modal's focus trap doesn't take it away.
 */
export async function copyText(text: string, field?: HTMLInputElement | null): Promise<boolean> {
  try {
    if (window.isSecureContext && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through
  }
  const input =
    field ??
    Object.assign(document.createElement('textarea'), {
      value: text,
      readOnly: true,
      ariaHidden: 'true',
    });
  if (!field) {
    Object.assign(input.style, { position: 'fixed', top: '0', left: '0', opacity: '0' });
    const host = document.activeElement?.closest('[role="dialog"], [role="alertdialog"]');
    (host ?? document.body).append(input);
  }
  input.focus();
  input.select();
  let ok: boolean;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  if (!field) input.remove();
  return ok;
}
