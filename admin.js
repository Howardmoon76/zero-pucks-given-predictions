// Keep the existing administrator account.
const ADMIN_UID = 'YkMetQ2LlcNjrB6x927AQ5EWnis1';
import "./script.js";
import { faceoffMillis, timestampForFixture, deadlineMatches } from "./fixture-time.js";
import { getApp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js";
import { getFirestore, collection, getDocs, getDoc, doc, updateDoc, writeBatch, query, where, serverTimestamp, runTransaction } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js";

const app=getApp(),auth=getAuth(app),db=getFirestore(app);
const byId=id=>document.getElementById(id);
const list=byId("adminFixtures"), dashboard=byId("adminDashboard");
const dateFormat=new Intl.DateTimeFormat("en-GB",{weekday:"long",day:"numeric",month:"long",year:"numeric",timeZone:"UTC"});
const clockFormat=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/London",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const PAGE_SIZE=20;
const VIEWS={
  due:["Awaiting results","Only enter confirmed final scores after face-off."],
  upcoming:["Upcoming fixtures","Postpone or reschedule a fixture here. Final scores unlock at the UK face-off time."],
  finished:["Finished results","Correct a final score here; saving recalculates the matching predictions and rebuilds the leaderboard."],
  review:["Scoring review","Finished games whose recorded prediction points are missing, invalid or do not match the final result. Retry only after checking the actual score."],
  postponed:["Postponed fixtures","Set a new future date and face-off time to reopen predictions. Existing predictions stay attached."]
};
let account=null,fixtures=[],predictions=[],board=[],predsByGame=new Map();
let predictionRead=false,boardRead=false,ready=false,busy=false,epoch=0,loadToken=0,view="due",page=0;
let drafts=new Map(),rescheduleDrafts=new Map(),expanded=new Set();
let leagueChoice="NIHL 2 South",seasonChoice="2026/27";
function el(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=String(text);return n;}
function button(text,cls,fn){const n=el("button","admin-button "+cls,text);n.type="button";n.addEventListener("click",fn);return n;}
function note(text="",type=""){const n=byId("adminNotice");n.textContent=text;n.className="admin-notice"+(type?" "+type:"");n.hidden=!text;}
function isAdmin(){return auth.currentUser?.uid===ADMIN_UID && account?.uid===ADMIN_UID;}
function assertAdmin(ownerEpoch){if(!isAdmin()||epoch!==ownerEpoch)throw new Error("Admin session changed. Sign in again and refresh.");}
function clock(){const p=Object.fromEntries(clockFormat.formatToParts(new Date()).map(x=>[x.type,x.value]));return {date:p.year+"-"+p.month+"-"+p.day,time:p.hour+":"+p.minute};}
function validDate(s){if(typeof s!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(s))return false;const d=new Date(s+"T12:00:00Z");return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===s;}
function validTime(s){return typeof s==="string"&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);}
function elapsed(f,c=clock()){return validDate(f.gameDate)&&validTime(f.faceoffTime)&&(f.gameDate<c.date||(f.gameDate===c.date&&f.faceoffTime<=c.time));}
function future(f,c=clock()){return validDate(f.gameDate)&&validTime(f.faceoffTime)&&(f.gameDate>c.date||(f.gameDate===c.date&&f.faceoffTime>c.time));}
function score(v){if(typeof v!=="number"&&typeof v!=="string")return null;if(typeof v==="string"&&!v.trim())return null;const n=Number(v);return Number.isSafeInteger(n)&&n>=0?n:null;}
function actual(f){const h=score(f.homeScore),a=score(f.awayScore);return h===null||a===null?null:{h,a};}
function calculatePoints(h,a,home,away){return h===home&&a===away?3:Math.sign(h-a)===Math.sign(home-away)?1:0;}
function canonical(p,f){return typeof p.userId==="string"&&p.userId.length>0&&p.gameId===f.id&&p.id===p.userId+"_"+f.id;}
function checkPrediction(p,f){
  const prediction=actual(p),result=actual(f);
  if(!canonical(p,f)||!prediction||!result)return "invalid";
  const pts=score(p.points);
  if(!p.scoredAt||![0,1,3].includes(pts)||pts!==calculatePoints(prediction.h,prediction.a,result.h,result.a))return "pending";
  return "scored";
}
function info(f){
  const rows=predsByGame.get(f.id)||[];
  const result={total:rows.length,pending:0,invalid:0,scored:0};
  if(f.status==="finished"){
    for(const p of rows)result[checkPrediction(p,f)]++;
  }
  return result;
}
function needsReview(f){return f.status==="finished"&&(!actual(f)||(predictionRead&&(info(f).pending>0||info(f).invalid>0)));}
function listFrom(s){return s.docs.map(d=>({...d.data(),id:d.id}));}
function recordedTotals(rows){
  // Identical aggregation scope to the original leaderboard rebuild:
  // all stored scored predictions, not just the selected league/season.
  const totals=new Map();
  for(const p of rows){
    if(typeof p.userId!=="string"||!p.userId||p.points===undefined||!p.scoredAt)continue;
    const t=totals.get(p.userId)||{predictionsScored:0,points:0};
    t.predictionsScored++;t.points+=Number(p.points)||0;totals.set(p.userId,t);
  }
  return totals;
}
function boardDifferences(){
  if(!predictionRead||!boardRead)return null;
  const totals=recordedTotals(predictions), docs=new Map(board.map(b=>[b.id,b]));
  let mismatches=0;
  for(const [id,t] of totals){
    const b=docs.get(id);
    if(!b||Number(b.predictionsScored)!==t.predictionsScored||Number(b.points)!==t.points)mismatches++;
  }
  let unmatched=0;
  for(const b of board)if(!totals.has(b.id)&&(Number(b.predictionsScored)||Number(b.points)))unmatched++;
  return {mismatches,unmatched};
}
function options(select,values,selected){
  select.replaceChildren();
  const opts=["__all",...values];
  for(const v of opts){const o=el("option","",v==="__all"?"All":v==="__missing"?"Not specified":v);o.value=v;select.append(o);}
  select.value=opts.includes(selected)?selected:"__all";
}
function filterValue(v){return typeof v==="string"&&v.trim()?v:"__missing";}
function scope(){
  return fixtures.filter(f=>(leagueChoice==="__all"||filterValue(f.league)===leagueChoice)&&(seasonChoice==="__all"||filterValue(f.season)===seasonChoice));
}
function matchesView(f,c){
  if(view==="due")return f.status==="upcoming"&&elapsed(f,c);
  if(view==="upcoming")return f.status==="upcoming"&&!elapsed(f,c);
  if(view==="finished")return f.status==="finished";
  if(view==="postponed")return f.status==="postponed";
  return needsReview(f);
}
function syncAudit(){
  const affected=fixtures.filter(needsReview), invalidFinished=fixtures.filter(f=>f.status==="finished"&&!actual(f)).length;
  const pending=predictionRead?affected.reduce((n,f)=>n+info(f).pending,0):0;
  const invalid=predictionRead?affected.reduce((n,f)=>n+info(f).invalid,0):0;
  const diff=boardDifferences();
  byId("auditSummary").textContent=predictionRead?
    affected.length+" finished fixtures need review · "+pending+" pending or mismatched predictions · "+invalid+" invalid prediction records.":
    "Prediction records could not be read. Scoring and leaderboard changes are disabled.";
  const details=[];
  if(invalidFinished)details.push(invalidFinished+" finished fixtures have missing or invalid scores.");
  if(diff)details.push(diff.mismatches===0?"Recorded points agree with leaderboard totals.":diff.mismatches+" leaderboard entries differ from recorded prediction totals.");
  else if(!boardRead)details.push("Leaderboard could not be checked.");
  if(diff?.unmatched)details.push(diff.unmatched+" nonzero leaderboard entries have no matching scored predictions; investigate these separately.");
  byId("auditDetails").textContent=details.join(" ");
  byId("rebuildBtn").disabled=!ready||!predictionRead||!boardRead||busy;
}
// Preview only: no timestamp is created until the administrator confirms.
function deadlineAudit(){
  const missing=[],invalid=[];
  let correct=0;
  for(const f of fixtures){
    const ms=faceoffMillis(f);
    if(ms===null)invalid.push(f);
    else if(deadlineMatches(f.faceoffAt,ms))correct++;
    else missing.push(f);
  }
  return {missing,invalid,correct};
}
function renderDeadlineAudit(){
  const audit=deadlineAudit();
  byId("deadlineSummary").textContent=audit.correct+" deadlines ready · "+audit.missing.length+" to add or correct · "+audit.invalid.length+" invalid dates/times (all leagues and seasons).";
  const parts=[];
  if(audit.invalid.length){
    const examples=audit.invalid.slice(0,3).map(f=>(f.homeTeam||"Home")+" vs "+(f.awayTeam||"Away")+" ("+(f.gameDate||"no date")+", "+(f.faceoffTime||"no time")+")");
    parts.push("Check these dates/times: "+examples.join("; ")+(audit.invalid.length>3?" …":""));
    if(audit.invalid.some(f=>f.status==="upcoming"))parts.push("Some upcoming fixtures need a valid deadline before secure prediction rules are enabled.");
  }else if(!audit.missing.length)parts.push("All fixture deadlines are ready. Keep the published Firebase face-off rules enabled.");
  else parts.push("Adds only the face-off timestamp; match scores, statuses, predictions and points remain unchanged.");
  byId("deadlineExamples").textContent=parts.join(" ");
  byId("saveDeadlinesBtn").disabled=!ready||busy||audit.missing.length===0;
}
function saveDeadlines(){
  if(!ready||busy||!isAdmin())return;
  const planned=deadlineAudit().missing;
  if(!planned.length)return;
  if(!confirm("Save UK face-off timestamps for "+planned.length+" fixtures? This only adds or corrects the deadline field. Existing scores, dates, statuses, predictions and points will not be changed."))return;
  perform(async(ownerEpoch,changed)=>{
    let written=0,skipped=0;
    for(let i=0;i<planned.length;i+=20){
      assertAdmin(ownerEpoch);
      const group=planned.slice(i,i+20);
      // Re-read each fixture in a transaction. If an administrator changed
      // its schedule after preview, do not stamp the old date/time.
      changed();
      const result=await runTransaction(db,async tx=>{
        assertAdmin(ownerEpoch);
        const refs=group.map(f=>doc(db,"fixtures",f.id));
        const snapshots=await Promise.all(refs.map(ref=>tx.get(ref)));
        assertAdmin(ownerEpoch);
        let saved=0,notChanged=0;
        for(let j=0;j<group.length;j++){
          const snap=snapshots[j],old=group[j];
          if(!snap.exists()){notChanged++;continue;}
          const current=snap.data();
          if(current.gameDate!==old.gameDate||current.faceoffTime!==old.faceoffTime){notChanged++;continue;}
          const ms=faceoffMillis(current);
          if(ms===null||deadlineMatches(current.faceoffAt,ms)){notChanged++;continue;}
          tx.update(refs[j],{faceoffAt:timestampForFixture(current)});
          saved++;
        }
        return {saved,notChanged};
      });
      written+=result.saved;skipped+=result.notChanged;
      if(ownerEpoch===epoch)note("Saved "+written+" face-off deadlines…");
    }
    return written+" face-off deadlines saved."+ (skipped?" "+skipped+" fixtures skipped because they were already correct or had changed; check the refreshed audit.":"")+" No match scores or predictions were changed.";
  });
}

function scoreInput(side,team,value){
  const n=el("input","admin-score");n.type="number";n.inputMode="numeric";n.min="0";n.step="1";n.placeholder="–";n.value=value==null?"":value;n.setAttribute("aria-label",side+" score for "+team);return n;
}
function makeRow(f){
  const row=el("div","admin-match"), main=el("div","admin-match-main");
  const meta=el("div","admin-match-meta"),time=el("time","",validTime(f.faceoffTime)?f.faceoffTime:"No time");
  if(validDate(f.gameDate)&&validTime(f.faceoffTime))time.dateTime=f.gameDate+"T"+f.faceoffTime;
  meta.append(time,el("span","",f.league||"League not set"));
  const home=el("div","admin-team home",f.homeTeam||"Home team"),away=el("div","admin-team away",f.awayTeam||"Away team");
  const scores=el("div","admin-scorebox"), action=el("div","admin-row-action"),secondary=el("div","admin-row-secondary");
  const canScore=f.status==="finished"||(f.status==="upcoming"&&elapsed(f));
  const stats=info(f), mayWrite=predictionRead&&boardRead;
  if(canScore){
    const saved=drafts.get(f.id);
    const h=scoreInput("Home",f.homeTeam,saved?saved.h:f.homeScore),a=scoreInput("Away",f.awayTeam,saved?saved.a:f.awayScore);
    const keep=()=>drafts.set(f.id,{h:h.value,a:a.value});
    h.addEventListener("input",keep);a.addEventListener("input",keep);
    scores.append(h,el("span","admin-vs","–"),a);
    const save=button(f.status==="finished"?"Update result":"Save result","primary-action",()=>saveResult(f,h.value,a.value));
    h.disabled=a.disabled=save.disabled=!mayWrite;
    action.append(save,el("span","row-caption",f.status==="finished"?"Published final score":"Confirm actual final score"));
    if(f.status==="finished"&&actual(f)&&(!predictionRead||stats.pending||stats.invalid)){
      const retry=button("Retry scoring","outline small",()=>retryScoring(f));
      retry.disabled=!mayWrite;
      secondary.append(retry);
    }
  }else{
    scores.append(el("span","admin-vs","vs"));
    action.append(el("span","row-caption",f.status==="postponed"?"Postponed":validDate(f.gameDate)&&validTime(f.faceoffTime)?"Not yet at face-off":"Check fixture date/time"));
  }
  main.append(meta,home,scores,away,action);row.append(main);
  const caption=predictionRead?(stats.total+" saved prediction"+(stats.total===1?"":"s")+
    (f.status==="finished"?" · "+stats.scored+" scored · "+(stats.pending+stats.invalid)+" need review":"")):"Prediction count unavailable";
  const summary=el("span","mini-status"+(f.status==="finished"&&(stats.pending||stats.invalid)?" warn":""),caption);
  secondary.prepend(summary);
  if(f.status==="upcoming"||f.status==="postponed"){
    const edit=button(expanded.has(f.id)?"Hide reschedule":"Reschedule","outline small",()=>{
      expanded.has(f.id)?expanded.delete(f.id):expanded.add(f.id);render();
    });
    edit.disabled=!predictionRead;
    secondary.append(edit);
    if(f.status==="upcoming"){
      const postpone=button("Postpone","outline small",()=>changeSchedule(f,null,null));
      postpone.disabled=!predictionRead;
      secondary.append(postpone);
    }
  }
  row.append(secondary);
  if(expanded.has(f.id)&&(f.status==="upcoming"||f.status==="postponed")){
    const fields=el("div","reschedule-fields"),dateLabel=el("label","","New date"),timeLabel=el("label","","UK face-off");
    const d=el("input"),t=el("input");d.type="date";t.type="time";
    const saved=rescheduleDrafts.get(f.id);
    d.value=saved?saved.date:validDate(f.gameDate)?f.gameDate:"";
    t.value=saved?saved.time:validTime(f.faceoffTime)?f.faceoffTime:"";
    const remember=()=>rescheduleDrafts.set(f.id,{date:d.value,time:t.value});
    d.addEventListener("input",remember);t.addEventListener("input",remember);
    dateLabel.append(d);timeLabel.append(t);
    const reschedule=button("Save new date","primary-action",()=>changeSchedule(f,d.value,t.value));
    d.disabled=t.disabled=reschedule.disabled=!predictionRead;
    fields.append(dateLabel,timeLabel,reschedule,el("p","reschedule-note","Saved predictions are retained. Update the source CSV too; do not reimport the original date."));
    row.append(fields);
  }
  return row;
}
function render(){
  if(!ready||!isAdmin())return;
  const relevant=scope(),c=clock();
  byId("statDue").textContent=String(relevant.filter(f=>f.status==="upcoming"&&elapsed(f,c)).length);
  byId("statUpcoming").textContent=String(relevant.filter(f=>f.status==="upcoming"&&!elapsed(f,c)).length);
  byId("statFinished").textContent=String(relevant.filter(f=>f.status==="finished").length);
  byId("statPending").textContent=predictionRead?String(relevant.filter(needsReview).length):"—";
  for(const b of document.querySelectorAll("[data-view]")){const selected=b.dataset.view===view;b.classList.toggle("selected",selected);b.setAttribute("aria-pressed",String(selected));}
  byId("admin-view-title").textContent=VIEWS[view][0];byId("viewHelp").textContent=VIEWS[view][1];
  const term=byId("teamSearch").value.trim().toLowerCase();
  const rows=relevant.filter(f=>matchesView(f,c)&&(!term||String(f.homeTeam||"").toLowerCase().includes(term)||String(f.awayTeam||"").toLowerCase().includes(term)))
   .sort((a,b)=>{const d=String(a.gameDate||"").localeCompare(String(b.gameDate||""));return (view==="upcoming"?d:-d)||String(a.faceoffTime||"").localeCompare(String(b.faceoffTime||""))||String(a.homeTeam||"").localeCompare(String(b.homeTeam||""));});
  const pages=Math.max(1,Math.ceil(rows.length/PAGE_SIZE));page=Math.min(page,pages-1);
  byId("fixtureCount").textContent=rows.length+(rows.length===1?" fixture":" fixtures");
  byId("pageControls").hidden=pages===1;byId("pageLabel").textContent="Page "+(page+1)+" of "+pages;
  byId("prevPage").disabled=page===0;byId("nextPage").disabled=page>=pages-1;
  list.replaceChildren();list.setAttribute("aria-busy","false");
  if(!rows.length)list.append(el("p","admin-empty",view==="review"&&!predictionRead?"Scoring review is unavailable until prediction records can be loaded.":"No fixtures match this view."));
  let last=null;
  for(const f of rows.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE)){
    const date=validDate(f.gameDate)?f.gameDate:"";
    if(last!==date){list.append(el("h3","admin-date",date?dateFormat.format(new Date(date+"T12:00:00Z")):"Date not specified"));last=date;}
    list.append(makeRow(f));
  }
  syncAudit();
  renderDeadlineAudit();
}
async function loadAdmin({keepNotice=false}={}){
  if(!isAdmin())return;
  const token=++loadToken,ownerEpoch=epoch;ready=false;
  dashboard.hidden=false;dashboard.inert=true;
  byId("reloadAdmin").disabled=true;
  list.replaceChildren(el("p","admin-empty","Loading fixtures and scoring checks…"));list.setAttribute("aria-busy","true");
  if(!keepNotice)note();
  const [f,p,b]=await Promise.allSettled(["fixtures","predictions","leaderboard"].map(c=>getDocs(collection(db,c))));
  if(token!==loadToken||ownerEpoch!==epoch||!isAdmin())return;
  dashboard.inert=false;byId("reloadAdmin").disabled=false;
  if(f.status==="rejected"){list.replaceChildren(el("p","admin-empty","Unable to load fixtures. Refresh to try again."));list.setAttribute("aria-busy","false");dashboard.inert=true;note("Fixtures could not be loaded.","error");return;}
  fixtures=listFrom(f.value);predictionRead=p.status==="fulfilled";boardRead=b.status==="fulfilled";
  predictions=predictionRead?listFrom(p.value):[];board=boardRead?listFrom(b.value):[];
  predsByGame=new Map();
  for(const record of predictions){if(!predsByGame.has(record.gameId))predsByGame.set(record.gameId,[]);predsByGame.get(record.gameId).push(record);}
  const leagues=[...new Set(["NIHL 2 South",...fixtures.map(f=>filterValue(f.league))])].sort();
  const seasons=[...new Set(["2026/27",...fixtures.map(f=>filterValue(f.season))])].sort().reverse();
  options(byId("leagueFilter"),leagues,leagueChoice);options(byId("seasonFilter"),seasons,seasonChoice);
  leagueChoice=byId("leagueFilter").value;seasonChoice=byId("seasonFilter").value;
  ready=true;
  if(!predictionRead||!boardRead)note("Some admin records could not be read. Result saving and leaderboard rebuilding are disabled until they can be checked.","error");
  render();
}

// Every write action is explicit, guarded by the signed-in existing admin,
// and stops if a different account signs in. The original Firestore rules
// remain the authority for access; this page is not a security boundary.
async function perform(work){
  if(busy||!ready||!isAdmin())return;
  const ownerEpoch=epoch;busy=true;dashboard.inert=true;byId("adminActions").inert=true;
  note("Working… please wait.");
  let changed=false;
  try{
    assertAdmin(ownerEpoch);
    const message=await work(ownerEpoch,()=>{changed=true;});
    if(ownerEpoch===epoch)note(message,"success");
  }catch(error){
    if(ownerEpoch===epoch)note((changed?"Some changes may already have been saved. Refresh and check the fixture before retrying. ":"No confirmed change. ")+(error.message||"Unable to complete operation."),"error");
    console.error("Admin operation failed",error);
  }finally{
    if(ownerEpoch===epoch){busy=false;byId("adminActions").inert=false;await loadAdmin({keepNotice:true});byId("adminNotice").scrollIntoView({block:"nearest"});}
  }
}
async function freshFixture(old,ownerEpoch){
  assertAdmin(ownerEpoch);
  const snap=await getDoc(doc(db,"fixtures",old.id));
  assertAdmin(ownerEpoch);
  if(!snap.exists())throw new Error("This fixture no longer exists.");
  const f={...snap.data(),id:snap.id};
  for(const key of ["status","gameDate","faceoffTime","homeScore","awayScore","homeTeam","awayTeam","league","season"]){
    if(f[key]!==old[key])throw new Error("The fixture changed in Firebase. Refresh before editing.");
  }
  return f;
}
async function matchingPredictions(f,ownerEpoch){
  assertAdmin(ownerEpoch);
  const snap=await getDocs(query(collection(db,"predictions"),where("gameId","==",f.id)));
  assertAdmin(ownerEpoch);
  return listFrom(snap);
}
async function writeChunks(items,ownerEpoch,markChanged,makeWrite){
  for(let i=0;i<items.length;i+=350){
    assertAdmin(ownerEpoch);
    const batch=writeBatch(db);
    for(const item of items.slice(i,i+350))makeWrite(batch,item);
    markChanged();await batch.commit();
  }
}
async function awardPoints(f,rows,ownerEpoch,markChanged){
  const result=actual(f);
  if(!result)throw new Error("The final score is missing or invalid.");
  const valid=rows.filter(p=>canonical(p,f)&&actual(p));
  await writeChunks(valid,ownerEpoch,markChanged,(batch,p)=>{
    const pred=actual(p);
    batch.update(doc(db,"predictions",p.id),{points:calculatePoints(pred.h,pred.a,result.h,result.a),scoredAt:serverTimestamp()});
  });
  return {scored:valid.length,skipped:rows.length-valid.length};
}
async function rebuild(ownerEpoch,markChanged){
  assertAdmin(ownerEpoch);
  const snap=await getDocs(collection(db,"predictions"));
  const totals=recordedTotals(listFrom(snap));assertAdmin(ownerEpoch);
  await writeChunks([...totals],ownerEpoch,markChanged,(batch,[id,t])=>{
    batch.set(doc(db,"leaderboard",id),{...t,updatedAt:serverTimestamp()},{merge:true});
  });
  return totals.size;
}
function saveResult(f,home,away){
  if(busy||!ready||!isAdmin()||!predictionRead||!boardRead)return;
  const h=score(home),a=score(away);
  if(h===null||a===null){note("Enter both final scores as whole numbers, 0 or above.","error");return;}
  if(!(f.status==="finished"||(f.status==="upcoming"&&elapsed(f)))){note("A final result can only be saved after face-off.","error");return;}
  if(!confirm((f.status==="finished"?"Correct":"Publish")+" the confirmed final score?\n"+f.homeTeam+" "+h+"–"+a+" "+f.awayTeam+"\nMatching prediction points and overall standings will be recalculated."))return;
  perform(async(ownerEpoch,changed)=>{
    const current=await freshFixture(f,ownerEpoch);
    if(!(current.status==="finished"||(current.status==="upcoming"&&elapsed(current))))throw new Error("The game cannot be scored yet.");
    await matchingPredictions(current,ownerEpoch);
    // Retain original write ordering so rules that require a finished fixture
    // before awarding points can still work.
    assertAdmin(ownerEpoch);changed();
    await updateDoc(doc(db,"fixtures",current.id),{homeScore:h,awayScore:a,status:"finished",resultUpdatedAt:serverTimestamp()});
    const rows=await matchingPredictions(current,ownerEpoch);
    const result=await awardPoints({...current,homeScore:h,awayScore:a,status:"finished"},rows,ownerEpoch,changed);
    await rebuild(ownerEpoch,changed);drafts.delete(f.id);
    return "Result saved: "+current.homeTeam+" "+h+"–"+a+" "+current.awayTeam+". "+result.scored+" predictions scored; leaderboard updated."+(result.skipped?" "+result.skipped+" invalid prediction records need review.":"");
  });
}
function retryScoring(f){
  if(busy||!ready||!isAdmin()||!predictionRead||!boardRead||f.status!=="finished"||!actual(f))return;
  const final=actual(f);
  if(!confirm("Recalculate prediction points for the existing final score?\n"+f.homeTeam+" "+final.h+"–"+final.a+" "+f.awayTeam+"\nThe stored result will not be changed."))return;
  perform(async(ownerEpoch,changed)=>{
    const current=await freshFixture(f,ownerEpoch);
    const rows=await matchingPredictions(current,ownerEpoch);
    const result=await awardPoints(current,rows,ownerEpoch,changed);
    await rebuild(ownerEpoch,changed);
    return "Scoring checked: "+result.scored+" predictions recalculated; leaderboard updated."+(result.skipped?" "+result.skipped+" invalid prediction records need review.":"");
  });
}
function changeSchedule(f,date,time){
  if(busy||!ready||!isAdmin()||!predictionRead||!["upcoming","postponed"].includes(f.status))return;
  const postponing=date===null;
  if(!postponing&&(!future({gameDate:date,faceoffTime:time})||faceoffMillis({gameDate:date,faceoffTime:time})===null)){note("Choose a valid future date and UK face-off time.","error");return;}
  if(!confirm(postponing?"Mark "+f.homeTeam+" vs "+f.awayTeam+" as postponed? Existing predictions will be retained.":"Reschedule "+f.homeTeam+" vs "+f.awayTeam+" to "+date+" at "+time+" UK time? Predictions will reopen; existing predictions will be kept."))return;
  perform(async(ownerEpoch,changed)=>{
    const current=await freshFixture(f,ownerEpoch);
    const rows=await matchingPredictions(current,ownerEpoch);
    if(actual(current)||rows.some(p=>p.scoredAt||p.points!==undefined))throw new Error("This fixture already has a saved score or scored predictions. It requires manual review before changing its schedule.");
    if(!postponing){
      const latest=listFrom(await getDocs(collection(db,"fixtures")));assertAdmin(ownerEpoch);
      if(!future({gameDate:date,faceoffTime:time}))throw new Error("The new time has passed.");
      if(latest.some(x=>x.id!==current.id&&x.gameDate===date&&x.league===current.league&&x.season===current.season&&x.homeTeam===current.homeTeam&&x.awayTeam===current.awayTeam))throw new Error("A matching fixture already exists on the new date.");
    }
    assertAdmin(ownerEpoch);changed();
    await updateDoc(doc(db,"fixtures",current.id),postponing?{status:"postponed"}:{gameDate:date,faceoffTime:time,status:"upcoming",faceoffAt:timestampForFixture({gameDate:date,faceoffTime:time})});
    expanded.delete(f.id);rescheduleDrafts.delete(f.id);drafts.delete(f.id);
    return postponing?"Fixture postponed. Existing predictions retained.":"Fixture rescheduled. Existing predictions retained. Update the source CSV; do not reimport the old date.";
  });
}

byId("saveDeadlinesBtn").addEventListener("click",saveDeadlines);
byId("rebuildBtn").addEventListener("click",()=>{
  if(!predictionRead||!boardRead||!isAdmin()||busy||!ready)return;
  if(!confirm("Rebuild overall leaderboard totals from all recorded scored predictions? This does not change match results or award missing prediction points."))return;
  perform(async(ownerEpoch,changed)=>"Leaderboard rebuilt from recorded points for "+await rebuild(ownerEpoch,changed)+" players. Review pending scoring separately.");
});
byId("reloadAdmin").addEventListener("click",()=>{if(!busy)loadAdmin();});
byId("adminSignIn").addEventListener("click",()=>byId("signInBtn").click());
byId("leagueFilter").addEventListener("change",()=>{leagueChoice=byId("leagueFilter").value;page=0;render();});
byId("seasonFilter").addEventListener("change",()=>{seasonChoice=byId("seasonFilter").value;page=0;render();});
byId("teamSearch").addEventListener("input",()=>{page=0;render();});
for(const b of document.querySelectorAll("[data-view]"))b.addEventListener("click",()=>{view=b.dataset.view;page=0;render();});
byId("prevPage").addEventListener("click",()=>{page=Math.max(0,page-1);render();});
byId("nextPage").addEventListener("click",()=>{page++;render();});
onAuthStateChanged(auth,user=>{
  epoch++;loadToken++;account=user;ready=false;busy=false;
  fixtures=[];predictions=[];board=[];predsByGame.clear();drafts.clear();rescheduleDrafts.clear();expanded.clear();
  predictionRead=boardRead=false;
  list.replaceChildren();dashboard.hidden=true;byId("adminActions").hidden=true;byId("adminActions").inert=false;
  note();
  byId("adminSignIn").hidden=!!user;
  byId("adminStatus").className="";
  if(!user){byId("adminStatus").textContent="Sign in with your admin account to manage fixtures.";return;}
  if(!isAdmin()){byId("adminStatus").textContent="Access denied. This page is for the administrator.";return;}
  byId("adminStatus").textContent="Admin access granted";byId("adminStatus").className="granted";
  byId("adminActions").hidden=false;loadAdmin();
});

// Shared sign-in dialog behavior.
const modal=byId("signInModal");let lastFocused=null;
byId("signInBtn").addEventListener("click",()=>{lastFocused=document.activeElement;requestAnimationFrame(()=>byId("email").focus());});
function closeDialog(){modal.classList.remove("show");lastFocused?.focus();}
modal.addEventListener("click",e=>{if(e.target===modal)closeDialog();});
byId("closeModal").addEventListener("click",closeDialog);
document.addEventListener("keydown",e=>{
  if(e.key==="Escape"&&modal.classList.contains("show"))closeDialog();
  if(e.key==="Tab"&&modal.classList.contains("show")){
    const nodes=[...modal.querySelectorAll("button,input")];
    if(e.shiftKey&&document.activeElement===nodes[0]){e.preventDefault();nodes.at(-1).focus();}
    else if(!e.shiftKey&&document.activeElement===nodes.at(-1)){e.preventDefault();nodes[0].focus();}
  }
});
