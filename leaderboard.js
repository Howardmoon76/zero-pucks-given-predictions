// Reuse the shared Firebase and account setup. Standings are read-only.
import "./script.js";
import { leaderboardName as playerName } from "./player-profile.js";
import { getApp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js";
import { getFirestore, collection, getDocs } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js";

const app=getApp();
const auth=getAuth(app);
const db=getFirestore(app);
const byId=id=>document.getElementById(id);
const body=byId("leaderboardBody");
const search=byId("playerSearch");
const status=byId("leaderboardStatus");
const refresh=byId("refreshLeaderboard");
const numberFormat=new Intl.NumberFormat("en-GB");
let user=null, players=[], selfRow=null, ready=false, generation=0, lastLoad=0;

function element(tag,cls,text) {
  const node=document.createElement(tag);
  if(cls) node.className=cls;
  if(text!==undefined) node.textContent=String(text);
  return node;
}
// Same sorting rules and data source as the homepage mini-leaderboard.
function numeric(value) { const n=Number(value); return Number.isFinite(n)?n:0; }
function mapPlayers(snapshot) {
  const rows=snapshot.docs.map(s=>({...s.data(),id:s.id}))
    .filter(p=>numeric(p.predictionsScored)>0)
    .sort((a,b)=>numeric(b.points)-numeric(a.points)||playerName(a).localeCompare(playerName(b)));
  return rows.map((p,i)=>({
    id:p.id, name:playerName(p), rank:i+1,
    scored:numeric(p.predictionsScored), points:numeric(p.points)
  }));
}
function tableMessage(text) {
  const row=element("tr");
  const cell=element("td","league-empty",text);
  cell.colSpan=4;row.append(cell);body.replaceChildren(row);
  selfRow=null;
}
function standingMessage(text="") {
  byId("standingMessage").textContent=text;
  byId("standingMessage").hidden=!text;
}
function renderStanding() {
  const own=ready&&user?players.find(p=>p.id===user.uid):null;
  byId("myRank").textContent=own?"#"+numberFormat.format(own.rank):"—";
  byId("myScored").textContent=own?numberFormat.format(own.scored):ready&&user?"0":"—";
  byId("myPoints").textContent=own?numberFormat.format(own.points):ready&&user?"0":"—";
  byId("findMeBtn").hidden=!own;
  byId("boardSignIn").hidden=!!user;
  byId("startPredicting").hidden=!(ready&&user&&!own);
  if(!user) standingMessage("Sign in to see your personal rank and points.");
  else if(!ready) standingMessage("");
  else if(!own) standingMessage("You're not ranked yet. Your position will appear once your predictions have been scored.");
  else standingMessage();
}
function renderTable() {
  if(!ready)return;
  body.replaceChildren();selfRow=null;
  const term=search.value.trim().toLocaleLowerCase("en-GB");
  const visible=term?players.filter(p=>p.name.toLocaleLowerCase("en-GB").includes(term)):players;
  byId("playerCount").textContent=numberFormat.format(players.length)+(players.length===1?" player":" players");
  search.disabled=players.length===0;
  if(!visible.length) tableMessage(players.length?"No players match your search.":"No leaderboard scores yet. Rankings appear as predictions are scored.");
  for(const p of visible){
    const isSelf=user?.uid===p.id;
    const row=element("tr",isSelf?"own-player":"");
    if(isSelf){row.tabIndex=-1;selfRow=row;}
    const rankCell=element("td","rank-cell");
    const rankStyle=p.rank===1?" first":p.rank===2?" second":p.rank===3?" third":"";
    rankCell.append(element("span","rank-number"+rankStyle,numberFormat.format(p.rank)));
    const nameCell=element("td","player-cell");
    nameCell.append(element("span","player-name",p.name));
    if(isSelf)nameCell.append(element("span","you-tag","YOU"));
    row.append(rankCell,nameCell,element("td","scored-cell",numberFormat.format(p.scored)),element("td","points-cell",numberFormat.format(p.points)));
    body.append(row);
  }
  status.textContent=term?"Showing "+numberFormat.format(visible.length)+" of "+numberFormat.format(players.length)+" players":
    players.length>0?"Showing all "+numberFormat.format(players.length)+(players.length===1?" player":" players"):"Waiting for scored predictions";
  body.setAttribute("aria-busy","false");
}
async function loadLeaderboard(account) {
  const load=++generation;
  user=account;ready=false;players=[];selfRow=null;lastLoad=Date.now();
  search.disabled=true;refresh.disabled=true;
  body.setAttribute("aria-busy","true");
  byId("playerCount").textContent="Loading standings…";
  status.textContent="Loading leaderboard…";
  tableMessage("Loading leaderboard…");
  renderStanding();
  try{
    const snapshot=await getDocs(collection(db,"leaderboard"));
    if(load!==generation)return;
    players=mapPlayers(snapshot);ready=true;
    renderStanding();renderTable();
  }catch(error){
    if(load!==generation)return;
    console.error("Leaderboard unavailable",error);
    body.setAttribute("aria-busy","false");
    byId("playerCount").textContent="Standings unavailable";
    tableMessage("Unable to load the leaderboard. Try refreshing the standings.");
    status.textContent="Standings unavailable";
    if(user)standingMessage("Your current rank and points could not be loaded.");
  }finally{if(load===generation)refresh.disabled=false;}
}

search.addEventListener("input",renderTable);
byId("findMeBtn").addEventListener("click",()=>{
  if(!ready||!user)return;
  search.value="";renderTable();
  selfRow?.scrollIntoView({block:"center",behavior:"auto"});
  selfRow?.focus({preventScroll:true});
});
byId("boardSignIn").addEventListener("click",()=>byId("signInBtn").click());
refresh.addEventListener("click",()=>loadLeaderboard(auth.currentUser));
onAuthStateChanged(auth,account=>loadLeaderboard(account));
document.addEventListener("zpg-profile-changed",()=>loadLeaderboard(auth.currentUser));
document.addEventListener("visibilitychange",()=>{
  if(!document.hidden&&Date.now()-lastLoad>30000)loadLeaderboard(auth.currentUser);
});

// Account modal uses the same shared sign-in module as all other ZPG pages.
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
