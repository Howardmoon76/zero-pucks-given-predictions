import "./script.js";

const byId=id=>document.getElementById(id);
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
