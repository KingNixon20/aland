/* ALand page loader.
 *
 * The overlay markup lives in index.html so it paints before any script runs.
 * This module creeps its progress bar while the page loads, then — once the
 * window `load` event fires — holds the finished bar for HOLD_AFTER_LOAD_MS so
 * the app has a moment to settle behind it before the overlay fades away.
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
  const CREEP_TICK_MS = 140;
  // The bar never finishes on its own; the last slice is reserved for `load`.
  const CREEP_TARGET = 0.9;

  let overlay = null;
  let fill = null;
  let statusNode = null;
  let creepTimer = 0;
  let hideTimer = 0;
  let safetyTimer = 0;
  let removalTimer = 0;
  let progress = 0;
  let loaded = false;
  let hidden = false;

  function setProgress(value) {
    const next = Math.max(0, Math.min(1, value));
    progress = next;
    if (fill) fill.style.transform = `scaleX(${next.toFixed(3)})`;
  }

  function setStatus(text) {
    if (statusNode) statusNode.textContent = text;
  }

  function creep() {
    if (loaded || hidden) return;
    setProgress(progress + (CREEP_TARGET - progress) * 0.16);
  }

  function startCreep() {
    if (creepTimer || typeof window.setInterval !== "function") return;
    creepTimer = window.setInterval(creep, CREEP_TICK_MS);
  }

  function stopCreep() {
    if (!creepTimer) return;
    window.clearInterval(creepTimer);
    creepTimer = 0;
  }

  function clearTimers() {
    stopCreep();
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

  // Called on window `load`: finish the bar, then hold before fading out.
  function markLoaded() {
    if (!overlay || loaded || hidden) return;
    loaded = true;
    stopCreep();
    setProgress(1);
    setStatus("Almost home…");
    hideTimer = window.setTimeout(hide, HOLD_AFTER_LOAD_MS);
  }

  function init() {
    overlay = document.getElementById("app-loader");
    if (!overlay) return false;
    fill = overlay.querySelector("[data-app-loader-fill]");
    statusNode = overlay.querySelector("[data-app-loader-status]");
    overlay.hidden = false;
    overlay.removeAttribute("aria-hidden");
    document.body.classList.add("is-page-loading");
    setProgress(0);
    setStatus("Waking the room…");
    startCreep();
    safetyTimer = window.setTimeout(() => {
      if (loaded || hidden) return;
      loaded = true;
      stopCreep();
      setProgress(1);
      setStatus("Almost home…");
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
    progress: () => progress,
    isHidden: () => hidden,
  };

  try {
    init();
  } catch (error) {
    console.warn("ALand page loader failed:", error);
    hide();
  }
})();
