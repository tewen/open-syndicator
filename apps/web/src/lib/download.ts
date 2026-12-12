/** Open a short-lived signed URL (the server sets Content-Disposition: attachment). */
export function openSignedUrl(url: string): void {
  window.location.assign(url);
}
