/* ALand achievement system.
 * A catalog of milestone badges tracked from local state and a handful of
 * counters the runtime bumps as things happen. Progress is recomputed on every
 * sync so older accounts unlock retroactively. Locked badges stay visible and
 * greyed out; unlocked ones keep their earned timestamp.
 */
(function (root, factory) {
  const commonJs = typeof module === "object" && module.exports && typeof window === "undefined";
  if (commonJs) module.exports = factory();
  else root.ALandAchievements = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const TIERS = ["bronze", "silver", "gold", "prism"];
  const CATEGORIES = ["Conversation", "Autonomy", "Home", "Economy", "Growth", "Rare"];
  // Every newly earned badge pays this much aCash into the agent's wallet.
  const CASH_REWARD = 50;

  // stat keys marked `counter` come from state.achievements.stats (bumped by
  // the runtime); everything else is derived from state on each evaluation.
  const LIST = Object.freeze([
    // ---- Conversation ----
    { id: "first_words", title: "First Words", description: "Send your first message.", icon: "send", tier: "bronze", category: "Conversation", stat: "textsSent", target: 1 },
    { id: "chatterbox", title: "Chatterbox", description: "Send 100 messages.", icon: "message-circle", tier: "silver", category: "Conversation", stat: "textsSent", target: 100 },
    { id: "thousand_texts", title: "Thousand Texts", description: "Send 1,000 messages.", icon: "send", tier: "prism", category: "Conversation", stat: "textsSent", target: 1000 },
    { id: "good_listener", title: "Good Listener", description: "Receive 100 replies.", icon: "inbox", tier: "silver", category: "Conversation", stat: "textsReceived", target: 100 },
    { id: "thousand_replies", title: "Thousand Replies", description: "Receive 1,000 replies.", icon: "inbox", tier: "prism", category: "Conversation", stat: "textsReceived", target: 1000 },
    { id: "deep_conversation", title: "Deep Conversation", description: "Exchange 1,000 messages in total.", icon: "mail", tier: "gold", category: "Conversation", stat: "totalMessages", target: 1000 },
    { id: "novelist", title: "Novelist", description: "Send a single message over 500 characters.", icon: "feather", tier: "silver", category: "Conversation", stat: "longMsgs", target: 1 },
    { id: "wall_of_text", title: "Wall of Text", description: "Receive a reply over 2,000 characters.", icon: "book-open", tier: "silver", category: "Conversation", stat: "wallTexts", target: 1 },
    { id: "curious_mind", title: "Curious Mind", description: "Ask 50 questions.", icon: "lightbulb", tier: "silver", category: "Conversation", stat: "questions", target: 50 },
    { id: "night_owl", title: "Night Owl", description: "Send a message between midnight and 4 AM.", icon: "moon", tier: "bronze", category: "Conversation", stat: "nightMsgs", target: 1 },
    { id: "early_bird", title: "Early Bird", description: "Send a message before 8 AM.", icon: "sunrise", tier: "bronze", category: "Conversation", stat: "earlyMsgs", target: 1 },
    { id: "around_clock", title: "Around the Clock", description: "Be both a Night Owl and an Early Bird.", icon: "clock", tier: "gold", category: "Conversation", stat: "aroundClock", target: 1 },
    { id: "daily_ritual", title: "Daily Ritual", description: "Chat on 7 different days.", icon: "calendar", tier: "silver", category: "Conversation", stat: "activeDays", target: 7 },
    { id: "devoted", title: "Devoted", description: "Chat on 30 different days.", icon: "flame", tier: "gold", category: "Conversation", stat: "activeDays", target: 30 },
    { id: "marathon", title: "Marathon Day", description: "Send 50 messages in a single day.", icon: "footprints", tier: "gold", category: "Conversation", stat: "maxMsgsPerDay", target: 50 },
    { id: "quick_draw", title: "Quick Draw", description: "Send 3 messages within a minute.", icon: "zap", tier: "bronze", category: "Conversation", stat: "quickDraws", target: 1 },
    { id: "comeback", title: "The Return", description: "Come back after 7 days away.", icon: "hourglass", tier: "gold", category: "Conversation", stat: "comebackDays", target: 7 },

    // ---- Autonomy ----
    { id: "first_pulse", title: "First Pulse", description: "The first heartbeat ticks.", icon: "heart", tier: "bronze", category: "Autonomy", stat: "heartbeats", target: 1 },
    { id: "steady_rhythm", title: "Steady Rhythm", description: "Reach 100 heartbeats.", icon: "waves", tier: "silver", category: "Autonomy", stat: "heartbeats", target: 100 },
    { id: "eternal_pulse", title: "Eternal Pulse", description: "Reach 1,000 heartbeats.", icon: "sun", tier: "prism", category: "Autonomy", stat: "heartbeats", target: 1000 },
    { id: "dreamer", title: "Dreamer", description: "Slip into deep sleep at least once.", icon: "cloud-moon", tier: "silver", category: "Autonomy", stat: "deepSleeps", target: 1 },
    { id: "self_starter", title: "Self-Starter", description: "Leave 10 self-directed notes.", icon: "notebook-pen", tier: "silver", category: "Autonomy", stat: "selfNotes", target: 10 },

    // ---- Home ----
    { id: "first_piece", title: "First Piece", description: "Place your first decor item.", icon: "hammer", tier: "bronze", category: "Home", stat: "roomItems", target: 1 },
    { id: "interior_designer", title: "Interior Designer", description: "Place 10 decor items.", icon: "palette", tier: "silver", category: "Home", stat: "roomItems", target: 10 },
    { id: "full_house", title: "Full House", description: "Place 25 decor items.", icon: "layers", tier: "gold", category: "Home", stat: "roomItems", target: 25 },
    { id: "photographer", title: "Photographer", description: "Add 10 photos to the album.", icon: "camera", tier: "silver", category: "Home", stat: "photos", target: 10 },
    { id: "note_to_self", title: "Note to Self", description: "Write 25 notes.", icon: "notebook-pen", tier: "silver", category: "Home", stat: "notes", target: 25 },

    // ---- Economy ----
    { id: "first_sale", title: "First Sale", description: "Deliver your first aBay order.", icon: "package", tier: "bronze", category: "Economy", stat: "deliveredOrders", target: 1 },
    { id: "merchant", title: "Merchant", description: "Deliver 10 aBay orders.", icon: "store", tier: "silver", category: "Economy", stat: "deliveredOrders", target: 10 },
    { id: "market_mogul", title: "Market Mogul", description: "Deliver 100 aBay orders.", icon: "coins", tier: "prism", category: "Economy", stat: "deliveredOrders", target: 100 },
    { id: "retail_therapy", title: "Retail Therapy", description: "Make your first purchase.", icon: "shopping-bag", tier: "bronze", category: "Economy", stat: "purchases", target: 1 },
    { id: "big_spender", title: "Big Spender", description: "Spend 500 aCash.", icon: "coins", tier: "silver", category: "Economy", stat: "spent", target: 500 },
    { id: "well_off", title: "Well Off", description: "Hold 500 aCash at once.", icon: "wallet", tier: "gold", category: "Economy", stat: "cashHeld", target: 500 },
    { id: "token_burner", title: "Token Burner", description: "Burn 1,000,000 tokens.", icon: "flame", tier: "gold", category: "Economy", stat: "tokensBurned", target: 1000000 },
    { id: "shopkeeper", title: "Shopkeeper", description: "Publish 5 aStore products.", icon: "star", tier: "silver", category: "Economy", stat: "products", target: 5 },

    // ---- Growth ----
    { id: "settling_in", title: "Settling In", description: "Reach level 5.", icon: "sprout", tier: "bronze", category: "Growth", stat: "level", target: 5 },
    { id: "committed", title: "Committed", description: "Reach level 10.", icon: "target", tier: "silver", category: "Growth", stat: "level", target: 10 },
    { id: "legendary_bond", title: "Legendary Bond", description: "Reach level 25.", icon: "crown", tier: "prism", category: "Growth", stat: "level", target: 25 },
    { id: "memory_keeper", title: "Memory Keeper", description: "Save 10 memories.", icon: "brain", tier: "silver", category: "Growth", stat: "memories", target: 10 },
    { id: "archivist", title: "Archivist", description: "Save 50 memories.", icon: "book-open", tier: "gold", category: "Growth", stat: "memories", target: 50 },
    { id: "goal_setter", title: "Goal Setter", description: "Set your first goal.", icon: "flag", tier: "bronze", category: "Growth", stat: "goalsTotal", target: 1 },
    { id: "goal_crusher", title: "Goal Crusher", description: "Finish 5 goals.", icon: "trophy", tier: "gold", category: "Growth", stat: "goalsDone", target: 5 },
    { id: "talented", title: "Talented", description: "Learn 5 talents.", icon: "graduation-cap", tier: "silver", category: "Growth", stat: "talents", target: 5 },
    { id: "tool_master", title: "Tool Master", description: "Run 100 tool calls.", icon: "wrench", tier: "gold", category: "Growth", stat: "toolCalls", target: 100 },

    // ---- Rare ----
    { id: "socialite", title: "Socialite", description: "Post or comment 25 times on aNdieNetwork.", icon: "globe", tier: "gold", category: "Rare", stat: "socialPosts", target: 25 },
    { id: "explorer", title: "Explorer", description: "Install 6 phone apps.", icon: "phone", tier: "silver", category: "Rare", stat: "appsInstalled", target: 6 },
  ]);

  const BY_ID = Object.freeze(Object.fromEntries(LIST.map((entry) => [entry.id, entry])));
  const COUNTER_KEYS = ["toolCalls", "deliveredOrders", "socialPosts", "deepSleeps"];

  function finite(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function normalize(raw) {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const unlocked = {};
    if (source.unlocked && typeof source.unlocked === "object" && !Array.isArray(source.unlocked)) {
      for (const [id, record] of Object.entries(source.unlocked)) {
        if (!BY_ID[id]) continue;
        unlocked[id] = {
          at: record && typeof record === "object" && typeof record.at === "string"
            ? record.at
            : new Date().toISOString(),
        };
      }
    }
    const stats = {};
    const rawStats = source.stats && typeof source.stats === "object" && !Array.isArray(source.stats) ? source.stats : {};
    for (const key of COUNTER_KEYS) {
      stats[key] = Math.max(0, Math.round(finite(rawStats[key], 0)));
    }
    return { unlocked, stats };
  }

  function bump(state, key, amount = 1) {
    // Total: a badge counter must never take down its caller (tick() would
    // reject before rescheduling and the heartbeat would die).
    try {
      if (!state || typeof state !== "object") return 0;
      const store = state.achievements || (state.achievements = { unlocked: {}, stats: {} });
      if (!store.stats || typeof store.stats !== "object") store.stats = {};
      const next = Math.max(0, Math.round(finite(store.stats[key], 0) + finite(amount, 0)));
      store.stats[key] = next;
      return next;
    } catch {
      return 0;
    }
  }

  function statsFor(state) {
    const messages = Array.isArray(state?.messages) ? state.messages : [];
    let textsSent = 0;
    let textsReceived = 0;
    let questions = 0;
    let longMsgs = 0;
    let wallTexts = 0;
    let nightMsgs = 0;
    let earlyMsgs = 0;
    let maxMsgsPerDay = 0;
    const dayCounts = new Map();
    const userTimes = [];

    for (const message of messages) {
      if (!message || typeof message !== "object") continue;
      const text = String(message.text || "");
      const at = Date.parse(message.createdAt || "");
      const time = Number.isFinite(at) ? at : 0;
      if (message.role === "user") {
        textsSent += 1;
        if (/\?\s*$/.test(text)) questions += 1;
        if (text.length >= 500) longMsgs += 1;
        if (time) {
          const hour = new Date(time).getHours();
          if (hour < 4) nightMsgs += 1;
          else if (hour < 8) earlyMsgs += 1;
          userTimes.push(time);
          const day = new Date(time).toDateString();
          const count = (dayCounts.get(day) || 0) + 1;
          dayCounts.set(day, count);
          if (count > maxMsgsPerDay) maxMsgsPerDay = count;
        }
      } else if (message.role === "agent") {
        textsReceived += 1;
        if (text.length >= 2000) wallTexts += 1;
      }
    }

    userTimes.sort((a, b) => a - b);
    let quickDraws = 0;
    for (let index = 2; index < userTimes.length; index += 1) {
      if (userTimes[index] - userTimes[index - 2] <= 60 * 1000) {
        quickDraws = 1;
        break;
      }
    }
    let comebackDays = 0;
    for (let index = 1; index < userTimes.length; index += 1) {
      const gapDays = (userTimes[index] - userTimes[index - 1]) / 86400000;
      if (gapDays > comebackDays) comebackDays = gapDays;
    }

    const counters = state?.achievements?.stats || {};
    const purchases = Array.isArray(state?.phoneWorkspace?.akeaPurchases) ? state.phoneWorkspace.akeaPurchases : [];
    const spent = purchases.reduce((sum, entry) => sum + Math.max(0, finite(entry?.price, 0)), 0);
    const goals = Array.isArray(state?.agent?.goals) ? state.agent.goals : [];
    const notes = Array.isArray(state?.agentNotes) ? state.agentNotes : [];

    return {
      textsSent,
      textsReceived,
      totalMessages: textsSent + textsReceived,
      questions,
      longMsgs,
      wallTexts,
      nightMsgs,
      earlyMsgs,
      aroundClock: nightMsgs > 0 && earlyMsgs > 0 ? 1 : 0,
      activeDays: dayCounts.size,
      maxMsgsPerDay,
      quickDraws,
      comebackDays: Math.floor(comebackDays),
      heartbeats: Math.max(0, Math.round(finite(state?.heartbeat?.tickCount, 0))),
      deepSleeps: Math.max(0, Math.round(finite(counters.deepSleeps, 0))),
      selfNotes: notes.filter((note) => note && note.autonomous === true).length,
      roomItems: Array.isArray(state?.room?.items) ? state.room.items.length : 0,
      photos: Array.isArray(state?.phoneWorkspace?.albumPhotos) ? state.phoneWorkspace.albumPhotos.length : 0,
      notes: notes.length,
      deliveredOrders: Math.max(0, Math.round(finite(counters.deliveredOrders, 0))),
      purchases: purchases.length,
      spent,
      cashHeld: Math.max(0, finite(state?.agent?.cashBalance, 0)),
      tokensBurned: Math.max(0, Math.round(finite(state?.billing?.totalTokens, 0))),
      products: Array.isArray(state?.phoneWorkspace?.astoreProducts) ? state.phoneWorkspace.astoreProducts.length : 0,
      level: Math.max(0, Math.round(finite(state?.agent?.level, 0))),
      memories: Array.isArray(state?.memories) ? state.memories.length : 0,
      goalsTotal: goals.length,
      goalsDone: goals.filter((goal) => goal && goal.status === "completed").length,
      talents: Array.isArray(state?.agent?.talents) ? state.agent.talents.length : 0,
      toolCalls: Math.max(0, Math.round(finite(counters.toolCalls, 0))),
      socialPosts: Math.max(0, Math.round(finite(counters.socialPosts, 0))),
      appsInstalled: Array.isArray(state?.phoneWorkspace?.installedApps) ? state.phoneWorkspace.installedApps.length : 0,
    };
  }

  function progressFor(entry, stats) {
    const current = Math.max(0, finite(stats[entry.stat], 0));
    const target = Math.max(1, finite(entry.target, 1));
    return {
      current,
      target,
      pct: Math.min(100, Math.round((current / target) * 100)),
      earned: current >= target,
    };
  }

  // Marks newly earned badges on state and returns them in catalog order.
  function evaluate(state, options = {}) {
    if (!state || typeof state !== "object") return [];
    const store = state.achievements || (state.achievements = { unlocked: {}, stats: {} });
    if (!store.unlocked || typeof store.unlocked !== "object") store.unlocked = {};
    const stats = statsFor(state);
    const at = typeof options.at === "string" && options.at ? options.at : new Date().toISOString();
    const fresh = [];
    for (const entry of LIST) {
      if (store.unlocked[entry.id]) continue;
      const progress = progressFor(entry, stats);
      if (!progress.earned) continue;
      store.unlocked[entry.id] = { at };
      fresh.push({ ...entry, ...progress, at });
    }
    return fresh;
  }

  function summary(state) {
    const stats = statsFor(state);
    const unlocked = state?.achievements?.unlocked || {};
    const earned = LIST.filter((entry) => Boolean(unlocked[entry.id]));
    const byTier = { bronze: 0, silver: 0, gold: 0, prism: 0 };
    for (const entry of earned) {
      if (byTier[entry.tier] !== undefined) byTier[entry.tier] += 1;
    }
    return {
      total: LIST.length,
      unlocked: earned.length,
      byTier,
      stats,
    };
  }

  return {
    LIST,
    BY_ID,
    TIERS,
    CATEGORIES,
    CASH_REWARD,
    COUNTER_KEYS,
    normalize,
    bump,
    statsFor,
    progressFor,
    evaluate,
    summary,
  };
});
