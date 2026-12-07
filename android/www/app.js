/* Perch Android connect screen.
 *
 * Vanilla JS driving the `window.perchNative` JavascriptInterface injected by
 * PerchBridge.kt (see android/app/src/main/java/dev/perch/app/PerchBridge.kt).
 * Every bridge method returns a JSON string; tokens are never exposed — only
 * `hasToken`. The bridge may be absent when this page is opened outside the
 * app (e.g. a plain browser for development), so every call degrades
 * gracefully.
 */
(function () {
  "use strict";

  var els = {
    warning: document.getElementById("bridge-warning"),
    form: document.getElementById("connect-form"),
    nameInput: document.getElementById("server-name"),
    urlInput: document.getElementById("server-url"),
    tokenInput: document.getElementById("auth-token"),
    notifyInput: document.getElementById("notifications"),
    error: document.getElementById("form-error"),
    connectButton: document.getElementById("connect-button"),
    serverList: document.getElementById("server-list"),
    serverListEmpty: document.getElementById("server-list-empty"),
  };

  /** Returns the bridge or null when running outside the app. */
  function native() {
    var n = window.perchNative;
    if (
      n &&
      typeof n.listServers === "function" &&
      typeof n.saveServer === "function" &&
      typeof n.setActiveServer === "function"
    ) {
      return n;
    }
    return null;
  }

  /** Call a bridge method and parse its JSON-string result. */
  function call(method) {
    var n = native();
    if (!n) return Promise.resolve(null);
    var args = Array.prototype.slice.call(arguments, 1);
    return new Promise(function (resolve) {
      setTimeout(function () {
        try {
          var raw = n[method].apply(n, args);
          resolve(JSON.parse(raw));
        } catch (e) {
          resolve({ ok: false, error: String(e && e.message ? e.message : e) });
        }
      }, 0);
    });
  }

  function showError(message) {
    if (!message) {
      els.error.hidden = true;
      els.error.textContent = "";
      return;
    }
    els.error.textContent = message;
    els.error.hidden = false;
  }

  /** Normalize user input into an absolute http(s) URL, or null. */
  function normalizeServerUrl(raw) {
    var url = (raw || "").trim();
    if (!url) return null;
    if (url.indexOf("://") === -1) {
      // No scheme — default to https; the hint tells users to type http://
      // explicitly for plain-HTTP LAN servers. This also covers
      // "host:port/path" input, where a naive scheme regex would mistake
      // "host:" for a scheme.
      url = url.indexOf("//") === 0 ? "https:" + url : "https://" + url;
    }
    var parsed;
    try {
      parsed = new URL(url);
    } catch (e) {
      return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return parsed.toString().replace(/\/+$/, "");
  }

  /**
   * Friendly default for a server name, matching Prefs.defaultName() in the
   * native bridge: the first host label for a multi-label DNS name
   * ("perch-home.zonkey-spectrum.ts.net" -> "perch-home"), otherwise the host
   * itself (IPs, "perch.local").
   */
  function defaultName(url) {
    var host;
    try {
      host = new URL(url).hostname;
    } catch (e) {
      return url;
    }
    if (!host) return url;
    if (host.indexOf(":") !== -1 || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      return host;
    }
    var parts = host.split(".");
    return parts.length > 2 ? parts[0] : host;
  }

  /** Navigate the WebView to a server, appending ?token= when provided. */
  function navigateTo(serverUrl, token) {
    var target = serverUrl;
    if (token) {
      var sep = target.indexOf("?") === -1 ? "?" : "&";
      target += sep + "token=" + encodeURIComponent(token);
    }
    window.location.href = target;
  }

  /**
   * Shared connect flow: persist (when the bridge is present), mark active,
   * then load the server in the WebView.
   */
  function connect(url, name, token, notificationsEnabled) {
    var payload = { name: name, url: url, notificationsEnabled: notificationsEnabled };
    if (token) payload.token = token;

    return call("saveServer", JSON.stringify(payload)).then(function (res) {
      if (res === null) {
        // No bridge — one-shot connect without saving.
        navigateTo(url, token);
        return;
      }
      if (!res.ok) {
        showError(res.error || "Failed to save server.");
        return;
      }
      var savedUrl = (res.server && res.server.url) || url;
      return call("setActiveServer", savedUrl).then(function (act) {
        if (act && act.ok === false) {
          showError(act.error || "Failed to activate server.");
          return;
        }
        navigateTo(savedUrl, token);
      });
    });
  }

  /* ---- Saved-server list ---- */

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function badge(text, className) {
    return el("span", "badge" + (className ? " " + className : ""), text);
  }

  function renderServers(servers) {
    els.serverList.textContent = "";
    if (!servers || !servers.length) {
      els.serverListEmpty.hidden = false;
      return;
    }
    els.serverListEmpty.hidden = true;

    servers.forEach(function (server) {
      var li = el("li", "server-row" + (server.active ? " active" : ""));

      var main = el("button", "server-main");
      main.type = "button";
      var info = el("span", "server-info");
      info.appendChild(el("span", "server-name", server.name || server.url));
      info.appendChild(el("span", "server-url", server.url));
      var meta = el("span", "server-meta");
      if (server.active) meta.appendChild(badge("active", "active"));
      meta.appendChild(
        server.hasToken ? badge("token") : badge("no token", "muted")
      );
      meta.appendChild(
        server.notificationsEnabled
          ? badge("notifications")
          : badge("muted", "muted")
      );
      info.appendChild(meta);
      main.appendChild(info);

      main.addEventListener("click", function () {
        main.disabled = true;
        // openServer loads the server natively with its stored token, which
        // the bridge never hands to the page. Older shells without it fall
        // back to activating and navigating without the token.
        var hasOpen = native() && typeof native().openServer === "function";
        call(hasOpen ? "openServer" : "setActiveServer", server.url).then(function (res) {
          if (res && res.ok === false) {
            main.disabled = false;
            showError(res.error || "Failed to switch server.");
            return;
          }
          if (!hasOpen) navigateTo(server.url, null);
        });
      });

      var side = el("span", "server-side");

      var notifyToggle = document.createElement("input");
      notifyToggle.type = "checkbox";
      notifyToggle.className = "row-notify-toggle";
      notifyToggle.checked = !!server.notificationsEnabled;
      notifyToggle.title = "Notifications for this server";
      notifyToggle.addEventListener("change", function () {
        notifyToggle.disabled = true;
        call(
          "saveServer",
          JSON.stringify({
            url: server.url,
            notificationsEnabled: notifyToggle.checked,
          })
        ).then(function (res) {
          notifyToggle.disabled = false;
          if (res === null || res.ok === false) {
            notifyToggle.checked = !notifyToggle.checked;
            showError(
              (res && res.error) || "Failed to update notifications setting."
            );
            return;
          }
          refreshServers();
        });
      });
      side.appendChild(notifyToggle);

      var remove = el("button", "remove-button", "×");
      remove.type = "button";
      remove.title = "Remove server";
      remove.setAttribute("aria-label", "Remove " + server.url);
      remove.addEventListener("click", function () {
        remove.disabled = true;
        call("removeServer", server.url).then(function (res) {
          if (res && res.ok === false) {
            remove.disabled = false;
            showError(res.error || "Failed to remove server.");
            return;
          }
          refreshServers();
        });
      });
      side.appendChild(remove);

      li.appendChild(main);
      li.appendChild(side);
      els.serverList.appendChild(li);
    });
  }

  function refreshServers() {
    return call("listServers").then(function (res) {
      if (res === null) {
        // No bridge: hide the saved list entirely.
        els.serverList.textContent = "";
        els.serverListEmpty.hidden = true;
        return;
      }
      var servers = Array.isArray(res) ? res : [];
      renderServers(servers);

      // Prefill the URL field with the active server when the form is empty,
      // so "switch server" lands on a usable form.
      var active = servers.find(function (s) {
        return s.active;
      });
      if (active && !els.urlInput.value) {
        els.urlInput.value = active.url;
      }
      if (active && !els.nameInput.value) {
        els.nameInput.value = active.name || defaultName(active.url);
      }
    });
  }

  /* ---- Wire-up ---- */

  els.form.addEventListener("submit", function (e) {
    e.preventDefault();
    showError(null);

    var url = normalizeServerUrl(els.urlInput.value);
    if (!url) {
      showError("Enter a valid http:// or https:// server URL.");
      return;
    }
    var name = els.nameInput.value.trim() || defaultName(url);
    var token = els.tokenInput.value.trim();

    els.connectButton.disabled = true;
    els.connectButton.textContent = "Connecting…";

    connect(url, name, token || null, els.notifyInput.checked).then(function () {
      // Only re-enable on failure paths that didn't navigate; navigation
      // tears the page down anyway. connect() already surfaced errors.
      if (!els.error.hidden) {
        els.connectButton.disabled = false;
        els.connectButton.textContent = "Connect";
      }
    });
  });

  // Bridge presence determines whether the saved-servers section is usable.
  var bridge = native();
  if (!bridge) {
    els.warning.hidden = false;
    var savedTitle = document.querySelector(".saved-title");
    if (savedTitle) savedTitle.textContent = "Saved servers (unavailable)";
  }

  refreshServers();
})();
