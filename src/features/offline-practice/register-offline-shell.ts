/** Registers the offline app-shell service worker in production builds. Optional by design: any failure keeps the app fully usable online. */
export function registerOfflineShell(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const scriptUrl = new URL('sw.js', document.baseURI).href;
    void navigator.serviceWorker.register(scriptUrl).catch(() => undefined);
  } catch { /* The app shell is an enhancement; registration must never block startup. */ }
}
