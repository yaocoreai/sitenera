import type { CmsPageContext } from "./cms-client.ts";
import type { CmsConsentClient } from "./consent-mode.ts";

/** Opaque iframe document. Scripts run without same-origin access to the parent page. */
export function sandboxSnippetSrcdoc(code: string, boot: Readonly<{ page: CmsPageContext; consent: CmsConsentClient }>) {
  const payload = JSON.stringify({ page: boot.page, consent: boot.consent }).replaceAll("<", "\\u003c");
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><script>(function(){
var boot=${payload};
var listeners=Object.create(null);
var seen=Object.create(null);
var history=[];
function validEventId(value){
  return typeof value==="string"&&/^[A-Za-z0-9-]{8,80}$/.test(value)?value:"";
}
function newId(){
  var generated="";
  try{ if(typeof crypto!=="undefined"&&typeof crypto.randomUUID==="function") generated=crypto.randomUUID(); }catch(error){}
  if(!validEventId(generated)) generated=String(Date.now())+"-"+Math.random().toString(16).slice(2);
  return validEventId(generated)||String(Date.now());
}
function deliver(name,id,data,time,campaign){
  var key=String(id||"");
  if(!key||seen[key]) return false;
  seen[key]=true;
  var stamp=Number(time);
  var source=campaign&&typeof campaign==="object"?campaign:{};
  var event=Object.freeze({
    name:String(name||""),
    id:key,
    time:isFinite(stamp)&&stamp>0?stamp:Date.now(),
    context:Object.freeze({page:Object.freeze(boot.page||{}),campaign:Object.freeze({source:String(source.source||""),medium:String(source.medium||""),campaign:String(source.campaign||"")})}),
    data:Object.freeze(data&&typeof data==="object"&&!Array.isArray(data)?Object.assign({},data):{})
  });
  history.push(event);
  var list=(listeners[event.name]||[]).slice();
  for(var i=0;i<list.length;i++){try{list[i](event);}catch(error){}}
  return true;
}
window.cms=Object.freeze({
  context:Object.freeze(boot.page||{}),
  consent:Object.freeze(boot.consent||{}),
  subscribe:function(name,handler){
    var key=String(name||"");
    if(typeof handler!=="function") return function(){};
    if(!listeners[key]) listeners[key]=[];
    listeners[key].push(handler);
    var pending=history.slice();
    for(var i=0;i<pending.length;i++){
      if(pending[i].name===key){try{handler(pending[i]);}catch(error){}}
    }
    return function(){
      var list=listeners[key]||[];
      var index=list.indexOf(handler);
      if(index<0) return;
      var next=list.slice();
      next.splice(index,1);
      listeners[key]=next;
    };
  },
  event:function(name,data){
    var id=newId();
    var payload=data&&typeof data==="object"&&!Array.isArray(data)?Object.assign({},data):{};
    if(deliver(name,id,payload)){
      try{parent.postMessage({source:"cms-sandbox",type:"event",name:String(name||""),id:id,data:payload},"*");}catch(error){}
    }
    return id;
  }
});
window.addEventListener("message",function(event){
  if(event.source!==parent) return;
  var data=event.data;
  if(!data||data.source!=="cms-host"||data.type!=="event") return;
  deliver(data.name,data.id,data.data,data.time,data.campaign);
});
})();</script>${code}<script>try{parent.postMessage({source:"cms-sandbox",type:"ready"},"*");}catch(error){}</script></body></html>`;
}
