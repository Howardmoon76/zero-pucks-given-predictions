// Reuse the same Firebase app and sign-in controls as the homepage.
import "./script.js";
import { getApp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js";
import { getFirestore, collection, getDocs, doc, getDoc, setDoc, serverTimestamp, query, where } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js";

const SEASON = "2026/27";
const LEAGUE = "NIHL 2 South";
const app = getApp();
const auth = getAuth(app);
const db = getFirestore(app);
const byId = id => document.getElementById(id);
const list = byId("fixturesList");
const requestedGame = new URLSearchParams(location.search).get("game");

const clockFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});
const dayFormatter = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const shortFormatter = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const makeDate = value => new Date(value + "T12:00:00Z");
function londonNow(date = new Date()) {
  const part = Object.fromEntries(clockFormatter.formatToParts(date).map(p => [p.type, p.value]));
  return { date: part.year + "-" + part.month + "-" + part.day, time: part.hour + ":" + part.minute };
}
function addDays(key, count) {
  const date = makeDate(key);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
function monday(key) { return addDays(key, -((makeDate(key).getUTCDay() + 6) % 7)); }
function isOpen(fixture, clock = londonNow()) {
  return fixture.gameDate > clock.date || (fixture.gameDate === clock.date && fixture.faceoffTime > clock.time);
}
function validFixture(f) {
  return f.status === "upcoming" && f.league === LEAGUE && f.season === SEASON &&
    typeof f.homeTeam === "string" && typeof f.awayTeam === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(f.gameDate || "") && !Number.isNaN(makeDate(f.gameDate).getTime()) &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(f.faceoffTime || "");
}
function element(tag, cls, content) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (content !== undefined) node.textContent = String(content);
  return node;
}
function notify(text = "") {
  const node = byId("gameNotice");
  node.textContent = text;
  node.hidden = !text;
}
function savedRecord(data) {
  if (!data || data.homeScore == null || data.awayScore == null) return null;
  return { homeScore: data.homeScore, awayScore: data.awayScore };
}

let user = null, fixtures = [], predictions = new Map(), checked = new Set(), readFailures = new Set();
let drafts = new Map(), saving = new Set(), errors = new Map(), activeRows = new Map();
let predictionQueryWorked = false, generation = 0, renderId = 0;
let ready = false, allUpcoming = false, activeWeek = null, followsDefault = true;
let lastMonday = monday(londonNow().date), lastClock = "";
let targetPending = Boolean(requestedGame);
let visible = [];

function defaultWeek(clock = londonNow()) {
  const start = monday(clock.date), end = addDays(start, 6);
  if (fixtures.some(f => f.gameDate >= start && f.gameDate <= end)) return start;
  const first = fixtures.find(f => isOpen(f, clock));
  return first ? monday(first.gameDate) : start;
}
function weekText(start) {
  const end = addDays(start, 6);
  return shortFormatter.format(makeDate(start)) + " – " + shortFormatter.format(makeDate(end)) + " " + makeDate(end).getUTCFullYear();
}
function weekBounds(clock) {
  const first = monday(clock.date);
  const last = fixtures.filter(f => f.gameDate >= first).at(-1);
  // Calendar-week navigation, even across a fixture-free week.
  return { first, last: last ? monday(last.gameDate) : first };
}
function rowsForView(clock) {
  if (allUpcoming) return fixtures.filter(f => isOpen(f, clock));
  const end = addDays(activeWeek, 6);
  return fixtures.filter(f => f.gameDate >= activeWeek && f.gameDate <= end);
}
function updateToolbar() {
  const bounds = weekBounds(londonNow());
  byId("weekView").classList.toggle("selected", !allUpcoming);
  byId("allView").classList.toggle("selected", allUpcoming);
  byId("weekView").setAttribute("aria-pressed", String(!allUpcoming));
  byId("allView").setAttribute("aria-pressed", String(allUpcoming));
  byId("weekNav").hidden = allUpcoming;
  byId("allTitle").hidden = !allUpcoming;
  byId("dateRange").textContent = weekText(activeWeek);
  byId("prevWeek").disabled = activeWeek <= bounds.first;
  byId("nextWeek").disabled = activeWeek >= bounds.last;
  byId("thisWeek").hidden = activeWeek === bounds.first;
}
function updateProgress() {
  const open = visible.filter(f => isOpen(f));
  const known = predictionQueryWorked || open.every(f => checked.has(f.id));
  const count = open.filter(f => predictions.has(f.id)).length;
  byId("gamesProgress").hidden = !user || !known || !open.length;
  byId("progressLabel").textContent = count + " of " + open.length + " predictions saved";
  byId("progressBar").max = open.length || 1;
  byId("progressBar").value = count;
}

function headingForDay(date, total) {
  const section = element("section", "games-day");
  const heading = element("h3", "games-day-title", dayFormatter.format(makeDate(date)));
  heading.id = "date-" + date;
  heading.append(element("span", "", total + (total === 1 ? " game" : " games")));
  section.setAttribute("aria-labelledby", heading.id);
  const heads = element("div", "games-colheads");
  heads.setAttribute("aria-hidden", "true");
  heads.append(element("span","","Face-off"), element("span","","Home"), element("span","col-score","Your prediction"), element("span","col-away","Away"), element("span","col-action","Status"));
  section.append(heading, heads);
  return section;
}
function scoreInput(side, team, val) {
  const input = element("input", "game-score " + side);
  input.type = "number"; input.min = "0"; input.step = "1";
  input.inputMode = "numeric"; input.placeholder = "–"; input.autocomplete = "off";
  input.setAttribute("aria-label", team + " predicted goals");
  input.value = val == null ? "" : val;
  return input;
}
function matchRow(fixture) {
  const id = fixture.id;
  const match = element("div", "game-match");
  match.id = "game-" + id;
  const timeBox = element("div", "game-time");
  const time = element("time", "", fixture.faceoffTime);
  time.dateTime = fixture.gameDate + "T" + fixture.faceoffTime;
  timeBox.append(time, element("small", "", "Face-off"));
  const saved = predictions.get(id), draft = drafts.get(id);
  const home = scoreInput("home", fixture.homeTeam, draft ? draft.home : saved?.homeScore);
  const away = scoreInput("away", fixture.awayTeam, draft ? draft.away : saved?.awayScore);
  const action = element("div", "game-action");
  const save = element("button", "game-save", "Save prediction");
  save.type = "button";
  const state = element("span","game-state");
  state.setAttribute("role", "status");
  action.append(save,state);
  match.append(timeBox, element("div", "game-team home", fixture.homeTeam), home,
    element("span", "game-separator", "–"), away, element("div", "game-team away", fixture.awayTeam), action);

  function sync() {
    const record = predictions.get(id);
    const open = isOpen(fixture), busy = saving.has(id), known = predictionQueryWorked || checked.has(id);
    const same = record && home.value !== "" && away.value !== "" &&
      Number(home.value) === Number(record.homeScore) && Number(away.value) === Number(record.awayScore);
    const unreadable = !!user && !known;
    const err = errors.get(id);
    home.disabled = away.disabled = !open || !user || unreadable || busy;
    save.disabled = !open || unreadable || busy || (!!user && !!same);
    save.classList.toggle("saved", !!same && open && !busy);
    state.className = "game-state";
    if (!open) {
      save.textContent = "Predictions closed";
      state.textContent = record ? "Saved " + record.homeScore + "–" + record.awayScore : "Face-off has passed";
    } else if (!user) {
      save.textContent = "Sign in to predict";
      state.textContent = "Account required";
    } else if (unreadable) {
      save.textContent = "Unavailable";
      state.textContent = "Could not check your prediction";
      state.classList.add("error");
    } else if (busy) {
      save.textContent = "Saving…";
      state.textContent = "Please wait";
    } else {
      save.textContent = same ? "✓ Saved " + record.homeScore + "–" + record.awayScore : record ? "Update prediction" : "Save prediction";
      state.textContent = err || (same ? "Prediction saved" : record ? "Previously saved " + record.homeScore + "–" + record.awayScore : "Not yet predicted");
      if (err) state.classList.add("error");
      else if (same) state.classList.add("ok");
    }
  }
  function changed() {
    drafts.set(id, { home: home.value, away: away.value });
    errors.delete(id);
    sync();
  }
  home.addEventListener("input", changed); away.addEventListener("input", changed);
  save.addEventListener("click", async () => {
    if (!user) { byId("signInBtn").click(); return; }
    if (!isOpen(fixture) || saving.has(id) || !(predictionQueryWorked || checked.has(id))) { sync(); return; }
    const homeScore = Number(home.value), awayScore = Number(away.value);
    if (home.value.trim() === "" || away.value.trim() === "" ||
        !Number.isInteger(homeScore) || !Number.isInteger(awayScore) || homeScore < 0 || awayScore < 0 ||
        !Number.isSafeInteger(homeScore) || !Number.isSafeInteger(awayScore)) {
      errors.set(id,"Enter both scores as whole numbers, 0 or above.");
      sync();
      (home.value === "" || !Number.isSafeInteger(homeScore) || homeScore < 0 ? home : away).focus();
      return;
    }
    const owner = user, currentGeneration = generation;
    if (auth.currentUser?.uid !== owner.uid) return;
    saving.add(id); errors.delete(id); sync();
    try {
      // Preserve the original Firestore ID, fields and merge behavior.
      await setDoc(doc(db, "predictions", owner.uid + "_" + id), {
        userId: owner.uid, userEmail: owner.email, gameId: id,
        homeTeam: fixture.homeTeam, awayTeam: fixture.awayTeam,
        homeScore, awayScore, updatedAt: serverTimestamp()
      }, { merge: true });
      if (generation !== currentGeneration) return;
      predictions.set(id, { homeScore, awayScore });
      checked.add(id); drafts.delete(id);
    } catch (error) {
      if (generation !== currentGeneration) return;
      console.error("Prediction could not be saved", error);
      errors.set(id, "Could not save. Please try again.");
    } finally {
      if (generation === currentGeneration) {
        saving.delete(id);
        activeRows.get(id)?.();
        updateProgress();
      }
    }
  });
  activeRows.set(id, sync); sync();
  return match;
}

// Use a query scoped to the signed-in user. If existing rules disallow it,
// fall back to individual prediction documents for the displayed fixtures only.
async function ensurePredictions(rows, account, ownerGeneration) {
  if (!account || predictionQueryWorked) return;
  const missing = rows.filter(f => !checked.has(f.id) && !readFailures.has(f.id));
  for (let i = 0; i < missing.length; i += 12) {
    await Promise.all(missing.slice(i,i+12).map(async f => {
      try {
        const snap = await getDoc(doc(db,"predictions", account.uid + "_" + f.id));
        if (generation !== ownerGeneration) return;
        const record = snap.exists() ? savedRecord(snap.data()) : null;
        if (record) predictions.set(f.id,record);
        checked.add(f.id);
      } catch (error) {
        if (generation === ownerGeneration) readFailures.add(f.id);
      }
    }));
    if (generation !== ownerGeneration) return;
  }
}
async function renderView() {
  if (!ready) return;
  const version = ++renderId, ownerGeneration = generation;
  const clock = londonNow();
  if (followsDefault) activeWeek = defaultWeek(clock);
  updateToolbar();
  const rows = rowsForView(clock);
  visible = [];
  activeRows.clear();
  list.setAttribute("aria-busy","true");
  list.replaceChildren(element("div","games-empty","Loading predictions…"));
  updateProgress();
  await ensurePredictions(rows,user,ownerGeneration);
  if (version !== renderId || ownerGeneration !== generation) return;
  visible = rows;
  list.replaceChildren();
  list.setAttribute("aria-busy","false");
  notify(user && rows.some(f => !predictionQueryWorked && !checked.has(f.id)) ?
    "Some saved predictions could not be checked. Those games cannot be edited until you refresh and reconnect." : "");
  if (!rows.length) {
    list.append(element("div","games-empty",allUpcoming ? "No games are currently open for predictions." : "No fixtures scheduled for this week. Choose another week or view all upcoming games."));
  } else {
    const days = new Map();
    for (const fixture of rows) {
      if (!days.has(fixture.gameDate)) days.set(fixture.gameDate,[]);
      days.get(fixture.gameDate).push(fixture);
    }
    for (const [date, dayGames] of days) {
      const section = headingForDay(date,dayGames.length);
      for (const fixture of dayGames) section.append(matchRow(fixture));
      list.append(section);
    }
  }
  updateProgress();
  if (targetPending) {
    targetPending = false;
    const target = byId("game-" + requestedGame);
    if (target) {
      target.classList.add("is-target");
      requestAnimationFrame(() => { target.scrollIntoView({block:"start"}); target.querySelector("input:not(:disabled)")?.focus({preventScroll:true}); });
    }
  }
}
async function loadGames(account) {
  const ownerGeneration = ++generation;
  ++renderId;
  user = account;
  ready = false;
  predictions = new Map(); checked = new Set(); readFailures = new Set(); drafts = new Map(); saving = new Set(); errors = new Map();
  activeRows.clear(); visible = [];
  predictionQueryWorked = false;
  list.setAttribute("aria-busy","true");
  list.replaceChildren(element("div","games-empty","Loading fixtures…"));
  byId("dateRange").textContent = "Loading fixtures…";
  byId("prevWeek").disabled = byId("nextWeek").disabled = true;
  byId("gamesProgress").hidden = true;
  notify();
  const [fixtureResult, predictionResult] = await Promise.allSettled([
    getDocs(collection(db,"fixtures")),
    account ? getDocs(query(collection(db,"predictions"),where("userId","==",account.uid))) : Promise.resolve(null)
  ]);
  if (ownerGeneration !== generation) return;
  if (fixtureResult.status === "rejected") {
    list.setAttribute("aria-busy","false");
    list.replaceChildren(element("div","games-empty","Unable to load fixtures. Please refresh the page and check your connection."));
    notify("Fixtures unavailable.");
    return;
  }
  fixtures = fixtureResult.value.docs.map(snap => ({ ...snap.data(), id: snap.id })).filter(validFixture)
    .sort((a,b) => (a.gameDate+a.faceoffTime).localeCompare(b.gameDate+b.faceoffTime) || a.homeTeam.localeCompare(b.homeTeam));
  if (account && predictionResult.status === "fulfilled" && predictionResult.value) {
    predictionQueryWorked = true;
    const prefix = account.uid + "_";
    predictionResult.value.forEach(snap => {
      const p = savedRecord(snap.data());
      if (p && snap.id.startsWith(prefix)) predictions.set(snap.id.slice(prefix.length),p);
    });
  }
  if (followsDefault || !activeWeek) activeWeek = defaultWeek();
  const bounds = weekBounds(londonNow());
  if (activeWeek < bounds.first || activeWeek > bounds.last) activeWeek = defaultWeek();
  if (targetPending) {
    const target = fixtures.find(f => f.id === requestedGame);
    if (target && monday(target.gameDate) >= bounds.first) {
      activeWeek = monday(target.gameDate); followsDefault = false; allUpcoming = false;
    }
  }
  ready = true;
  await renderView();
}

byId("weekView").addEventListener("click", () => { if (!ready || !allUpcoming) return; allUpcoming = false; renderView(); });
byId("allView").addEventListener("click", () => { if (!ready || allUpcoming) return; allUpcoming = true; renderView(); });
byId("prevWeek").addEventListener("click", () => {
  if (!ready || activeWeek <= weekBounds(londonNow()).first) return;
  followsDefault = false; activeWeek = addDays(activeWeek,-7); renderView();
});
byId("nextWeek").addEventListener("click", () => {
  if (!ready || activeWeek >= weekBounds(londonNow()).last) return;
  followsDefault = false; activeWeek = addDays(activeWeek,7); renderView();
});
byId("thisWeek").addEventListener("click", () => {
  followsDefault = false; activeWeek = monday(londonNow().date); renderView();
});
onAuthStateChanged(auth, account => loadGames(account));

// A match locks at its UK face-off time even if the page has been left open.
function updateClock() {
  if (!ready || document.hidden) return;
  const clock = londonNow(), week = monday(clock.date);
  if (lastMonday !== week) {
    lastMonday = week;
    if (followsDefault || activeWeek < week) { followsDefault = true; renderView(); return; }
    updateToolbar();
  }
  if (lastClock !== clock.date + clock.time) {
    lastClock = clock.date + clock.time;
    activeRows.forEach(sync => sync());
    updateProgress();
  }
}
setInterval(updateClock, 15000);
document.addEventListener("visibilitychange",updateClock);

// Same sign-in dialog behavior as the homepage.
const modal = byId("signInModal");
let lastFocused = null;
byId("signInBtn").addEventListener("click", () => {
  lastFocused = document.activeElement;
  requestAnimationFrame(() => byId("email").focus());
});
function closeDialog() {
  modal.classList.remove("show");
  lastFocused?.focus();
}
modal.addEventListener("click", event => { if (event.target === modal) closeDialog(); });
byId("closeModal").addEventListener("click",closeDialog);
document.addEventListener("keydown",event => {
  if (event.key === "Escape" && modal.classList.contains("show")) closeDialog();
  if (event.key === "Tab" && modal.classList.contains("show")) {
    const nodes = [...modal.querySelectorAll("button,input")];
    if (event.shiftKey && document.activeElement === nodes[0]) { event.preventDefault(); nodes.at(-1).focus(); }
    else if (!event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0].focus(); }
  }
});
