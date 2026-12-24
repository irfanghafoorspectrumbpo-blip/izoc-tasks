// Team Desk – Task Tracker (multi-team)
// Plain JavaScript + Firebase (Auth + Firestore). No build step needed.

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  signOut, sendPasswordResetEmail, updateProfile, updatePassword, EmailAuthProvider, reauthenticateWithCredential,
  sendSignInLinkToEmail, isSignInWithEmailLink, signInWithEmailLink
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, collection, query, where,
  onSnapshot, serverTimestamp, Timestamp, arrayUnion, getDocs
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyCcjXx7wOXnJT-LWGVUWH-cVMRE5LpW2tU",
  authDomain: "izoc-task-tracker-71534.firebaseapp.com",
  projectId: "izoc-task-tracker-71534",
  storageBucket: "izoc-task-tracker-71534.firebasestorage.app",
  messagingSenderId: "643730618819",
  appId: "1:643730618819:web:c2fea3d2f031c019f02576"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ---------- state ----------
let me = null;            // { uid, name, email, role, supervisorId }
let users = {};           // uid -> user (current team view)
let projects = {};        // id -> project (current team view)
let tasks = {};           // id -> task (current team view)
let projectDetails = {};  // id -> business details (staff only, current team view)
let invites = {};         // email -> pending invite (admin only, current team view)
// raw data as loaded (owner loads every team; everyone else only their own team)
let allUsers = {}, allProjects = {}, allTasks = {}, allDetails = {}, allInvites = {};
let teams = {};           // teamId -> { name }
const HOME_TEAM = "arsalan";     // Arsalan's own team (existing data belongs here)
let viewTeam = HOME_TEAM;        // team currently shown
let unsubs = [];
let editingTaskId = null;
let signUpMode = false;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ROLE_LABEL = { senior: "Admin", supervisor: "Manager", member: "Task Access" };
const DESIGNATIONS = ["Senior Supervisor", "Supervisor", "Ecommerce Officer"];
const TARGETS = { senior: { min: 7500, promo: 15000 }, supervisor: { min: 2500, promo: 7500 } };
const MAX_PROJECTS_PER_CLIENT = 2;
const money = (n) => "$" + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
let currentTab = "tasks";
const isSenior = () => me?.role === "senior";
const isSup = () => me?.role === "supervisor";
const isStaff = () => isSenior() || isSup();
const isOwner = () => isSenior() && me?.owner === true;
const teamOf = (x) => x?.teamId || HOME_TEAM;
// Per-employee access (set by owner / supervisors in Manage access). Only applies to Task Access members;
// Admins and Managers keep their full role access.
const PAGE_ACCESS = [["tasks", "Pending Tasks", ["none", "view", "edit"]], ["ongoing", "Ongoing Tasks", ["none", "view", "edit"]],
  ["completed", "Completed", ["none", "view"]], ["dashboard", "Dashboard", ["none", "view"]], ["projects", "Projects", ["none", "view", "edit"]],
  ["users", "User permissions (Manage access)", ["none", "edit"]]];
const DEFAULT_PAGES = { tasks: "edit", ongoing: "none", completed: "view", dashboard: "view", projects: "none", users: "none" };
const ROLE_OF_DESIG = { "Senior Supervisor": "senior", "Supervisor": "supervisor", "Ecommerce Officer": "member" };
const canManageAccess = () => isStaff() || pageAcc("users") === "edit";
const ACC_LABEL = { none: "No access", view: "View only", edit: "Edit" };
const pageAccOf = (u, p) => u?.access?.pages?.[p] || DEFAULT_PAGES[p] || "none";
const pageAcc = (p) => (isStaff() ? "edit" : pageAccOf(me, p));
const credAccOf = (u, pid) => u?.access?.creds?.[pid] || "none";
const credAcc = (pid) => (isStaff() ? "edit" : credAccOf(me, pid));
const teamName = (id) => teams[id]?.name || (id === HOME_TEAM ? "Team Arsalan" : "Team");

function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add("hidden"), 2800);
}
function show(screen) {
  ["authScreen", "pendingScreen", "inviteScreen", "appScreen"].forEach((s) => $(s).classList.toggle("hidden", s !== screen));
}
// server clock: timers follow server time, not the PC clock
let clockSkew = 0;
const nowMs = () => Date.now() + clockSkew;
async function syncClock() {
  try {
    const t0 = Date.now();
    const r = await fetch(location.href.split("#")[0], { method: "HEAD", cache: "no-store" });
    const t1 = Date.now(), d = Date.parse(r.headers.get("date"));
    if (!isNaN(d)) clockSkew = d + 500 - (t0 + t1) / 2;
  } catch (e) {}
}
syncClock();
setInterval(() => { try { syncClock(); } catch (e) {} }, 600000);
const toDate = (ts) => (ts?.toDate ? ts.toDate() : ts ? new Date(ts) : null);
// All times in the app follow Amazon US (Pacific Time, PST/PDT)
const TZ = "America/Los_Angeles";
function tzOffsetMs(ms) { // how far Pacific wall-clock is from UTC at this instant
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
function ptMs(dateStr, timeStr) { // "2026-11-20","23:59:59" Pacific -> epoch ms
  const guess = new Date(dateStr + "T" + timeStr + "Z").getTime();
  let ms = guess - tzOffsetMs(guess);
  ms = guess - tzOffsetMs(ms);
  return ms;
}
const ptDayEnd = (d) => ptMs(d, "23:59:59") + 999;
const ptDayStart = (d) => ptMs(d, "00:00:00");
const ptToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(nowMs()));
function fmtDT(ts) {
  const d = toDate(ts); if (!d) return "";
  return d.toLocaleString("en-US", { timeZone: TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) + " PT";
}
const fmtFull = (ts) => { const d = toDate(ts); return d ? d.toLocaleString("en-US", { timeZone: TZ }) + " PT" : ""; };
function fmtDur(ms) {
  if (!ms || ms < 0) return "";
  const m = Math.round(ms / 60000);
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${mm}m`;
  return `${mm}m`;
}
function workMs(t) {
  if (isOngoing(t)) return 0;
  let ms = t.workMs || 0;
  if (t.status === "In Progress" && t.lastResumeAt) ms += nowMs() - toDate(t.lastResumeAt).getTime();
  return ms;
}
function isOverdue(t) {
  if (!t.due || t.status === "Completed" || isOngoing(t)) return false;
  return nowMs() > ptDayEnd(t.due);
}
const statusClass = (s) => "s-" + String(s).toLowerCase().replace(/\s+/g, "-");
const userName = (uid) => allUsers[uid]?.name || users[uid]?.name || "(unknown)";
const shortId = (id) => "T-" + id.slice(0, 5).toUpperCase();
const stLabel = (s) => (s === "Not Started" ? "Assigned" : s);
const isOngoing = (t) => !!t?.recurrence;
const fmtDay = (v) => { if (!v) return ""; const d = new Date(v + "T12:00:00Z"); return isNaN(d) ? esc(v) : d.toLocaleDateString("en-US", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" }); };
const initials = (n) => String(n || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const avatarHtml = (u, cls = "") => u?.photo
  ? `<span class="avatar ${cls}"><img src="${esc(u.photo)}" alt="" /></span>`
  : `<span class="avatar ${cls}">${esc(initials(u?.name))}</span>`;

// ---------- inline editing (small pencil) ----------
const PEN = `<svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><path d="M13.5 6.5l4 4" stroke="currentColor" stroke-width="2.2"/></svg>`;
// kind: task | proj | user ; type: text | textarea | number | email
function ed(kind, id, field, value, display, type = "text", can = true) {
  const shown = display !== undefined && display !== null && display !== "" ? display : (value ? esc(value) : `<span class="ph">—</span>`);
  if (!can) return `<span class="ed-ro">${shown}</span>`;
  return `<span class="ed" data-kind="${kind}" data-id="${esc(id)}" data-field="${field}" data-type="${type}" data-value="${esc(value ?? "")}"><span class="ed-val">${shown}</span><button type="button" class="pen" title="Edit">${PEN}</button></span>`;
}
// inline select / date: saved on change
function sel(kind, id, field, value, opts, can = true, extra = "") {
  if (!can) { const o = opts.find(([v]) => String(v) === String(value ?? "")); return `<span class="ed-ro">${esc(o ? o[1] : "")}</span>`; }
  return `<select class="inl" data-kind="${kind}" data-id="${esc(id)}" data-field="${field}" ${extra}>` +
    opts.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value ?? "") ? "selected" : ""}>${esc(l)}</option>`).join("") + `</select>`;
}
function dateInl(kind, id, field, value, can = true) {
  if (!can) return `<span class="ed-ro">${fmtDay(value)}</span>`;
  return `<input type="date" class="inl date-inl" data-kind="${kind}" data-id="${esc(id)}" data-field="${field}" value="${esc(value || "")}" />`;
}
let inlineActive = false, needRender = false;
const inlFocused = () => !!document.activeElement?.classList?.contains("inl");
function scheduleRender() { if (inlineActive || inlFocused()) { needRender = true; return; } renderAll(); }
document.addEventListener("focusout", (e) => {
  if (e.target.classList?.contains("inl")) setTimeout(() => { if (needRender && !inlineActive && !inlFocused()) { needRender = false; renderAll(); } }, 150);
});
document.addEventListener("click", (e) => {
  const pen = e.target.closest(".pen"); if (!pen) return;
  e.preventDefault(); e.stopPropagation();
  const box = pen.closest(".ed"); if (!box || box.classList.contains("editing")) return;
  const type = box.dataset.type, val = box.dataset.value;
  box.classList.add("editing"); inlineActive = true;
  const inp = document.createElement(type === "textarea" ? "textarea" : "input");
  if (type !== "textarea") inp.type = type === "number" ? "number" : type === "email" ? "email" : "text";
  if (type === "number") { inp.min = "0"; inp.step = "any"; }
  if (type === "textarea") inp.rows = 2;
  inp.className = "ed-input"; inp.value = val;
  box.innerHTML = ""; box.appendChild(inp); inp.focus(); inp.select?.();
  let done = false;
  const finish = async (save) => {
    if (done) return; done = true;
    const nv = inp.value.trim();
    inlineActive = false;
    if (save && nv !== val) {
      try { await saveField(box.dataset.kind, box.dataset.id, box.dataset.field, nv, type); toast("Saved"); }
      catch (err) { toast(niceErr(err)); }
    }
    renderAll(); needRender = false;
  };
  inp.addEventListener("keydown", (k) => {
    if (k.key === "Escape") { k.preventDefault(); finish(false); }
    if (k.key === "Enter" && (type !== "textarea" || !k.shiftKey)) { k.preventDefault(); finish(true); }
  });
  inp.addEventListener("blur", () => finish(true));
}, true);
document.addEventListener("change", async (e) => {
  const el = e.target.closest(".inl"); if (!el) return;
  try { await saveField(el.dataset.kind, el.dataset.id, el.dataset.field, el.value, el.type === "date" ? "date" : "select"); toast("Saved"); }
  catch (err) { toast(niceErr(err)); renderAll(); }
});

async function saveField(kind, id, field, value, type) {
  if (type === "number") value = value === "" ? null : Number(value);
  if (kind === "task") return saveTaskField(tasks[id], field, value);
  if (kind === "proj") {
    const upd = { [field]: value, updatedAt: serverTimestamp(), updatedBy: me.uid, teamId: teamOf(projects[id]) };
    if (field === "clientName" && value) {
      const p = projects[id];
      const n = Object.values(projects).filter((x) => x.id !== id && x.active !== false && clientKey(projectDetails[x.id]?.clientName) === clientKey(value)).length;
      if (p?.active !== false && n >= MAX_PROJECTS_PER_CLIENT) throw new Error(`${value} already has ${MAX_PROJECTS_PER_CLIENT} current projects.`);
    }
    await setDoc(doc(db, "projectDetails", id), upd, { merge: true });
    if (field === "clientName" || field === "llcName") {
      const d = { ...(projectDetails[id] || {}), [field]: value };
      const name = projName(d); if (name) await updateDoc(doc(db, "projects", id), { name, clientName: d.clientName || "", storeName: d.llcName || "" });
    }
    return;
  }
  if (kind === "user") {
    const upd = { [field]: value };
    if (field === "designation" && value !== "Ecommerce Officer") { upd.supervisorId = ""; upd.coSupervisorId = ""; }
    return updateDoc(doc(db, "users", id), upd);
  }
}
async function saveTaskField(t, field, value) {
  if (!t) return;
  if (field === "status") return changeStatus(t, value);
  const upd = { [field]: value, updatedAt: serverTimestamp() };
  let action = `Edited ${field}`;
  if (field === "assigneeId") { upd.supervisorId = supervisorFor(value); upd.managerIds = managerIdsFor(value, upd.supervisorId, t.assignedById); action = `Reassigned to ${userName(value)}`; }
  if (field === "projectId") { upd.projectName = projects[value]?.name || ""; action = `Project → ${projects[value]?.name || ""}`; }
  if (field === "priority") action = `Priority → ${value}`;
  if (field === "due") action = `Due date → ${value || "none"}`;
  if (field === "notes") action = "Note updated";
  if (field === "estimate") action = `Estimated time → ${value || "none"}`;
  if (field === "recurrence") {
    if (value) {
      upd.priority = "High";
      action = `Made ongoing (${value})`;
    } else {
      if (t.status === "In Progress" && !t.lastResumeAt) upd.lastResumeAt = serverTimestamp();
      action = "Made one-time";
    }
  }
  upd.history = arrayUnion({ at: Timestamp.fromMillis(nowMs()), by: me.uid, action });
  await updateDoc(doc(db, "tasks", t.id), upd);
}

// ---------- auth ----------
$("toggleAuth").onclick = (e) => {
  e.preventDefault(); signUpMode = !signUpMode;
  $("authName").classList.toggle("hidden", !signUpMode);
  $("authName").required = signUpMode;
  $("authPhone").classList.toggle("hidden", !signUpMode);
  $("authEmpId").classList.toggle("hidden", !signUpMode);
  $("authTeam").classList.toggle("hidden", !signUpMode);
  $("authTeam").required = signUpMode;
  if (signUpMode) loadSignupTeams();
  $("authBtn").textContent = signUpMode ? "Create account" : "Sign in";
  $("authSubtitle").textContent = signUpMode ? "Create your account" : "Sign in to continue";
  $("toggleAuth").textContent = signUpMode ? "Have an account? Sign in" : "New here? Create an account";
  $("authMsg").textContent = "";
};
async function loadSignupTeams() {
  try {
    const s = await getDocs(collection(db, "teams"));
    const list = []; s.forEach((d) => list.push([d.id, d.data().name || d.id]));
    list.sort((a, b) => a[1].localeCompare(b[1]));
    setOptions($("authTeam"), list, "Select your team");
  } catch (err) { console.warn(err); }
}
$("forgotPass").onclick = async (e) => {
  e.preventDefault();
  const email = $("authEmail").value.trim();
  if (!email) { $("authMsg").textContent = "Type your email first."; return; }
  try { await sendPasswordResetEmail(auth, email); $("authMsg").textContent = "Reset email sent."; }
  catch (err) { $("authMsg").textContent = niceErr(err); }
};
$("authForm").onsubmit = async (e) => {
  e.preventDefault();
  const email = $("authEmail").value.trim(), pass = $("authPass").value;
  $("authMsg").textContent = ""; $("authBtn").disabled = true;
  try {
    if (signUpMode) {
      const name = $("authName").value.trim();
      const teamId = $("authTeam").value;
      if (!teamId) { $("authMsg").textContent = "Please select your team."; $("authBtn").disabled = false; return; }
      const cred = await createUserWithEmailAndPassword(auth, email, pass);
      await updateProfile(cred.user, { displayName: name });
      await setDoc(doc(db, "users", cred.user.uid), {
        name, email, role: "pending", supervisorId: "", phone: $("authPhone").value.trim(),
        employeeId: $("authEmpId").value.trim(), designation: "", teamId, createdAt: serverTimestamp()
      });
      await loadMe(cred.user);
    } else {
      await signInWithEmailAndPassword(auth, email, pass);
    }
  } catch (err) { $("authMsg").textContent = niceErr(err); }
  $("authBtn").disabled = false;
};
function niceErr(err) {
  const c = err?.code || "";
  if (c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found")) return "Wrong email or password.";
  if (c.includes("email-already-in-use")) return "That email already has an account. Sign in instead.";
  if (c.includes("weak-password")) return "Password needs at least 6 characters.";
  if (c.includes("permission-denied")) return "You don't have permission for that.";
  return err?.message || "Something went wrong.";
}
$("completeForm").onsubmit = async (e) => {
  e.preventDefault();
  const user = auth.currentUser; if (!user || !inviteData) return;
  $("completeBtn").disabled = true; $("completeMsg").textContent = "";
  try {
    const name = $("cName").value.trim();
    await updatePassword(user, $("cPass").value);
    await updateProfile(user, { displayName: name });
    await setDoc(doc(db, "users", user.uid), {
      name, email: user.email, role: inviteData.role, designation: inviteData.designation,
      supervisorId: inviteData.supervisorId || "", phone: $("cPhone").value.trim(),
      employeeId: $("cEmpId").value.trim(), doj: inviteData.doj || "", teamId: teamOf(inviteData), createdAt: serverTimestamp()
    });
    await deleteDoc(doc(db, "invites", String(user.email).toLowerCase())).catch(() => {});
    inviteData = null;
    await loadMe(user);
  } catch (err) { $("completeMsg").textContent = niceErr(err); }
  $("completeBtn").disabled = false;
};
$("logoutBtn").onclick = () => signOut(auth);
$("pendingLogout").onclick = () => signOut(auth);

// Invite link: the invited person opens the emailed link and lands here.
const inviteParam = new URLSearchParams(location.search).get("invite");
let inviteLinkPromise = Promise.resolve();
if (isSignInWithEmailLink(auth, location.href)) {
  const em = inviteParam || window.localStorage.getItem("izocInviteEmail") || prompt("Confirm your email to accept the invite");
  inviteLinkPromise = signInWithEmailLink(auth, em, location.href)
    .then(() => history.replaceState(null, "", location.pathname))
    .catch((err) => { $("authMsg").textContent = "This invite link is expired or already used. Ask for a new invite, or sign in."; console.warn(err); });
}
let inviteData = null;

onAuthStateChanged(auth, async (user) => {
  await inviteLinkPromise;
  unsubs.forEach((u) => u()); unsubs = []; tasks = {}; users = {}; projects = {}; projectDetails = {}; invites = {};
  allTasks = {}; allUsers = {}; allProjects = {}; allDetails = {}; allInvites = {}; teams = {}; fixed.clear();
  if (!user) { me = null; show("authScreen"); return; }
  await loadMe(user);
});

async function loadMe(user) {
  const snap = await getDoc(doc(db, "users", user.uid));
  if (!snap.exists()) {
    const em = String(user.email || "").toLowerCase();
    const inv = em ? await getDoc(doc(db, "invites", em)).catch(() => null) : null;
    if (inv?.exists()) {
      inviteData = inv.data();
      $("inviteFor").textContent = `${user.email} · ${inviteData.designation}`;
      show("inviteScreen"); return;
    }
    show("pendingScreen"); return; // account doc still being created
  }
  me = { uid: user.uid, ...snap.data() };
  if (!["senior", "supervisor", "member"].includes(me.role)) { show("pendingScreen"); return; }
  startApp();
}

// ---------- app ----------
function startApp() {
  show("appScreen");
  viewTeam = isOwner() ? (localStorage.getItem("izocViewTeam") || HOME_TEAM) : teamOf(me);
  renderMe();
  document.querySelectorAll(".staff-only").forEach((el) => el.classList.toggle("hidden", !isStaff()));
  document.querySelectorAll(".senior-only").forEach((el) => el.classList.toggle("hidden", !isSenior()));
  $("teamSwitch").classList.toggle("hidden", !isOwner());
  $("openAccess").classList.toggle("hidden", !canManageAccess());
  applyTabAccess();
  switchTab(firstTab());
  accessKey = JSON.stringify(me.access || {});

  const owner = isOwner(), myTeamId = teamOf(me);
  // Owner loads every team; everyone else only their own team (must match the security rules).
  const scoped = (name) => owner ? collection(db, name) : query(collection(db, name), where("teamId", "==", myTeamId));
  const load = (name, keyed, setRaw) => onSnapshot(scoped(name), (s) => {
    const m = {}; s.forEach((d) => (m[d.id] = keyed(d)));
    setRaw(m); if (owner) backfill(name, m);
    applyView(); scheduleRender();
  }, (err) => console.warn(name, err));

  unsubs.push(onSnapshot(collection(db, "teams"), (s) => {
    teams = {}; s.forEach((d) => (teams[d.id] = { id: d.id, ...d.data() }));
    if (owner && !teams[HOME_TEAM]) setDoc(doc(db, "teams", HOME_TEAM), { name: "Team Arsalan", createdAt: serverTimestamp() }).catch(() => {});
    if (owner && viewTeam !== HOME_TEAM && Object.keys(teams).length && !teams[viewTeam]) setView(HOME_TEAM);
    renderTeamSwitch(); renderMe();
  }));
  unsubs.push(load("users", (d) => ({ uid: d.id, ...d.data() }), (m) => {
    allUsers = m;
    if (allUsers[me.uid]) me = { ...me, ...allUsers[me.uid] };
    if (!isStaff() && accessKey !== null && JSON.stringify(me.access || {}) !== accessKey) { toast("Your access was updated"); setTimeout(() => location.reload(), 1200); }
    renderMe();
  }));
  unsubs.push(load("projects", (d) => ({ id: d.id, ...d.data() }), (m) => (allProjects = m)));
  if (isSenior()) unsubs.push(load("invites", (d) => d.data(), (m) => (allInvites = m)));
  if (isStaff() || pageAcc("projects") !== "none") unsubs.push(load("projectDetails", (d) => d.data(), (m) => (allDetails = m)));
  unsubs.push(clearCredSubs);

  // Task queries must match the security rules.
  const col = collection(db, "tasks");
  const qs = owner
    ? [col]
    : isSenior()
      ? [query(col, where("teamId", "==", myTeamId))]
      : isSup()
        ? [query(col, where("supervisorId", "==", me.uid)), query(col, where("managerIds", "array-contains", me.uid)), query(col, where("assigneeId", "==", me.uid)), query(col, where("assigneeIds", "array-contains", me.uid))]
        : [query(col, where("assigneeId", "==", me.uid)), query(col, where("assigneeIds", "array-contains", me.uid))];
  const buckets = qs.map(() => ({}));
  setupNotifications();
  qs.forEach((q, i) => unsubs.push(onSnapshot(q, (s) => {
    buckets[i] = {}; s.forEach((d) => (buckets[i][d.id] = { id: d.id, ...d.data() }));
    notifyNewAssignments(s);
    allTasks = Object.assign({}, ...buckets);
    if (owner) backfill("tasks", allTasks);
    applyView(); scheduleRender();
  }, (err) => toast(niceErr(err)))));

  // refresh running timers every minute
  unsubs.push(((h) => () => clearInterval(h))(setInterval(() => { if (!inlineActive && !document.activeElement?.classList?.contains("inl")) renderTasks(); }, 60000)));
}

let accessKey = null;
function tabVisible(tab) {
  if (tab === "team") return isSenior();
  if (tab === "creds") return isStaff() || Object.values(me?.access?.creds || {}).some((v) => v !== "none");
  if (tab === "ongoing") return isSenior() || (!isStaff() && pageAcc("ongoing") !== "none");
  if (tab === "projects") return isStaff() || pageAcc("projects") !== "none";
  if (isStaff()) return true;
  return pageAcc(tab) !== "none";
}
function applyTabAccess() { document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("hidden", !tabVisible(b.dataset.tab))); }
function firstTab() { return [...document.querySelectorAll(".tab")].map((b) => b.dataset.tab).find(tabVisible) || "tasks"; }

// ---------- teams: view filter, switcher, one-time tagging of old data ----------
function applyView() {
  const pick = (m) => Object.fromEntries(Object.entries(m).filter(([, x]) => teamOf(x) === viewTeam));
  users = pick(allUsers); projects = pick(allProjects); tasks = pick(allTasks);
  projectDetails = pick(allDetails); invites = pick(allInvites);
}
function setView(id) {
  viewTeam = id; localStorage.setItem("izocViewTeam", id);
  ["fProject", "fPerson"].forEach((f) => ($(f).value = ""));
  projSynced = false; mgrSyncKey = "";
  applyView(); renderTeamSwitch(); renderMe(); renderAll();
}
function renderTeamSwitch() {
  const name = teamName(viewTeam);
  $("brandName").textContent = name; document.title = name;
  if (!isOwner()) return;
  const list = Object.values(teams).sort((a, b) => (a.id === HOME_TEAM ? -1 : b.id === HOME_TEAM ? 1 : (a.name || "").localeCompare(b.name || "")));
  $("teamSel").innerHTML = list.map((t) => `<option value="${esc(t.id)}" ${t.id === viewTeam ? "selected" : ""}>${esc(t.name || t.id)}</option>`).join("")
    + `<option value="__new">+ New team…</option><option value="__rename">✎ Rename this team…</option>`;
}
$("teamSel").onchange = async (e) => {
  const v = e.target.value;
  try {
    if (v === "__new") {
      const name = (prompt("New team name (e.g. Team Abdul Basit):") || "").trim().slice(0, 60);
      if (name) { const r = await addDoc(collection(db, "teams"), { name, createdBy: me.uid, createdAt: serverTimestamp() }); setView(r.id);
        toast(`${name} created. Open the Team tab to invite its Senior Supervisor.`); return; }
    } else if (v === "__rename") {
      const name = (prompt("Team name:", teamName(viewTeam)) || "").trim().slice(0, 60);
      if (name) { await setDoc(doc(db, "teams", viewTeam), { name }, { merge: true }); toast("Team renamed"); }
    } else { setView(v); return; }
  } catch (err) { toast(niceErr(err)); }
  renderTeamSwitch();
};
// Old records were made before teams existed: the owner tags them as Team Arsalan once.
const fixed = new Set();
function backfill(name, m) {
  Object.entries(m).forEach(([id, x]) => {
    if (x.teamId || fixed.has(name + "/" + id)) return;
    fixed.add(name + "/" + id);
    updateDoc(doc(db, name, id), { teamId: HOME_TEAM }).catch((err) => console.warn("tag", name, id, err));
  });
}

document.querySelectorAll(".tab").forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));
function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  document.querySelectorAll(".tabpane").forEach((p) => p.classList.toggle("hidden", p.id !== "tab-" + tab));
  $("taskToolbar").classList.toggle("hidden", !["tasks", "ongoing", "completed"].includes(tab));
  $("fStatus").classList.toggle("hidden", tab !== "tasks");
  $("newTaskBtn").classList.toggle("hidden", !["tasks", "ongoing"].includes(tab) || !isStaff());
  if (tab === "creds") { if (!$("credSearch").dataset.typed) $("credSearch").value = ""; credsWanted = true; syncCredSubs(); renderCreds(); }
}

function renderAll() { syncProjectNames(); syncTaskManagers(); fillFilters(); renderTasks(); renderDashboard(); renderProjects(); renderTeam(); syncCredSubs(); renderCreds(); }

// people this user may assign to
function assignableUsers() {
  const active = Object.values(users).filter((u) => ["senior", "supervisor", "member"].includes(u.role));
  if (isSenior()) return active;
  if (isSup()) return active.filter((u) => u.uid === me.uid || managersOf(u.uid).includes(me.uid));
  return [];
}
// an officer can be managed by two people: main (supervisorId) + second (coSupervisorId)
function managersOf(uid) {
  const u = users[uid];
  if (!u) return [];
  if (Array.isArray(u.managerIds)) return u.managerIds.filter(Boolean);
  if (desigOf(u) !== "Ecommerce Officer") return [];
  return [u.supervisorId, u.coSupervisorId].filter(Boolean);
}
// ---------- checkbox multi-select (compact button + floating list) ----------
function mselLabel(ids, empty = "– choose –") {
  const n = ids.map(userName).filter(Boolean);
  return n.length ? esc(n[0]) + (n.length > 1 ? ` <span class="msel-more">+${n.length - 1}</span>` : "") : `<span class="muted">${empty}</span>`;
}
function mselBtn(key, ids, can = true, empty) {
  const title = esc(ids.map(userName).join(", "));
  return can ? `<button type="button" class="msel-btn" data-msel="${esc(key)}" title="${title}">${mselLabel(ids, empty)}<span class="msel-caret">▾</span></button>`
    : `<span title="${title}">${mselLabel(ids, "—")}</span>`;
}
let mselOpen = null; // { pop, onDone }
function closeMsel() { if (!mselOpen) return; const m = mselOpen; mselOpen = null; m.pop.remove(); inlineActive = false; m.onDone?.(); if (needRender) scheduleRender(); }
function openMsel(btn, options, selected, onChange, onDone) {
  closeMsel();
  const host = btn.closest("dialog") || document.body;
  const pop = document.createElement("div"); pop.className = "msel-pop";
  const chosen = new Set(selected);
  pop.innerHTML = `<input class="msel-search" placeholder="Search…" />` + options.map(([v, l, sub]) =>
    `<label class="msel-item"><input type="checkbox" value="${esc(v)}" ${chosen.has(v) ? "checked" : ""}/> <span>${esc(l)}${sub ? ` <small class="muted">${esc(sub)}</small>` : ""}</span></label>`).join("")
    + (options.length ? "" : `<div class="muted small">No one available.</div>`);
  host.appendChild(pop);
  const r = btn.getBoundingClientRect(), hr = host === document.body ? { left: 0, top: 0 } : host.getBoundingClientRect();
  pop.style.position = host === document.body ? "fixed" : "absolute";
  const left = Math.min(r.left, window.innerWidth - 270);
  pop.style.left = (left - hr.left + (host === document.body ? 0 : host.scrollLeft)) + "px";
  const below = r.bottom + 4, h = Math.min(320, 40 + options.length * 34);
  const top = below + h > window.innerHeight ? Math.max(8, r.top - h - 4) : below;
  pop.style.top = (top - hr.top + (host === document.body ? 0 : host.scrollTop)) + "px";
  inlineActive = true;
  mselOpen = { pop, onDone };
  pop.querySelector(".msel-search").oninput = (e) => { const q = e.target.value.toLowerCase();
    pop.querySelectorAll(".msel-item").forEach((l) => l.classList.toggle("hidden", !l.textContent.toLowerCase().includes(q))); };
  pop.addEventListener("change", () => {
    const ids = [...pop.querySelectorAll("input[type=checkbox]:checked")].map((c) => c.value);
    onChange(ids);
  });
  setTimeout(() => pop.querySelector(".msel-search").focus(), 0);
}
document.addEventListener("mousedown", (e) => { if (mselOpen && !mselOpen.pop.contains(e.target) && !e.target.closest(".msel-btn")) closeMsel(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && mselOpen) { e.preventDefault(); closeMsel(); } });
// a task can have several people on it (one shared row, one shared timer)
const assigneesOf = (t) => (Array.isArray(t?.assigneeIds) && t.assigneeIds.length ? t.assigneeIds : [t?.assigneeId]).filter(Boolean);
const isAssignee = (t, uid = me?.uid) => assigneesOf(t).includes(uid);
function managerIdsFor(assigneeId, supId, assignerId) {
  const ids = Array.isArray(assigneeId) ? assigneeId : [assigneeId];
  const extra = [assignerId].filter((x) => x && users[x]?.role === "supervisor");
  return [...new Set([supId, ...ids.flatMap(managersOf), ...extra].filter(Boolean))];
}
function assigneeFields(ids, assignerId) {
  const supId = supervisorFor(ids[0]);
  return { assigneeIds: ids, assigneeId: ids[0], supervisorId: supId, managerIds: managerIdsFor(ids, supId, assignerId) };
}
const canManageTask = (t) => isSenior() || (isSup() && (t.supervisorId === me.uid || (t.managerIds || []).includes(me.uid)));
let mgrSyncKey = "";
function syncTaskManagers() {
  if (!isSenior() || !Object.keys(users).length) return;
  const key = Object.values(users).map((u) => u.uid + managersOf(u.uid).join(",")).join("|") + Object.keys(tasks).length;
  if (key === mgrSyncKey) return; mgrSyncKey = key;
  Object.values(tasks).forEach((t) => {
    const want = managerIdsFor(assigneesOf(t), t.supervisorId, t.assignedById);
    const have = t.managerIds || [];
    if (want.length !== have.length || want.some((x) => !have.includes(x)))
      updateDoc(doc(db, "tasks", t.id), { managerIds: want }).catch(() => {});
  });
}
const activeProjects = () => Object.values(projects).filter((p) => p.active !== false).sort((a, b) => a.name.localeCompare(b.name));

function setOptions(sel, items, first) {
  const cur = sel.value;
  sel.innerHTML = (first ? `<option value="">${first}</option>` : "") +
    items.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
}
function fillFilters() {
  setOptions($("fProject"), Object.values(projects).sort((a, b) => a.name.localeCompare(b.name)).map((p) => [p.id, projLabel(p.id)]), "All projects");
  const people = isSenior() ? Object.values(users).filter((u) => u.role !== "pending") : assignableUsers();
  setOptions($("fPerson"), people.sort((a, b) => a.name.localeCompare(b.name)).map((u) => [u.uid, u.name]), "All people");
}
["fProject", "fPerson", "fStatus", "fFrom", "fTo"].forEach((id) => ($(id).onchange = renderTasks));
$("doneSearch").oninput = () => renderDone();
function projName(d) { return String(d?.clientName || "").trim() || String(d?.llcName || "").trim(); }
let projSynced = false;
function syncProjectNames() {
  if (projSynced || !(isStaff() || pageAcc("projects") === "edit") || !Object.keys(projectDetails).length || !Object.keys(projects).length) return;
  projSynced = true;
  Object.values(projects).forEach((p) => {
    const d = projectDetails[p.id] || {}, n = projName(d), upd = {};
    if (n && n !== p.name) upd.name = n;
    if ((d.clientName || "") !== (p.clientName || "")) upd.clientName = d.clientName || "";
    if ((d.llcName || "") !== (p.storeName || "")) upd.storeName = d.llcName || "";
    if (Object.keys(upd).length) updateDoc(doc(db, "projects", p.id), upd).catch(() => {});
  });
}
function projLabel(pid) {
  const p = projects[pid]; const c = projectDetails[pid]?.clientName;
  return (c ? c + " · " : "") + (p?.name || "");
}

function filteredTasks(mode = "open") {
  const p = $("fProject").value, who = $("fPerson").value, st = mode === "open" ? $("fStatus").value : "";
  const from = $("fFrom").value ? new Date(ptDayStart($("fFrom").value)) : null;
  const to = $("fTo").value ? new Date(ptDayEnd($("fTo").value)) : null;
  return Object.values(tasks).filter((t) => {
    if (p && t.projectId !== p) return false;
    if (who && !isAssignee(t, who)) return false;
    if (mode === "open" && t.status === "Completed" && !isOngoing(t)) return false;
    if (mode === "done" && (t.status !== "Completed" || isOngoing(t))) return false;
    if (mode === "open" && isOngoing(t) && t.status === "Completed") { /* ongoing never completes */ }
    if (st === "__ongoing" && !isOngoing(t)) return false;
    if (st && st !== "__ongoing" && t.status !== st) return false;
    const a = toDate(mode === "done" ? t.completedAt : t.assignedAt);
    if (from && a && a < from) return false;
    if (to && a && a > to) return false;
    return true;
  }).sort((a, b) => {
    if (mode === "done") return (toDate(b.completedAt)?.getTime() || 0) - (toDate(a.completedAt)?.getTime() || 0);
    const order = { "In Progress": 0, "Not Started": 1, "On Hold": 2, "Completed": 3 };
    return ((isOngoing(b) ? 1 : 0) - (isOngoing(a) ? 1 : 0)) || (order[a.status] - order[b.status]) || ((toDate(b.assignedAt)?.getTime() || 0) - (toDate(a.assignedAt)?.getTime() || 0));
  });
}

function renderTasks() {
  if (!me) return;
  if (inlineActive || inlFocused()) { needRender = true; return; }
  const list = filteredTasks("open");
  const splitOg = isSenior() || (!isStaff() && pageAcc("ongoing") !== "none");
  renderDone();
  const projOpts = activeProjects().map((p) => [p.id, projects[p.id].name]);
  const peopleOpts = assignableUsers().sort((a, b) => a.name.localeCompare(b.name)).map((u) => [u.uid, u.name]);
  const row = (t) => {
    const og = isOngoing(t);
    const mine = isAssignee(t) && (isStaff() || pageAcc(og && splitOg ? "ongoing" : "tasks") === "edit");
    const canManage = canManageTask(t);
    const pOpts = projOpts.some(([v]) => v === t.projectId) ? projOpts : [[t.projectId, projects[t.projectId]?.name || t.projectName || "(removed)"], ...projOpts];
    const uOpts = peopleOpts.some(([v]) => v === t.assigneeId) ? peopleOpts : [[t.assigneeId, userName(t.assigneeId)], ...peopleOpts];
    const stOpts = og ? [["Not Started", "Assigned"], ["In Progress", "In Progress"]] : [["Not Started", "Assigned"], ["In Progress", "In Progress"], ["Completed", "Completed"]];
    if (t.status === "On Hold") stOpts.splice(1, 0, ["On Hold", "On Hold"]);
    const btns = [["history", "History"]];
    if (canManage) btns.push(["delete", "Delete"]);
    return `<tr class="${isOverdue(t) ? "overdue" : ""} ${og ? "ongoing" : ""}">
      <td class="title-cell"><b>${ed("task", t.id, "title", t.title, null, "text", canManage)}</b>
        <div class="desc">${ed("task", t.id, "desc", t.desc, t.desc ? esc(t.desc) : '<span class="ph">Add details</span>', "textarea", canManage)}</div>
        <div class="desc">📝 ${ed("task", t.id, "notes", t.notes, t.notes ? esc(t.notes) : '<span class="ph">Add note</span>', "textarea", canManage || mine)}</div></td>
      <td>${sel("task", t.id, "projectId", t.projectId, pOpts, canManage)}</td>
      <td>${mselBtn("asg:" + t.id, assigneesOf(t), canManage)}<div class="small muted">by ${esc(userName(t.assignedById))}</div></td>
      <td>${og ? "" : dateInl("task", t.id, "due", t.due, canManage)}${isOverdue(t) ? '<div class="od-wrap"><span class="badge s-overdue">Overdue</span></div>' : ""}</td>
      <td>${canManage ? sel("task", t.id, "recurrence", t.recurrence || "", [["", "One-time"], ["Daily", "Ongoing · Daily"], ["Weekly", "Ongoing · Weekly"], ["Monthly", "Ongoing · Monthly"]], true, `data-og="${og ? 1 : 0}"`)
        : og ? `<span class="badge s-ongoing">Ongoing · ${esc(t.recurrence)}</span>` : '<span class="muted small">One-time</span>'}</td>
      <td>${fmtDT(t.assignedAt)}</td>
      <td>${timerCell(t, mine, canManage)}</td>
      <td>${og ? `<span class="est">Est. ${ed("task", t.id, "estimate", t.estimate, null, "text", canManage)}</span>` : fmtDur(workMs(t))}</td>
      <td><div class="actions">${btns.map(([a, l]) => `<button class="secondary small-btn" data-act="${a}" data-id="${t.id}">${l}</button>`).join("")}</div></td>
    </tr>`;
  };
  const pend = splitOg ? list.filter((t) => !isOngoing(t)) : list;
  const ong = splitOg ? list.filter((t) => isOngoing(t)) : [];
  $("taskEmpty").classList.toggle("hidden", pend.length > 0);
  $("taskTable").querySelector("tbody").innerHTML = pend.map(row).join("");
  $("ongoingEmpty").classList.toggle("hidden", ong.length > 0);
  $("ongoingTable").querySelector("tbody").innerHTML = ong.map(row).join("");
  tickTimers();
}
// ongoing tasks: work logged today (Pacific) from completed sessions
function todayLoggedMs(t) {
  const d = ptToday();
  return (t.history || []).filter((h) => h.day === d && h.ms).reduce((s, h) => s + h.ms, 0);
}
function timerCell(t, mine, canManage) {
  const og = isOngoing(t);
  const can = mine || canManage;
  const logged = og ? todayLoggedMs(t) : 0;
  const started = og ? (logged ? `<div class="tm-start">Today: ${fmtDur(logged)} logged</div>` : "")
    : t.startedAt ? `<div class="tm-start">Started ${fmtDT(t.startedAt)}</div>` : "";
  if (t.status === "In Progress" && (t.lastResumeAt || !og)) {
    const base = t.workMs || 0, res = t.lastResumeAt ? toDate(t.lastResumeAt).getTime() : nowMs();
    return `<div class="tm">${can ? `<div class="tm-btns"><button class="btn-pause" data-act="hold" data-id="${t.id}" title="Pause the timer (break)">❚❚ Pause</button><button class="btn-complete" data-act="complete" data-id="${t.id}">✓ Complete</button></div>` : `<span class="badge ${statusClass(t.status)}">In Progress</span>`}
      <span class="live-timer" data-base="${base}" data-res="${res}">${clock(base + nowMs() - res)}</span>${started}</div>`;
  }
  const paused = t.workMs ? `<span class="live-timer paused">${clock(t.workMs)}</span>` : "";
  return `<div class="tm">${can ? `<button class="btn-start" data-act="start" data-id="${t.id}">▶ ${t.workMs ? "Resume" : "Start"}</button>` : `<span class="badge ${statusClass(t.status)}">${esc(stLabel(t.status))}</span>`}${paused}${started}</div>`;
}
function clock(ms) { const s = Math.max(0, Math.floor(ms / 1000)); const p = (n) => String(n).padStart(2, "0"); return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`; }
function tickTimers() { document.querySelectorAll(".live-timer:not(.paused)").forEach((el) => { el.textContent = clock(Number(el.dataset.base) + nowMs() - Number(el.dataset.res)); }); }
setInterval(tickTimers, 1000);

function renderDone() {
  const q = $("doneSearch").value.trim().toLowerCase();
  const hay = (t) => [shortId(t.id), t.title, t.desc, t.notes, projects[t.projectId]?.name, t.projectName, projLabel(t.projectId),
    assigneesOf(t).map(userName).join(" "), userName(t.assignedById), t.priority, t.due].join(" ").toLowerCase();
  const list = filteredTasks("done").filter((t) => !q || q.split(/\s+/).every((w) => hay(t).includes(w)));
  $("doneEmpty").classList.toggle("hidden", list.length > 0);
  $("doneEmpty").textContent = q ? `No completed tasks match "${$("doneSearch").value.trim()}".` : "No completed tasks for these filters.";
  $("doneTable").querySelector("tbody").innerHTML = list.map((t) => {
    const canManage = canManageTask(t);
    const late = t.due && toDate(t.completedAt) && toDate(t.completedAt).getTime() > ptDayEnd(t.due);
    return `<tr>
      <td>${shortId(t.id)}</td>
      <td class="title-cell"><b>${esc(t.title)}</b>${t.desc ? `<div class="desc">${esc(t.desc)}</div>` : ""}${t.notes ? `<div class="desc">📝 ${esc(t.notes)}</div>` : ""}</td>
      <td>${esc(projects[t.projectId]?.name || t.projectName || "")}</td>
      <td>${esc(assigneesOf(t).map(userName).join(", "))}<div class="small muted">by ${esc(userName(t.assignedById))}</div></td>
      <td>${esc(t.due || "")}</td>
      <td>${fmtDT(t.assignedAt)}</td><td>${fmtDT(t.startedAt)}</td><td>${fmtDT(t.completedAt)}</td>
      <td><b>${fmtDur(workMs(t))}</b></td>
      <td>${!t.due ? "" : late ? '<span class="badge s-overdue">Late</span>' : '<span class="badge s-completed">On time</span>'}</td>
      <td><div class="actions"><button class="secondary small-btn" data-act="history" data-id="${t.id}">History</button>
        ${canManage ? `<button class="secondary small-btn" data-act="reopen" data-id="${t.id}">Reopen</button>
        <button class="secondary small-btn" data-act="delete" data-id="${t.id}">Delete</button>` : ""}</div></td>
    </tr>`;
  }).join("");
}

$("doneTable").onclick = (e) => $("taskTable").onclick(e);
$("ongoingTable").onclick = (e) => $("taskTable").onclick(e);
$("taskTable").onclick = async (e) => {
  const b = e.target.closest("button[data-act]"); if (!b) return;
  const t = tasks[b.dataset.id]; if (!t) return;
  const act = b.dataset.act;
  try {
    if (act === "start") await changeStatus(t, "In Progress");
    if (act === "hold") await changeStatus(t, "On Hold");
    if (act === "complete") await changeStatus(t, "Completed");
    if (act === "reopen") await changeStatus(t, "In Progress");
    if (act === "history") showHistory(t);
    if (act === "edit") openTaskModal(t);
    if (act === "note") {
      const n = prompt("Note for this task:", t.notes || "");
      if (n !== null) await updateDoc(doc(db, "tasks", t.id), {
        notes: n, updatedAt: serverTimestamp(),
        history: arrayUnion({ at: Timestamp.fromMillis(nowMs()), by: me.uid, action: "Note updated" })
      });
    }
    if (act === "delete" && confirm(`Delete "${t.title}"? This can't be undone.`)) {
      await deleteDoc(doc(db, "tasks", t.id)); toast("Task deleted");
    }
  } catch (err) { toast(niceErr(err)); }
};

async function changeStatus(t, status) {
  const now = Timestamp.fromMillis(nowMs());
  if (isOngoing(t) && status === "Completed") {
    // ongoing task: log this session's time for today (Pacific) and stay on the list
    let ms = t.workMs || 0;
    if (t.status === "In Progress" && t.lastResumeAt) ms += now.toMillis() - toDate(t.lastResumeAt).getTime();
    const day = ptToday();
    await updateDoc(doc(db, "tasks", t.id), {
      status: "Not Started", workMs: 0, lastResumeAt: null, updatedAt: serverTimestamp(),
      history: arrayUnion({ at: now, by: me.uid, day, ms, action: `Completed for ${fmtDay(day)} · worked ${fmtDur(ms) || "0m"}` })
    });
    toast(`Logged ${fmtDur(ms) || "0m"} for today`); return;
  }
  const upd = { status, updatedAt: serverTimestamp() };
  let work = t.workMs || 0;
  if (t.status === "In Progress" && t.lastResumeAt) work += now.toMillis() - toDate(t.lastResumeAt).getTime();
  upd.workMs = work;
  if (status === "In Progress") {
    upd.lastResumeAt = serverTimestamp();
    if (!t.startedAt) upd.startedAt = serverTimestamp();
    if (t.status === "Completed") upd.completedAt = null;
  } else {
    upd.lastResumeAt = null;
  }
  if (status === "Completed") upd.completedAt = serverTimestamp();
  upd.history = arrayUnion({ at: now, by: me.uid, action: `${stLabel(t.status)} → ${stLabel(status)}` });
  await updateDoc(doc(db, "tasks", t.id), upd);
  toast(status === "Completed" ? "Completed · moved to Completed page" : `Marked ${stLabel(status)}`);
}

function showHistory(t) {
  $("historyTitle").textContent = `History · ${t.title}`;
  const h = [...(t.history || [])].sort((a, b) => toDate(a.at) - toDate(b.at));
  $("historyList").innerHTML = h.length
    ? h.map((x) => `<li><span>${esc(String(x.action).replace(/Not Started/g, "Assigned"))}</span><span class="small muted">${esc(userName(x.by))} · ${fmtDT(x.at)}</span></li>`).join("")
    : `<li class="muted">No history yet.</li>`;
  $("historyModal").showModal();
}
$("historyClose").onclick = () => $("historyModal").close();

// "Managed by" checkbox list in Team tab
$("teamTable").addEventListener("click", (e) => {
  const b = e.target.closest(".msel-btn[data-msel^='mgr:']"); if (!b) return;
  if (mselOpen) { closeMsel(); return; }
  const uid = b.dataset.msel.slice(4);
  const pool = Object.values(users).filter((x) => x.role !== "pending" && x.uid !== uid).sort((a, c) => a.name.localeCompare(c.name))
    .map((x) => [x.uid, x.name, desigOf(x) + (x.role === "member" ? " · Task Access" : "")]);
  let ids = managersOf(uid);
  openMsel(b, pool, ids, (next) => { ids = next; b.innerHTML = mselLabel(ids) + '<span class="msel-caret">▾</span>'; },
    () => updateDoc(doc(db, "users", uid), { managerIds: ids, supervisorId: ids[0] || "", coSupervisorId: "" }).catch((err) => toast(niceErr(err))));
});

// "Assigned to" checkbox list in task tables: everyone ticked shares this one task
document.addEventListener("click", (e) => {
  const b = e.target.closest(".msel-btn[data-msel^='asg:']"); if (!b) return;
  if (mselOpen) { closeMsel(); return; }
  const t = tasks[b.dataset.msel.slice(4)]; if (!t) return;
  const cur = assigneesOf(t);
  const opts = assignableUsers().sort((a, c) => a.name.localeCompare(c.name)).map((u) => [u.uid, u.name, u.designation || ROLE_LABEL[u.role]]);
  cur.forEach((id) => { if (!opts.some(([v]) => v === id)) opts.unshift([id, userName(id), ""]); });
  let ids = [...cur];
  const draw = (x) => (b.innerHTML = mselLabel(x, "– choose –") + '<span class="msel-caret">▾</span>');
  openMsel(b, opts, ids, (next) => { ids = next; draw(ids); },
    async () => {
      if (!ids.length) { draw(cur); toast("At least one person must stay on the task."); return; }
      if (ids.length === cur.length && ids.every((x) => cur.includes(x))) { draw(cur); return; }
      try {
        await updateDoc(doc(db, "tasks", t.id), { ...assigneeFields(ids, t.assignedById), updatedAt: serverTimestamp(),
          history: arrayUnion({ at: Timestamp.fromMillis(nowMs()), by: me.uid, action: `Assigned to ${ids.map(userName).join(", ")}` }) });
        toast("Assignees updated");
      } catch (err) { draw(cur); toast(niceErr(err)); }
    });
});

// ---------- task modal ----------
let taskAssignees = [];
function drawAssigneeBtn() { $("tAssigneeBtn").innerHTML = mselLabel(taskAssignees, "– choose people –") + '<span class="msel-caret">▾</span>';
  $("tAssigneeBtn").title = taskAssignees.map(userName).join(", "); }
$("tAssigneeBtn").onclick = (e) => {
  if (mselOpen) { closeMsel(); return; }
  const opts = assignableUsers().sort((a, b) => a.name.localeCompare(b.name)).map((u) => [u.uid, u.name, u.designation || ROLE_LABEL[u.role]]);
  openMsel(e.currentTarget, opts, taskAssignees, (ids) => { taskAssignees = ids; drawAssigneeBtn(); });
};
$("newTaskBtn").onclick = () => openTaskModal(null);
$("taskCancel").onclick = () => $("taskModal").close();
function openTaskModal(t) {
  editingTaskId = t?.id || null;
  $("taskModalTitle").textContent = t ? "Edit task" : "New task";
  setOptions($("tProject"), activeProjects().map((p) => [p.id, projLabel(p.id)]), null);
  if (!activeProjects().length) { toast("Add a project first (Projects tab)."); return; }
  $("tTitle").value = t?.title || ""; $("tDesc").value = t?.desc || "";
  if (t) { $("tProject").value = t.projectId; } taskAssignees = t ? assigneesOf(t) : []; drawAssigneeBtn();
  $("tDue").value = t?.due || ""; $("tNotes").value = t?.notes || "";
  $("tType").value = t?.recurrence || ""; $("tEst").value = t?.estimate || ""; syncTaskType();
  $("taskModal").showModal();
}
function syncTaskType() {
  const og = !!$("tType").value;
  $("tEstWrap").classList.toggle("hidden", !og);
  $("tDue").disabled = og;
}
$("tType").onchange = syncTaskType;
function supervisorFor(assigneeId) {
  const a = users[assigneeId];
  if (desigOf(a) === "Ecommerce Officer" && a.supervisorId) return a.supervisorId;
  return me.uid; // assigning to a supervisor or to yourself: the assigner manages it
}
$("taskForm").onsubmit = async (e) => {
  e.preventDefault();
  if (!taskAssignees.length) { toast("Choose at least one person."); return; }
  const projectId = $("tProject").value;
  const people = [...taskAssignees];
  const old = editingTaskId ? tasks[editingTaskId] : null;
  const data = {
    title: $("tTitle").value.trim(), desc: $("tDesc").value.trim(), projectId,
    projectName: projects[projectId]?.name || "", ...assigneeFields(people, old ? old.assignedById : me.uid),
    priority: $("tType").value ? "High" : (old?.priority || "Medium"), due: $("tType").value ? "" : $("tDue").value,
    notes: $("tNotes").value.trim(), recurrence: $("tType").value, estimate: $("tType").value ? $("tEst").value.trim() : "",
    updatedAt: serverTimestamp()
  };
  const names = people.map(userName).join(", ");
  try {
    if (old) {
      const same = people.length === assigneesOf(old).length && people.every((x) => assigneesOf(old).includes(x));
      data.history = arrayUnion({ at: Timestamp.fromMillis(nowMs()), by: me.uid, action: same ? "Edited" : `Edited · assigned to ${names}` });
      await updateDoc(doc(db, "tasks", editingTaskId), data);
      toast("Task updated");
    } else {
      await addDoc(collection(db, "tasks"), {
        ...data, teamId: viewTeam, status: "Not Started", assignedById: me.uid, assignedAt: serverTimestamp(),
        startedAt: null, completedAt: null, workMs: 0, lastResumeAt: null,
        history: [{ at: Timestamp.fromMillis(nowMs()), by: me.uid, action: `Assigned to ${names}` }]
      });
      toast(people.length > 1 ? `Task assigned to ${names}` : "Task assigned");
    }
    $("taskModal").close();
  } catch (err) { toast(niceErr(err)); }
};

// ---------- dashboard ----------
function renderDashboard() {
  if (!me) return;
  const all = Object.values(tasks);
  const weekAgo = nowMs() - 7 * 86400000;
  const done7 = all.filter((t) => t.status === "Completed" && toDate(t.completedAt)?.getTime() > weekAgo);
  const doneAll = all.filter((t) => t.status === "Completed");
  const avg = doneAll.length ? doneAll.reduce((s, t) => s + workMs(t), 0) / doneAll.length : 0;
  const kpi = [
    ["Open tasks", all.filter((t) => t.status !== "Completed").length],
    ["In progress", all.filter((t) => t.status === "In Progress").length],
    ["Completed (7 days)", done7.length],
    ["Overdue", all.filter(isOverdue).length],
    ["Avg time / task", fmtDur(avg) || "–"]
  ];
  const tone = { "Overdue": "red", "Completed (7 days)": "green" };
  $("kpis").innerHTML = kpi.map(([l, n]) => `<div class="card glass ${tone[l] || ""}"><div class="num">${n}</div><div class="lbl">${l}</div></div>`).join("");

  const people = {};
  all.forEach((t) => assigneesOf(t).forEach((id) => (people[id] ??= []).push(t)));
  $("byPerson").querySelector("tbody").innerHTML = Object.entries(people)
    .sort((a, b) => userName(a[0]).localeCompare(userName(b[0])))
    .map(([uid, ts]) => {
      const c = (s) => ts.filter((t) => t.status === s).length;
      const done = ts.filter((t) => t.status === "Completed");
      const a = done.length ? done.reduce((s, t) => s + workMs(t), 0) / done.length : 0;
      const od = ts.filter(isOverdue).length;
      return `<tr><td>${esc(userName(uid))}</td><td>${esc(users[uid]?.designation || ROLE_LABEL[users[uid]?.role] || "")}</td><td>${esc(managersOf(uid).map(userName).join(", "))}</td>
        <td>${c("Not Started")}</td><td>${c("In Progress")}</td><td>${c("On Hold")}</td>
        <td>${ts.filter((t) => t.status === "Completed" && toDate(t.completedAt)?.getTime() > weekAgo).length}</td>
        <td>${fmtDur(a) || "–"}</td><td>${od ? `<span class="badge s-overdue">${od}</span>` : 0}</td></tr>`;
    }).join("");

  const byProj = {};
  all.forEach((t) => (byProj[t.projectId] ??= []).push(t));
  $("byProject").querySelector("tbody").innerHTML = Object.entries(byProj)
    .map(([pid, ts]) => `<tr><td>${esc(projects[pid]?.name || ts[0].projectName)}</td><td>${ts.length}</td>
      <td>${ts.filter((t) => t.status !== "Completed").length}</td><td>${ts.filter((t) => t.status === "Completed").length}</td>
      <td>${ts.filter(isOverdue).length}</td><td>${fmtDur(ts.reduce((s, t) => s + workMs(t), 0)) || "–"}</td></tr>`).join("");

  $("overdueTable").querySelector("tbody").innerHTML = all.filter(isOverdue)
    .sort((a, b) => a.due.localeCompare(b.due))
    .map((t) => `<tr class="overdue"><td>${esc(t.title)}</td><td>${esc(projects[t.projectId]?.name || t.projectName)}</td>
      <td>${esc(assigneesOf(t).map(userName).join(", "))}</td><td>${esc(t.due)}</td><td>${esc(stLabel(t.status))}</td></tr>`).join("")
    || `<tr><td colspan="5" class="muted">Nothing overdue 🎉</td></tr>`;
}

// ---------- projects ----------
// Business details (client, brand, LLC, type, revenue, manager) live in projectDetails/{id},
// which only supervisors and the senior can read. Officers only see project names.
let editingProjectId = null;
$("newProjectBtn").onclick = () => openProjectModal(null);
$("projectCancel").onclick = () => $("projectModal").close();
const desigOf = (u) => u?.designation || (u?.role === "senior" ? "Senior Supervisor" : u?.role === "supervisor" ? "Supervisor" : u?.role === "member" ? "Ecommerce Officer" : "");
const supervisorsList = () => Object.values(users).filter((u) => u.role !== "pending" && ["Supervisor", "Senior Supervisor"].includes(desigOf(u)))
  .sort((a, b) => a.name.localeCompare(b.name));
const clientKey = (n) => String(n || "").trim().toLowerCase();

function openProjectModal(p) {
  editingProjectId = p?.id || null;
  const d = (p && projectDetails[p.id]) || {};
  $("projectModalTitle").textContent = p ? "Edit project" : "New project";
  $("clientList").innerHTML = [...new Set(Object.values(projectDetails).map((x) => x.clientName).filter(Boolean))]
    .map((c) => `<option value="${esc(c)}">`).join("");
  setOptions($("pManager"), supervisorsList().map((u) => [u.uid, u.name]), "– choose –");
  $("pClient").value = d.clientName || ""; $("pClientEmail").value = d.clientEmail || "";
  $("pClientId").value = d.clientId || ""; $("pDoj").value = d.doj || ""; $("pNum").value = d.numProjects ?? "";
  $("pLlc").value = d.llcName || "";
  $("pRevenue").value = d.revenue ?? "";
  $("pManager").value = d.managerId || (isSup() ? me.uid : "");
  $("clientLimitMsg").textContent = "";
  $("projectModal").showModal();
}
$("projectForm").onsubmit = async (e) => {
  e.preventDefault();
  const client = $("pClient").value.trim();
  const name = projName({ clientName: client, llcName: $("pLlc").value.trim() });
  if (!client) return;
  const sameClient = Object.values(projects).filter((p) => p.id !== editingProjectId && p.active !== false &&
    clientKey(projectDetails[p.id]?.clientName) === clientKey(client));
  if (sameClient.length >= MAX_PROJECTS_PER_CLIENT) {
    $("clientLimitMsg").textContent = `${client} already has ${MAX_PROJECTS_PER_CLIENT} active projects. End one first.`;
    return;
  }
  const rev = $("pRevenue").value;
  const details = {
    clientName: client, clientEmail: $("pClientEmail").value.trim(), llcName: $("pLlc").value.trim(),
    clientId: $("pClientId").value.trim(), doj: $("pDoj").value, numProjects: $("pNum").value === "" ? null : Number($("pNum").value),
    revenue: rev === "" ? null : Number(rev), managerId: $("pManager").value,
    teamId: editingProjectId ? teamOf(projects[editingProjectId]) : viewTeam,
    updatedAt: serverTimestamp(), updatedBy: me.uid
  };
  try {
    let id = editingProjectId;
    const names = { name, clientName: details.clientName, storeName: details.llcName };
    if (id) await updateDoc(doc(db, "projects", id), names);
    else id = (await addDoc(collection(db, "projects"), { ...names, active: true, teamId: viewTeam, createdBy: me.uid, createdAt: serverTimestamp() })).id;
    await setDoc(doc(db, "projectDetails", id), details, { merge: true });
    $("projectModal").close(); toast(editingProjectId ? "Project updated" : "Project added");
  } catch (err) { toast(niceErr(err)); }
};

function revenueOf(filterFn) {
  return Object.values(projects).filter((p) => p.active !== false && filterFn(p, projectDetails[p.id] || {}))
    .reduce((s, p) => s + (Number(projectDetails[p.id]?.revenue) || 0), 0);
}
function targetCard(title, subtitle, amount, t) {
  const max = t.promo * 1.1;
  const pct = Math.min(100, (amount / max) * 100);
  const pos = (v) => (v / max) * 100;
  const st = amount >= t.promo ? ["st-promo", "🏆 Promotion target reached"]
    : amount >= t.min ? ["st-min", `Minimum met · ${money(t.promo - amount)} to promotion`]
    : ["st-below", `${money(t.min - amount)} below minimum`];
  return `<div class="rev-card glass">
    <div class="who">${esc(title)}</div><div class="sub">${esc(subtitle)}</div>
    <div class="amt">${money(amount)}</div>
    <div class="sub">Minimum ${money(t.min)} · Promotion ${money(t.promo)}</div>
    <div class="bar"><div class="fill" style="width:${pct}%"></div>
      <span class="mark" style="left:${pos(t.min)}%"></span><span class="mark" style="left:${pos(t.promo)}%"></span></div>
    <div class="bar-legend"><span>$0</span><span>Min ${money(t.min)}</span><span>Promo ${money(t.promo)}</span></div>
    <span class="status-pill ${st[0]}">${st[1]}</span>
  </div>`;
}
function renderRevenue() {
  const total = revenueOf(() => true);
  const archived = Object.values(projects).filter((p) => p.active === false)
    .reduce((s, p) => s + (Number(projectDetails[p.id]?.revenue) || 0), 0);
  const cards = [];
  const kpis = `<div class="cards">
    <div class="card glass green"><div class="num">${money(total)}</div><div class="lbl">Total revenue (current projects)</div></div>
    <div class="card glass"><div class="num">${+Object.values(projects).filter((p) => p.active !== false).reduce((s, p) => s + (Number(projectDetails[p.id]?.numProjects) || 0), 0).toFixed(2)}</div><div class="lbl">Current projects</div></div>
    <div class="card glass"><div class="num">${Object.values(users).filter((u) => u.role !== "pending").length}</div><div class="lbl">No. of employees</div></div>
    <div class="card glass red"><div class="num">${money(archived)}</div><div class="lbl">Ended (not counted)</div></div>
  </div>`;
  const seen = (u) => u.role !== "pending" && (isSenior() || u.uid === me.uid);
  Object.values(users).filter((u) => seen(u) && desigOf(u) === "Senior Supervisor")
    .forEach((u) => cards.push(targetCard(u.name, "Senior Supervisor · all current projects", total, TARGETS.senior)));
  const sups = Object.values(users).filter((u) => seen(u) && desigOf(u) === "Supervisor");
  sups.forEach((u) => cards.push(targetCard(u.name, "Supervisor · projects they manage",
    revenueOf((p, d) => d.managerId === u.uid), TARGETS.supervisor)));
  $("revenuePanel").innerHTML = `<h3 style="margin-top:6px">Revenue</h3>` + kpis + `<h3>Revenue targets</h3><div class="rev-grid">${cards.join("")}</div>`;
}

function projRow(p, archived) {
  const d = projectDetails[p.id] || {};
  const can = isStaff() || pageAcc("projects") === "edit";
  const mgrOpts = [["", "– choose –"], ...supervisorsList().map((u) => [u.uid, u.name])];
  if (d.managerId && !mgrOpts.some(([v]) => v === d.managerId)) mgrOpts.push([d.managerId, userName(d.managerId)]);
  return `<tr>
    <td class="client-cell"><b>${ed("proj", p.id, "clientName", d.clientName, null, "text", can)}</b>
      <div class="client-id">ID: ${ed("proj", p.id, "clientId", d.clientId, d.clientId ? esc(d.clientId) : '<span class="ph">add</span>', "text", can)}</div></td>
    <td>${ed("proj", p.id, "clientEmail", d.clientEmail, d.clientEmail ? `<a href="mailto:${esc(d.clientEmail)}">${esc(d.clientEmail)}</a>` : "", "email", can)}</td>
    <td>${dateInl("proj", p.id, "doj", d.doj, can)}</td>
    <td>${ed("proj", p.id, "llcName", d.llcName, null, "text", can)}</td>
    <td><b>${ed("proj", p.id, "revenue", d.revenue ?? "", d.revenue === null || d.revenue === undefined || d.revenue === "" ? "" : money(d.revenue), "number", can)}</b></td>
    <td>${ed("proj", p.id, "numProjects", d.numProjects ?? "", d.numProjects ?? "", "number", can)}</td>
    <td>${sel("proj", p.id, "managerId", d.managerId || "", mgrOpts, can)}</td>
    <td><div class="actions">${can ? `<button class="secondary small-btn" data-pact="toggle" data-id="${p.id}">${archived ? "Restore" : "End"}</button>` : ""}
      ${isSenior() ? `<button class="secondary small-btn" data-pact="delete" data-id="${p.id}">Delete</button>` : ""}</div></td></tr>`;
}
function renderProjects() {
  if (!isStaff() && pageAcc("projects") === "none") return;
  $("newProjectBtn").classList.toggle("hidden", !(isStaff() || pageAcc("projects") === "edit"));
  const all = Object.values(projects);
  const sortFn = (a, b) => (projectDetails[a.id]?.clientName || "").localeCompare(projectDetails[b.id]?.clientName || "") || a.name.localeCompare(b.name);
  const active = all.filter((p) => p.active !== false).sort(sortFn);
  const archived = all.filter((p) => p.active === false).sort(sortFn);
  const total = active.reduce((s, p) => s + (Number(projectDetails[p.id]?.revenue) || 0), 0);
  const nTotal = active.reduce((s, p) => s + (Number(projectDetails[p.id]?.numProjects) || 0), 0);
  $("activeProjTable").querySelector("tbody").innerHTML = active.length
    ? active.map((p) => projRow(p, false)).join("") +
      `<tr class="total-row"><td colspan="4">Total (current projects)</td><td>${money(total)}</td><td>${nTotal ? +nTotal.toFixed(2) : ""}</td><td colspan="2"></td></tr>`
    : `<tr><td colspan="8" class="muted">No current projects yet. Click + Add project.</td></tr>`;
  $("archivedProjTable").querySelector("tbody").innerHTML = archived.length
    ? archived.map((p) => projRow(p, true)).join("")
    : `<tr><td colspan="8" class="muted">No ended projects.</td></tr>`;
  renderRevenue();
}
$("tab-projects").onclick = async (e) => {
  const b = e.target.closest("button[data-pact]"); if (!b) return;
  const p = projects[b.dataset.id]; if (!p) return;
  try {
    if (b.dataset.pact === "toggle") {
      if (p.active === false) {
        const c = clientKey(projectDetails[p.id]?.clientName);
        const n = Object.values(projects).filter((x) => x.active !== false && clientKey(projectDetails[x.id]?.clientName) === c).length;
        if (c && n >= MAX_PROJECTS_PER_CLIENT) { toast(`This client already has ${MAX_PROJECTS_PER_CLIENT} active projects.`); return; }
      } else if (!confirm(`End "${p.name}"? Its revenue will no longer count in totals.`)) return;
      await updateDoc(doc(db, "projects", p.id), { active: p.active === false });
    }
    if (b.dataset.pact === "delete" && confirm(`Delete project "${p.name}" permanently? Its tasks stay.`)) {
      await deleteDoc(doc(db, "projects", p.id));
      await deleteDoc(doc(db, "projectDetails", p.id)).catch(() => {});
    }
  } catch (err) { toast(niceErr(err)); }
};

// ---------- team ----------
function renderTeam() {
  if (!isSenior()) return;
  const all = Object.values(users);
  const pending = all.filter((u) => u.role === "pending").sort((a, b) => (toDate(b.createdAt) || 0) - (toDate(a.createdAt) || 0));
  $("pendingTable").querySelector("tbody").innerHTML = pending.map((u) => `<tr>
      <td><b>${esc(u.name)}</b></td><td>${esc(u.email)}</td><td>${esc(u.phone || "")}</td><td>${esc(u.employeeId || "")}</td>
      <td>${fmtDT(u.createdAt)}</td>
      <td><select data-approve="${u.uid}"><option value="">– choose –</option>
        <option value="member|Ecommerce Officer">Ecommerce Officer · Task Access</option><option value="supervisor|Supervisor">Supervisor · Manager</option><option value="senior|Senior Supervisor">Senior Supervisor · Admin</option></select></td>
      <td><button class="secondary small-btn" data-uact="reject" data-id="${u.uid}">Reject</button></td></tr>`).join("")
    || `<tr><td colspan="7" class="muted">No one waiting for approval.</td></tr>`;

  const sups = supervisorsList().filter((x) => desigOf(x) === "Supervisor");
  const supPool = sups.length ? sups : supervisorsList();
  const order = { "Senior Supervisor": 0, "Supervisor": 1, "Ecommerce Officer": 2 };
  const team = all.filter((u) => u.role !== "pending")
    .sort((a, b) => ((order[desigOf(a)] ?? 3) - (order[desigOf(b)] ?? 3)) || a.name.localeCompare(b.name));
  const keepSel = (el, opts, ph) => { const v = el.value; setOptions(el, opts, ph); el.value = v; };
  keepSel($("iDesig"), DESIGNATIONS.map((d) => [d, d]), "Designation");
  keepSel($("iSup"), supPool.map((x) => [x.uid, x.name]), "Managed by (supervisor)");
  $("iSup").classList.toggle("hidden", $("iDesig").value !== "Ecommerce Officer");
  $("inviteTable").querySelector("tbody").innerHTML = Object.values(invites)
    .sort((a, b) => (toDate(b.createdAt) || 0) - (toDate(a.createdAt) || 0))
    .map((i) => `<tr><td>${esc(i.email)}</td><td>${esc(i.designation)}</td>
      <td>${esc(i.supervisorId ? userName(i.supervisorId) : "")}</td><td>${fmtDT(i.createdAt)}</td>
      <td><div class="actions"><button class="secondary small-btn" data-iact="resend" data-id="${esc(i.email)}">Resend</button>
      <button class="secondary small-btn" data-iact="cancel" data-id="${esc(i.email)}">Cancel</button></div></td></tr>`).join("")
    || `<tr><td colspan="5" class="muted">No pending invites.</td></tr>`;
  $("teamTable").querySelector("tbody").innerHTML = team.map((u) => {
    const self = u.uid === me.uid;
    const officer = desigOf(u) === "Ecommerce Officer";
    const pool = supPool.filter((x) => x.uid !== u.uid);
    return `<tr>
      <td><div class="person">${avatarHtml(u, "sm")}<b>${ed("user", u.uid, "name", u.name)}</b></div></td><td>${esc(u.email)}</td>
      <td>${ed("user", u.uid, "phone", u.phone)}</td>
      <td>${ed("user", u.uid, "employeeId", u.employeeId)}</td>
      <td>${dateInl("user", u.uid, "doj", u.doj)}</td>
      <td>${sel("user", u.uid, "designation", u.designation || "", [["", "– choose –"], ...DESIGNATIONS.map((d) => [d, d])])}</td>
      <td>${self ? '<span class="muted small">—</span>' : mselBtn("mgr:" + u.uid, managersOf(u.uid))}</td>
      <td>${self ? "" : `<button class="secondary small-btn" data-uact="remove" data-id="${u.uid}">Remove access</button>`}</td>
    </tr>`;
  }).join("");
}
$("iDesig").addEventListener("change", () => $("iSup").classList.toggle("hidden", $("iDesig").value !== "Ecommerce Officer"));
const inviteUrl = (email) => `${location.origin}${location.pathname}?invite=${encodeURIComponent(email)}`;
async function sendInvite(email) {
  await sendSignInLinkToEmail(auth, email, { url: inviteUrl(email), handleCodeInApp: true });
}
$("inviteForm").onsubmit = async (e) => {
  e.preventDefault();
  const email = $("iEmail").value.trim().toLowerCase(), designation = $("iDesig").value, role = ROLE_OF_DESIG[designation] || "member";
  const supervisorId = designation === "Ecommerce Officer" ? $("iSup").value : "";
  if (!email || !designation || !role) return;
  if (Object.values(allUsers).some((u) => String(u.email).toLowerCase() === email)) { toast("This email already has an account."); return; }
  $("inviteBtn").disabled = true;
  try {
    await setDoc(doc(db, "invites", email), { email, designation, role, supervisorId, teamId: viewTeam, doj: $("iDoj").value || "", invitedBy: me.uid, createdAt: serverTimestamp() });
    await sendInvite(email);
    $("iEmail").value = ""; $("iDoj").value = ""; toast(`Invite sent to ${email}`);
  } catch (err) {
    toast(String(err?.code || "").includes("quota") ? "Daily invite limit reached (5 per day on the free plan). Try tomorrow." : niceErr(err));
  }
  $("inviteBtn").disabled = false;
};
$("tab-team").onchange = async (e) => {
  const el = e.target;
  if (el.closest("#inviteForm")) return;
  try {
    if (el.dataset.approve) {
      if (!el.value) return;
      const [role, designation] = el.value.split("|");
      await updateDoc(doc(db, "users", el.dataset.approve), { role, designation });
      toast(`Approved as ${designation}`); return;
    }
  } catch (err) { toast(niceErr(err)); }
};
$("tab-team").onclick = async (e) => {
  const ib = e.target.closest("button[data-iact]");
  if (ib) {
    try {
      if (ib.dataset.iact === "resend") { await sendInvite(ib.dataset.id); toast("Invite sent again"); }
      if (ib.dataset.iact === "cancel" && confirm(`Cancel invite for ${ib.dataset.id}?`)) { await deleteDoc(doc(db, "invites", ib.dataset.id)); toast("Invite cancelled"); }
    } catch (err) { toast(String(err?.code || "").includes("quota") ? "Daily invite limit reached (5 per day on the free plan). Try tomorrow." : niceErr(err)); }
    return;
  }
  const b = e.target.closest("button[data-uact]"); if (!b) return;
  const u = users[b.dataset.id]; if (!u) return;
  try {
    if (b.dataset.uact === "remove" && confirm(`Remove ${u.name}'s access? Their tasks stay.`)) {
      await updateDoc(doc(db, "users", u.uid), { role: "pending" }); toast("Access removed");
    }
    if (b.dataset.uact === "reject" && confirm(`Reject and delete ${u.name}'s sign-up?`)) {
      await deleteDoc(doc(db, "users", u.uid)); toast("Sign-up rejected");
    }
  } catch (err) { toast(niceErr(err)); }
};

// ---------- CSV export ----------
$("exportBtn").onclick = () => {
  const rows = [["ID", "Task", "Description", "Project", "Assigned to", "Assigned by", "Supervisor", "Priority", "Due",
    "Status", "Overdue", "Assigned at", "Started at", "Completed at", "Time taken (hours)", "Notes"]];
  filteredTasks(currentTab === "completed" ? "done" : "open").forEach((t) => rows.push([
    shortId(t.id), t.title, t.desc, projects[t.projectId]?.name || t.projectName, assigneesOf(t).map(userName).join(", "),
    userName(t.assignedById), userName(t.supervisorId), t.priority, t.due, stLabel(t.status) + (isOngoing(t) ? ` (Ongoing · ${t.recurrence})` : ""), isOverdue(t) ? "Yes" : "No",
    fmtFull(t.assignedAt), fmtFull(t.startedAt),
    fmtFull(t.completedAt), isOngoing(t) ? `Est. ${t.estimate || ""}` : (workMs(t) / 3600000).toFixed(2), t.notes
  ]));
  const csv = rows.map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv" }));
  a.download = `${teamName(viewTeam).toLowerCase().replace(/[^a-z0-9]+/g, "-")}-tasks-${ptToday()}.csv`;
  a.click();
};

// ---------- profile ----------
function renderMe() {
  if (!me) return;
  $("whoami").textContent = me.name || "";
  $("whoDesig").textContent = desigOf(me) || ROLE_LABEL[me.role] || "";
  $("meAvatar").outerHTML = avatarHtml(me).replace('class="avatar ', 'id="meAvatar" class="avatar ');
}
$("profileBtn").onclick = (e) => { e.stopPropagation(); $("profileMenu").classList.toggle("hidden"); };
document.addEventListener("click", (e) => { if (!e.target.closest(".profile-wrap")) $("profileMenu").classList.add("hidden"); });
let pfPhoto;
function pfShowAvatar() { $("pfAvatar").outerHTML = avatarHtml({ name: $("pfName").value || me.name, photo: pfPhoto }, "xl").replace('class="avatar ', 'id="pfAvatar" class="avatar '); }
$("openProfile").onclick = () => {
  $("profileMenu").classList.add("hidden");
  pfPhoto = me.photo || "";
  $("pfName").value = me.name || ""; $("pfPhone").value = me.phone || "";
  $("pfCurPass").value = ""; $("pfNewPass").value = ""; $("pfMsg").textContent = "";
  const info = [["Email", me.email], ["Employee ID", me.employeeId], ["Designation", desigOf(me)], ["Access", ROLE_LABEL[me.role]],
    ["Date of joining", fmtDay(me.doj)], ["Managed by", me.supervisorId ? userName(me.supervisorId) : ""]];
  $("pfInfo").innerHTML = info.map(([k, v]) => `<div><span>${k}</span><b>${v ? (k === "Date of joining" ? v : esc(v)) : "—"}</b></div>`).join("");
  pfShowAvatar(); $("profileModal").showModal();
};
$("pfCancel").onclick = () => $("profileModal").close();
$("pfName").oninput = () => { if (!pfPhoto) pfShowAvatar(); };
$("pfRemovePhoto").onclick = () => { pfPhoto = ""; pfShowAvatar(); };
$("pfPhoto").onchange = async (e) => {
  const f = e.target.files?.[0]; if (!f) return;
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(f); });
    const S = 200, c = document.createElement("canvas"); c.width = c.height = S;
    const m = Math.min(img.width, img.height);
    c.getContext("2d").drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, S, S);
    pfPhoto = c.toDataURL("image/jpeg", 0.82); pfShowAvatar();
  } catch { $("pfMsg").textContent = "Couldn't read that image. Try a JPG or PNG."; }
  e.target.value = "";
};
$("profileForm").onsubmit = async (e) => {
  e.preventDefault(); $("pfSave").disabled = true; $("pfMsg").textContent = "";
  try {
    const name = $("pfName").value.trim();
    await updateDoc(doc(db, "users", me.uid), { name, phone: $("pfPhone").value.trim(), photo: pfPhoto || "" });
    if (name !== auth.currentUser.displayName) await updateProfile(auth.currentUser, { displayName: name }).catch(() => {});
    const np = $("pfNewPass").value;
    if (np) {
      if (np.length < 6) throw { code: "weak-password" };
      const cred = EmailAuthProvider.credential(auth.currentUser.email, $("pfCurPass").value);
      await reauthenticateWithCredential(auth.currentUser, cred);
      await updatePassword(auth.currentUser, np);
    }
    $("profileModal").close(); toast(np ? "Profile and password updated" : "Profile updated");
  } catch (err) {
    $("pfMsg").textContent = String(err?.code || "").includes("invalid-credential") || String(err?.code || "").includes("wrong-password")
      ? "Current password is wrong." : niceErr(err);
  }
  $("pfSave").disabled = false;
};

// ---------- desktop notifications (new task assigned to me) ----------
const NOTIF_KEY = () => `ta-notified-${me?.uid}`;
let notifReady = false;
function setupNotifications() {
  notifReady = false;
  if (!("Notification" in window)) return;
  if (Notification.permission === "default") {
    const ask = () => { Notification.requestPermission(); document.removeEventListener("click", ask); };
    document.addEventListener("click", ask);
  }
}
function notifyNewAssignments(snap) {
  if (!me) return;
  let seen; try { seen = JSON.parse(localStorage.getItem(NOTIF_KEY()) || "{}"); } catch { seen = {}; }
  const first = !localStorage.getItem(NOTIF_KEY());
  const fresh = [];
  snap.docChanges().forEach((ch) => {
    const t = { id: ch.doc.id, ...ch.doc.data() };
    if (!isAssignee(t) || t.status === "Completed") return;
    const key = t.id + "|" + me.uid;
    if (seen[key]) return;
    seen[key] = 1;
    // only alert for tasks given by someone else, and not the old backlog on first launch
    if (!first && t.assignedById !== me.uid && (ch.type === "added" || ch.type === "modified")) fresh.push(t);
  });
  localStorage.setItem(NOTIF_KEY(), JSON.stringify(seen));
  if (!fresh.length) return;
  fresh.forEach((t) => toast(`New task: ${t.title}`));
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const show = (title, body, tag) => {
    const n = new Notification(title, { body, icon: "favicon.png?v=2", tag, requireInteraction: false });
    n.onclick = () => { window.focus(); switchTab("tasks"); n.close(); };
  };
  if (fresh.length > 3) show(teamName(viewTeam), `You have ${fresh.length} new tasks assigned.`, "bulk");
  else fresh.forEach((t) => show("New task assigned", `${t.title}\n${projects[t.projectId]?.name || t.projectName || ""} · from ${userName(t.assignedById)}${t.recurrence ? " · Ongoing " + t.recurrence : t.due ? " · due " + t.due : ""}`, t.id));
}

// ---------- v9: phone card labels (copies each column header onto its cells) ----------
function labelCells(root = document) {
  root.querySelectorAll(".table-wrap table").forEach((tbl) => {
    const heads = [...tbl.querySelectorAll("thead th")].map((th) => th.textContent.trim());
    tbl.querySelectorAll("tbody tr").forEach((tr) => {
      let i = 0;
      [...tr.children].forEach((td) => {
        const span = Number(td.getAttribute("colspan") || 1);
        const h = span > 1 ? "" : heads[i] || "";
        if (h && !td.classList.contains("title-cell")) td.setAttribute("data-label", h); else td.removeAttribute("data-label");
        if (!h) td.classList.add("nolabel");
        i += span;
      });
    });
  });
}
new MutationObserver(() => { clearTimeout(labelCells._t); labelCells._t = setTimeout(labelCells, 30); })
  .observe(document.body, { childList: true, subtree: true });

// ---------- credentials (projects/{pid}/creds/{id}) ----------
// One block per current project: Store + Client come from the project; rows are typed in by hand.
const CRED_FIELDS = ["platform", "username", "password", "twofa", "recovery", "sheetName", "link"];
const CRED_SECRET = ["password", "twofa", "recovery"];
let creds = {};            // pid -> { id -> row }
let credUnsubs = {};       // pid -> unsubscribe
let credsWanted = false;   // load only after the Credentials tab is opened
const credDrafts = {};     // pid -> extra blank rows added with + Add
function clearCredSubs() { Object.values(credUnsubs).forEach((u) => u()); credUnsubs = {}; creds = {}; credsWanted = false; }
const credProjects = () => Object.values(projects).filter((p) => p.active !== false && credAcc(p.id) !== "none")
  .sort((a, b) => credClient(a).localeCompare(credClient(b)) || credStore(a).localeCompare(credStore(b)));
const credClient = (p) => String(projectDetails[p.id]?.clientName || p.clientName || "").trim();
const credStore = (p) => String(projectDetails[p.id]?.llcName || p.storeName || "").trim() || p.name || "";
function syncCredSubs() {
  if (!me || !credsWanted) return;
  const want = new Set(credProjects().map((p) => p.id));
  Object.keys(credUnsubs).forEach((pid) => { if (!want.has(pid)) { credUnsubs[pid](); delete credUnsubs[pid]; delete creds[pid]; } });
  want.forEach((pid) => {
    if (credUnsubs[pid]) return;
    credUnsubs[pid] = onSnapshot(collection(db, "projects", pid, "creds"), (s) => {
      const m = {}; s.forEach((d) => (m[d.id] = { id: d.id, ...d.data() }));
      creds[pid] = m; renderCreds();
    }, (err) => { console.warn("creds", pid, err); creds[pid] = {}; renderCreds(); });
  });
}
const credFocused = () => !!document.activeElement?.closest?.("#credTable");
let credNeedRender = false;
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "").trim()) ? String(u).trim() : "");
function credCell(pid, r, f, can, show) {
  const v = r?.[f] || "";
  const secret = CRED_SECRET.includes(f);
  const copy = secret && v ? `<button type="button" class="cr-copy" data-copy="${esc(v)}" title="Copy">⧉</button>` : "";
  if (!can) {
    if (f === "link") { const u = safeUrl(v); return u ? `<a class="cr-link" href="${esc(u)}" target="_blank" rel="noopener">Open ↗</a>` : `<span class="cr-ro">${esc(v)}</span>`; }
    return `<div class="cr-cell"><span class="cr-ro">${secret && !show && v ? "••••••••" : esc(v)}</span>${copy}</div>`;
  }
  const type = secret && !show ? "password" : "text";
  const open = f === "link" && safeUrl(v) ? `<a class="cr-link" href="${esc(safeUrl(v))}" target="_blank" rel="noopener" title="Open">↗</a>` : "";
  return `<div class="cr-cell"><input class="cr-in" type="${type}" name="cr-${f}-${Math.random().toString(36).slice(2, 8)}" autocomplete="${type === "password" ? "new-password" : "off"}" data-lpignore="true" data-form-type="other" data-f="${f}" value="${esc(v)}" placeholder="${f === "link" ? "https://" : ""}" />${copy}${open}</div>`;
}
// Same client + same store across several projects shows as one block.
const credKey = (p) => clientKey(credClient(p)) + "|" + clientKey(credStore(p));
function credGroups(ps) {
  const g = new Map();
  ps.forEach((p) => { const k = credKey(p); if (!g.has(k)) g.set(k, []); g.get(k).push(p); });
  return [...g.entries()].map(([key, list]) => ({ key, list, store: credStore(list[0]), client: credClient(list[0]) }));
}
function groupRows(grp) {
  return grp.list.flatMap((p) => Object.values(creds[p.id] || {}).map((r) => ({ ...r, pid: p.id })))
    .sort((a, b) => (toDate(a.createdAt)?.getTime() || 0) - (toDate(b.createdAt)?.getTime() || 0));
}
const groupEditPid = (grp) => grp.list.find((p) => credAcc(p.id) === "edit")?.id || "";
function renderCreds() {
  if (!me || currentTab !== "creds") return;
  if (credFocused()) { credNeedRender = true; return; }
  credNeedRender = false;
  const show = $("credShow").checked;
  const q = $("credSearch").value.trim().toLowerCase();
  const head = $("credTable").querySelector("thead").outerHTML;
  const blocks = [];
  credGroups(credProjects()).forEach((grp) => {
    const editPid = groupEditPid(grp), can = !!editPid;
    const rows = groupRows(grp);
    const { store, client } = grp;
    let shown = rows;
    if (q) {
      const top = (store + " " + client).toLowerCase().includes(q);
      shown = top ? rows : rows.filter((r) => [r.platform, r.username, r.sheetName].join(" ").toLowerCase().includes(q));
      if (!top && !shown.length) return;
    }
    const drafts = can && !q ? Math.max(credDrafts[grp.key] || 0, rows.length ? 0 : 1) : 0;
    const trs = [...shown.map((r) => ({ r, id: r.id, pid: r.pid })), ...Array.from({ length: drafts }, () => ({ r: null, id: "", pid: editPid }))];
    const span = trs.length + (can ? 1 : 0) || 1;
    const lead = `<td class="cr-store" rowspan="${span}">${esc(store)}</td><td class="cr-client" rowspan="${span}">${esc(client)}</td>`;
    const body = trs.map((x, i) => {
      const rowCan = can && (!x.id || credAcc(x.pid) === "edit");
      return `<tr data-pid="${esc(x.pid)}" data-cid="${esc(x.id)}" data-grp="${esc(grp.key)}">${i === 0 ? lead : ""}
      ${CRED_FIELDS.map((f) => `<td>${credCell(x.pid, x.r, f, rowCan, show)}</td>`).join("")}
      <td>${rowCan && x.id ? `<button type="button" class="cr-del" data-del="1" title="Delete row">✕</button>` : ""}</td></tr>`;
    }).join("");
    const add = can ? `<tr class="cr-add-row">${trs.length ? "" : lead}<td colspan="8"><div class="actions"><button type="button" class="secondary small-btn cr-add" data-add="${esc(grp.key)}">+ Add</button>${trs.length > 1 || (trs.length === 1 && trs[0].id) ? `<button type="button" class="secondary small-btn cr-add" data-rmlast="${esc(grp.key)}">− Remove last</button>` : ""}</div></td></tr>` : "";
    blocks.push(`<tbody>${body || `<tr>${lead}<td colspan="8" class="muted small">No logins yet.</td></tr>`}${add}</tbody>`);
  });
  $("credTable").innerHTML = head + blocks.join("");
  const none = !blocks.length;
  $("credEmpty").classList.toggle("hidden", !none);
  $("credEmpty").textContent = q ? `Nothing matches "${$("credSearch").value.trim()}".` : "No current projects to show yet.";
}
$("credSearch").oninput = () => { $("credSearch").dataset.typed = "1"; renderCreds(); };
// Chrome fills saved logins into the search box; keep it read-only until the user clicks it.
$("credSearch").addEventListener("focus", () => $("credSearch").removeAttribute("readonly"));
$("credSearch").addEventListener("blur", () => $("credSearch").setAttribute("readonly", ""));
$("credShow").onchange = () => renderCreds();
$("credTable").addEventListener("focusout", () => setTimeout(() => { if (credNeedRender && !credFocused()) renderCreds(); }, 200));
$("credTable").addEventListener("change", async (e) => {
  const inp = e.target.closest(".cr-in"); if (!inp) return;
  const tr = inp.closest("tr"), pid = tr.dataset.pid;
  const val = inp.value.trim().slice(0, 2000);
  try {
    if (!tr.dataset.cid) {
      // blank row: the first typed value creates the row with everything typed in it so far
      if (!tr._create) {
        const data = { teamId: teamOf(projects[pid]), createdAt: Timestamp.fromMillis(nowMs()), createdBy: me.uid, updatedAt: serverTimestamp(), updatedBy: me.uid };
        tr.querySelectorAll(".cr-in").forEach((i) => (data[i.dataset.f] = i.value.trim().slice(0, 2000)));
        tr._create = addDoc(collection(db, "projects", pid, "creds"), data);
        if (credDrafts[tr.dataset.grp]) credDrafts[tr.dataset.grp]--;
        tr.dataset.cid = (await tr._create).id;
      } else { tr.dataset.cid = (await tr._create).id; await updateDoc(doc(db, "projects", pid, "creds", tr.dataset.cid), { [inp.dataset.f]: val, updatedAt: serverTimestamp(), updatedBy: me.uid }); }
    } else {
      await updateDoc(doc(db, "projects", pid, "creds", tr.dataset.cid), { [inp.dataset.f]: val, updatedAt: serverTimestamp(), updatedBy: me.uid });
    }
    toast("Saved");
  } catch (err) { toast(niceErr(err)); }
});
$("credTable").addEventListener("click", async (e) => {
  const c = e.target.closest("[data-copy]");
  if (c) { try { await navigator.clipboard.writeText(c.dataset.copy); toast("Copied"); } catch { toast("Copy failed"); } return; }
  const a = e.target.closest("[data-add]");
  const grpOf = (k) => credGroups(credProjects()).find((g) => g.key === k);
  if (a) { const k = a.dataset.add, g = grpOf(k); if (!g) return; const n = groupRows(g).length; credDrafts[k] = Math.max(credDrafts[k] || 0, n ? 0 : 1) + 1; renderCreds(); return; }
  const rl = e.target.closest("[data-rmlast]");
  if (rl) {
    const k = rl.dataset.rmlast, g = grpOf(k); if (!g) return;
    const rows = groupRows(g), base = rows.length ? 0 : 1;
    if ((credDrafts[k] || 0) > base) { credDrafts[k]--; renderCreds(); return; }
    const last = [...rows].reverse().find((r) => credAcc(r.pid) === "edit"); if (!last) return;
    const filled = CRED_FIELDS.some((f) => String(last[f] || "").trim());
    if (filled && !confirm(`Remove the last row${last.platform ? ` (${last.platform})` : ""}?`)) return;
    try { await deleteDoc(doc(db, "projects", last.pid, "creds", last.id)); toast("Row removed"); } catch (err) { toast(niceErr(err)); }
    return;
  }
  const d = e.target.closest("[data-del]");
  if (d) {
    const tr = d.closest("tr");
    if (!confirm("Delete this login row?")) return;
    try { await deleteDoc(doc(db, "projects", tr.dataset.pid, "creds", tr.dataset.cid)); toast("Deleted"); } catch (err) { toast(niceErr(err)); }
  }
});

// ---------- manage access (owner: every team in view; supervisors: their own team) ----------
let accUid = null;
const accPeople = () => Object.values(users).filter((u) => u.uid !== me.uid && u.owner !== true && ["senior", "supervisor", "member"].includes(u.role)
  && (isSenior() || u.role === "member")).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
function accSummary(u) {
  if (u.role !== "member") return `${ROLE_LABEL[u.role]} · full access`;
  const pages = PAGE_ACCESS.filter(([k]) => pageAccOf(u, k) !== "none").map(([k, l]) => `${l}${pageAccOf(u, k) === "edit" ? " (edit)" : ""}`);
  const nc = new Set(Object.values(projects).filter((p) => credAccOf(u, p.id) !== "none").map(credKey)).size;
  return [pages.join(", ") || "No pages", `Credentials: ${nc ? nc + " client" + (nc > 1 ? "s" : "") : "none"}`].join(" · ");
}
function renderAccList() {
  const list = accPeople();
  $("accTable").querySelector("tbody").innerHTML = list.map((u) => `<tr><td><b>${esc(u.name)}</b><div class="small muted">${esc(u.email || "")}</div></td>
    <td>${esc(desigOf(u) || "")}</td><td class="acc-sum">${esc(accSummary(u))}</td>
    <td><button type="button" class="secondary small-btn" data-acc="${esc(u.uid)}">Edit access</button></td></tr>`).join("")
    || `<tr><td colspan="4" class="muted">No employees to manage in this team yet.</td></tr>`;
}
$("openAccess").onclick = () => {
  $("profileMenu").classList.add("hidden");
  $("accList").classList.remove("hidden"); $("accForm").classList.add("hidden");
  renderAccList(); $("accessModal").showModal();
};
$("accClose").onclick = () => $("accessModal").close();
$("accBack").onclick = () => { $("accForm").classList.add("hidden"); $("accList").classList.remove("hidden"); renderAccList(); };
const accSel = (name, opts, val) => `<select data-acc-key="${esc(name)}">${opts.map((o) => `<option value="${o}" ${o === val ? "selected" : ""}>${ACC_LABEL[o]}</option>`).join("")}</select>`;
$("accTable").onclick = (e) => {
  const b = e.target.closest("[data-acc]"); if (!b) return;
  const u = users[b.dataset.acc]; if (!u) return;
  accUid = u.uid;
  $("accTitle").textContent = `Edit access · ${u.name}`;
  $("accPages").innerHTML = PAGE_ACCESS.map(([k, l, opts]) => `<label>${l} ${accSel("page:" + k, opts, pageAccOf(u, k))}</label>`).join("");
  const ps = Object.values(projects).filter((p) => p.active !== false)
    .sort((a, b) => credClient(a).localeCompare(credClient(b)) || credStore(a).localeCompare(credStore(b)));
  const rank = { none: 0, view: 1, edit: 2 };
  $("accCreds").innerHTML = credGroups(ps).map((g) => {
    const cur = g.list.map((p) => credAccOf(u, p.id)).sort((a, b) => rank[b] - rank[a])[0];
    return `<label>${esc(g.client || g.list[0].name)}${g.store && g.store !== g.client ? ` <span class="muted">· ${esc(g.store)}</span>` : ""} ${accSel("cred:" + g.list.map((p) => p.id).join(","), ["none", "view", "edit"], cur)}</label>`;
  }).join("")
    || `<span class="muted small">No current projects.</span>`;
  $("accRoleWrap").classList.toggle("hidden", !isSenior());
  $("accRole").value = u.role; accRoleView();
  $("accCredAll").value = ""; $("accMsg").textContent = "";
  $("accList").classList.add("hidden"); $("accForm").classList.remove("hidden");
};
function accRoleView() { const m = $("accRole").value === "member"; $("accDetail").classList.toggle("hidden", !m); $("accFullNote").classList.toggle("hidden", m); }
$("accRole").onchange = accRoleView;
$("accCredAll").onchange = (e) => { if (!e.target.value) return; $("accCreds").querySelectorAll("select").forEach((s) => (s.value = e.target.value)); };
$("accForm").onsubmit = async (e) => {
  e.preventDefault();
  const u = users[accUid]; if (!u) return;
  const pages = {}, credMap = { ...(u.access?.creds || {}) };
  $("accForm").querySelectorAll("select[data-acc-key]").forEach((s) => {
    const [kind, key] = s.dataset.accKey.split(/:(.+)/);
    if (kind === "page") pages[key] = s.value;
    if (kind === "cred") key.split(",").forEach((pid) => { if (s.value === "none") delete credMap[pid]; else credMap[pid] = s.value; });
  });
  $("accSave").disabled = true;
  try {
    const upd = { access: { pages, creds: credMap } };
    if (isSenior() && $("accRole").value !== u.role) upd.role = $("accRole").value;
    await updateDoc(doc(db, "users", u.uid), upd);
    toast(`Access saved for ${u.name}`);
    $("accBack").onclick();
  } catch (err) { $("accMsg").textContent = niceErr(err); }
  $("accSave").disabled = false;
};


// ===== Generate OTP (TOTP, RFC 6238; computed in the browser, secret never saved) =====
let otpKey = null, otpTimer = null;
function b32Bytes(str) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = str.toUpperCase().replace(/[\s-]/g, "").replace(/=+$/, "");
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  let bits = 0, val = 0; const out = [];
  for (const ch of clean) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return out.length ? new Uint8Array(out) : null;
}
async function otpTick() {
  if (!otpKey) return;
  const now = Math.floor(nowMs() / 1000), step = Math.floor(now / 30);
  const msg = new ArrayBuffer(8); const v = new DataView(msg);
  v.setUint32(0, Math.floor(step / 4294967296)); v.setUint32(4, step >>> 0);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", otpKey, msg));
  const o = h[h.length - 1] & 15;
  const n = (((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1000000;
  const c = String(n).padStart(6, "0");
  $("otpCode").textContent = c.slice(0, 3) + " " + c.slice(3);
  $("otpCode").dataset.v = c;
  $("otpLeft").textContent = (30 - (now % 30)) + "s";
}
async function otpStart() {
  const bytes = b32Bytes($("otpSecret").value);
  clearInterval(otpTimer); otpKey = null; $("otpLeft").textContent = ""; $("otpCode").dataset.v = "";
  if (!bytes) { $("otpCode").textContent = "— — —"; toast("Invalid 2FA secret"); return; }
  try { otpKey = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]); }
  catch (e) { toast("Could not generate OTP"); return; }
  await otpTick(); otpTimer = setInterval(otpTick, 1000);
}
$("otpSubmit").onclick = otpStart;
$("otpSecret").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); otpStart(); } });
$("otpCopy").onclick = async () => {
  const c = $("otpCode").dataset.v; if (!c) { toast("Generate an OTP first"); return; }
  try { await navigator.clipboard.writeText(c); toast("OTP copied"); } catch (e) { toast("Copy failed"); }
};
// ===== V2 DESIGN (indigo / violet). To go back to the old look, delete from here to the end. =====
const V2_CSS = `
:root { --brand:#7c22e6; --brand2:#a21caf; --green:#16a34a; --red:#e11d48; --ink:#1a1240; --muted:#6b6489; --line:rgba(26,18,64,.10);
  --shadow:0 1px 0 #fff inset, 0 14px 32px -14px rgba(30,10,70,.35), 0 4px 10px -6px rgba(30,10,70,.2); }
body { background: radial-gradient(1100px 800px at 85% 60%, rgba(160,32,240,.75) 0%, transparent 60%),
  radial-gradient(900px 600px at 0% 0%, #1a1450 0%, transparent 65%), linear-gradient(120deg,#1b1250 0%,#3b0d8f 45%,#7a10d8 80%,#5a0db0 100%);
  background-attachment: fixed; }
.bg-orbs span:nth-child(1) { background:#4c1d95; } .bg-orbs span:nth-child(2) { background:#a21caf; } .bg-orbs span:nth-child(3) { background:#1e1b4b; }
a { color:#6d18d6; }
button { background:linear-gradient(180deg,#9b4dff,#6d18d6); box-shadow:0 1px 0 rgba(255,255,255,.3) inset,0 3px 0 #4a0f9e,0 8px 16px -6px rgba(124,34,230,.55); }
button.secondary { background:linear-gradient(180deg,#fff,#f1edfb); color:var(--ink); box-shadow:0 1px 0 #fff inset,0 3px 0 #d6cdef,0 8px 14px -8px rgba(30,10,70,.3); }
button.danger { background:linear-gradient(180deg,#fb7185,#e11d48); box-shadow:0 1px 0 rgba(255,255,255,.3) inset,0 3px 0 #9f1239; }
input:focus, select:focus, textarea:focus { outline:2px solid rgba(124,34,230,.55); }
.toast { background:#1e1b4b; border:1px solid #9b4dff; box-shadow:0 12px 30px -8px rgba(0,0,0,.6); }
.card::before { background:linear-gradient(90deg,#1e1b6b,#7c22e6 55%,#c026d3); }
.card.red::before { background:linear-gradient(90deg,#fb7185,#e11d48); } .card.green::before { background:linear-gradient(90deg,#4ade80,#16a34a); }
.card .num { background:linear-gradient(90deg,#6d18d6,#1e1b6b); -webkit-background-clip:text; background-clip:text; color:transparent; }
.card:hover { transform:translateY(-5px); box-shadow:0 1px 0 #fff inset,0 22px 40px -14px rgba(30,10,70,.45); }
th { background:#f1edfb; }
tbody tr:hover { background:rgba(124,34,230,.06); }
tr.overdue td { background:#fff1f3; } tr.overdue td:first-child { box-shadow:4px 0 0 #e11d48 inset; }
tr.ongoing td { background:#f7f3ff; } tr.ongoing td:first-child { box-shadow:4px 0 0 #7c22e6 inset; }
.s-ongoing { background:linear-gradient(180deg,#a78bfa,#6d18d6); } .est, select.inl[data-og="1"] { color:#6d18d6; }
.pen { color:#6d18d6; background:rgba(124,34,230,.10); } .pen:hover { background:linear-gradient(180deg,#9b4dff,#6d18d6); }
.ed-input { border-color:rgba(124,34,230,.5) !important; }
.menu-item:hover { background:rgba(124,34,230,.12); }
.msel-more { background:#efe6ff; color:#6d18d6; } .msel-item:hover { background:#f5f0ff; } .msel-item input { accent-color:#7c22e6; } .msel-caret { color:#7c22e6; }
.file-btn { background:linear-gradient(180deg,#9b4dff,#6d18d6); box-shadow:0 3px 0 #4a0f9e; } .pf-pass summary { color:#6d18d6; }
.total-row td { background:#f1eaff; }
.client-head { background:linear-gradient(90deg,rgba(124,34,230,.22),rgba(192,38,211,.10)); }
.cred-table tbody { border-top-color:#1e1b6b; } .cred-table td.cr-client, .cr-link { color:#6d18d6; }
.cr-copy:hover { background:rgba(124,34,230,.12); color:#6d18d6; }
.otp-out { border-color:#7c22e6; background:#f5f0ff; } .otp-copy { background:#1e1b6b !important; box-shadow:0 3px 0 #0b0930 !important; }
dialog { background:linear-gradient(145deg,#fff,#f6f2ff); }
.avatar { background:linear-gradient(145deg,#9b4dff,#1e1b6b); }
.avatar.xl { box-shadow:0 10px 24px -8px rgba(124,34,230,.6); }

/* fit at 100% zoom: no sideways scrolling */
th, td { white-space:normal; padding:9px 8px; font-size:12.5px; }
th { font-size:10.5px; letter-spacing:.04em; }
td { overflow-wrap:anywhere; }
.cred-table td.cr-store, .cred-table td.cr-client, td.title-cell, td.client-cell { overflow-wrap:normal; }
.cred-table td.cr-client { min-width:100px; }
td.title-cell { min-width:150px; }
td input, td select { min-width:0; max-width:100%; }
.cr-in { min-width:0; } .ed-input { min-width:90px; } textarea.ed-input { min-width:160px; }
.msel-btn { max-width:140px; }
td input[type=date] { width:132px; padding-left:6px; padding-right:4px; }
.actions { gap:4px; } .actions button, .tm-btns button { white-space:nowrap; } .actions .small-btn { padding:4px 8px; font-size:11.5px; }
.tm-start { white-space:normal; }
.tm-btns .btn-complete, .tm-btns .btn-pause { min-width:0; }
.cards { grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); }
.rev-grid { grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); }

@media (min-width: 901px) {
  #appScreen { margin:14px 14px 14px 266px; min-height:calc(100vh - 28px); border-radius:24px; padding:6px 4px 10px;
    background:linear-gradient(160deg,rgba(250,248,255,.97),rgba(238,232,252,.95)); box-shadow:0 30px 70px -20px rgba(0,0,0,.6); }
  .topbar { position:fixed; top:14px; left:14px; bottom:14px; width:236px; margin:0; padding:18px 12px 14px; border-radius:22px; z-index:30;
    flex-direction:column; align-items:stretch; flex-wrap:nowrap; gap:12px; color:#ece6ff;
    background:linear-gradient(180deg,rgba(20,14,60,.88),rgba(45,12,110,.82)); border:1px solid rgba(255,255,255,.08); box-shadow:0 20px 50px -10px rgba(0,0,0,.7); }
  .topbar .brand { color:#fff; font-size:17px; padding:0 6px 10px; border-bottom:1px solid rgba(255,255,255,.08); }
  #tabs { flex-direction:column; flex:1; gap:4px; flex-wrap:nowrap; overflow-y:auto; }
  #tabs::before { content:"MENU"; font-size:10px; letter-spacing:.12em; color:rgba(236,230,255,.45); padding:4px 10px; }
  .tab { text-align:left; color:rgba(236,230,255,.78); padding:10px 12px; border-radius:11px; font-size:13.5px; position:relative; }
  .tab:hover { color:#fff; background:rgba(255,255,255,.07); }
  .tab.active { color:#fff; background:linear-gradient(90deg,rgba(155,77,255,.9),rgba(109,24,214,.6)); box-shadow:0 8px 18px -8px rgba(124,34,230,.7); }
  .tab.active::before { content:""; position:absolute; left:-12px; top:8px; bottom:8px; width:4px; border-radius:0 4px 4px 0; background:#e879f9; }
  .team-switch select { width:100%; min-width:0; background:rgba(255,255,255,.08); color:#fff; border:1px solid rgba(255,255,255,.14); box-shadow:none; }
  .team-switch select option { color:#1a1240; }
  .profile-wrap { border-top:1px solid rgba(255,255,255,.08); padding-top:12px; }
  .avatar-btn { width:100%; background:rgba(255,255,255,.07); color:#fff; border:1px solid rgba(255,255,255,.12); box-shadow:none; border-radius:14px; }
  .avatar-btn .who-txt small, .caret { color:rgba(236,230,255,.6); } .caret { margin-left:auto; }
  .menu { top:auto; bottom:calc(100% + 8px); left:0; right:auto; width:100%; }
  .toolbar { margin:10px 14px 0; }
  .tabpane { padding:12px 14px 30px; }
}
#v2Title { display:flex; align-items:center; justify-content:space-between; gap:10px; margin:14px 18px 2px; }
#v2Title h2 { margin:0; font-size:22px; color:#1a1240; }
#v2Title small { color:var(--muted); font-size:12px; }
.v2-hello { margin:2px 0 14px; } .v2-hello h2 { margin:0; font-size:22px; } .v2-hello p { margin:3px 0 0; color:var(--muted); font-size:12.5px; }
.v2-charts { display:grid; grid-template-columns:2fr 1fr; gap:14px; margin-bottom:14px; }
.v2-chart { border-radius:18px; padding:16px; }
.v2-chart h4 { margin:0; font-size:13.5px; } .v2-chart .sub { font-size:11.5px; color:var(--muted); }
.v2-bars { display:flex; align-items:flex-end; gap:14px; height:150px; margin-top:10px; padding:0 6px; border-bottom:1px solid var(--line); }
.v2-col { flex:1; display:flex; flex-direction:column; align-items:center; gap:5px; font-size:10.5px; color:var(--muted); }
.v2-col b { color:var(--ink); font-size:11px; }
.v2-col i { display:block; width:100%; max-width:38px; min-height:3px; border-radius:8px 8px 3px 3px; background:linear-gradient(180deg,#9b4dff,#6d18d6); }
.v2-col.today i { background:linear-gradient(180deg,#1e1b6b,#9b4dff); }
.v2-donut { width:128px; height:128px; border-radius:50%; margin:10px auto; display:grid; place-items:center; }
.v2-donut div { width:84px; height:84px; border-radius:50%; background:#fff; display:grid; place-items:center; text-align:center; font-weight:700; font-size:20px; line-height:1.1; }
.v2-donut small { display:block; font-size:10px; color:var(--muted); font-weight:500; }
.v2-leg { display:grid; grid-template-columns:1fr 1fr; gap:4px 10px; font-size:11.5px; color:#3d3560; }
.v2-leg span::before { content:""; display:inline-block; width:8px; height:8px; border-radius:50%; margin-right:6px; background:var(--c); }
@media (max-width: 900px) { .v2-charts { grid-template-columns:1fr; } #v2Title { display:none; } }
`;
(function v2Mount() {
  const st = document.createElement("style"); st.id = "v2css"; st.textContent = V2_CSS; document.head.appendChild(st);
  const t = document.createElement("div"); t.id = "v2Title"; t.innerHTML = `<h2></h2><small></small>`;
  const hdr = document.querySelector("#appScreen > header"); if (hdr) hdr.after(t);
  const kp = $("kpis"); if (kp) kp.insertAdjacentHTML("beforebegin", `<div class="v2-hello"><h2 id="v2Hi"></h2><p id="v2HiSub"></p></div><div class="v2-charts" id="v2Charts"></div>`);
})();
function v2SetTitle() {
  const b = document.querySelector(".tab.active");
  const el = document.querySelector("#v2Title h2"); if (!el) return;
  const onDash = b && b.dataset.tab === "dashboard";
  $("v2Title").style.display = onDash ? "none" : "";
  el.textContent = b ? b.textContent.trim() : "";
  document.querySelector("#v2Title small").textContent = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" }).format(new Date(nowMs())) + " · Amazon time (PT)";
}
const v2PtDay = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
function v2Charts() {
  if (!me || !$("v2Charts")) return;
  const all = Object.values(tasks);
  const h = new Date().getHours();
  $("v2Hi").textContent = `${h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"}, ${(me.name || "").split(" ")[0] || "there"}`;
  const od = all.filter(isOverdue).length;
  $("v2HiSub").textContent = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long", month: "short", day: "numeric" }).format(new Date(nowMs())) + ` · Amazon time (PT) · ${od} overdue`;
  const days = []; for (let i = 6; i >= 0; i--) days.push(v2PtDay(nowMs() - i * 86400000));
  const cnt = Object.fromEntries(days.map((d) => [d, 0]));
  all.forEach((t) => {
    if (t.status === "Completed" && t.completedAt && !isOngoing(t)) { const d = v2PtDay(toDate(t.completedAt).getTime()); if (d in cnt) cnt[d]++; }
    (t.history || []).forEach((x) => { if (x.day && /^Completed for/.test(x.action || "") && x.day in cnt) cnt[x.day]++; });
  });
  const max = Math.max(1, ...Object.values(cnt));
  const wd = (d) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" }).format(new Date(d + "T12:00:00Z"));
  const bars = days.map((d, i) => `<div class="v2-col${i === 6 ? " today" : ""}"><b>${cnt[d]}</b><i style="height:${Math.round((cnt[d] / max) * 118)}px"></i>${i === 6 ? "Today" : wd(d)}</div>`).join("");
  const open = all.filter((t) => t.status !== "Completed" || isOngoing(t));
  const ovd = open.filter(isOverdue);
  const seg = [["Assigned", open.filter((t) => t.status === "Not Started" && !isOverdue(t)).length, "#64748b"],
    ["In progress", open.filter((t) => t.status === "In Progress" && !isOverdue(t)).length, "#7c22e6"],
    ["On hold", open.filter((t) => t.status === "On Hold" && !isOverdue(t)).length, "#f59e0b"],
    ["Overdue", ovd.length, "#e11d48"]];
  const tot = seg.reduce((s, x) => s + x[1], 0);
  let acc = 0; const stops = tot ? seg.map(([, n, c]) => { const a = acc; acc += (n / tot) * 100; return `${c} ${a}% ${acc}%`; }).join(",") : "#e5e7eb 0 100%";
  $("v2Charts").innerHTML = `<div class="v2-chart glass"><h4>Tasks completed</h4><div class="sub">Last 7 days (PT) · includes ongoing completions</div><div class="v2-bars">${bars}</div></div>
    <div class="v2-chart glass"><h4>Open tasks by status</h4><div class="sub">Right now</div><div class="v2-donut" style="background:conic-gradient(${stops})"><div>${tot}<small>open</small></div></div>
    <div class="v2-leg">${seg.map(([l, n, c]) => `<span style="--c:${c}">${l} ${n}</span>`).join("")}</div></div>`;
}
{
  const _rd = renderDashboard; renderDashboard = function () { _rd(); try { v2Charts(); } catch (e) { console.warn("v2 charts", e); } };
  const _sw = switchTab; switchTab = function (tab) { _sw(tab); v2SetTitle(); };
  document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", v2SetTitle));
  setTimeout(v2SetTitle, 0);
}

// ===== V2.1 GLASS + FIT (part of V2 design; delete together with the V2 block to go back) =====
(function v21Mount() {
  const st = document.createElement("style"); st.id = "v21css";
  st.textContent = `
body { background: radial-gradient(1000px 760px at 88% 70%, rgba(176,38,255,.95) 0%, transparent 62%),
  radial-gradient(800px 600px at 5% 5%, #15104a 0%, transparent 70%), linear-gradient(120deg,#17104a 0%,#33108a 42%,#7a12dc 78%,#5c0cb8 100%) !important;
  background-attachment: fixed !important; }
.bg-orbs { display:none; }
.glass { background:linear-gradient(145deg,rgba(255,255,255,.78),rgba(255,255,255,.58)) !important; border:1px solid rgba(255,255,255,.55) !important;
  backdrop-filter:blur(18px) saturate(140%); -webkit-backdrop-filter:blur(18px) saturate(140%); box-shadow:0 18px 40px -18px rgba(10,0,40,.55) !important; }
th { background:rgba(255,255,255,.35) !important; }
th, td { border-bottom-color:rgba(26,18,64,.08); }
tr.overdue td { background:rgba(255,228,234,.72) !important; }
tr.ongoing td { background:rgba(245,238,255,.70) !important; }
tbody tr:hover { background:rgba(255,255,255,.35) !important; }
.cred-table td.cr-store, .cred-table td.cr-client { background:rgba(245,240,255,.75) !important; }
@media (min-width: 901px) {
  #appScreen { position:relative; isolation:isolate; background:transparent !important; box-shadow:none !important; }
  #appScreen::before { content:""; position:absolute; inset:0; border-radius:24px; z-index:-1; pointer-events:none;
    background:linear-gradient(160deg,rgba(255,255,255,.14),rgba(255,255,255,.06)); border:1px solid rgba(255,255,255,.22);
    backdrop-filter:blur(22px); -webkit-backdrop-filter:blur(22px); box-shadow:0 30px 70px -20px rgba(0,0,0,.55); }
  .topbar { background:linear-gradient(180deg,rgba(18,10,58,.55),rgba(40,10,105,.45)) !important; backdrop-filter:blur(22px); -webkit-backdrop-filter:blur(22px);
    border:1px solid rgba(255,255,255,.16) !important; }
}
#v2Title h2, .v2-hello h2, .tabpane > h3, .section-head h3 { color:#fff !important; text-shadow:0 2px 12px rgba(10,0,40,.35); }
#v2Title small, .v2-hello p, .section-head .muted, .tabpane > .muted, .tabpane > p.small, .legend, .empty { color:rgba(240,234,255,.85) !important; }
.legend b { color:#fff; }
.card .lbl, .v2-chart .sub { color:#4b4370; }

/* fit at 100% zoom */
#taskToolbar select, .toolbar select { width:auto; max-width:190px; }
#taskToolbar input[type=date] { width:136px; }
td select, td input[type=date], td input.inl { width:100%; }
td select.inl:not([data-st]) { min-width:84px; max-width:170px; }
td select.inl[data-st] { width:auto; }
.msel-btn { max-width:118px; }
td.title-cell { min-width:120px; max-width:260px; }
td input[type=date] { width:100%; min-width:118px; max-width:132px; }
.tm-btns { flex-wrap:wrap; }
th, td { padding:8px 6px; }

/* Generate OTP stays on screen while scrolling */
.otp-box { position:sticky; top:10px; z-index:15; }
`;
  document.head.appendChild(st);
})();

// V2.1b: profile menu readable in the dark sidebar
(function () {
  const st = document.createElement("style"); st.id = "v21bcss";
  st.textContent = `
.topbar .menu { background:linear-gradient(180deg,rgba(28,14,78,.96),rgba(52,16,120,.96)) !important; border:1px solid rgba(255,255,255,.16) !important; box-shadow:0 18px 40px -12px rgba(0,0,0,.7) !important; }
.topbar .menu-item { color:#ece6ff; }
.topbar .menu-item:hover { background:rgba(255,255,255,.12); color:#fff; }
.topbar .menu-item.danger-txt { color:#fb7185; }
`;
  document.head.appendChild(st);
})();

// ===== V2.2 TRUE GLASS + 80% SCALE (part of V2 design; delete with the V2 blocks to go back) =====
(function v22Mount() {
  const st = document.createElement("style"); st.id = "v22css";
  st.textContent = `
@media (min-width: 901px) {
  html { zoom:.8; }
  #appScreen { min-height:calc(125vh - 28px) !important; }
  .topbar { height:calc(125vh - 28px); bottom:auto !important; }
}
.glass { background:linear-gradient(145deg,rgba(255,255,255,.34),rgba(255,255,255,.16)) !important; border:1px solid rgba(255,255,255,.42) !important;
  backdrop-filter:blur(24px) saturate(160%); -webkit-backdrop-filter:blur(24px) saturate(160%);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.55), inset 0 -1px 0 rgba(255,255,255,.08), 0 18px 40px -18px rgba(10,0,40,.6) !important; }
th { background:rgba(255,255,255,.16) !important; color:#f3edff !important; }
th, td { border-bottom-color:rgba(255,255,255,.16) !important; }
td { color:#ffffff; }
td .muted, td .small, .tm-start, td.title-cell .desc, .client-id { color:rgba(240,234,255,.78) !important; }
tr.overdue td { background:rgba(255,70,110,.16) !important; }
tr.ongoing td { background:rgba(170,120,255,.14) !important; }
tbody tr:hover { background:rgba(255,255,255,.10) !important; }
td a, .cr-link, .cred-table td.cr-client { color:#e9d5ff !important; }
.cred-table td.cr-store, .cred-table td.cr-client { background:rgba(255,255,255,.10) !important; color:#fff !important; }
.cr-in { color:#fff; } .cr-in:hover, .cr-in:focus { background:rgba(255,255,255,.14) !important; }
.cr-copy, .cr-del { color:rgba(240,234,255,.75); }
select.inl:not([data-st]), input.inl { color:#fff; }
select.inl option, select option { color:#1a1240; background:#fff; }
tr:hover select.inl:not([data-st]), tr:hover input.inl, select.inl:focus, input.inl:focus { background-color:rgba(255,255,255,.14) !important; border-color:rgba(255,255,255,.3) !important; }
input[type=date]::-webkit-calendar-picker-indicator { filter:invert(1); }
.toolbar input, .toolbar select, .search-bar input, #otpSecret, .otp-box input { background:rgba(255,255,255,.14) !important; color:#fff !important; border:1px solid rgba(255,255,255,.28) !important; box-shadow:none !important; }
.toolbar input::placeholder, .search-bar input::placeholder, #otpSecret::placeholder { color:rgba(240,234,255,.6); }
.toolbar label, .toolbar .small { color:rgba(240,234,255,.85) !important; }
.otp-title, .otp-hint { color:#fff !important; } .otp-out { background:rgba(255,255,255,.16) !important; border-color:rgba(255,255,255,.45) !important; } #otpCode { color:#fff !important; }
.msel-btn { background:rgba(255,255,255,.16); color:#fff; border-color:rgba(255,255,255,.3); }
button.secondary { background:rgba(255,255,255,.18) !important; color:#fff !important; border:1px solid rgba(255,255,255,.35) !important; box-shadow:inset 0 1px 0 rgba(255,255,255,.4), 0 6px 14px -8px rgba(0,0,0,.5) !important; }
.card .num { background:none !important; -webkit-text-fill-color:#fff; color:#fff !important; }
.card .lbl, .v2-chart .sub, .v2-leg, .v2-col { color:rgba(240,234,255,.82) !important; }
.v2-chart h4, .v2-col b, .card h3 { color:#fff !important; }
.v2-donut div { background:rgba(30,16,80,.55) !important; color:#fff; backdrop-filter:blur(10px); }
.v2-bars { border-bottom-color:rgba(255,255,255,.2) !important; }
.client-head { background:rgba(255,255,255,.12) !important; color:#fff; }
.total-row td { background:rgba(255,255,255,.14) !important; }
.rev-card, .rev-card .who, .rev-card .amt { color:#fff; } .rev-card .sub, .bar-legend { color:rgba(240,234,255,.8) !important; }
.list li { color:#fff; }
.empty { color:rgba(240,234,255,.85) !important; }
.tm .live-timer, .live-timer { color:#ffe066 !important; } .tm .live-timer.paused { color:rgba(240,234,255,.7) !important; }
dialog.glass, dialog { background:linear-gradient(145deg,#ffffff,#f6f2ff) !important; }
dialog td { color:#1a1240; } dialog th { color:#6b6489 !important; background:#f1edfb !important; } dialog button.secondary { color:#1a1240 !important; background:#f1edfb !important; border-color:#d6cdef !important; }
`;
  document.head.appendChild(st);
})();
// V2.2b: history popup scrolls
(function () { const st = document.createElement("style"); st.textContent = "#historyList { max-height:62vh; overflow-y:auto; padding-right:4px; }"; document.head.appendChild(st); })();

// ===== V2.3 DARKER GLASS (part of V2 design) =====
(function v23Mount() {
  const st = document.createElement("style"); st.id = "v23css";
  st.textContent = `
body { background: radial-gradient(900px 700px at 90% 75%, rgba(140,30,220,.55) 0%, transparent 60%),
  radial-gradient(800px 600px at 0% 0%, #0a0726 0%, transparent 70%), linear-gradient(120deg,#07051a 0%,#140a3d 45%,#2e0b6e 80%,#1d0850 100%) !important; background-attachment:fixed !important; }
@media (min-width: 901px) {
  #appScreen::before { background:linear-gradient(160deg,rgba(14,8,40,.55),rgba(20,8,55,.45)) !important; border-color:rgba(255,255,255,.10) !important; }
  .topbar { background:linear-gradient(180deg,rgba(8,5,26,.80),rgba(22,8,60,.75)) !important; border-color:rgba(255,255,255,.10) !important; }
  .tab { color:rgba(236,230,255,.85) !important; }
}
.glass { background:linear-gradient(145deg,rgba(40,22,100,.55),rgba(20,10,55,.55)) !important; border:1px solid rgba(180,140,255,.22) !important;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.12), 0 18px 40px -18px rgba(0,0,0,.8) !important; }
th { background:rgba(10,5,30,.45) !important; color:#cbb8ff !important; }
th, td { border-bottom-color:rgba(255,255,255,.08) !important; }
tbody tr:hover { background:rgba(155,77,255,.12) !important; }
tr.overdue td { background:rgba(225,29,72,.16) !important; }
tr.ongoing td { background:rgba(124,34,230,.16) !important; }
.toolbar input, .toolbar select, .search-bar input, #otpSecret, .otp-box input, .msel-btn { background:rgba(0,0,0,.30) !important; border-color:rgba(180,140,255,.30) !important; }
button.secondary { background:rgba(255,255,255,.08) !important; border-color:rgba(180,140,255,.35) !important; }
.cred-table td.cr-store, .cred-table td.cr-client { background:rgba(124,34,230,.18) !important; }
.otp-out { background:rgba(0,0,0,.30) !important; border-color:rgba(180,140,255,.5) !important; }
.v2-donut div { background:rgba(8,5,26,.85) !important; }
.card .lbl, .v2-chart .sub, .v2-leg, .v2-col, td .muted, td .small, .tm-start, td.title-cell .desc { color:rgba(220,210,255,.75) !important; }
`;
  document.head.appendChild(st);
})();

// ===== V2.4 names color, font, darker, sparkles, cursor, creds OTP column =====
(function v24Mount() {
  const ARW = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABYAAAAgCAYAAAAWl4iLAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAJcEhZcwAAA+gAAAPoAbV7UmsAAAAHdElNRQfqDBgNEDPWnOAhAAAFFklEQVRIx62WW4xdUxjHf9++zeyZOXM5PaOmpqN00IaibhNUkKi2rg+iaEbQShCViFviBREPQqYuD0TiRQWhicuLVjwo6pa6TLRUVTBMmdIzc25777PP2Xt9Hs5plbY0wz9Z2WvtvfZv/bPXt/7ZNvAssBD4GEj5/yRvYblTwE2AjVj/E9ftWC8nrFBmzJsAVmB7guP9Z6wFigwswrrg/pl09z9MWrsM2wXHAWv67i1QaE+QReepXHPPbHp6R4iDpWQyoDptsIOA9tShv4rMu1DJFefqU2seIz8VAe9O37EFZBOYHaP9Mdy0VLn3xnlkO58EhqYPFoVsvQGdFYtkFfeGK9W9ZdWJdHQ8ASyYtmPtSpBsgiM2reUW8csZMlfeqO1XrRyixX8cGARpviKHCAZstWgpt+JP+vj5Nvy8L36lmxmX36Fdi68/H9tdAzq7AT20DXVQ8AIPP+/jlgUncnFDFydyxYm6tGPZfbiT1Yt3f7w2wqS3A78eIlhwKx7+ZBtOSXAjBydycSIXL7KlPTpMZ53zkHw3Vb3ix29ejlFzJ/D7v4JFwas0HDtlwYkcvMihLbToCKEzUOkM+3TuSQ9b75WiFdt2vlEBvdfCKhrMvztuzft4FfBDi0wImQA6Q6EzgEygdIUDzBkYsV6uVFeNFjeUDeZBCzswB8ktB6AlsOjKO3SUDZ0hdAbSBDcXCJBMaLQrOJqBzIi7JghWf5a8XwZ91MKJDcl+YNuyveHZR140eFTbKeQKSK4g5AqQK0KuAL0FyBWF3oLIjALMCQ9jvi7wtqafn/YbvwSCfK4HiFvbtrzhY/uWDR7rLWRGQaV3L6x5LQi9RegugVdF6glkOIJ+a17rV+bT06fYNQWMwl8/uG1b3vCJ2WWDx9sLyRVUcnuhQq4g9DSAJAmEBgKQikJGjqRX5rZtN5uHKuQngK0ge4vcdsQbPiOzbPBk3eNYyBWF7hK0RA1gZCBACFUIEQJFAiDDXDplTvv35pOhiKkfBXvbngPkiEJ3GY5Iob0itEVg16FuIARiFWJVqmijD8QIsSJVRY/iUr3AqvatN3c9WuKnCrABwLEUsmU4PAStQbIvEKgqxAoxEGisu3UXkSZSA2KQmkIXpzJfVs75TB95LCGMgPcaByQCdSDYB1Rr9htOG+MdZgvPJzekMeGuJlMUUARDSkq9DVgObHa0CShqAxwrWkOYMDsx+NhkiVUlBmz6cekxv7J1DbBuT4j9TSEQWQpEQEmhpGjZwBfph4zUr9bXkxEtmoSiokUFozM5RoY9G38xUAIZ+2tjrJkjagGETcclY/jIrJdnk5vz3+qmpzebV37eoV9KWYVic04vl2iWUxYBSxoVsG/7U5YiRCoUTcrG9EVZm6weH9ctd4PcNcn3r242z2tB65RMw3Vd++jj6g6LluuAbsE/YFZYIAQa83b6jKxL796R54fVHv5zQBXM2h36xtiYjlJWCDSVKjE5lmiGBecA57vMPyDYFuxrCzoxOKqvjVb47bZBlm4oMkZKHbB/rzHVl+Kd2c25klIjJRILj5RKyyQftKaMv9movL+BDcnyIuP5OuGtwAdFfiahuue5gk5UmVjSxalZjyyGCEMNmzam2DSrzuQXwPb9wM2dfAHYKljsH4H27oTCTNCzexiSmN3k2Sg7eSkt8/W4IX4H2MbBZR/kvgDMb+Hw7QOs0h7OKttkNgF3AMfRzPRpSizgAWAjsBKYJdj806/AH0RUb35WCycYAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTEyLTI0VDEzOjE2OjIyKzAwOjAwVlzp7gAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMC0xOFQxMDo1NDoxNCswMDowMEO0IkcAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTItMjRUMTM6MTY6NTErMDA6MDBLOWMJAAAAAElFTkSuQmCC";
  const HND = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAB8AAAAgCAYAAADqgqNBAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAJcEhZcwAAA+gAAAPoAbV7UmsAAAAHdElNRQfqDBgNEDPWnOAhAAAIOklEQVRIx72Wa3BcdRXAf+d/797H7mY3zSZpSZo27dC09DFWwRYBC5QORVBRBB3FGeWhiDCOH9TxiU4/gMDoOIDPIgpDHZGhioxYpUpRGaSUMpSWlja0hJBX0yRNsrt3976OH5JCOzTKB/B8uXP//5nzO6//OQdOKh7AMsH6vU3hIJj7gE7+T+IJ9q9auSRdyu1pM+siMD8Dsm8nxMxw3uHQvGYOl8osVjGPq60snZcB7wZ5x+EtLq05n3YMLnm6aOKcEvBBMG8bfSa4gqiFj0VebAq0st5kKK2HpP2dhh8OGSkn1LDJq4VPI6u1wIolwJnHQp9jNj5Nbzt8MGK0u84gNgUscni00cw6D2SdYCwwVBgiYBTBvK5KsDBYGGwEg8GeEW7NYFOixMtzLD67lQuxcCWDg00ig2whZvIR0A7gMuA9oHUwR0ABbVR0pZIuAI0sTDklPSllBrPSFNhZ4cWaTd3zpAEHyLJECzq/c5iha3PMvnyRrF9iEO3Wxw5N0P894KBD9qYOWbbawTW9uqe7zNjNwB8BbTQtHE2H/3suiswBWFFkac/HZL9+3qTpDSZNv2zCdIV8NjbYkxeb2/UWu5b+wA7Sa61NWqD1VQd/1xXWTXq306u/cQ/rV+x7tETbPmD5sToRzHSapsNu4eJQIEOWDDnKHAaopdQuWihrOtvNEnxBCkaY4IAM6W73w9Z39RRpJ2ssmW+69KX0n0Vf/Nk3Zu7UU8wcZpkcS80yDukLsw7orh6gCKwFjQzWYSWdCntCnYR6hinzwqniMZWY6rPj7DyvIB8iA3hipMMsJpcWKYolBTOVN09cFprFOqBCq2kgh4oj4ImjbdImwPWnOWc0znUX53cEW/eNxUPXAU/ZTDXyiwzOxYKVSQieg/QRSA8p7Bjh+VpWKm6WHK5AB3NokCINAgWBDOALssDMZzg5QFGUrIAY0AyEGsts6VzwhY47aS+uVHvwGyu29N9xqZI+bQNXt7B8w0pzVcknT49uu3K//vnTAUdvAvaN6oHhlIGOolmkDioZmccF1sdpN80URKfhwjnWubSaAn7GJnKg6kHgK155Huc712t+7hkMZm2csBMzYDckGho7Q+6Ks8yNpTPNdZoRgE/ZL6S/fe+jyS0bhzl42xi9r0ywf+4yWYQFlGQOV5obcMXGARwBY5Ql3koWuO9ixBMqPlQ8peojy9uvoeob+rKGag4dG1NUUBRsJalaBFoQxRbEIacXWlfpPDN37n3xV7/To7uDQX2eglyCPQ1zcLCNggWhA4EHFQ8qvlDxdBoOFR+qXm7q31eqWRjvm+oGAHZM7YFnddNZZ3Jh43xZqjaKI4Y1rNdmcVpujT5Hd/qM+hKQFQ9jILGVqptMwwxVX6l4CRXfUDnmuZ9Q9WT6bMqgag7G87w+GC2Q7nH6Z0VMrHqfdb40ik9WkKzAqdYCOqSdEenn/e55iOfLZB6OFpWH40305ScxrfM5UlQeG7mb0YISt81lpCjs6n+QPjNAfcGpjBaUowWlXFTG+56S8p6tO0jTLTZoBfjhv9PNK7qSrguuyXwNTxzNCGIZuMD9CCuddVT8BqrT4at4ypOT25jtnIHduoZxJ2Xn3i20tefoaF3NpKsc2PEEZDpobVlHmIlIvJgkC6E9AWlSB9Jj7fW1GtVvPhT/+N5l1pLTPuBernUHLXtIxbOo+kXK09Bj+QwGDOMNhr5WZdyBmmsYKwjSAoGr1LKCySnVUp3YrhN7MYmXUC/3pqRp//FwlrP2md38fcNd8Ya7ik3zS+2Nq7TspScUzwlfD6QBXmuBSUepuTCZTzHNMZETErsJJhsRNAXEmRqJl2iUThIOH6oAB04YLHt4HGDzgWR3109rt37rM7M2ZtL8LK34KsdDq75S9pSKB3EeTItSt1MiNyXMRwRNNWKnPh3miFppCh5nlXDfPolffmkA2H0CXKceQAj8YufElnPnBA+sXbbwOi17aMVDqv4bIa96EHhKkk9xSiGRFZBkEsJ8SFCqEjshsRej2YiguUps1zT2EuIn/qI6NPw40DvTSB2MkuqPnuzduNJauXaWae2i7KZU/Slg6KXEbkzkJUguolaqEZmAxEmIGkI4Dp7mIpKmgERi0mf3Cg9u6SeO75928s2bjJAB5LEjIy9s3rH/J/Q11TjckupYKaJcqhM0BQRNAUkmIsrWCUpVglKVxI4Ic3WC5oCgFBC7IYnExLGq9lTglnsjunvvBtlOS3GmTSYFiCE9WD568FztXDBbTltEmK8RNYQSNoREhZD60VfRrjaSZW1Td0M9pKd3Ene1kJCih4ahoU2luQt+/gD87qGtxPG3gXGq9WlHZ5QMEH0iM7frjqYbb27NnH2Wxm5E4iYSezGxVSPJJiRZJXYS0lqIqo3UbKhYMA5SzSh7u0k3fGmA/p5PAv84nmDNDFeAl9KJkeHavu2r0oXNDcnKDsKGOmGhLlFjRJRNSEhJA6NSdpEhkFEPOZJBRlxh1EU33w87t/4auAdjp2j6VuDHciC7dOLoYDTUc37y0dVefIojUSYmiYBJC0YzyKgL219Gv3+rMJkV8ZZOGdAfkf7tnklGDt0O7DsefNKCO7kBPKo9rx6M+vsljhwY8ZCBLNKXRfpzKvtDdOMvE7b9dZvef8cIT78oMpiFYREJagEwdjLF/8vzNx6BcjlzOjtlRJXdg7B3EPYPIvsH0Yc3Kf/6w59Iky8yeWRCe/ecjuQ9CUZJX9lmUx7cDjz3ZqVvTWzgNvL59diOogoq02s6QnWimzT+OrAX8IFrcPJXYbku4aSQhJuA24D4eKX/AXFzy+HINz1WAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTEyLTI0VDEzOjE2OjIyKzAwOjAwVlzp7gAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMC0xOFQxMDo1NDoxNCswMDowMEO0IkcAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTItMjRUMTM6MTY6NTErMDA6MDBLOWMJAAAAAElFTkSuQmCC";
  const lk = document.createElement("link"); lk.rel = "stylesheet";
  lk.href = "https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible:ital,wght@1,700&display=swap";
  document.head.appendChild(lk);
  const st = document.createElement("style"); st.id = "v24css";
  st.textContent = `
html body, body *, body input, body button, body select, body textarea { font-family:'Atkinson Hyperlegible', system-ui, sans-serif !important; font-style:italic !important; font-weight:700 !important; }
.live-timer, #otpCode, .cr-otp { font-variant-numeric:tabular-nums; }
body { background: radial-gradient(900px 700px at 92% 80%, rgba(110,20,190,.35) 0%, transparent 60%),
  linear-gradient(120deg,#03020c 0%,#090520 45%,#150838 80%,#0c0424 100%) !important; background-attachment:fixed !important; }
@media (min-width: 901px) {
  #appScreen::before { background:linear-gradient(160deg,rgba(6,4,20,.72),rgba(12,5,34,.66)) !important; }
  .topbar { background:linear-gradient(180deg,rgba(4,3,14,.92),rgba(12,5,34,.88)) !important; }
}
.glass { background:linear-gradient(145deg,rgba(22,12,58,.72),rgba(10,6,30,.74)) !important; border-color:rgba(170,130,255,.20) !important; }
th { background:rgba(4,2,14,.6) !important; }
.v24-name { display:inline-block; padding:2px 8px; border-radius:7px; color:#fff !important; border:1px solid; }
.msel-btn.v24-col { color:#fff !important; }
.msel-btn.v24-col .msel-caret, .msel-btn.v24-col .muted { color:#fff !important; }
.otp-box { display:none !important; }
.cred-table th.v24-store, .cred-table td.cr-store { display:none !important; }
.cr-otp { white-space:nowrap; cursor:url(${HND}) 8 0, pointer !important; }
.cr-otp b { font-size:15px; letter-spacing:1px; color:#7dffcf; }
.cr-otp small { color:rgba(220,210,255,.7); margin-left:6px; }
.v24-sp { position:fixed; width:6px; height:6px; border-radius:50%; pointer-events:none; z-index:99999; animation:v24sp .8s ease-out forwards; }
@keyframes v24sp { from { opacity:.9; transform:translate(0,0) scale(1); } to { opacity:0; transform:translate(var(--dx),var(--dy)) scale(.2); } }
html, body { cursor:url(${ARW}) 0 0, auto !important; }
a, button, select, label, summary, [role=button], .tab, .msel-btn, .msel-item, input[type=checkbox], input[type=radio], .cr-copy { cursor:url(${HND}) 8 0, pointer !important; }
input[type=text], input[type=password], input[type=email], input[type=search], input:not([type]), textarea { cursor:text !important; }
`;
  document.head.appendChild(st);

  // 1) one colour per employee name
  const hue = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return (h * 137.508) % 360; };
  const paint = (el, name) => { const h = hue(name); el.style.setProperty("background", `hsl(${h},62%,34%)`, "important"); el.style.setProperty("border-color", `hsl(${h},75%,58%)`, "important"); };
  function colorNames() {
    document.querySelectorAll(".msel-btn[data-msel^='asg:']").forEach((b) => {
      const t = tasks[b.dataset.msel.slice(4)]; const id = t && assigneesOf(t)[0]; if (!id) return;
      const n = userName(id); if (b.dataset.v24 === n && b.style.getPropertyValue("background")) return;
      b.dataset.v24 = n; b.classList.add("v24-col"); paint(b, n);
    });
    document.querySelectorAll("td > .small.muted").forEach((d) => {
      if (!d.textContent.startsWith("by ")) return;
      const td = d.parentElement, tn = td.firstChild;
      if (!tn || tn.nodeType !== 3 || !tn.textContent.trim()) return;
      const sp = document.createElement("span"); sp.className = "v24-name";
      sp.textContent = tn.textContent; paint(sp, tn.textContent.split(",")[0].trim());
      td.replaceChild(sp, tn);
    });
  }
  let q = false;
  new MutationObserver(() => { if (q) return; q = true; requestAnimationFrame(() => { q = false; colorNames(); }); })
    .observe(document.body, { childList: true, subtree: true });

  // 2) sparkles behind the mouse
  let last = 0; const cols = ["#c4b5fd", "#f0abfc", "#67e8f9", "#fde68a", "#ffffff"];
  document.addEventListener("mousemove", (e) => {
    const now = performance.now(); if (now - last < 28) return; last = now;
    const z = document.documentElement.currentCSSZoom || parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const s = document.createElement("span"); s.className = "v24-sp";
    const c = cols[Math.floor(Math.random() * cols.length)], r = 3 + Math.random() * 4;
    s.style.cssText = `left:${e.clientX / z - r / 2}px;top:${e.clientY / z - r / 2}px;width:${r}px;height:${r}px;background:${c};box-shadow:0 0 6px ${c};--dx:${(Math.random() - .5) * 24}px;--dy:${8 + Math.random() * 22}px`;
    document.body.appendChild(s); setTimeout(() => s.remove(), 820);
  }, { passive: true });

  // 3) Credentials: hide Store, add live OTP code column beside 2FA
  const keys = new Map();
  const keyFor = (sec) => { if (!keys.has(sec)) { const b = b32Bytes(sec); keys.set(sec, b ? crypto.subtle.importKey("raw", b, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]).catch(() => null) : Promise.resolve(null)); } return keys.get(sec); };
  async function code(sec) {
    const k = await keyFor(sec); if (!k) return null;
    const now = Math.floor(nowMs() / 1000), step = Math.floor(now / 30);
    const m = new ArrayBuffer(8), v = new DataView(m); v.setUint32(0, Math.floor(step / 4294967296)); v.setUint32(4, step >>> 0);
    const h = new Uint8Array(await crypto.subtle.sign("HMAC", k, m)), o = h[h.length - 1] & 15;
    const n = (((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1000000;
    return { c: String(n).padStart(6, "0"), left: 30 - (now % 30) };
  }
  async function tickOtp() {
    for (const td of document.querySelectorAll("#credTable td.cr-otp")) {
      const sec = (td.dataset.sec || "").trim();
      if (!sec) { td.innerHTML = '<span class="muted">—</span>'; td.dataset.c = ""; continue; }
      const r = await code(sec);
      if (!r) { td.innerHTML = '<span class="muted small">invalid</span>'; td.dataset.c = ""; continue; }
      td.dataset.c = r.c; td.title = "Click to copy";
      td.innerHTML = `<b>${r.c.slice(0, 3)} ${r.c.slice(3)}</b><small>${r.left}s</small>`;
    }
  }
  function addOtpCol() {
    const tb = $("credTable"); if (!tb) return;
    const hr = tb.querySelector("thead tr");
    if (hr && !hr.querySelector(".v24-code")) {
      const ths = [...hr.children]; ths[0]?.classList.add("v24-store");
      const fa = ths.find((th) => th.textContent.trim() === "2FA");
      if (fa) { const th = document.createElement("th"); th.className = "v24-code"; th.textContent = "Code"; fa.after(th); }
    }
    tb.querySelectorAll("tbody tr").forEach((tr) => {
      tr.querySelectorAll("td[colspan='8']").forEach((td) => (td.colSpan = 9));
      if (!tr.hasAttribute("data-pid") || tr.querySelector(".cr-otp")) return;
      const cells = [...tr.children].filter((td) => !td.classList.contains("cr-store") && !td.classList.contains("cr-client"));
      const fa = cells[3]; if (!fa) return;
      const inp = fa.querySelector(".cr-in");
      const sec = inp ? inp.value : (creds[tr.dataset.pid]?.[tr.dataset.cid]?.twofa || "");
      const td = document.createElement("td"); td.className = "cr-otp"; td.dataset.sec = sec; fa.after(td);
    });
    tickOtp();
  }
  const _rc = renderCreds;
  renderCreds = function () { _rc(); if (currentTab === "creds") addOtpCol(); };
  $("credTable").addEventListener("input", (e) => {
    const inp = e.target.closest(".cr-in[data-f='twofa']"); if (!inp) return;
    const td = inp.closest("tr").querySelector(".cr-otp"); if (td) { td.dataset.sec = inp.value; tickOtp(); }
  });
  $("credTable").addEventListener("click", async (e) => {
    const td = e.target.closest("td.cr-otp"); if (!td || !td.dataset.c) return;
    try { await navigator.clipboard.writeText(td.dataset.c); toast("Code copied"); } catch (err) { toast("Copy failed"); }
  });
  setInterval(() => { if (currentTab === "creds") tickOtp(); }, 1000);
  try { if (currentTab === "creds") renderCreds(); } catch (e) {}
})();


// ===== V2.5 Calibri bold 13px (replaces V2.4 font) =====
(function v25Mount() {
  const st = document.createElement("style"); st.id = "v25css";
  st.textContent = `
html body, body *, body input, body button, body select, body textarea { font-family:Calibri, Carlito, 'Segoe UI', sans-serif !important; font-style:normal !important; font-weight:700 !important; }
body, td, th, input, select, button, textarea, label, .tab, .msel-btn, .msel-item, .small, small, .muted { font-size:13px !important; }
`;
  document.head.appendChild(st);
})();

// ===== V2.6 smaller cursor (24px) =====
(function v26Mount() {
  const ARW = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAYCAMAAADEfo0+AAAC01BMVEUAAAAAAQMAAgYAAQETARUCAAMFAAYCAAQBAAMXAEsBAAQAAAEKACAAAAQCAAsQADQAAAMrAH8AAAAAAAAACRQAESMAAAABGjQAGi8AAAAAHTEAHSEAAAAAJC8AHhgAAAAALS0D8ssEj34BFBQAAAAANCsN5NUS09gNbXwCCxAAAAABMi0evukUTnUBBAgAAAAELC8ymfojM2oDAQUAAAAGJzJhb/4zHV0BAAIAAAAJIjSYRf89C1AAAAAOHTXOGv84AkIAAAAVFjXOCf8nATYAAAAdEDWxB/8bAS4AAAAkCjWxCP6eBv+UBf8TACkAAAAsBDWMBeBqBLRjA7IoAF4AAAIAAAAtAjW8CP6xCPumB/ueBv4HAA8FAAoFAAsEAAwFAA0AAAEAAAApATW1CP+iBvJWA4NdA5yLBP4dAEQlATVIAnQFAAgeADpuA/82AJYBAAgiATc+AmgEAAgDAAc5AZFSAP4RADkSACEmAUQEAAgAAAATAD1KAPMmAIABAAQAAAAAAAAAAAABAAcpAIlGAOdCANsHABgAAAAAAAAQADYeAGYMACkBAAUAAAACAAYFABEBAAMAAAACTpkDgMoCd6ECoL8Cy9cAk4kBwbcB7c0C1rIH8dAKyLsS2NwYyuEjq+cVssYewOgkse0ppfQ8g+wfnNEpp/Uwmfg9jPtOffxrWOcqh9k8jv1Mf/xfcP1xYf2EU/2XL+BCcNtdc/5vY/2CVP2VRv2nN/26KP61DdRhV9yBV/+TR/2lOf24Kv7KG/7VEP7VC/6bB8iAP9ykO/+2K/7IHf7VEf7NCf7DCf65CP58BL2fJtzIH//UEv7WDP7OCv7ECf+6CP6oB/9gA7W6ENzXDP/PCv7FCf67CP6xCP6nB/9bA7NUArO3CNzICf+WBv9eA6qmB9yBBP9sA+aWBt6YBu5qA99kAv95BMVbAf9EAN1EANxHAOswAJ4uAJll0lkfAAAAk3RSTlMAAAAAAAAAAAAAAAAAAAAAAACtUdDVNs7HKc66IM6uGc7+/Z4Qzv7++osKzv72ewbO/vJuA87+7V0Bzv7kS87+2T3O/tAyzv7FKM7+/v62HM7+/v7+pRPO/v7+/s5/f39/dBvO/v79/f7TzvOUzv78dc7wdW77/s/Q7moFzf77a6ZiBHD7/v7BEh3O9MJlCHTDYRYTI/uuAAABPklEQVQY02MQEmZABSKiYoxMyALikyUkUVRITZkqLcPAjBCQnTZ9hpw8kgqFmbMUlZRVEAKqs+eoqWtoasEFtOfOm6+zQFdPHyZgsHDR4iWGS42MTaACpsuWr1i5ymy1uYUlRMBqzdp16zdstN5kY8vCChKw27xl67btO3ba73JwZAMJOO3es3ff/gMHDzkfdnFlBwq4HTl67PiJQydPnXY/4+EJFPA6e+78hYuXLntf8fG96ufPwRBw7fqNm7du3wkMCr57LyQ0jCH8/oOIyKjoh49iYuPiExKTGJIfp6SmpWc8eZopA3FH1rPn2Tm5L/Je5hdwcoEECl8VFeuXlL4ue1Puzw0SqKisqmbwr3lb+66unocXKNDQ2MTAx9/c0tr2vr0DpKQD5Evuzq4P3T29ffBAERDsnzBxEpgJAAZsc3YG9CHxAAAAAElFTkSuQmCC";
  const HND = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABcAAAAYCAYAAAARfGZ1AAAFXklEQVRIx63Va4icVx3H8e//PDPzzMwz153Z7MxeEzfb3U3itjFpLrRNXqSk1EsrIl4K9QKCfSGJoFJQREtVxFZCsJE0Xkpro5QK4osqUSu1SZUoatMmbdzNru0mm12z2d257cw8l3n+vtBINWtB6e/NgcM5nwN/zvkfuD4bYnT/zGHkNSF2EIjwVsVgf2aI+4Kt/EDz3HIR2Pb/W/+eSJSuTTm2WWnGtcS7+yxSd79VuAKhRZIIGQrslRRjdwI9AHLd8v8N7/isTPushFGyONygBW4bu1YaJQQEEAQLwWD+Oa518HUzIe2XmrzeipCWOHl62ONEyd8KlIC7QPeBOkdjr6KEQyGdm5WwJ0n6Onytm3C+ydRCDG84LQmJs4XzWr5DyWzbau7d42nFO6NPHb/PG/vTuOw9OGjGS1Ph6ckZ/fPngN8KAhiUzj/wCHFAUEI6uPMtpv4SN5eHC5JVixKFcOCmPhk377UeIIIbj3X8T7ymp72D0UedIbOR8+FzxYf9T352TqcPKBqBziUgMGAIaJuAVvxe81OAVou5P3Z4VYsCJZOkX8ZNnwxRNEbLJqE3mp3RUXOTs8ka0W6x2GG9Q7tl3S0D0ZEf35zc/6ukyRwAogbCCYfyt7rZ8tTx8P1fBPpdKn9o8HK7ICHdYmTYjFCQJEVBCgYZtdbTI0W6jIoTA3WEaNRZ98G+L+/8+Oix4YHM1o8BPZEsg1/fZx68c0h2MMdv3vNC58jtc7z86BJn51Om+basOOyXu7BF6RLFFtgR3c5wYpB20lBzlCUnzl69X3t6dslCQmExH6NCLJIg0zMq2xkyYzohY2w243t+GNxfvqRnbMOCFmVY4qYfW0As8GzFS6bRVJoLTkgtJdQcW5Kp27mUUq5G6zReUQU0ssT0j87qk2MT8qWEY2L0s0fL5tDIYe+A1pmiy9pIEFUq9iq1pOJmUizGa9RShlY2ybLdoOooq7kU1RRUIspqHACJ+LSOnQof2zyhmz/6LrkHG5U+axfZyGES8SwVR6mlhF+3f8lSosWmwQ9zcv4nuJKlNHQ3r8ycoKYe6bd/iGYioC1tfNsHCCNAbYWFB58OHhqdiGzcfaO9U5txlV5nt1RSMOmENNLC9GKVFbtJbFCYrS7TzkBjQLi8sIxruwS9Ln68Rdu9iu9erQL1a49oZlLPfOFI+JXHP1U8OmByvVp1QqmmoOpAPQNXAqFigxmApYvg50PCvg6tSZ/Adlkt1/GSrrYvTEtQmZ96Iw7w3AveLx7O6fe+sbv/87FaylB1oJqCehquVKERg7AvZDUbEOZcrHIDN+cSxFzC3jpewsV95pQfzs8/D3hvxLWj3pMnF4+/U6L777AHdmkl2ZGGo7QySvVygG95NMqruGmXMBdFe+u42RZ+rI1bampnekbCZ06cIwhOrNVblldqk4dOT397e9+u0YKfT6qX8CRIK27ew7c86K3j5T2CLhe3XMfP+YSuqiy7ooefbvD7c4eAWQBrjcY126zO5vyivZsdm4xb9LSdb4rfG8UfK+Ctj+H12gQjJTqJJGgWSWyAZ1+E73z3CZrNbwLBf8ND9dsvtmdfKvrZcEtw67DVLrp462PiDyTwxEeTeaXuiMzHVZrrRJYS6GOPzDJz9tPA3DVoLRygqe3mKe/i5Fiwf8u4d0NBAr+DVi1YjCu/e130aw8F0u434o0g5+ZEn3/8WZrLx4DOm/Xzf9WfxaungzMX3if5DbAEUovClYro8e//jZM/Pxr+tfYB67bMOL4Pvi//+fkIb557GB7+KvluwQc6Ao1mh4vnj9BxHwH2kR95gES2xJVzkwStjwCXr23+O4RCUVFRzblKAAAAAElFTkSuQmCC";
  const st = document.createElement("style"); st.id = "v26css";
  st.textContent = "html, body { cursor:url(" + ARW + ") 0 0, auto !important; }"
    + " a, button, select, label, summary, [role=button], .tab, .msel-btn, .msel-item, input[type=checkbox], input[type=radio], .cr-copy, .cr-otp { cursor:url(" + HND + ") 6 0, pointer !important; }"
    + " input[type=text], input[type=password], input[type=email], input[type=search], input:not([type]), textarea { cursor:text !important; }";
  document.head.appendChild(st);
})();

// ===== V2.7 font 15px =====
(function v27Mount() {
  const st = document.createElement("style"); st.id = "v27css";
  st.textContent = "body, td, th, input, select, button, textarea, label, .tab, .msel-btn, .msel-item, .small, small, .muted { font-size:15px !important; }";
  document.head.appendChild(st);
})();


// ===== V2.8 light / dark theme toggle (beside the date) =====
(function v28Mount() {
  const L = "html.v28-light";
  const st = document.createElement("style"); st.id = "v28css";
  st.textContent = `
.v28-tg { display:inline-flex; align-items:center; gap:2px; padding:3px; margin-left:10px; vertical-align:middle; border-radius:999px;
  background:rgba(255,255,255,.10) !important; border:1px solid rgba(255,255,255,.28) !important; backdrop-filter:blur(14px); -webkit-backdrop-filter:blur(14px);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.25), 0 6px 16px -8px rgba(0,0,0,.6) !important; min-width:0; }
.v28-tg span { display:grid; place-items:center; width:28px; height:24px; border-radius:999px; font-size:14px !important; font-style:normal !important; line-height:1; opacity:.55; transition:all .2s; }
.v28-tg span.on { opacity:1; background:rgba(255,255,255,.22); box-shadow:0 0 10px rgba(196,181,253,.6); }
#v2Title { justify-content:flex-start; } .v2-hello p#v2HiSub { display:inline-block; vertical-align:middle; }

${L} body { background: radial-gradient(900px 700px at 90% 78%, rgba(192,132,252,.45) 0%, transparent 60%),
  radial-gradient(800px 600px at 0% 0%, #ffffff 0%, transparent 70%), linear-gradient(120deg,#f7f4ff 0%,#ece4ff 45%,#ddd0ff 80%,#e9ddff 100%) !important; background-attachment:fixed !important; color:#1a1240 !important; }
@media (min-width: 901px) {
  ${L} #appScreen::before { background:linear-gradient(160deg,rgba(255,255,255,.55),rgba(255,255,255,.35)) !important; border-color:rgba(255,255,255,.8) !important; box-shadow:0 30px 70px -24px rgba(80,40,160,.35) !important; }
  ${L} .topbar { background:linear-gradient(180deg,rgba(255,255,255,.70),rgba(240,232,255,.62)) !important; border-color:rgba(255,255,255,.85) !important; color:#1a1240 !important; box-shadow:0 20px 50px -18px rgba(80,40,160,.35) !important; }
  ${L} .topbar .brand { color:#1a1240 !important; border-bottom-color:rgba(26,18,64,.10) !important; }
  ${L} #tabs::before { color:rgba(26,18,64,.45) !important; }
  ${L} .tab { color:#3d3560 !important; } ${L} .tab:hover { color:#1a1240 !important; background:rgba(124,34,230,.08) !important; }
  ${L} .tab.active { color:#fff !important; }
  ${L} .team-switch select { background:rgba(255,255,255,.7) !important; color:#1a1240 !important; border-color:rgba(124,34,230,.25) !important; }
  ${L} .profile-wrap { border-top-color:rgba(26,18,64,.10) !important; }
  ${L} .avatar-btn { background:rgba(255,255,255,.6) !important; color:#1a1240 !important; border-color:rgba(124,34,230,.2) !important; }
  ${L} .avatar-btn .who-txt small, ${L} .caret { color:#6b6489 !important; }
}
${L} .glass { background:linear-gradient(145deg,rgba(255,255,255,.72),rgba(255,255,255,.50)) !important; border:1px solid rgba(255,255,255,.85) !important;
  box-shadow:inset 0 1px 0 #fff, 0 18px 40px -20px rgba(80,40,160,.35) !important; }
${L} th { background:rgba(124,34,230,.08) !important; color:#4b2a99 !important; }
${L} th, ${L} td { border-bottom-color:rgba(26,18,64,.09) !important; }
${L} td, ${L} .list li, ${L} .rev-card, ${L} .rev-card .who, ${L} .rev-card .amt, ${L} label, ${L} .client-head { color:#1a1240 !important; }
${L} td .muted, ${L} td .small, ${L} .tm-start, ${L} td.title-cell .desc, ${L} .client-id, ${L} .card .lbl, ${L} .v2-chart .sub, ${L} .v2-leg, ${L} .v2-col,
${L} .rev-card .sub, ${L} .bar-legend, ${L} .toolbar label, ${L} .toolbar .small, ${L} .cr-copy, ${L} .cr-del, ${L} .cr-otp small { color:#5b5480 !important; }
${L} #v2Title h2, ${L} .v2-hello h2, ${L} .tabpane > h3, ${L} .section-head h3, ${L} .v2-chart h4, ${L} .v2-col b, ${L} .card h3 { color:#1a1240 !important; text-shadow:none !important; }
${L} #v2Title small, ${L} .v2-hello p, ${L} .section-head .muted, ${L} .tabpane > .muted, ${L} .tabpane > p.small, ${L} .legend, ${L} .empty { color:#4b4370 !important; }
${L} .legend b { color:#1a1240 !important; }
${L} tbody tr:hover { background:rgba(124,34,230,.07) !important; }
${L} tr.overdue td { background:rgba(255,228,234,.75) !important; }
${L} tr.ongoing td { background:rgba(237,228,255,.75) !important; }
${L} td a, ${L} .cr-link, ${L} .cred-table td.cr-client { color:#6d18d6 !important; }
${L} .cred-table td.cr-store, ${L} .cred-table td.cr-client { background:rgba(237,228,255,.8) !important; }
${L} .cr-in, ${L} select.inl:not([data-st]), ${L} input.inl { color:#1a1240 !important; }
${L} .cr-in:hover, ${L} .cr-in:focus, ${L} tr:hover select.inl:not([data-st]), ${L} tr:hover input.inl, ${L} select.inl:focus, ${L} input.inl:focus { background-color:rgba(255,255,255,.85) !important; border-color:rgba(124,34,230,.3) !important; }
${L} input[type=date]::-webkit-calendar-picker-indicator { filter:none !important; }
${L} .toolbar input, ${L} .toolbar select, ${L} .search-bar input, ${L} #otpSecret, ${L} .otp-box input { background:rgba(255,255,255,.75) !important; color:#1a1240 !important; border:1px solid rgba(124,34,230,.25) !important; }
${L} .toolbar input::placeholder, ${L} .search-bar input::placeholder { color:#8a83a8 !important; }
${L} .msel-btn:not(.v24-col) { background:rgba(255,255,255,.75) !important; color:#1a1240 !important; border-color:rgba(124,34,230,.25) !important; }
${L} button.secondary { background:linear-gradient(180deg,#fff,#f1edfb) !important; color:#1a1240 !important; border:1px solid rgba(124,34,230,.22) !important; box-shadow:0 1px 0 #fff inset,0 3px 0 #d6cdef !important; }
${L} .card .num { -webkit-text-fill-color:#4b1ab0 !important; color:#4b1ab0 !important; }
${L} .v2-donut div { background:rgba(255,255,255,.85) !important; color:#1a1240 !important; }
${L} .v2-bars { border-bottom-color:rgba(26,18,64,.15) !important; }
${L} .client-head { background:linear-gradient(90deg,rgba(124,34,230,.16),rgba(192,38,211,.08)) !important; }
${L} .total-row td { background:rgba(237,228,255,.9) !important; }
${L} .live-timer, ${L} .tm .live-timer { color:#a10f0f !important; } ${L} .tm .live-timer.paused { color:#6b6489 !important; }
${L} .cr-otp b { color:#047857 !important; }
${L} .otp-title, ${L} .otp-hint, ${L} #otpCode { color:#1a1240 !important; }
${L} .v28-tg { background:rgba(255,255,255,.6) !important; border-color:rgba(124,34,230,.25) !important; box-shadow:inset 0 1px 0 #fff, 0 6px 16px -8px rgba(80,40,160,.4) !important; }
${L} .v28-tg span.on { background:#fff; box-shadow:0 0 10px rgba(250,204,21,.6); }
`;
  document.head.appendChild(st);

  const apply = (light) => {
    document.documentElement.classList.toggle("v28-light", light);
    document.querySelectorAll(".v28-tg").forEach((b) => {
      b.querySelector(".d").classList.toggle("on", !light); b.querySelector(".l").classList.toggle("on", light);
      b.title = light ? "Dark theme" : "Light theme";
    });
  };
  const isLight = () => { try { return localStorage.getItem("v28theme") === "light"; } catch (e) { return false; } };
  const mk = () => {
    const b = document.createElement("button"); b.type = "button"; b.className = "v28-tg";
    b.innerHTML = `<span class="d">&#127769;</span><span class="l">&#9728;&#65039;</span>`;
    b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation();
      const l = !document.documentElement.classList.contains("v28-light");
      try { localStorage.setItem("v28theme", l ? "light" : "dark"); } catch (er) {} apply(l); });
    return b;
  };
  const place = () => {
    const t = document.getElementById("v2Title"); if (t && !t.querySelector(".v28-tg")) t.appendChild(mk());
    const s = document.getElementById("v2HiSub"); if (s && !s.parentElement.querySelector(".v28-tg")) s.insertAdjacentElement("afterend", mk());
    apply(isLight());
  };
  apply(isLight());
  place();
  let q = false;
  new MutationObserver(() => { if (q) return; q = true; requestAnimationFrame(() => { q = false;
    const t = document.getElementById("v2Title"), s = document.getElementById("v2HiSub");
    if ((t && !t.querySelector(".v28-tg")) || (s && !s.parentElement.querySelector(".v28-tg"))) place(); }); })
    .observe(document.body, { childList: true, subtree: true });
})();


// ===== V2.9 fixes: light menu/tab, toggle on right, passwords shown, name colours for everyone =====
(function v29Mount() {
  const st = document.createElement("style"); st.id = "v29css";
  st.textContent = `
#v2Title { justify-content:flex-start !important; } #v2Title .v28-tg { order:2; margin-left:auto; margin-right:8px; } #v2Title small { order:3; font-variant-numeric:tabular-nums; }
.v2-hello .v28-tg { margin:0 8px 0 0; } #v2HiSub { font-variant-numeric:tabular-nums; }
html.v28-light .topbar .menu-item, html.v28-light .menu-item { color:#1a1240 !important; }
html.v28-light .topbar .menu-item:hover { background:rgba(124,34,230,.10) !important; color:#1a1240 !important; }
html.v28-light .topbar .menu-item.danger-txt { color:#e11d48 !important; }
html.v28-light #profileMenu { background:linear-gradient(145deg,rgba(255,255,255,.96),rgba(245,240,255,.94)) !important; border:1px solid rgba(124,34,230,.18) !important; }
html.v28-light .tab.active, html.v28-light .tab.active:hover { color:#fff !important; background:linear-gradient(90deg,rgba(155,77,255,.95),rgba(109,24,214,.75)) !important; }
.v29-asg { display:inline-block; padding:2px 8px; border-radius:7px; color:#fff !important; border:1px solid; }
`;
  document.head.appendChild(st);

  // passwords visible by default
  try { const cb = $("credShow"); if (cb) { cb.checked = true; if (currentTab === "creds") renderCreds(); } } catch (e) {}

  // assignee shown as plain text (no edit right) also gets its colour box
  const hue = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return (h * 137.508) % 360; };
  const _ms = mselBtn;
  mselBtn = function (key, ids, can = true, empty) {
    const html = _ms(key, ids, can, empty);
    if (can || !String(key).startsWith("asg:") || !ids || !ids.length) return html;
    const h = hue(userName(ids[0]));
    return html.replace("<span ", `<span class="v29-asg" style="background:hsl(${h},62%,34%) !important;border-color:hsl(${h},75%,58%) !important" `);
  };

  // live PT date + time with seconds; theme button to the left of it
  const fD = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" });
  const fL = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long", month: "short", day: "numeric" });
  const fT = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit", second: "2-digit" });
  function tick() {
    const d = new Date(nowMs()), tm = fT.format(d) + " PT";
    const sm = document.querySelector("#v2Title small"); if (sm) { const v = fD.format(d) + " \u00b7 " + tm; if (sm.textContent !== v) sm.textContent = v; }
    const hs = document.getElementById("v2HiSub");
    if (hs) {
      const m = hs.textContent.match(/\u00b7\s*(\d+ overdue)/); const v = fL.format(d) + " \u00b7 " + tm + (m ? " \u00b7 " + m[1] : "");
      if (hs.textContent !== v) hs.textContent = v;
      const b = hs.parentElement.querySelector(".v28-tg"); if (b && b.nextElementSibling !== hs) hs.before(b);
    }
  }
  tick(); setInterval(tick, 1000);
})();


// ===== V3.0 page icons + collapsible sidebar =====
(function v30Mount() {
  const sv = (d) => '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + d + "</svg>";
  const IC = {
    tasks: sv('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h8M8 17h5"/>'),
    ongoing: sv('<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/>'),
    completed: sv('<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>'),
    dashboard: sv('<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>'),
    projects: sv('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
    creds: sv('<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>'),
    team: sv('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.5a5 5 0 0 1 6 4.5"/>'),
  };
  const st = document.createElement("style"); st.id = "v30css";
  st.textContent = `
.tab .v30-ic { display:inline-grid; place-items:center; width:20px; margin-right:9px; vertical-align:-4px; }
.v30-tg { margin-left:auto; min-width:0; width:28px; height:28px; padding:0; display:grid; place-items:center; border-radius:9px;
  background:rgba(255,255,255,.08) !important; border:1px solid rgba(255,255,255,.18) !important; box-shadow:none !important; color:inherit; font-size:15px !important; line-height:1; }
.v30-tg:hover { background:rgba(255,255,255,.16) !important; }
html.v28-light .v30-tg { background:rgba(124,34,230,.08) !important; border-color:rgba(124,34,230,.25) !important; color:#1a1240 !important; }
@media (min-width: 901px) {
  .topbar, #appScreen { transition:width .2s, margin .2s, padding .2s; }
  html.v30-mini .topbar { width:72px !important; padding:16px 8px 14px !important; }
  html.v30-mini #appScreen { margin-left:100px !important; }
  html.v30-mini .topbar .brand { flex-direction:column; gap:10px; padding:0 0 10px !important; }
  html.v30-mini #brandName, html.v30-mini #tabs::before, html.v30-mini .tab .v30-lbl, html.v30-mini #teamSwitch,
  html.v30-mini .avatar-btn .who-txt, html.v30-mini .avatar-btn .caret { display:none !important; }
  html.v30-mini .v30-tg { margin:0; }
  html.v30-mini .tab { text-align:center !important; padding:11px 0 !important; }
  html.v30-mini .tab .v30-ic { margin:0; }
  html.v30-mini .tab.active::before { left:-8px; }
  html.v30-mini .avatar-btn { justify-content:center; padding:4px !important; }
  html.v30-mini .menu { width:200px !important; }
}
@media (max-width: 900px) { .v30-tg { display:none !important; } }
`;
  document.head.appendChild(st);

  const icons = () => document.querySelectorAll("#tabs .tab").forEach((b) => {
    if (b.querySelector(".v30-ic")) return;
    const t = b.textContent.trim(); b.title = t;
    b.innerHTML = `<span class="v30-ic">${IC[b.dataset.tab] || sv('<circle cx="12" cy="12" r="8"/>')}</span><span class="v30-lbl">${t}</span>`;
  });
  icons();
  const brand = document.querySelector(".topbar .brand");
  if (brand && !brand.querySelector(".v30-tg")) {
    const b = document.createElement("button"); b.type = "button"; b.className = "v30-tg"; b.title = "Collapse menu"; b.innerHTML = "&laquo;";
    b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation();
      const m = document.documentElement.classList.toggle("v30-mini");
      b.innerHTML = m ? "&raquo;" : "&laquo;"; b.title = m ? "Expand menu" : "Collapse menu"; });
    brand.appendChild(b);
  }
})();


// ===== V3.1 Team group chat (v3.2: @all, notifications, unread badge) =====
(function v31Chat() {
  const FS = "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
  const MAXB = 700 * 1024;
  const hue = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return (h * 137.508) % 360; };
  const chatTeam = () => (isOwner() ? viewTeam : teamOf(me));
  const EMO = "😀 😂 🤣 😊 😍 😘 😎 🤔 😅 😢 😭 😡 👍 👎 👏 🙏 💪 🔥 🎉 ✅ ❌ ⚠️ ❤️ 💯 👀 🙌 🤝 ☕ 🚀 ⭐ 📦 📌 📎 📷 🕒 💰 📈 🛒 😴 🥳".split(" ");

  const st = document.createElement("style"); st.id = "v31css";
  st.textContent = `
#tab-chat { padding:10px 14px 14px; }
.v31-wrap { display:flex; flex-direction:column; height:calc(100vh - 150px); min-height:420px; border-radius:18px; overflow:hidden;
  background:rgba(10,4,30,.35); border:1px solid rgba(255,255,255,.14); }
@media (min-width: 901px) { .v31-wrap { height:calc(125vh - 190px); } }
.v31-list { flex:1; overflow-y:auto; padding:14px 16px; display:flex; flex-direction:column; gap:4px; }
.v31-day { align-self:center; font-size:12px !important; padding:3px 12px; border-radius:999px; background:rgba(255,255,255,.12); color:#e9e3ff; margin:10px 0 4px; }
.v31-row { display:flex; align-items:flex-end; gap:8px; max-width:72%; align-self:flex-start; }
.v31-row.me { align-self:flex-end; flex-direction:row-reverse; }
.v31-av { width:30px; height:30px; border-radius:50%; flex:0 0 30px; display:grid; place-items:center; color:#fff; font-size:11px !important; font-weight:700; overflow:hidden; }
.v31-av img { width:100%; height:100%; object-fit:cover; }
.v31-row.cont .v31-av { visibility:hidden; }
.v31-b { position:relative; padding:7px 11px 18px; border-radius:14px; color:#fff; min-width:90px; word-wrap:break-word; overflow-wrap:anywhere;
  box-shadow:0 4px 14px -6px rgba(0,0,0,.5); border:1px solid rgba(255,255,255,.18); }
.v31-row:not(.me) .v31-b { border-bottom-left-radius:4px; }
.v31-row.me .v31-b { border-bottom-right-radius:4px; }
.v31-b .v31-n { display:block; font-size:12px !important; opacity:.9; margin-bottom:2px; }
.v31-row.cont .v31-n, .v31-row.me .v31-n { display:none; }
.v31-b .v31-t { position:absolute; right:9px; bottom:3px; font-size:10.5px !important; opacity:.75; }
.v31-b a { color:#fff; text-decoration:underline; }
.v31-b.auto { border:1px dashed rgba(255,255,255,.55); }
.v31-img { display:block; max-width:280px; max-height:260px; border-radius:10px; margin:2px 0 4px; cursor:zoom-in; }
.v31-file { display:flex; align-items:center; gap:8px; padding:7px 9px; border-radius:10px; background:rgba(0,0,0,.22); margin:2px 0 4px; cursor:pointer; }
.v31-file b { font-size:13px !important; }
.v31-del { position:absolute; top:-8px; right:-8px; width:20px; height:20px; border-radius:50%; padding:0; min-width:0; display:none; font-size:11px !important;
  background:#e11d48 !important; color:#fff !important; border:0 !important; line-height:20px; }
.v31-b:hover .v31-del { display:block; }
.v31-bar { display:flex; align-items:flex-end; gap:8px; padding:10px 12px; border-top:1px solid rgba(255,255,255,.14); background:rgba(255,255,255,.06); position:relative; }
.v31-bar textarea { flex:1; resize:none; min-height:40px; max-height:140px; padding:9px 12px; border-radius:14px; }
.v31-ib { min-width:0; width:40px; height:40px; padding:0; border-radius:50%; display:grid; place-items:center; font-size:19px !important;
  background:rgba(255,255,255,.1) !important; border:1px solid rgba(255,255,255,.2) !important; box-shadow:none !important; }
.v31-send { background:linear-gradient(135deg,#9b4dff,#6d18d6) !important; color:#fff !important; }
.v31-emo { position:absolute; bottom:58px; left:10px; width:300px; display:grid; grid-template-columns:repeat(8,1fr); gap:2px; padding:8px; border-radius:14px;
  background:rgba(25,12,60,.97); border:1px solid rgba(255,255,255,.2); z-index:20; }
.v31-emo button { min-width:0; padding:4px 0; font-size:20px !important; background:transparent !important; border:0 !important; box-shadow:none !important; }
.v31-emo button:hover { background:rgba(255,255,255,.12) !important; }
.v31-pend { display:flex; align-items:center; gap:8px; padding:6px 12px; font-size:13px !important; color:#e9e3ff; background:rgba(255,255,255,.08); }
.v31-pend img { height:44px; border-radius:6px; }
.v31-men { position:absolute; bottom:58px; left:100px; width:240px; max-height:240px; overflow-y:auto; padding:6px; border-radius:12px;
  background:rgba(25,12,60,.97); border:1px solid rgba(255,255,255,.2); z-index:21; }
.v31-men div { display:flex; align-items:center; gap:8px; padding:6px 8px; border-radius:8px; color:#fff; cursor:pointer; font-size:14px !important; }
.v31-men div.on, .v31-men div:hover { background:rgba(155,77,255,.45); }
.v31-at { font-weight:800; padding:0 4px; border-radius:5px; background:rgba(255,255,255,.22); }
.v31-at.me { background:#facc15; color:#1a1240; }
.v31-b.ment { box-shadow:0 0 0 2px #facc15, 0 4px 14px -6px rgba(0,0,0,.5); }
.v31-badge { display:inline-grid; place-items:center; margin-left:8px; min-width:20px; height:20px; padding:0 6px; border-radius:999px; background:#ef4444; color:#fff; font-size:11px !important; font-weight:800; line-height:1; box-shadow:0 0 0 2px rgba(255,255,255,.85); vertical-align:1px; }
.v31-empty { margin:auto; color:rgba(240,234,255,.7); }
.v31-zoom { position:fixed; inset:0; background:rgba(0,0,0,.85); z-index:9999; display:grid; place-items:center; cursor:zoom-out; }
.v31-zoom img { max-width:92vw; max-height:92vh; border-radius:8px; }
html.v28-light .v31-wrap { background:rgba(255,255,255,.55); border-color:rgba(124,34,230,.18); }
html.v28-light .v31-day { background:rgba(124,34,230,.1); color:#2a2050; }
html.v28-light .v31-bar { background:rgba(255,255,255,.6); border-top-color:rgba(124,34,230,.15); }
html.v28-light .v31-ib:not(.v31-send) { background:rgba(124,34,230,.08) !important; border-color:rgba(124,34,230,.25) !important; }
html.v28-light .v31-pend { color:#1a1240; background:rgba(124,34,230,.06); }
html.v28-light .v31-empty { color:#4b4370; }
html.v30-mini .tab .v31-badge { position:absolute; top:2px; right:6px; margin:0; min-width:16px; height:16px; font-size:10px !important; padding:0 4px; }
`;
  document.head.appendChild(st);

  // tab + pane
  const nav = $("tabs"), teamBtn = nav && nav.querySelector('[data-tab="team"]');
  if (!nav || $("tab-chat")) return;
  const btn = document.createElement("button"); btn.className = "tab"; btn.dataset.tab = "chat"; btn.title = "Group Chat"; btn.style.position = "relative";
  btn.innerHTML = `<span class="v30-ic"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12z"/><path d="M8.5 11h7M8.5 14.5h4"/></svg></span><span class="v30-lbl">Group Chat</span><span class="v31-badge" style="display:none"></span>`;
  (teamBtn ? teamBtn.after(btn) : nav.appendChild(btn));
  btn.onclick = () => switchTab("chat");
  const pane = document.createElement("main"); pane.id = "tab-chat"; pane.className = "tabpane hidden";
  pane.innerHTML = `<div class="v31-wrap">
    <div class="v31-list" id="v31List"><div class="v31-empty">No messages yet. Say hi 👋</div></div>
    <div class="v31-pend" id="v31Pend" style="display:none"></div>
    <div class="v31-bar">
      <button type="button" class="v31-ib" id="v31EmoBtn" title="Emoji">😊</button>
      <button type="button" class="v31-ib" id="v31AttBtn" title="Attach file">📎</button>
      <input type="file" id="v31File" style="display:none" />
      <textarea id="v31Txt" rows="1" placeholder="Type your message..." autocomplete="off"></textarea>
      <button type="button" class="v31-ib v31-send" id="v31Send" title="Send">➤</button>
      <div class="v31-men" id="v31Men" style="display:none"></div>
      <div class="v31-emo" id="v31Emo" style="display:none">${EMO.map((e) => `<button type="button">${e}</button>`).join("")}</div>
    </div></div>`;
  const last = document.querySelector("#tab-team") || [...document.querySelectorAll(".tabpane")].pop();
  last.after(pane);

  const _tv = tabVisible; tabVisible = function (t) { return t === "chat" ? !!me && ["senior", "supervisor", "member"].includes(me.role) : _tv(t); };
  const _sw = switchTab; switchTab = function (t) { _sw(t); if (t === "chat") { seen(); const h2 = document.querySelector("#v2Title h2"); if (h2) h2.textContent = "Group Chat"; setTimeout(() => scrollEnd(true), 30); $("v31Txt").focus(); } };

  // ---------- data ----------
  let F = null, unsub = null, curKey = "", msgs = [], firstLoad = true;
  const fileCache = {};
  const lsKey = () => "v31seen_" + chatTeam();
  function seen() { const m = msgs[msgs.length - 1]; if (m) localStorage.setItem(lsKey(), String(m.ms)); badge(); }
  function badge() {
    const b = btn.querySelector(".v31-badge"); if (!me) { b.style.display = "none"; return; }
    const since = +localStorage.getItem(lsKey()) || 0;
    const n = currentTab === "chat" ? 0 : msgs.filter((m) => m.ms > since && m.uid !== me.uid).length;
    b.textContent = n ? (n > 99 ? "99+" : String(n)) : ""; b.style.display = n ? "" : "none";
    const base = document.title.replace(/^[(][0-9+]+[)] /, ""); document.title = n ? "(" + b.textContent + ") " + base : base;
  }
  async function sub() {
    const key = me && tabVisible("chat") ? me.uid + "|" + chatTeam() : "";
    if (key === curKey) return;
    curKey = key; if (unsub) { unsub(); unsub = null; } msgs = []; firstLoad = true; render();
    if (!key) return;
    F = F || await import(FS);
    const q = F.query(F.collection(db, "teams", chatTeam(), "chat"), F.orderBy("createdAt", "desc"), F.limit(300));
    let initial = true;
    unsub = F.onSnapshot(q, (snap) => {
      if (!initial) snap.docChanges().forEach((ch) => { if (ch.type === "added" && !ch.doc.metadata.hasPendingWrites) notify(ch.doc.data()); });
      initial = false;
      msgs = snap.docs.map((d) => { const x = d.data({ serverTimestamps: "estimate" }); return { id: d.id, ...x, ms: toDate(x.createdAt)?.getTime() || nowMs() }; }).reverse();
      render(); if (currentTab === "chat") seen(); else badge();
    }, (err) => { console.warn("chat", err); $("v31List").innerHTML = `<div class="v31-empty">Chat can't load: ${esc(niceErr(err))}. (Publish the latest Firestore rules.)</div>`; });
  }
  setInterval(sub, 1500);

  // ---------- notifications ----------
  const askPerm = () => { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {}); };
  document.addEventListener("click", askPerm, { once: true });
  let actx = null;
  function beep() {
    try { actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(), g = actx.createGain(); o.type = "sine"; o.frequency.value = 880; g.gain.setValueAtTime(0.0001, actx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.2, actx.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + 0.35);
      o.connect(g); g.connect(actx.destination); o.start(); o.stop(actx.currentTime + 0.4); } catch (e) {}
  }
  function notify(m) {
    if (!me || m.uid === me.uid) return;
    const watching = currentTab === "chat" && !document.hidden;
    if (watching) return;
    beep();
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const name = userName(m.uid) !== "(unknown)" ? userName(m.uid) : m.name || "Team";
    const body = m.text ? m.text.slice(0, 140) : m.fileId ? "Sent a file: " + (m.fname || "") : "New message";
    try { const n = new Notification(name + " · Group Chat", { body, tag: "v31-" + (m.uid || "") + "-" + Date.now(), icon: "favicon.png?v=2" });
      n.onclick = () => { window.focus(); switchTab("chat"); n.close(); }; } catch (e) {}
  }
  // ---------- render ----------
  const fmtT = (ms) => new Date(ms).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  const fmtD = (ms) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(new Date(ms));
  const teamPeople = () => Object.values(allUsers).filter((u) => u.uid && teamOf(u) === chatTeam() && ["senior", "supervisor", "member"].includes(u.role) && u.name);
  const reEsc = (x) => x.split("").map((c) => (".*+?^${}()|[]/".includes(c) || c.charCodeAt(0) === 92 ? String.fromCharCode(92) + c : c)).join("");
  function linkify(s) {
    let h = esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
    const ppl = teamPeople().sort((a, b) => b.name.length - a.name.length);
    if (ppl.length) h = h.replace(new RegExp("@(" + ppl.map((u) => reEsc(esc(u.name))).join("|") + ")", "g"),
      (m, n) => `<span class="v31-at${me && esc(me.name || "") === n ? " me" : ""}">@${n}</span>`);
    h = h.replace(/(^|[ (])@all(?![A-Za-z])/gi, (m, p) => p + '<span class="v31-at me">@all</span>');
    return h.replace(/\n/g, "<br>");
  }
  const kb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");
  function avatar(uid, name) {
    const u = allUsers[uid] || users[uid];
    if (u?.photo) return `<span class="v31-av"><img src="${esc(u.photo)}" alt=""></span>`;
    return `<span class="v31-av" style="background:hsl(${hue(name)},62%,40%)">${esc(initials(name))}</span>`;
  }
  function scrollEnd(force) { const l = $("v31List"); if (force || l.scrollHeight - l.scrollTop - l.clientHeight < 160) l.scrollTop = l.scrollHeight; }
  function render() {
    const l = $("v31List"); if (!l) return;
    if (!msgs.length) { l.innerHTML = `<div class="v31-empty">No messages yet. Say hi 👋</div>`; return; }
    let html = "", lastDay = "", lastUid = "", lastMs = 0;
    const canDel = (m) => m.uid === me?.uid || isOwner() || (isSenior() && teamOf(me) === chatTeam());
    for (const m of msgs) {
      const day = fmtD(m.ms);
      if (day !== lastDay) { html += `<div class="v31-day">${day}</div>`; lastDay = day; lastUid = ""; }
      const name = userName(m.uid) !== "(unknown)" ? userName(m.uid) : m.name || "?";
      const h = hue(name), mine = m.uid === me?.uid, cont = m.uid === lastUid && m.ms - lastMs < 5 * 60000;
      let body = "";
      if (m.fileId) {
        const isImg = /^image\//.test(m.ftype || "");
        body += isImg ? `<img class="v31-img" data-fid="${esc(m.fileId)}" alt="${esc(m.fname)}" src="${fileCache[m.fileId] || "data:image/gif;base64,R0lGODlhAQABAAAAACw="}">`
          : `<div class="v31-file" data-fid="${esc(m.fileId)}">📄 <span><b>${esc(m.fname)}</b><br><small>${kb(m.fsize || 0)} · click to download</small></span></div>`;
      }
      if (m.text) body += `<div>${linkify(m.text)}</div>`;
      html += `<div class="v31-row${mine ? " me" : ""}${cont ? " cont" : ""}">${avatar(m.uid, name)}
        <div class="v31-b${m.kind === "auto" ? " auto" : ""}${!mine && me && (m.mentions || []).includes(me.uid) ? " ment" : ""}" style="background:hsl(${h},58%,${mine ? 38 : 32}%);border-color:hsl(${h},70%,55%)">
        ${canDel(m) ? `<button type="button" class="v31-del" data-del="${esc(m.id)}" title="Delete">✕</button>` : ""}
        <span class="v31-n" style="color:hsl(${h},90%,82%)">${esc(name)}</span>${body}<span class="v31-t">${fmtT(m.ms)}</span></div></div>`;
      lastUid = m.uid; lastMs = m.ms;
    }
    const atEnd = firstLoad || l.scrollHeight - l.scrollTop - l.clientHeight < 160;
    l.innerHTML = html;
    l.querySelectorAll("img.v31-img").forEach((im) => { if (!fileCache[im.dataset.fid]) loadFile(im.dataset.fid).then((u) => { if (u) { im.src = u; if (atEnd) scrollEnd(true); } }); });
    if (atEnd) scrollEnd(true); firstLoad = false;
  }

  // ---------- files ----------
  const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, i + 32768)); return btoa(s); };
  const unb64 = (s) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  const pipe = async (blob, T) => new Uint8Array(await new Response(blob.stream().pipeThrough(new T("gzip"))).arrayBuffer());
  async function loadFile(fid, raw) {
    if (!raw && fileCache[fid]) return fileCache[fid];
    try {
      F = F || await import(FS);
      const s = await F.getDoc(F.doc(db, "teams", chatTeam(), "chatFiles", fid)); if (!s.exists()) return null;
      const d = s.data(); let bytes = unb64(d.data);
      if (d.gz) bytes = await pipe(new Blob([bytes]), DecompressionStream);
      const url = URL.createObjectURL(new Blob([bytes], { type: d.type || "application/octet-stream" }));
      fileCache[fid] = url; return url;
    } catch (e) { console.warn("file", e); return null; }
  }
  async function shrinkImage(file) {
    const img = await createImageBitmap(file);
    let w = img.width, h = img.height, dim = 1920, q = 0.85, out = null;
    for (let i = 0; i < 12; i++) {
      const sc = Math.min(1, dim / Math.max(w, h)); const c = document.createElement("canvas");
      c.width = Math.round(w * sc); c.height = Math.round(h * sc);
      const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      out = await new Promise((r) => c.toBlob(r, "image/jpeg", q));
      if (out.size <= MAXB) break;
      if (q > 0.55) q -= 0.1; else dim = Math.round(dim * 0.8);
    }
    return out;
  }
  // returns { bytes, gz, type, name, size } ready to store, or throws
  async function prepare(file) {
    if (file.size > 40 * 1048576) throw new Error("File 40 MB se bari hai.");
    let blob = file, type = file.type || "application/octet-stream", name = file.name || "file";
    if (/^image\/(png|jpe?g|webp|bmp)$/.test(type) && file.size > MAXB) {
      blob = await shrinkImage(file); type = "image/jpeg"; name = name.replace(/\.\w+$/, "") + ".jpg";
    }
    let bytes = new Uint8Array(await blob.arrayBuffer()), gz = false;
    if (bytes.length > 20 * 1024 && typeof CompressionStream !== "undefined") {
      const z = await pipe(blob, CompressionStream); if (z.length < bytes.length * 0.95) { bytes = z; gz = true; }
    }
    if (bytes.length > MAXB) throw new Error(`Compress ke baad bhi ${kb(bytes.length)} hai, 700 KB tak hi bheji ja sakti hai.`);
    return { bytes, gz, type, name, size: file.size };
  }
  // ---------- send ----------
  let pending = null;
  function setPending(file) {
    pending = file; const p = $("v31Pend");
    if (!file) { p.style.display = "none"; p.innerHTML = ""; return; }
    const isImg = /^image\//.test(file.type);
    p.innerHTML = `${isImg ? `<img src="${URL.createObjectURL(file)}" alt="">` : "📄"} <span>${esc(file.name || "pasted image")} · ${kb(file.size)}${file.size > MAXB ? " · will be compressed" : ""}</span>
      <button type="button" class="v31-ib" id="v31PendX" style="width:28px;height:28px;font-size:13px !important" title="Remove">✕</button>`;
    p.style.display = ""; $("v31PendX").onclick = () => setPending(null); $("v31Txt").focus();
  }
  async function post(data) {
    F = F || await import(FS);
    await F.addDoc(F.collection(db, "teams", data.team || chatTeam(), "chat"),
      Object.assign({ uid: me.uid, name: me.name || "", kind: "text", text: "", createdAt: F.serverTimestamp() }, data.msg));
  }
  let busy = false;
  async function send() {
    if (busy || !me) return;
    const ta = $("v31Txt"), text = ta.value.trim().slice(0, 5000);
    if (!text && !pending) return;
    busy = true; $("v31Send").disabled = true;
    try {
      F = F || await import(FS);
      const msg = { text };
      const men = /(^|[ (])@all(?![A-Za-z])/i.test(text) ? teamPeople().map((u) => u.uid) : teamPeople().filter((u) => text.includes("@" + u.name)).map((u) => u.uid);
      if (men.length) msg.mentions = men;
      if (pending) {
        toast("Sending file…");
        const f = await prepare(pending);
        const r = await F.addDoc(F.collection(db, "teams", chatTeam(), "chatFiles"),
          { uid: me.uid, data: b64(f.bytes), gz: f.gz, type: f.type, name: f.name.slice(0, 200), size: f.size, createdAt: F.serverTimestamp() });
        Object.assign(msg, { kind: "file", fileId: r.id, fname: f.name.slice(0, 200), ftype: f.type, fsize: f.size });
      }
      await post({ msg });
      ta.value = ""; ta.style.height = ""; setPending(null);
    } catch (err) { toast(err.message && !err.code ? err.message : niceErr(err)); }
    busy = false; $("v31Send").disabled = false; ta.focus();
  }
  // @mention picker
  let menIdx = 0, menList = [];
  function menQuery() {
    const ta = $("v31Txt"), pos = ta.selectionStart, before = ta.value.slice(0, pos);
    const m = before.match(/(^|\s)@([^@\n]{0,30})$/); return m ? { start: pos - m[2].length - 1, q: m[2].toLowerCase() } : null;
  }
  function menShow() {
    const box = $("v31Men"), mq = menQuery();
    menList = mq ? [{ uid: "__all", name: "all" }].filter(() => "all everyone".includes(mq.q))
      .concat(teamPeople().filter((u) => u.uid !== me?.uid && u.name.toLowerCase().includes(mq.q)).slice(0, 8)) : [];
    if (!menList.length) { box.style.display = "none"; return; }
    menIdx = Math.min(menIdx, menList.length - 1);
    box.innerHTML = menList.map((u, i) => `<div data-i="${i}" class="${i === menIdx ? "on" : ""}">${u.uid === "__all" ? '<span class="v31-av" style="background:#ef4444">@</span><span>all <small style="opacity:.7">(notify everyone)</small></span>' : avatar(u.uid, u.name) + "<span>" + esc(u.name) + "</span>"}</div>`).join("");
    box.style.display = "";
  }
  function menPick(i) {
    const u = menList[i], mq = menQuery(); if (!u || !mq) return;
    const ta = $("v31Txt"), end = ta.selectionStart, ins = "@" + u.name + " ";
    ta.value = ta.value.slice(0, mq.start) + ins + ta.value.slice(end);
    ta.selectionStart = ta.selectionEnd = mq.start + ins.length; $("v31Men").style.display = "none"; ta.focus();
  }
  $("v31Men").addEventListener("mousedown", (e) => { const d = e.target.closest("[data-i]"); if (d) { e.preventDefault(); menPick(+d.dataset.i); } });
  $("v31Txt").addEventListener("keyup", (e) => { if (!["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"].includes(e.key)) { menIdx = 0; menShow(); } });
  $("v31Txt").addEventListener("click", () => menShow());
  $("v31Txt").addEventListener("blur", () => setTimeout(() => { $("v31Men").style.display = "none"; }, 150));
  $("v31Txt").addEventListener("keydown", (e) => {
    if ($("v31Men").style.display === "none" || !menList.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); e.stopImmediatePropagation(); menIdx = (menIdx + (e.key === "ArrowDown" ? 1 : -1) + menList.length) % menList.length; menShow(); }
    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); e.stopImmediatePropagation(); menPick(menIdx); }
    else if (e.key === "Escape") { $("v31Men").style.display = "none"; }
  }, true);
  $("v31Send").onclick = send;
  $("v31Txt").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
  $("v31Txt").addEventListener("input", (e) => { const t = e.target; t.style.height = "auto"; t.style.height = Math.min(140, t.scrollHeight) + "px"; });
  $("v31Txt").addEventListener("paste", (e) => {
    const f = [...(e.clipboardData?.items || [])].find((i) => i.kind === "file");
    if (f) { e.preventDefault(); const file = f.getAsFile(); if (file) setPending(file); }
  });
  pane.addEventListener("dragover", (e) => e.preventDefault());
  pane.addEventListener("drop", (e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) setPending(f); });
  $("v31AttBtn").onclick = () => $("v31File").click();
  $("v31File").onchange = (e) => { const f = e.target.files[0]; if (f) setPending(f); e.target.value = ""; };
  $("v31EmoBtn").onclick = (e) => { e.stopPropagation(); const p = $("v31Emo"); p.style.display = p.style.display === "none" ? "" : "none"; };
  $("v31Emo").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return; e.stopPropagation();
    const ta = $("v31Txt"), s = ta.selectionStart ?? ta.value.length;
    ta.value = ta.value.slice(0, s) + b.textContent + ta.value.slice(ta.selectionEnd ?? s); ta.focus(); ta.selectionStart = ta.selectionEnd = s + b.textContent.length;
  };
  document.addEventListener("click", (e) => { if (!e.target.closest("#v31Emo")) { const p = $("v31Emo"); if (p) p.style.display = "none"; } });
  $("v31List").addEventListener("click", async (e) => {
    const del = e.target.closest("[data-del]");
    if (del) {
      if (!confirm("Delete this message?")) return;
      const m = msgs.find((x) => x.id === del.dataset.del);
      try { F = F || await import(FS); await F.deleteDoc(F.doc(db, "teams", chatTeam(), "chat", del.dataset.del));
        if (m?.fileId) F.deleteDoc(F.doc(db, "teams", chatTeam(), "chatFiles", m.fileId)).catch(() => {}); } catch (err) { toast(niceErr(err)); }
      return;
    }
    const im = e.target.closest("img.v31-img");
    if (im && fileCache[im.dataset.fid]) { const z = document.createElement("div"); z.className = "v31-zoom"; z.innerHTML = `<img src="${im.src}">`; z.onclick = () => z.remove(); document.body.appendChild(z); return; }
    const fl = e.target.closest(".v31-file");
    if (fl) {
      const m = msgs.find((x) => x.fileId === fl.dataset.fid); const url = await loadFile(fl.dataset.fid);
      if (!url) { toast("File not found"); return; }
      const a = document.createElement("a"); a.href = url; a.download = m?.fname || "file"; document.body.appendChild(a); a.click(); a.remove();
    }
  });

  // ---------- auto message when a task is completed ----------
  const _cs = changeStatus;
  changeStatus = async function (t, status) {
    let ms = t.workMs || 0;
    if (t.status === "In Progress" && t.lastResumeAt) ms += nowMs() - toDate(t.lastResumeAt).getTime();
    const was = t.status;
    const r = await _cs(t, status);
    if (status === "Completed" && (was !== "Completed" || isOngoing(t)) && me) {
      const text = `Hi, I just completed the task "${t.title}"${isOngoing(t) ? " (today's session)" : ""} ✅ · Time taken: ${fmtDur(ms) || "under 1m"}`;
      post({ team: teamOf(t), msg: { kind: "auto", text } }).catch((e) => console.warn("chat auto", e));
    }
    return r;
  };
})();
