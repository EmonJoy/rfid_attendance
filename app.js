"use strict";

// ================= FRONTEND BRIDGE CONFIGURATION =================
// Replace this with the LAN IPv4 address printed by local_bridge.py.
// The Settings panel can also change the bridge URL separately on each device.
const DEFAULT_SERVER_IP = "192.168.1.100";
const BRIDGE_PORT = 8765;
// ================================================================

const DUPLICATE_WINDOW_MS = 600;
const POLL_MS = 1200;
const $ = (selector) => document.querySelector(selector);

function isPrivateIPv4(hostname) {
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 10 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31 || a === 169 && b === 254;
}

function isLocalHost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || isPrivateIPv4(hostname);
}

function isAllowedBridgeUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" && isLocalHost(parsed.hostname.toLowerCase())
      && !parsed.username && !parsed.password && parsed.pathname === "/" && !parsed.search && !parsed.hash;
  } catch {
    return false;
  }
}

const CURRENTLY_ON_LOCAL_BRIDGE = location.protocol === "http:"
  && isLocalHost(location.hostname.toLowerCase()) && location.port === String(BRIDGE_PORT);
const DEFAULT_BRIDGE_URL = CURRENTLY_ON_LOCAL_BRIDGE
  ? location.origin
  : `http://${isLocalHost(location.hostname.toLowerCase()) ? location.hostname : DEFAULT_SERVER_IP}:${BRIDGE_PORT}`;
let bridgeUrl = DEFAULT_BRIDGE_URL.replace(/\/$/, "");
if (!isAllowedBridgeUrl(bridgeUrl)) {
  bridgeUrl = DEFAULT_BRIDGE_URL;
}
let bridgeToken = sessionStorage.getItem("rfidBridgeToken") || localStorage.getItem("rfidBridgeToken") || "";
let lastEventId = 0;
let pollTimer = null;
let lastUiUid = "";
let lastUiScanAt = 0;
let waitingUid = "";
let lastErrorShown = "";
let reconnectDelay = POLL_MS;
let bridgeWasOnline = false;
let offlineToastShown = false;
let polling = false;

const els = {
  port: $("#port-select"), connect: $("#connect-button"), disconnect: $("#disconnect-button"),
  caption: $("#connection-caption"), bridgeIndicator: $("#bridge-indicator"), bridgeLabel: $("#bridge-address-label"),
  statusBadge: $("#status-badge"), activeFile: $("#active-file-label"), activityList: $("#activity-list"),
  bridgeDialog: $("#bridge-config-dialog"), bridgeForm: $("#bridge-config-form"),
  bridgeUrlInput: $("#bridge-url-input"), bridgeTokenInput: $("#bridge-token-input"),
  rememberToken: $("#remember-token"),
  entryMode: $("#entry-mode"), attendanceMode: $("#attendance-mode"),
  scanCard: $("#scan-card"), scanState: $("#scan-state-label"), scanTitle: $("#scan-title"),
  scanDescription: $("#scan-description"), scanDetails: $("#scan-details"), scanName: $("#scan-name"),
  scanStudentId: $("#scan-student-id"), scanUid: $("#scan-uid"), scanTime: $("#scan-time"),
  recentBody: $("#recent-body"), recentTitle: $("#recent-title"), sessionSummary: $("#session-summary"),
  sessionForm: $("#session-form"), sessionSelect: $("#session-select"), openSession: $("#open-session"),
  registerDialog: $("#register-dialog"), registerForm: $("#register-form"), registerUid: $("#register-uid"),
  registerName: $("#register-name"), registerId: $("#register-id"), toastRegion: $("#toast-region"),
};

function api(path, options = {}) {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 4000);
  const targetAddressSpace = new URL(bridgeUrl).hostname === "localhost"
    || new URL(bridgeUrl).hostname === "127.0.0.1" ? "loopback" : "local";
  return fetch(`${bridgeUrl}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(bridgeToken ? { Authorization: `Bearer ${bridgeToken}` } : {}),
      ...(options.headers || {}),
    },
    targetAddressSpace,
    cache: "no-store",
    signal: options.signal || controller.signal,
  }).then(async (response) => {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `Bridge returned ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return data;
  }).finally(() => window.clearTimeout(timeoutId));
}

function post(path, body = {}) {
  return api(path, { method: "POST", body: JSON.stringify(body) });
}

function showToast(message, kind = "info") {
  const toast = document.createElement("div");
  toast.className = `toast toast-${kind}`;
  toast.textContent = message;
  els.toastRegion.append(toast);
  window.setTimeout(() => toast.remove(), 4800);
}

function bridgeErrorMessage(error) {
  if (error?.status === 401) return "Access token was rejected. Open Bridge settings and enter the current token from the PC terminal.";
  if (error?.status === 403) return "Bridge denied this device. Check the Vercel origin, LAN subnet, and Windows Firewall settings.";
  const text = error?.message || "Could not reach the local bridge.";
  if (text.includes("Failed to fetch") || text.includes("Load failed") || text.includes("aborted")) {
    return "PC bridge unavailable. Check its IP and port, allow this site local-network access, and confirm Wi-Fi/hotspot device isolation is off.";
  }
  return text;
}

async function checkBridge(showMessage = false) {
  try {
    const state = await api("/api/status");
    els.bridgeIndicator.classList.add("online");
    if (showMessage) showToast("Local Python bridge is responding.", "success");
    applyStatus(state);
    return state;
  } catch (error) {
    els.bridgeIndicator.classList.remove("online");
    els.caption.textContent = "Local Python bridge is unavailable";
    const badgeText = els.statusBadge.querySelector("span");
    badgeText.textContent = "Bridge offline";
    els.statusBadge.classList.remove("ready", "connecting", "error");
    els.statusBadge.classList.add("error");
    if (error?.status === 401 && !els.bridgeDialog.open) openBridgeSettings();
    if (showMessage) showToast(bridgeErrorMessage(error), "error");
    return null;
  }
}

function applyStatus(state) {
  const connected = Boolean(state.connected);
  const ready = Boolean(state.readerReady);
  els.connect.classList.toggle("hidden", connected);
  els.disconnect.classList.toggle("hidden", !connected);
  els.port.disabled = connected;
  els.caption.textContent = connected
    ? (ready ? `Reader ready on ${state.port || "serial"}` : `Connected on ${state.port || "serial"}; reader starting`)
    : (state.lastError || "Local bridge is ready; connect the Arduino reader");
  els.bridgeIndicator.classList.toggle("online", true);
  const badgeText = els.statusBadge.querySelector("span");
  const badgeState = state.lastError ? "error" : connected ? (ready ? "ready" : "connecting") : "";
  badgeText.textContent = state.lastError ? "Reader error" : connected ? (ready ? "Ready" : "Connecting") : "Stopped";
  els.statusBadge.classList.remove("ready", "connecting", "error");
  if (badgeState) els.statusBadge.classList.add(badgeState);
  els.activeFile.textContent = state.session
    ? `9600 baud · ${state.session.filename}`
    : "9600 baud · RFID_Logs.xlsx";
  if (state.mode) setModeLook(state.mode);
  updateSession(state.session);
  if (state.pendingRegistration && !els.registerDialog.open) {
    openRegistration({ uid: state.pendingRegistration });
  }
  if (state.lastError && state.lastError !== lastErrorShown) {
    lastErrorShown = state.lastError;
    showToast(state.lastError, "error");
  }
}

function setModeLook(mode) {
  els.entryMode.classList.toggle("active", mode === "entry");
  els.attendanceMode.classList.toggle("active", mode === "attendance");
  els.recentTitle.textContent = mode === "attendance" ? "Recent attendance" : "Registered students";
}

function updateSession(session) {
  if (!session) {
    els.sessionSummary.innerHTML = '<span class="session-status"></span><div><strong>No session selected</strong><span>Create or open a session to take attendance.</span></div>';
    return;
  }
  els.sessionSummary.innerHTML = `<span class="session-status is-ready"></span><div><strong>${escapeHtml(session.course)}${session.section ? ` · ${escapeHtml(session.section)}` : ""}</strong><span>${escapeHtml(session.filename)}</span></div>`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

async function loadPorts() {
  try {
    const data = await api("/api/ports");
    const ports = data.ports || [];
    els.port.replaceChildren();
    if (!ports.length) {
      els.port.add(new Option("No serial ports detected", ""));
      return;
    }
    ports.forEach((port) => els.port.add(new Option(port, port)));
    if (ports.includes(data.suggested)) els.port.value = data.suggested;
  } catch {
    els.port.replaceChildren(new Option("Bridge not available", ""));
  }
}

async function loadRecent() {
  try {
    const data = await api("/api/recent");
    const records = data.records || [];
    if (!records.length) {
      els.recentBody.innerHTML = '<tr><td class="empty-row" colspan="4">No records yet. Scan a registered card to begin.</td></tr>';
      return;
    }
    els.recentBody.innerHTML = records.map((record) => {
      const label = record.name || "Registered student";
      const stamp = [record.date, record.time].filter(Boolean).join(" · ");
      const status = record.status || "Registered";
      return `<tr><td><div class="student-cell"><span class="student-avatar">${escapeHtml(label.trim().slice(0, 1).toUpperCase() || "S")}</span><span>${escapeHtml(label)}</span></div></td><td class="mono table-id">${escapeHtml(record.studentId || "—")}</td><td>${escapeHtml(stamp || "—")}</td><td><span class="status-pill ${status.toLowerCase() === "present" ? "present" : "registered"}"><i></i>${escapeHtml(status)}</span></td></tr>`;
    }).join("");
  } catch (error) {
    els.recentBody.innerHTML = `<tr><td class="empty-row" colspan="4">${escapeHtml(bridgeErrorMessage(error))}</td></tr>`;
  }
}

async function loadSessions() {
  try {
    const data = await api("/api/sessions");
    const sessions = data.sessions || [];
    els.sessionSelect.replaceChildren();
    if (!sessions.length) {
      els.sessionSelect.add(new Option("No saved sessions found", ""));
      return;
    }
    els.sessionSelect.add(new Option("Choose a saved session…", ""));
    sessions.forEach((session) => {
      els.sessionSelect.add(new Option(`${session.course} · ${session.section} — ${session.filename}`, session.filename));
    });
  } catch {
    els.sessionSelect.replaceChildren(new Option("Bridge not available", ""));
  }
}

function renderScan(event) {
  const now = Date.now();
  if (event.uid === lastUiUid && now - lastUiScanAt < DUPLICATE_WINDOW_MS) return;
  lastUiUid = event.uid;
  lastUiScanAt = now;
  els.scanCard.classList.add("has-scan");
  els.scanCard.dataset.state = "idle";
  els.scanState.textContent = "CARD SCANNED";
  els.scanTitle.textContent = "Reading card…";
  els.scanDescription.textContent = "Checking the local registry and attendance sheet.";
  els.scanDetails.classList.remove("hidden");
  els.scanName.textContent = "Checking…";
  els.scanStudentId.textContent = "—";
  els.scanUid.textContent = event.uid;
  els.scanTime.textContent = `${event.date || ""} ${event.time || ""}`.trim();
}

function showResult(event) {
  const results = {
    present: ["Present marked", "good"],
    saved: ["Student registered", "good"],
    queued: ["Saved when Excel is available", "warning"],
    already_present: ["Already present", "warning"],
    already_registered: ["Card already registered", "warning"],
    unregistered: ["Card is not registered", "error"],
  };
  const [title, state] = results[event.result] || ["Scan processed", "good"];
  els.scanCard.classList.add("has-scan");
  els.scanState.textContent = title.toUpperCase();
  els.scanTitle.textContent = event.name || title;
  els.scanDescription.textContent = event.message || (event.studentId ? `Student ID ${event.studentId}` : "");
  els.scanDetails.classList.remove("hidden");
  els.scanName.textContent = event.name || "—";
  els.scanStudentId.textContent = event.studentId || "—";
  els.scanUid.textContent = event.uid || "—";
  if (event.date || event.time) els.scanTime.textContent = [event.date, event.time].filter(Boolean).join(" ");
  els.scanCard.dataset.state = state;
  if (waitingUid && waitingUid === event.uid && ["saved", "queued", "already_registered"].includes(event.result)) {
    dismissRegistration(false);
  }
  showToast(event.message || title, state === "good" ? "success" : state === "warning" ? "warning" : "error");
  loadRecent();
}

function openRegistration(event) {
  if (els.registerDialog.open) return;
  waitingUid = event.uid;
  els.registerUid.textContent = event.uid;
  els.registerName.value = "";
  els.registerId.value = "";
  els.registerDialog.showModal();
  els.registerName.focus();
}

async function handleEvent(event) {
  if (event.type === "scan") renderScan(event);
  if (event.type === "registration_required") openRegistration(event);
  if (event.type === "registration_cancelled" && waitingUid === event.uid) dismissRegistration(false);
  if (event.type === "result") showResult(event);
  if (event.type === "session") {
    updateSession(event);
    await Promise.all([loadRecent(), loadSessions()]);
  }
  if (event.type === "error") showToast(event.message, "error");
  if (event.type === "warning") showToast(event.message, "warning");
  if (event.type === "status") els.caption.textContent = event.message;
  addActivity(event);
}

function addActivity(event) {
  const now = event.at ? new Date(event.at) : new Date();
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(now);
  let message = event.message || "Scanner event";
  let level = event.type;
  if (event.type === "scan") message = `Card scanned · UID ${event.uid}`;
  if (event.type === "registration_required") message = `New card · UID ${event.uid} needs registration`;
  if (event.type === "result") {
    message = event.message || `${event.name || "Card"}: ${event.result || "processed"}`;
    level = ["present", "saved"].includes(event.result) ? "success"
      : ["unregistered"].includes(event.result) ? "error"
        : ["already_present", "already_registered", "queued"].includes(event.result) ? "warning" : level;
  }
  if (event.type === "session") message = `Session opened · ${event.course} ${event.section || ""}`.trim();
  if (event.type === "status" && /ready/i.test(message)) level = "ready";
  if (els.activityList.querySelector(".activity-empty")) els.activityList.replaceChildren();
  const item = document.createElement("li");
  item.className = `activity-item ${level}`;
  const timestamp = document.createElement("time");
  timestamp.className = "activity-time";
  timestamp.textContent = time;
  const dot = document.createElement("span");
  dot.className = "activity-dot";
  dot.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.className = "activity-message";
  text.textContent = message;
  item.append(timestamp, dot, text);
  els.activityList.prepend(item);
  while (els.activityList.children.length > 40) els.activityList.lastElementChild.remove();
}

async function poll() {
  try {
    const [state, eventData] = await Promise.all([
      api("/api/status"), api(`/api/events?after=${lastEventId}`),
    ]);
    applyStatus(state);
    for (const event of eventData.events || []) {
      lastEventId = Math.max(lastEventId, event.id);
      await handleEvent(event);
    }
    els.bridgeIndicator.classList.add("online");
    bridgeWasOnline = true;
    offlineToastShown = false;
    reconnectDelay = POLL_MS;
  } catch (error) {
    els.bridgeIndicator.classList.remove("online");
    els.caption.textContent = `${bridgeErrorMessage(error)} · retrying`;
    const badgeText = els.statusBadge.querySelector("span");
    badgeText.textContent = "Bridge offline";
    els.statusBadge.classList.remove("ready", "connecting", "error");
    els.statusBadge.classList.add("error");
    if (error?.status === 401 && !els.bridgeDialog.open) openBridgeSettings();
    if (!offlineToastShown) {
      showToast(bridgeWasOnline ? "Lost the PC bridge connection. Reconnecting automatically…" : bridgeErrorMessage(error), "warning");
      offlineToastShown = true;
    }
    reconnectDelay = Math.min(10000, Math.ceil(reconnectDelay * 1.5));
  } finally {
    pollTimer = window.setTimeout(poll, reconnectDelay);
  }
}

function startPolling() {
  if (polling) return;
  polling = true;
  poll();
}

function openBridgeSettings() {
  els.bridgeUrlInput.value = bridgeUrl;
  els.bridgeTokenInput.value = bridgeToken;
  els.rememberToken.checked = Boolean(localStorage.getItem("rfidBridgeToken"));
  if (!els.bridgeDialog.open) els.bridgeDialog.showModal();
  els.bridgeUrlInput.focus();
}

async function runAction(action, successMessage) {
  try {
    const result = await action();
    if (successMessage) showToast(successMessage, "success");
    return result;
  } catch (error) {
    showToast(bridgeErrorMessage(error), "error");
    return null;
  }
}

els.connect.addEventListener("click", async () => {
  await runAction(() => post("/api/connect", { port: els.port.value }), "Connecting to the reader…");
});
els.disconnect.addEventListener("click", () => runAction(() => post("/api/disconnect"), "Disconnect requested."));
els.entryMode.addEventListener("click", () => runAction(() => post("/api/mode", { mode: "entry" }), "Registration mode selected."));
els.attendanceMode.addEventListener("click", () => runAction(() => post("/api/mode", { mode: "attendance" }), "Attendance mode selected."));
$("#refresh-button").addEventListener("click", () => loadRecent());
$("#clear-activity").addEventListener("click", () => {
  els.activityList.innerHTML = '<li class="activity-empty">Activity log cleared.</li>';
});
$("#check-bridge").addEventListener("click", () => checkBridge(true));
$("#bridge-settings").addEventListener("click", openBridgeSettings);
$("#close-bridge-config").addEventListener("click", () => els.bridgeDialog.close());
$("#cancel-bridge-config").addEventListener("click", () => els.bridgeDialog.close());
els.bridgeForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const proposedUrl = els.bridgeUrlInput.value.trim().replace(/\/$/, "");
  const proposedToken = els.bridgeTokenInput.value.trim();
  if (!isAllowedBridgeUrl(proposedUrl)) {
    showToast("Use the PC's private LAN IP and bridge port, for example http://192.168.x.x:8765.", "error");
    els.bridgeUrlInput.focus();
    return;
  }
  if (proposedToken.length < 32) {
    showToast("The access token should be at least 32 characters. Copy it from the PC terminal.", "error");
    els.bridgeTokenInput.focus();
    return;
  }
  bridgeUrl = proposedUrl;
  bridgeToken = proposedToken;
  sessionStorage.setItem("rfidBridgeToken", bridgeToken);
  if (els.rememberToken.checked) localStorage.setItem("rfidBridgeToken", bridgeToken);
  else localStorage.removeItem("rfidBridgeToken");
  els.bridgeLabel.textContent = bridgeUrl;
  els.bridgeDialog.close();
  const state = await checkBridge(true);
  if (state) {
    await Promise.all([loadPorts(), loadRecent(), loadSessions()]);
    const events = await api("/api/events").catch(() => ({ events: [] }));
    if (events.events?.length) lastEventId = Math.max(...events.events.map((item) => item.id));
    startPolling();
  } else {
    openBridgeSettings();
  }
});

els.sessionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(els.sessionForm);
  const result = await runAction(() => post("/api/session/create", {
    course: data.get("course"), section: data.get("section"), teacher: data.get("teacher"),
  }), "Attendance session created.");
  if (result) {
    els.sessionForm.reset();
    await Promise.all([loadRecent(), loadSessions(), checkBridge()]);
  }
});

els.openSession.addEventListener("click", async () => {
  if (!els.sessionSelect.value) return showToast("Choose a saved attendance session first.", "warning");
  const result = await runAction(() => post("/api/session/select", { filename: els.sessionSelect.value }), "Attendance session opened.");
  if (result) await Promise.all([loadRecent(), checkBridge()]);
});

els.registerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!waitingUid) return;
  const result = await runAction(() => post("/api/register", {
    uid: waitingUid, name: els.registerName.value.trim(), studentId: els.registerId.value.trim(),
  }));
  if (result) {
    els.registerDialog.close();
    waitingUid = "";
    await loadRecent();
  }
});

function dismissRegistration(cancelRemote = true) {
  if (cancelRemote && waitingUid) post("/api/register/cancel", { uid: waitingUid }).catch(() => {});
  els.registerDialog.close();
  waitingUid = "";
}
$("#close-register").addEventListener("click", () => dismissRegistration());
$("#cancel-register").addEventListener("click", () => dismissRegistration());
els.registerDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  dismissRegistration();
});

els.bridgeLabel.textContent = bridgeUrl;
setModeLook("attendance");
async function initialize() {
  els.bridgeLabel.textContent = bridgeUrl;
  if (!bridgeToken) {
    openBridgeSettings();
    return;
  }
  const [state, eventData] = await Promise.all([
    checkBridge(), api("/api/events").catch(() => ({ events: [] })),
  ]);
  if (eventData.events?.length) lastEventId = Math.max(...eventData.events.map((event) => event.id));
  if (state) await Promise.all([loadPorts(), loadRecent(), loadSessions()]);
  startPolling();
}
if (pollTimer) window.clearTimeout(pollTimer);
initialize();
