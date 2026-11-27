/* ALand 3D home room.
 *
 * Loaded as an ES module after app.js. The scene is built from the declarative
 * state.room items; the only hardcoded geometry is the room shell itself.
 * The canvas is decorative: it never receives pointer events, and all HUD
 * controls remain ordinary DOM above it.
 */
import * as THREE from "./vendor/three-0.160.0.module.min.js?v=20261127";

let SCHEMA = window.ALandRoomSchema;
let HOST = window.ALandHost;
let bootAttempts = 0;
const canvas = document.getElementById("room-canvas");
const roomArea = document.getElementById("room-area");
const reduceMotion = Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

const MOOD_PRESETS = {
  REST_DIM: {
    background: 0x111114, fog: 0x111114, ambient: 0.3, hemi: 0.26, fill: 0.18, window: 0.8,
    exposure: 0.9, lamp: 5.5, shade: 0.95, pool: 0.26, dust: 0, drift: 0.7, parallax: 0.32,
    ambientColor: 0x8f97a5, windowColor: 0x9aa7c4, fillColor: 0x8fa0b8, hemiSky: 0x6f7a8a, hemiGround: 0x1a1714,
  },
  DAYLIGHT_SOFT: {
    background: 0x1b1e24, fog: 0x1a1d23, ambient: 0.62, hemi: 0.5, fill: 0.75, window: 3.1,
    exposure: 1.12, lamp: 15, shade: 1.5, pool: 0.36, dust: 0, drift: 0.85, parallax: 1,
    ambientColor: 0xb8c4d2, windowColor: 0xe8f1fa, fillColor: 0xd7e4f0, hemiSky: 0xbcd2e3, hemiGround: 0x2d2721,
  },
  WARM_EVENING: {
    background: 0x1a1715, fog: 0x191513, ambient: 0.52, hemi: 0.4, fill: 0.55, window: 2.2,
    exposure: 1.06, lamp: 18, shade: 1.9, pool: 0.5, dust: 0, drift: 0.75, parallax: 1,
    ambientColor: 0xb5a99b, windowColor: 0xf0dfc6, fillColor: 0xe7d3b8, hemiSky: 0xb4a38f, hemiGround: 0x2a2018,
  },
  DREAM_TINT: {
    background: 0x12121b, fog: 0x11111a, ambient: 0.34, hemi: 0.46, fill: 0.3, window: 0.9,
    exposure: 0.94, lamp: 7, shade: 1.2, pool: 0.32, dust: 0.55, drift: 0.38, parallax: 0.22,
    ambientColor: 0x9296b6, windowColor: 0x9aa6d6, fillColor: 0x9aa6cc, hemiSky: 0x8a90b8, hemiGround: 0x1a171f,
  },
};

const CAMERA_BASE = new THREE.Vector3(2.55, 2.05, 4.35);
const LOOK_BASE = new THREE.Vector3(-0.5, 0.9, -0.55);

const FLOOR_FINISHES = {
  POLISHED: { roughness: 0.9, metalness: 0.02, envMapIntensity: 0.22, bumpScale: 0.006 },
  WOOD: { roughness: 0.72, metalness: 0.02, envMapIntensity: 0.28, bumpScale: 0.009 },
  TILE: { roughness: 0.42, metalness: 0.04, envMapIntensity: 0.48, bumpScale: 0.004 },
  CARPET: { roughness: 1, metalness: 0, envMapIntensity: 0.05, bumpScale: 0.02 },
  STONE: { roughness: 0.82, metalness: 0.02, envMapIntensity: 0.3, bumpScale: 0.012 },
};
const FLOOR_MAP_KEYS = { WOOD: "floorWood", TILE: "floorTile", CARPET: "floorCarpet", STONE: "floorStone" };

let renderer = null;
let scene = null;
let camera = null;
let dust = null;
let frameId = 0;
let lastTime = 0;
let elapsed = 0;
let resizeObserver = null;
let pmrem = null;
let environmentTarget = null;

const textures = {};
const itemGroups = new Map();
const lampEmitters = [];
const fixtureGlowEmitters = [];
const pointer = { x: 0, y: 0 };
const pointerTarget = { x: 0, y: 0 };
const moodCurrent = {
  ambient: 0.3, hemi: 0.26, fill: 0.18, window: 0.8, exposure: 0.9, lamp: 5.5, shade: 0.95, pool: 0.26, dust: 0,
  drift: 0.7, parallax: 0.32, skyDay: 0, skyDusk: 1, skyNight: 0,
  ambientColor: new THREE.Color(0x8f97a5), windowColor: new THREE.Color(0x9aa7c4),
  fillColor: new THREE.Color(0x8fa0b8), hemiSky: new THREE.Color(0x6f7a8a), hemiGround: new THREE.Color(0x1a1714),
  background: new THREE.Color(0x111114), fog: new THREE.Color(0x111114),
};
const moodTarget = {
  ambient: 0.3, hemi: 0.26, fill: 0.18, window: 0.8, exposure: 0.9, lamp: 5.5, shade: 0.95, pool: 0.26, dust: 0,
  drift: 0.7, parallax: 0.32, skyDay: 0, skyDusk: 1, skyNight: 0,
  ambientColor: new THREE.Color(0x8f97a5), windowColor: new THREE.Color(0x9aa7c4),
  fillColor: new THREE.Color(0x8fa0b8), hemiSky: new THREE.Color(0x6f7a8a), hemiGround: new THREE.Color(0x1a1714),
  background: new THREE.Color(0x111114), fog: new THREE.Color(0x111114),
};
let lampOn = true;
let status = "ASLEEP";
let scenePaused = false;
let wallMaterial = null;
let ceilingMaterial = null;
let floorMaterial = null;
const lampColor = new THREE.Color(0xffd29d);
const lampOffColor = new THREE.Color(0x6c5c49);

function makeNoiseTexture(size = 128) {
  const small = document.createElement("canvas");
  small.width = small.height = 48;
  const smallContext = small.getContext("2d");
  const image = smallContext.createImageData(48, 48);
  for (let index = 0; index < image.data.length; index += 4) {
    const value = 202 + Math.random() * 53;
    image.data[index] = value;
    image.data[index + 1] = value;
    image.data[index + 2] = value;
    image.data[index + 3] = 255;
  }
  smallContext.putImageData(image, 0, 0);
  const grain = document.createElement("canvas");
  grain.width = grain.height = size;
  const context = grain.getContext("2d");
  context.imageSmoothingEnabled = true;
  context.drawImage(small, 0, 0, size, size);
  const texture = new THREE.CanvasTexture(grain);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(4, 4);
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function makeRadialTexture() {
  const size = 128;
  const canvas2d = document.createElement("canvas");
  canvas2d.width = canvas2d.height = size;
  const context = canvas2d.getContext("2d");
  const gradient = context.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.45, "rgba(255,255,255,.55)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas2d);
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function makeParticleTexture() {
  const size = 64;
  const canvas2d = document.createElement("canvas");
  canvas2d.width = canvas2d.height = size;
  const context = canvas2d.getContext("2d");
  const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgba(255,255,255,.95)");
  gradient.addColorStop(0.4, "rgba(255,255,255,.3)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas2d);
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function makeWindowTexture(mode = "day") {
  const size = 512;
  const canvas2d = document.createElement("canvas");
  canvas2d.width = canvas2d.height = size;
  const context = canvas2d.getContext("2d");
  let seed = mode === "day" ? 7 : mode === "night" ? 19 : 31;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const sky = context.createLinearGradient(0, 0, 0, size);
  const fillSky = (stops) => {
    for (const [at, color] of stops) sky.addColorStop(at, color);
    context.fillStyle = sky;
    context.fillRect(0, 0, size, size);
  };
  const glow = (x, y, radius, stops) => {
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    for (const [at, color] of stops) gradient.addColorStop(at, color);
    context.fillStyle = gradient;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  };
  const cloud = (x, y, scale, alpha) => {
    context.save();
    context.translate(x, y);
    context.scale(scale, scale);
    for (const [dx, dy, radius] of [[-26, 0, 20], [0, -7, 26], [28, 0, 18], [6, 5, 22]]) {
      const gradient = context.createRadialGradient(dx, dy, 0, dx, dy, radius);
      gradient.addColorStop(0, `rgba(255,255,255,${alpha})`);
      gradient.addColorStop(1, "rgba(255,255,255,0)");
      context.fillStyle = gradient;
      context.beginPath();
      context.arc(dx, dy, radius, 0, Math.PI * 2);
      context.fill();
    }
    context.restore();
  };

  if (mode === "day") {
    fillSky([[0, "#2c78c6"], [0.34, "#62a4da"], [0.62, "#a6cde8"], [0.82, "#e3eef2"], [1, "#f7e7cb"]]);
    const sx = 350, sy = 160;
    context.save();
    context.translate(sx, sy);
    for (let index = 0; index < 18; index += 1) {
      const angle = (index / 18) * Math.PI * 2;
      context.strokeStyle = "rgba(255,246,207,.05)";
      context.lineWidth = 3;
      context.beginPath();
      context.moveTo(Math.cos(angle) * 46, Math.sin(angle) * 46);
      context.lineTo(Math.cos(angle) * 240, Math.sin(angle) * 240);
      context.stroke();
    }
    context.restore();
    glow(sx, sy, 190, [[0, "rgba(255,252,236,.96)"], [0.12, "rgba(255,246,207,.72)"], [0.28, "rgba(255,238,185,.3)"], [0.55, "rgba(255,236,185,.08)"], [1, "rgba(255,236,185,0)"]]);
    glow(sx, sy, 80, [[0, "rgba(255,255,250,1)"], [0.45, "rgba(255,251,224,.9)"], [1, "rgba(255,248,210,0)"]]);
    context.fillStyle = "#fffdf0";
    context.beginPath();
    context.arc(sx, sy, 25, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "rgba(255,255,255,.92)";
    context.beginPath();
    context.arc(sx - 5, sy - 6, 16, 0, Math.PI * 2);
    context.fill();
    cloud(126, 214, 1.25, 0.5);
    cloud(300, 258, 0.9, 0.38);
    cloud(210, 318, 1.5, 0.28);
    cloud(72, 286, 0.75, 0.3);
    const haze = context.createLinearGradient(0, 300, 0, 400);
    haze.addColorStop(0, "rgba(255,244,213,0)");
    haze.addColorStop(1, "rgba(255,241,207,.55)");
    context.fillStyle = haze;
    context.fillRect(0, 300, size, 100);
    context.fillStyle = "rgba(92,119,110,.52)";
    context.beginPath();
    context.moveTo(0, 372);
    context.bezierCurveTo(90, 340, 150, 352, 220, 362);
    context.bezierCurveTo(300, 372, 330, 336, 430, 352);
    context.bezierCurveTo(470, 358, 495, 350, 512, 356);
    context.lineTo(512, 400);
    context.lineTo(0, 400);
    context.closePath();
    context.fill();
    context.fillStyle = "rgba(49,73,66,.72)";
    context.beginPath();
    context.moveTo(0, 390);
    context.bezierCurveTo(110, 368, 180, 382, 260, 374);
    context.bezierCurveTo(350, 366, 420, 384, 512, 370);
    context.lineTo(512, 410);
    context.lineTo(0, 410);
    context.closePath();
    context.fill();
    context.fillStyle = "rgba(26,44,40,.7)";
    for (let index = 0; index < 26; index += 1) {
      const x = random() * 512;
      const height = 8 + random() * 16;
      context.beginPath();
      context.moveTo(x, 385);
      context.lineTo(x + 3, 385 - height);
      context.lineTo(x + 6, 385);
      context.fill();
    }
    context.strokeStyle = "rgba(42,56,62,.5)";
    context.lineWidth = 1.5;
    for (const [x, y] of [[290, 190], [312, 184], [330, 196]]) {
      context.beginPath();
      context.moveTo(x - 5, y);
      context.quadraticCurveTo(x - 2, y - 3, x, y);
      context.quadraticCurveTo(x + 2, y - 3, x + 5, y);
      context.stroke();
    }
  } else if (mode === "night") {
    fillSky([[0, "#050a16"], [0.4, "#090f20"], [0.72, "#111c33"], [1, "#1c2944"]]);
    for (let index = 0; index < 34; index += 1) {
      const x = 40 + index * 13;
      const y = 380 - index * 8;
      glow(x, y, 55 + random() * 40, [[0, `rgba(170,196,255,${0.025 + random() * 0.03})`], [1, "rgba(170,196,255,0)"]]);
    }
    for (let index = 0; index < 190; index += 1) {
      const x = random() * 512;
      const y = random() * 370;
      const radius = random() < 0.08 ? 1.6 + random() * 1.4 : 0.45 + random();
      const tint = random();
      const color = tint < 0.18 ? "255,232,196" : tint < 0.4 ? "206,224,255" : "244,248,255";
      const alpha = 0.35 + random() * 0.65;
      if (radius > 1.5) glow(x, y, radius * 9, [[0, `rgba(${color},${alpha * 0.5})`], [1, `rgba(${color},0)`]]);
      context.fillStyle = `rgba(${color},${alpha})`;
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fill();
    }
    for (let index = 0; index < 7; index += 1) {
      const x = 60 + random() * 400;
      const y = 40 + random() * 250;
      const length = 4 + random() * 6;
      context.strokeStyle = "rgba(230,240,255,.6)";
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(x - length, y);
      context.lineTo(x + length, y);
      context.moveTo(x, y - length);
      context.lineTo(x, y + length);
      context.stroke();
    }
    const mx = 350, my = 162;
    glow(mx, my, 130, [[0, "rgba(224,236,255,.5)"], [0.35, "rgba(198,216,255,.16)"], [1, "rgba(198,216,255,0)"]]);
    const moon = context.createRadialGradient(mx - 10, my - 12, 4, mx, my, 34);
    moon.addColorStop(0, "#f6f9ff");
    moon.addColorStop(0.75, "#dfe8fa");
    moon.addColorStop(1, "#b9c8e2");
    context.fillStyle = moon;
    context.beginPath();
    context.arc(mx, my, 32, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "rgba(120,140,175,.24)";
    for (const [dx, dy, radius] of [[-8, -10, 5], [8, -2, 4], [-2, 12, 6], [12, 14, 3], [0, 0, 3]]) {
      context.beginPath();
      context.arc(mx + dx, my + dy, radius, 0, Math.PI * 2);
      context.fill();
    }
    context.fillStyle = "rgba(160,178,210,.12)";
    context.beginPath();
    context.ellipse(mx - 20, my + 30, 90, 12, -0.08, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "rgba(8,14,26,.9)";
    context.beginPath();
    context.moveTo(0, 384);
    context.bezierCurveTo(120, 356, 210, 372, 320, 360);
    context.bezierCurveTo(410, 350, 470, 362, 512, 352);
    context.lineTo(512, 400);
    context.lineTo(0, 400);
    context.closePath();
    context.fill();
  } else {
    fillSky([[0, "#52637c"], [0.42, "#8d909c"], [0.7, "#d3b391"], [0.86, "#b48868"], [1, "#6a5044"]]);
    glow(360, 250, 150, [[0, "rgba(255,214,160,.5)"], [0.4, "rgba(255,198,136,.22)"], [1, "rgba(255,198,136,0)"]]);
    context.fillStyle = "rgba(255,225,178,.65)";
    context.beginPath();
    context.arc(360, 250, 22, 0, Math.PI * 2);
    context.fill();
    cloud(120, 140, 1.4, 0.16);
    cloud(280, 190, 0.9, 0.12);
    context.fillStyle = "rgba(40,48,52,.5)";
    context.beginPath();
    context.moveTo(0, 350);
    context.bezierCurveTo(120, 330, 220, 342, 320, 336);
    context.bezierCurveTo(410, 330, 470, 338, 512, 330);
    context.lineTo(512, 390);
    context.lineTo(0, 390);
    context.closePath();
    context.fill();
  }
  const texture = new THREE.CanvasTexture(canvas2d);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function makeStarTexture() {
  const size = 512;
  const canvas2d = document.createElement("canvas");
  canvas2d.width = canvas2d.height = size;
  const context = canvas2d.getContext("2d");
  let seed = 73;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let index = 0; index < 130; index += 1) {
    const x = random() * size;
    const y = random() * size * 0.72;
    if ((x - 350) ** 2 + (y - 162) ** 2 < 60 * 60) continue;
    const radius = random() < 0.1 ? 1.4 + random() * 1.4 : 0.4 + random() * 0.9;
    const alpha = 0.3 + random() * 0.65;
    if (radius > 1.3) {
      const halo = context.createRadialGradient(x, y, 0, x, y, radius * 8);
      halo.addColorStop(0, `rgba(220,233,255,${alpha * 0.5})`);
      halo.addColorStop(1, "rgba(220,233,255,0)");
      context.fillStyle = halo;
      context.fillRect(x - radius * 8, y - radius * 8, radius * 16, radius * 16);
    }
    context.fillStyle = `rgba(230,240,255,${alpha})`;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }
  for (let index = 0; index < 6; index += 1) {
    const x = 40 + random() * 430;
    const y = 30 + random() * 280;
    if ((x - 350) ** 2 + (y - 162) ** 2 < 60 * 60) continue;
    const length = 4 + random() * 5;
    context.strokeStyle = "rgba(235,243,255,.7)";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(x - length, y);
    context.lineTo(x + length, y);
    context.moveTo(x, y - length);
    context.lineTo(x, y + length);
    context.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas2d);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function makeEnvironmentTexture() {
  const canvas2d = document.createElement("canvas");
  canvas2d.width = 512;
  canvas2d.height = 256;
  const context = canvas2d.getContext("2d");
  const gradient = context.createLinearGradient(0, 0, 0, 256);
  gradient.addColorStop(0, "#262a33");
  gradient.addColorStop(0.45, "#4b4743");
  gradient.addColorStop(0.68, "#6d5a48");
  gradient.addColorStop(1, "#191411");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 512, 256);
  const texture = new THREE.CanvasTexture(canvas2d);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function makeArtTexture(primary, accent) {
  const canvas2d = document.createElement("canvas");
  canvas2d.width = 256;
  canvas2d.height = 192;
  const context = canvas2d.getContext("2d");
  const gradient = context.createLinearGradient(0, 0, 256, 192);
  gradient.addColorStop(0, primary);
  gradient.addColorStop(1, accent || "#c8a06a");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 256, 192);
  context.fillStyle = "rgba(238,226,205,.5)";
  context.beginPath();
  context.arc(170, 70, 34, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "rgba(20,18,22,.35)";
  context.beginPath();
  context.moveTo(0, 192);
  context.lineTo(88, 82);
  context.lineTo(150, 150);
  context.lineTo(206, 106);
  context.lineTo(256, 160);
  context.lineTo(256, 192);
  context.closePath();
  context.fill();
  const texture = new THREE.CanvasTexture(canvas2d);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function makeFloorTexture(kind) {
  const size = 512;
  const canvas2d = document.createElement("canvas");
  canvas2d.width = canvas2d.height = size;
  const context = canvas2d.getContext("2d");
  let seed = kind === "WOOD" ? 17 : kind === "TILE" ? 29 : kind === "CARPET" ? 43 : 61;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  context.fillStyle = "#d2d2d2";
  context.fillRect(0, 0, size, size);

  if (kind === "WOOD") {
    for (let row = 0; row < 8; row += 1) {
      const y = row * 64;
      context.fillStyle = `rgba(255,255,255,${0.02 + random() * 0.05})`;
      context.fillRect(0, y, size, 64);
      context.strokeStyle = "rgba(64,64,64,.5)";
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(0, y);
      context.lineTo(size, y);
      context.stroke();
      const offset = (row % 2) * 128 + Math.floor(random() * 80);
      for (let x = offset; x < size; x += 256) {
        context.beginPath();
        context.moveTo(x, y);
        context.lineTo(x, y + 64);
        context.stroke();
      }
      for (let grain = 0; grain < 9; grain += 1) {
        const gy = y + 8 + random() * 48;
        context.strokeStyle = `rgba(86,86,86,${0.08 + random() * 0.12})`;
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(0, gy);
        for (let x = 0; x <= size; x += 64) {
          context.quadraticCurveTo(x + 32, gy + (random() - 0.5) * 5, x + 64, gy);
        }
        context.stroke();
      }
    }
  } else if (kind === "TILE") {
    const tile = 128;
    for (let y = 0; y < size; y += tile) {
      for (let x = 0; x < size; x += tile) {
        context.fillStyle = `rgba(255,255,255,${0.01 + random() * 0.08})`;
        context.fillRect(x + 4, y + 4, tile - 8, tile - 8);
      }
    }
    context.strokeStyle = "rgba(78,78,78,.62)";
    context.lineWidth = 6;
    for (let at = 0; at <= size; at += tile) {
      context.beginPath();
      context.moveTo(at, 0);
      context.lineTo(at, size);
      context.stroke();
      context.beginPath();
      context.moveTo(0, at);
      context.lineTo(size, at);
      context.stroke();
    }
  } else if (kind === "CARPET") {
    for (let index = 0; index < 9000; index += 1) {
      const shade = Math.floor(90 + random() * 120);
      context.fillStyle = `rgba(${shade},${shade},${shade},${0.12 + random() * 0.22})`;
      context.fillRect(random() * size, random() * size, 1 + random() * 2, 1 + random() * 2);
    }
  } else {
    for (let blob = 0; blob < 30; blob += 1) {
      const x = random() * size;
      const y = random() * size;
      const radius = 30 + random() * 120;
      const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
      const light = random() > 0.5;
      gradient.addColorStop(0, light ? "rgba(255,255,255,.16)" : "rgba(58,58,58,.16)");
      gradient.addColorStop(1, "rgba(128,128,128,0)");
      context.fillStyle = gradient;
      context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
    context.strokeStyle = "rgba(72,72,72,.16)";
    context.lineWidth = 1;
    for (let vein = 0; vein < 14; vein += 1) {
      context.beginPath();
      let x = random() * size;
      let y = random() * size;
      context.moveTo(x, y);
      for (let step = 0; step < 5; step += 1) {
        x += (random() - 0.5) * 90;
        y += 20 + random() * 40;
        context.lineTo(x, y);
      }
      context.stroke();
    }
  }

  const texture = new THREE.CanvasTexture(canvas2d);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(3, 3);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function roundedBoxGeometry(width, height, depth, radius = 0.06, curveSegments = 4) {
  const shape = new THREE.Shape();
  const halfWidth = width / 2;
  const halfDepth = depth / 2;
  const corner = Math.min(radius, halfWidth - 0.001, halfDepth - 0.001);
  shape.moveTo(-halfWidth + corner, -halfDepth);
  shape.lineTo(halfWidth - corner, -halfDepth);
  shape.quadraticCurveTo(halfWidth, -halfDepth, halfWidth, -halfDepth + corner);
  shape.lineTo(halfWidth, halfDepth - corner);
  shape.quadraticCurveTo(halfWidth, halfDepth, halfWidth - corner, halfDepth);
  shape.lineTo(-halfWidth + corner, halfDepth);
  shape.quadraticCurveTo(-halfWidth, halfDepth, -halfWidth, halfDepth - corner);
  shape.lineTo(-halfWidth, -halfDepth + corner);
  shape.quadraticCurveTo(-halfWidth, -halfDepth, -halfWidth + corner, -halfDepth);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: true,
    bevelThickness: Math.min(0.018, corner * 0.55),
    bevelSize: Math.min(0.018, corner * 0.55),
    bevelSegments: 2,
    curveSegments,
  });
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, -height / 2, 0);
  geometry.computeVertexNormals();
  return geometry;
}

function standardMaterial(color, options = {}) {
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(color),
    roughness: options.roughness ?? 0.88,
    metalness: options.metalness ?? 0.02,
    emissive: new THREE.Color(options.emissive || 0x000000),
    emissiveIntensity: options.emissiveIntensity ?? 0,
    bumpMap: options.bump ? textures.noise : null,
    bumpScale: options.bumpScale ?? 0.008,
    roughnessMap: options.grain ? textures.noise : null,
    map: options.map || null,
    envMapIntensity: options.envMapIntensity ?? 0.28,
    side: options.side ?? THREE.FrontSide,
    transparent: Boolean(options.transparent),
    opacity: options.opacity ?? 1,
  });
}


function addMesh(group, geometry, material, position, options = {}) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(position[0], position[1], position[2]);
  if (options.rotation) mesh.rotation.set(options.rotation[0], options.rotation[1], options.rotation[2]);
  mesh.castShadow = options.castShadow !== false;
  mesh.receiveShadow = options.receiveShadow !== false;
  if (options.renderOrder !== undefined) mesh.renderOrder = options.renderOrder;
  group.add(mesh);
  return mesh;
}

function addContactShadow(group, radius, opacity = 0.45) {
  const material = new THREE.MeshBasicMaterial({
    map: textures.radial, color: 0x000000, transparent: true, opacity, depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(radius * 2, radius * 2), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.006;
  mesh.renderOrder = 2;
  group.add(mesh);
}

function buildChair(item) {
  const group = new THREE.Group();
  const inner = new THREE.Group();
  group.add(inner);
  group.userData.idle = inner;
  const fabric = standardMaterial(item.palette.primary, { roughness: 0.92, grain: true, bump: true, bumpScale: 0.014, envMapIntensity: 0.16 });
  const accent = standardMaterial(item.palette.accent || "#8a7a68", { roughness: 0.9, grain: true, bump: true, bumpScale: 0.01 });
  const wood = standardMaterial("#332b26", { roughness: 0.7, metalness: 0.05 });

  const legGeometry = new THREE.CylinderGeometry(0.03, 0.045, 0.3, 10);
  for (const [x, z] of [[-0.42, -0.3], [0.42, -0.3], [-0.42, 0.3], [0.42, 0.3]]) {
    addMesh(inner, legGeometry, wood, [x, 0.15, z], { castShadow: true, receiveShadow: true });
  }
  addMesh(inner, roundedBoxGeometry(1.06, 0.2, 0.94, 0.09), fabric, [0, 0.4, 0]);
  addMesh(inner, roundedBoxGeometry(0.9, 0.17, 0.8, 0.095), fabric, [0, 0.575, 0.02]);
  addMesh(inner, roundedBoxGeometry(0.94, 0.72, 0.17, 0.08), fabric, [0, 0.94, -0.345], { rotation: [-0.1, 0, 0] });
  addMesh(inner, roundedBoxGeometry(0.17, 0.26, 0.8, 0.07), fabric, [-0.55, 0.675, 0.02]);
  addMesh(inner, roundedBoxGeometry(0.17, 0.26, 0.8, 0.07), fabric, [0.55, 0.675, 0.02]);
  addMesh(inner, roundedBoxGeometry(0.38, 0.33, 0.11, 0.06), accent, [0.02, 0.825, -0.22], { rotation: [-0.12, 0, 0.06] });
  addContactShadow(group, 0.95, 0.5);
  return group;
}

function buildLamp(item) {
  const group = new THREE.Group();
  const metal = standardMaterial(item.palette.primary || "#2c2b30", { roughness: 0.35, metalness: 0.78, envMapIntensity: 0.8 });
  const shadeMaterial = standardMaterial(item.palette.accent || "#e8d3b0", {
    roughness: 0.55, metalness: 0.05, emissive: item.palette.emissive || "#ffd29d", emissiveIntensity: 1,
    side: THREE.DoubleSide, envMapIntensity: 0.3,
  });
  const bulbMaterial = new THREE.MeshBasicMaterial({ color: 0xffe9c9, toneMapped: false });

  addMesh(group, new THREE.CylinderGeometry(0.22, 0.24, 0.05, 28), metal, [0, 0.025, 0]);
  addMesh(group, new THREE.CylinderGeometry(0.022, 0.028, 1.62, 12), metal, [0, 0.86, 0]);
  addMesh(group, new THREE.CylinderGeometry(0.14, 0.31, 0.34, 32, 1, true), shadeMaterial, [0, 1.75, 0]);
  addMesh(group, new THREE.SphereGeometry(0.065, 18, 14), bulbMaterial, [0, 1.63, 0], { castShadow: false, receiveShadow: false });

  const light = new THREE.PointLight(0xffd29d, 4.5, 7, 2);
  light.position.set(0, 1.58, 0);
  light.castShadow = false;
  group.add(light);

  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: textures.particle, color: 0xffd29d, transparent: true, opacity: 0.32,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  }));
  glow.position.set(0, 1.62, 0);
  glow.scale.set(0.95, 0.95, 1);
  group.add(glow);

  const pool = new THREE.Mesh(
    new THREE.CircleGeometry(1.05, 40),
    new THREE.MeshBasicMaterial({
      map: textures.radial, color: 0xffd29d, transparent: true, opacity: 0.22,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    }),
  );
  pool.rotation.x = -Math.PI / 2;
  pool.position.y = 0.012;
  pool.renderOrder = 1;
  group.add(pool);
  addContactShadow(group, 0.45, 0.38);

  group.userData.lampEmitters = { shadeMaterial, bulbMaterial, glow, pool, light };
  return group;
}


function buildPlant(item) {
  const group = new THREE.Group();
  const leafMaterial = standardMaterial(item.palette.primary, { roughness: 0.82, grain: true, bump: true, bumpScale: 0.01 });
  const leafAccent = standardMaterial(item.palette.accent || "#7b8f66", { roughness: 0.85 });
  const potMaterial = standardMaterial(item.palette.accent || "#6a4f3d", { roughness: 0.95, bump: true, bumpScale: 0.006 });
  addMesh(group, new THREE.CylinderGeometry(0.21, 0.16, 0.3, 20), potMaterial, [0, 0.15, 0]);
  addMesh(group, new THREE.CylinderGeometry(0.18, 0.18, 0.03, 20), standardMaterial("#2a211a", { roughness: 1 }), [0, 0.3, 0]);

  const compact = Array.isArray(item.scale) && Number(item.scale[0]) < 0.9;
  if (compact) {
    const cacti = [
      [-0.09, 0.42, 0.02, 0.26, -0.08],
      [0.02, 0.49, -0.04, 0.32, 0.12],
      [0.1, 0.4, 0.05, 0.22, 0.2],
    ];
    for (const [x, y, z, height, tilt] of cacti) {
      addMesh(group, new THREE.CylinderGeometry(0.045, 0.05, height, 12), leafMaterial, [x, y, z], {
        rotation: [0, tilt, tilt * 0.18],
      });
      addMesh(group, new THREE.SphereGeometry(0.045, 12, 9), leafAccent, [x - tilt * 0.01, y + height / 2, z], {
        rotation: [0, tilt, 0],
      });
    }
    addContactShadow(group, 0.34, 0.32);
    return group;
  }

  const leafGeometry = new THREE.SphereGeometry(0.15, 12, 9);
  for (let index = 0; index < 6; index += 1) {
    const angle = (index / 6) * Math.PI * 2;
    const leaf = addMesh(group, leafGeometry, index % 2 ? leafAccent : leafMaterial, [Math.cos(angle) * 0.12, 0.5 + (index % 3) * 0.09, Math.sin(angle) * 0.12], {
      rotation: [Math.sin(angle) * 0.5, angle, Math.cos(angle) * 0.5],
    });
    leaf.scale.set(0.55, 1.35, 0.45);
  }
  addContactShadow(group, 0.42, 0.35);
  return group;
}

function buildRug(item) {
  const group = new THREE.Group();
  const base = standardMaterial(item.palette.primary, { roughness: 1, bump: true, bumpScale: 0.004, envMapIntensity: 0.05 });
  addMesh(group, roundedBoxGeometry(1.9, 0.025, 1.3, 0.28), base, [0, 0.014, 0], { castShadow: false, receiveShadow: true });
  const accent = standardMaterial(item.palette.accent || "#7a5c4b", { roughness: 1, envMapIntensity: 0.05 });
  addMesh(group, roundedBoxGeometry(1.48, 0.018, 0.92, 0.18), accent, [0, 0.03, 0], { castShadow: false, receiveShadow: true });
  return group;
}

function buildTable(item) {
  const group = new THREE.Group();
  const wood = standardMaterial(item.palette.primary, { roughness: 0.58, bump: true, bumpScale: 0.006, envMapIntensity: 0.35 });
  const legMaterial = standardMaterial(item.palette.accent || "#8b6a4e", { roughness: 0.62 });
  addMesh(group, new THREE.CylinderGeometry(0.42, 0.42, 0.06, 32), wood, [0, 0.55, 0]);
  for (let index = 0; index < 3; index += 1) {
    const angle = (index / 3) * Math.PI * 2 + Math.PI / 6;
    addMesh(group, new THREE.CylinderGeometry(0.025, 0.032, 0.54, 10), legMaterial, [Math.cos(angle) * 0.29, 0.27, Math.sin(angle) * 0.29]);
  }
  addContactShadow(group, 0.55, 0.35);
  return group;
}

function buildCabinet(item) {
  const group = new THREE.Group();
  const wood = standardMaterial(item.palette.primary, { roughness: 0.72, bump: true, bumpScale: 0.005, envMapIntensity: 0.25 });
  const drawerMaterial = standardMaterial(item.palette.accent || "#b9a98f", { roughness: 0.66, metalness: 0.05 });
  const handleMaterial = standardMaterial("#4a4238", { roughness: 0.35, metalness: 0.7, envMapIntensity: 0.4 });

  addMesh(group, roundedBoxGeometry(1.0, 0.78, 0.48, 0.035), wood, [0, 0.46, 0]);
  addMesh(group, roundedBoxGeometry(1.05, 0.05, 0.52, 0.02), wood, [0, 0.875, 0]);

  for (const [x, z] of [[-0.4, -0.18], [0.4, -0.18], [-0.4, 0.18], [0.4, 0.18]]) {
    addMesh(group, new THREE.CylinderGeometry(0.025, 0.032, 0.14, 10), drawerMaterial, [x, 0.07, z]);
  }

  for (let index = 0; index < 3; index += 1) {
    const y = 0.26 + index * 0.22;
    addMesh(group, roundedBoxGeometry(0.86, 0.18, 0.035, 0.018), drawerMaterial, [0, y, 0.255]);
    addMesh(group, new THREE.BoxGeometry(0.18, 0.025, 0.028), handleMaterial, [0, y, 0.285]);
  }

  addContactShadow(group, 0.62, 0.4);
  return group;
}

function buildShelf(item) {
  const group = new THREE.Group();
  const wood = standardMaterial(item.palette.primary, { roughness: 0.7, bump: true, bumpScale: 0.005, envMapIntensity: 0.28 });
  const metal = standardMaterial(item.palette.accent || "#a87b4f", { roughness: 0.4, metalness: 0.6 });
  addMesh(group, roundedBoxGeometry(0.9, 0.07, 0.26, 0.02), wood, [0, 0, 0.13], { castShadow: true, receiveShadow: true });
  addMesh(group, new THREE.BoxGeometry(0.03, 0.26, 0.2), metal, [-0.33, -0.16, 0.1], { castShadow: true, receiveShadow: true });
  addMesh(group, new THREE.BoxGeometry(0.03, 0.26, 0.2), metal, [0.33, -0.16, 0.1], { castShadow: true, receiveShadow: true });
  return group;
}

function buildVase(item) {
  const group = new THREE.Group();
  const ceramic = standardMaterial(item.palette.primary || "#8a9a90", { roughness: 0.78, metalness: 0.02, envMapIntensity: 0.2 });
  const rim = standardMaterial(item.palette.accent || "#d9cbb7", { roughness: 0.55, metalness: 0.08 });
  addMesh(group, new THREE.CylinderGeometry(0.16, 0.2, 0.06, 24), rim, [0, 0.03, 0]);
  addMesh(group, new THREE.CylinderGeometry(0.09, 0.19, 0.28, 28), ceramic, [0, 0.2, 0]);
  addMesh(group, new THREE.CylinderGeometry(0.055, 0.085, 0.12, 20), ceramic, [0, 0.4, 0]);
  addMesh(group, new THREE.TorusGeometry(0.055, 0.012, 8, 20), rim, [0, 0.46, 0], { rotation: [Math.PI / 2, 0, 0] });
  addContactShadow(group, 0.34, 0.2);
  return group;
}

function buildClock(item) {
  const group = new THREE.Group();
  const body = standardMaterial(item.palette.primary || "#343337", { roughness: 0.5, metalness: 0.3 });
  const brass = standardMaterial(item.palette.accent || "#c39a5e", { roughness: 0.35, metalness: 0.72, envMapIntensity: 0.5 });
  const face = standardMaterial("#f1e7d2", { roughness: 0.9, metalness: 0 });
  addMesh(group, new THREE.CylinderGeometry(0.23, 0.23, 0.05, 36), body, [0, 0, 0.025], { rotation: [Math.PI / 2, 0, 0] });
  addMesh(group, new THREE.TorusGeometry(0.205, 0.022, 10, 36), brass, [0, 0, 0.055]);
  addMesh(group, new THREE.CylinderGeometry(0.19, 0.19, 0.015, 32), face, [0, 0, 0.055], { rotation: [Math.PI / 2, 0, 0] });
  addMesh(group, new THREE.BoxGeometry(0.012, 0.11, 0.012), body, [0, 0.04, 0.066], { rotation: [0, 0, 0.35] });
  addMesh(group, new THREE.BoxGeometry(0.012, 0.14, 0.012), body, [0.045, 0.02, 0.066], { rotation: [0, 0, -1.2] });
  return group;
}

function buildCandle(item) {
  const group = new THREE.Group();
  const metal = standardMaterial(item.palette.primary || "#c6a46a", { roughness: 0.38, metalness: 0.7, envMapIntensity: 0.5 });
  const wax = standardMaterial(item.palette.accent || "#f2dfb8", { roughness: 0.85, metalness: 0 });
  const flame = new THREE.MeshBasicMaterial({ color: 0xffc477, toneMapped: false });
  addMesh(group, new THREE.CylinderGeometry(0.11, 0.13, 0.035, 24), metal, [0, 0.018, 0]);
  addMesh(group, new THREE.CylinderGeometry(0.045, 0.055, 0.02, 18), metal, [0, 0.045, 0]);
  addMesh(group, new THREE.CylinderGeometry(0.032, 0.038, 0.16, 18), wax, [0, 0.13, 0]);
  addMesh(group, new THREE.ConeGeometry(0.018, 0.06, 12), flame, [0, 0.24, 0], { castShadow: false, receiveShadow: false });
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: textures.particle, color: 0xffc477, transparent: true, opacity: 0.3,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  }));
  glow.position.set(0, 0.25, 0);
  glow.scale.set(0.22, 0.22, 1);
  group.add(glow);
  addContactShadow(group, 0.24, 0.14);
  return group;
}

function buildBooks(item) {
  const group = new THREE.Group();
  const cover = standardMaterial(item.palette.primary || "#7a3f36", { roughness: 0.75, metalness: 0.02 });
  const pages = standardMaterial("#e7dcc5", { roughness: 0.95, metalness: 0 });
  const band = standardMaterial(item.palette.accent || "#c7a766", { roughness: 0.55, metalness: 0.2 });
  const specs = [
    [0.34, 0.055, 0.24, 0.03, 0.05, cover],
    [0.31, 0.05, 0.22, 0.085, -0.04, band],
    [0.29, 0.045, 0.21, 0.135, 0.06, cover],
    [0.26, 0.04, 0.19, 0.18, -0.02, pages],
  ];
  for (const [width, height, depth, y, turn, material] of specs) {
    addMesh(group, roundedBoxGeometry(width, height, depth, 0.012), material, [0, y, 0], { rotation: [0, turn, 0] });
  }
  addContactShadow(group, 0.4, 0.28);
  return group;
}

function artworkPhotoUrl(url) {
  const value = String(url || "").trim();
  if (!value) return "";
  return `/api/akea/photo?url=${encodeURIComponent(value)}`;
}

function buildArtwork(item) {
  const group = new THREE.Group();
  const aspect = Math.max(0.25, Math.min(4, Number(item.imageAspect) || 1.4));
  const maxWidth = 0.74;
  const maxHeight = 0.56;
  let artWidth = maxWidth;
  let artHeight = maxWidth / aspect;
  if (artHeight > maxHeight) {
    artHeight = maxHeight;
    artWidth = maxHeight * aspect;
  }
  const frameMaterial = standardMaterial(item.palette.accent || "#c8a06a", { roughness: 0.55, metalness: 0.15 });
  addMesh(group, roundedBoxGeometry(artWidth + 0.14, artHeight + 0.14, 0.06, 0.025), frameMaterial, [0, 0, 0.035], { castShadow: false, receiveShadow: true });
  addMesh(group, new THREE.PlaneGeometry(artWidth + 0.055, artHeight + 0.055),
    standardMaterial("#efe7d6", { roughness: 0.92, metalness: 0 }), [0, 0, 0.066], { castShadow: false, receiveShadow: true });
  const placeholder = makeArtTexture(item.palette.primary, item.palette.accent);
  const artMaterial = new THREE.MeshStandardMaterial({ map: placeholder, roughness: 0.78, metalness: 0, envMapIntensity: 0.12 });
  const art = new THREE.Mesh(new THREE.PlaneGeometry(artWidth, artHeight), artMaterial);
  art.position.set(0, 0, 0.069);
  art.castShadow = false;
  art.receiveShadow = true;
  group.add(art);
  group.userData.disposableTextures = [placeholder];

  const photoUrl = artworkPhotoUrl(item.imageUrl);
  group.userData.photoPending = Boolean(photoUrl);
  if (photoUrl) {
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin("anonymous");
    loader.load(photoUrl, (texture) => {
      group.userData.photoPending = false;
      if (group.userData.disposed) {
        texture.dispose();
        return;
      }
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 4;
      artMaterial.map = texture;
      artMaterial.needsUpdate = true;
      group.userData.disposableTextures.push(texture);
    }, undefined, () => {
      group.userData.photoPending = false;
      /* keep the procedural placeholder if the photo fails */
    });
  }
  return group;
}

function buildLightFixture(item) {
  const group = new THREE.Group();
  const metal = standardMaterial(item.palette.primary || "#2c2b30", { roughness: 0.4, metalness: 0.7, envMapIntensity: 0.5 });
  const glowMaterial = standardMaterial(item.palette.accent || "#f3d7ad", {
    roughness: 0.6, emissive: item.palette.emissive || "#ffd29d", emissiveIntensity: 0.9, side: THREE.DoubleSide,
  });
  addMesh(group, new THREE.CylinderGeometry(0.022, 0.022, 0.2, 10), metal, [0, -0.1, 0]);
  addMesh(group, new THREE.ConeGeometry(0.18, 0.16, 24, 1, true), glowMaterial, [0, -0.28, 0], { castShadow: false });
  addMesh(group, new THREE.SphereGeometry(0.045, 14, 10), new THREE.MeshBasicMaterial({ color: 0xffe9c9, toneMapped: false }), [0, -0.33, 0], { castShadow: false, receiveShadow: false });
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: textures.particle, color: 0xffd29d, transparent: true, opacity: 0.22,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  }));
  glow.position.set(0, -0.32, 0);
  glow.scale.set(0.55, 0.55, 1);
  group.add(glow);
  group.userData.fixtureGlow = { glowMaterial, glow };
  return group;
}

function buildItem(item) {
  switch (item.type) {
    case "CHAIR": return buildChair(item);
    case "LAMP": return buildLamp(item);
    case "PLANT": return buildPlant(item);
    case "RUG": return buildRug(item);
    case "TABLE": return buildTable(item);
    case "SHELF": return buildShelf(item);
    case "CABINET": return buildCabinet(item);
    case "ARTWORK": return buildArtwork(item);
    case "LIGHT_FIXTURE": return buildLightFixture(item);
    case "VASE": return buildVase(item);
    case "CLOCK": return buildClock(item);
    case "CANDLE": return buildCandle(item);
    case "BOOKS": return buildBooks(item);
    default: return null;
  }
}

function disposeGroup(group) {
  group.userData.disposed = true;
  const texturesToDispose = group.userData.disposableTextures || [];
  group.traverse((object) => {
    if (object.geometry) object.geometry.dispose();
    if (object.material) {
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (material.map && texturesToDispose.includes(material.map)) material.map.dispose();
        material.dispose();
      }
    }
  });
  for (const texture of texturesToDispose) texture.dispose();
}


let ambientLight = null;
let hemisphereLight = null;
let fillLight = null;
let windowLight = null;
let windowSky = null;
let starLayer = null;
let sunGlow = null;

function buildRoomShell() {
  ceilingMaterial = standardMaterial("#222227", { roughness: 0.97, bump: true, bumpScale: 0.008, envMapIntensity: 0.16 });
  wallMaterial = standardMaterial("#222227", { roughness: 0.97, bump: true, bumpScale: 0.008, envMapIntensity: 0.16 });
  floorMaterial = standardMaterial("#141417", { roughness: 0.9, grain: true, bump: true, bumpScale: 0.006, envMapIntensity: 0.22 });
  const trim = standardMaterial("#282830", { roughness: 0.8, metalness: 0.08 });
  const frameMaterial = standardMaterial("#4a423b", { roughness: 0.62, metalness: 0.18, envMapIntensity: 0.4 });

  addMesh(scene, new THREE.BoxGeometry(6.8, 0.12, 7.0), floorMaterial, [0, -0.06, 1.1], { castShadow: false, receiveShadow: true });
  addMesh(scene, new THREE.BoxGeometry(6.8, 0.1, 4.8), ceilingMaterial, [0, 3.15, 0], { castShadow: false, receiveShadow: true });
  addMesh(scene, new THREE.BoxGeometry(0.12, 3.1, 4.8), wallMaterial, [-3.46, 1.55, 0], { castShadow: true, receiveShadow: true });
  addMesh(scene, new THREE.BoxGeometry(0.12, 3.1, 4.8), wallMaterial, [3.46, 1.55, 0], { castShadow: true, receiveShadow: true });

  const wallZ = -2.36;
  addMesh(scene, new THREE.BoxGeometry(3.7, 3.1, 0.12), wallMaterial, [-1.55, 1.55, wallZ], { castShadow: true, receiveShadow: true });
  addMesh(scene, new THREE.BoxGeometry(0.9, 3.1, 0.12), wallMaterial, [2.95, 1.55, wallZ], { castShadow: true, receiveShadow: true });
  addMesh(scene, new THREE.BoxGeometry(2.2, 1.05, 0.12), wallMaterial, [1.4, 0.525, wallZ], { castShadow: true, receiveShadow: true });
  addMesh(scene, new THREE.BoxGeometry(2.2, 0.65, 0.12), wallMaterial, [1.4, 2.775, wallZ], { castShadow: true, receiveShadow: true });

  addMesh(scene, new THREE.BoxGeometry(6.6, 0.14, 0.05), trim, [0, 0.07, -2.29], { castShadow: false, receiveShadow: true });
  addMesh(scene, new THREE.BoxGeometry(0.05, 0.14, 4.6), trim, [-3.39, 0.07, 0], { castShadow: false, receiveShadow: true });
  addMesh(scene, new THREE.BoxGeometry(0.05, 0.14, 4.6), trim, [3.39, 0.07, 0], { castShadow: false, receiveShadow: true });

  const skyPlane = (map, z, order, opacity) => {
    const material = new THREE.MeshBasicMaterial({ map, transparent: true, opacity, depthWrite: false, toneMapped: false });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 2.8), material);
    mesh.position.set(1.4, 1.75, z);
    mesh.renderOrder = order;
    mesh.receiveShadow = false;
    mesh.castShadow = false;
    scene.add(mesh);
    return mesh;
  };
  windowSky = {
    night: skyPlane(textures.windowNight, -2.62, 1, 0),
    dusk: skyPlane(textures.windowDusk, -2.6, 2, 1),
    day: skyPlane(textures.windowDay, -2.58, 3, 0),
  };

  const starMaterial = new THREE.MeshBasicMaterial({
    map: textures.stars, transparent: true, opacity: 0, depthWrite: false,
    blending: THREE.AdditiveBlending, color: 0xdfe9ff, toneMapped: false,
  });
  starLayer = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 2.8), starMaterial);
  starLayer.position.set(1.4, 1.75, -2.57);
  starLayer.renderOrder = 4;
  starLayer.castShadow = false;
  starLayer.receiveShadow = false;
  scene.add(starLayer);

  sunGlow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: textures.radial, color: 0xffefb8, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  }));
  sunGlow.position.set(2.17, 2.28, -2.56);
  sunGlow.scale.set(1.5, 1.5, 1);
  sunGlow.renderOrder = 4;
  scene.add(sunGlow);

  const glass = new THREE.Mesh(
    new THREE.PlaneGeometry(2.2, 1.4),
    new THREE.MeshBasicMaterial({ color: 0xdfe8f2, transparent: true, opacity: 0.06, depthWrite: false, toneMapped: true }),
  );
  glass.position.set(1.4, 1.75, -2.29);
  glass.renderOrder = 5;
  glass.castShadow = false;
  glass.receiveShadow = false;
  scene.add(glass);

  const bar = (width, height, x, y) => addMesh(scene, new THREE.BoxGeometry(width, height, 0.1), frameMaterial, [x, y, -2.28], { castShadow: true, receiveShadow: true });
  bar(2.38, 0.08, 1.4, 2.49);
  bar(2.38, 0.08, 1.4, 1.01);
  bar(0.08, 1.56, 0.21, 1.75);
  bar(0.08, 1.56, 2.59, 1.75);
  bar(0.045, 1.4, 1.4, 1.75);
  bar(2.2, 0.045, 1.4, 1.75);
  addMesh(scene, new THREE.BoxGeometry(2.44, 0.07, 0.2), frameMaterial, [1.4, 0.99, -2.24], { castShadow: true, receiveShadow: true });
}

function buildLights() {
  ambientLight = new THREE.AmbientLight(0x8f97a5, 0.24);
  scene.add(ambientLight);
  hemisphereLight = new THREE.HemisphereLight(0x6f7a8a, 0x1a1714, 0.26);
  scene.add(hemisphereLight);

  fillLight = new THREE.DirectionalLight(0xc8d8e8, 0.18);
  fillLight.position.set(1.8, 2.6, 4.6);
  fillLight.target.position.set(-0.3, 1.0, -0.6);
  fillLight.castShadow = false;
  scene.add(fillLight);
  scene.add(fillLight.target);

  windowLight = new THREE.DirectionalLight(0xbfcbe0, 0.85);
  windowLight.position.set(2.4, 2.8, -4.4);
  windowLight.target.position.set(0.1, 0.7, 1.1);
  windowLight.castShadow = true;
  windowLight.shadow.mapSize.set(1024, 1024);
  windowLight.shadow.camera.near = 0.5;
  windowLight.shadow.camera.far = 12;
  windowLight.shadow.camera.left = -5;
  windowLight.shadow.camera.right = 5;
  windowLight.shadow.camera.top = 5;
  windowLight.shadow.camera.bottom = -5;
  windowLight.shadow.bias = -0.0004;
  windowLight.shadow.normalBias = 0.02;
  scene.add(windowLight);
  scene.add(windowLight.target);
}

function buildDust() {
  const count = 70;
  const positions = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    positions[index * 3] = (Math.random() - 0.5) * 6;
    positions[index * 3 + 1] = 0.35 + Math.random() * 2.4;
    positions[index * 3 + 2] = (Math.random() - 0.5) * 4;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({
    size: 0.04, map: textures.particle, transparent: true, opacity: 0,
    depthWrite: false, blending: THREE.AdditiveBlending, color: 0xbfc8e8,
    sizeAttenuation: true, toneMapped: false,
  });
  dust = new THREE.Points(geometry, material);
  dust.frustumCulled = false;
  dust.visible = false;
  scene.add(dust);
}


function collectLampEmitters() {
  lampEmitters.length = 0;
  fixtureGlowEmitters.length = 0;
  for (const entry of itemGroups.values()) {
    if (entry.group.userData.lampEmitters) lampEmitters.push(entry.group.userData.lampEmitters);
    if (entry.group.userData.fixtureGlow) fixtureGlowEmitters.push(entry.group.userData.fixtureGlow);
  }
}

function syncItems(room) {
  if (!scene || !room || !Array.isArray(room.items)) return;
  const ids = new Set(room.items.map((item) => item.id));
  for (const [id, entry] of itemGroups) {
    if (!ids.has(id)) {
      scene.remove(entry.group);
      disposeGroup(entry.group);
      itemGroups.delete(id);
    }
  }
  for (const item of room.items) {
    let entry = itemGroups.get(item.id);
    const signature = `${item.type}|${JSON.stringify(item.palette || {})}`;
    if (entry && entry.signature !== signature) {
      scene.remove(entry.group);
      disposeGroup(entry.group);
      itemGroups.delete(item.id);
      entry = null;
    }
    if (!entry) {
      const group = buildItem(item);
      if (!group) continue;
      scene.add(group);
      entry = { group, signature };
      itemGroups.set(item.id, entry);
    }
    entry.item = item;
    entry.group.position.set(item.position[0], item.position[1], item.position[2]);
    entry.group.rotation.set(item.rotation[0], item.rotation[1], item.rotation[2]);
    entry.group.scale.set(item.scale[0], item.scale[1], item.scale[2]);
  }
  collectLampEmitters();
}

function applyMood(moodLighting, isLampOn) {
  const preset = MOOD_PRESETS[moodLighting] || MOOD_PRESETS.REST_DIM;
  moodTarget.ambient = preset.ambient;
  moodTarget.hemi = preset.hemi;
  moodTarget.fill = preset.fill;
  moodTarget.window = preset.window;
  moodTarget.exposure = preset.exposure;
  moodTarget.lamp = preset.lamp;
  moodTarget.shade = preset.shade;
  moodTarget.pool = preset.pool;
  moodTarget.dust = preset.dust;
  moodTarget.drift = preset.drift;
  moodTarget.parallax = preset.parallax;
  // The time of day outside is tied to the agent's state, not the interior mood:
  // awake brings daylight, asleep keeps dusk, deep sleep brings a night sky.
  const sky = SCHEMA && SCHEMA.skyForStatus
    ? SCHEMA.skyForStatus(status)
    : { day: status === "AWAKE" ? 1 : 0, dusk: status === "ASLEEP" ? 1 : 0, night: status === "DEEP_SLEEP" ? 1 : 0 };
  moodTarget.skyDay = sky.day;
  moodTarget.skyDusk = sky.dusk;
  moodTarget.skyNight = sky.night;
  moodTarget.ambientColor.setHex(preset.ambientColor);
  moodTarget.windowColor.setHex(preset.windowColor);
  moodTarget.fillColor.setHex(preset.fillColor);
  moodTarget.hemiSky.setHex(preset.hemiSky);
  moodTarget.hemiGround.setHex(preset.hemiGround);
  moodTarget.background.setHex(preset.background);
  moodTarget.fog.setHex(preset.fog);
  lampOn = isLampOn !== false;
}

function applyRoomFinishes(room) {
  if (!scene || !room) return;
  if (wallMaterial && room.wallColor) wallMaterial.color.set(room.wallColor);
  if (!floorMaterial) return;
  if (room.floorColor) floorMaterial.color.set(room.floorColor);
  const finish = FLOOR_FINISHES[room.floorTexture] || FLOOR_FINISHES.POLISHED;
  floorMaterial.roughness = finish.roughness;
  floorMaterial.metalness = finish.metalness;
  floorMaterial.envMapIntensity = finish.envMapIntensity;
  floorMaterial.bumpScale = finish.bumpScale;
  const mapKey = FLOOR_MAP_KEYS[room.floorTexture];
  const map = mapKey ? textures[mapKey] || null : null;
  if (floorMaterial.map !== map) {
    floorMaterial.map = map;
    floorMaterial.needsUpdate = true;
  }
}

function applyRoomLighting(room) {
  if (!room) return;
  if (room.lightColor) lampColor.set(room.lightColor);
  if (room.ambientColor) moodTarget.ambientColor.set(room.ambientColor);
}

function snapMood() {
  for (const key of ["ambient", "hemi", "fill", "window", "exposure", "lamp", "shade", "pool", "dust", "drift", "parallax", "skyDay", "skyDusk", "skyNight"]) {
    moodCurrent[key] = moodTarget[key];
  }
  moodCurrent.ambientColor.copy(moodTarget.ambientColor);
  moodCurrent.windowColor.copy(moodTarget.windowColor);
  moodCurrent.fillColor.copy(moodTarget.fillColor);
  moodCurrent.hemiSky.copy(moodTarget.hemiSky);
  moodCurrent.hemiGround.copy(moodTarget.hemiGround);
  moodCurrent.background.copy(moodTarget.background);
  moodCurrent.fog.copy(moodTarget.fog);
}

function applyLighting(time) {
  if (!scene || !renderer) return;
  scene.background.copy(moodCurrent.background);
  if (scene.fog) scene.fog.color.copy(moodCurrent.fog);
  renderer.toneMappingExposure = moodCurrent.exposure;
  if (ambientLight) {
    ambientLight.intensity = moodCurrent.ambient;
    ambientLight.color.copy(moodCurrent.ambientColor);
  }
  if (hemisphereLight) {
    hemisphereLight.intensity = moodCurrent.hemi;
    hemisphereLight.color.copy(moodCurrent.hemiSky);
    hemisphereLight.groundColor.copy(moodCurrent.hemiGround);
  }
  if (fillLight) {
    fillLight.intensity = moodCurrent.fill;
    fillLight.color.copy(moodCurrent.fillColor);
  }
  if (windowLight) {
    windowLight.intensity = moodCurrent.window;
    windowLight.color.copy(moodCurrent.windowColor);
  }
  if (windowSky) {
    for (const [key, opacity] of [["day", moodCurrent.skyDay], ["dusk", moodCurrent.skyDusk], ["night", moodCurrent.skyNight]]) {
      const plane = windowSky[key];
      if (!plane) continue;
      plane.material.opacity = opacity;
      plane.visible = opacity > 0.01;
    }
  }
  if (starLayer) {
    const twinkle = reduceMotion ? 0.38 : 0.32 + Math.sin(time * 0.9) * 0.08 + Math.sin(time * 2.3 + 1.4) * 0.04;
    starLayer.material.opacity = Math.max(0, moodCurrent.skyNight * twinkle);
    starLayer.visible = starLayer.material.opacity > 0.01;
  }
  if (sunGlow) {
    const pulse = reduceMotion ? 1 : 1 + Math.sin(time * 0.35) * 0.05;
    sunGlow.material.opacity = moodCurrent.skyDay * 0.8 * pulse;
    sunGlow.visible = sunGlow.material.opacity > 0.01;
    const scale = 1.45 + (reduceMotion ? 0 : Math.sin(time * 0.4) * 0.06);
    sunGlow.scale.set(scale, scale, 1);
  }
  const flicker = reduceMotion ? 1 : 1 + Math.sin(time * 1.1) * 0.018;
  for (const emitter of lampEmitters) {
    const on = lampOn ? 1 : 0;
    emitter.light.intensity = moodCurrent.lamp * on * flicker;
    emitter.light.color.copy(lampColor);
    emitter.shadeMaterial.emissive.copy(lampColor);
    emitter.shadeMaterial.emissiveIntensity = moodCurrent.shade * on * flicker;
    emitter.glow.material.color.copy(lampColor);
    emitter.glow.material.opacity = 0.3 * on * flicker;
    emitter.pool.material.color.copy(lampColor);
    emitter.pool.material.opacity = moodCurrent.pool * on;
    emitter.bulbMaterial.color.copy(lampOn ? lampColor : lampOffColor);
  }
  for (const emitter of fixtureGlowEmitters) {
    emitter.glowMaterial.emissive.copy(lampColor);
    emitter.glow.material.color.copy(lampColor);
  }
  if (dust) {
    dust.material.opacity = moodCurrent.dust;
    dust.visible = moodCurrent.dust > 0.01;
  }
}

function updateMood(dt, time) {
  const damp = 1 - Math.exp(-dt * 1.8);
  for (const key of ["ambient", "hemi", "fill", "window", "exposure", "lamp", "shade", "pool", "dust", "drift", "parallax", "skyDay", "skyDusk", "skyNight"]) {
    moodCurrent[key] += (moodTarget[key] - moodCurrent[key]) * damp;
  }
  moodCurrent.ambientColor.lerp(moodTarget.ambientColor, damp);
  moodCurrent.windowColor.lerp(moodTarget.windowColor, damp);
  moodCurrent.fillColor.lerp(moodTarget.fillColor, damp);
  moodCurrent.hemiSky.lerp(moodTarget.hemiSky, damp);
  moodCurrent.hemiGround.lerp(moodTarget.hemiGround, damp);
  moodCurrent.background.lerp(moodTarget.background, damp);
  moodCurrent.fog.lerp(moodTarget.fog, damp);
  applyLighting(time);
}

function onPointerMove(event) {
  if (!roomArea) return;
  const rect = roomArea.getBoundingClientRect();
  const target = event.target;
  const overHud = target && typeof target.closest === "function" && target.closest("button");
  const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
  if (!inside || overHud) {
    pointerTarget.x = 0;
    pointerTarget.y = 0;
    return;
  }
  pointerTarget.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointerTarget.y = ((event.clientY - rect.top) / rect.height) * 2 - 1;
}

function updateCamera(dt) {
  if (!camera) return;
  const damp = 1 - Math.exp(-dt * 3);
  pointer.x += (pointerTarget.x - pointer.x) * damp;
  pointer.y += (pointerTarget.y - pointer.y) * damp;
  const drift = reduceMotion ? 0 : moodCurrent.drift;
  const parallax = reduceMotion ? 0 : moodCurrent.parallax;
  camera.position.set(
    CAMERA_BASE.x + pointer.x * 0.17 * parallax + Math.sin(elapsed * 0.12) * 0.02 * drift,
    CAMERA_BASE.y + pointer.y * 0.09 * parallax + Math.sin(elapsed * 0.09 + 1.2) * 0.012 * drift,
    CAMERA_BASE.z + Math.sin(elapsed * 0.07) * 0.016 * drift,
  );
  camera.lookAt(
    LOOK_BASE.x + pointer.x * 0.05 * parallax,
    LOOK_BASE.y + pointer.y * 0.032 * parallax,
    LOOK_BASE.z,
  );
}

function updateIdle() {
  const active = status === "AWAKE";
  for (const entry of itemGroups.values()) {
    const idle = entry.group.userData.idle;
    if (!idle) continue;
    const breath = active && !reduceMotion ? 1 + Math.sin(elapsed * 1.05) * 0.0035 : 1;
    idle.scale.set(breath, 1, breath);
  }
}


function webglAvailable() {
  try {
    const probe = document.createElement("canvas");
    return Boolean(window.WebGLRenderingContext && (probe.getContext("webgl2") || probe.getContext("webgl") || probe.getContext("experimental-webgl")));
  } catch {
    return false;
  }
}

function resize() {
  if (!renderer || !camera || !roomArea) return;
  const width = Math.max(1, roomArea.clientWidth);
  const height = Math.max(1, roomArea.clientHeight);
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

function onVisibility() {
  lastTime = performance.now();
}

function syncScenePause() {
  scenePaused = Boolean(document.querySelector("#chat-screen.is-open") || document.querySelector("#phone-os.is-open"));
  lastTime = performance.now();
}

function onChatVisibility() {
  syncScenePause();
}

function onPhoneVisibility() {
  syncScenePause();
}

function update(snapshot) {
  if (!snapshot) return;
  if (snapshot.status) status = SCHEMA && SCHEMA.normalizeStatus ? SCHEMA.normalizeStatus(snapshot.status) : snapshot.status;
  if (snapshot.room) {
    syncItems(snapshot.room);
    const mood = snapshot.room.moodLighting || (SCHEMA ? SCHEMA.moodForStatus(status) : "REST_DIM");
    applyMood(mood, snapshot.room.lampOn);
    applyRoomFinishes(snapshot.room);
    applyRoomLighting(snapshot.room);
  } else if (SCHEMA) {
    applyMood(SCHEMA.moodForStatus(status), true);
  }
}

function loop(now) {
  frameId = requestAnimationFrame(loop);
  if (!renderer) return;
  const dt = Math.min(Math.max((now - lastTime) / 1000 || 0.016, 0), 0.05);
  lastTime = now;
  if (document.hidden || scenePaused) return;
  elapsed += dt;
  updateMood(dt, elapsed);
  updateCamera(dt);
  updateIdle();
  if (dust && dust.visible) {
    dust.rotation.y += dt * 0.025;
    dust.position.y = Math.sin(elapsed * 0.3) * 0.02;
  }
  renderer.render(scene, camera);
}

function teardown() {
  cancelAnimationFrame(frameId);
  frameId = 0;
  disposePreviews();
  if (resizeObserver) resizeObserver.disconnect();
  resizeObserver = null;
  window.removeEventListener("resize", resize);
  window.removeEventListener("pointermove", onPointerMove);
  document.removeEventListener("visibilitychange", onVisibility);
  window.removeEventListener("aland:chat-visibility", onChatVisibility);
  window.removeEventListener("aland:phone-visibility", onPhoneVisibility);
  if (pmrem) {
    pmrem.dispose();
    pmrem = null;
  }
  for (const entry of itemGroups.values()) {
    if (scene) scene.remove(entry.group);
    disposeGroup(entry.group);
  }
  itemGroups.clear();
  lampEmitters.length = 0;
  fixtureGlowEmitters.length = 0;
  if (scene) {
    scene.traverse((object) => {
      if (object.geometry) object.geometry.dispose();
      if (object.material) {
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) material.dispose();
      }
    });
    scene.environment = null;
    scene.clear();
  }
  if (environmentTarget) {
    environmentTarget.dispose();
    environmentTarget = null;
  }
  for (const texture of Object.values(textures)) texture.dispose();
  for (const key of Object.keys(textures)) delete textures[key];
  if (renderer) renderer.dispose();
  renderer = null;
  scene = null;
  camera = null;
  dust = null;
  ambientLight = null;
  hemisphereLight = null;
  fillLight = null;
  windowLight = null;
  windowSky = null;
  starLayer = null;
  sunGlow = null;
  wallMaterial = null;
  ceilingMaterial = null;
  floorMaterial = null;
}

function fail(reason) {
  teardown();
  if (roomArea) {
    roomArea.classList.remove("room-3d-ready");
    roomArea.classList.add("room-3d-fallback");
  }
  window.ALandRoom3D = { ready: false, update() {}, dispose() {}, reason: String(reason || "unavailable") };
}

function dispose() {
  teardown();
  if (roomArea) {
    roomArea.classList.remove("room-3d-ready");
    roomArea.classList.add("room-3d-fallback");
  }
  window.ALandRoom3D = { ready: false, update() {}, dispose() {} };
}

// ---- aKea 3D item previews ------------------------------------------------
// The main room keeps one WebGL context. aKea uses one extra offscreen context
// to bake cached thumbnails, and at most one interactive context for the open
// product detail sheet. Reusing a single thumbnail renderer avoids exhausting
// mobile WebGL context limits when the shop shows 20+ items.
const previewState = {
  thumbnails: new Map(),
  queue: [],
  queued: new Set(),
  failed: new Set(),
  busy: false,
  renderer: null,
  scene: null,
  camera: null,
  lights: null,
  environmentTarget: null,
  currentGroup: null,
  live: null,
};

function createPreviewLights() {
  const group = new THREE.Group();
  group.add(new THREE.AmbientLight(0xffffff, 1.15));
  group.add(new THREE.HemisphereLight(0xfff3df, 0x3a3430, 1.05));
  const key = new THREE.DirectionalLight(0xfff1dc, 2.5);
  key.position.set(2.2, 3.2, 2.6);
  group.add(key);
  const fill = new THREE.DirectionalLight(0xc7d9e8, 0.95);
  fill.position.set(-2.4, 1.4, 1.8);
  group.add(fill);
  const rim = new THREE.DirectionalLight(0xffd29d, 1.5);
  rim.position.set(0.4, 2.2, -2.4);
  group.add(rim);
  return group;
}

function attachPreviewEnvironment(targetRenderer, targetScene) {
  try {
    const environmentTexture = makeEnvironmentTexture();
    const pmremGenerator = new THREE.PMREMGenerator(targetRenderer);
    const target = pmremGenerator.fromEquirectangular(environmentTexture);
    targetScene.environment = target.texture;
    environmentTexture.dispose();
    pmremGenerator.dispose();
    return target;
  } catch {
    return null;
  }
}

function ensureThumbnailRenderer() {
  if (previewState.renderer) return true;
  if (!webglAvailable()) return false;
  try {
    const canvasElement = document.createElement("canvas");
    const previewRenderer = new THREE.WebGLRenderer({
      canvas: canvasElement,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: "low-power",
    });
    previewRenderer.setPixelRatio(1);
    previewRenderer.setSize(384, 384, false);
    previewRenderer.outputColorSpace = THREE.SRGBColorSpace;
    previewRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    previewRenderer.toneMappingExposure = 1.08;
    previewRenderer.setClearColor(0x000000, 0);
    const previewScene = new THREE.Scene();
    previewScene.background = null;
    const lights = createPreviewLights();
    previewScene.add(lights);
    previewState.renderer = previewRenderer;
    previewState.scene = previewScene;
    previewState.camera = new THREE.PerspectiveCamera(34, 1, 0.01, 100);
    previewState.lights = lights;
    previewState.environmentTarget = attachPreviewEnvironment(previewRenderer, previewScene);
    return true;
  } catch {
    return false;
  }
}

function previewViewDirection(type) {
  if (type === "RUG") return new THREE.Vector3(0.35, 1.25, 0.85);
  if (type === "LIGHT_FIXTURE") return new THREE.Vector3(0.42, 0.18, 1.18);
  if (type === "ARTWORK" || type === "CLOCK") return new THREE.Vector3(0.28, 0.1, 1.2);
  if (type === "LAMP") return new THREE.Vector3(0.58, 0.26, 1.08);
  return new THREE.Vector3(0.55, 0.42, 1.08);
}

function framePreviewCamera(camera, group, width, height, type) {
  const box = new THREE.Box3().setFromObject(group);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  group.position.sub(center);
  const maxDimension = Math.max(size.x, size.y, size.z, 0.05);
  const fov = camera.fov * Math.PI / 180;
  const distance = (maxDimension / 2) / Math.tan(fov / 2) * 1.62;
  const direction = previewViewDirection(type).normalize().multiplyScalar(distance);
  camera.aspect = width / height;
  camera.position.copy(direction);
  camera.near = Math.max(0.005, distance / 120);
  camera.far = Math.max(20, distance * 9);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
}

function buildPreviewGroup(item) {
  if (!item || typeof item !== "object") return null;
  const group = buildItem(item);
  if (!group) return null;
  const scale = Array.isArray(item.scale) && item.scale.length === 3 ? item.scale : [1, 1, 1];
  group.scale.set(
    Math.max(0.05, Number(scale[0]) || 1),
    Math.max(0.05, Number(scale[1]) || 1),
    Math.max(0.05, Number(scale[2]) || 1),
  );
  return group;
}

function waitForPreviewPhoto(group, timeoutMs = 1200) {
  if (!group || !group.userData.photoPending) return Promise.resolve();
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      if (!group.userData.photoPending || Date.now() - startedAt > timeoutMs) {
        window.clearInterval(timer);
        resolve();
      }
    }, 50);
  });
}

async function renderItemThumbnail(item) {
  if (!ensureThumbnailRenderer()) return "";
  const { renderer: previewRenderer, scene: previewScene, camera: previewCamera } = previewState;
  if (previewState.currentGroup) {
    previewScene.remove(previewState.currentGroup);
    disposeGroup(previewState.currentGroup);
    previewState.currentGroup = null;
  }
  const group = buildPreviewGroup(item);
  if (!group) return "";
  previewState.currentGroup = group;
  previewScene.add(group);
  try {
    await waitForPreviewPhoto(group);
    framePreviewCamera(previewCamera, group, 384, 384, item.type);
    previewRenderer.render(previewScene, previewCamera);
    const dataUrl = previewRenderer.domElement.toDataURL("image/png");
    return dataUrl && dataUrl.startsWith("data:image") ? dataUrl : "";
  } catch {
    return "";
  } finally {
    previewScene.remove(group);
    disposeGroup(group);
    if (previewState.currentGroup === group) previewState.currentGroup = null;
  }
}

function processPreviewQueue() {
  if (previewState.busy || !previewState.queue.length) return;
  previewState.busy = true;
  const item = previewState.queue.shift();
  previewState.queued.delete(item.id);
  const run = async () => {
    try {
      const src = await renderItemThumbnail(item);
      if (src) {
        previewState.thumbnails.set(item.id, src);
        window.dispatchEvent(new CustomEvent("aland:akea-preview", { detail: { id: item.id, src } }));
      } else {
        previewState.failed.add(item.id);
      }
    } finally {
      previewState.busy = false;
      processPreviewQueue();
    }
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(() => { run(); }, { timeout: 500 });
  } else {
    window.setTimeout(run, 16);
  }
}

function itemThumbnail(item) {
  const id = item && item.id;
  if (!id) return "";
  const cached = previewState.thumbnails.get(id);
  if (cached) return cached;
  if (previewState.failed.has(id)) return "";
  if (!previewState.queued.has(id) && previewState.queue.length < 80) {
    previewState.queue.push(item);
    previewState.queued.add(id);
    processPreviewQueue();
  }
  return "";
}

function mountItemPreview(canvasElement, item) {
  if (!canvasElement || !item) return false;
  const existing = previewState.live;
  if (existing && existing.canvas === canvasElement && existing.itemId === item.id) return true;
  unmountItemPreview();
  let failedRenderer = null;
  let failedEnvironment = null;
  let failedGroup = null;
  try {
    const rect = canvasElement.getBoundingClientRect();
    const width = Math.max(180, Math.round(rect.width || 300));
    const height = Math.max(180, Math.round(rect.height || 280));
    const previewRenderer = new THREE.WebGLRenderer({
      canvas: canvasElement,
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
    failedRenderer = previewRenderer;
    previewRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
    previewRenderer.setSize(width, height, false);
    previewRenderer.outputColorSpace = THREE.SRGBColorSpace;
    previewRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    previewRenderer.toneMappingExposure = 1.08;
    previewRenderer.setClearColor(0x000000, 0);
    const previewScene = new THREE.Scene();
    previewScene.background = null;
    previewScene.add(createPreviewLights());
    const previewCamera = new THREE.PerspectiveCamera(34, width / height, 0.01, 100);
    const environmentTarget = attachPreviewEnvironment(previewRenderer, previewScene);
    failedEnvironment = environmentTarget;
    const group = buildPreviewGroup(item);
    if (!group) throw new Error("no preview geometry");
    failedGroup = group;
    previewScene.add(group);
    framePreviewCamera(previewCamera, group, width, height, item.type);
    const state = {
      canvas: canvasElement,
      itemId: item.id,
      renderer: previewRenderer,
      scene: previewScene,
      camera: previewCamera,
      group,
      environmentTarget,
      frame: 0,
      rotation: 0,
      dragging: false,
      lastX: 0,
      startedAt: performance.now(),
      resizeObserver: null,
      onPointerDown: null,
      onPointerMove: null,
      onPointerUp: null,
    };
    state.onPointerDown = (event) => {
      state.dragging = true;
      state.lastX = event.clientX;
      canvasElement.classList.add("is-dragging");
      if (canvasElement.setPointerCapture) {
        try { canvasElement.setPointerCapture(event.pointerId); } catch { /* ignore */ }
      }
    };
    state.onPointerMove = (event) => {
      if (!state.dragging) return;
      const delta = event.clientX - state.lastX;
      state.lastX = event.clientX;
      state.rotation += delta * 0.014;
    };
    state.onPointerUp = (event) => {
      state.dragging = false;
      canvasElement.classList.remove("is-dragging");
      if (canvasElement.releasePointerCapture) {
        try { canvasElement.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
      }
    };
    canvasElement.addEventListener("pointerdown", state.onPointerDown);
    canvasElement.addEventListener("pointermove", state.onPointerMove);
    canvasElement.addEventListener("pointerup", state.onPointerUp);
    canvasElement.addEventListener("pointercancel", state.onPointerUp);
    if (typeof ResizeObserver === "function") {
      state.resizeObserver = new ResizeObserver(() => {
        if (previewState.live !== state) return;
        const nextWidth = Math.max(180, Math.round(canvasElement.clientWidth || width));
        const nextHeight = Math.max(180, Math.round(canvasElement.clientHeight || height));
        previewRenderer.setSize(nextWidth, nextHeight, false);
        previewCamera.aspect = nextWidth / nextHeight;
        previewCamera.updateProjectionMatrix();
      });
      state.resizeObserver.observe(canvasElement);
    }
    const loop = (now) => {
      if (previewState.live !== state) return;
      state.frame = window.requestAnimationFrame(loop);
      const elapsedSeconds = (now - state.startedAt) / 1000;
      group.rotation.y = state.rotation + Math.sin(elapsedSeconds * 0.55) * 0.2;
      previewRenderer.render(previewScene, previewCamera);
    };
    previewState.live = state;
    state.frame = window.requestAnimationFrame(loop);
    failedRenderer = null;
    failedEnvironment = null;
    failedGroup = null;
    return true;
  } catch {
    if (failedGroup) disposeGroup(failedGroup);
    if (failedEnvironment) failedEnvironment.dispose();
    if (failedRenderer) {
      failedRenderer.dispose();
      if (failedRenderer.forceContextLoss) {
        try { failedRenderer.forceContextLoss(); } catch { /* ignore */ }
      }
    }
    return false;
  }
}

function unmountItemPreview(canvasElement) {
  const state = previewState.live;
  if (!state || (canvasElement && state.canvas !== canvasElement)) return;
  previewState.live = null;
  window.cancelAnimationFrame(state.frame);
  state.canvas.removeEventListener("pointerdown", state.onPointerDown);
  state.canvas.removeEventListener("pointermove", state.onPointerMove);
  state.canvas.removeEventListener("pointerup", state.onPointerUp);
  state.canvas.removeEventListener("pointercancel", state.onPointerUp);
  if (state.resizeObserver) state.resizeObserver.disconnect();
  state.scene.remove(state.group);
  disposeGroup(state.group);
  if (state.environmentTarget) state.environmentTarget.dispose();
  state.scene.environment = null;
  state.renderer.dispose();
  if (state.renderer.forceContextLoss) {
    try { state.renderer.forceContextLoss(); } catch { /* ignore */ }
  }
}

function disposePreviews() {
  unmountItemPreview();
  if (previewState.currentGroup && previewState.scene) {
    previewState.scene.remove(previewState.currentGroup);
    disposeGroup(previewState.currentGroup);
  }
  previewState.currentGroup = null;
  if (previewState.environmentTarget) previewState.environmentTarget.dispose();
  previewState.environmentTarget = null;
  if (previewState.scene) {
    previewState.scene.traverse((object) => {
      if (object.geometry) object.geometry.dispose();
      if (object.material) {
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) material.dispose();
      }
    });
    previewState.scene.environment = null;
    previewState.scene.clear();
  }
  if (previewState.renderer) {
    previewState.renderer.dispose();
    if (previewState.renderer.forceContextLoss) {
      try { previewState.renderer.forceContextLoss(); } catch { /* ignore */ }
    }
  }
  previewState.renderer = null;
  previewState.scene = null;
  previewState.camera = null;
  previewState.lights = null;
  previewState.queue.length = 0;
  previewState.queued.clear();
  previewState.failed.clear();
  previewState.busy = false;
  previewState.thumbnails.clear();
}





function init() {
  SCHEMA = window.ALandRoomSchema;
  HOST = window.ALandHost;
  if (!canvas || !roomArea) return fail("room canvas missing");
  if (!SCHEMA || !HOST) {
    bootAttempts += 1;
    if (bootAttempts < 40) {
      window.setTimeout(init, 25);
      return;
    }
    return fail("room host missing");
  }
  if (window.ALandRoom3D?.ready) return;
  if (!webglAvailable()) return fail("WebGL unavailable");
  try {
    textures.noise = makeNoiseTexture();
    textures.radial = makeRadialTexture();
    textures.particle = makeParticleTexture();
    textures.windowDay = makeWindowTexture("day");
    textures.windowDusk = makeWindowTexture("dusk");
    textures.windowNight = makeWindowTexture("night");
    textures.stars = makeStarTexture();
    textures.floorWood = makeFloorTexture("WOOD");
    textures.floorTile = makeFloorTexture("TILE");
    textures.floorCarpet = makeFloorTexture("CARPET");
    textures.floorStone = makeFloorTexture("STONE");

    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.8));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.86;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x111114, 1);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x111114);
    scene.fog = new THREE.FogExp2(0x111114, 0.04);
    camera = new THREE.PerspectiveCamera(42, 1, 0.1, 40);

    buildRoomShell();
    buildLights();
    buildDust();

    const environmentTexture = makeEnvironmentTexture();
    try {
      pmrem = new THREE.PMREMGenerator(renderer);
      environmentTarget = pmrem.fromEquirectangular(environmentTexture);
      scene.environment = environmentTarget.texture;
    } finally {
      environmentTexture.dispose();
      if (pmrem) {
        pmrem.dispose();
        pmrem = null;
      }
    }

    resize();
    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(roomArea);
    } else {
      window.addEventListener("resize", resize);
    }
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("aland:chat-visibility", onChatVisibility);
    window.addEventListener("aland:phone-visibility", onPhoneVisibility);
    scenePaused = Boolean(document.querySelector("#chat-screen.is-open"));

    const current = HOST.getState();
    status = current.agent?.status || "ASLEEP";
    update({ status, room: current.room });
    snapMood();
    applyLighting(0);
    renderer.render(scene, camera);

    window.ALandRoom3D = {
      ready: true,
      update,
      dispose,
      itemThumbnail,
      mountItemPreview,
      unmountItemPreview,
      get info() {
        return { items: itemGroups.size, status };
      },
    };
    window.dispatchEvent(new CustomEvent("aland:room3d-ready"));
    roomArea.classList.remove("room-3d-fallback");
    roomArea.classList.add("room-3d-ready");
    lastTime = performance.now();
    frameId = requestAnimationFrame(loop);
  } catch (error) {
    fail(error);
  }
}

window.addEventListener("pagehide", () => {
  if (renderer) teardown();
});

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => requestAnimationFrame(init), { once: true });
} else {
  requestAnimationFrame(init);
}

