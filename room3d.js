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
const textureVariants = new Map();
let textureAnisotropy = 4;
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
let roomba = null;
let roombaObstacles = [];
let roombaNav = null;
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

function makeClockFaceTexture(accent) {
  const size = 512;
  const canvas2d = document.createElement("canvas");
  canvas2d.width = canvas2d.height = size;
  const context = canvas2d.getContext("2d");
  const center = size / 2;
  context.translate(center, center);
  const face = context.createRadialGradient(0, -size * 0.1, size * 0.04, 0, 0, size * 0.5);
  face.addColorStop(0, "#faf5ea");
  face.addColorStop(0.66, "#f0e7d6");
  face.addColorStop(1, "#d6c8b1");
  context.fillStyle = face;
  context.beginPath();
  context.arc(0, 0, size * 0.5, 0, Math.PI * 2);
  context.fill();

  for (let minute = 0; minute < 60; minute += 1) {
    const angle = (minute / 60) * Math.PI * 2;
    const hourMark = minute % 5 === 0;
    const inner = size * (hourMark ? 0.395 : 0.44);
    const outer = size * 0.468;
    context.strokeStyle = hourMark ? "rgba(59,52,45,.9)" : "rgba(104,95,82,.55)";
    context.lineWidth = hourMark ? 5 : 2;
    context.lineCap = "round";
    context.beginPath();
    context.moveTo(Math.sin(angle) * inner, -Math.cos(angle) * inner);
    context.lineTo(Math.sin(angle) * outer, -Math.cos(angle) * outer);
    context.stroke();
  }

  context.fillStyle = "rgba(56,49,42,.92)";
  context.font = `600 ${size * 0.072}px 'Space Grotesk', 'DM Sans', system-ui, sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  for (const [label, hour] of [["12", 0], ["3", 3], ["6", 6], ["9", 9]]) {
    const angle = (hour / 12) * Math.PI * 2;
    const radius = size * 0.292;
    context.fillText(label, Math.sin(angle) * radius, -Math.cos(angle) * radius);
  }

  context.fillStyle = accent || "#c09a63";
  context.beginPath();
  context.arc(0, 0, size * 0.018, 0, Math.PI * 2);
  context.fill();

  const texture = new THREE.CanvasTexture(canvas2d);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = textureAnisotropy;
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

function makeDetailCanvas(size, paint) {
  const canvas2d = document.createElement("canvas");
  canvas2d.width = canvas2d.height = size;
  const context = canvas2d.getContext("2d");
  context.fillStyle = "#f2f2f2";
  context.fillRect(0, 0, size, size);
  paint(context, size);
  return canvas2d;
}

function detailTexture(kind, repeatX, repeatY) {
  // HD canvases so grain, weave, and veining stay crisp at product-shot scale.
  const size = 1024;
  const painters = {
    wood: paintWood, fabric: paintFabric, brushed: paintBrushed,
    ceramic: paintCeramic, marble: paintMarble,
    leather: paintLeather, linen: paintLinen, travertine: paintTravertine,
    rattan: paintRattan, boucle: paintBoucle,
  };
  let seed = kind === "wood" ? 113 : kind === "fabric" ? 227 : kind === "brushed" ? 331
    : kind === "ceramic" ? 449 : kind === "marble" ? 557 : kind === "leather" ? 661
      : kind === "linen" ? 773 : kind === "travertine" ? 887 : kind === "rattan" ? 991 : 1231;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const canvas2d = makeDetailCanvas(size, (context) => painters[kind](context, size, random));
  const texture = new THREE.CanvasTexture(canvas2d);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeatX, repeatY);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function paintWood(context, size, random) {
  // Long, softly varying vertical grain with occasional darker cathedral arcs.
  for (let line = 0; line < 210; line += 1) {
    const x = random() * size;
    const shade = 176 + Math.floor(random() * 62);
    context.strokeStyle = `rgba(${shade},${shade},${shade},${0.16 + random() * 0.36})`;
    context.lineWidth = 0.6 + random() * 2.4;
    context.beginPath();
    context.moveTo(x, -10);
    for (let y = 0; y <= size + 20; y += 24) {
      context.quadraticCurveTo(x + (random() - 0.5) * 9, y - 12, x + (random() - 0.5) * 5, y);
    }
    context.stroke();
  }
  for (let knot = 0; knot < 5; knot += 1) {
    const cx = random() * size;
    const cy = random() * size;
    const radius = 6 + random() * 16;
    for (let ring = 0; ring < 4; ring += 1) {
      context.strokeStyle = `rgba(150,150,150,${0.2 - ring * 0.035})`;
      context.lineWidth = 1;
      context.beginPath();
      context.ellipse(cx, cy, radius + ring * 7, (radius + ring * 7) * 2.4, 0, 0, Math.PI * 2);
      context.stroke();
    }
  }
}

function paintFabric(context, size, random) {
  // Crossed warp/weft threads with slub noise; reads as woven upholstery.
  for (let index = 0; index < size; index += 4) {
    const alpha = 0.1 + random() * 0.2;
    context.fillStyle = `rgba(120,120,120,${alpha})`;
    context.fillRect(index, 0, 1.4, size);
    context.fillStyle = `rgba(255,255,255,${alpha * 0.9})`;
    context.fillRect(index + 2, 0, 1.4, size);
    context.fillStyle = `rgba(120,120,120,${alpha})`;
    context.fillRect(0, index, size, 1.4);
    context.fillStyle = `rgba(255,255,255,${alpha * 0.9})`;
    context.fillRect(0, index + 2, size, 1.4);
  }
  for (let slub = 0; slub < 2600; slub += 1) {
    const shade = 205 + Math.floor(random() * 50);
    context.fillStyle = `rgba(${shade},${shade},${shade},${0.1 + random() * 0.3})`;
    context.fillRect(random() * size, random() * size, 1 + random() * 3, 1 + random() * 2);
  }
}

function paintBrushed(context, size, random) {
  // Fine horizontal polishing lines for brass and steel.
  for (let line = 0; line < 900; line += 1) {
    const y = random() * size;
    const shade = 190 + Math.floor(random() * 65);
    context.strokeStyle = `rgba(${shade},${shade},${shade},${0.05 + random() * 0.2})`;
    context.lineWidth = 0.5 + random() * 1.4;
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(size, y + (random() - 0.5) * 2);
    context.stroke();
  }
}

function paintCeramic(context, size, random) {
  // Quiet glaze speckle and soft pooling so ceramics catch light believably.
  for (let blot = 0; blot < 32; blot += 1) {
    const x = random() * size;
    const y = random() * size;
    const radius = 18 + random() * 90;
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, `rgba(255,255,255,${0.05 + random() * 0.16})`);
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  for (let dot = 0; dot < 2200; dot += 1) {
    const shade = 218 + Math.floor(random() * 37);
    context.fillStyle = `rgba(${shade},${shade},${shade},${0.12 + random() * 0.35})`;
    const radius = 0.4 + random() * 1.1;
    context.beginPath();
    context.arc(random() * size, random() * size, radius, 0, Math.PI * 2);
    context.fill();
  }
}

function paintMarble(context, size, random) {
  // Broad tonal clouds and a few branching veins for stone bases and tops.
  for (let cloud = 0; cloud < 26; cloud += 1) {
    const x = random() * size;
    const y = random() * size;
    const radius = 40 + random() * 150;
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, `rgba(190,190,190,${0.05 + random() * 0.12})`);
    gradient.addColorStop(1, "rgba(190,190,190,0)");
    context.fillStyle = gradient;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  for (let vein = 0; vein < 18; vein += 1) {
    let x = random() * size;
    let y = random() * size;
    const shade = 120 + Math.floor(random() * 70);
    context.strokeStyle = `rgba(${shade},${shade},${shade},${0.08 + random() * 0.18})`;
    context.lineWidth = 0.6 + random() * 2.2;
    context.beginPath();
    context.moveTo(x, y);
    for (let step = 0; step < 9; step += 1) {
      const nx = x + (random() - 0.5) * 95;
      const ny = y + (random() - 0.5) * 95;
      context.quadraticCurveTo(x + (random() - 0.5) * 50, y + (random() - 0.5) * 50, nx, ny);
      x = nx;
      y = ny;
    }
    context.stroke();
  }
}

function paintLeather(context, size, random) {
  // Pebble grain: clustered cells with soft highlight edges.
  for (let cell = 0; cell < 5200; cell += 1) {
    const x = random() * size;
    const y = random() * size;
    const radius = 2.5 + random() * 7;
    const shade = 168 + Math.floor(random() * 70);
    context.fillStyle = `rgba(${shade},${shade},${shade},${0.12 + random() * 0.28})`;
    context.beginPath();
    context.ellipse(x, y, radius, radius * (0.7 + random() * 0.55), random() * Math.PI, 0, Math.PI * 2);
    context.fill();
  }
  for (let crease = 0; crease < 48; crease += 1) {
    context.strokeStyle = `rgba(90,90,90,${0.08 + random() * 0.16})`;
    context.lineWidth = 1 + random() * 2.4;
    context.beginPath();
    let x = random() * size;
    let y = random() * size;
    context.moveTo(x, y);
    for (let step = 0; step < 5; step += 1) {
      x += (random() - 0.5) * 70;
      y += (random() - 0.5) * 40;
      context.lineTo(x, y);
    }
    context.stroke();
  }
}

function paintLinen(context, size, random) {
  // Coarse warp/weft with slubs thicker than fabric — raw linen.
  const step = 7;
  for (let index = 0; index < size; index += step) {
    const alpha = 0.12 + random() * 0.22;
    context.fillStyle = `rgba(130,130,130,${alpha})`;
    context.fillRect(index, 0, 2.4 + random() * 1.2, size);
    context.fillStyle = `rgba(255,255,255,${alpha * 0.85})`;
    context.fillRect(index + 3.2, 0, 2 + random(), size);
    context.fillStyle = `rgba(130,130,130,${alpha})`;
    context.fillRect(0, index, size, 2.4 + random() * 1.2);
    context.fillStyle = `rgba(255,255,255,${alpha * 0.85})`;
    context.fillRect(0, index + 3.2, size, 2 + random());
  }
  for (let slub = 0; slub < 1800; slub += 1) {
    const shade = 210 + Math.floor(random() * 45);
    context.fillStyle = `rgba(${shade},${shade},${shade},${0.12 + random() * 0.28})`;
    context.fillRect(random() * size, random() * size, 2 + random() * 8, 1.5 + random() * 3);
  }
}

function paintTravertine(context, size, random) {
  // Pitted stone: horizontal bedding plus porous holes.
  for (let band = 0; band < 28; band += 1) {
    const y = random() * size;
    const shade = 175 + Math.floor(random() * 55);
    context.fillStyle = `rgba(${shade},${shade},${shade},${0.08 + random() * 0.18})`;
    context.fillRect(0, y, size, 8 + random() * 28);
  }
  for (let pit = 0; pit < 420; pit += 1) {
    const x = random() * size;
    const y = random() * size;
    const radius = 1.5 + random() * 9;
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, `rgba(90,90,90,${0.12 + random() * 0.28})`);
    gradient.addColorStop(0.55, `rgba(160,160,160,${0.08 + random() * 0.12})`);
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }
}

function paintRattan(context, size, random) {
  // Woven cane: crossed open lattice with soft shadow under each strand.
  const cell = 42;
  for (let x = 0; x < size; x += cell) {
    for (let y = 0; y < size; y += cell) {
      const shade = 170 + Math.floor(random() * 70);
      context.fillStyle = `rgba(${shade},${Math.floor(shade * 0.92)},${Math.floor(shade * 0.78)},0.35)`;
      context.fillRect(x + 2, y + 6, cell - 6, 8);
      context.fillRect(x + 6, y + 2, 8, cell - 6);
      context.fillStyle = `rgba(255,255,255,${0.12 + random() * 0.18})`;
      context.fillRect(x + 2, y + 4, cell - 6, 2);
      context.fillRect(x + 4, y + 2, 2, cell - 6);
    }
  }
}

function paintBoucle(context, size, random) {
  // Loop-pile curls: dense soft circles reading as bouclé yarn.
  for (let loop = 0; loop < 3600; loop += 1) {
    const x = random() * size;
    const y = random() * size;
    const radius = 2 + random() * 6;
    const shade = 190 + Math.floor(random() * 55);
    context.fillStyle = `rgba(${shade},${shade},${shade},${0.18 + random() * 0.32})`;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }
  for (let shadePass = 0; shadePass < 18; shadePass += 1) {
    const x = random() * size;
    const y = random() * size;
    const radius = 40 + random() * 120;
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, `rgba(255,255,255,${0.05 + random() * 0.1})`);
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
}

function makeItemTextures() {
  if (textures.wood) return;
  textures.wood = detailTexture("wood", 1.5, 1.5);
  textures.fabric = detailTexture("fabric", 4, 4);
  textures.brushed = detailTexture("brushed", 2, 2);
  textures.ceramic = detailTexture("ceramic", 1, 1);
  textures.marble = detailTexture("marble", 1, 1);
  textures.leather = detailTexture("leather", 2, 2);
  textures.linen = detailTexture("linen", 2.5, 2.5);
  textures.travertine = detailTexture("travertine", 1.2, 1.2);
  textures.rattan = detailTexture("rattan", 3, 3);
  textures.boucle = detailTexture("boucle", 3, 3);
}

function upgradeTextureQuality() {
  const maxAnisotropy = renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy
    ? renderer.capabilities.getMaxAnisotropy()
    : 4;
  textureAnisotropy = Math.min(8, Math.max(1, maxAnisotropy));
  for (const texture of Object.values(textures)) {
    if (!texture || !texture.isTexture) continue;
    texture.anisotropy = textureAnisotropy;
    texture.needsUpdate = true;
  }
  for (const texture of textureVariants.values()) {
    texture.anisotropy = textureAnisotropy;
    texture.needsUpdate = true;
  }
}

function roundedBoxGeometry(width, height, depth, radius = 0.06, curveSegments = 8) {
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
  // ExtrudeGeometry adds bevelThickness beyond both caps, so trim the core
  // depth and re-center: the finished box is exactly `height` tall and sits
  // flush on the surface it is placed on.
  const bevel = Math.min(0.018, corner * 0.55, Math.max(0.0004, height * 0.32));
  const core = Math.max(0.0006, height - bevel * 2);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: core,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments,
  });
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, -core / 2, 0);
  geometry.computeVertexNormals();
  return geometry;
}

function standardMaterial(color, options = {}) {
  const base = {
    color: new THREE.Color(color),
    roughness: options.roughness ?? 0.88,
    metalness: options.metalness ?? 0.02,
    emissive: new THREE.Color(options.emissive || 0x000000),
    emissiveIntensity: options.emissiveIntensity ?? 0,
    bumpMap: options.bumpMap || (options.bump ? textures.noise : null),
    bumpScale: options.bumpScale ?? 0.008,
    roughnessMap: options.roughnessMap || (options.grain ? textures.noise : null),
    map: options.map || null,
    emissiveMap: options.emissiveMap || null,
    envMapIntensity: options.envMapIntensity ?? 0.28,
    side: options.side ?? THREE.FrontSide,
    transparent: Boolean(options.transparent),
    opacity: options.opacity ?? 1,
    depthWrite: options.depthWrite ?? true,
    flatShading: Boolean(options.flatShading),
  };
  if (!options.physical) return new THREE.MeshStandardMaterial(base);
  return new THREE.MeshPhysicalMaterial({
    ...base,
    clearcoat: options.clearcoat ?? 0.4,
    clearcoatRoughness: options.clearcoatRoughness ?? 0.28,
    sheen: options.sheen ?? 0,
    sheenRoughness: options.sheenRoughness ?? 0.85,
    sheenColor: new THREE.Color(options.sheenColor || color),
    specularIntensity: options.specularIntensity ?? 1,
    transmission: options.transmission ?? 0,
    thickness: options.thickness ?? 0,
    ior: options.ior ?? 1.5,
  });
}

function latheGeometry(profile, segments = 48) {
  const points = profile.map(([x, y]) => new THREE.Vector2(Math.max(0.0005, x), y));
  return new THREE.LatheGeometry(points, segments);
}

function tubeAlong(points, radius, tubularSegments = 32, radialSegments = 8, curveType = "catmullrom") {
  const curve = new THREE.CatmullRomCurve3(points.map((point) => new THREE.Vector3(point[0], point[1], point[2])), false, curveType);
  return new THREE.TubeGeometry(curve, tubularSegments, radius, radialSegments, false);
}

function leafGeometry(length = 0.22, width = 0.075, curl = 0.16) {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.bezierCurveTo(width, length * 0.22, width * 0.82, length * 0.72, 0, length);
  shape.bezierCurveTo(-width * 0.82, length * 0.72, -width, length * 0.22, 0, 0);
  const geometry = new THREE.ShapeGeometry(shape, 18);
  const position = geometry.attributes.position;
  for (let index = 0; index < position.count; index += 1) {
    const x = position.getX(index);
    const y = position.getY(index);
    position.setZ(index, -curl * (x * x) / Math.max(0.0001, width) - curl * 0.4 * (y * y) / Math.max(0.0001, length));
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

function addRing(group, material, radius, tube, position, options = {}) {
  const mesh = addMesh(group, new THREE.TorusGeometry(radius, tube, options.radialSegments ?? 12, options.tubularSegments ?? 48), material, position, {
    rotation: options.rotation || [Math.PI / 2, 0, 0],
    castShadow: options.castShadow,
    receiveShadow: options.receiveShadow,
  });
  return mesh;
}

function addEmissiveOrb(group, color, position, opacity = 0.3, scale = 1) {
  const glowMaterial = new THREE.SpriteMaterial({
    map: textures.particle, color, transparent: true, opacity,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const glow = new THREE.Sprite(glowMaterial);
  glow.position.set(position[0], position[1], position[2]);
  glow.scale.set(scale, scale, 1);
  group.add(glow);
  return glow;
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
  mesh.userData.contactShadow = true;
  group.add(mesh);
}

/* ---- shared finish + geometry kit -------------------------------------- */
/* Every piece is built from the same small vocabulary: satin metals, open
 * grain woods, matte woven textiles and glazed ceramics. Keeping the finishes
 * shared is what makes the collection read as one considered set rather than
 * a pile of unrelated primitives. */

function sharedTexture(kind, repeatX = 1, repeatY = 1) {
  const source = textures[kind];
  if (!source) return null;
  const key = `${kind}:${repeatX}:${repeatY}`;
  const cached = textureVariants.get(key);
  if (cached) return cached;
  const clone = source.clone();
  clone.wrapS = clone.wrapT = THREE.RepeatWrapping;
  clone.repeat.set(repeatX, repeatY);
  clone.anisotropy = textureAnisotropy;
  clone.needsUpdate = true;
  textureVariants.set(key, clone);
  return clone;
}

const FINISHES = {
  wood: { roughness: 0.56, metalness: 0.02, envMapIntensity: 0.4, surface: "wood", relief: 0.0035, clearcoat: 0.12, clearcoatRoughness: 0.5 },
  oak: { roughness: 0.66, metalness: 0.01, envMapIntensity: 0.32, surface: "wood", relief: 0.003 },
  fabric: { roughness: 0.96, metalness: 0, envMapIntensity: 0.1, surface: "fabric", relief: 0.0022 },
  velvet: { roughness: 0.84, metalness: 0, envMapIntensity: 0.1, surface: "fabric", relief: 0.0022, sheen: 0.45, sheenRoughness: 0.72 },
  metal: { roughness: 0.34, metalness: 0.9, envMapIntensity: 1, surface: "brushed", relief: 0.0012 },
  darkMetal: { roughness: 0.46, metalness: 0.74, envMapIntensity: 0.72, surface: "brushed", relief: 0.0012 },
  ceramic: { roughness: 0.3, metalness: 0.02, envMapIntensity: 0.55, surface: "ceramic", relief: 0.0012, clearcoat: 0.6, clearcoatRoughness: 0.2 },
  stone: { roughness: 0.3, metalness: 0.02, envMapIntensity: 0.5, surface: "marble", relief: 0.0012, clearcoat: 0.3, clearcoatRoughness: 0.34 },
  matte: { roughness: 0.88, metalness: 0.02, envMapIntensity: 0.18 },
  leather: { roughness: 0.62, metalness: 0.02, envMapIntensity: 0.28, surface: "leather", relief: 0.004, clearcoat: 0.22, clearcoatRoughness: 0.55 },
  linen: { roughness: 0.94, metalness: 0, envMapIntensity: 0.12, surface: "linen", relief: 0.0032, sheen: 0.2, sheenRoughness: 0.9 },
  travertine: { roughness: 0.48, metalness: 0.02, envMapIntensity: 0.42, surface: "travertine", relief: 0.0028, clearcoat: 0.18, clearcoatRoughness: 0.42 },
  rattan: { roughness: 0.82, metalness: 0, envMapIntensity: 0.16, surface: "rattan", relief: 0.0038 },
  boucle: { roughness: 0.9, metalness: 0, envMapIntensity: 0.1, surface: "boucle", relief: 0.0035, sheen: 0.35, sheenRoughness: 0.8 },
};

function itemMaterial(color, finishName = "matte", options = {}) {
  const finish = FINISHES[finishName] || FINISHES.matte;
  const repeat = options.repeat || [1, 1];
  const surface = finish.surface ? sharedTexture(finish.surface, repeat[0], repeat[1]) : null;
  return standardMaterial(color, {
    roughness: finish.roughness,
    metalness: finish.metalness,
    envMapIntensity: finish.envMapIntensity,
    map: surface,
    bumpMap: surface,
    bumpScale: finish.relief ?? 0.002,
    roughnessMap: textures.noise || null,
    physical: options.physical ?? Boolean(finish.clearcoat || finish.sheen),
    clearcoat: finish.clearcoat ?? 0,
    clearcoatRoughness: finish.clearcoatRoughness ?? 0.4,
    sheen: finish.sheen ?? 0,
    sheenRoughness: finish.sheenRoughness ?? 0.85,
    ...options,
  });
}

function tint(color, factor) {
  return new THREE.Color(color).multiplyScalar(factor);
}

function addLathe(group, material, profile, position, options = {}) {
  return addMesh(group, latheGeometry(profile, options.segments ?? 40), material, position, options);
}

function addRod(group, material, from, to, radiusStart, radiusEnd = radiusStart, options = {}) {
  const start = new THREE.Vector3(from[0], from[1], from[2]);
  const end = new THREE.Vector3(to[0], to[1], to[2]);
  const delta = new THREE.Vector3().subVectors(end, start);
  const length = delta.length();
  if (length < 0.0001) return null;
  const geometry = new THREE.CylinderGeometry(radiusEnd, radiusStart, length, options.segments ?? 14, 1, false);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.copy(start).addScaledVector(delta, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
  mesh.castShadow = options.castShadow !== false;
  mesh.receiveShadow = options.receiveShadow !== false;
  group.add(mesh);
  return mesh;
}

function addTube(group, material, points, radius, options = {}) {
  return addMesh(
    group,
    tubeAlong(points, radius, options.tubularSegments ?? 28, options.radialSegments ?? 8),
    material,
    [0, 0, 0],
    options,
  );
}

function addPull(group, material, width, y, z, options = {}) {
  const radius = options.radius ?? 0.0075;
  const reach = options.reach ?? 0.034;
  addRod(group, material, [-width / 2, y, z], [-width / 2, y, z + reach], radius * 0.85, radius * 0.85, { segments: 8 });
  addRod(group, material, [width / 2, y, z], [width / 2, y, z + reach], radius * 0.85, radius * 0.85, { segments: 8 });
  addRod(group, material, [-width / 2, y, z + reach], [width / 2, y, z + reach], radius, radius, { segments: 10 });
}

function buildChair(item) {
  const group = new THREE.Group();
  const inner = new THREE.Group();
  group.add(inner);
  group.userData.idle = inner;

  const palette = item.palette || {};
  const primary = palette.primary || "#6d5d50";
  const upholstery = itemMaterial(primary, "velvet", { repeat: [3, 3] });
  const welt = itemMaterial(tint(primary, 0.76), "fabric", { repeat: [3, 3] });
  const pillow = itemMaterial(palette.accent || "#8a7a68", "fabric", { repeat: [3, 3] });
  const walnut = itemMaterial("#33291f", "wood", { repeat: [2, 2] });
  const brass = itemMaterial("#b08d57", "metal", { repeat: [2, 2] });

  // Splayed tapered legs with brass ferrules. The rear pair runs full height
  // and becomes the back frame, which keeps the silhouette light and honest.
  addRod(inner, walnut, [-0.44, 0.03, 0.4], [-0.36, 0.36, 0.3], 0.014, 0.023, { segments: 14 });
  addRod(inner, walnut, [0.44, 0.03, 0.4], [0.36, 0.36, 0.3], 0.014, 0.023, { segments: 14 });
  addRod(inner, walnut, [-0.42, 0.03, -0.44], [-0.37, 0.88, -0.34], 0.015, 0.024, { segments: 14 });
  addRod(inner, walnut, [0.42, 0.03, -0.44], [0.37, 0.88, -0.34], 0.015, 0.024, { segments: 14 });
  for (const [x, z] of [[-0.44, 0.4], [0.44, 0.4], [-0.42, -0.44], [0.42, -0.44]]) {
    addMesh(inner, new THREE.CylinderGeometry(0.016, 0.017, 0.032, 12), brass, [x, 0.018, z]);
  }

  // Seat frame, cushion and a welt seam that reads as upholstery piping.
  addMesh(inner, roundedBoxGeometry(0.94, 0.07, 0.86, 0.03), walnut, [0, 0.355, 0]);
  addMesh(inner, roundedBoxGeometry(0.93, 0.13, 0.85, 0.065, 10), upholstery, [0, 0.465, 0]);
  addMesh(inner, roundedBoxGeometry(0.945, 0.03, 0.865, 0.024, 10), welt, [0, 0.405, 0]);
  addMesh(inner, roundedBoxGeometry(0.84, 0.035, 0.75, 0.02, 10), itemMaterial(tint(primary, 0.94), "fabric", { repeat: [3, 3] }), [0, 0.528, 0]);

  // Back: walnut top rail with a deeply padded back cushion leaning into it.
  addRod(inner, walnut, [-0.375, 0.88, -0.35], [0.375, 0.88, -0.35], 0.019, 0.019, { segments: 14 });
  addMesh(inner, roundedBoxGeometry(0.9, 0.46, 0.13, 0.06, 10), upholstery, [0, 0.645, -0.285], { rotation: [-0.11, 0, 0] });
  addMesh(inner, roundedBoxGeometry(0.42, 0.27, 0.1, 0.045, 10), pillow, [0.03, 0.555, -0.185], { rotation: [-0.18, 0, 0.07] });

  // Sculpted arms in solid walnut with rounded end caps.
  for (const side of [-1, 1]) {
    addTube(inner, walnut, [
      [side * 0.4, 0.68, -0.35],
      [side * 0.455, 0.705, -0.06],
      [side * 0.445, 0.69, 0.3],
    ], 0.016, { tubularSegments: 24, radialSegments: 9 });
    addMesh(inner, new THREE.SphereGeometry(0.02, 12, 9), walnut, [side * 0.445, 0.69, 0.3]);
    addRod(inner, walnut, [side * 0.42, 0.5, 0.29], [side * 0.445, 0.675, 0.3], 0.013, 0.015, { segments: 12 });
  }

  addContactShadow(group, 0.95, 0.5);
  return group;
}

function buildLamp(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const metal = itemMaterial(palette.primary || "#2c2b30", "darkMetal", { repeat: [2, 2], roughness: 0.4 });
  const shadeMap = sharedTexture("fabric", 4, 2);
  const shadeMaterial = standardMaterial(palette.accent || "#e8d3b0", {
    roughness: 0.86, metalness: 0.02, side: THREE.DoubleSide, envMapIntensity: 0.22,
    map: shadeMap, bumpMap: shadeMap, bumpScale: 0.002, emissiveMap: shadeMap,
    emissive: palette.emissive || "#ffd29d", emissiveIntensity: 1,
  });
  const bulbMaterial = new THREE.MeshBasicMaterial({ color: 0xffe9c9, toneMapped: false });

  // Weighted, softly chamfered base.
  addLathe(group, metal, [
    [0, 0], [0.2, 0], [0.208, 0.012], [0.196, 0.03], [0.13, 0.048],
    [0.058, 0.062], [0.034, 0.078], [0, 0.082],
  ], [0, 0.004, 0], { segments: 48 });
  addRing(group, metal, 0.203, 0.005, [0, 0.012, 0], { radialSegments: 8, tubularSegments: 48 });

  // Slim tapered stem with a collar and a small dimmer wheel.
  addRod(group, metal, [0, 0.075, 0], [0, 1.52, 0], 0.03, 0.016, { segments: 20 });
  addRing(group, metal, 0.033, 0.009, [0, 0.105, 0], { radialSegments: 10, tubularSegments: 32 });
  addMesh(group, new THREE.SphereGeometry(0.019, 14, 10), metal, [0.045, 1.0, 0]);
  addRod(group, metal, [0.012, 1.0, 0], [0.042, 1.0, 0], 0.008, 0.008, { segments: 8 });

  // Drum shade: a lathe profile gives a clean taper and a rolled rim.
  addLathe(group, shadeMaterial, [
    [0.315, 0], [0.319, 0.014], [0.312, 0.052], [0.29, 0.16],
    [0.258, 0.27], [0.238, 0.335], [0.244, 0.352],
  ], [0, 1.5, 0], { segments: 48 });
  addRing(group, shadeMaterial, 0.316, 0.006, [0, 1.505, 0], { radialSegments: 8, tubularSegments: 48 });
  addRing(group, shadeMaterial, 0.242, 0.005, [0, 1.851, 0], { radialSegments: 8, tubularSegments: 42 });

  addMesh(group, new THREE.SphereGeometry(0.06, 18, 14), bulbMaterial, [0, 1.56, 0], { castShadow: false, receiveShadow: false });

  const light = new THREE.PointLight(0xffd29d, 4.5, 7, 2);
  light.position.set(0, 1.55, 0);
  light.castShadow = false;
  group.add(light);

  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: textures.particle, color: 0xffd29d, transparent: true, opacity: 0.32,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  }));
  glow.position.set(0, 1.58, 0);
  glow.scale.set(1.05, 1.05, 1);
  group.add(glow);

  const pool = new THREE.Mesh(
    new THREE.CircleGeometry(1.05, 48),
    new THREE.MeshBasicMaterial({
      map: textures.radial, color: 0xffd29d, transparent: true, opacity: 0.22,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    }),
  );
  pool.rotation.x = -Math.PI / 2;
  pool.position.y = 0.012;
  pool.renderOrder = 1;
  pool.userData.lightPool = true;
  group.add(pool);
  addContactShadow(group, 0.46, 0.34);

  group.userData.lampEmitters = { shadeMaterial, bulbMaterial, glow, pool, light };
  return group;
}

function buildPlant(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const leaf = itemMaterial(palette.primary || "#4f6a4d", "matte", { side: THREE.DoubleSide, roughness: 0.72, envMapIntensity: 0.26 });
  const leafAlt = itemMaterial(palette.accent || "#7b8f66", "matte", { side: THREE.DoubleSide, roughness: 0.76, envMapIntensity: 0.22 });
  const pot = itemMaterial(palette.accent || "#6a4f3d", "ceramic", { repeat: [2, 1] });
  const soil = itemMaterial("#2b221a", "matte", { roughness: 1 });
  const pebble = itemMaterial("#8f877b", "stone", { repeat: [1, 1] });
  const stem = itemMaterial(tint(palette.primary || "#4f6a4d", 0.66), "matte", { roughness: 0.82 });

  // Thrown saucer and pot with a narrow foot, gentle swell and rolled lip.
  addLathe(group, pot, [
    [0, 0], [0.185, 0], [0.198, 0.009], [0.198, 0.023],
    [0.183, 0.025], [0.176, 0.013], [0, 0.013],
  ], [0, 0.002, 0], { segments: 40 });
  addLathe(group, pot, [
    [0, 0], [0.145, 0], [0.158, 0.012], [0.168, 0.12], [0.18, 0.195],
    [0.192, 0.215], [0.192, 0.245], [0.172, 0.248], [0.166, 0.226], [0, 0.222],
  ], [0, 0.012, 0], { segments: 44 });
  addMesh(group, new THREE.CylinderGeometry(0.163, 0.163, 0.022, 32), soil, [0, 0.234, 0]);
  for (const [x, z, size] of [[-0.09, 0.03, 0.013], [0.06, -0.06, 0.011], [0.1, 0.06, 0.009], [-0.03, -0.1, 0.01], [0.02, 0.1, 0.008]]) {
    const stone = addMesh(group, new THREE.SphereGeometry(size, 9, 7), pebble, [x, 0.243, z], { castShadow: false });
    stone.scale.y = 0.62;
  }

  const compact = Array.isArray(item.scale) && Number(item.scale[0]) < 0.9;
  if (compact) {
    // Barrel cacti with a single soft bloom: compact, graphic, calm.
    const bloomMaterial = itemMaterial("#c98a7e", "matte", { roughness: 0.6 });
    for (const [x, radius, z, height] of [[-0.085, 0.05, 0.02, 0.19], [0.015, 0.062, -0.03, 0.26], [0.095, 0.044, 0.055, 0.15]]) {
      const body = addMesh(group, new THREE.SphereGeometry(1, 14, 12), leaf, [x, 0.22 + height, z]);
      body.scale.set(radius, height, radius);
      const bloom = addMesh(group, new THREE.SphereGeometry(radius * 0.34, 10, 8), bloomMaterial, [x, 0.24 + height * 2, z], { castShadow: false });
      bloom.scale.y = 0.7;
    }
    addContactShadow(group, 0.34, 0.3);
    return group;
  }

  // Five slender, gently arcing stems fanned out from the soil.
  const leafGeom = leafGeometry(0.2, 0.068, 0.12);
  for (let index = 0; index < 5; index += 1) {
    const angle = (index / 5) * Math.PI * 2 + 0.4;
    const height = 0.3 + (index % 3) * 0.07;
    const lean = 0.1 + (index % 2) * 0.025;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    addTube(group, stem, [
      [cos * 0.02, 0.23, sin * 0.02],
      [cos * 0.05, 0.32, sin * 0.05],
      [cos * lean, 0.23 + height * 0.78, sin * lean],
      [cos * (lean + 0.03), 0.23 + height, sin * (lean + 0.03)],
    ], 0.0055, { tubularSegments: 18, radialSegments: 6 });
    for (let leafIndex = 0; leafIndex < 3; leafIndex += 1) {
      const progress = 0.42 + leafIndex * 0.22;
      const radius = 0.05 + (lean - 0.05) * progress;
      const y = 0.23 + height * progress;
      const spread = angle + (leafIndex % 2 === 0 ? 1 : -1) * (0.7 + leafIndex * 0.25);
      const blade = addMesh(group, leafGeom, leafIndex % 2 ? leafAlt : leaf, [cos * radius, y, sin * radius], {
        rotation: [0.16, -spread, -1.02 + leafIndex * 0.08],
      });
      blade.scale.setScalar(0.75 + ((index + leafIndex) % 3) * 0.14);
    }
  }
  for (const [angle, size] of [[0.25, 1.5], [3.45, 1.34]]) {
    const crown = addMesh(group, leafGeom, leaf, [Math.cos(angle) * 0.05, 0.5, Math.sin(angle) * 0.05], {
      rotation: [0.1, -angle, -0.52],
    });
    crown.scale.setScalar(size);
  }
  addContactShadow(group, 0.42, 0.34);
  return group;
}

function buildRug(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const field = itemMaterial(palette.primary || "#4a3a35", "fabric", { repeat: [6, 4], roughness: 1, envMapIntensity: 0.04 });
  const border = itemMaterial(palette.accent || "#7a5c4b", "fabric", { repeat: [6, 4], roughness: 1, envMapIntensity: 0.04 });
  const panel = itemMaterial(tint(palette.primary || "#4a3a35", 1.07), "fabric", { repeat: [5, 3], roughness: 1, envMapIntensity: 0.04 });
  const fringe = itemMaterial("#d9ccb6", "matte", { roughness: 1 });

  // Three stacked, rounded layers make a quiet border without hard corners.
  addMesh(group, roundedBoxGeometry(1.9, 0.03, 1.3, 0.2, 10), field, [0, 0.015, 0], { castShadow: false, receiveShadow: true });
  addMesh(group, roundedBoxGeometry(1.66, 0.008, 1.06, 0.16, 10), border, [0, 0.032, 0], { castShadow: false, receiveShadow: true });
  addMesh(group, roundedBoxGeometry(1.5, 0.006, 0.9, 0.12, 10), panel, [0, 0.038, 0], { castShadow: false, receiveShadow: true });

  const strand = new THREE.CylinderGeometry(0.004, 0.0055, 0.075, 6);
  for (const end of [-1, 1]) {
    for (let index = 0; index < 15; index += 1) {
      const x = -0.82 + index * (1.64 / 14);
      addMesh(group, strand, fringe, [x, 0.014, end * 0.685], { rotation: [Math.PI / 2, 0, 0], castShadow: false });
    }
  }
  return group;
}

function buildTable(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const top = itemMaterial(palette.primary || "#5a4434", "wood", { repeat: [2, 2] });
  const legMaterial = itemMaterial(palette.accent || "#8b6a4e", "wood", { repeat: [2, 2], roughness: 0.6 });
  const brass = itemMaterial("#b08d57", "metal", { repeat: [2, 2] });

  // Rounded-edge top with a slim brass inlay ring.
  addLathe(group, top, [
    [0, 0], [0.4, 0], [0.42, 0.008], [0.432, 0.022],
    [0.425, 0.04], [0.4, 0.046], [0, 0.046],
  ], [0, 0.556, 0], { segments: 56 });
  addRing(group, brass, 0.35, 0.003, [0, 0.604, 0], { radialSegments: 6, tubularSegments: 56 });
  addMesh(group, new THREE.CylinderGeometry(0.345, 0.345, 0.075, 40), legMaterial, [0, 0.518, 0]);

  for (let index = 0; index < 3; index += 1) {
    const angle = (index / 3) * Math.PI * 2 + Math.PI / 6;
    const footX = Math.cos(angle) * 0.335;
    const footZ = Math.sin(angle) * 0.335;
    addRod(group, legMaterial, [footX, 0.04, footZ], [Math.cos(angle) * 0.25, 0.49, Math.sin(angle) * 0.25], 0.013, 0.027, { segments: 16 });
    addMesh(group, new THREE.CylinderGeometry(0.014, 0.017, 0.042, 12), brass, [footX, 0.021, footZ]);
  }
  addContactShadow(group, 0.58, 0.36);
  return group;
}

function buildCabinet(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const carcass = itemMaterial(palette.primary || "#e3ddd2", "wood", { repeat: [2, 2], roughness: 0.6 });
  const front = itemMaterial(palette.accent || "#b9a98f", "wood", { repeat: [2, 2], roughness: 0.58 });
  const walnut = itemMaterial("#3a2f26", "wood", { repeat: [2, 2] });
  const brass = itemMaterial("#b08d57", "metal", { repeat: [2, 2] });

  // Recessed plinth, tapered feet, clean carcass and a slim overhanging top.
  addMesh(group, roundedBoxGeometry(0.9, 0.08, 0.4, 0.02), walnut, [0, 0.1, 0]);
  for (const [x, z] of [[-0.42, -0.16], [0.42, -0.16], [-0.42, 0.16], [0.42, 0.16]]) {
    addRod(group, walnut, [x, 0.012, z], [x, 0.1, z], 0.012, 0.02, { segments: 12 });
    addMesh(group, new THREE.CylinderGeometry(0.014, 0.016, 0.026, 12), brass, [x, 0.014, z]);
  }
  addMesh(group, roundedBoxGeometry(1.0, 0.64, 0.46, 0.028), carcass, [0, 0.42, 0]);
  addMesh(group, roundedBoxGeometry(1.06, 0.036, 0.52, 0.018), carcass, [0, 0.758, 0]);

  for (let index = 0; index < 3; index += 1) {
    const y = 0.235 + index * 0.2;
    addMesh(group, roundedBoxGeometry(0.86, 0.19, 0.03, 0.014), front, [0, y, 0.244]);
    addPull(group, brass, 0.34, y, 0.259);
    if (index < 2) addMesh(group, new THREE.BoxGeometry(0.9, 0.011, 0.008), walnut, [0, y + 0.1, 0.236], { castShadow: false });
  }

  addContactShadow(group, 0.62, 0.4);
  return group;
}

function buildShelf(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const board = itemMaterial(palette.primary || "#4b3b30", "wood", { repeat: [2, 1] });
  const brass = itemMaterial(palette.accent || "#a87b4f", "metal", { repeat: [2, 2] });
  const paper = itemMaterial("#e6dcc6", "matte", { roughness: 0.95 });
  const coverA = itemMaterial("#5c6b62", "fabric", { repeat: [2, 2], roughness: 0.9 });
  const coverB = itemMaterial("#8c5a45", "fabric", { repeat: [2, 2], roughness: 0.9 });
  const bowlMaterial = itemMaterial("#c9b9a0", "ceramic", { repeat: [1, 1] });

  addMesh(group, roundedBoxGeometry(0.92, 0.05, 0.26, 0.014), board, [0, 0, 0.13]);

  // Slim brass L-brackets with a diagonal stay: light, architectural, tidy.
  for (const side of [-1, 1]) {
    const x = side * 0.33;
    addMesh(group, new THREE.BoxGeometry(0.034, 0.2, 0.014), brass, [x, -0.125, 0.008]);
    addMesh(group, new THREE.BoxGeometry(0.034, 0.014, 0.2), brass, [x, -0.032, 0.105]);
    addRod(group, brass, [x, -0.222, 0.012], [x, -0.04, 0.198], 0.006, 0.006, { segments: 8 });
  }

  // A curated pair of books and a small bowl, sitting exactly on the board.
  const books = [
    { x: -0.25, y: 0.042, width: 0.2, thickness: 0.034, depth: 0.15, angle: 0.14, cover: coverA },
    { x: -0.235, y: 0.074, width: 0.182, thickness: 0.03, depth: 0.136, angle: -0.12, cover: coverB },
  ];
  for (const spec of books) {
    const book = new THREE.Group();
    book.position.set(spec.x, spec.y, 0.13);
    book.rotation.y = spec.angle;
    group.add(book);
    addMesh(book, roundedBoxGeometry(spec.width - 0.015, spec.thickness - 0.005, spec.depth - 0.012, 0.003), paper, [0.006, 0, 0.002]);
    addMesh(book, roundedBoxGeometry(spec.width, 0.004, spec.depth, 0.002), spec.cover, [0, -spec.thickness / 2 + 0.002, 0]);
    addMesh(book, roundedBoxGeometry(spec.width, 0.004, spec.depth, 0.002), spec.cover, [0, spec.thickness / 2 - 0.002, 0]);
    addMesh(book, roundedBoxGeometry(0.012, spec.thickness, spec.depth, 0.002), spec.cover, [-spec.width / 2 + 0.006, 0, 0]);
  }
  addLathe(group, bowlMaterial, [
    [0, 0], [0.055, 0], [0.07, 0.02], [0.072, 0.05],
    [0.06, 0.055], [0.052, 0.03], [0, 0.03],
  ], [0.24, 0.025, 0.13], { segments: 32 });

  return group;
}

function buildVase(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const ceramic = itemMaterial(palette.primary || "#8a9a90", "ceramic", { repeat: [1, 1] });
  const rim = itemMaterial(palette.accent || "#d9cbb7", "matte", { roughness: 0.55, metalness: 0.18, envMapIntensity: 0.4 });
  const stemMaterial = itemMaterial(palette.accent || "#d9cbb7", "matte", { roughness: 0.9 });

  // Softly swelling body, pinched neck, rolled lip and a hollow interior.
  addLathe(group, ceramic, [
    [0, 0], [0.085, 0], [0.096, 0.008], [0.13, 0.035],
    [0.16, 0.09], [0.171, 0.14], [0.158, 0.2], [0.125, 0.255],
    [0.088, 0.3], [0.072, 0.35], [0.084, 0.39], [0.08, 0.415],
    [0.062, 0.418], [0.056, 0.385], [0.05, 0.345], [0, 0.34],
  ], [0, 0, 0], { segments: 48 });
  addRing(group, rim, 0.073, 0.006, [0, 0.413, 0], { radialSegments: 8, tubularSegments: 40 });

  // Three dried stems give the silhouette some life without stealing focus.
  for (let index = 0; index < 3; index += 1) {
    const angle = index * 2.1 + 0.4;
    const lean = 0.05 + index * 0.018;
    const top = 0.58 + index * 0.048;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    addTube(group, stemMaterial, [
      [0, 0.32, 0],
      [cos * 0.02, 0.44, sin * 0.02],
      [cos * lean, top * 0.8, sin * lean],
      [cos * lean * 1.2, top, sin * lean * 1.2],
    ], 0.0038, { tubularSegments: 12, radialSegments: 5 });
    const head = addMesh(group, new THREE.SphereGeometry(0.011, 8, 6), stemMaterial, [cos * lean * 1.2, top + 0.018, sin * lean * 1.2], { castShadow: false });
    head.scale.set(1, 2.4, 1);
  }

  addContactShadow(group, 0.34, 0.2);
  return group;
}

function buildClock(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const body = itemMaterial(palette.primary || "#343337", "darkMetal", { repeat: [2, 2], roughness: 0.48 });
  const brass = itemMaterial(palette.accent || "#c39a5e", "metal", { repeat: [2, 2] });
  const faceTexture = makeClockFaceTexture(palette.accent || "#c09a63");
  const faceMaterial = standardMaterial("#f4ecdd", {
    map: faceTexture, roughness: 0.42, metalness: 0, envMapIntensity: 0.35,
    physical: true, clearcoat: 0.8, clearcoatRoughness: 0.08,
  });
  const handMaterial = itemMaterial("#2f2a25", "matte", { roughness: 0.5 });
  const secondMaterial = itemMaterial(palette.accent || "#c39a5e", "metal", { repeat: [1, 1], roughness: 0.4 });

  addMesh(group, new THREE.CylinderGeometry(0.235, 0.235, 0.05, 56), body, [0, 0, 0.025], { rotation: [Math.PI / 2, 0, 0] });
  addMesh(group, new THREE.CircleGeometry(0.2, 56), faceMaterial, [0, 0, 0.055], { castShadow: false, receiveShadow: false });
  addRing(group, brass, 0.213, 0.013, [0, 0, 0.052], { radialSegments: 12, tubularSegments: 56, rotation: [0, 0, 0] });

  // Classic 10:10 staging: tapered hands on a shared pivot just above the face.
  const handGeometry = (length, width) => {
    const shape = new THREE.Shape();
    shape.moveTo(-width * 0.55, -0.012);
    shape.lineTo(width * 0.55, -0.012);
    shape.lineTo(width * 0.2, length);
    shape.lineTo(-width * 0.2, length);
    shape.closePath();
    return new THREE.ShapeGeometry(shape);
  };
  const hand = (length, width, turn, material, pinSize) => {
    const pivot = new THREE.Group();
    pivot.position.set(0, 0, 0.066);
    pivot.rotation.z = -turn;
    const mesh = new THREE.Mesh(handGeometry(length, width), material);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    pivot.add(mesh);
    if (pinSize) {
      const pin = new THREE.Mesh(new THREE.CylinderGeometry(pinSize, pinSize, 0.008, 12), brass);
      pin.rotation.x = Math.PI / 2;
      pin.position.z = 0.004;
      pivot.add(pin);
    }
    group.add(pivot);
  };
  hand(0.104, 0.015, (10.25 / 12) * Math.PI * 2, handMaterial, 0.012);
  hand(0.15, 0.01, (10 / 60) * Math.PI * 2, handMaterial);
  hand(0.168, 0.0045, (35 / 60) * Math.PI * 2, secondMaterial);

  group.userData.disposableTextures = [faceTexture];
  return group;
}

function buildCandle(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const metal = itemMaterial(palette.primary || "#c6a46a", "metal", { repeat: [2, 2] });
  const wax = itemMaterial(palette.accent || "#f2dfb8", "matte", { roughness: 0.62, envMapIntensity: 0.26 });
  const wickMaterial = itemMaterial("#3b332b", "matte", { roughness: 0.95 });
  const flameOuter = new THREE.MeshBasicMaterial({ color: 0xffb45e, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const flameCore = new THREE.MeshBasicMaterial({ color: 0xfff2cf, toneMapped: false });

  // Brass tray, turned stem, cup and a softly melted wax pillar.
  addLathe(group, metal, [
    [0, 0], [0.105, 0], [0.118, 0.008], [0.118, 0.022],
    [0.104, 0.026], [0.098, 0.016], [0, 0.012],
  ], [0, 0.002, 0], { segments: 36 });
  addRod(group, metal, [0, 0.02, 0], [0, 0.085, 0], 0.016, 0.011, { segments: 16 });
  addLathe(group, metal, [
    [0, 0], [0.05, 0], [0.062, 0.012], [0.062, 0.045],
    [0.056, 0.048], [0.052, 0.03], [0, 0.03],
  ], [0, 0.1, 0], { segments: 32 });
  addLathe(group, wax, [
    [0, 0], [0.041, 0], [0.044, 0.012], [0.043, 0.11],
    [0.04, 0.14], [0.03, 0.148], [0, 0.144],
  ], [0, 0.138, 0], { segments: 32 });
  addRing(group, wax, 0.034, 0.004, [0, 0.278, 0], { radialSegments: 6, tubularSegments: 28 });
  addRod(group, wickMaterial, [0, 0.276, 0], [0, 0.298, 0], 0.0035, 0.0025, { segments: 6 });

  addMesh(group, new THREE.ConeGeometry(0.013, 0.045, 12), flameOuter, [0, 0.318, 0], { castShadow: false, receiveShadow: false });
  addMesh(group, new THREE.ConeGeometry(0.007, 0.028, 10), flameCore, [0, 0.312, 0], { castShadow: false, receiveShadow: false });
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: textures.particle, color: 0xffc477, transparent: true, opacity: 0.3,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  }));
  glow.position.set(0, 0.318, 0);
  glow.scale.set(0.27, 0.27, 1);
  group.add(glow);
  addContactShadow(group, 0.24, 0.14);
  return group;
}

function buildBooks(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const cover = itemMaterial(palette.primary || "#7a3f36", "fabric", { repeat: [2, 2], roughness: 0.82 });
  const paper = itemMaterial("#e8ddc7", "matte", { roughness: 0.95 });
  const band = itemMaterial(palette.accent || "#c7a766", "metal", { repeat: [2, 2], roughness: 0.5, metalness: 0.35 });

  const specs = [
    { x: 0, z: 0, width: 0.33, thickness: 0.052, depth: 0.25, angle: 0.08 },
    { x: -0.008, z: 0.01, width: 0.3, thickness: 0.046, depth: 0.23, angle: -0.09 },
    { x: 0.006, z: -0.008, width: 0.275, thickness: 0.04, depth: 0.21, angle: 0.15 },
    { x: -0.004, z: 0.004, width: 0.245, thickness: 0.034, depth: 0.195, angle: -0.05 },
  ];

  let bottom = 0;
  let top = null;
  for (const spec of specs) {
    const book = new THREE.Group();
    book.position.set(spec.x, bottom + spec.thickness / 2, spec.z);
    book.rotation.y = spec.angle;
    group.add(book);
    addMesh(book, roundedBoxGeometry(spec.width - 0.016, spec.thickness - 0.006, spec.depth - 0.012, 0.003), paper, [0.007, 0, 0.002]);
    addMesh(book, roundedBoxGeometry(spec.width, 0.004, spec.depth, 0.002), cover, [0, -spec.thickness / 2 + 0.002, 0]);
    addMesh(book, roundedBoxGeometry(spec.width, 0.004, spec.depth, 0.002), cover, [0, spec.thickness / 2 - 0.002, 0]);
    addMesh(book, roundedBoxGeometry(0.014, spec.thickness, spec.depth, 0.002), cover, [-spec.width / 2 + 0.007, 0, 0]);
    addMesh(book, roundedBoxGeometry(0.017, 0.016, spec.depth * 0.55, 0.002), band, [-spec.width / 2 + 0.007, spec.thickness * 0.12, 0]);
    top = { y: bottom + spec.thickness, spec };
    bottom += spec.thickness;
  }

  // A ribbon marker on the top volume keeps the stack from feeling inert.
  const ribbon = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.0025, 0.13), band);
  ribbon.position.set(top.spec.x, top.y + 0.001, top.spec.z + top.spec.depth * 0.42);
  ribbon.rotation.y = top.spec.angle;
  ribbon.castShadow = false;
  group.add(ribbon);

  addContactShadow(group, 0.4, 0.28);
  return group;
}

function buildTrinket(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const variant = item.variant || "SCULPTURE";
  const body = itemMaterial(palette.primary || "#7d6b57", "ceramic", { repeat: [1, 1] });
  const trim = itemMaterial(palette.accent || "#c9b291", "matte", { roughness: 0.62, envMapIntensity: 0.3 });
  const metal = itemMaterial(palette.accent || "#c9b291", "metal", { repeat: [1, 1], roughness: 0.42 });

  if (variant === "GEM_CLUSTER") {
    const base = addMesh(group, new THREE.IcosahedronGeometry(0.1, 0), trim, [0, 0.05, 0]);
    base.scale.set(1.3, 0.55, 1.1);
    const crystals = [
      { x: 0, z: 0, h: 0.24, r: 0.04, tilt: 0, turn: 0 },
      { x: 0.058, z: 0.03, h: 0.16, r: 0.03, tilt: 0.38, turn: 0.6 },
      { x: -0.052, z: 0.038, h: 0.14, r: 0.028, tilt: -0.34, turn: 2.2 },
      { x: 0.022, z: -0.062, h: 0.12, r: 0.024, tilt: 0.3, turn: 4.1 },
      { x: -0.048, z: -0.042, h: 0.095, r: 0.02, tilt: -0.26, turn: 5.2 },
    ];
    for (const crystal of crystals) {
      addMesh(group, new THREE.CylinderGeometry(0.005, crystal.r, crystal.h, 6), body,
        [crystal.x, 0.05 + crystal.h * 0.45, crystal.z],
        { rotation: [crystal.tilt, crystal.turn, crystal.tilt * 0.4] });
    }
    addContactShadow(group, 0.3, 0.2);
    return group;
  }

  if (variant === "GLOBE") {
    addLathe(group, metal, [
      [0, 0], [0.078, 0], [0.088, 0.01], [0.07, 0.022],
      [0.03, 0.032], [0.028, 0.052], [0.052, 0.066], [0, 0.068],
    ], [0, 0, 0], { segments: 36 });
    addMesh(group, new THREE.SphereGeometry(0.088, 28, 20), body, [0, 0.165, 0]);
    addRing(group, metal, 0.092, 0.0055, [0, 0.165, 0], { radialSegments: 8, tubularSegments: 40, rotation: [Math.PI / 2, 0, 0.4] });
    addMesh(group, new THREE.SphereGeometry(0.015, 12, 8), metal, [0, 0.272, 0]);
    addContactShadow(group, 0.26, 0.2);
    return group;
  }

  if (variant === "STONE_STACK") {
    const stones = [
      { y: 0.036, rx: 0.118, ry: 0.052, rz: 0.102, turn: 0.2 },
      { y: 0.116, rx: 0.098, ry: 0.047, rz: 0.088, turn: -0.5 },
      { y: 0.188, rx: 0.078, ry: 0.041, rz: 0.07, turn: 0.9 },
      { y: 0.25, rx: 0.057, ry: 0.033, rz: 0.051, turn: -0.3 },
      { y: 0.302, rx: 0.037, ry: 0.027, rz: 0.033, turn: 0.4 },
    ];
    stones.forEach((stone, index) => {
      const pebble = addMesh(group, new THREE.SphereGeometry(1, 20, 14), index % 2 ? trim : body,
        [index * 0.005 - 0.01, stone.y, index % 2 ? 0.006 : -0.005], { rotation: [0, stone.turn, 0] });
      pebble.scale.set(stone.rx, stone.ry, stone.rz);
    });
    addContactShadow(group, 0.32, 0.2);
    return group;
  }

  if (variant === "TEAPOT") {
    addLathe(group, body, [
      [0, 0], [0.082, 0], [0.096, 0.012], [0.112, 0.05], [0.115, 0.09],
      [0.1, 0.126], [0.076, 0.146], [0.07, 0.15], [0, 0.15],
    ], [0, 0, 0], { segments: 40 });
    addLathe(group, trim, [
      [0, 0], [0.072, 0], [0.066, 0.012], [0.04, 0.03], [0.018, 0.038], [0, 0.04],
    ], [0, 0.148, 0], { segments: 32 });
    addMesh(group, new THREE.SphereGeometry(0.016, 12, 8), metal, [0, 0.2, 0]);
    addTube(group, body, [
      [0.1, 0.075, 0], [0.155, 0.095, 0], [0.185, 0.135, 0], [0.195, 0.168, 0],
    ], 0.016, { tubularSegments: 16, radialSegments: 8 });
    addTube(group, trim, [
      [-0.1, 0.125, 0], [-0.155, 0.13, 0], [-0.176, 0.09, 0], [-0.155, 0.054, 0], [-0.105, 0.05, 0],
    ], 0.011, { tubularSegments: 20, radialSegments: 8 });
    addContactShadow(group, 0.3, 0.2);
    return group;
  }

  if (variant === "FIGURINE") {
    addLathe(group, trim, [
      [0, 0], [0.085, 0], [0.09, 0.01], [0.075, 0.02], [0, 0.022],
    ], [0, 0, 0], { segments: 32 });
    const torso = addMesh(group, new THREE.SphereGeometry(0.075, 20, 14), body, [0, 0.1, 0]);
    torso.scale.set(1, 1.15, 0.85);
    const head = addMesh(group, new THREE.SphereGeometry(0.052, 18, 12), body, [0, 0.215, 0.014]);
    head.scale.set(1, 0.95, 0.95);
    addMesh(group, new THREE.ConeGeometry(0.02, 0.052, 10), trim, [-0.036, 0.272, -0.002], { rotation: [0.25, 0, 0.35] });
    addMesh(group, new THREE.ConeGeometry(0.02, 0.052, 10), trim, [0.036, 0.272, -0.002], { rotation: [0.25, 0, -0.35] });
    addMesh(group, new THREE.SphereGeometry(0.021, 12, 8), trim, [0, 0.206, 0.062]);
    addTube(group, trim, [
      [0, 0.09, -0.07], [0.02, 0.122, -0.116], [0.056, 0.162, -0.116],
    ], 0.012, { tubularSegments: 12, radialSegments: 6 });
    addContactShadow(group, 0.26, 0.2);
    return group;
  }

  // SCULPTURE — a twisted ceramic ribbon rising from a small metal foot.
  addLathe(group, metal, [
    [0, 0], [0.11, 0], [0.115, 0.012], [0.1, 0.022], [0, 0.024],
  ], [0, 0, 0], { segments: 36 });
  const twist = [];
  for (let step = 0; step <= 24; step += 1) {
    const t = step / 24;
    const angle = t * Math.PI * 2.2;
    const radius = 0.056 - t * 0.012;
    twist.push([Math.cos(angle) * radius, 0.026 + t * 0.26, Math.sin(angle) * radius]);
  }
  addTube(group, body, twist, 0.016, { tubularSegments: 48, radialSegments: 8 });
  const tip = twist[twist.length - 1];
  addMesh(group, new THREE.SphereGeometry(0.026, 16, 12), metal, [tip[0], tip[1] + 0.028, tip[2]]);
  addContactShadow(group, 0.3, 0.2);
  return group;
}

function artworkPhotoUrl(url) {
  const value = String(url || "").trim();
  if (!value) return "";
  return `/api/akea/photo?url=${encodeURIComponent(value)}`;
}

function buildArtwork(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const aspect = Math.max(0.25, Math.min(4, Number(item.imageAspect) || 1.4));
  const maxWidth = 0.74;
  const maxHeight = 0.56;
  let artWidth = maxWidth;
  let artHeight = maxWidth / aspect;
  if (artHeight > maxHeight) {
    artHeight = maxHeight;
    artWidth = maxHeight * aspect;
  }
  const frameMaterial = itemMaterial(palette.accent || "#c8a06a", "wood", { repeat: [2, 2], roughness: 0.5 });
  const linerMaterial = itemMaterial(tint(palette.accent || "#c8a06a", 0.72), "matte", { roughness: 0.62, metalness: 0.25, envMapIntensity: 0.35 });
  const matMaterial = standardMaterial("#f1e9da", { roughness: 0.92, metalness: 0 });

  // Deep outer frame, a fine liner and a generous mat: a proper gallery hang.
  addMesh(group, roundedBoxGeometry(artWidth + 0.16, artHeight + 0.16, 0.052, 0.026), frameMaterial, [0, 0, 0.032], { castShadow: false, receiveShadow: true });
  addMesh(group, roundedBoxGeometry(artWidth + 0.1, artHeight + 0.1, 0.012, 0.008), linerMaterial, [0, 0, 0.053], { castShadow: false, receiveShadow: true });
  addMesh(group, new THREE.PlaneGeometry(artWidth + 0.06, artHeight + 0.06), matMaterial, [0, 0, 0.06], { castShadow: false, receiveShadow: true });

  const placeholder = makeArtTexture(palette.primary, palette.accent);
  const artMaterial = new THREE.MeshStandardMaterial({ map: placeholder, roughness: 0.72, metalness: 0, envMapIntensity: 0.12 });
  const art = new THREE.Mesh(new THREE.PlaneGeometry(artWidth, artHeight), artMaterial);
  art.position.set(0, 0, 0.063);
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
      texture.anisotropy = textureAnisotropy;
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
  const palette = item.palette || {};
  const metal = itemMaterial(palette.primary || "#2c2b30", "darkMetal", { repeat: [2, 2], roughness: 0.42 });
  const brass = itemMaterial("#b08d57", "metal", { repeat: [2, 2] });
  const shadeMap = sharedTexture("fabric", 4, 2);
  const glowMaterial = standardMaterial(palette.accent || "#f3d7ad", {
    roughness: 0.8, metalness: 0.02, side: THREE.DoubleSide, envMapIntensity: 0.18,
    map: shadeMap, bumpMap: shadeMap, bumpScale: 0.002,
    emissive: palette.emissive || "#ffd29d", emissiveIntensity: 0.9,
  });
  const bulbMaterial = new THREE.MeshBasicMaterial({ color: 0xffe9c9, toneMapped: false });

  // Ceiling canopy, drop cord and a slim brass sleeve.
  addMesh(group, new THREE.CylinderGeometry(0.09, 0.1, 0.028, 32), metal, [0, -0.014, 0]);
  addRing(group, metal, 0.088, 0.005, [0, -0.028, 0], { radialSegments: 6, tubularSegments: 32 });
  addRod(group, metal, [0, -0.03, 0], [0, -0.112, 0], 0.006, 0.006, { segments: 8 });
  addMesh(group, new THREE.CylinderGeometry(0.012, 0.012, 0.026, 12), brass, [0, -0.116, 0]);

  // Bell shade outside, warm liner inside so it reads from below.
  addLathe(group, metal, [
    [0.196, -0.36], [0.2, -0.348], [0.193, -0.32], [0.17, -0.26],
    [0.13, -0.2], [0.085, -0.15], [0.045, -0.122], [0.028, -0.115],
  ], [0, 0, 0], { segments: 48 });
  addRing(group, metal, 0.196, 0.005, [0, -0.358, 0], { radialSegments: 8, tubularSegments: 48 });
  addLathe(group, glowMaterial, [
    [0.188, -0.35], [0.192, -0.338], [0.182, -0.312], [0.158, -0.255],
    [0.12, -0.2], [0.078, -0.152], [0.04, -0.124], [0.026, -0.117],
  ], [0, 0, 0], { segments: 48, castShadow: false });

  addMesh(group, new THREE.SphereGeometry(0.045, 16, 12), bulbMaterial, [0, -0.33, 0], { castShadow: false, receiveShadow: false });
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

/* ---- refined collection builders ---------------------------------------- */
/* New aKea pieces use dedicated silhouettes and the HD finish kit (leather,
 * linen, bouclé, travertine, rattan) so each object reads as a real material
 * rather than a recoloured primitive. */

function buildSofa(item) {
  const group = new THREE.Group();
  const inner = new THREE.Group();
  group.add(inner);
  group.userData.idle = inner;

  const palette = item.palette || {};
  const body = itemMaterial(palette.primary || "#6b5344", "linen", { repeat: [3, 2] });
  const cushion = itemMaterial(palette.primary || "#6b5344", "boucle", { repeat: [3, 3] });
  const piped = itemMaterial(tint(palette.primary || "#6b5344", 0.78), "linen", { repeat: [3, 2] });
  const pillowA = itemMaterial(palette.accent || "#c4a882", "linen", { repeat: [2, 2] });
  const pillowB = itemMaterial(tint(palette.accent || "#c4a882", 0.82), "boucle", { repeat: [2, 2] });
  const walnut = itemMaterial("#3a2a1c", "wood", { repeat: [2, 2] });

  // Tapered walnut feet with brass ferrules.
  for (const [x, z] of [[-0.95, 0.32], [0.95, 0.32], [-0.95, -0.32], [0.95, -0.32]]) {
    addRod(inner, walnut, [x, 0.02, z], [x * 0.92, 0.16, z * 0.92], 0.018, 0.03, { segments: 12 });
    addMesh(inner, new THREE.CylinderGeometry(0.022, 0.024, 0.028, 12), itemMaterial("#b08d57", "metal"), [x, 0.014, z]);
  }

  // Low platform + seat deck with a welt seam.
  addMesh(inner, roundedBoxGeometry(2.25, 0.12, 0.92, 0.05), walnut, [0, 0.2, 0]);
  addMesh(inner, roundedBoxGeometry(2.22, 0.18, 0.9, 0.08, 10), body, [0, 0.34, 0]);
  addMesh(inner, roundedBoxGeometry(2.24, 0.028, 0.92, 0.03, 10), piped, [0, 0.28, 0]);

  // Three seat cushions with a subtle crown.
  for (let index = 0; index < 3; index += 1) {
    const x = -0.72 + index * 0.72;
    addMesh(inner, roundedBoxGeometry(0.68, 0.16, 0.82, 0.07, 10), cushion, [x, 0.5, 0.02]);
    addMesh(inner, roundedBoxGeometry(0.64, 0.03, 0.78, 0.025, 8), piped, [x, 0.575, 0.02]);
  }

  // Channel-tufted back: padded vertical rolls leaning slightly back.
  for (let index = 0; index < 6; index += 1) {
    const x = -0.92 + index * 0.368;
    addMesh(inner, roundedBoxGeometry(0.34, 0.52, 0.16, 0.07, 10), cushion,
      [x, 0.72, -0.34], { rotation: [-0.16, 0, 0] });
    addMesh(inner, roundedBoxGeometry(0.3, 0.46, 0.05, 0.03, 8), piped,
      [x, 0.72, -0.24], { rotation: [-0.16, 0, 0] });
  }
  addRod(inner, walnut, [-1.05, 1.0, -0.42], [1.05, 1.0, -0.42], 0.028, 0.028, { segments: 12 });

  // Soft arms that wrap the ends.
  for (const side of [-1, 1]) {
    addMesh(inner, roundedBoxGeometry(0.22, 0.42, 0.88, 0.1, 10), body,
      [side * 1.12, 0.55, 0.02], { rotation: [0, 0, side * -0.04] });
    addTube(inner, piped, [
      [side * 1.12, 0.76, -0.38],
      [side * 1.18, 0.78, 0],
      [side * 1.12, 0.76, 0.4],
    ], 0.022, { tubularSegments: 20, radialSegments: 8 });
  }

  // Throw pillows on the outer seats.
  addMesh(inner, roundedBoxGeometry(0.36, 0.36, 0.12, 0.06, 10), pillowA,
    [-0.62, 0.68, -0.12], { rotation: [-0.35, 0.15, 0.12] });
  addMesh(inner, roundedBoxGeometry(0.32, 0.32, 0.11, 0.055, 10), pillowB,
    [0.58, 0.66, -0.1], { rotation: [-0.28, -0.2, -0.1] });

  addContactShadow(group, 1.35, 0.5);
  return group;
}

function buildOttoman(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const body = itemMaterial(palette.primary || "#c9b8a4", "boucle", { repeat: [3, 3] });
  const seam = itemMaterial(palette.accent || "#8a7360", "boucle", { repeat: [3, 3] });
  const foot = itemMaterial("#3a2a1c", "wood", { repeat: [1, 1] });

  addMesh(group, new THREE.CylinderGeometry(0.28, 0.31, 0.06, 36), foot, [0, 0.03, 0]);
  addLathe(group, body, [
    [0, 0], [0.32, 0], [0.36, 0.04], [0.375, 0.14], [0.37, 0.28],
    [0.34, 0.35], [0.28, 0.385], [0.18, 0.4], [0, 0.405],
  ], [0, 0.055, 0], { segments: 56 });

  // Deep button tufting on the crown.
  const button = itemMaterial(tint(palette.accent || "#8a7360", 0.9), "matte", { roughness: 0.7 });
  for (let ring = 0; ring < 2; ring += 1) {
    const count = ring === 0 ? 6 : 1;
    const radius = ring === 0 ? 0.16 : 0;
    for (let index = 0; index < count; index += 1) {
      const angle = (index / count) * Math.PI * 2;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      addMesh(group, new THREE.SphereGeometry(0.022, 12, 8), button, [x, 0.392, z], { castShadow: false });
      addRing(group, seam, 0.035, 0.004, [x, 0.398, z], { radialSegments: 6, tubularSegments: 16 });
    }
  }
  addRing(group, seam, 0.3, 0.008, [0, 0.4, 0], { radialSegments: 8, tubularSegments: 48 });
  addContactShadow(group, 0.52, 0.35);
  return group;
}

function buildDesk(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const walnut = itemMaterial(palette.primary || "#4a3426", "wood", { repeat: [2, 2] });
  const top = itemMaterial(tint(palette.primary || "#4a3426", 1.08), "wood", { repeat: [2.5, 1.5] });
  const leather = itemMaterial("#5c4030", "leather", { repeat: [2, 1.4] });
  const brass = itemMaterial(palette.accent || "#b08d57", "metal", { repeat: [2, 2] });
  const drawer = itemMaterial(tint(palette.primary || "#4a3426", 0.92), "wood", { repeat: [2, 1] });

  // Leather writing inlay inside a solid walnut top.
  addMesh(group, roundedBoxGeometry(1.38, 0.05, 0.68, 0.018), top, [0, 0.74, 0]);
  addMesh(group, roundedBoxGeometry(1.05, 0.012, 0.48, 0.01), leather, [0, 0.772, 0.02], { castShadow: false });
  addMesh(group, roundedBoxGeometry(1.38, 0.02, 0.68, 0.012), walnut, [0, 0.708, 0]);

  // Apron and three drawers on the right pedestal.
  addMesh(group, roundedBoxGeometry(1.28, 0.1, 0.58, 0.015), walnut, [0, 0.64, 0]);
  addMesh(group, roundedBoxGeometry(0.48, 0.58, 0.56, 0.02), walnut, [0.38, 0.36, 0]);
  for (let index = 0; index < 3; index += 1) {
    const y = 0.18 + index * 0.18;
    addMesh(group, roundedBoxGeometry(0.42, 0.15, 0.03, 0.012), drawer, [0.38, y, 0.295]);
    addPull(group, brass, 0.16, y, 0.312, { reach: 0.028, radius: 0.006 });
    if (index < 2) addMesh(group, new THREE.BoxGeometry(0.42, 0.008, 0.006), walnut, [0.38, y + 0.085, 0.288], { castShadow: false });
  }

  // Tapered legs on the left, pedestal feet on the right.
  for (const [x, z] of [[-0.58, 0.28], [-0.58, -0.28]]) {
    addRod(group, walnut, [x, 0.02, z], [x + 0.04, 0.7, z + 0.02], 0.018, 0.032, { segments: 14 });
    addMesh(group, new THREE.CylinderGeometry(0.02, 0.022, 0.024, 10), brass, [x, 0.012, z]);
  }
  addMesh(group, roundedBoxGeometry(0.42, 0.06, 0.5, 0.012), walnut, [0.38, 0.045, 0]);
  for (const z of [-0.18, 0.18]) {
    addMesh(group, new THREE.CylinderGeometry(0.018, 0.02, 0.03, 10), brass, [0.22, 0.015, z]);
    addMesh(group, new THREE.CylinderGeometry(0.018, 0.02, 0.03, 10), brass, [0.54, 0.015, z]);
  }

  // Slim brass gallery rail along the back of the top.
  addRod(group, brass, [-0.55, 0.79, -0.28], [0.55, 0.79, -0.28], 0.008, 0.008, { segments: 10 });
  for (const x of [-0.55, -0.2, 0.2, 0.55]) {
    addRod(group, brass, [x, 0.77, -0.28], [x, 0.86, -0.28], 0.006, 0.006, { segments: 8 });
  }

  addContactShadow(group, 0.95, 0.42);
  return group;
}

function buildMirror(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const brass = itemMaterial(palette.primary || "#b08d57", "metal", { repeat: [2, 2] });
  const darkBrass = itemMaterial(tint(palette.primary || "#b08d57", 0.78), "metal", { repeat: [2, 2], roughness: 0.48 });
  const glassMap = makeDetailCanvas(512, (context, size) => {
    const gradient = context.createLinearGradient(0, 0, size, size);
    gradient.addColorStop(0, "#d5e0e6");
    gradient.addColorStop(0.35, "#f2f5f7");
    gradient.addColorStop(0.55, "#c5d2da");
    gradient.addColorStop(1, "#e8eef2");
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
    context.fillStyle = "rgba(255,255,255,0.22)";
    context.beginPath();
    context.moveTo(size * 0.1, 0);
    context.lineTo(size * 0.42, 0);
    context.lineTo(size * 0.18, size);
    context.lineTo(0, size);
    context.closePath();
    context.fill();
    for (let i = 0; i < 40; i += 1) {
      context.fillStyle = `rgba(255,255,255,${0.04 + Math.random() * 0.06})`;
      context.fillRect(Math.random() * size, Math.random() * size, 2 + Math.random() * 30, 1 + Math.random() * 3);
    }
  });
  const glassTexture = new THREE.CanvasTexture(glassMap);
  glassTexture.colorSpace = THREE.SRGBColorSpace;
  glassTexture.anisotropy = textureAnisotropy;
  const glass = standardMaterial(palette.accent || "#d7e0e4", {
    map: glassTexture, roughness: 0.08, metalness: 0.35, envMapIntensity: 1.1,
    physical: true, clearcoat: 1, clearcoatRoughness: 0.04,
  });

  // Standing A-frame lean with a bevelled glass panel.
  addMesh(group, roundedBoxGeometry(0.78, 1.78, 0.045, 0.04), brass, [0, 1.0, 0]);
  addMesh(group, roundedBoxGeometry(0.68, 1.68, 0.012, 0.02), darkBrass, [0, 1.0, 0.032]);
  addMesh(group, new THREE.PlaneGeometry(0.62, 1.62), glass, [0, 1.0, 0.042], { castShadow: false, receiveShadow: true });
  addRing(group, darkBrass, 0.36, 0.012, [0, 1.0, 0.04], { radialSegments: 8, tubularSegments: 4, rotation: [0, 0, 0] });

  // Rear easel legs and a cross brace.
  addRod(group, brass, [-0.22, 0.02, -0.28], [-0.18, 1.55, -0.05], 0.016, 0.014, { segments: 10 });
  addRod(group, brass, [0.22, 0.02, -0.28], [0.18, 1.55, -0.05], 0.016, 0.014, { segments: 10 });
  addRod(group, brass, [-0.2, 0.35, -0.2], [0.2, 0.35, -0.2], 0.012, 0.012, { segments: 8 });
  for (const x of [-0.22, 0.22]) {
    addMesh(group, new THREE.CylinderGeometry(0.018, 0.02, 0.03, 10), darkBrass, [x, 0.015, -0.28]);
  }

  group.userData.disposableTextures = [glassTexture];
  addContactShadow(group, 0.62, 0.28);
  return group;
}

function buildBarCart(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const brass = itemMaterial(palette.primary || "#b08d57", "metal", { repeat: [2, 2] });
  const darkMetal = itemMaterial(palette.accent || "#2f2c31", "darkMetal", { repeat: [2, 2] });
  const walnut = itemMaterial("#3a2a1c", "wood", { repeat: [2, 1] });
  const glass = standardMaterial("#cfe0e8", {
    roughness: 0.12, metalness: 0.05, transparent: true, opacity: 0.28,
    envMapIntensity: 0.9, physical: true, transmission: 0.35, thickness: 0.02, ior: 1.45,
  });
  const bottleMats = [
    itemMaterial("#2f4a3c", "ceramic", { repeat: [1, 1], roughness: 0.18 }),
    itemMaterial("#6b3a2e", "ceramic", { repeat: [1, 1], roughness: 0.18 }),
    itemMaterial("#c4a574", "ceramic", { repeat: [1, 1], roughness: 0.2 }),
    itemMaterial("#1f2c3a", "ceramic", { repeat: [1, 1], roughness: 0.16 }),
  ];

  // Frame, two walnut trays, and glass side rails.
  for (const y of [0.28, 0.62]) {
    addMesh(group, roundedBoxGeometry(0.82, 0.035, 0.46, 0.012), walnut, [0, y, 0]);
    addMesh(group, roundedBoxGeometry(0.86, 0.018, 0.5, 0.01), brass, [0, y - 0.028, 0]);
    for (const side of [-1, 1]) {
      addMesh(group, new THREE.BoxGeometry(0.012, 0.12, 0.42), glass, [side * 0.4, y + 0.08, 0], { castShadow: false });
      addRod(group, brass, [side * 0.4, y + 0.14, -0.2], [side * 0.4, y + 0.14, 0.2], 0.007, 0.007, { segments: 8 });
    }
    addRod(group, brass, [-0.4, y + 0.14, -0.2], [0.4, y + 0.14, -0.2], 0.007, 0.007, { segments: 8 });
    addRod(group, brass, [-0.4, y + 0.14, 0.2], [0.4, y + 0.14, 0.2], 0.007, 0.007, { segments: 8 });
  }

  // Uprights and caster wheels.
  for (const [x, z] of [[-0.38, -0.2], [0.38, -0.2], [-0.38, 0.2], [0.38, 0.2]]) {
    addRod(group, brass, [x, 0.08, z], [x, 0.78, z], 0.012, 0.012, { segments: 10 });
    addMesh(group, new THREE.CylinderGeometry(0.055, 0.055, 0.03, 18), darkMetal,
      [x, 0.055, z], { rotation: [Math.PI / 2, 0, 0] });
    addMesh(group, new THREE.CylinderGeometry(0.022, 0.022, 0.02, 12), brass, [x, 0.055, z], { rotation: [Math.PI / 2, 0, 0] });
  }
  addRod(group, brass, [-0.38, 0.78, -0.2], [0.38, 0.78, -0.2], 0.014, 0.014, { segments: 10 });
  addRod(group, brass, [-0.38, 0.78, 0.2], [0.38, 0.78, 0.2], 0.014, 0.014, { segments: 10 });

  // Bottles and glassware staged on both shelves.
  const bottles = [
    { x: -0.22, z: -0.06, y: 0.28, h: 0.28, r: 0.055, mat: bottleMats[0] },
    { x: -0.05, z: 0.08, y: 0.28, h: 0.24, r: 0.048, mat: bottleMats[1] },
    { x: 0.16, z: -0.04, y: 0.28, h: 0.3, r: 0.052, mat: bottleMats[3] },
    { x: -0.18, z: 0.04, y: 0.62, h: 0.22, r: 0.045, mat: bottleMats[2] },
    { x: 0.08, z: -0.08, y: 0.62, h: 0.26, r: 0.05, mat: bottleMats[0] },
  ];
  for (const bottle of bottles) {
    addLathe(group, bottle.mat, [
      [0, 0], [bottle.r, 0], [bottle.r * 1.05, 0.02], [bottle.r, bottle.h * 0.55],
      [bottle.r * 0.55, bottle.h * 0.78], [bottle.r * 0.42, bottle.h], [bottle.r * 0.4, bottle.h + 0.03], [0, bottle.h + 0.032],
    ], [bottle.x, bottle.y, bottle.z], { segments: 24 });
  }
  for (const [x, z, y] of [[0.28, 0.1, 0.28], [0.3, -0.1, 0.28], [0.22, 0.12, 0.62]]) {
    addLathe(group, glass, [
      [0, 0], [0.035, 0], [0.042, 0.01], [0.045, 0.07], [0.038, 0.1], [0.012, 0.1], [0, 0.1],
    ], [x, y, z], { segments: 20, castShadow: false });
  }

  addContactShadow(group, 0.7, 0.34);
  return group;
}

function buildScreen(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const oak = itemMaterial(palette.accent || "#5c4632", "wood", { repeat: [2, 2] });
  const cane = itemMaterial(palette.primary || "#b7a07a", "rattan", { repeat: [4, 3] });
  const hinge = itemMaterial("#8a7360", "metal", { repeat: [1, 1], roughness: 0.45 });

  const panelWidth = 0.62;
  const panelHeight = 1.62;
  for (let index = 0; index < 3; index += 1) {
    const panel = new THREE.Group();
    const x = (index - 1) * panelWidth * 0.92;
    panel.position.set(x, 0, index === 1 ? -0.04 : 0.06);
    panel.rotation.y = (index - 1) * 0.28;
    group.add(panel);

    // Solid oak frame with a recessed cane infill.
    addMesh(panel, roundedBoxGeometry(panelWidth, 0.06, 0.045, 0.012), oak, [0, panelHeight - 0.03, 0]);
    addMesh(panel, roundedBoxGeometry(panelWidth, 0.06, 0.045, 0.012), oak, [0, 0.03, 0]);
    addMesh(panel, roundedBoxGeometry(0.055, panelHeight, 0.045, 0.012), oak, [-panelWidth / 2 + 0.028, panelHeight / 2, 0]);
    addMesh(panel, roundedBoxGeometry(0.055, panelHeight, 0.045, 0.012), oak, [panelWidth / 2 - 0.028, panelHeight / 2, 0]);
    addMesh(panel, roundedBoxGeometry(panelWidth - 0.1, panelHeight - 0.12, 0.012, 0.008), cane, [0, panelHeight / 2, 0], {
      castShadow: false, receiveShadow: true,
    });
    // Inner rail keeps the weave from reading as a flat sticker.
    addMesh(panel, roundedBoxGeometry(panelWidth - 0.08, 0.025, 0.02, 0.008), oak, [0, panelHeight / 2, 0.01]);
    addMesh(panel, roundedBoxGeometry(0.025, panelHeight - 0.1, 0.02, 0.008), oak, [0, panelHeight / 2, 0.01]);

    // Floor feet.
    for (const side of [-1, 1]) {
      addMesh(panel, new THREE.CylinderGeometry(0.028, 0.032, 0.04, 12), hinge,
        [side * (panelWidth / 2 - 0.06), 0.02, 0]);
    }
    if (index < 2) {
      addMesh(group, new THREE.CylinderGeometry(0.012, 0.012, 0.1, 8), hinge,
        [x + panelWidth * 0.46, panelHeight * 0.55, 0.02], { rotation: [Math.PI / 2, 0, 0] });
    }
  }

  addContactShadow(group, 1.25, 0.36);
  return group;
}

function buildBench(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const linen = itemMaterial(palette.primary || "#8a7a68", "linen", { repeat: [3, 2] });
  const piped = itemMaterial(tint(palette.primary || "#8a7a68", 0.78), "linen", { repeat: [3, 2] });
  const cushion = itemMaterial(tint(palette.primary || "#8a7a68", 1.08), "boucle", { repeat: [2.5, 2] });
  const oak = itemMaterial(palette.accent || "#4a3426", "wood", { repeat: [2, 2] });

  addMesh(group, roundedBoxGeometry(1.42, 0.12, 0.42, 0.035), oak, [0, 0.28, 0]);
  addMesh(group, roundedBoxGeometry(1.38, 0.16, 0.4, 0.07, 10), linen, [0, 0.4, 0]);
  addMesh(group, roundedBoxGeometry(1.4, 0.028, 0.42, 0.03, 10), piped, [0, 0.335, 0]);
  addMesh(group, roundedBoxGeometry(1.22, 0.1, 0.34, 0.05, 10), cushion, [0, 0.5, 0.01]);

  for (const [x, z] of [[-0.58, 0.14], [0.58, 0.14], [-0.58, -0.14], [0.58, -0.14]]) {
    addRod(group, oak, [x, 0.02, z], [x * 0.94, 0.3, z * 0.94], 0.018, 0.028, { segments: 12 });
    addMesh(group, new THREE.CylinderGeometry(0.02, 0.022, 0.022, 10), itemMaterial("#b08d57", "metal"), [x, 0.012, z]);
  }
  addRod(group, oak, [-0.56, 0.12, 0], [0.56, 0.12, 0], 0.014, 0.014, { segments: 8 });

  addContactShadow(group, 0.95, 0.38);
  return group;
}

function buildSideboard(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const body = itemMaterial(palette.primary || "#c4b09a", "wood", { repeat: [2, 1.5] });
  const fluted = itemMaterial(tint(palette.primary || "#c4b09a", 0.94), "wood", { repeat: [2, 1.5] });
  const top = itemMaterial("#e8e2d6", "travertine", { repeat: [1.4, 0.8] });
  const brass = itemMaterial(palette.accent || "#b08d57", "metal", { repeat: [2, 2] });
  const dark = itemMaterial("#2a221c", "wood", { repeat: [2, 2] });

  addMesh(group, roundedBoxGeometry(1.72, 0.08, 0.42, 0.012), dark, [0, 0.1, 0]);
  for (const [x, z] of [[-0.72, -0.14], [0.72, -0.14], [-0.72, 0.14], [0.72, 0.14]]) {
    addRod(group, dark, [x, 0.015, z], [x * 0.92, 0.1, z * 0.92], 0.016, 0.028, { segments: 12 });
    addMesh(group, new THREE.CylinderGeometry(0.018, 0.02, 0.022, 10), brass, [x, 0.012, z]);
  }

  addMesh(group, roundedBoxGeometry(1.68, 0.52, 0.42, 0.018), body, [0, 0.4, 0]);
  addMesh(group, roundedBoxGeometry(1.78, 0.04, 0.48, 0.014), top, [0, 0.68, 0]);

  // Fluted door panels with recessed brass pulls.
  for (let door = 0; door < 2; door += 1) {
    const x = (door === 0 ? -1 : 1) * 0.42;
    addMesh(group, roundedBoxGeometry(0.78, 0.46, 0.03, 0.012), fluted, [x, 0.4, 0.22]);
    for (let flute = 0; flute < 8; flute += 1) {
      const fx = x - 0.32 + flute * 0.09;
      addMesh(group, new THREE.BoxGeometry(0.055, 0.42, 0.012), body, [fx, 0.4, 0.24], { castShadow: false });
    }
    addPull(group, brass, 0.18, 0.4, 0.265, { reach: 0.03, radius: 0.006 });
  }

  // Open centre niche with a thin brass shelf.
  addMesh(group, roundedBoxGeometry(0.34, 0.34, 0.32, 0.01), dark, [0, 0.4, 0.06], { castShadow: false });
  addMesh(group, roundedBoxGeometry(0.32, 0.012, 0.3, 0.006), brass, [0, 0.42, 0.08], { castShadow: false });

  addContactShadow(group, 1.1, 0.42);
  return group;
}

function buildPedestal(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const marble = itemMaterial(palette.primary || "#d9d2c5", "stone", { repeat: [1.2, 1.6] });
  const base = itemMaterial(tint(palette.primary || "#d9d2c5", 0.92), "travertine", { repeat: [1, 1] });
  const accent = itemMaterial(palette.accent || "#8a7360", "matte", { roughness: 0.7 });

  // Classical base, shaft, necking and square capital.
  addLathe(group, base, [
    [0, 0], [0.2, 0], [0.21, 0.018], [0.19, 0.03], [0.17, 0.055], [0.155, 0.07], [0, 0.07],
  ], [0, 0.002, 0], { segments: 40 });
  addLathe(group, marble, [
    [0, 0], [0.125, 0], [0.132, 0.012], [0.128, 0.04], [0.118, 0.2],
    [0.112, 0.72], [0.118, 0.86], [0.13, 0.9], [0, 0.9],
  ], [0, 0.07, 0], { segments: 48 });
  addMesh(group, roundedBoxGeometry(0.32, 0.045, 0.32, 0.01), marble, [0, 0.995, 0]);
  addMesh(group, roundedBoxGeometry(0.28, 0.02, 0.28, 0.008), base, [0, 1.03, 0]);
  addRing(group, accent, 0.125, 0.008, [0, 0.97, 0], { radialSegments: 8, tubularSegments: 36 });

  // A small abstract stone form on top so the piece can stand alone.
  const form = addMesh(group, new THREE.SphereGeometry(0.12, 28, 18), accent, [0, 1.16, 0]);
  form.scale.set(1.15, 0.72, 0.95);
  addMesh(group, new THREE.SphereGeometry(0.055, 18, 12), marble, [0.08, 1.24, 0.02]);

  addContactShadow(group, 0.42, 0.32);
  return group;
}

function buildEtagere(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const steel = itemMaterial(palette.primary || "#2f2c31", "darkMetal", { repeat: [2, 2] });
  const walnut = itemMaterial(palette.accent || "#b08d57", "wood", { repeat: [2, 1] });
  const brass = itemMaterial("#b08d57", "metal", { repeat: [2, 2] });
  const ceramic = itemMaterial("#8a9a90", "ceramic", { repeat: [1, 1] });
  const book = itemMaterial("#5c6b62", "fabric", { repeat: [2, 2], roughness: 0.9 });

  const shelfYs = [0.08, 0.55, 1.02, 1.48];
  for (const y of shelfYs) {
    addMesh(group, roundedBoxGeometry(0.86, 0.035, 0.38, 0.012), walnut, [0, y, 0]);
  }

  // Slim blackened-steel uprights and cross braces.
  for (const [x, z] of [[-0.4, -0.16], [0.4, -0.16], [-0.4, 0.16], [0.4, 0.16]]) {
    addRod(group, steel, [x, 0.02, z], [x, 1.72, z], 0.014, 0.014, { segments: 10 });
    addMesh(group, new THREE.CylinderGeometry(0.018, 0.02, 0.024, 10), brass, [x, 0.012, z]);
  }
  for (const z of [-0.16, 0.16]) {
    addRod(group, steel, [-0.4, 1.72, z], [0.4, 1.72, z], 0.012, 0.012, { segments: 8 });
    addRod(group, steel, [-0.4, 0.3, z], [0.4, 0.3, z], 0.01, 0.01, { segments: 8 });
  }

  // Staged books and a ceramic vessel on alternating shelves.
  for (let index = 0; index < 3; index += 1) {
    const x = -0.22 + index * 0.12;
    addMesh(group, roundedBoxGeometry(0.1, 0.16 + index * 0.01, 0.22, 0.008), book,
      [x, 0.08 + 0.1, -0.02], { rotation: [0, 0.08 * (index % 2 ? 1 : -1), 0] });
  }
  addLathe(group, ceramic, [
    [0, 0], [0.07, 0], [0.082, 0.012], [0.1, 0.08], [0.095, 0.14], [0.07, 0.18], [0.065, 0.19], [0, 0.19],
  ], [0.18, 1.02, 0], { segments: 32 });
  addLathe(group, ceramic, [
    [0, 0], [0.06, 0], [0.072, 0.01], [0.055, 0.09], [0.04, 0.14], [0, 0.145],
  ], [-0.18, 1.48, 0], { segments: 28 });

  addContactShadow(group, 0.7, 0.38);
  return group;
}


function buildArmchair(item) {
  const group = new THREE.Group();
  const inner = new THREE.Group();
  group.add(inner);
  group.userData.idle = inner;

  const palette = item.palette || {};
  const leather = itemMaterial(palette.primary || "#6b3f2e", "leather", { repeat: [2.2, 2.2] });
  const leatherDark = itemMaterial(tint(palette.primary || "#6b3f2e", 0.82), "leather", { repeat: [2, 2] });
  const piped = itemMaterial(tint(palette.primary || "#6b3f2e", 0.72), "leather", { repeat: [2, 2] });
  const brass = itemMaterial(palette.accent || "#b08d57", "metal", { repeat: [2, 2] });
  const walnut = itemMaterial("#3a2a1c", "wood", { repeat: [2, 2] });

  // Claw-and-ball style tapered walnut feet with brass ferrules.
  for (const [x, z] of [[-0.32, 0.3], [0.32, 0.3], [-0.32, -0.28], [0.32, -0.28]]) {
    addRod(inner, walnut, [x, 0.02, z], [x * 1.04, 0.18, z * 1.02], 0.022, 0.034, { segments: 12 });
    addMesh(inner, new THREE.CylinderGeometry(0.024, 0.026, 0.026, 12), brass, [x, 0.012, z]);
  }

  // Seat platform + crowned cushion.
  addMesh(inner, roundedBoxGeometry(0.78, 0.1, 0.72, 0.04), walnut, [0, 0.22, 0.02]);
  addMesh(inner, roundedBoxGeometry(0.76, 0.14, 0.7, 0.06, 10), leather, [0, 0.34, 0.02]);
  addMesh(inner, roundedBoxGeometry(0.7, 0.12, 0.64, 0.055, 10), leatherDark, [0, 0.44, 0.04]);
  addMesh(inner, roundedBoxGeometry(0.72, 0.022, 0.66, 0.025, 8), piped, [0, 0.5, 0.04]);

  // Tall wingback with deep button tufting.
  addMesh(inner, roundedBoxGeometry(0.72, 0.78, 0.18, 0.07, 10), leather, [0, 0.82, -0.28], { rotation: [-0.12, 0, 0] });
  addMesh(inner, roundedBoxGeometry(0.62, 0.68, 0.08, 0.05, 8), leatherDark, [0, 0.82, -0.18], { rotation: [-0.12, 0, 0] });
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const x = -0.18 + col * 0.18;
      const y = 0.62 + row * 0.18;
      addMesh(inner, new THREE.SphereGeometry(0.018, 10, 8), brass, [x, y, -0.14], { castShadow: false, rotation: [-0.12, 0, 0] });
    }
  }

  // Wings and rolled arms.
  for (const side of [-1, 1]) {
    addMesh(inner, roundedBoxGeometry(0.14, 0.72, 0.48, 0.06, 10), leather,
      [side * 0.38, 0.72, -0.12], { rotation: [0, side * -0.12, side * -0.03] });
    addTube(inner, piped, [
      [side * 0.38, 1.06, -0.32],
      [side * 0.42, 1.08, -0.05],
      [side * 0.38, 1.02, 0.22],
    ], 0.028, { tubularSegments: 22, radialSegments: 8 });
    addMesh(inner, roundedBoxGeometry(0.18, 0.34, 0.68, 0.08, 10), leather,
      [side * 0.36, 0.52, 0.06], { rotation: [0, 0, side * -0.02] });
    // Brass nailhead trim along the arm front.
    for (let nail = 0; nail < 5; nail += 1) {
      const z = -0.18 + nail * 0.11;
      addMesh(inner, new THREE.SphereGeometry(0.011, 8, 6), brass,
        [side * 0.455, 0.58, z], { castShadow: false });
    }
  }

  addContactShadow(group, 0.72, 0.42);
  return group;
}

function buildCoffeeTable(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const stone = itemMaterial(palette.primary || "#d8d0c2", "travertine", { repeat: [1.6, 1.1] });
  const stoneEdge = itemMaterial(tint(palette.primary || "#d8d0c2", 0.92), "stone", { repeat: [1.2, 1] });
  const oak = itemMaterial(palette.accent || "#5c4632", "wood", { repeat: [2, 1.4] });
  const oakDark = itemMaterial(tint(palette.accent || "#5c4632", 0.82), "wood", { repeat: [2, 1.4] });

  // Oval travertine slab with a soft bevelled edge.
  const top = addMesh(group, new THREE.CylinderGeometry(0.68, 0.68, 0.075, 64), stone, [0, 0.36, 0]);
  top.scale.set(1.0, 1, 0.56);
  const lip = addMesh(group, new THREE.CylinderGeometry(0.7, 0.7, 0.03, 64), stoneEdge, [0, 0.315, 0]);
  lip.scale.set(1.0, 1, 0.56);

  // Sculpted oak plinth: two curved fins + centre spine.
  addMesh(group, roundedBoxGeometry(0.16, 0.28, 0.42, 0.05, 10), oak, [-0.22, 0.16, 0], { rotation: [0, 0, 0.08] });
  addMesh(group, roundedBoxGeometry(0.16, 0.28, 0.42, 0.05, 10), oak, [0.22, 0.16, 0], { rotation: [0, 0, -0.08] });
  addMesh(group, roundedBoxGeometry(0.5, 0.08, 0.34, 0.03), oakDark, [0, 0.08, 0]);
  addTube(group, oakDark, [
    [-0.28, 0.1, 0],
    [-0.1, 0.22, 0],
    [0.1, 0.22, 0],
    [0.28, 0.1, 0],
  ], 0.035, { tubularSegments: 28, radialSegments: 10 });

  // A thin brass reveal under the stone.
  addMesh(group, new THREE.CylinderGeometry(0.58, 0.58, 0.012, 48), itemMaterial("#b08d57", "metal"), [0, 0.3, 0]).scale.set(1, 1, 0.56);

  addContactShadow(group, 0.85, 0.34);
  return group;
}

function buildDaybed(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const linen = itemMaterial(palette.primary || "#7a6a58", "linen", { repeat: [3, 2] });
  const piped = itemMaterial(tint(palette.primary || "#7a6a58", 0.78), "linen", { repeat: [3, 2] });
  const cushion = itemMaterial(palette.accent || "#c9b8a4", "boucle", { repeat: [2.5, 2] });
  const ash = itemMaterial("#c4a882", "oak", { repeat: [2, 2] });
  const ashDark = itemMaterial("#8a7360", "wood", { repeat: [2, 2] });

  // Ash platform with slat detail.
  addMesh(group, roundedBoxGeometry(1.88, 0.12, 0.84, 0.035), ash, [0, 0.22, 0]);
  for (let slat = 0; slat < 8; slat += 1) {
    addMesh(group, new THREE.BoxGeometry(0.14, 0.02, 0.78), ashDark, [-0.72 + slat * 0.2, 0.285, 0], { castShadow: false });
  }

  // Long mattress with channel quilting.
  addMesh(group, roundedBoxGeometry(1.82, 0.18, 0.8, 0.08, 10), linen, [0, 0.38, 0]);
  for (let channel = 0; channel < 7; channel += 1) {
    const x = -0.72 + channel * 0.24;
    addMesh(group, roundedBoxGeometry(0.2, 0.14, 0.74, 0.05, 8), cushion, [x, 0.48, 0.01]);
    addMesh(group, roundedBoxGeometry(0.18, 0.018, 0.7, 0.02), piped, [x, 0.555, 0.01], { castShadow: false });
  }

  // Bolster pillows and a throw cushion.
  addLathe(group, linen, [
    [0, 0], [0.1, 0], [0.12, 0.03], [0.12, 0.52], [0.1, 0.55], [0, 0.55],
  ], [-0.82, 0.56, 0], { segments: 28, rotation: [0, 0, Math.PI / 2] });
  addLathe(group, cushion, [
    [0, 0], [0.09, 0], [0.11, 0.03], [0.11, 0.42], [0.09, 0.45], [0, 0.45],
  ], [0.78, 0.56, 0], { segments: 28, rotation: [0, 0, Math.PI / 2] });
  addMesh(group, roundedBoxGeometry(0.34, 0.34, 0.12, 0.055, 10), cushion,
    [-0.35, 0.68, -0.1], { rotation: [-0.4, 0.2, 0.12] });

  // Tapered legs with brass shoes.
  for (const [x, z] of [[-0.78, 0.3], [0.78, 0.3], [-0.78, -0.3], [0.78, -0.3]]) {
    addRod(group, ash, [x, 0.02, z], [x * 0.96, 0.18, z * 0.96], 0.02, 0.032, { segments: 12 });
    addMesh(group, new THREE.CylinderGeometry(0.022, 0.024, 0.024, 12), itemMaterial("#b08d57", "metal"), [x, 0.012, z]);
  }

  addContactShadow(group, 1.15, 0.4);
  return group;
}

function buildNightstand(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const walnut = itemMaterial(palette.primary || "#4a3426", "wood", { repeat: [2, 1.6] });
  const drawer = itemMaterial(tint(palette.primary || "#4a3426", 0.92), "wood", { repeat: [1.6, 1] });
  const marble = itemMaterial("#e8e2d6", "stone", { repeat: [1.1, 0.9] });
  const brass = itemMaterial(palette.accent || "#b08d57", "metal", { repeat: [2, 2] });

  // Case + stone top with a thin brass reveal.
  addMesh(group, roundedBoxGeometry(0.44, 0.42, 0.38, 0.018), walnut, [0, 0.32, 0]);
  addMesh(group, roundedBoxGeometry(0.48, 0.035, 0.42, 0.012), marble, [0, 0.55, 0]);
  addMesh(group, roundedBoxGeometry(0.46, 0.012, 0.4, 0.008), brass, [0, 0.525, 0], { castShadow: false });

  // Drawer face, pull, and a slim open cubby below.
  addMesh(group, roundedBoxGeometry(0.38, 0.15, 0.028, 0.012), drawer, [0, 0.42, 0.2]);
  addPull(group, brass, 0.14, 0.42, 0.22, { reach: 0.028, radius: 0.006 });
  addMesh(group, roundedBoxGeometry(0.36, 0.12, 0.3, 0.01), itemMaterial("#2a221c", "matte", { roughness: 0.8 }), [0, 0.26, 0.02], { castShadow: false });
  addMesh(group, roundedBoxGeometry(0.36, 0.018, 0.3, 0.008), walnut, [0, 0.32, 0.02], { castShadow: false });

  // Legs and a lower stretch.
  for (const [x, z] of [[-0.17, 0.14], [0.17, 0.14], [-0.17, -0.14], [0.17, -0.14]]) {
    addRod(group, walnut, [x, 0.015, z], [x * 1.08, 0.22, z * 1.06], 0.014, 0.022, { segments: 12 });
    addMesh(group, new THREE.CylinderGeometry(0.014, 0.016, 0.018, 10), brass, [x, 0.01, z]);
  }
  addRod(group, walnut, [-0.16, 0.1, 0], [0.16, 0.1, 0], 0.012, 0.012, { segments: 8 });

  addContactShadow(group, 0.42, 0.34);
  return group;
}

function buildWardrobe(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const oak = itemMaterial(palette.primary || "#c4b09a", "wood", { repeat: [2, 1.6] });
  const fluted = itemMaterial(tint(palette.primary || "#c4b09a", 0.94), "wood", { repeat: [2, 1.6] });
  const dark = itemMaterial("#2a221c", "wood", { repeat: [2, 2] });
  const brass = itemMaterial(palette.accent || "#b08d57", "metal", { repeat: [2, 2] });
  const linen = itemMaterial("#c9b8a4", "linen", { repeat: [1.2, 1.2] });

  // Crown, plinth, and carcass.
  addMesh(group, roundedBoxGeometry(1.16, 0.06, 0.58, 0.014), dark, [0, 2.0, 0]);
  addMesh(group, roundedBoxGeometry(1.12, 0.1, 0.54, 0.016), oak, [0, 0.1, 0]);
  addMesh(group, roundedBoxGeometry(1.08, 1.78, 0.52, 0.02), oak, [0, 1.05, 0]);

  // Fluted doors with recessed brass pulls.
  for (let door = 0; door < 2; door += 1) {
    const x = door === 0 ? -0.26 : 0.26;
    addMesh(group, roundedBoxGeometry(0.48, 1.62, 0.035, 0.012), fluted, [x, 1.08, 0.27]);
    for (let flute = 0; flute < 7; flute += 1) {
      const fx = x - 0.2 + flute * 0.068;
      addMesh(group, new THREE.BoxGeometry(0.04, 1.54, 0.012), oak, [fx, 1.08, 0.292], { castShadow: false });
    }
    addPull(group, brass, 0.22, 1.08, 0.315, { reach: 0.032, radius: 0.007 });
    // Toe-kick shadow line.
    addMesh(group, new THREE.BoxGeometry(0.48, 0.01, 0.01), dark, [x, 0.22, 0.27], { castShadow: false });
  }

  // Base feet with brass shoes.
  for (const [x, z] of [[-0.46, 0.2], [0.46, 0.2], [-0.46, -0.2], [0.46, -0.2]]) {
    addMesh(group, new THREE.CylinderGeometry(0.03, 0.035, 0.08, 12), dark, [x, 0.04, z]);
    addMesh(group, new THREE.CylinderGeometry(0.032, 0.034, 0.018, 12), brass, [x, 0.01, z]);
  }

  // A hint of hanging linen through the door gap.
  addMesh(group, roundedBoxGeometry(0.18, 0.9, 0.04, 0.02), linen, [0, 1.15, 0.18], { castShadow: false });

  addContactShadow(group, 0.85, 0.42);
  return group;
}

function buildMediaConsole(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const oak = itemMaterial(palette.primary || "#3a2f28", "wood", { repeat: [2, 1.4] });
  const slat = itemMaterial(tint(palette.primary || "#3a2f28", 1.08), "wood", { repeat: [1.6, 1.2] });
  const steel = itemMaterial(palette.accent || "#b08d57", "darkMetal", { repeat: [2, 2] });
  const brass = itemMaterial(palette.accent || "#b08d57", "metal", { repeat: [2, 2] });
  const dark = itemMaterial("#1c1816", "matte", { roughness: 0.82 });

  // Top slab, carcass, and floating base.
  addMesh(group, roundedBoxGeometry(1.82, 0.055, 0.4, 0.014), oak, [0, 0.5, 0]);
  addMesh(group, roundedBoxGeometry(1.76, 0.36, 0.38, 0.018), oak, [0, 0.3, 0]);
  addMesh(group, roundedBoxGeometry(1.7, 0.06, 0.32, 0.012), dark, [0, 0.12, 0]);

  // Slatted doors with soft brass pulls.
  for (let bay = 0; bay < 3; bay += 1) {
    const x = -0.56 + bay * 0.56;
    addMesh(group, roundedBoxGeometry(0.5, 0.3, 0.028, 0.01), slat, [x, 0.3, 0.2]);
    for (let slatIndex = 0; slatIndex < 6; slatIndex += 1) {
      addMesh(group, new THREE.BoxGeometry(0.045, 0.26, 0.01), oak, [x - 0.18 + slatIndex * 0.072, 0.3, 0.218], { castShadow: false });
    }
    addPull(group, brass, 0.12, 0.3, 0.228, { reach: 0.024, radius: 0.005 });
  }

  // Open media bay and cable grommet.
  addMesh(group, roundedBoxGeometry(0.52, 0.18, 0.28, 0.01), dark, [0, 0.3, 0.02], { castShadow: false });
  addMesh(group, new THREE.CylinderGeometry(0.028, 0.028, 0.02, 16), steel, [0, 0.2, -0.16], { rotation: [Math.PI / 2, 0, 0], castShadow: false });

  // Brass feet.
  for (const [x, z] of [[-0.72, 0.14], [0.72, 0.14], [-0.72, -0.14], [0.72, -0.14]]) {
    addMesh(group, new THREE.CylinderGeometry(0.028, 0.034, 0.1, 12), brass, [x, 0.05, z]);
    addMesh(group, new THREE.CylinderGeometry(0.03, 0.032, 0.016, 12), dark, [x, 0.01, z]);
  }

  addContactShadow(group, 1.15, 0.38);
  return group;
}

function buildVanity(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const paint = itemMaterial(palette.primary || "#d4c4b0", "matte", { roughness: 0.55, clearcoat: 0.25, clearcoatRoughness: 0.35 });
  const paintSoft = itemMaterial(tint(palette.primary || "#d4c4b0", 0.94), "matte", { roughness: 0.6 });
  const marble = itemMaterial("#efe8dc", "marble", { repeat: [1.1, 0.8] });
  const brass = itemMaterial(palette.accent || "#b08d57", "metal", { repeat: [2, 2] });
  const glass = standardMaterial("#d7e0e4", {
    roughness: 0.1, metalness: 0.25, envMapIntensity: 1.05,
    physical: true, clearcoat: 1, clearcoatRoughness: 0.05,
  });

  // Tabletop with marble inlay and apron.
  addMesh(group, roundedBoxGeometry(1.0, 0.05, 0.42, 0.016), paint, [0, 0.72, 0]);
  addMesh(group, roundedBoxGeometry(0.72, 0.012, 0.28, 0.01), marble, [0, 0.752, 0.02], { castShadow: false });
  addMesh(group, roundedBoxGeometry(0.94, 0.08, 0.36, 0.014), paintSoft, [0, 0.66, 0]);

  // Centre drawer + two side drawers with brass pulls.
  for (const [x, w] of [[-0.28, 0.28], [0, 0.3], [0.28, 0.28]]) {
    addMesh(group, roundedBoxGeometry(w, 0.12, 0.026, 0.01), paintSoft, [x, 0.58, 0.19]);
    addPull(group, brass, 0.1, 0.58, 0.21, { reach: 0.024, radius: 0.005 });
  }

  // Slim brass legs with stretchers.
  for (const [x, z] of [[-0.4, 0.15], [0.4, 0.15], [-0.4, -0.15], [0.4, -0.15]]) {
    addRod(group, brass, [x, 0.015, z], [x * 0.92, 0.62, z * 0.92], 0.012, 0.018, { segments: 12 });
  }
  addRod(group, brass, [-0.38, 0.18, 0], [0.38, 0.18, 0], 0.01, 0.01, { segments: 8 });
  addRod(group, brass, [-0.38, 0.18, -0.14], [-0.38, 0.18, 0.14], 0.01, 0.01, { segments: 8 });
  addRod(group, brass, [0.38, 0.18, -0.14], [0.38, 0.18, 0.14], 0.01, 0.01, { segments: 8 });

  // Oval bevelled mirror on a brass stand.
  addRod(group, brass, [0, 0.74, -0.14], [0, 1.18, -0.18], 0.016, 0.014, { segments: 12 });
  const mirrorFrame = addMesh(group, new THREE.TorusGeometry(0.28, 0.022, 12, 48), brass, [0, 1.32, -0.18]);
  mirrorFrame.scale.set(0.72, 1, 1);
  mirrorFrame.rotation.y = 0;
  const glassPanel = addMesh(group, new THREE.CircleGeometry(0.27, 48), glass, [0, 1.32, -0.175], { castShadow: false });
  glassPanel.scale.set(0.72, 1, 1);

  // Small perfume bottles staged on the marble.
  const bottle = itemMaterial("#c9a882", "ceramic", { repeat: [1, 1], roughness: 0.18 });
  addLathe(group, bottle, [
    [0, 0], [0.035, 0], [0.042, 0.01], [0.038, 0.08], [0.022, 0.11], [0.018, 0.13], [0, 0.132],
  ], [-0.22, 0.756, 0.06], { segments: 22 });
  addLathe(group, glass, [
    [0, 0], [0.028, 0], [0.034, 0.008], [0.03, 0.07], [0.018, 0.095], [0, 0.098],
  ], [0.2, 0.756, -0.02], { segments: 20, castShadow: false });

  addContactShadow(group, 0.72, 0.32);
  return group;
}

function buildStool(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const leather = itemMaterial(palette.primary || "#5c4030", "leather", { repeat: [2, 2] });
  const leatherDark = itemMaterial(tint(palette.primary || "#5c4030", 0.8), "leather", { repeat: [2, 2] });
  const steel = itemMaterial(palette.accent || "#2f2c31", "darkMetal", { repeat: [2, 2] });
  const brass = itemMaterial("#b08d57", "metal", { repeat: [2, 2] });

  // Sculpted saddle seat with stitched edge.
  addLathe(group, leather, [
    [0, 0], [0.18, 0], [0.2, 0.02], [0.205, 0.06], [0.19, 0.1], [0.14, 0.115], [0, 0.12],
  ], [0, 0.58, 0], { segments: 40 });
  addRing(group, leatherDark, 0.185, 0.012, [0, 0.64, 0], { radialSegments: 8, tubularSegments: 36 });
  for (let stitch = 0; stitch < 8; stitch += 1) {
    const angle = (stitch / 8) * Math.PI * 2;
    addMesh(group, new THREE.SphereGeometry(0.008, 8, 6), brass,
      [Math.cos(angle) * 0.17, 0.66, Math.sin(angle) * 0.17], { castShadow: false });
  }

  // Four splayed steel legs, ring stretcher, and brass feet.
  for (let index = 0; index < 4; index += 1) {
    const angle = (index / 4) * Math.PI * 2 + Math.PI / 4;
    const top = [Math.cos(angle) * 0.1, 0.58, Math.sin(angle) * 0.1];
    const foot = [Math.cos(angle) * 0.2, 0.02, Math.sin(angle) * 0.2];
    addRod(group, steel, top, foot, 0.014, 0.018, { segments: 10 });
    addMesh(group, new THREE.CylinderGeometry(0.02, 0.022, 0.018, 10), brass, [foot[0], 0.01, foot[2]]);
  }
  addRing(group, steel, 0.17, 0.008, [0, 0.22, 0], { radialSegments: 8, tubularSegments: 32 });
  addMesh(group, new THREE.CylinderGeometry(0.12, 0.14, 0.02, 24), steel, [0, 0.52, 0]);

  addContactShadow(group, 0.36, 0.34);
  return group;
}

function buildChest(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const leather = itemMaterial(palette.primary || "#6b3f2e", "leather", { repeat: [2.2, 1.6] });
  const leatherDark = itemMaterial(tint(palette.primary || "#6b3f2e", 0.78), "leather", { repeat: [2, 1.5] });
  const brass = itemMaterial(palette.accent || "#b08d57", "metal", { repeat: [2, 2] });
  const wood = itemMaterial("#3a2a1c", "wood", { repeat: [2, 1.4] });

  // Body and lid with stitched panels.
  addMesh(group, roundedBoxGeometry(1.02, 0.38, 0.46, 0.035), leather, [0, 0.28, 0]);
  addMesh(group, roundedBoxGeometry(1.0, 0.06, 0.44, 0.025), leatherDark, [0, 0.5, 0]);
  addMesh(group, roundedBoxGeometry(0.9, 0.28, 0.02, 0.012), leatherDark, [0, 0.3, 0.235]);
  for (let stitch = 0; stitch < 10; stitch += 1) {
    const x = -0.4 + stitch * 0.09;
    addMesh(group, new THREE.BoxGeometry(0.012, 0.24, 0.008), brass, [x, 0.3, 0.248], { castShadow: false });
  }

  // Brass corner caps, lock plate, and handles.
  for (const [x, z] of [[-0.48, 0.2], [0.48, 0.2], [-0.48, -0.2], [0.48, -0.2]]) {
    addMesh(group, roundedBoxGeometry(0.1, 0.1, 0.06, 0.012), brass, [x, 0.1, z]);
    addMesh(group, roundedBoxGeometry(0.1, 0.06, 0.1, 0.012), brass, [x, 0.5, z]);
  }
  addMesh(group, roundedBoxGeometry(0.14, 0.12, 0.03, 0.012), brass, [0, 0.36, 0.25]);
  addMesh(group, new THREE.CylinderGeometry(0.018, 0.018, 0.03, 12), brass, [0, 0.36, 0.27], { rotation: [Math.PI / 2, 0, 0], castShadow: false });
  for (const side of [-1, 1]) {
    addTube(group, brass, [
      [side * 0.52, 0.32, -0.08],
      [side * 0.58, 0.32, 0],
      [side * 0.52, 0.32, 0.08],
    ], 0.012, { tubularSegments: 18, radialSegments: 8 });
    addMesh(group, new THREE.CylinderGeometry(0.018, 0.02, 0.022, 10), brass, [side * 0.52, 0.32, -0.08]);
    addMesh(group, new THREE.CylinderGeometry(0.018, 0.02, 0.022, 10), brass, [side * 0.52, 0.32, 0.08]);
  }

  // Wood feet.
  for (const [x, z] of [[-0.4, 0.16], [0.4, 0.16], [-0.4, -0.16], [0.4, -0.16]]) {
    addMesh(group, roundedBoxGeometry(0.1, 0.08, 0.1, 0.02), wood, [x, 0.06, z]);
    addMesh(group, new THREE.CylinderGeometry(0.018, 0.02, 0.016, 10), brass, [x, 0.012, z]);
  }

  addContactShadow(group, 0.72, 0.38);
  return group;
}

function buildBookcase(item) {
  const group = new THREE.Group();
  const palette = item.palette || {};
  const oak = itemMaterial(palette.primary || "#7a5a3e", "wood", { repeat: [2, 1.6] });
  const shelfMat = itemMaterial(tint(palette.primary || "#7a5a3e", 1.06), "oak", { repeat: [2, 1.2] });
  const steel = itemMaterial(palette.accent || "#2f2c31", "darkMetal", { repeat: [2, 2] });
  const brass = itemMaterial("#b08d57", "metal", { repeat: [2, 2] });
  const bookMats = [
    itemMaterial("#5c6b62", "fabric", { repeat: [1.5, 1.5], roughness: 0.9 }),
    itemMaterial("#7a3f36", "fabric", { repeat: [1.5, 1.5], roughness: 0.9 }),
    itemMaterial("#c4a574", "fabric", { repeat: [1.5, 1.5], roughness: 0.88 }),
    itemMaterial("#2f4766", "fabric", { repeat: [1.5, 1.5], roughness: 0.9 }),
    itemMaterial("#d8cbb8", "fabric", { repeat: [1.5, 1.5], roughness: 0.88 }),
  ];

  // Tall carcass sides + back panel.
  addMesh(group, roundedBoxGeometry(0.06, 1.92, 0.34, 0.012), oak, [-0.43, 1.0, 0]);
  addMesh(group, roundedBoxGeometry(0.06, 1.92, 0.34, 0.012), oak, [0.43, 1.0, 0]);
  addMesh(group, roundedBoxGeometry(0.86, 1.88, 0.03, 0.008), oak, [0, 1.0, -0.155]);
  addMesh(group, roundedBoxGeometry(0.92, 0.05, 0.38, 0.012), oak, [0, 1.98, 0]);
  addMesh(group, roundedBoxGeometry(0.92, 0.08, 0.38, 0.012), oak, [0, 0.08, 0]);

  // Adjustable shelves (last one left intentionally empty).
  const shelfYs = [0.22, 0.55, 0.88, 1.21, 1.54, 1.82];
  shelfYs.forEach((y, index) => {
    addMesh(group, roundedBoxGeometry(0.82, 0.035, 0.32, 0.01), shelfMat, [0, y, 0]);
    // Brass shelf pins.
    if (index > 0 && index < shelfYs.length - 1) {
      for (const side of [-1, 1]) {
        addMesh(group, new THREE.CylinderGeometry(0.01, 0.01, 0.02, 8), brass,
          [side * 0.38, y - 0.03, 0.08], { rotation: [0, 0, Math.PI / 2], castShadow: false });
      }
    }
  });

  // Steel uprights along the face edges.
  for (const side of [-1, 1]) {
    addRod(group, steel, [side * 0.46, 0.12, 0.16], [side * 0.46, 1.94, 0.16], 0.012, 0.012, { segments: 10 });
    addMesh(group, new THREE.CylinderGeometry(0.018, 0.02, 0.024, 10), brass, [side * 0.46, 0.04, 0.16]);
  }

  // Staged books on three shelves.
  for (let shelf = 0; shelf < 3; shelf += 1) {
    const y = shelfYs[shelf] + 0.12;
    for (let book = 0; book < 5; book += 1) {
      const x = -0.28 + book * 0.12;
      const height = 0.18 + ((book + shelf) % 3) * 0.025;
      addMesh(group, roundedBoxGeometry(0.085, height, 0.22, 0.006), bookMats[(book + shelf) % bookMats.length],
        [x, y + (height - 0.18) * 0.5, -0.01], { rotation: [0, (book % 2 ? 0.06 : -0.04), 0] });
    }
    if (shelf === 1) {
      // One ceramic vessel between shelf stacks.
      addLathe(group, itemMaterial("#8a9a90", "ceramic", { repeat: [1, 1] }), [
        [0, 0], [0.055, 0], [0.07, 0.012], [0.085, 0.07], [0.075, 0.13], [0.05, 0.16], [0.048, 0.17], [0, 0.17],
      ], [0.28, y, 0], { segments: 28 });
    }
  }

  addContactShadow(group, 0.78, 0.4);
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
    case "TRINKET": return buildTrinket(item);
    case "SOFA": return buildSofa(item);
    case "OTTOMAN": return buildOttoman(item);
    case "DESK": return buildDesk(item);
    case "MIRROR": return buildMirror(item);
    case "BAR_CART": return buildBarCart(item);
    case "SCREEN": return buildScreen(item);
    case "BENCH": return buildBench(item);
    case "SIDEBOARD": return buildSideboard(item);
    case "PEDESTAL": return buildPedestal(item);
    case "ETAGERE": return buildEtagere(item);
    case "ARMCHAIR": return buildArmchair(item);
    case "COFFEE_TABLE": return buildCoffeeTable(item);
    case "DAYBED": return buildDaybed(item);
    case "NIGHTSTAND": return buildNightstand(item);
    case "WARDROBE": return buildWardrobe(item);
    case "MEDIA_CONSOLE": return buildMediaConsole(item);
    case "VANITY": return buildVanity(item);
    case "STOOL": return buildStool(item);
    case "CHEST": return buildChest(item);
    case "BOOKCASE": return buildBookcase(item);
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

function roombaNavApi() {
  return roombaNav || window.ALandRoombaNav || null;
}

function rebuildRoombaObstacles(room) {
  const api = roombaNavApi();
  roombaObstacles = api && room && Array.isArray(room.items) ? api.buildObstacles(room.items) : [];
}

function buildRoomba() {
  const api = roombaNavApi();
  if (!api || !scene) return;

  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);

  const shell = itemMaterial("#2a2b30", "darkMetal", { repeat: [2, 2], roughness: 0.38, metalness: 0.62 });
  const shellSoft = itemMaterial("#1c1d22", "darkMetal", { repeat: [2, 2], roughness: 0.52, metalness: 0.35 });
  const bumper = itemMaterial("#4a4d56", "darkMetal", { repeat: [2, 2], roughness: 0.48, metalness: 0.42 });
  const accent = itemMaterial("#b08d57", "metal", { repeat: [2, 2], roughness: 0.34, metalness: 0.85 });
  const rubber = itemMaterial("#121318", "matte", { roughness: 0.92, metalness: 0.02 });
  const glass = standardMaterial("#6d8694", {
    roughness: 0.18, metalness: 0.2, transparent: true, opacity: 0.38,
    envMapIntensity: 0.65, physical: true, clearcoat: 0.9, clearcoatRoughness: 0.12,
  });
  const ledMaterial = standardMaterial("#7dffe0", {
    roughness: 0.28, metalness: 0.1, emissive: "#5dffd4", emissiveIntensity: 1.35,
  });
  const ledRingMaterial = standardMaterial("#1a1b1f", {
    roughness: 0.4, metalness: 0.45, emissive: "#5dffd4", emissiveIntensity: 0.55,
  });

  // Chassis disc and a slightly proud bumper ring.
  addMesh(body, new THREE.CylinderGeometry(0.305, 0.295, 0.07, 56), shell, [0, 0.055, 0]);
  addMesh(body, new THREE.TorusGeometry(0.292, 0.028, 16, 64), bumper, [0, 0.082, 0], { rotation: [Math.PI / 2, 0, 0] });
  addMesh(body, new THREE.TorusGeometry(0.301, 0.012, 10, 64), accent, [0, 0.104, 0], { rotation: [Math.PI / 2, 0, 0] });

  // Softly crowned top shell with a recessed dirt-bin window.
  addLathe(body, shellSoft, [
    [0, 0], [0.245, 0], [0.268, 0.012], [0.274, 0.032],
    [0.255, 0.05], [0.205, 0.066], [0.12, 0.076], [0, 0.08],
  ], [0, 0.088, 0], { segments: 56 });
  addMesh(body, new THREE.CylinderGeometry(0.148, 0.156, 0.012, 48), glass, [0, 0.166, 0]);
  addRing(body, accent, 0.152, 0.006, [0, 0.172, 0], { radialSegments: 10, tubularSegments: 48 });

  // Control puck and LED halo.
  addLathe(body, shell, [
    [0, 0], [0.072, 0], [0.078, 0.01], [0.07, 0.022], [0.038, 0.03], [0, 0.032],
  ], [0, 0.166, 0], { segments: 36 });
  addRing(body, ledRingMaterial, 0.082, 0.008, [0, 0.182, 0], { radialSegments: 10, tubularSegments: 40 });
  addMesh(body, new THREE.CylinderGeometry(0.028, 0.032, 0.012, 24), ledMaterial, [0, 0.198, 0], { castShadow: false });

  const ledGlow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: textures.particle, color: 0x5dffd4, transparent: true, opacity: 0.42,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  }));
  ledGlow.position.set(0, 0.21, 0);
  ledGlow.scale.set(0.22, 0.22, 1);
  group.add(ledGlow);

  // Front sensor eye and charging contacts.
  addMesh(body, new THREE.SphereGeometry(0.018, 14, 10), glass, [0, 0.13, 0.245], { castShadow: false });
  for (const x of [-0.045, 0.045]) {
    addMesh(body, roundedBoxGeometry(0.032, 0.008, 0.018, 0.003), accent, [x, 0.188, -0.075], { castShadow: false });
  }

  // Drive wheels peeking from the flanks.
  const wheels = [];
  for (const side of [-1, 1]) {
    const wheelPivot = new THREE.Group();
    wheelPivot.position.set(side * 0.245, 0.052, -0.02);
    body.add(wheelPivot);
    const tire = addMesh(wheelPivot, new THREE.CylinderGeometry(0.055, 0.055, 0.038, 22), rubber, [0, 0, 0], { rotation: [0, 0, Math.PI / 2] });
    addMesh(wheelPivot, new THREE.CylinderGeometry(0.022, 0.022, 0.042, 16), shellSoft, [side * 0.004, 0, 0], { rotation: [0, 0, Math.PI / 2] });
    wheels.push(tire);
  }

  // Front caster and rear intake lip.
  addMesh(body, new THREE.SphereGeometry(0.032, 14, 10), rubber, [0, 0.03, 0.22]);
  addMesh(body, roundedBoxGeometry(0.18, 0.018, 0.07, 0.008), shellSoft, [0, 0.028, -0.24]);

  // Spinning side brush with three soft bristle arms.
  const sideBrush = new THREE.Group();
  sideBrush.position.set(-0.255, 0.034, 0.16);
  body.add(sideBrush);
  addMesh(sideBrush, new THREE.CylinderGeometry(0.042, 0.036, 0.018, 18), shellSoft, [0, 0, 0], { castShadow: false });
  const bristle = itemMaterial("#c9b28a", "matte", { roughness: 0.88, metalness: 0 });
  for (let index = 0; index < 3; index += 1) {
    const angle = (index / 3) * Math.PI * 2;
    const arm = new THREE.Group();
    arm.rotation.y = angle;
    sideBrush.add(arm);
    addMesh(arm, roundedBoxGeometry(0.018, 0.008, 0.115, 0.004), bristle, [0, 0, 0.075], { castShadow: false });
    addMesh(arm, new THREE.SphereGeometry(0.012, 8, 6), bristle, [0, 0, 0.135], { castShadow: false });
  }

  // Vacuum sparkle pool that reads as dust being lifted while it cleans.
  const sparkleCount = 28;
  const sparklePositions = new Float32Array(sparkleCount * 3);
  const sparkleLife = new Float32Array(sparkleCount);
  for (let index = 0; index < sparkleCount; index += 1) {
    sparklePositions[index * 3 + 1] = -1;
    sparkleLife[index] = 0;
  }
  const sparkleGeometry = new THREE.BufferGeometry();
  sparkleGeometry.setAttribute("position", new THREE.BufferAttribute(sparklePositions, 3));
  const sparkleMaterial = new THREE.PointsMaterial({
    size: 0.035, map: textures.particle, transparent: true, opacity: 0.55,
    depthWrite: false, blending: THREE.AdditiveBlending, color: 0xc9f3ff,
    sizeAttenuation: true, toneMapped: false,
  });
  const sparkles = new THREE.Points(sparkleGeometry, sparkleMaterial);
  sparkles.frustumCulled = false;
  group.add(sparkles);

  // Soft clean-trail discs that fade behind the bot.
  const trail = [];
  const trailGroup = new THREE.Group();
  group.add(trailGroup);

  addContactShadow(group, 0.34, 0.42);
  group.position.set(0, 0, 0.55);

  roomba = {
    group,
    body,
    wheels,
    sideBrush,
    ledMaterial,
    ledRingMaterial,
    ledGlow,
    sparkles,
    sparklePositions,
    sparkleLife,
    sparkleGeometry,
    trail,
    trailGroup,
    state: api.createState({ x: 0.35, z: 0.75, heading: -1.15, radius: 0.22, cruiseSpeed: 0.48 }),
    bounce: 0,
  };
  scene.add(group);
  rebuildRoombaObstacles(HOST && HOST.getState ? HOST.getState().room : null);
}

function spawnRoombaSparkle() {
  if (!roomba || !roomba.sparkleLife) return;
  const lives = roomba.sparkleLife;
  const positions = roomba.sparklePositions;
  let slot = -1;
  for (let index = 0; index < lives.length; index += 1) {
    if (lives[index] <= 0) {
      slot = index;
      break;
    }
  }
  if (slot < 0) return;
  const angle = Math.random() * Math.PI * 2;
  const spread = 0.04 + Math.random() * 0.08;
  positions[slot * 3] = Math.cos(angle) * spread - 0.08;
  positions[slot * 3 + 1] = 0.02 + Math.random() * 0.08;
  positions[slot * 3 + 2] = Math.sin(angle) * spread + 0.02;
  lives[slot] = 0.45 + Math.random() * 0.55;
}

function pushRoombaTrailPatch() {
  if (!roomba || !roomba.trailGroup || reduceMotion) return;
  const texture = textures.radial;
  if (!texture) return;
  const material = new THREE.MeshBasicMaterial({
    map: texture, color: 0xb9d7cf, transparent: true, opacity: 0.11,
    depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(0.24, 22), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(roomba.group.position.x, 0.008, roomba.group.position.z);
  mesh.renderOrder = 2;
  mesh.userData.life = 2.8;
  scene.add(mesh);
  roomba.trail.push(mesh);
  if (roomba.trail.length > 36) {
    const old = roomba.trail.shift();
    scene.remove(old);
    old.geometry.dispose();
    old.material.dispose();
  }
}

function updateRoomba(dt) {
  const api = roombaNavApi();
  if (!roomba || !api || !roomba.state) return;
  const delta = clampDt(dt);
  if (reduceMotion) {
    // Keep a parked pose under reduced motion: still visible, just not roaming.
    roomba.group.position.set(roomba.state.x, 0, roomba.state.z);
    roomba.group.rotation.y = Math.PI / 2 - roomba.state.heading;
    return;
  }

  const previousHeading = roomba.state.heading;
  api.step(roomba.state, delta, roombaObstacles);
  const turned = api.wrapAngle(roomba.state.heading - previousHeading);
  const speed = roomba.state.speed;

  roomba.group.position.set(roomba.state.x, 0, roomba.state.z);
  roomba.group.rotation.y = Math.PI / 2 - roomba.state.heading;
  roomba.bounce += delta * (2.4 + speed * 3.2);
  roomba.body.position.y = Math.sin(roomba.bounce) * 0.004 * clamp01(speed * 1.6);
  roomba.body.rotation.z = Math.sin(roomba.bounce * 0.65) * 0.012 + turned * 0.08;

  const wheelSpin = speed * delta * 28;
  for (const wheel of roomba.wheels) wheel.rotation.x += wheelSpin;
  roomba.sideBrush.rotation.y += delta * (7 + speed * 10);

  const busy = speed > 0.05;
  const avoiding = roomba.state.avoidTimer > 0.05;
  const pulse = 0.55 + Math.sin(elapsed * (avoiding ? 7.2 : 2.4)) * 0.2 + (busy ? 0.18 : 0);
  roomba.ledMaterial.emissiveIntensity = 0.9 + pulse * 1.1;
  roomba.ledRingMaterial.emissiveIntensity = 0.35 + pulse * 0.55;
  roomba.ledGlow.material.opacity = 0.22 + pulse * 0.28;
  roomba.ledGlow.material.color.setHex(avoiding ? 0xffc477 : 0x5dffd4);
  roomba.ledMaterial.emissive.setHex(avoiding ? 0xffb45e : 0x5dffd4);
  roomba.ledRingMaterial.emissive.setHex(avoiding ? 0xffb45e : 0x5dffd4);

  if (busy && Math.random() < delta * (10 + speed * 18)) spawnRoombaSparkle();
  if (busy && Math.random() < delta * 2.4) pushRoombaTrailPatch();

  const positions = roomba.sparklePositions;
  const lives = roomba.sparkleLife;
  for (let index = 0; index < lives.length; index += 1) {
    if (lives[index] <= 0) {
      positions[index * 3 + 1] = -1;
      continue;
    }
    lives[index] -= delta;
    positions[index * 3 + 1] += delta * 0.12;
    positions[index * 3] += (Math.random() - 0.5) * delta * 0.04;
  }
  roomba.sparkleGeometry.attributes.position.needsUpdate = true;

  for (const patch of roomba.trail) {
    patch.userData.life -= delta;
    const life = Math.max(0, patch.userData.life);
    patch.material.opacity = Math.min(0.12, life * 0.045);
    const scale = 1 + (2.8 - life) * 0.08;
    patch.scale.setScalar(scale);
  }
  while (roomba.trail.length && roomba.trail[0].userData.life <= 0) {
    const old = roomba.trail.shift();
    scene.remove(old);
    old.geometry.dispose();
    old.material.dispose();
  }
}

function clampDt(dt) {
  return Math.min(Math.max(finite(dt, 0.016), 0), 0.05);
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

function finite(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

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
    const signature = `${item.type}|${item.variant || ""}|${JSON.stringify(item.palette || {})}`;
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
  rebuildRoombaObstacles(room);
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
    emitter.glowMaterial.emissiveIntensity = lampOn ? 0.9 * flicker : 0.03;
    emitter.glow.material.color.copy(lampColor);
    emitter.glow.material.opacity = lampOn ? 0.24 * flicker : 0;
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
  updateRoomba(dt);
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
  if (roomba) {
    if (roomba.trail) {
      for (const patch of roomba.trail) {
        if (scene) scene.remove(patch);
        patch.geometry.dispose();
        patch.material.dispose();
      }
    }
    roomba = null;
  }
  roombaObstacles = [];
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
  if (type === "LIGHT_FIXTURE") return new THREE.Vector3(0.42, -0.22, 1.18);
  if (type === "ARTWORK" || type === "CLOCK") return new THREE.Vector3(0.28, 0.1, 1.2);
  if (type === "LAMP") return new THREE.Vector3(0.58, 0.26, 1.08);
  return new THREE.Vector3(0.55, 0.42, 1.08);
}

function previewBounds(group) {
  const box = new THREE.Box3();
  group.updateWorldMatrix(true, true);
  group.traverse((object) => {
    if (object.userData && (object.userData.contactShadow || object.userData.lightPool)) return;
    if (object.isSprite || object.isPoints || object.isLine) return;
    if (!object.geometry) return;
    if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
    if (!object.geometry.boundingBox) return;
    const bounds = object.geometry.boundingBox.clone();
    bounds.applyMatrix4(object.matrixWorld);
    box.union(bounds);
  });
  return box;
}

function framePreviewCamera(camera, group, width, height, type) {
  const box = previewBounds(group);
  if (box.isEmpty()) box.setFromObject(group);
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
  // Product shots read cleaner without the baked floor shadow disc.
  group.traverse((object) => {
    if (object.userData && (object.userData.contactShadow || object.userData.lightPool)) object.visible = false;
  });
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
    makeItemTextures();

    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.8));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.86;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x111114, 1);
    upgradeTextureQuality();

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x111114);
    scene.fog = new THREE.FogExp2(0x111114, 0.04);
    camera = new THREE.PerspectiveCamera(42, 1, 0.1, 40);

    buildRoomShell();
    buildLights();
    buildDust();
    roombaNav = window.ALandRoombaNav || null;
    buildRoomba();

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
        return {
          items: itemGroups.size,
          status,
          roomba: roomba && roomba.state
            ? { x: roomba.state.x, z: roomba.state.z, heading: roomba.state.heading, speed: roomba.state.speed }
            : null,
        };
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

