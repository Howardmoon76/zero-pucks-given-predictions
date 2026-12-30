// Reuse the exact existing Firebase initialization and account controls.
import "./script.js";
import { leaderboardName as playerName } from "./player-profile.js";
import { getApp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js";
import { getFirestore, collection, getDocs, doc, getDoc, query, where } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js";

const SEASON = "2026/27";
const LEAGUE = "NIHL 2 South";
const db = getFirestore(getApp());
const auth = getAuth(getApp());
const byId = id => document.getElementById(id);
const fixturesArea = byId("homeFixtures");
const boardArea = byId("homeLeaderboard");
const weekLabel = byId("weekLabel");
const message = byId("dashboardMessage");
byId("seasonLabel").textContent = SEASON + " SEASON";

const ukClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
});
const dateLabel = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

// Match dates and face-off times in Firestore are UK wall-clock values.
function londonNow(date = new Date()) {
  const parts = Object.fromEntries(ukClock.formatToParts(date).map(part => [part.type, part.value]));
  return { date: parts.year + "-" + parts.month + "-" + parts.day, time: parts.hour + ":" + parts.minute };
}
function dateObject(key) { return new Date(key + "T12:00:00Z"); }
function addDays(key, days) {
  const d = dateObject(key);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function monday(key) { return addDays(key, -((dateObject(key).getUTCDay() + 6) % 7)); }
function validFixture(row) {
  return row.status === "upcoming" && row.league === LEAGUE && row.season === SEASON &&
    /^\d{4}-\d{2}-\d{2}$/.test(row.gameDate || "") && !Number.isNaN(dateObject(row.gameDate).getTime()) &&
    typeof row.homeTeam === "string" && typeof row.awayTeam === "string" &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(row.faceoffTime || "");
}
function isOpen(row, clock) {
  return row.gameDate > clock.date || (row.gameDate === clock.date && row.faceoffTime > clock.time);
}
function selectWeek(fixtures, clock) {
  const start = monday(clock.date);
  const end = addDays(start, 6);
  const thisWeek = fixtures.filter(f => f.gameDate >= start && f.gameDate <= end);
  if (thisWeek.length) return { start, end, rows: thisWeek, isNext: false };
  const first = fixtures.find(f => isOpen(f, clock));
  if (!first) return null;
  const nextStart = monday(first.gameDate);
  const nextEnd = addDays(nextStart, 6);
  return { start: nextStart, end: nextEnd, rows: fixtures.filter(f => f.gameDate >= nextStart && f.gameDate <= nextEnd), isNext: true };
}
function getWeekText(week) {
  if (!week) return "No fixtures scheduled";
  const period = shortDate.format(dateObject(week.start)) + " – " + shortDate.format(dateObject(week.end));
  return (week.isNext ? "Next games: " : "") + period;
}
function numeric(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}
function showMessage(text) {
  message.textContent = text || "";
  message.hidden = !text;
}
function fixtureRow(row, predictions, clock) {
  const game = element("div", "fixture-row");
  game.append(
    element("span", "team home-team", row.homeTeam || "Home team"),
    element("span", "versus-small", "vs"),
    element("span", "team away-team", row.awayTeam || "Away team"),
    element("time", "fixture-time", row.faceoffTime)
  );
  game.querySelector("time").dateTime = row.gameDate + "T" + row.faceoffTime;
  const action = element("div", "fixture-action");
  const saved = predictions.get(row.id);
  const locked = !isOpen(row, clock);
  if (locked) {
    action.append(element("span", "fixture-button closed", "Closed"));
    if (saved) action.append(element("span", "fixture-help", "Saved " + saved.homeScore + "–" + saved.awayScore));
  } else {
    const link = element("a", "fixture-button" + (saved ? " saved" : ""), saved ? "Edit " + saved.homeScore + "–" + saved.awayScore : "Predict");
    link.href = "games.html?" + new URLSearchParams({ game: row.id }).toString();
    link.setAttribute("aria-label", (saved ? "Edit prediction for " : "Predict ") + row.homeTeam + " vs " + row.awayTeam);
    action.append(link);
    if (saved) action.append(element("span", "fixture-help", "Prediction saved"));
  }
  game.append(action);
  return game;
}
function renderFixtures(fixtures, predictions) {
  const clock = londonNow();
  byId("statFixtures").textContent = String(fixtures.filter(f => isOpen(f, clock)).length);
  const week = selectWeek(fixtures, clock);
  weekLabel.textContent = getWeekText(week);
  fixturesArea.replaceChildren();
  if (!week) {
    fixturesArea.append(element("p", "empty-message", "There are no upcoming NIHL 2 South fixtures. Check back when new games are announced."));
    return;
  }
  let last = "";
  for (const row of week.rows) {
    if (last !== row.gameDate) {
      fixturesArea.append(element("h3", "fixture-date", dateLabel.format(dateObject(row.gameDate))));
      last = row.gameDate;
    }
    fixturesArea.append(fixtureRow(row, predictions, clock));
  }
}
function renderBoard(players, user) {
  boardArea.replaceChildren();
  if (!players.length) {
    const row = element("tr");
    const text = element("td", "empty-message", "No leaderboard scores yet.");
    text.colSpan = 3; row.append(text); boardArea.append(row); return;
  }
  players.slice(0, 5).forEach((player, index) => {
    const row = element("tr", user?.uid === player.id ? "own-player" : "");
    row.append(element("td", "", index + 1), element("td", "", playerName(player)), element("td", "", numeric(player.points)));
    boardArea.append(row);
  });
}
function boardError() {
  const row = element("tr");
  const cell = element("td", "empty-message", "Unable to load the leaderboard. You can still open the full leaderboard.");
  cell.colSpan = 3; row.append(cell); boardArea.replaceChildren(row);
}
function fixturesFrom(snapshot) {
  return snapshot.docs.map(item => ({ ...item.data(), id: item.id })).filter(validFixture)
    .sort((a,b) => (a.gameDate + a.faceoffTime).localeCompare(b.gameDate + b.faceoffTime) || a.homeTeam.localeCompare(b.homeTeam));
}
function predictionMap(snapshot) {
  const records = new Map();
  snapshot.forEach(item => {
    const p = item.data();
    if (p.gameId && p.homeScore != null && p.awayScore != null) records.set(p.gameId,p);
  });
  return records;
}
async function loadVisiblePredictionFallback(fixtures, user) {
  // Some existing Firestore rules permit a user's individual prediction reads but not a query.
  const week = selectWeek(fixtures, londonNow());
  const records = new Map();
  if (!user || !week) return records;
  await Promise.allSettled(week.rows.map(async row => {
    const snap = await getDoc(doc(db, "predictions", user.uid + "_" + row.id));
    const p = snap.exists() ? snap.data() : null;
    if (p?.homeScore != null && p?.awayScore != null) records.set(row.id,p);
  }));
  return records;
}

let currentUser = null;
let activeGeneration = 0;
let cachedData = null;
let lastLoad = 0;

async function loadDashboard(user) {
  const generation = ++activeGeneration;
  lastLoad = Date.now();
  cachedData = null;
  showMessage("");
  if (user) {
    byId("statPredictions").textContent = "—";
    byId("statPoints").textContent = "—";
    byId("statPredictionLabel").textContent = "Your predictions";
  } else {
    byId("statPredictions").textContent = "—";
    byId("statPoints").textContent = "—";
    byId("statPredictionLabel").textContent = "Your predictions";
  }
  const [fixtureResult, boardResult, predictionResult] = await Promise.allSettled([
    getDocs(collection(db,"fixtures")),
    getDocs(collection(db,"leaderboard")),
    user ? getDocs(query(collection(db,"predictions"), where("userId","==",user.uid))) : Promise.resolve(null)
  ]);
  if (generation !== activeGeneration) return;
  const allPlayers = boardResult.status === "fulfilled" ? boardResult.value.docs.map(item => ({...item.data(),id:item.id}))
    .sort((a,b) => numeric(b.points) - numeric(a.points) || playerName(a).localeCompare(playerName(b))) : null;
  const players = allPlayers?.filter(player => numeric(player.predictionsScored) > 0) ?? null;
  const own = allPlayers?.find(player => player.id === user?.uid);
  if (players) renderBoard(players,user);
  else boardError();
  if (user && players) byId("statPoints").textContent = String(numeric(own?.points));
  let predictions = new Map();
  if (user && predictionResult.status === "fulfilled" && predictionResult.value) {
    predictions = predictionMap(predictionResult.value);
    byId("statPredictions").textContent = String(predictionResult.value.size);
  } else if (user && players) {
    // The original leaderboard counts scored predictions, not every saved prediction.
    byId("statPredictions").textContent = String(numeric(own?.predictionsScored));
    byId("statPredictionLabel").textContent = "Your scored predictions";
  }
  if (fixtureResult.status === "fulfilled") {
    const fixtures = fixturesFrom(fixtureResult.value);
    if (user && predictionResult.status === "rejected") predictions = await loadVisiblePredictionFallback(fixtures,user);
    if (generation !== activeGeneration) return;
    cachedData = { fixtures, predictions };
    renderFixtures(fixtures,predictions);
  } else {
    byId("statFixtures").textContent = "—";
    weekLabel.textContent = "Fixtures unavailable";
    fixturesArea.replaceChildren(element("p", "empty-message", "Unable to load fixtures. Please refresh the page or try Upcoming Games."));
  }
  if (fixtureResult.status === "rejected" || boardResult.status === "rejected")
    showMessage("Some live data is unavailable. The original game and results pages are still available.");
}

onAuthStateChanged(auth, user => { currentUser = user; loadDashboard(user); });
document.addEventListener("zpg-profile-changed", () => loadDashboard(auth.currentUser));

// Keep fixture locks and the Monday-to-Sunday window current on an open tab.
setInterval(() => {
  if (document.hidden || !cachedData) return;
  if (Date.now() - lastLoad >= 5 * 60 * 1000) loadDashboard(currentUser);
  else renderFixtures(cachedData.fixtures,cachedData.predictions);
}, 60000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - lastLoad > 30000) loadDashboard(currentUser);
});

// Preserve existing modal behavior and add a keyboard/click-away close action.
const modal = byId("signInModal");
let lastFocused = null;
byId("signInBtn").addEventListener("click", () => {
  lastFocused = byId("signInBtn");
  requestAnimationFrame(() => byId("email").focus());
});
function closeDialog() {
  modal.classList.remove("show");
  lastFocused?.focus();
}
modal.addEventListener("click", event => { if (event.target === modal) closeDialog(); });
byId("closeModal").addEventListener("click", closeDialog);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && modal.classList.contains("show")) closeDialog();
  if (event.key === "Tab" && modal.classList.contains("show")) {
    const nodes = [...modal.querySelectorAll("button,input")];
    if (event.shiftKey && document.activeElement === nodes[0]) { event.preventDefault(); nodes.at(-1).focus(); }
    else if (!event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0].focus(); }
  }
});
