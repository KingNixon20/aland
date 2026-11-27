/* ALand PWA registration.
 * Only registers in a secure context (HTTPS or localhost) so local development
 * and non-secure deployments keep working without service-worker errors.
 */
(() => {
  if (!("serviceWorker" in navigator)) return;
  const secure = window.isSecureContext
    || location.protocol === "https:"
    || location.hostname === "localhost"
    || location.hostname === "127.0.0.1"
    || location.hostname === "[::1]";
  if (!secure) return;

  window.addEventListener("load", () => {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      // A new app shell was activated. Reload once so an installed PWA picks up
      // the current index.html, akea.js, and room-schema.js together instead of
      // running a mixed old/new cache.
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    });
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((error) => {
      // Registration is an enhancement; never block the app on it.
      console.warn("ALand service worker registration failed:", error);
    });
  });
})();
