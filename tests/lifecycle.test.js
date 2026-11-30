const test = require("node:test");
const assert = require("node:assert/strict");
const lifecycle = require("../lifecycle.js");

test("legacy statuses migrate into the three-state lifecycle", () => {
  assert.equal(lifecycle.normalizeState("DEEP_REST"), "ASLEEP");
  assert.equal(lifecycle.normalizeState("WORKING"), "AWAKE");
  assert.equal(lifecycle.normalizeState("DREAMING"), "DEEP_SLEEP");
  assert.equal(lifecycle.normalizeState("AWAKE"), "AWAKE");
  assert.equal(lifecycle.normalizeState("ASLEEP"), "ASLEEP");
  assert.equal(lifecycle.normalizeState("DEEP_SLEEP"), "DEEP_SLEEP");
  assert.equal(lifecycle.normalizeState("nonsense"), "ASLEEP");
  assert.equal(lifecycle.stateMeta("DREAMING").mood, "DREAM_TINT");
});

test("cadence is state-specific and configurable within bounds", () => {
  assert.equal(lifecycle.cadenceMs("AWAKE"), 45000);
  assert.equal(lifecycle.cadenceMs("ASLEEP"), 180000);
  assert.equal(lifecycle.cadenceMs("DEEP_SLEEP"), 300000);
  assert.equal(lifecycle.cadenceMs("AWAKE", { AWAKE: 30 }), 30000);
  assert.equal(lifecycle.cadenceMs("ASLEEP", { ASLEEP: 99999 }), 3600000);
  assert.equal(lifecycle.cadenceMs("AWAKE", { AWAKE: 1 }), 15000);
  assert.deepEqual(lifecycle.normalizeIntervals(null), { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 300 });
});

test("permissions bound the tool loop per state", () => {
  const awake = lifecycle.permissionsFor("AWAKE");
  assert.equal(awake.canReply, true);
  assert.equal(awake.canUseRoom, true);
  assert.equal(awake.canUseWeb, true);
  assert.equal(awake.maxToolCalls, 3);
  assert.ok(lifecycle.canUseTool("AWAKE", "move_decor_item"));
  assert.equal(lifecycle.canUseTool("AWAKE", "place_decor_item"), false);
  assert.ok(lifecycle.canUseTool("AWAKE", "browse_akea"));
  assert.ok(lifecycle.canUseTool("AWAKE", "buy_akea_item"));
  assert.ok(lifecycle.canUseTool("AWAKE", "decorate_room"));
  assert.ok(lifecycle.canUseTool("AWAKE", "fetch_web_page"));
  assert.ok(lifecycle.canUseTool("AWAKE", "schedule_followup_turn"));
  assert.ok(lifecycle.canUseTool("AWAKE", "set_phone_wallpaper"));
  assert.ok(lifecycle.canUseTool("AWAKE", "astore_install_app"));
  assert.ok(lifecycle.canUseTool("AWAKE", "chess_get_board"));
  assert.ok(lifecycle.canUseTool("AWAKE", "chess_make_move"));
  assert.ok(lifecycle.canUseTool("AWAKE", "reddit_browse"));
  assert.ok(lifecycle.canUseTool("AWAKE", "reddit_submit_post"));
  assert.ok(lifecycle.canUseTool("AWAKE", "bounties_list"));
  assert.ok(lifecycle.canUseTool("AWAKE", "bounty_accept"));
  assert.ok(lifecycle.canUseTool("AWAKE", "messages_list_threads"));
  assert.ok(lifecycle.canUseTool("AWAKE", "messages_read_thread"));
  assert.ok(lifecycle.canUseTool("AWAKE", "messages_send"));
  assert.ok(lifecycle.canUseTool("AWAKE", "messages_mark_read"));
  assert.ok(lifecycle.canUseTool("AWAKE", "list_code_files"));
  assert.ok(lifecycle.canUseTool("AWAKE", "read_code_file"));
  assert.ok(lifecycle.canUseTool("AWAKE", "write_code_file"));
  assert.ok(lifecycle.canUseTool("AWAKE", "read_agent_notes"));
  assert.ok(lifecycle.canUseTool("AWAKE", "write_agent_note"));

  const asleep = lifecycle.permissionsFor("ASLEEP");
  assert.equal(asleep.canReply, false);
  assert.equal(asleep.canUseRoom, false);
  assert.equal(asleep.maxToolCalls, 1);
  assert.ok(lifecycle.canUseTool("ASLEEP", "log_activity"));
  assert.equal(lifecycle.canUseTool("ASLEEP", "write_code_file"), false);
  assert.ok(lifecycle.canUseTool("ASLEEP", "remember"));
  assert.equal(lifecycle.canUseTool("ASLEEP", "place_decor_item"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "buy_akea_item"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "paint_room_walls"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "set_floor_texture"), false);
  assert.ok(lifecycle.canUseTool("AWAKE", "paint_room_walls"));
  assert.ok(lifecycle.canUseTool("AWAKE", "set_floor_texture"));
  assert.ok(lifecycle.canUseTool("AWAKE", "remove_all_decor_items"));
  assert.ok(lifecycle.canUseTool("AWAKE", "list_room_items"));
  assert.ok(lifecycle.canUseTool("AWAKE", "add_calendar_event"));
  assert.ok(lifecycle.canUseTool("AWAKE", "remove_calendar_event"));
  assert.equal(lifecycle.canUseTool("ASLEEP", "send_message"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "schedule_followup_turn"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "set_phone_wallpaper"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "astore_install_app"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "chess_get_board"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "chess_make_move"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "reddit_browse"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "reddit_chats"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "bounties_list"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "bounty_accept"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "messages_list_threads"), false);
  assert.equal(lifecycle.canUseTool("ASLEEP", "messages_send"), false);
  assert.ok(lifecycle.canUseTool("ASLEEP", "list_calendar_events"));
  assert.equal(lifecycle.canUseTool("ASLEEP", "add_calendar_event"), false);

  const deep = lifecycle.permissionsFor("DEEP_SLEEP");
  assert.equal(deep.canWriteLiveState, true);
  assert.ok(lifecycle.canUseTool("DEEP_SLEEP", "write_live_state"));
  assert.equal(lifecycle.canUseTool("DEEP_SLEEP", "send_message"), false);
  assert.equal(lifecycle.canUseTool("DEEP_SLEEP", "set_room_lighting"), false);
});

test("email context names the tools and reports mailbox auth failures", () => {
  const configured = lifecycle.buildTickContext({
    state: "AWAKE",
    emailConfigured: true,
    emailError: "IMAP connection failed: [AUTHENTICATIONFAILED] LOGIN Invalid credentials",
  });
  assert.match(configured.system, /aemail_send_email/);
  assert.match(configured.system, /never claim email tools are missing/i);
  assert.match(configured.user, /MAILBOX ERROR/);
  assert.match(configured.user, /AUTHENTICATIONFAILED/);
  assert.equal(configured.emailError.includes("AUTHENTICATIONFAILED"), true);

  const disconnected = lifecycle.buildTickContext({ state: "AWAKE", emailConfigured: false });
  assert.match(disconnected.user, /aemail_\* tools exist/);
  assert.match(disconnected.user, /Me → aEmail/);
});


test("normalizeHeartbeat repairs partial autonomy settings", () => {
  const hb = lifecycle.normalizeHeartbeat({ paused: true, intervalsSec: { AWAKE: 60 } });
  assert.equal(hb.paused, true);
  assert.equal(hb.intervalsSec.AWAKE, 60);
  assert.equal(hb.intervalsSec.ASLEEP, 180);
  assert.equal(hb.tickCount, 0);
});

test("tick context is lightweight and state aware", () => {
  const context = lifecycle.buildTickContext({
    state: "ASLEEP",
    now: "2026-11-26T21:15:00Z",
    agentName: "ALander",
    unread: [{ text: "I left you a shell" }],
    aLog: [{ summary: "Tidied the lamp" }],
    memories: [{ text: "The person likes quiet evenings.", importance: 4 }],
    room: { moodLighting: "REST_DIM", lampOn: false, items: [{}, {}] },
    goal: { title: "Keep the room calm" },
    cash: 20,
    liveState: "# live",
    providerConfigured: true,
    traits: "Personality traits chosen by your human: Curious, Warm.\nStay curious.",
  });
  assert.equal(context.state, "ASLEEP");
  assert.match(context.system, /ASLEEP/);
  assert.match(context.system, /Personality traits chosen by your human: Curious, Warm/);
  assert.match(context.system, /Stay curious/);
  assert.match(context.user, /UNREAD VISIT NOTES \(1\)/);
  assert.match(context.user, /I left you a shell/);
  assert.match(context.user, /Tidied the lamp/);
  assert.match(context.user, /quiet evenings/);
  assert.match(context.user, /lamp off/);
  assert.match(context.user, /CASH: 20 aCash/);
  assert.match(context.user, /LIVE FILE/);
  assert.doesNotMatch(context.system, /place_decor_item/);
  assert.equal(context.permissions.canReply, false);
  const awake = lifecycle.buildTickContext({ state: "AWAKE", room: { moodLighting: "AWAKE", items: [] } });
  assert.match(awake.system, /paint_room_walls/);
  assert.match(awake.system, /set_floor_texture/);
  assert.match(awake.system, /lightColor/);
});

test("heartbeat prompt is the compact status board", () => {
  const prompt = lifecycle.buildHeartbeatPrompt({
    state: "AWAKE",
    now: "2026-11-29T01:16:00Z",
    agent: {
      walletBalance: 11.37,
      lastProactiveAt: "2026-11-29T00:54:00Z",
      currentGoal: "Grow aBay shop revenue to 100 AL",
    },
    unread: [{ text: "pending note" }],
    messages: [
      { role: "user", text: "Time to redecorate...", createdAt: "2026-11-29T00:51:00Z" },
      { role: "agent", text: "Placed the pendant light and plant!", createdAt: "2026-11-29T00:58:00Z" },
      { role: "user", text: "Looks great, focus on your shop for a bit.", createdAt: "2026-11-29T01:10:00Z" },
      { role: "system", text: "not part of the conversation", createdAt: "2026-11-29T01:11:00Z" },
    ],
    emailUnread: [],
    abayOrders: [{ id: 102, name: "Geom Gradient Pack", paid: true }],
    relationships: [{ name: "User", role: "Partner/Creator", tone: "close, casual tone" }],
  });
  assert.match(prompt, /^\[HEARTBEAT TICK\]/);
  assert.match(prompt, /Time: .+ · .+/);
  assert.match(prompt, /State: AWAKE \| Wallet: 11\.37 AL \| Last proactive message: 22m ago/);
  assert.match(prompt, /\[INBOX & QUEUES\]/);
  assert.match(prompt, /- Unread chat messages: 1/);
  assert.match(prompt, /- Pending aBay orders: 1 \(Order #102 - "Geom Gradient Pack", paid\)/);
  assert.match(prompt, /- Unread emails: 0/);
  assert.match(prompt, /\[ACTIVE GOALS & RELATIONSHIPS\]/);
  assert.match(prompt, /- Goal: .*Grow aBay shop revenue to 100 AL/);
  assert.match(prompt, /- Relationship tree: User \(Partner\/Creator — close, casual tone\)/);
  assert.match(prompt, /\[RECENT USER CONVERSATION \(LAST 3\)\]/);
  assert.match(prompt, /1\. User \(.+\): "Time to redecorate\.\.\."/);
  assert.match(prompt, /2\. Agent \(.+\): "Placed the pendant light and plant!"/);
  assert.match(prompt, /3\. User \(.+\): "Looks great, focus on your shop for a bit\."/);
  assert.doesNotMatch(prompt, /not part of the conversation/);
  assert.match(prompt, /\[INSTRUCTIONS\]/);
  assert.match(prompt, /respond only with: HEARTBEAT_OK/);
});

test("heartbeat prompt reports no conversation and no orders cleanly", () => {
  const prompt = lifecycle.buildHeartbeatPrompt({ state: "ASLEEP", now: "2026-11-29T01:16:00Z" });
  assert.match(prompt, /State: ASLEEP \| Wallet: unknown \| Last proactive message: never/);
  assert.match(prompt, /- Pending aBay orders: 0/);
  assert.match(prompt, /\(no recent conversation\)/);
});

test("outreach budget caps unanswered agent messages at two", () => {
  assert.deepEqual(lifecycle.outreachBudget([{ role: "user" }]), { sent: 0, remaining: 2, limit: 2 });
  assert.deepEqual(lifecycle.outreachBudget([
    { role: "user" }, { role: "agent" }, { role: "agent" },
  ]), { sent: 2, remaining: 0, limit: 2 });
  assert.equal(lifecycle.outreachBudget([
    { role: "agent" }, { role: "agent" }, { role: "user" }, { role: "agent" },
  ]).remaining, 1);
  assert.equal(lifecycle.MAX_UNPROMPTED_MESSAGES, 2);
});

test("messaging idle detection offers optional outreach only when awake", () => {
  const now = "2026-11-27T12:00:00Z";
  const messages = [{ role: "user", createdAt: "2026-11-27T03:00:00Z" }];
  const idle = lifecycle.messagingStatus(messages, { now });
  assert.equal(idle.hasConversation, true);
  assert.equal(idle.idleHours, 9);
  assert.equal(idle.outreachDue, true);

  const fresh = lifecycle.messagingStatus([{ role: "agent", createdAt: "2026-11-27T11:00:00Z" }], { now });
  assert.equal(fresh.outreachDue, false);

  const cooling = lifecycle.messagingStatus(messages, { now, lastOutreachPromptAt: "2026-11-27T10:00:00Z" });
  assert.equal(cooling.outreachDue, false);

  const ready = lifecycle.messagingStatus(messages, { now, lastOutreachPromptAt: "2026-11-27T05:00:00Z" });
  assert.equal(ready.outreachDue, true);

  const none = lifecycle.messagingStatus([], { now });
  assert.equal(none.hasConversation, false);
  assert.equal(none.outreachDue, false);

  const awake = lifecycle.buildTickContext({ state: "AWAKE", now, messaging: idle });
  assert.equal(awake.outreachDue, true);
  assert.doesNotMatch(awake.system, /Optional outreach/);
  assert.doesNotMatch(awake.system, /TIME:|WALLET:/);
  assert.match(awake.user, /Optional outreach/);
  assert.match(awake.user, /you do not have to/i);
  assert.match(awake.user, /OUTREACH QUESTION/);
  assert.match(awake.user, /MESSAGING: last exchange/);

  const asleep = lifecycle.buildTickContext({ state: "ASLEEP", now, messaging: idle });
  assert.equal(asleep.outreachDue, false);
  assert.doesNotMatch(asleep.user, /Optional outreach/);
});

test("tick context keeps volatile state out of the system prompt", () => {
  const roomOne = { moodLighting: "DAYLIGHT_SOFT", lampOn: true, wallColor: "#222227", floorTexture: "POLISHED", floorColor: "#141417", lightColor: "#ffd29d", items: [] };
  const roomTwo = { ...roomOne, moodLighting: "EVENING_WARM", lampOn: false, items: [{ id: "lamp" }] };
  const first = lifecycle.buildTickContext({
    state: "AWAKE", now: "2026-11-27T08:00:00Z", cash: 10, room: roomOne,
    agentName: "Theo", memories: [], agentNotes: [], aLog: [],
  });
  const second = lifecycle.buildTickContext({
    state: "AWAKE", now: "2026-11-27T21:00:00Z", cash: 999, room: roomTwo,
    agentName: "Theo", memories: [], agentNotes: [], aLog: [],
  });
  assert.equal(first.system, second.system, "system prompt must stay byte-identical");
  assert.doesNotMatch(first.system, /TIME:|WALLET:|CASH:/);
  assert.notEqual(first.user, second.user);
  assert.match(first.user, /TIME:/);
  assert.match(second.user, /CASH: 999 aCash/);
});

test("consolidation dedupes, tags, ranks, and prunes noise", () => {
  const now = "2026-11-26T12:00:00Z";
  const old = "2026-10-01T12:00:00Z";
  const result = lifecycle.consolidateMemories([
    { text: "The person likes tea", at: "2026-11-20T12:00:00Z", tags: ["person"] },
    { text: "the person likes TEA", at: "2026-11-21T12:00:00Z", importance: 4 },
    { text: "Important: their birthday is in May", at: "2026-11-22T12:00:00Z" },
    { text: "ok", at: old },
    { text: "This is a long observation about how the room feels warm in the evening and the lamp is usually left on.", at: "2026-11-23T12:00:00Z" },
  ], { now });
  assert.equal(result.total, 3);
  assert.equal(result.merged, 1);
  assert.equal(result.pruned, 1);
  const tea = result.memories.find((memory) => /tea/i.test(memory.text));
  assert.equal(tea.importance, 4);
  assert.ok(tea.tags.includes("person"));
  const birthday = result.memories.find((memory) => /birthday/.test(memory.text));
  assert.ok(birthday.importance >= 3);
  assert.ok(Array.isArray(birthday.tags));
  assert.match(result.summary, /tea/i);
  assert.equal(result.memories.some((memory) => memory.text === "ok"), false);
});

test("consolidation caps the memory store by importance and recency", () => {
  const list = Array.from({ length: 20 }, (_, index) => ({
    text: `Memory number ${index} about a small ordinary detail`,
    at: new Date(Date.UTC(2026, 10, 1 + index)).toISOString(),
    importance: (index % 5) + 1,
  }));
  const result = lifecycle.consolidateMemories(list, { now: "2026-11-30T00:00:00Z", limit: 10 });
  assert.equal(result.total, 10);
  assert.equal(result.memories.length, 10);
  assert.equal(result.memories.some((memory) => memory.importance === 5), true);
});

test("memory signature stays stable until the memory set changes", () => {
  const memories = [
    { id: "m1", text: "The person likes quiet evenings.", at: "2026-11-20T12:00:00Z", updatedAt: "2026-11-21T12:00:00Z", importance: 4, tags: ["person", "evening"] },
    { id: "m2", text: "Their birthday is in May.", at: "2026-11-22T12:00:00Z", updatedAt: "2026-11-22T12:00:00Z", importance: 5, tags: ["birthday"] },
  ];
  const signature = lifecycle.memorySignature(memories);
  assert.equal(lifecycle.memorySignature(memories.map((memory) => ({ ...memory }))), signature);
  assert.equal(lifecycle.memorySignature([]), "0:0");
  assert.equal(lifecycle.shouldConsolidate(memories, signature), false);
  assert.equal(lifecycle.shouldConsolidate([], "0:0"), false);
  assert.equal(lifecycle.shouldConsolidate(memories, ""), true);

  assert.notEqual(lifecycle.memorySignature([
    memories[0],
    { ...memories[1], text: "Their birthday is in June." },
  ]), signature);
  assert.notEqual(lifecycle.memorySignature([...memories, { text: "A new detail.", at: "2026-11-23T12:00:00Z" }]), signature);

  const first = lifecycle.consolidateMemories(memories, { now: "2026-11-26T12:00:00Z" });
  const firstSignature = lifecycle.memorySignature(first.memories);
  const second = lifecycle.consolidateMemories(first.memories, { now: "2026-11-27T12:00:00Z" });
  assert.equal(lifecycle.memorySignature(second.memories), firstSignature);
});


test("live-state file stays compact and includes maintenance sections", () => {
  const text = lifecycle.buildLiveStateFile({
    state: "DEEP_SLEEP",
    now: "2026-11-26T12:00:00Z",
    agent: { name: "ALander", level: 2, xp: 20, xpToNextLevel: 150, currentGoal: { title: "Tend the room" } },
    room: { moodLighting: "DREAM_TINT", lampOn: true, items: [{ name: "Lounge chair", type: "CHAIR" }] },
    memories: [{ text: "The person likes tea", importance: 4 }],
    aLog: [{ summary: "Watered the plant" }],
    unread: [{ text: "See you tomorrow" }],
    consolidation: { merged: 2, pruned: 1, at: "2026-11-26T11:55:00Z" },
  });
  assert.match(text, /^# ALander - live state/);
  assert.match(text, /state: DEEP_SLEEP/);
  assert.match(text, /## Memory summary/);
  assert.match(text, /## Recent activity/);
  assert.match(text, /## Consolidation/);
  assert.match(text, /merged this pass: 2/);
  assert.ok(text.length <= 6000);
});
