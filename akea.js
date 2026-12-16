/* ALand aKea decor store.
 *
 * Pure, dependency-free catalog and purchase/decor logic for the aKea app. It
 * owns the furniture sold for aCash and places owned pieces into the room
 * through the room schema. Purchases and decoration are intentionally separate
 * so only aLander's tool loop can equip or arrange items.
 *
 * In the browser it is loaded after room-schema.js and exposed as
 * window.ALandAKea. In Node it is require()-able for tests.
 */
(function (root, factory) {
  const commonJs = typeof module === "object" && module.exports && typeof require === "function" && typeof window === "undefined";
  if (commonJs) module.exports = factory(require("./room-schema.js"));
  else root.ALandAKea = factory(root.ALandRoomSchema);
})(typeof globalThis !== "undefined" ? globalThis : this, function (RoomSchema) {
  "use strict";

  if (!RoomSchema) throw new Error("ALandAKea requires ALandRoomSchema");

  const CURRENCY = "aCash";

  const CATALOG = Object.freeze([
    {
      id: "rug-ember-weave",
      name: "Ember Weave Rug",
      category: "rug",
      description: "A warm terracotta rug with a soft sand border.",
      price: 8,
      type: "RUG",
      surface: "FLOOR",
      position: [-0.25, 0, 0.55],
      rotation: [0, 0.04, 0],
      scale: [1.08, 1, 1.08],
      palette: { primary: "#a9503c", accent: "#e7c28a" },
      dimensions: "1.9 × 1.3 m",
      slot: "Floor · center",
    },
    {
      id: "rug-moss-loop",
      name: "Moss Loop Rug",
      category: "rug",
      description: "A quiet green loop pile that softens the floor.",
      price: 12,
      type: "RUG",
      surface: "FLOOR",
      position: [1.2, 0, 0.95],
      rotation: [0, -0.16, 0],
      scale: [0.95, 1, 1.02],
      palette: { primary: "#4d6652", accent: "#9db38a" },
      dimensions: "1.7 × 1.2 m",
      slot: "Floor · right",
    },
    {
      id: "rug-cloud-pile",
      name: "Cloud Pile Rug",
      category: "rug",
      description: "A pale, plush rug with a cool blue edge.",
      price: 16,
      type: "RUG",
      surface: "FLOOR",
      position: [-1.75, 0, -1.05],
      rotation: [0, 0.22, 0],
      scale: [1.16, 1, 1.12],
      palette: { primary: "#cbc5bb", accent: "#8fa7c9" },
      dimensions: "2.0 × 1.4 m",
      slot: "Floor · left corner",
    },
    {
      id: "light-halo-pendant",
      name: "Halo Pendant",
      category: "light",
      description: "A small ceiling pendant with a warm halo.",
      price: 10,
      type: "LIGHT_FIXTURE",
      surface: "CEILING",
      position: [0.35, 3.06, 0.15],
      rotation: [0, 0, 0],
      scale: [1.15, 1.15, 1.15],
      palette: { primary: "#2f2c31", accent: "#f3d7ad", emissive: "#ffd9a3" },
      dimensions: "Ø 0.35 m",
      slot: "Ceiling · center",
    },
    {
      id: "light-paper-lantern",
      name: "Paper Lantern",
      category: "light",
      description: "A soft paper lantern that spreads even light.",
      price: 14,
      type: "LIGHT_FIXTURE",
      surface: "CEILING",
      position: [-1.55, 3.06, 0.65],
      rotation: [0, 0, 0],
      scale: [1.35, 1.2, 1.35],
      palette: { primary: "#d9cbb5", accent: "#f8e6c2", emissive: "#ffe9c8" },
      dimensions: "Ø 0.45 m",
      slot: "Ceiling · left",
    },
    {
      id: "light-blue-hour-sconce",
      name: "Blue Hour Sconce",
      category: "light",
      description: "A wall sconce that casts a cool evening glow.",
      price: 18,
      type: "LIGHT_FIXTURE",
      surface: "WALL_BACK",
      position: [2.9, 2.05, -2.27],
      rotation: [0, 0, 0],
      scale: [1.1, 1.1, 1.1],
      palette: { primary: "#26374d", accent: "#9fc4e8", emissive: "#bcd8ff" },
      dimensions: "0.3 × 0.4 m",
      slot: "Back wall · right corner",
    },
    {
      id: "light-amber-floor",
      name: "Amber Floor Lamp",
      category: "light",
      description: "A standing lamp with a warm amber shade.",
      price: 22,
      type: "LAMP",
      surface: "FLOOR",
      position: [2.2, 0, -1.15],
      rotation: [0, -0.3, 0],
      scale: [1, 1, 1],
      palette: { primary: "#3b3330", accent: "#e8c79a", emissive: "#ffcf96" },
      dimensions: "1.8 m tall",
      slot: "Floor · right corner",
    },
    {
      id: "shelf-bara",
      name: "BÄRA Modular Shelf",
      category: "furniture",
      description: "Four cubbies, zero instructions, one very smug shelf.",
      price: 20,
      type: "SHELF",
      surface: "WALL_BACK",
      position: [-0.6, 1.55, -2.27],
      rotation: [0, 0, 0],
      scale: [1.35, 1.25, 1],
      palette: { primary: "#6a513c", accent: "#c7a375" },
      dimensions: "1.1 × 0.35 × 0.35 m",
      slot: "Back wall · left-center",
    },
    {
      id: "plant-gronska",
      name: "GRÖNSKA Monstera",
      category: "decor",
      description: "A leafy roommate that never asks for the aux cord.",
      price: 14,
      type: "PLANT",
      surface: "FLOOR",
      position: [-2.45, 0, 1.15],
      rotation: [0, 0.35, 0],
      scale: [1.25, 1.3, 1.25],
      palette: { primary: "#3f6b4b", accent: "#8fae7a" },
      dimensions: "0.6 × 1.3 m",
      slot: "Floor · left corner",
    },
    {
      id: "chair-snurr",
      name: "SNURR Desk Chair",
      category: "furniture",
      description: "Swivels dramatically between deep work and deep thoughts.",
      price: 24,
      type: "CHAIR",
      surface: "FLOOR",
      position: [2.05, 0, 0.95],
      rotation: [0, -0.8, 0],
      scale: [0.92, 0.92, 0.92],
      palette: { primary: "#4b5563", accent: "#9aa8b8" },
      dimensions: "1.0 × 0.9 × 1.0 m",
      slot: "Floor · right side",
    },
    {
      id: "art-ramfjall",
      name: "RAMFJÄLL Poster",
      category: "decor",
      description: "A framed view of somewhere calmer. Hangs itself. Almost.",
      price: 9,
      type: "ARTWORK",
      surface: "WALL_BACK",
      position: [-1.85, 1.7, -2.27],
      rotation: [0, 0, 0],
      scale: [1.15, 1.15, 1],
      palette: { primary: "#2f4766", accent: "#d7bf95" },
      dimensions: "0.9 × 0.7 m",
      slot: "Back wall · left",
    },
    {
      id: "table-lisabo",
      name: "LISABO Coffee Table",
      category: "furniture",
      description: "An oak table for mugs, books, and extremely important nothing.",
      price: 32,
      type: "TABLE",
      surface: "FLOOR",
      position: [0.65, 0, 1.35],
      rotation: [0, 0.08, 0],
      scale: [1.75, 1, 1.75],
      palette: { primary: "#7a5a3e", accent: "#b68b61" },
      dimensions: "1.2 × 0.6 m",
      slot: "Floor · center front",
    },
    {
      id: "chair-poang",
      name: "POÄNG Armchair",
      category: "furniture",
      description: "A bentwood hug with a cushion that understands long novels.",
      price: 28,
      type: "CHAIR",
      surface: "FLOOR",
      position: [-2.35, 0, -0.2],
      rotation: [0, 0.75, 0],
      scale: [1.05, 1.05, 1.05],
      palette: { primary: "#8a6246", accent: "#d3b48b" },
      dimensions: "0.8 × 1.0 m",
      slot: "Floor · left side",
    },
    {
      id: "shelf-lack",
      name: "LACK Wall Shelf",
      category: "furniture",
      description: "A slim black shelf for small treasures and one brave cactus.",
      price: 15,
      type: "SHELF",
      surface: "WALL_BACK",
      position: [1.9, 1.75, -2.27],
      rotation: [0, 0, 0],
      scale: [1.6, 1.05, 1],
      palette: { primary: "#2e2a27", accent: "#d6c6a8" },
      dimensions: "1.1 × 0.28 × 0.2 m",
      slot: "Back wall · right",
    },
    {
      id: "cabinet-hemnes",
      name: "HEMNES Dresser",
      category: "furniture",
      description: "Three drawers of possibility, all of them slightly ajar.",
      price: 34,
      type: "CABINET",
      surface: "FLOOR",
      position: [-2.35, 0, -1.95],
      rotation: [0, 0.18, 0],
      scale: [1, 1, 1],
      palette: { primary: "#e3ddd2", accent: "#b9a98f" },
      dimensions: "1.0 × 0.9 × 0.5 m",
      slot: "Floor · back left",
    },
    {
      id: "plant-fiddle",
      name: "FEJKA Fiddle Leaf Fig",
      category: "decor",
      description: "A tall leafy statement that never drops a single dramatic leaf.",
      price: 17,
      type: "PLANT",
      surface: "FLOOR",
      position: [2.85, 0, 1.55],
      rotation: [0, -0.45, 0],
      scale: [1.35, 1.55, 1.35],
      palette: { primary: "#2f5a3c", accent: "#7fa36a" },
      dimensions: "0.55 × 1.8 m",
      slot: "Floor · front right corner",
    },
    {
      id: "plant-kaktus",
      name: "KAKTUS Cactus Trio",
      category: "decor",
      description: "Three tiny cacti doing big desert energy on a windowsill budget.",
      price: 11,
      type: "PLANT",
      surface: "FLOOR",
      position: [-0.95, 0, 1.95],
      rotation: [0, 0.2, 0],
      scale: [0.65, 0.6, 0.65],
      palette: { primary: "#4f7a58", accent: "#a8c08a" },
      dimensions: "0.3 × 0.45 m",
      slot: "Floor · center front",
    },
    {
      id: "object-vase-iris",
      name: "IRIS Stoneware Vase",
      category: "decor",
      description: "A hand-thrown stoneware vase with a chalky sage glaze and one deliberate thumbprint.",
      price: 7,
      type: "VASE",
      surface: "FLOOR",
      position: [-2.9, 0, 0.5],
      rotation: [0, 0.2, 0],
      scale: [0.58, 0.64, 0.58],
      palette: { primary: "#8a9a90", accent: "#d9cbb7" },
      dimensions: "0.22 × 0.34 m",
      slot: "Floor · left wall",
    },
    {
      id: "object-clock-vacker",
      name: "VÄCKER Wall Clock",
      category: "decor",
      description: "A quiet brass-rimmed wall clock for people who like knowing exactly how late they are.",
      price: 9,
      type: "CLOCK",
      surface: "WALL_BACK",
      position: [3.15, 2.5, -2.27],
      rotation: [0, 0, 0],
      scale: [0.72, 0.72, 0.72],
      palette: { primary: "#343337", accent: "#c39a5e" },
      dimensions: "Ø 0.28 m",
      slot: "Back wall · right edge",
    },
    {
      id: "object-candle-laga",
      name: "LÅGA Brass Candle",
      category: "decor",
      description: "A low brass candle holder with a soft honey flame for slow evenings.",
      price: 5,
      type: "CANDLE",
      surface: "FLOOR",
      position: [1.2, 0, 1.95],
      rotation: [0, 0, 0],
      scale: [0.62, 0.62, 0.62],
      palette: { primary: "#c6a46a", accent: "#f2dfb8", emissive: "#ffc477" },
      dimensions: "0.16 × 0.26 m",
      slot: "Floor · center front",
    },
    {
      id: "object-books-stack",
      name: "BOKSTACK Book Set",
      category: "decor",
      description: "Four clothbound books stacked with the confidence of someone who has read three of them.",
      price: 8,
      type: "BOOKS",
      surface: "FLOOR",
      position: [-1.15, 0, 1.65],
      rotation: [0, 0.32, 0],
      scale: [0.8, 0.8, 0.8],
      palette: { primary: "#7a3f36", accent: "#c7a766" },
      dimensions: "0.3 × 0.18 m",
      slot: "Floor · center left",
    },
    {
      id: "light-opal-globe",
      name: "OPAL Globe Pendant",
      category: "light",
      description: "A milky glass globe on a slim brass stem, like a small indoor moon.",
      price: 16,
      type: "LIGHT_FIXTURE",
      surface: "CEILING",
      position: [1.7, 3.06, 1.35],
      rotation: [0, 0, 0],
      scale: [1.2, 1.2, 1.2],
      palette: { primary: "#b98d54", accent: "#f2e8d6", emissive: "#ffe6b8" },
      dimensions: "Ø 0.38 m",
      slot: "Ceiling · right-center",
    },
    {
      id: "light-arc-brass",
      name: "BÅGE Arc Floor Lamp",
      category: "light",
      description: "A long brass arc that leans over the reading chair like a curious giraffe.",
      price: 26,
      type: "LAMP",
      surface: "FLOOR",
      position: [-2.6, 0, 2.15],
      rotation: [0, 0.55, 0],
      scale: [1.1, 1.1, 1.1],
      palette: { primary: "#8f6c3f", accent: "#efe0c2", emissive: "#ffd39a" },
      dimensions: "2.0 m tall · 0.9 m reach",
      slot: "Floor · front left",
    },
    {
      id: "light-film-sconce",
      name: "FILM Picture Sconce",
      category: "light",
      description: "A picture-light sconce that makes even a grocery list look gallery-worthy.",
      price: 19,
      type: "LIGHT_FIXTURE",
      surface: "WALL_BACK",
      position: [0.95, 2.35, -2.27],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      palette: { primary: "#2b2a2e", accent: "#d9bd8b", emissive: "#ffd9a0" },
      dimensions: "0.45 × 0.12 m",
      slot: "Back wall · center",
    },
    {
      id: "art-cola-1954",
      name: "COOK-OUT 1954 Ad Print",
      category: "decor",
      description: "A real 1954 Coca-Cola cook-out advert, framed for maximum mid-century picnic energy.",
      price: 15,
      type: "ARTWORK",
      surface: "WALL_BACK",
      position: [-2.95, 1.8, -2.27],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      palette: { primary: "#7d2c2a", accent: "#d9c39a" },
      imageUrl: "https://upload.wikimedia.org/wikipedia/commons/a/a0/Coke_Makes_a_Cook-Out_Meal_Happy_Eating_%281954%29.jpg",
      imageAspect: 0.585,
      imageCredit: "Public domain · Wikimedia Commons",
      dimensions: "0.44 × 0.75 m (framed)",
      slot: "Back wall · far left",
    },
    {
      id: "art-dolomites-1928",
      name: "VULPERA 1928 Travel Poster",
      category: "decor",
      description: "Emil Cardinaux's 1928 Swiss travel poster: mountains, sunlight, and absolutely no luggage fees.",
      price: 16,
      type: "ARTWORK",
      surface: "WALL_LEFT",
      position: [-3.4, 1.85, -0.2],
      rotation: [0, 1.5708, 0],
      scale: [1, 1, 1],
      palette: { primary: "#2f4b6e", accent: "#d8c8a2" },
      imageUrl: "https://upload.wikimedia.org/wikipedia/commons/6/66/Emil_Cardinaux_-_Poster_Vulpera_Tarasp%2C_Suisse.jpg",
      imageAspect: 0.631,
      imageCredit: "Public domain · Wikimedia Commons",
      dimensions: "0.48 × 0.76 m (framed)",
      slot: "Left wall · center",
    },
    {
      id: "art-casino-1920",
      name: "CASINO DE BOULOGNE 1920 Poster",
      category: "decor",
      description: "A Henri Gray casino poster from 1920, all ocean air and unreasonable optimism.",
      price: 18,
      type: "ARTWORK",
      surface: "WALL_RIGHT",
      position: [3.4, 1.85, -0.8],
      rotation: [0, -1.5708, 0],
      scale: [1, 1, 1],
      palette: { primary: "#2e5b57", accent: "#e0c98f" },
      imageUrl: "https://upload.wikimedia.org/wikipedia/commons/0/0b/Henri_Gray_-_Poster_Casino_de_Boulogne_s._Mer.jpg",
      imageAspect: 0.692,
      imageCredit: "Public domain · Wikimedia Commons",
      dimensions: "0.52 × 0.76 m (framed)",
      slot: "Right wall · center",
    },
    {
      id: "object-trinket-lumen-orb",
      name: "LUMEN Glass Orb",
      category: "trinket",
      description: "A clear glass orb on a brass foot that catches every bit of stray light.",
      price: 6,
      type: "TRINKET",
      variant: "GLOBE",
      surface: "FLOOR",
      position: [0.1, 0, 1.85],
      rotation: [0, -0.25, 0],
      scale: [0.95, 0.95, 0.95],
      palette: { primary: "#9db7c9", accent: "#b98d54" },
      dimensions: "Ø 0.18 m",
      slot: "Floor · center front",
    },
    {
      id: "object-trinket-glimmer-gems",
      name: "GLIMMER Gem Cluster",
      category: "trinket",
      description: "A cluster of raw amethyst-style crystals doing its best geode impression.",
      price: 8,
      type: "TRINKET",
      variant: "GEM_CLUSTER",
      surface: "FLOOR",
      position: [1.95, 0, 1.95],
      rotation: [0, 0.6, 0],
      scale: [1, 1, 1],
      palette: { primary: "#6b4a7d", accent: "#c8b291" },
      dimensions: "0.22 × 0.28 m",
      slot: "Floor · front right",
    },
    {
      id: "object-trinket-stilla-stones",
      name: "STILLA Stone Stack",
      category: "trinket",
      description: "Five river stones balanced into a tiny argument for patience.",
      price: 5,
      type: "TRINKET",
      variant: "STONE_STACK",
      surface: "FLOOR",
      position: [-1.85, 0, 1.9],
      rotation: [0, 0.35, 0],
      scale: [1, 1, 1],
      palette: { primary: "#6e6a64", accent: "#a79c8c" },
      dimensions: "0.24 × 0.32 m",
      slot: "Floor · front left",
    },
    {
      id: "object-trinket-brygga-teapot",
      name: "BRYGGA Mini Teapot",
      category: "trinket",
      description: "A thimble-sized ceramic teapot for steeping extremely small thoughts.",
      price: 9,
      type: "TRINKET",
      variant: "TEAPOT",
      surface: "FLOOR",
      position: [-0.15, 0, -1.7],
      rotation: [0, -0.85, 0],
      scale: [1, 1, 1],
      palette: { primary: "#a96b4f", accent: "#e0c9a3" },
      dimensions: "0.26 × 0.2 m",
      slot: "Floor · back center",
    },
    {
      id: "object-trinket-van-figurine",
      name: "VÄN Companion Figurine",
      category: "trinket",
      description: "A small ceramic critter that sits quietly and judges no one's purchases.",
      price: 7,
      type: "TRINKET",
      variant: "FIGURINE",
      surface: "FLOOR",
      position: [1.45, 0, -1.9],
      rotation: [0, -0.5, 0],
      scale: [1, 1, 1],
      palette: { primary: "#c98d6b", accent: "#f0dcc4" },
      dimensions: "0.2 × 0.3 m",
      slot: "Floor · back right",
    },
    {
      id: "object-trinket-snarta-sculpture",
      name: "SNÄRTA Twist Sculpture",
      category: "trinket",
      description: "A twisted ceramic ribbon that looks busy so you don't have to.",
      price: 11,
      type: "TRINKET",
      variant: "SCULPTURE",
      surface: "FLOOR",
      position: [-1.05, 0, -1.8],
      rotation: [0, 0.9, 0],
      scale: [1, 1, 1],
      palette: { primary: "#3f4f63", accent: "#c39a5e" },
      dimensions: "0.22 × 0.32 m",
      slot: "Floor · back left-center",
    },
    {
      id: "object-candle-tealights",
      name: "GLIM Tea Light Trio",
      category: "decor",
      description: "Three squat tea lights for when one flame feels overdramatic.",
      price: 4,
      type: "CANDLE",
      surface: "FLOOR",
      position: [2.75, 0, -0.1],
      rotation: [0, 0, 0],
      scale: [0.55, 0.5, 0.55],
      palette: { primary: "#b98d54", accent: "#f6e7c8", emissive: "#ffc477" },
      dimensions: "0.14 × 0.12 m",
      slot: "Floor · right side",
    },
    {
      id: "object-candle-taper",
      name: "HÖG Taper Candle",
      category: "decor",
      description: "One tall, slender taper that turns any floor corner into a mood.",
      price: 6,
      type: "CANDLE",
      surface: "FLOOR",
      position: [-2.95, 0, 1.95],
      rotation: [0, 0, 0],
      scale: [0.55, 1.45, 0.55],
      palette: { primary: "#8f6c3f", accent: "#f4e6c9", emissive: "#ffd39a" },
      dimensions: "0.12 × 0.42 m",
      slot: "Floor · far front left",
    },
    {
      id: "object-vase-lerga",
      name: "LERGA Clay Amphora",
      category: "decor",
      description: "A terracotta amphora with wide hips and absolutely no flowers to its name.",
      price: 6,
      type: "VASE",
      surface: "FLOOR",
      position: [0.35, 0, -1.15],
      rotation: [0, -0.3, 0],
      scale: [0.72, 0.78, 0.72],
      palette: { primary: "#b06a45", accent: "#e8cfae" },
      dimensions: "0.26 × 0.42 m",
      slot: "Floor · center back",
    },
    {
      id: "object-books-diktsamling",
      name: "DIKTSAMLING Poetry Set",
      category: "decor",
      description: "A stack of slim poetry volumes, annotated by someone with strong feelings about rain.",
      price: 7,
      type: "BOOKS",
      surface: "FLOOR",
      position: [2.75, 0, 1.95],
      rotation: [0, -0.4, 0],
      scale: [0.78, 0.78, 0.78],
      palette: { primary: "#33475c", accent: "#c7b299" },
      dimensions: "0.28 × 0.16 m",
      slot: "Floor · front right corner",
    },
    {
      id: "plant-hangsbro",
      name: "HÄNGSBRÖ Trailing Pothos",
      category: "decor",
      description: "A trailing pothos that drapes over nothing in particular with great enthusiasm.",
      price: 12,
      type: "PLANT",
      surface: "FLOOR",
      position: [-0.75, 0, -2.0],
      rotation: [0, 1.1, 0],
      scale: [1.05, 1.15, 1.05],
      palette: { primary: "#4a7a4e", accent: "#9fc47f" },
      dimensions: "0.5 × 0.7 m",
      slot: "Floor · back wall",
    },
    {
      id: "art-nattgeometri",
      name: "NATTGEOMETRI Print",
      category: "decor",
      description: "An abstract night-geometry print in deep blue and brass, framed and ready to judge furniture.",
      price: 13,
      type: "ARTWORK",
      surface: "WALL_LEFT",
      position: [-3.4, 1.75, 1.25],
      rotation: [0, 1.5708, 0],
      scale: [1, 1, 1],
      palette: { primary: "#23344d", accent: "#c39a5e" },
      dimensions: "0.52 × 0.68 m (framed)",
      slot: "Left wall · front",
    },

    /* ---- Refined collection · textured, HD pieces ---- */
    {
      id: "sofa-solstrale",
      name: "SOLSTRÅLE Curved Sofa",
      category: "furniture",
      description: "A channel-tufted three-seat sofa with a soft curve, walnut feet, and linen that actually looks woven.",
      price: 48,
      type: "SOFA",
      surface: "FLOOR",
      position: [0.35, 0, -1.05],
      rotation: [0, 0.05, 0],
      scale: [1.15, 1.05, 1.1],
      palette: { primary: "#6b5344", accent: "#c4a882" },
      dimensions: "2.4 × 0.95 × 0.82 m",
      slot: "Floor · center back",
    },
    {
      id: "ottoman-moln",
      name: "MOLN Bouclé Ottoman",
      category: "furniture",
      description: "A low bouclé pouf with deep button tufting and a seam that catches the light like real upholstery.",
      price: 18,
      type: "OTTOMAN",
      surface: "FLOOR",
      position: [1.55, 0, 1.45],
      rotation: [0, -0.35, 0],
      scale: [1, 1, 1],
      palette: { primary: "#c9b8a4", accent: "#8a7360" },
      dimensions: "Ø 0.72 × 0.4 m",
      slot: "Floor · front right",
    },
    {
      id: "desk-skriv",
      name: "SKRIV Walnut Writing Desk",
      category: "furniture",
      description: "A solid walnut desk with a leather inlay top, dovetailed drawers, and brass cup pulls that mean business.",
      price: 42,
      type: "DESK",
      surface: "FLOOR",
      position: [-1.65, 0, -1.2],
      rotation: [0, 0.42, 0],
      scale: [1.1, 1, 1.05],
      palette: { primary: "#4a3426", accent: "#b08d57" },
      dimensions: "1.4 × 0.7 × 0.76 m",
      slot: "Floor · left mid",
    },
    {
      id: "mirror-spel",
      name: "SPEL Brass Floor Mirror",
      category: "decor",
      description: "A full-length floor mirror in brushed brass with beveled glass and a quiet lean against the wall.",
      price: 28,
      type: "MIRROR",
      surface: "FLOOR",
      position: [3.0, 0, -1.55],
      rotation: [0, -0.55, 0],
      scale: [1, 1, 1],
      palette: { primary: "#b08d57", accent: "#d7e0e4" },
      dimensions: "0.72 × 1.85 m",
      slot: "Floor · back right corner",
    },
    {
      id: "barcart-skanek",
      name: "SKÄNK Brass Bar Cart",
      category: "furniture",
      description: "A two-tier brass bar cart with glass rails, walnut trays, and bottles that know how to hold a pose.",
      price: 36,
      type: "BAR_CART",
      surface: "FLOOR",
      position: [-3.0, 0, -1.35],
      rotation: [0, 0.25, 0],
      scale: [1, 1, 1],
      palette: { primary: "#b08d57", accent: "#2f2c31" },
      dimensions: "0.9 × 0.55 × 0.78 m",
      slot: "Floor · back left",
    },
    {
      id: "screen-vav",
      name: "VÄV Rattan Room Screen",
      category: "furniture",
      description: "A three-panel rattan screen in solid oak frames — privacy, texture, and a gentle breeze of hotel lobby.",
      price: 26,
      type: "SCREEN",
      surface: "FLOOR",
      position: [2.25, 0, -2.0],
      rotation: [0, -0.15, 0],
      scale: [1.05, 1.05, 1],
      palette: { primary: "#b7a07a", accent: "#5c4632" },
      dimensions: "1.8 × 1.7 m",
      slot: "Floor · back right wall",
    },
    {
      id: "bench-bank",
      name: "BÄNK Linen Window Bench",
      category: "furniture",
      description: "A long linen bench with piped edges, a loose seat cushion, and oak legs that refuse to wobble.",
      price: 24,
      type: "BENCH",
      surface: "FLOOR",
      position: [-1.75, 0, 0.9],
      rotation: [0, 0.2, 0],
      scale: [1.05, 1, 1],
      palette: { primary: "#8a7a68", accent: "#4a3426" },
      dimensions: "1.5 × 0.45 × 0.48 m",
      slot: "Floor · left mid-front",
    },
    {
      id: "sideboard-flode",
      name: "FLÖDE Fluted Sideboard",
      category: "furniture",
      description: "A low sideboard with fluted oak doors, a stone top, and recessed brass pulls that disappear into the grain.",
      price: 44,
      type: "SIDEBOARD",
      surface: "FLOOR",
      position: [-0.35, 0, -2.05],
      rotation: [0, 0, 0],
      scale: [1.15, 1, 1],
      palette: { primary: "#c4b09a", accent: "#b08d57" },
      dimensions: "1.8 × 0.45 × 0.72 m",
      slot: "Floor · back wall center-left",
    },
    {
      id: "pedestal-kolon",
      name: "KOLON Marble Pedestal",
      category: "decor",
      description: "A Carrara-style marble pedestal with a honed top — museum energy for whatever you decide is art today.",
      price: 16,
      type: "PEDESTAL",
      surface: "FLOOR",
      position: [3.05, 0, 0.7],
      rotation: [0, -0.3, 0],
      scale: [1, 1, 1],
      palette: { primary: "#d9d2c5", accent: "#8a7360" },
      dimensions: "0.42 × 0.42 × 1.05 m",
      slot: "Floor · right wall",
    },
    {
      id: "etagere-hylla",
      name: "HYLLA Open Étagère",
      category: "furniture",
      description: "An open étagère in blackened steel and walnut — shelves for books, ceramics, and one very intentional empty one.",
      price: 32,
      type: "ETAGERE",
      surface: "FLOOR",
      position: [-3.0, 0, 1.45],
      rotation: [0, 0.55, 0],
      scale: [1, 1.05, 1],
      palette: { primary: "#2f2c31", accent: "#b08d57" },
      dimensions: "0.9 × 0.4 × 1.75 m",
      slot: "Floor · front left wall",
    },
  ]);

  const BY_ID = new Map(CATALOG.map((item) => [item.id, item]));
  const ACTIONS = Object.freeze(["place", "move", "store"]);


  function roundCash(value) {
    return Math.round((Number(value) || 0) * 100) / 100;
  }

  function formatCash(value) {
    const amount = roundCash(Math.max(0, Number(value) || 0));
    return Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  }

  function publicItem(item) {
    return {
      ...item,
      position: item.position.slice(),
      rotation: item.rotation.slice(),
      scale: item.scale.slice(),
      palette: { ...item.palette },
    };
  }

  function catalog() {
    return CATALOG.map(publicItem);
  }

  function find(itemId) {
    const key = String(itemId || "").trim().toLowerCase();
    if (!key) return null;
    return BY_ID.get(key) || CATALOG.find((item) => item.id.toLowerCase() === key || item.name.toLowerCase() === key) || null;
  }

  function newId(item) {
    const uuid = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : null;
    return uuid
      ? `akea-${uuid}`
      : `akea-${item.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Buy one catalog piece. This only charges aCash and marks the item owned;
   * placing or moving it is a separate agent-only decorate action.
   * @returns {{ok: true, catalogId: string, item: object, price: number, balance: number}
   *   | {ok: false, error: string}}
   */
  function purchase(itemId, cashBalance, options) {
    const settings = options || {};
    const item = find(itemId);
    if (!item) return { ok: false, error: "unknown aKea item" };
    const cash = Math.max(0, roundCash(cashBalance));
    const owned = Array.isArray(settings.owned) ? settings.owned : [];
    if (owned.includes(item.id)) {
      return { ok: false, error: `${item.name} is already owned` };
    }
    if (cash < item.price) {
      return { ok: false, error: `${item.name} costs ${item.price} aCash; balance is ${formatCash(cash)}` };
    }
    return {
      ok: true,
      catalogId: item.id,
      item: publicItem(item),
      price: item.price,
      balance: roundCash(cash - item.price),
    };
  }

  function buildRoomItem(item, settings) {
    const surface = RoomSchema.ROOM_SURFACES.includes(settings.surface) ? settings.surface : item.surface;
    const changingSurface = surface !== item.surface;
    return {
      id: typeof settings.id === "string" && settings.id.trim() ? settings.id.trim().slice(0, 80) : newId(item),
      type: item.type,
      name: item.name,
      surface,
      position: Array.isArray(settings.position) ? settings.position : item.position,
      rotation: Array.isArray(settings.rotation)
        ? settings.rotation
        : (changingSurface ? (RoomSchema.SURFACE_ROTATION[surface] || [0, 0, 0]) : item.rotation),
      scale: item.scale,
      palette: item.palette,
      ...(item.variant ? { variant: item.variant } : {}),
      ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
      ...(item.imageAspect ? { imageAspect: item.imageAspect } : {}),
      locked: false,
      placedBy: "AGENT",
      createdAt: settings.now || new Date().toISOString(),
    };
  }

  /**
   * Place, move, or store one owned aKea item in the agent's room.
   * @param {object} roomInput
   * @param {string} itemId
   * @param {"place"|"move"|"store"} action
   * @param {{owned?: string[], placements?: object[], position?: number[], rotation?: number[],
   *          surface?: string, status?: string, id?: string, now?: string}} options
   */
  function decorate(roomInput, itemId, action, options) {
    const settings = options || {};
    const item = find(itemId);
    if (!item) return { ok: false, error: "unknown aKea item" };
    const act = String(action || "").toLowerCase();
    if (!ACTIONS.includes(act)) return { ok: false, error: `action must be one of ${ACTIONS.join(", ")}` };
    const owned = Array.isArray(settings.owned) ? settings.owned : [];
    if (!owned.includes(item.id)) return { ok: false, error: `${item.name} is not owned yet` };

    const placements = Array.isArray(settings.placements) ? settings.placements : [];
    const placement = placements.find((entry) => entry && entry.itemId === item.id) || null;
    const room = RoomSchema.normalizeRoom(roomInput, { status: settings.status });
    const placedItem = placement ? room.items.find((entry) => entry.id === placement.decorId) : null;

    if (act === "place") {
      if (placedItem) return { ok: false, error: `${item.name} is already placed` };
      if (room.items.length >= RoomSchema.MAX_ITEMS) {
        return { ok: false, error: `the room is full (${RoomSchema.MAX_ITEMS} pieces)` };
      }
      const candidate = buildRoomItem(item, settings);
      const next = RoomSchema.normalizeRoom({ ...room, items: [...room.items, candidate] }, { status: settings.status });
      const saved = next.items.find((entry) => entry.id === candidate.id);
      if (!saved) return { ok: false, error: "could not place the aKea piece" };
      return {
        ok: true,
        action: act,
        catalogId: item.id,
        item: saved,
        room: next,
        placement: { itemId: item.id, decorId: saved.id, at: settings.now || new Date().toISOString() },
      };
    }

    if (!placement || !placedItem) {
      return { ok: false, error: `${item.name} is not placed in the room` };
    }

    if (act === "move") {
      const patch = { id: placement.decorId };
      if (Array.isArray(settings.position)) patch.position = settings.position;
      if (Array.isArray(settings.rotation)) patch.rotation = settings.rotation;
      if (typeof settings.surface === "string") patch.surface = settings.surface;
      if (!patch.position && !patch.rotation && !patch.surface) {
        return { ok: false, error: "provide a position, rotation, or surface to move an item" };
      }
      const result = RoomSchema.applyTool(room, "move_decor_item", patch);
      if (!result.ok) return result;
      return {
        ok: true,
        action: act,
        catalogId: item.id,
        item: result.item,
        room: result.room,
        placement,
      };
    }

    const result = RoomSchema.applyTool(room, "remove_decor_item", { id: placement.decorId });
    if (!result.ok) return result;
    return {
      ok: true,
      action: act,
      catalogId: item.id,
      item: publicItem(item),
      room: result.room,
      removed: placement.decorId,
    };
  }

  return {
    CURRENCY,
    CATALOG,
    ACTIONS,
    catalog,
    find,
    purchase,
    decorate,
    formatCash,
    roundCash,
  };
});
