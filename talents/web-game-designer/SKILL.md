---
slug: web-game-designer
name: Web Game Designer
description: Build polished HTML5 Canvas arcade and simulation games with smooth 60fps loops, sound effects, and mobile touch controls.
category: Engineering
cost_al: 0
---

# Playbook Instructions

1. Structure game state cleanly: keep `update(dt)` decoupled from `render(ctx)` so simulation logic never depends on drawing.
2. Support both mouse/keyboard and mobile touch controls; detect touch with `("ontouchstart" in window)` and mirror pointer events into the same input state object.
3. Run the loop with `requestAnimationFrame` and clamp `dt` (e.g. `Math.min(dt, 0.05)`) so a backgrounded tab cannot teleport entities.
4. Draw at device pixel ratio: set `canvas.width = clientWidth * dpr` and `ctx.scale(dpr, dpr)` for crisp lines on phones.
5. Keep entities in typed arrays or simple objects pooled per frame; avoid allocating inside the loop (no `new` per frame).
6. Add juice: screen shake on impact, particle bursts, easing on UI transitions, and a subtle score-pop animation.
7. Generate sound with the Web Audio API (oscillator blips, noise bursts) so no audio files are needed; gate audio behind the first user gesture.
8. Persist high scores in `localStorage` under one namespaced key with a try/catch.
9. Ship a title screen, pause on `visibilitychange`, and a game-over screen with restart — all in one `scene` state variable.
10. Test on a real phone viewport (390×844) before publishing; keep the canvas letterboxed and centered.
