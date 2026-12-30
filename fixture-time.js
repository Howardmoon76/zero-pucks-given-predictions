// Canonical UK face-off instants. Save these as trusted admin-written Firestore
// timestamps so security rules can compare directly against request.time.
import { Timestamp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js";

const ukFormatter=new Intl.DateTimeFormat("en-GB",{
  timeZone:"Europe/London",year:"numeric",month:"2-digit",day:"2-digit",
  hour:"2-digit",minute:"2-digit",hourCycle:"h23"
});
function ukParts(ms){
  const p=Object.fromEntries(ukFormatter.formatToParts(new Date(ms)).map(x=>[x.type,x.value]));
  return p.year+"-"+p.month+"-"+p.day+" "+p.hour+":"+p.minute;
}
export function faceoffMillis(fixture){
  const date=fixture?.gameDate,time=fixture?.faceoffTime;
  // This app uses modern UK fixture dates (GMT or BST).
  if(typeof date!=="string"||!/^20\d\d-\d\d-\d\d$/.test(date)||
     typeof time!=="string"||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))return null;
  const day=new Date(date+"T12:00:00Z");
  if(Number.isNaN(day.getTime())||day.toISOString().slice(0,10)!==date)return null;
  const naive=Date.parse(date+"T"+time+":00Z");
  // For a current UK date the offset is either +00:00 or +01:00.
  // Round-trip through Europe/London to select the actual instant. Reject
  // nonexistent spring-forward times and ambiguous fall-back times rather
  // than guessing an import deadline.
  const possible=[naive,naive-60*60*1000].filter(ms=>ukParts(ms)===date+" "+time);
  return possible.length===1?possible[0]:null;
}
export function timestampForFixture(fixture){
  const ms=faceoffMillis(fixture);
  if(ms===null)throw new Error("The fixture date or UK face-off time is invalid or ambiguous.");
  return Timestamp.fromMillis(ms);
}
export function deadlineMatches(value,ms){
  return ms!==null&&value instanceof Timestamp&&value.toMillis()===ms;
}
