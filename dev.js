  (function () {
    "use strict";

    var gate = document.getElementById("gate");
    var dash = document.getElementById("dash");
    var detail = document.getElementById("detail");
    var gateError = document.getElementById("gate-error");
    var detailNote = document.getElementById("detail-note");
    var current = null; // {user, agent} while the detail view is open
    var refreshTimer = null;

    function esc(value) {
      return String(value == null ? "" : value)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function fmtTime(value) {
      if (!value) return "—";
      var date = new Date(value);
      if (isNaN(date.getTime())) return String(value).slice(0, 19).replace("T", " ");
      return date.toISOString().slice(0, 19).replace("T", " ");
    }

    function statusPill(status) {
      var key = String(status || "").toLowerCase();
      return '<span class="pill ' + esc(key) + '">' + esc(status || "—") + '</span>';
    }

    function snippetMarkup(entries) {
      if (!entries || !entries.length) return '<p class="empty">no log entries yet</p>';
      return '<ul class="snippet">' + entries.map(function (entry) {
        return '<li><span class="t">' + esc(fmtTime(entry.at)) + '</span>' + esc(entry.text) + '</li>';
      }).join("") + '</ul>';
    }

    function cardMarkup(agent, userId) {
      return '<div class="card" data-user="' + esc(userId) + '" data-agent="' + esc(agent.agentId) + '">' +
        '<div class="card-top">' +
          '<span class="card-name">' + esc(agent.name || "(unnamed)") + '</span>' +
          '<span class="card-kind">' + esc(agent.kind) + '</span>' +
        '</div>' +
        '<div class="card-meta">' +
          statusPill(agent.status) +
          '<span>' + esc(agent.statusLabel || "") + '</span>' +
          '<span>last ' + esc(fmtTime(agent.lastActiveAt)) + '</span>' +
          (agent.nextBeatAt ? '<span>next ' + esc(fmtTime(agent.nextBeatAt)) + '</span>' : '') +
          '<span>' + (agent.logCount || 0) + ' entries</span>' +
        '</div>' +
        snippetMarkup(agent.snippet) +
      '</div>';
    }

    function entryMarkup(entries) {
      if (!entries || !entries.length) return '<span class="muted">no log entries yet</span>';
      return entries.map(function (entry) {
        var kind = String(entry.kind || "log").toLowerCase();
        var cls = kind.indexOf("error") >= 0 ? "err" : (kind === "bot" || kind === "beat") ? "bot" : (kind.indexOf("warn") >= 0 ? "warn" : "");
        return '<span class="entry"><span class="t">' + esc(fmtTime(entry.at)) + '</span>' +
          '<span class="k ' + cls + '">' + esc(entry.kind || "log") + '</span>' +
          esc(entry.text) + '</span>';
      }).join("");
    }

    function showGate(message) {
      gate.hidden = false;
      dash.hidden = true;
      detail.hidden = true;
      current = null;
      if (message) {
        gateError.hidden = false;
        gateError.textContent = message;
      } else {
        gateError.hidden = true;
        gateError.textContent = "";
      }
    }

    function showDash() {
      gate.hidden = true;
      detail.hidden = true;
      dash.hidden = false;
      current = null;
    }

    function showDetail() {
      gate.hidden = true;
      dash.hidden = true;
      detail.hidden = false;
    }

    function api(path, options) {
      var init = Object.assign({ credentials: "same-origin", headers: {} }, options || {});
      if (init.body && typeof init.body !== "string") {
        init.headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(init.body);
      }
      return fetch(path, init).then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (body) {
          return { status: response.status, body: body };
        });
      });
    }

    function loadOverview() {
      return api("/api/dev/overview").then(function (result) {
        if (result.status === 401 || result.status === 403) {
          showGate(result.body && result.body.error ? result.body.error : "locked");
          return null;
        }
        if (!result.body || !result.body.ok) {
          showGate("could not load dashboard");
          return null;
        }
        renderOverview(result.body);
        showDash();
        return result.body;
      }).catch(function () {
        showGate("server unreachable");
        return null;
      });
    }

    function renderOverview(data) {
      var users = data.users || [];
      var userCards = [];
      var autoCards = [];
      var userTotal = 0;
      var autoTotal = 0;
      users.forEach(function (entry) {
        var userId = entry.userId;
        if (entry.companion) {
          userTotal += 1;
          userCards.push(cardMarkup(entry.companion, userId));
        }
        (entry.residents || []).forEach(function (resident) {
          autoTotal += 1;
          autoCards.push(cardMarkup(resident, userId));
        });
      });
      document.getElementById("user-agents").innerHTML =
        userCards.join("") || '<p class="empty">no user agents</p>';
      document.getElementById("auto-agents").innerHTML =
        autoCards.join("") || '<p class="empty">no autonomous agents</p>';
      document.getElementById("user-count").textContent = "(" + userTotal + ")";
      document.getElementById("auto-count").textContent = "(" + autoTotal + ")";

      var lines = data.serverLog || [];
      document.getElementById("server-log-count").textContent = "(" + lines.length + " lines)";
      document.getElementById("server-log").textContent =
        lines.length ? lines.join("\n") : "no server output";
    }

    function loadServerLog() {
      api("/api/dev/server-log?lines=220").then(function (result) {
        if (result.status !== 200 || !result.body || !result.body.ok) return;
        var lines = result.body.lines || [];
        document.getElementById("server-log-count").textContent = "(" + lines.length + " lines)";
        document.getElementById("server-log").textContent =
          lines.length ? lines.join("\n") : "no server output";
      }).catch(function () {});
    }

    function loadDetail(userId, agentId) {
      current = { user: userId, agent: agentId };
      showDetail();
      document.getElementById("detail-log").textContent = "loading…";
      detailNote.textContent = "";
      detailNote.className = "note";
      return api("/api/dev/log?user=" + encodeURIComponent(userId) +
                 "&agent=" + encodeURIComponent(agentId) + "&lines=400")
        .then(function (result) {
          if (result.status === 401 || result.status === 403) {
            showGate("locked");
            return;
          }
          if (result.status !== 200 || !result.body || !result.body.ok) {
            document.getElementById("detail-log").textContent = "could not load log";
            return;
          }
          var agent = result.body.agent || {};
          document.getElementById("detail-name").textContent = agent.name || agentId;
          var pill = document.getElementById("detail-status");
          pill.className = "pill " + String(agent.status || "").toLowerCase();
          pill.textContent = agent.status || "—";
          var meta = [];
          meta.push("<span>" + esc(agent.kind || "") + "</span>");
          meta.push("<span>" + esc(agent.statusLabel || "") + "</span>");
          meta.push("<span>last " + esc(fmtTime(agent.lastActiveAt)) + "</span>");
          if (agent.nextBeatAt) meta.push("<span>next " + esc(fmtTime(agent.nextBeatAt)) + "</span>");
          if (agent.beatCount != null) meta.push("<span>" + esc(agent.beatCount) + " beats</span>");
          meta.push("<span>" + (result.body.entries || []).length + " entries</span>");
          document.getElementById("detail-meta").innerHTML = meta.join("");
          document.getElementById("detail-log").innerHTML = entryMarkup(result.body.entries);
        }).catch(function () {
          document.getElementById("detail-log").textContent = "could not load log";
        });
    }

    function runAction(action) {
      if (!current) return;
      var buttons = detail.querySelectorAll(".controls button");
      Array.prototype.forEach.call(buttons, function (button) { button.disabled = true; });
      detailNote.className = "note";
      detailNote.textContent = "running " + action + "…";
      api("/api/dev/control", {
        method: "POST",
        body: { user: current.user, agent: current.agent, action: action },
      }).then(function (result) {
        Array.prototype.forEach.call(buttons, function (button) { button.disabled = false; });
        if (result.status === 401 || result.status === 403) { showGate("locked"); return; }
        var body = result.body || {};
        if (result.status !== 200 || !body.ok) {
          detailNote.className = "note err";
          detailNote.textContent = (body.error || (action + " failed"));
          return;
        }
        detailNote.className = "note ok";
        detailNote.textContent = body.message || (action + " ok");
        return loadDetail(current.user, current.agent);
      }).catch(function () {
        Array.prototype.forEach.call(buttons, function (button) { button.disabled = false; });
        detailNote.className = "note err";
        detailNote.textContent = "request failed";
      });
    }

    // ---- events ----
    document.getElementById("gate-form").addEventListener("submit", function (event) {
      event.preventDefault();
      var input = document.getElementById("gate-code");
      var code = input.value;
      gateError.hidden = true;
      api("/api/dev/unlock", { method: "POST", body: { code: code } }).then(function (result) {
        if (result.status === 200 && result.body && result.body.ok) {
          input.value = "";
          loadOverview();
          return;
        }
        var message = (result.body && result.body.error) || "incorrect passcode";
        if (result.status === 429) message = result.body.error || "too many attempts";
        showGate(message);
        input.focus();
      }).catch(function () {
        showGate("server unreachable");
      });
    });

    document.getElementById("refresh-btn").addEventListener("click", function () {
      loadOverview();
    });

    document.getElementById("lock-btn").addEventListener("click", function () {
      api("/api/dev/lock", { method: "POST", body: {} }).finally(function () {
        showGate("");
      });
    });

    document.getElementById("dash").addEventListener("click", function (event) {
      var card = event.target.closest ? event.target.closest(".card") : null;
      if (!card) return;
      loadDetail(card.getAttribute("data-user"), card.getAttribute("data-agent"));
    });

    document.getElementById("detail-back").addEventListener("click", function () {
      loadOverview();
    });

    document.getElementById("detail-refresh").addEventListener("click", function () {
      if (current) loadDetail(current.user, current.agent);
    });

    detail.querySelector(".controls").addEventListener("click", function (event) {
      var button = event.target.closest ? event.target.closest("button[data-action]") : null;
      if (!button) return;
      runAction(button.getAttribute("data-action"));
    });

    // Boot: either we already hold a valid gate token (render straight away)
    // or we land on the passcode form.
    loadOverview().then(function (data) {
      if (!data) return;
      // Keep the server log fresh while the dashboard is open.
      refreshTimer = setInterval(loadServerLog, 8000);
    });
  })();
