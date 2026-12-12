// SPDX-License-Identifier: AGPL-3.0-only
/** Open a short-lived signed URL (the server sets Content-Disposition: attachment). */
export function openSignedUrl(url: string): void {
  window.location.assign(url);
}
