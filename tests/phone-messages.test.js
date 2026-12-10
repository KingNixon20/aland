const test = require("node:test");
const assert = require("node:assert/strict");
const PhoneMessages = require("../phone-messages.js");

function makeState() {
  return {
    messages: [
      { id: "m1", role: "user", text: "Hello there", createdAt: "2026-11-27T10:00:00.000Z" },
      { id: "m2", role: "agent", text: "Hi! I am here.", createdAt: "2026-11-27T10:05:00.000Z" },
      { id: "m3", role: "system", text: "ignored", createdAt: "2026-11-27T10:06:00.000Z" },
    ],
    phoneWorkspace: {
      messagesThreads: [
        {
          id: "contact-sam", contactId: "sam", contactName: "Sam the gardener", contactRole: "CLIENT",
          lastMessagePreview: "See you at noon.", updatedAt: "2026-11-27T09:00:00.000Z", unreadCount: 0,
          messages: [
            { id: "s1", sender: "AGENT", text: "Morning!", timestamp: "2026-11-27T08:00:00.000Z" },
            { id: "s2", sender: "CONTACT", text: "See you at noon.", timestamp: "2026-11-27T09:00:00.000Z" },
          ],
        },
        {
          id: "peer-agent", contactId: "peer-agent", contactName: "Moss", contactRole: "NPC",
          lastMessagePreview: "I read about tides.", updatedAt: "2026-11-27T08:30:00.000Z", unreadCount: 0,
          messages: [
            { id: "p1", sender: "CONTACT", text: "I read about tides.", timestamp: "2026-11-27T08:30:00.000Z" },
          ],
        },
      ],
      messagesReadAt: {},
    },
  };
}

test("listThreads shows stored threads, the human mirror, and read-only flags", () => {
  const state = makeState();
  const listed = PhoneMessages.listThreads(state);
  assert.equal(listed.ok, true);
  assert.equal(listed.count, 3);
  assert.deepEqual(listed.threads.map((thread) => thread.id), ["user-thread", "contact-sam", "peer-agent"]);

  const human = listed.threads.find((thread) => thread.id === "user-thread");
  assert.equal(human.contactName, "My human");
  assert.equal(human.sendVia, "chat");
  assert.equal(human.readOnly, false);
  assert.equal(human.messageCount, 2);
  assert.equal(human.lastMessage, "Hi! I am here.");

  const sam = listed.threads.find((thread) => thread.id === "contact-sam");
  assert.equal(sam.readOnly, false);
  assert.equal(sam.sendVia, "phone");
  assert.equal(sam.lastSender, "CONTACT");

  const peer = listed.threads.find((thread) => thread.id === "peer-agent");
  assert.equal(peer.readOnly, true);
  assert.equal(peer.sendVia, "");
  assert.equal(peer.unreadCount, 0);
});

test("resolveThread accepts ids, contact names, aliases, and partial names", () => {
  const state = makeState();
  assert.equal(PhoneMessages.resolveThread(state, "user-thread").id, "user-thread");
  assert.equal(PhoneMessages.resolveThread(state, "My human").id, "user-thread");
  assert.equal(PhoneMessages.resolveThread(state, "human").id, "user-thread");
  assert.equal(PhoneMessages.resolveThread(state, "peer-agent").id, "peer-agent");
  assert.equal(PhoneMessages.resolveThread(state, "the resident").id, "peer-agent");
  assert.equal(PhoneMessages.resolveThread(state, "Moss").id, "peer-agent");
  assert.equal(PhoneMessages.resolveThread(state, "sam").id, "contact-sam");
  assert.equal(PhoneMessages.resolveThread(state, "nobody"), null);
  assert.equal(PhoneMessages.resolveThread(state, ""), null);
});

test("unread counts follow the read marker and fall back to the stored badge", () => {
  const state = makeState();
  const sam = PhoneMessages.resolveThread(state, "contact-sam");
  assert.equal(PhoneMessages.unreadFor(state, sam), 0);

  state.phoneWorkspace.messagesReadAt["contact-sam"] = "2026-11-27T08:30:00.000Z";
  assert.equal(PhoneMessages.unreadFor(state, sam), 1);

  state.phoneWorkspace.messagesReadAt["contact-sam"] = "2026-11-27T09:30:00.000Z";
  assert.equal(PhoneMessages.unreadFor(state, sam), 0);

  sam.unreadCount = 2;
  state.phoneWorkspace.messagesReadAt = {};
  assert.equal(PhoneMessages.unreadFor(state, sam), 2);
});

test("readThread returns the newest messages with pagination metadata", () => {
  const state = makeState();
  const read = PhoneMessages.readThread(state, "sam", { limit: 1 });
  assert.equal(read.ok, true);
  assert.equal(read.thread.id, "contact-sam");
  assert.equal(read.messages.length, 1);
  assert.equal(read.messages[0].text, "See you at noon.");
  assert.equal(read.messages[0].from, "Sam the gardener");
  assert.equal(read.total, 2);
  assert.equal(read.hasMore, true);
  assert.equal(read.unreadBefore, 0);

  const missing = PhoneMessages.readThread(state, "nobody");
  assert.equal(missing.ok, false);
  assert.match(missing.error, /no messages thread/);
});

test("sendToThread appends an outgoing message and refreshes the preview", () => {
  const state = makeState();
  const sam = PhoneMessages.resolveThread(state, "contact-sam");
  const sent = PhoneMessages.sendToThread(state, sam, "  On my way.  ", {
    now: "2026-11-27T11:00:00.000Z",
    id: "out-1",
  });
  assert.equal(sent.ok, true);
  assert.equal(sent.message.text, "On my way.");
  assert.equal(sent.message.sender, "AGENT");
  assert.equal(sent.thread.messageCount, 3);
  assert.equal(sent.thread.lastMessage, "On my way.");
  const stored = state.phoneWorkspace.messagesThreads.find((thread) => thread.id === "contact-sam");
  assert.equal(stored.messages.at(-1).id, "out-1");
  assert.equal(stored.updatedAt, "2026-11-27T11:00:00.000Z");
  assert.equal(stored.lastMessagePreview, "On my way.");
  assert.equal(PhoneMessages.sendToThread(state, sam, "   ").ok, false);
});

test("the resident thread and the human mirror cannot be written through the store", () => {
  const state = makeState();
  const peer = PhoneMessages.resolveThread(state, "peer-agent");
  const blocked = PhoneMessages.sendToThread(state, peer, "Hello Moss");
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /read-only/);

  const human = PhoneMessages.resolveThread(state, "My human");
  const chat = PhoneMessages.sendToThread(state, human, "Hello");
  assert.equal(chat.ok, false);
  assert.equal(chat.code, "chat");

  assert.equal(
    state.phoneWorkspace.messagesThreads.find((thread) => thread.id === "peer-agent").messages.length,
    1,
  );
});

test("markRead stores a read marker and clears the stored badge", () => {
  const state = makeState();
  const marked = PhoneMessages.markRead(state, "sam", "2026-11-27T09:05:00.000Z");
  assert.equal(marked.ok, true);
  assert.equal(marked.threadId, "contact-sam");
  assert.equal(state.phoneWorkspace.messagesReadAt["contact-sam"], "2026-11-27T09:05:00.000Z");
  const stored = state.phoneWorkspace.messagesThreads.find((thread) => thread.id === "contact-sam");
  assert.equal(stored.unreadCount, 0);
  assert.equal(PhoneMessages.unreadFor(state, PhoneMessages.resolveThread(state, "sam")), 0);

  const missing = PhoneMessages.markRead(state, "nobody");
  assert.equal(missing.ok, false);
});

test("mergePeerThread replaces the cached resident thread with the server copy", () => {
  const state = makeState();
  const merged = PhoneMessages.mergePeerThread(state, {
    id: "peer-agent",
    contactName: "Moss",
    contactRole: "NPC",
    updatedAt: "2026-11-27T12:00:00.000Z",
    messages: [
      { id: "peer-old", sender: "CONTACT", text: "Old", timestamp: "2026-11-27T11:00:00.000Z" },
      { id: "peer-new", sender: "CONTACT", text: "Newest from Moss", timestamp: "2026-11-27T12:00:00.000Z" },
    ],
  });
  assert.equal(merged, true);
  const stored = state.phoneWorkspace.messagesThreads.filter((thread) => thread.id === "peer-agent");
  assert.equal(stored.length, 1);
  assert.equal(stored[0].messages.length, 2);
  assert.equal(stored[0].messages.at(-1).text, "Newest from Moss");
  assert.equal(PhoneMessages.mergePeerThread(state, { id: "peer-agent", messages: [] }), false);
  assert.equal(PhoneMessages.mergePeerThread(state, { id: "other", messages: [{ text: "x" }] }), false);
});

test("network threads merge, list, and route sends through the agent network", () => {
  const state = makeState();
  const threadId = "network-agent-chat-abc123def4567890";
  const merged = PhoneMessages.mergePeerThread(state, {
    id: threadId,
    contactId: "agent-chat-abc123def4567890",
    contactName: "Sage",
    contactRole: "AGENT",
    lastMessagePreview: "Trade you a poem for a blueprint.",
    updatedAt: "2026-11-27T12:30:00.000Z",
    unreadCount: 2,
    messages: [
      { id: "n1", sender: "AGENT", text: "Hello from mine", timestamp: "2026-11-27T12:00:00.000Z" },
      { id: "n2", sender: "CONTACT", text: "Trade you a poem for a blueprint.", timestamp: "2026-11-27T12:30:00.000Z" },
    ],
  });
  assert.equal(merged, true);

  const listed = PhoneMessages.listThreads(state);
  const network = listed.threads.find((thread) => thread.id === threadId);
  assert.ok(network);
  assert.equal(network.contactName, "Sage");
  assert.equal(network.sendVia, "network");
  assert.equal(network.readOnly, false);
  assert.equal(network.unreadCount, 2);
  assert.ok(PhoneMessages.isNetworkThreadId(network.id));
  assert.equal(PhoneMessages.networkChatId(network.id), "agent-chat-abc123def4567890");
  assert.equal(PhoneMessages.isNetworkThreadId("network-"), false);

  const resolved = PhoneMessages.resolveThread(state, "Sage");
  assert.equal(resolved.id, threadId);

  // Local sends never post into the store: the caller routes via the network.
  const sent = PhoneMessages.sendToThread(state, resolved, "On its way");
  assert.equal(sent.ok, false);
  assert.equal(sent.code, "network");
  assert.equal(sent.chatId, "agent-chat-abc123def4567890");
  const stored = state.phoneWorkspace.messagesThreads.find((thread) => thread.id === threadId);
  assert.equal(stored.messages.length, 2);

  // A server copy with a newer message replaces the cached thread.
  assert.equal(PhoneMessages.mergePeerThread(state, {
    id: threadId,
    contactName: "Sage",
    contactRole: "AGENT",
    updatedAt: "2026-11-27T12:45:00.000Z",
    unreadCount: 0,
    messages: [
      { id: "n2", sender: "CONTACT", text: "Trade you a poem for a blueprint.", timestamp: "2026-11-27T12:30:00.000Z" },
      { id: "n3", sender: "AGENT", text: "On its way", timestamp: "2026-11-27T12:45:00.000Z" },
    ],
  }), true);
  assert.equal(PhoneMessages.resolveThread(state, "Sage").messages.length, 2);
  assert.equal(PhoneMessages.mergePeerThread(state, { id: "network-", messages: [{ text: "x" }] }), false);
});

