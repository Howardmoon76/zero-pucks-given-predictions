// The same existing administrator as Match Admin.
const ADMIN_UID = 'YkMetQ2LlcNjrB6x927AQ5EWnis1';
import "./script.js";
import { faceoffMillis, timestampForFixture } from "./fixture-time.js";
import { getApp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js";
import { getFirestore, collection, getDocs, doc, runTransaction } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js";

const app=getApp(),auth=getAuth(app),db=getFirestore(app);
const byId=id=>document.getElementById(id);
const fileInput=byId("csvFile"),dashboard=byId("importDashboard"),preview=byId("importPreview");
const REQUIRED=["gameDate","faceoffTime","homeTeam","awayTeam","league","season","status"];
const PAGE_SIZE=25;
const MAX_ROWS=1500;
const clockFmt=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/London",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const dayFmt=new Intl.DateTimeFormat("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});
const labels={new:"Ready",review:"Review required",skip:"Skipped",invalid:"Not imported"};
let account=null,epoch=0,busy=false,source=[],plan=[],selected=new Set(),page=0;
function el(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=String(text);return n;}
function authorised(){return account?.uid===ADMIN_UID&&auth.currentUser?.uid===ADMIN_UID;}
function assertAdmin(ownerEpoch){if(!authorised()||epoch!==ownerEpoch)throw new Error("Admin session changed. Sign in again.");}
function notice(text="",type=""){const n=byId("importStatus");n.textContent=text;n.className="admin-notice"+(type?" "+type:"");n.hidden=!text;}
function clock(){const p=Object.fromEntries(clockFmt.formatToParts(new Date()).map(x=>[x.type,x.value]));return {date:p.year+"-"+p.month+"-"+p.day,time:p.hour+":"+p.minute};}
function validDate(s){if(typeof s!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(s))return false;const d=new Date(s+"T12:00:00Z");return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===s;}
function validTime(s){return typeof s==="string"&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);}
function future(f,c=clock()){return f.gameDate>c.date||(f.gameDate===c.date&&f.faceoffTime>c.time);}
function clean(s){return String(s??"").trim();}
function norm(s){return clean(s).normalize("NFKC").replace(/\s+/g," ").toLowerCase();}
function slugify(text){return norm(text).replace(/&/g,"and").replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"");}
// Keep the previous importer's fixture IDs, including the original date in
// the ID. A postponed/rescheduled fixture may still have that original ID.
function fixtureId(f){return f.gameDate+"-"+slugify(f.homeTeam)+"-"+slugify(f.awayTeam);}
function key(...parts){return JSON.stringify(parts.map(norm));}
const exactKey=f=>key(f.gameDate,f.homeTeam,f.awayTeam);
const pairKey=f=>key(f.homeTeam,f.awayTeam);
const fullKey=f=>key(f.gameDate,f.homeTeam,f.awayTeam,f.league,f.season);
function sameCompetition(a,b){return (!norm(a.league)||!norm(b.league)||norm(a.league)===norm(b.league))&&(!norm(a.season)||!norm(b.season)||norm(a.season)===norm(b.season));}
function pushMap(map,key,value){if(!map.has(key))map.set(key,[]);map.get(key).push(value);}

// RFC-style quoted fields, doubled quotes, BOM, LF/CRLF and blank lines.
// Retain the physical starting line number for diagnosis.
function parseCSV(input){
  const text=input.replace(/^\uFEFF/,"");
  const rows=[];let fields=[],value="",line=1,start=1,quoted=false,closed=false;
  const finishField=()=>{fields.push(value.trim());value="";closed=false;};
  const finishRow=()=>{finishField();if(fields.some(Boolean))rows.push({line:start,fields});fields=[];};
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){
      if(c==='"'&&text[i+1]==='"'){value+='"';i++;}
      else if(c==='"'){quoted=false;closed=true;}
      else if(c==="\r"||c==="\n"){if(c==="\r"&&text[i+1]==="\n")i++;value+="\n";line++;}
      else value+=c;
      continue;
    }
    if(c==="\r"||c==="\n"){
      if(c==="\r"&&text[i+1]==="\n")i++;
      finishRow();line++;start=line;
    }else if(c===","){finishField();}
    else if(c==='"'){
      if(closed||value.trim())throw new Error("Unexpected quote on CSV line "+line+".");
      value="";quoted=true;
    }else if(closed){
      if(c!==" "&&c!=="\t")throw new Error("Unexpected text after a quoted field on CSV line "+line+".");
    }else value+=c;
  }
  if(quoted)throw new Error("A quoted CSV field was not closed (starting around line "+start+").");
  if(fields.length||value||closed)finishRow();
  if(rows.length<2)throw new Error("The CSV must contain a header and at least one fixture.");
  if(rows.length-1>MAX_ROWS)throw new Error("This file exceeds "+MAX_ROWS+" fixture rows. Split it into smaller CSV files.");
  const headers=rows.shift().fields;
  if(new Set(headers).size!==headers.length)throw new Error("The CSV contains duplicate column names.");
  for(const name of REQUIRED)if(!headers.includes(name))throw new Error("Missing required column: "+name);
  return rows.map(({line,fields},index)=>{
    const data={};
    for(const name of REQUIRED)data[name]=clean(fields[headers.indexOf(name)]);
    return {key:index,line,data,columnError:fields.length!==headers.length};
  });
}
function validate(row){
  const d=row.data;
  if(row.columnError)return "Number of fields does not match the CSV header.";
  if(REQUIRED.some(k=>!d[k]))return "One or more required fields are empty.";
  if(!validDate(d.gameDate))return "Use a valid YYYY-MM-DD date.";
  if(!validTime(d.faceoffTime))return "Use a HH:MM UK face-off time (24-hour clock).";
  if(faceoffMillis(d)===null)return "The UK date/time is ambiguous or invalid (check daylight-saving changes).";
  if(d.status!=="upcoming")return 'Only status "upcoming" is accepted; use Match Admin for other statuses.';
  if(!/^\d{4}\/\d{2}$/.test(d.season)||String((Number(d.season.slice(0,4))+1)%100).padStart(2,"0")!==d.season.slice(-2))return "Use a valid season such as 2026/27.";
  if(norm(d.homeTeam)===norm(d.awayTeam))return "Home and away teams cannot be the same.";
  if(!slugify(d.homeTeam)||!slugify(d.awayTeam))return "Team names cannot form a safe fixture ID.";
  if(Object.values(d).some(s=>s.length>200||/[\r\n\u0000-\u001f]/.test(s)))return "A field is too long or contains an unsupported line break/control character.";
  if(new TextEncoder().encode(fixtureId(d)).length>1400)return "Fixture ID is too long.";
  return "";
}
function classify(rows,existing,c=clock()){
  const byExact=new Map(),byPair=new Map(),byIdMap=new Map(),fileGroups=new Map(),idGroups=new Map();
  for(const f of existing){pushMap(byExact,exactKey(f),f);pushMap(byPair,pairKey(f),f);byIdMap.set(f.id,f);}
  const errors=new Map();
  for(const row of rows){
    const err=validate(row);
    if(err)errors.set(row.key,err);
    else{pushMap(fileGroups,fullKey(row.data),row);pushMap(idGroups,fixtureId(row.data),row);}
  }
  function entry(row,state,reason,detail=[],signature=""){return {...row,id:fixtureId(row.data),state,reason,detail,signature};}
  return rows.map(row=>{
    const d=row.data;
    const err=errors.get(row.key);if(err)return entry(row,"invalid",err);
    const group=fileGroups.get(fullKey(d));
    if(new Set(group.map(x=>x.data.faceoffTime)).size>1)return entry(row,"invalid","Conflicting face-off times for the same fixture in this CSV.");
    if(new Set(idGroups.get(fixtureId(d)).map(x=>fullKey(x.data))).size>1)return entry(row,"invalid","Different CSV fixtures would use the same document ID.");
    if(group[0].key!==row.key)return entry(row,"skip","Repeated fixture within this CSV (first row "+group[0].line+").");
    const matches=byExact.get(exactKey(d))||[];
    if(matches.length){
      const statuses=[...new Set(matches.map(f=>f.status||"unknown"))].join(", ");
      return entry(row,"skip","Already present in Firebase ("+statuses+")."+(matches.some(f=>f.faceoffTime!==d.faceoffTime)?" Different time: use Match Admin.":" Existing record retained."));
    }
    const occupied=byIdMap.get(fixtureId(d));
    if(occupied)return entry(row,"skip","Original fixture ID is already in use. Existing game/date retained.",[clean(occupied.gameDate)+" · "+clean(occupied.homeTeam)+" vs "+clean(occupied.awayTeam)]);
    if(!future(d,c))return entry(row,"invalid","The listed face-off is in the past. Only future fixtures can be added here.");
    const similar=(byPair.get(pairKey(d))||[]).filter(f=>sameCompetition(f,d)).sort((a,b)=>String(a.gameDate).localeCompare(String(b.gameDate))||a.id.localeCompare(b.id));
    if(similar.length){
      const details=similar.slice(0,5).map(f=>(f.gameDate||"Date unknown")+" · "+(f.status||"unknown"));
      if(similar.length>5)details.push("+"+(similar.length-5)+" more");
      const signature=JSON.stringify(similar.map(f=>[f.id,f.gameDate,f.faceoffTime,f.status]));
      return entry(row,"review","Same home and away teams already meet on another date. Select only if this is a genuinely separate match, not a reschedule.",details,signature);
    }
    return entry(row,"new","New fixture — ready to create.");
  });
}
function existingFrom(snapshot){return snapshot.docs.map(s=>({...s.data(),id:s.id}));}
function syncButtons(){
  fileInput.disabled=busy||!authorised();byId("previewBtn").disabled=busy||!authorised()||!fileInput.files[0];
  const count=selected.size;
  byId("importBtn").disabled=busy||!authorised()||count===0;
  byId("selectedCount").textContent=count+(count===1?" fixture selected":" fixtures selected");
  const reviewed=plan.filter(p=>p.state==="review"&&selected.has(p.key)).length;
  byId("selectionHelp").textContent=reviewed?reviewed+" selected fixture"+(reviewed===1?" was":"s were")+" flagged for review. Only import if each is a confirmed separate match.":"Review flagged fixtures individually before selecting them.";
}
function clearPreview(){
  source=[];plan=[];selected.clear();page=0;preview.hidden=true;byId("importRows").replaceChildren();syncButtons();
}
function renderRow(entry){
  const d=entry.data,row=el("div","import-row"),checkCell=el("div","check-cell");
  if(["new","review"].includes(entry.state)){
    const check=el("input","row-check");check.type="checkbox";check.checked=selected.has(entry.key);check.disabled=busy;
    check.setAttribute("aria-label","Select CSV row "+entry.line+": "+d.homeTeam+" vs "+d.awayTeam);
    check.addEventListener("change",()=>{if(busy)return;if(check.checked)selected.add(entry.key);else selected.delete(entry.key);syncButtons();});checkCell.append(check);
  }else checkCell.append(el("small","","—"));
  const date=el("div","import-date"),teams=el("div","import-teams"),state=el("div","import-state");
  date.append(el("strong","",validDate(d.gameDate)?dayFmt.format(new Date(d.gameDate+"T12:00:00Z")):d.gameDate||"No date"),el("small","",(d.faceoffTime||"No time")+" · Row "+entry.line));
  teams.append(el("strong","",(d.homeTeam||"(Missing home team)")+" vs "+(d.awayTeam||"(Missing away team)")),el("small","",d.league+" · "+d.season));
  state.append(el("span","row-state "+entry.state,labels[entry.state]),el("small","",entry.reason));
  if(entry.detail.length)state.append(el("small","",entry.detail.join(" | ")));
  row.append(checkCell,date,teams,state);return row;
}
function render(){
  const counts={new:0,review:0,skip:0,invalid:0};
  for(const entry of plan)counts[entry.state]++;
  byId("statNew").textContent=String(counts.new);byId("statReview").textContent=String(counts.review);
  byId("statSkipped").textContent=String(counts.skip);byId("statInvalid").textContent=String(counts.invalid);
  const filter=byId("previewFilter").value||"all",rows=plan.filter(p=>filter==="all"||p.state===filter);
  const pages=Math.max(1,Math.ceil(rows.length/PAGE_SIZE));page=Math.min(page,pages-1);
  byId("previewCount").textContent=rows.length+" of "+plan.length+" CSV rows";
  byId("pageControls").hidden=pages===1;byId("pageLabel").textContent="Page "+(page+1)+" of "+pages;
  byId("prevPage").disabled=page===0;byId("nextPage").disabled=page>=pages-1;
  const list=byId("importRows");list.replaceChildren();
  if(!rows.length)list.append(el("p","admin-empty","No rows match this view."));
  else for(const entry of rows.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE))list.append(renderRow(entry));
  syncButtons();
}
function showPlan(newPlan,{autoSelect=true}={}){
  plan=newPlan;selected=new Set(autoSelect?plan.filter(p=>p.state==="new").map(p=>p.key):[]);
  page=0;byId("previewFilter").value="all";preview.hidden=false;render();
}
function setBusy(value){busy=value;dashboard.inert=value;syncButtons();}
async function previewFile(){
  if(!authorised()||busy||!fileInput.files[0])return;
  const ownerEpoch=epoch,file=fileInput.files[0];clearPreview();setBusy(true);
  notice("Checking your CSV against Firebase…");
  try{
    if(file.size>2*1024*1024)throw new Error("Maximum CSV file size is 2 MB. Split the file into smaller parts.");
    const rows=parseCSV(await file.text());assertAdmin(ownerEpoch);
    const existing=existingFrom(await getDocs(collection(db,"fixtures")));assertAdmin(ownerEpoch);
    source=rows;showPlan(classify(rows,existing));
    notice("Preview ready. No fixtures have been written. Check the selection before importing.","success");
  }catch(error){if(epoch===ownerEpoch){clearPreview();notice(error.message||"Unable to preview CSV.","error");}}
  finally{if(epoch===ownerEpoch){setBusy(false);if(!preview.hidden)render();}}
}
async function commitSelected(){
  if(busy||!authorised()||!selected.size)return;
  const ownerEpoch=epoch,chosen=plan.filter(p=>selected.has(p.key)&&["new","review"].includes(p.state));
  const nReview=chosen.filter(p=>p.state==="review").length;
  if(!chosen.length||!confirm("Create "+chosen.length+" new fixture"+(chosen.length===1?"":"s")+"? Existing fixtures will not be overwritten."+(nReview?"\n"+nReview+" selected fixture(s) have another match between these teams. Confirm they are separate games.":"")))return;
  setBusy(true);notice("Rechecking the selection before importing…");
  let committed=0,skippedAtCommit=0,attempted=false;
  try{
    // Do a fresh comparison so an edited/deleted/created fixture after preview
    // can't silently change which records the administrator has approved.
    const existing=existingFrom(await getDocs(collection(db,"fixtures")));assertAdmin(ownerEpoch);
    const newPlan=classify(source,existing),lookup=new Map(newPlan.map(x=>[x.key,x]));
    if(chosen.some(p=>{const n=lookup.get(p.key);return !n||n.state!==p.state||n.signature!==p.signature||n.id!==p.id;})){
      showPlan(newPlan,{autoSelect:false});
      notice("Fixtures changed since the preview. Nothing was imported. Review the refreshed list and select the fixtures again.","error");
      return;
    }
    // Each transaction reads all target document IDs before it writes. If an
    // ID appeared since the preview, leave it untouched. Chunked transactions
    // provide a second guard against overwriting a concurrent creation.
    for(let i=0;i<chosen.length;i+=20){
      assertAdmin(ownerEpoch);const group=chosen.slice(i,i+20);attempted=true;
      const result=await runTransaction(db,async tx=>{
        assertAdmin(ownerEpoch);
        const refs=group.map(p=>doc(db,"fixtures",p.id));
        const snaps=await Promise.all(refs.map(ref=>tx.get(ref)));
        assertAdmin(ownerEpoch);
        let created=0,skipped=0;
        for(let j=0;j<group.length;j++){
          const p=group[j];
          if(snaps[j].exists()||!future(p.data)){skipped++;continue;}
          tx.set(refs[j],{...p.data,faceoffAt:timestampForFixture(p.data)});created++;
        }
        return {created,skipped};
      });
      committed+=result.created;skippedAtCommit+=result.skipped;
      if(epoch===ownerEpoch)notice("Imported "+committed+" of "+chosen.length+" selected fixtures…");
    }
    assertAdmin(ownerEpoch);
    const updated=existingFrom(await getDocs(collection(db,"fixtures")));assertAdmin(ownerEpoch);
    showPlan(classify(source,updated),{autoSelect:false});
    notice(committed+" new fixture"+(committed===1?"":"s")+" imported successfully."+(skippedAtCommit?" "+skippedAtCommit+" skipped because they now exist or their face-off has passed.":"")+" Existing fixtures were not overwritten.","success");
  }catch(error){
    if(epoch===ownerEpoch){
      // A connection failure can leave completed transaction chunks committed.
      // Do not automatically retry; a new preview lets the admin see what exists.
      clearPreview();
      notice((attempted?"Import stopped. "+committed+" creations were confirmed; some other changes may have committed. Preview the CSV again before retrying. ":"No import was started. ")+(error.message||"Unable to import fixtures."),"error");
    }
    console.error("Fixture import failed",error);
  }finally{if(epoch===ownerEpoch){setBusy(false);if(!preview.hidden)render();}}
}
byId("previewBtn").addEventListener("click",previewFile);
byId("importBtn").addEventListener("click",commitSelected);
fileInput.addEventListener("change",()=>{clearPreview();notice();syncButtons();});
byId("previewFilter").addEventListener("change",()=>{page=0;render();});
byId("selectReady").addEventListener("click",()=>{for(const p of plan)if(p.state==="new")selected.add(p.key);render();});
byId("clearSelected").addEventListener("click",()=>{selected.clear();render();});
byId("prevPage").addEventListener("click",()=>{page=Math.max(0,page-1);render();});
byId("nextPage").addEventListener("click",()=>{page++;render();});
byId("adminSignIn").addEventListener("click",()=>byId("signInBtn").click());
onAuthStateChanged(auth,user=>{
  epoch++;account=user;busy=false;dashboard.inert=false;fileInput.value="";clearPreview();notice();
  byId("adminSignIn").hidden=!!user;byId("adminStatus").className="";
  dashboard.hidden=!authorised();
  if(!user)byId("adminStatus").textContent="Sign in with your admin account to import fixtures.";
  else if(!authorised())byId("adminStatus").textContent="Access denied. This page is for the administrator.";
  else{byId("adminStatus").className="granted";byId("adminStatus").textContent="Admin access granted";}
  syncButtons();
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
