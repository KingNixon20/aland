/* ALand page loader.
 *
 * The overlay markup lives in index.html so it paints before any script runs.
 * Once the window `load` event fires this module holds the plain "Loading"
 * screen for HOLD_AFTER_LOAD_MS before fading it away, so the app has a moment
 * to settle behind the drifting bubbles.
 *
 * A safety timer removes the overlay even when `load` never arrives (a font or
 * the 3D room import can hang on a bad connection), so a slow network can never
 * trap the app behind the loader.
 */
(() => {
  // "3 seconds after load" plus a little extra breathing room.
  const HOLD_AFTER_LOAD_MS = 4000;
  const SAFETY_TIMEOUT_MS = 15000;
  const FADE_MS = 520;

  let overlay = null;
  let hideTimer = 0;
  let safetyTimer = 0;
  let removalTimer = 0;
  let loaded = false;
  let hidden = false;

  function clearTimers() {
    window.clearTimeout(hideTimer);
    window.clearTimeout(safetyTimer);
    window.clearTimeout(removalTimer);
    hideTimer = 0;
    safetyTimer = 0;
    removalTimer = 0;
  }

  function hide() {
    if (!overlay || hidden) return;
    hidden = true;
    clearTimers();
    overlay.classList.add("is-done");
    overlay.setAttribute("aria-hidden", "true");
    document.body.classList.remove("is-page-loading");
    // Let the fade play, then take the overlay out of layout and tab order.
    removalTimer = window.setTimeout(() => {
      overlay.hidden = true;
    }, FADE_MS);
  }

  // Called on window `load`: hold the finished screen, then fade out.
  function markLoaded() {
    if (!overlay || loaded || hidden) return;
    loaded = true;
    hideTimer = window.setTimeout(hide, HOLD_AFTER_LOAD_MS);
  }

  function init() {
    overlay = document.getElementById("app-loader");
    if (!overlay) return false;
    overlay.hidden = false;
    overlay.removeAttribute("aria-hidden");
    document.body.classList.add("is-page-loading");
    safetyTimer = window.setTimeout(() => {
      if (loaded || hidden) return;
      loaded = true;
      hide();
    }, SAFETY_TIMEOUT_MS);
    if (document.readyState === "complete") {
      markLoaded();
    } else {
      window.addEventListener("load", markLoaded, { once: true });
    }
    return true;
  }

  window.ALandPageLoader = {
    init,
    markLoaded,
    hide,
    holdMs: HOLD_AFTER_LOAD_MS,
    safetyMs: SAFETY_TIMEOUT_MS,
    isHidden: () => hidden,
  };

  try {
    init();
  } catch (error) {
    console.warn("ALand page loader failed:", error);
    hide();
  }
})();
