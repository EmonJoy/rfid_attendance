"use strict";

const DEFAULT_BRIDGE = "http://127.0.0.1:8765";
const DUPLICATE_WINDOW_MS = 600;
const POLL_MS = 1200;
const $ = (selector) => document.querySelector(selector);

function isLoopbackAddress(value) {
  try {
    const parsed = new URL(value);
    return ["http:", "https:"].includes(parsed.protocol)
      && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname.toLowerCase())
      && parsed.pathname === "/" && !parsed.search && !parsed.hash;
  } catch {
    return false;
  }
}

let bridgeUrl = (localStorage.getItem("rfidBridgeUrl") || DEFAULT_BRIDGE).replace(/\/$/, "");
if (!isLoopbackAddress(bridgeUrl)) {
  bridgeUrl = DEFAULT_BRIDGE;
  localStorage.setItem("rfidBridgeUrl", bridgeUrl);
}
let lastEventId = 0;
let pollTimer = null;
let lastUiUid = "";
let lastUiScanAt = 0;
let waitingUid = "";
let lastErrorShown = "";

const els = {
  port: $("#port-select"), connect: $("#connect-button"), disconnect: $("#disconnect-button"),
  caption: $("#connection-caption"), bridgeIndicator: $("#bridge-indicator"), bridgeLabel: $("#bridge-address-label"),
  statusBadge: $("#status-badge"), activeFile: $("#active-file-label"), activityList: $("#activity-list"),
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
  return fetch(`${bridgeUrl}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    cache: "no-store",
  }).then(async (response) => {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Bridge returned ${response.status}`);
    return data;
  });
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
  const text = error?.message || "Could not reach the local bridge.";
  if (text.includes("Failed to fetch") || text.includes("Load failed")) {
    return "Local bridge unavailable. Start local_bridge.py and allow this website to access your computer.";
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
  } catch {
    els.bridgeIndicator.classList.remove("online");
  } finally {
    pollTimer = window.setTimeout(poll, POLL_MS);
  }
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
$("#bridge-settings").addEventListener("click", async () => {
  const proposed = window.prompt("Local bridge address", bridgeUrl);
  if (!proposed) return;
  const normalized = proposed.trim().replace(/\/$/, "");
  try {
    if (!isLoopbackAddress(normalized)) throw new Error("The bridge address must point to localhost.");
    bridgeUrl = normalized;
    localStorage.setItem("rfidBridgeUrl", bridgeUrl);
    els.bridgeLabel.textContent = bridgeUrl;
    await checkBridge(true);
    await loadPorts();
  } catch (error) {
    showToast(error.message || "Enter a valid URL.", "error");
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

function closeRegistration() {
  if (waitingUid) post("/api/register/cancel", { uid: waitingUid }).catch(() => {});
  els.registerDialog.close();
  waitingUid = "";
}
$("#close-register").addEventListener("click", closeRegistration);
$("#cancel-register").addEventListener("click", closeRegistration);
els.registerDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeRegistration();
});

els.bridgeLabel.textContent = bridgeUrl;
setModeLook("attendance");
async function initialize() {
  const [state, eventData] = await Promise.all([
    checkBridge(), api("/api/events").catch(() => ({ events: [] })),
  ]);
  if (eventData.events?.length) lastEventId = Math.max(...eventData.events.map((event) => event.id));
  if (state) await Promise.all([loadPorts(), loadRecent(), loadSessions()]);
  poll();
}
if (pollTimer) window.clearTimeout(pollTimer);
initialize();
