const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function makeElement() {
  const children = new Map();
  const listeners = {};
  return {
    innerHTML: "",
    textContent: "",
    value: "",
    className: "",
    hidden: false,
    dataset: {},
    style: { setProperty() {}, removeProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {},
    getAttribute: () => null,
    removeAttribute() {},
    toggleAttribute() {},
    addEventListener(type, handler) { listeners[type] = handler; },
    listeners,
    removeEventListener() {},
    appendChild(node) { this._attached = this._attached || []; this._attached.push(node); },
    removeChild(node) { this._removed = this._removed || []; this._removed.push(node); },
    focus() {},
    blur() {},
    contains: () => false,
    closest: () => null,
    matches: () => false,
    remove() {},
    replaceChildren() {},
    querySelector(selector) {
      if (!children.has(selector)) children.set(selector, makeElement());
      return children.get(selector);
    },
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 640 }),
    click() { this.clicked = (this.clicked || 0) + 1; },
  };
}

function buildPhone(options = {}) {
  const root = makeElement();
  const listeners = { root: {}, window: {}, document: {} };
  root.addEventListener = (type, handler) => { listeners.root[type] = handler; };
  root.querySelector = (selector) => {
    if (selector === "#phone-os") return root;
    if (!root._children) root._children = new Map();
    if (!root._children.has(selector)) root._children.set(selector, makeElement());
    return root._children.get(selector);
  };
  const created = [];
  const document = {
    activeElement: null,
    body: makeElement(),
    querySelector: (selector) => (selector === "#phone-os" ? root : makeElement()),
    querySelectorAll: () => [],
    createElement(tag) {
      const node = makeElement();
      node.tagName = String(tag || "div").toUpperCase();
      created.push(node);
      return node;
    },
    contains: () => false,
    addEventListener(type, handler) { listeners.document[type] = handler; },
  };
  const state = {
    userId: "test",
    threadId: "default",
    agent: {
      name: "Theo",
      status: "AWAKE",
      level: 3,
      xp: 12,
      walletBalance: 40,
      cashBalance: 12,
      traits: ["curious"],
      talents: [],
      collections: [],
      systemPrompt: "You are Theo.",
      systemPromptSentAt: null,
      systemPromptSignature: "",
      goals: [
        {
          id: "goal-1",
          title: "Keep the room tidy",
          status: "active",
          kind: "ongoing",
          steps: [{ id: "s1", title: "Clear the desk", done: true }],
        },
      ],
    },
    heartbeat: { paused: false, intervalsSec: { AWAKE: 45, ASLEEP: 180, DEEP_SLEEP: 900 } },
    messages: [{ id: "m1", role: "user", text: "hello" }],
    aLog: [],
    traceLog: [],
    memories: [
      {
        id: "mem-1",
        topic: "taste",
        content: "Prefers warm light",
        importance: 3,
        tags: ["preference"],
        createdAt: "2024-01-02T00:00:00.000Z",
      },
    ],
    inbox: [],
    visitMessages: [],
    agentNotes: [
      { id: "n1", kind: "note", text: "Wrote a haiku", at: "2024-01-03T00:00:00.000Z" },
    ],
    room: { items: [] },
    phoneWorkspace: {
      notes: [{ title: "Buy tea", body: "Oolong", at: "2024-01-04T00:00:00.000Z" }],
      drafts: [],
      contacts: [],
      messagesThreads: [],
      calendarEvents: [],
      liveState: "",
      liveStateUpdatedAt: null,
      installedApps: [],
      akeaPurchases: [],
      akeaOwned: [],
      akeaPlacements: [],
      astoreProducts: [],
      wallpaper: { kind: "preset", preset: "sand", at: null },
      albumPhotos: [],
    },
    preferences: { widgetVisible: true, ambientSound: false, theme: "dark" },
    billing: {},
  };

  const calls = [];
  const downloads = [];
  const blobs = [];
  const toasts = [];
  const objectUrls = [];
  let fetchedBackup = options.backupPayload || null;

  class FakeBlob {
    constructor(parts, opts = {}) {
      this.parts = parts || [];
      this.type = opts.type || "";
      this.size = this.parts.reduce((n, part) => {
        if (part instanceof Uint8Array) return n + part.length;
        if (part instanceof ArrayBuffer) return n + part.byteLength;
        return n + String(part).length;
      }, 0);
      blobs.push(this);
      if (this.type !== "application/zip") {
        downloads.push(this.parts.map((part) => {
          if (part instanceof Uint8Array) return new TextDecoder().decode(part);
          return String(part);
        }).join(""));
      } else {
        downloads.push(`[zip ${this.size} bytes]`);
      }
    }
    async arrayBuffer() {
      const chunks = this.parts.map((part) => {
        if (part instanceof Uint8Array) return part;
        if (part instanceof ArrayBuffer) return new Uint8Array(part);
        if (part instanceof FakeBlob) return part;
        return new TextEncoder().encode(String(part));
      });
      let total = 0;
      const resolved = [];
      for (const chunk of chunks) {
        if (chunk instanceof FakeBlob) {
          const nested = new Uint8Array(await chunk.arrayBuffer());
          resolved.push(nested);
          total += nested.length;
        } else {
          resolved.push(chunk);
          total += chunk.length;
        }
      }
      const out = new Uint8Array(total);
      let offset = 0;
      for (const chunk of resolved) {
        out.set(chunk, offset);
        offset += chunk.length;
      }
      return out.buffer;
    }
    async text() {
      return new TextDecoder().decode(new Uint8Array(await this.arrayBuffer()));
    }
  }

  function buildStoreZip(entries) {
    // Matches phone-os.js aBackups STORE zip so tests can round-trip archives.
    const encoder = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;
    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name);
      const data = typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
      const header = new Uint8Array(30 + nameBytes.length);
      const view = new DataView(header.buffer);
      view.setUint32(0, 0x04034b50, true);
      view.setUint16(4, 20, true);
      view.setUint32(14, 0, true);
      view.setUint32(18, data.length, true);
      view.setUint32(22, data.length, true);
      view.setUint16(26, nameBytes.length, true);
      header.set(nameBytes, 30);
      chunks.push(header, data);
      const cd = new Uint8Array(46 + nameBytes.length);
      const cdView = new DataView(cd.buffer);
      cdView.setUint32(0, 0x02014b50, true);
      cdView.setUint16(4, 20, true);
      cdView.setUint16(6, 20, true);
      cdView.setUint32(20, data.length, true);
      cdView.setUint32(24, data.length, true);
      cdView.setUint16(28, nameBytes.length, true);
      cdView.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);
      offset += header.length + data.length;
    }
    let centralSize = 0;
    for (const cd of central) centralSize += cd.length;
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(8, central.length, true);
    endView.setUint16(10, central.length, true);
    endView.setUint32(12, centralSize, true);
    endView.setUint32(16, offset, true);
    return new FakeBlob([...chunks, ...central, end], { type: "application/zip" });
  }

  function readStoreZip(blob) {
    return blob.arrayBuffer().then((buffer) => {
      const bytes = new Uint8Array(buffer);
      const view = new DataView(buffer);
      const entries = {};
      let ptr = 0;
      while (ptr + 30 <= bytes.length) {
        const sig = view.getUint32(ptr, true);
        if (sig !== 0x04034b50) break;
        const nameLen = view.getUint16(ptr + 26, true);
        const extraLen = view.getUint16(ptr + 28, true);
        const compressed = view.getUint32(ptr + 18, true);
        const nameStart = ptr + 30;
        const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen));
        const dataStart = nameStart + nameLen + extraLen;
        entries[name] = new TextDecoder().decode(bytes.subarray(dataStart, dataStart + compressed));
        ptr = dataStart + compressed;
      }
      return entries;
    });
  }

  function jsonResponse(data, ok = true) {
    return { ok, status: ok ? 200 : 500, json: async () => data };
  }

  function zipResponse(entries) {
    const blob = buildStoreZip(entries);
    return {
      ok: true,
      status: 200,
      blob: async () => blob,
      headers: {
        get(name) {
          return String(name).toLowerCase() === "content-disposition"
            ? 'attachment; filename="aland-backup-2024-01-01.zip"'
            : null;
        },
      },
      json: async () => ({ ok: true, kind: "aland-backup", format: "zip" }),
    };
  }

  async function fetchMock(url, opts = {}) {
    const method = opts.method || "GET";
    const body = opts.body;
    let parsed = null;
    if (typeof body === "string") {
      try { parsed = JSON.parse(body); } catch { parsed = body; }
    } else if (body && typeof body === "object" && !(body instanceof FakeBlob)) {
      parsed = body;
    }
    calls.push({ url, method, body: parsed, bodyType: typeof body, headers: opts.headers || {} });
    if (url === "/api/backup" && method === "GET") {
      if (fetchedBackup) {
        return zipResponse([
          { name: "manifest.json", data: JSON.stringify({ kind: "aland-backup", format: "zip", version: 4 }) },
          { name: "user/state.json", data: JSON.stringify(fetchedBackup) },
        ]);
      }
      return zipResponse([
        {
          name: "manifest.json",
          data: JSON.stringify({ kind: "aland-backup", format: "zip", version: 4, counts: { agentNotes: 1, goals: 1 } }),
        },
        {
          name: "user/state.json",
          data: JSON.stringify({
            kind: "aland-backup",
            version: 4,
            agentNotes: [{ id: "n1", kind: "note", text: "Wrote a haiku" }],
            agent: {
              name: "Theo",
              systemPrompt: "You are Theo.",
              goals: [{ id: "goal-1", title: "Keep the room tidy" }],
            },
            phoneWorkspace: {
              notes: [{ title: "Buy tea", body: "Oolong" }],
            },
            counts: { agentNotes: 1, goals: 1 },
          }),
        },
      ]);
    }
    if (url === "/api/backup" && method === "POST") {
      return jsonResponse({
        ok: true,
        format: "zip",
        restored: options.restored || {
          code: 1, webapps: 1, residents: 1, memoryFiles: 2,
          agentNotes: 1, goals: 1, notes: 1, userFiles: 4, achievements: 1,
        },
      });
    }
    return jsonResponse({ ok: true });
  }

  const context = {
    console,
    Date,
    Math,
    JSON,
    Intl,
    Promise,
    Set,
    Map,
    Number,
    String,
    Array,
    Object,
    Uint8Array,
    Uint32Array,
    ArrayBuffer,
    DataView,
    TextEncoder,
    TextDecoder,
    Blob: FakeBlob,
    URL: {
      createObjectURL() {
        const url = `blob:test-${objectUrls.length + 1}`;
        objectUrls.push(url);
        return url;
      },
      revokeObjectURL(url) { objectUrls.push(`revoked:${url}`); },
    },
    setTimeout: (fn, ms = 0) => {
      Promise.resolve().then(fn);
      return 1;
    },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    matchMedia: () => ({ matches: false }),
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    },
    history: { state: null, pushState(next) { this.state = next; }, back() {} },
    document,
    state,
    fetch: fetchMock,
    escapeHTML: (value) => String(value ?? ""),
    icon: (name) => `<i data-lucide="${name}"></i>`,
    refreshIcons() {},
    formatAL: (value) => String(value ?? 0),
    formatCash: (value) => String(value ?? 0),
    saveState() {},
    render() {},
    showToast(message) { toasts.push(message); },
    roomStateOf: () => state.agent.status,
    ALandHost: {},
  };
  context.window = context;
  context.addEventListener = (type, handler) => { listeners.window[type] = handler; };
  context.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "phone-os.js"), "utf8"), context, { filename: "phone-os.js" });
  return {
    phone: context.ALandPhone, root, state, listeners, toasts, calls, created,
    downloads, blobs, document, context, readStoreZip, buildStoreZip,
  };
}

function clickTarget(selector, dataset = {}) {
  const node = {
    dataset,
    closest(candidate) { return candidate === selector ? node : null; },
    matches(candidate) { return candidate === selector; },
  };
  return { target: node, preventDefault() {} };
}

async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function shell(root) {
  return root.querySelector("#phone-app-shell").innerHTML;
}

test("aBackups copy lists notes, agent notes, goals, memories, apps, code, and residents", () => {
  const { phone, root } = buildPhone();
  phone.open();
  phone.openApp("abackups");
  const markup = shell(root);
  assert.match(markup, /notes/i);
  assert.match(markup, /goals/i);
  assert.match(markup, /memories/i);
  assert.match(markup, /generated apps/i);
  assert.match(markup, /residents/i);
  assert.match(markup, /achievements/i);
  assert.match(markup, /talents/i);
  assert.match(markup, /chat history/i);
  assert.match(markup, /API keys are never included/i);
  assert.match(markup, /data-abackups-export/);
  assert.match(markup, /data-abackups-import/);
  assert.match(markup, /<strong>1<\/strong> agent notes/);
  assert.match(markup, /<strong>1<\/strong> goals/);
});

test("export payload includes agent notes, goals, phone notes, and the system prompt", async () => {
  const harness = buildPhone();
  harness.phone.open();
  harness.phone.openApp("abackups");
  harness.listeners.root.click(clickTarget("[data-abackups-export]"));
  await settle();

  const exportCall = harness.calls.find((call) => call.url === "/api/backup" && call.method === "GET");
  assert.ok(exportCall, "export asks the server for the zip of user/agent files");
  assert.ok(harness.created.some((node) => node.tagName === "A" && /aland-backup-\d{4}-\d{2}-\d{2}\.zip/.test(node.download)),
    "a backup zip is downloaded");

  const zipBlob = harness.blobs.find((blob) => blob.type === "application/zip");
  assert.ok(zipBlob, "the download is a zip archive");
  const entries = await harness.readStoreZip(zipBlob);
  assert.ok(entries["manifest.json"], "zip carries a manifest");
  assert.ok(entries["user/state.json"], "zip carries the user state file as-is");
  const payload = JSON.parse(entries["user/state.json"]);
  assert.equal(payload.agentNotes[0].text, "Wrote a haiku");
  assert.equal(payload.agent.goals[0].title, "Keep the room tidy");
  assert.equal(payload.phoneWorkspace.notes[0].title, "Buy tea");
  assert.equal(payload.agent.systemPrompt, "You are Theo.");
  assert.equal(payload.counts.agentNotes, 1);
  assert.equal(payload.counts.goals, 1);
});

test("export still includes local agent notes/goals/memories when the server is offline", async () => {
  const contextCalls = [];
  const harness = buildPhone();
  harness.context.fetch = async (url, opts = {}) => {
    contextCalls.push({ url, method: opts.method || "GET" });
    throw new Error("offline");
  };
  harness.phone.open();
  harness.phone.openApp("abackups");
  harness.listeners.root.click(clickTarget("[data-abackups-export]"));
  await settle();
  assert.ok(contextCalls.some((call) => call.url === "/api/backup"));
  assert.ok(harness.created.some((node) => node.tagName === "A"), "local export still downloads");
  assert.ok(harness.created.some((node) => /\.zip$/.test(node.download || "")), "offline export is a zip");
  const zipBlob = harness.blobs.find((blob) => blob.type === "application/zip");
  assert.ok(zipBlob, "offline export still writes a zip archive");
  const entries = await harness.readStoreZip(zipBlob);
  const manifest = JSON.parse(entries["manifest.json"]);
  assert.equal(manifest.kind, "aland-backup");
  assert.equal(manifest.format, "zip");
  const payload = JSON.parse(entries["user/state.json"]);
  assert.equal(payload.agentNotes[0].text, "Wrote a haiku");
  assert.equal(payload.agent.goals[0].title, "Keep the room tidy");
  assert.equal(payload.phoneWorkspace.notes[0].title, "Buy tea");
});

test("import restores notes, goals, memories, system prompt, and server pieces", async () => {
  const harness = buildPhone();
  harness.phone.open();
  harness.phone.openApp("abackups");
  const payload = {
    version: 2,
    kind: "aland-backup",
    agent: {
      name: "Nova",
      systemPrompt: "Restored prompt",
      traits: ["calm"],
    },
    notes: [{ title: "Restored note", body: "from backup", at: "2024-02-01T00:00:00.000Z" }],
    goals: [
      {
        id: "goal-restored",
        title: "Restored goal",
        status: "active",
        kind: "ongoing",
        steps: [{ id: "s1", title: "Start", done: true }],
      },
    ],
    memories: [
      {
        id: "mem-restored",
        topic: "taste",
        content: "Restored memory",
        importance: 4,
        createdAt: "2024-02-02T00:00:00.000Z",
      },
    ],
    agentNotes: [{ id: "n-restored", kind: "note", text: "Restored agent note", at: "2024-02-03T00:00:00.000Z" }],
    settings: { theme: "light", widgetVisible: true, ambientSound: true },
    memoryFiles: { preferences: "prefs", heartbeatState: {}, heartbeatLog: "", channels: {} },
    code: [{ path: "projects/notes.md", content: "# Generated" }],
    webapps: [{ slug: "habit-tracker", title: "Habits", files: [{ path: "app.js", content: "x" }] }],
    residents: [{ id: "resident-abc123", name: "Sage", systemPrompt: "Quiet gardener", config: {} }],
  };

  class FakeFileReader {
    readAsText() {
      this.result = JSON.stringify(payload);
      Promise.resolve().then(() => this.onload && this.onload());
    }
  }
  harness.context.FileReader = FakeFileReader;

  harness.listeners.root.change({
    target: {
      closest: (selector) => (selector === "[data-abackups-import]"
        ? { files: [{ name: "backup.json" }] }
        : null),
    },
  });
  await settle();

  assert.equal(harness.state.agent.name, "Nova");
  assert.equal(harness.state.agent.systemPrompt, "Restored prompt");
  assert.equal(harness.state.agent.systemPromptSentAt, null);
  assert.equal(harness.state.phoneWorkspace.notes[0].title, "Restored note");
  assert.deepEqual(
    harness.state.agent.goals.map((goal) => goal.title),
    ["Restored goal"],
    "goals from the backup replace the local list",
  );
  assert.equal(harness.state.memories[0].content, "Restored memory");
  assert.equal(harness.state.agentNotes[0].text, "Restored agent note");
  assert.equal(harness.state.preferences.theme, "light");

  const restoreCall = harness.calls.find((call) => call.url === "/api/backup" && call.method === "POST");
  assert.ok(restoreCall, "server pieces are restored through /api/backup");
  assert.ok(restoreCall.body.memoryFiles, "memory files are posted");
  assert.equal(restoreCall.body.code[0].path, "projects/notes.md");
  assert.equal(restoreCall.body.webapps[0].slug, "habit-tracker");
  assert.equal(restoreCall.body.residents[0].systemPrompt, "Quiet gardener");
  assert.match(restoreCall.body.agentNotes[0].text, /Restored agent note/);
  assert.equal(restoreCall.body.goals[0].title, "Restored goal");
  assert.match(shell(harness.root), /Backup imported/);
  assert.match(shell(harness.root), /agent notes/);
});

test("import of a settings-only file still applies local settings", async () => {
  const harness = buildPhone();
  harness.phone.open();
  harness.phone.openApp("abackups");
  const payload = {
    version: 1,
    agent: { name: "Ash", traits: ["warm"] },
    settings: { theme: "light", widgetVisible: false, ambientSound: true },
    wallpaper: { kind: "preset", preset: "midnight" },
  };
  class FakeFileReader {
    readAsText() {
      this.result = JSON.stringify(payload);
      Promise.resolve().then(() => this.onload && this.onload());
    }
  }
  harness.context.FileReader = FakeFileReader;
  harness.listeners.root.change({
    target: {
      closest: (selector) => (selector === "[data-abackups-import]"
        ? { files: [{ name: "old.json" }] }
        : null),
    },
  });
  await settle();
  assert.equal(harness.state.agent.name, "Ash");
  assert.equal(harness.state.preferences.theme, "light");
  assert.equal(harness.state.preferences.widgetVisible, false);
  assert.equal(harness.state.phoneWorkspace.wallpaper.preset, "midnight");
  assert.ok(harness.calls.some((call) => call.method === "POST" && call.url === "/api/backup"),
    "import always posts to the server so previous data is wiped and restored");
});

test("import of a zip archive restores user/state.json and posts the zip", async () => {
  const harness = buildPhone();
  harness.phone.open();
  harness.phone.openApp("abackups");
  const localState = {
    userId: "test",
    agent: {
      name: "ZipNova",
      systemPrompt: "Restored from zip",
      goals: [{ id: "g1", title: "Zip goal", status: "active", steps: [] }],
    },
    agentNotes: [{ id: "n1", kind: "note", text: "Zip note" }],
    phoneWorkspace: {
      notes: [{ title: "Zip note title", body: "from zip", at: "2024-02-01T00:00:00.000Z" }],
      wallpaper: { kind: "preset", preset: "meadow" },
    },
    memories: [{ id: "m1", topic: "t", content: "Zip memory", importance: 2, createdAt: "2024-02-02T00:00:00.000Z" }],
    preferences: { theme: "light" },
    achievements: { unlocked: [{ id: "zip-achievement" }], stats: {} },
  };
  const zip = harness.buildStoreZip([
    { name: "manifest.json", data: JSON.stringify({ kind: "aland-backup", format: "zip", version: 4 }) },
    { name: "user/state.json", data: JSON.stringify(localState) },
    { name: "user/workspace/images/album.png", data: "not-really-png" },
    { name: "database.json", data: JSON.stringify({ wallet_transactions: [] }) },
  ]);
  const buffer = await zip.arrayBuffer();
  harness.listeners.root.change({
    target: {
      closest: (selector) => (selector === "[data-abackups-import]"
        ? { files: [{ name: "aland-backup-2024-01-01.zip", type: "application/zip", arrayBuffer: async () => buffer }] }
        : null),
    },
  });
  await settle();

  assert.equal(harness.state.agent.name, "ZipNova");
  assert.equal(harness.state.agent.systemPrompt, "Restored from zip");
  assert.equal(harness.state.agentNotes[0].text, "Zip note");
  assert.equal(harness.state.phoneWorkspace.notes[0].title, "Zip note title");
  assert.equal(harness.state.memories[0].content, "Zip memory");
  assert.equal(harness.state.phoneWorkspace.wallpaper.preset, "meadow");
  assert.equal(harness.state.achievements.unlocked[0].id, "zip-achievement");

  const restoreCall = harness.calls.find((call) => call.url === "/api/backup" && call.method === "POST");
  assert.ok(restoreCall, "zip import posts to the server");
  assert.equal((restoreCall.headers || {})["content-type"], "application/zip");
  assert.match(shell(harness.root), /Backup imported/);
});
