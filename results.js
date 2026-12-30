// Display existing completed fixtures and awarded points. No database writes.
import "./script.js";
import { getApp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js";
import { getFirestore, collection, getDocs, doc, getDoc, query, where } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js";

const SEASON = "2026/27";
const LEAGUE = "NIHL 2 South";
const app = getApp();
const auth = getAuth(app);
const db = getFirestore(app);
const byId = id => document.getElementById(id);
const list = byId("resultsList");
const dayFormatter = new Intl.DateTimeFormat("en-GB",{ weekday:"long", day:"numeric", month:"long", year:"numeric", timeZone:"UTC" });
const shortFormatter = new Intl.DateTimeFormat("en-GB",{ day:"numeric", month:"short", timeZone:"UTC" });
const dateObject = key => new Date(key + "T12:00:00Z");
function addDays(key,n) { const date=dateObject(key); date.setUTCDate(date.getUTCDate()+n); return date.toISOString().slice(0,10); }
function monday(key) { return addDays(key,-((dateObject(key).getUTCDay()+6)%7)); }
function weekText(start) {
  const end=addDays(start,6);
  return shortFormatter.format(dateObject(start)) + " – " + shortFormatter.format(dateObject(end)) + " " + dateObject(end).getUTCFullYear();
}
function element(tag,cls,text) {
  const node=document.createElement(tag);
  if(cls) node.className=cls;
  if(text!==undefined) node.textContent=String(text);
  return node;
}
function notify(text="") { byId("resultsNotice").textContent=text; byId("resultsNotice").hidden=!text; }
function validFixture(f) {
  return f.status==="finished" && f.league===LEAGUE && f.season===SEASON &&
    typeof f.homeTeam==="string" && typeof f.awayTeam==="string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(f.gameDate||"") && !Number.isNaN(dateObject(f.gameDate).getTime());
}
function score(value) {
  if(typeof value!=="number" && typeof value!=="string") return null;
  if(typeof value==="string" && !value.trim()) return null;
  const n=Number(value);
  return Number.isSafeInteger(n) && n>=0 ? n : null;
}
function fixtureScore(f) {
  const home=score(f.homeScore), away=score(f.awayScore);
  return home===null || away===null ? null : {home,away};
}
function outcome(home,away) { return Math.sign(home-away); }
function expectedPoints(pred,actual) {
  return pred.home===actual.home && pred.away===actual.away ? 3 :
    outcome(pred.home,pred.away)===outcome(actual.home,actual.away) ? 1 : 0;
}

let user=null, fixtures=[], weeks=[], activeWeek=null, allResults=false, followsLatest=true;
let predictions=new Map(), checked=new Set(), failures=new Set(), queryWorked=false;
let ready=false, generation=0, renderId=0, lastLoad=0;

// Possible states are deliberately distinct: guest, read unavailable,
// no prediction, scoring pending, and *recorded* points (not speculative).
function predictionInfo(f) {
  if (!user) return {type:"guest"};
  if (!queryWorked && !checked.has(f.id)) return {type:"unavailable"};
  const data=predictions.get(f.id);
  if (!data) return {type:"none"};
  const pred=fixtureScore(data);
  if (!pred) return {type:"invalid"};
  const actual=fixtureScore(f), awarded=score(data.points);
  if (!actual || !data.scoredAt || ![0,1,3].includes(awarded)) return {type:"pending",pred};
  // If a corrected final score and previously awarded points disagree, don't
  // display the stale points as if they were awarded for the corrected result.
  if (awarded!==expectedPoints(pred,actual)) return {type:"pending",pred};
  const text=awarded===3 ? "Exact score" : awarded===1 ? (actual.home===actual.away ? "Correct draw" : "Correct winner") : "Incorrect";
  return {type:"scored",pred,awarded,text,colour:awarded===3?"exact":awarded===1?"outcome":"missed"};
}

function updateToolbar() {
  byId("weekView").classList.toggle("selected",!allResults);
  byId("allView").classList.toggle("selected",allResults);
  byId("weekView").setAttribute("aria-pressed",String(!allResults));
  byId("allView").setAttribute("aria-pressed",String(allResults));
  byId("weekNav").hidden=allResults;
  byId("allTitle").hidden=!allResults;
  byId("dateRange").textContent=activeWeek ? weekText(activeWeek) : "No results yet";
  const index=weeks.indexOf(activeWeek);
  byId("prevWeek").disabled=index<0 || index>=weeks.length-1;
  byId("nextWeek").disabled=index<=0;
  byId("latestWeek").hidden=index<=0;
}
function updateStats(rows) {
  byId("statGames").textContent=String(rows.length);
  const items=rows.map(predictionInfo);
  const allKnown=user && items.every(i=>i.type!=="unavailable" && i.type!=="invalid");
  const scored=items.filter(i=>i.type==="scored");
  byId("statScored").textContent=allKnown?String(scored.length):"—";
  byId("statPoints").textContent=allKnown?String(scored.reduce((sum,i)=>sum+i.awarded,0)):"—";
}

function headingForDay(date,count) {
  const section=element("section","results-day");
  const heading=element("h3","results-day-title",dayFormatter.format(dateObject(date)));
  heading.id="result-date-"+date;
  heading.append(element("span","",count+(count===1?" game":" games")));
  section.setAttribute("aria-labelledby",heading.id);
  const cols=element("div","results-colheads");
  cols.setAttribute("aria-hidden","true");
  cols.append(element("span","","Home"),element("span","col-score","Final score"),element("span","col-away","Away"),
    element("span","col-prediction","Your prediction"),element("span","col-points","Points earned"));
  section.append(heading,cols);
  return section;
}
function matchRow(f) {
  const row=element("div","result-match");
  const actual=fixtureScore(f), info=predictionInfo(f);
  const result=actual ? outcome(actual.home,actual.away) : null;
  const teamClass=(isHome)=>result===null?"unknown":result===0?"draw":result===(isHome?1:-1)?"winner":"";
  const home=element("div","result-team home "+teamClass(true),f.homeTeam);
  const away=element("div","result-team away "+teamClass(false),f.awayTeam);
  const final=element("div","result-final");
  final.append(element("strong","final-score",actual?actual.home+"–"+actual.away:"—"),
    element("small","",actual?"FINAL":"Score unavailable"));
  final.setAttribute("aria-label",actual?"Final score: "+f.homeTeam+" "+actual.home+", "+f.awayTeam+" "+actual.away:"Final score not available");

  const pred=element("div","result-prediction");
  pred.append(element("span","mobile-caption","Your prediction"));
  if (info.pred) {
    pred.append(element("strong","prediction-score",info.pred.home+"–"+info.pred.away));
    pred.setAttribute("aria-label","Your prediction: "+f.homeTeam+" "+info.pred.home+", "+f.awayTeam+" "+info.pred.away);
  } else {
    const labels={guest:"Sign in to view",none:"No prediction",unavailable:"Unavailable",invalid:"Score unavailable"};
    pred.append(element("span","prediction-text",labels[info.type]||"—"));
  }

  const points=element("div","result-points");
  if (info.type==="scored") {
    points.append(element("span","points-badge "+info.colour,"+"+info.awarded+(info.awarded===1?" pt":" pts")),element("small","",info.text));
  } else if (info.type==="pending") {
    points.append(element("span","points-badge neutral","Pending"),element("small","","Awaiting scoring"));
  } else {
    points.append(element("span","points-badge empty","—"));
  }
  row.append(home,final,away,pred,points);
  return row;
}

async function ensurePredictions(rows,owner,ownerGeneration) {
  if (!owner || queryWorked) return;
  const missing=rows.filter(f=>!checked.has(f.id)&&!failures.has(f.id));
  for (let i=0;i<missing.length;i+=12) {
    await Promise.all(missing.slice(i,i+12).map(async f=>{
      try {
        const snap=await getDoc(doc(db,"predictions",owner.uid+"_"+f.id));
        if(generation!==ownerGeneration) return;
        if(snap.exists()) predictions.set(f.id,snap.data());
        checked.add(f.id);
      } catch(error) {
        if(generation===ownerGeneration) failures.add(f.id);
      }
    }));
    if(generation!==ownerGeneration) return;
  }
}
async function renderView() {
  if(!ready) return;
  const version=++renderId, ownerGeneration=generation;
  if(followsLatest) activeWeek=weeks[0]||null;
  updateToolbar();
  const rows=allResults?fixtures:fixtures.filter(f=>activeWeek&&monday(f.gameDate)===activeWeek);
  byId("statGames").textContent=String(rows.length);
  byId("statScored").textContent=byId("statPoints").textContent="—";
  list.setAttribute("aria-busy","true");
  list.replaceChildren(element("div","results-empty","Loading predictions…"));
  await ensurePredictions(rows,user,ownerGeneration);
  if(version!==renderId||ownerGeneration!==generation) return;
  list.setAttribute("aria-busy","false");
  list.replaceChildren();
  if(!rows.length) {
    list.append(element("div","results-empty","No finished NIHL 2 South games to show yet. Results appear once they are entered."));
  } else {
    const days=new Map();
    for(const f of rows) {
      if(!days.has(f.gameDate)) days.set(f.gameDate,[]);
      days.get(f.gameDate).push(f);
    }
    for(const [date,day] of days) {
      const section=headingForDay(date,day.length);
      for(const f of day) section.append(matchRow(f));
      list.append(section);
    }
  }
  const info=rows.map(predictionInfo);
  if(user&&info.some(item=>item.type==="unavailable"||item.type==="invalid")) notify("Some of your saved predictions could not be loaded. Personal totals are unavailable; try refreshing the page.");
  else if(user&&info.some(item=>item.type==="pending")) notify("Some predictions are awaiting scoring. Only confirmed points are included in the totals above.");
  else notify();
  byId("resultsInstructions").textContent=user ?
    "Points shown are for the selected results only. Your season total is on the leaderboard." :
    "Sign in to see your predicted scores and points alongside the final results.";
  updateStats(rows);
}
async function loadResults(account) {
  const ownerGeneration=++generation;
  ++renderId;
  lastLoad=Date.now();
  user=account; ready=false;
  predictions=new Map(); checked=new Set(); failures=new Set(); queryWorked=false;
  byId("statGames").textContent=byId("statScored").textContent=byId("statPoints").textContent="—";
  list.setAttribute("aria-busy","true");
  list.replaceChildren(element("div","results-empty","Loading results…"));
  byId("dateRange").textContent="Loading results…";
  byId("prevWeek").disabled=byId("nextWeek").disabled=true;
  notify();
  const [results,predictionResult]=await Promise.allSettled([
    getDocs(collection(db,"fixtures")),
    account?getDocs(query(collection(db,"predictions"),where("userId","==",account.uid))):Promise.resolve(null)
  ]);
  if(ownerGeneration!==generation) return;
  if(results.status==="rejected") {
    list.setAttribute("aria-busy","false");
    list.replaceChildren(element("div","results-empty","Unable to load results. Please refresh the page and check your connection."));
    byId("dateRange").textContent="Results unavailable";
    return;
  }
  fixtures=results.value.docs.map(s=>({...s.data(),id:s.id})).filter(validFixture)
    .sort((a,b)=>b.gameDate.localeCompare(a.gameDate)||String(a.faceoffTime||"").localeCompare(String(b.faceoffTime||""))||a.homeTeam.localeCompare(b.homeTeam));
  weeks=[...new Set(fixtures.map(f=>monday(f.gameDate)))].sort((a,b)=>b.localeCompare(a));
  if(followsLatest||!weeks.includes(activeWeek)) activeWeek=weeks[0]||null;
  if(account&&predictionResult.status==="fulfilled"&&predictionResult.value) {
    queryWorked=true;
    const prefix=account.uid+"_";
    predictionResult.value.forEach(s=>{ if(s.id.startsWith(prefix)) predictions.set(s.id.slice(prefix.length),s.data()); });
  }
  ready=true;
  await renderView();
}
byId("weekView").addEventListener("click",()=>{if(!ready||!allResults)return;allResults=false;renderView();});
byId("allView").addEventListener("click",()=>{if(!ready||allResults)return;allResults=true;renderView();});
byId("prevWeek").addEventListener("click",()=>{
  const i=weeks.indexOf(activeWeek);
  if(!ready||i<0||i>=weeks.length-1)return;
  followsLatest=false;activeWeek=weeks[i+1];renderView();
});
byId("nextWeek").addEventListener("click",()=>{
  const i=weeks.indexOf(activeWeek);
  if(!ready||i<=0)return;
  followsLatest=i===1;activeWeek=weeks[i-1];renderView();
});
byId("latestWeek").addEventListener("click",()=>{if(!ready)return;followsLatest=true;renderView();});
onAuthStateChanged(auth,account=>loadResults(account));
// If results have just been entered in an admin tab, refresh on return.
document.addEventListener("visibilitychange",()=>{
  if(!document.hidden&&Date.now()-lastLoad>30000)loadResults(auth.currentUser);
});

// Account modal uses the same shared sign-in module as the other ZPG pages.
const modal=byId("signInModal");
let lastFocused=null;
byId("signInBtn").addEventListener("click",()=>{
  lastFocused=document.activeElement;
  requestAnimationFrame(()=>byId("email").focus());
});
function closeDialog(){modal.classList.remove("show");lastFocused?.focus();}
modal.addEventListener("click",event=>{if(event.target===modal)closeDialog();});
byId("closeModal").addEventListener("click",closeDialog);
document.addEventListener("keydown",event=>{
  if(event.key==="Escape"&&modal.classList.contains("show"))closeDialog();
  if(event.key==="Tab"&&modal.classList.contains("show")){
    const nodes=[...modal.querySelectorAll("button,input")];
    if(event.shiftKey&&document.activeElement===nodes[0]){event.preventDefault();nodes.at(-1).focus();}
    else if(!event.shiftKey&&document.activeElement===nodes.at(-1)){event.preventDefault();nodes[0].focus();}
  }
});
