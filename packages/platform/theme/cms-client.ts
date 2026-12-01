import { errorText, inlineErrorLog, log } from "@platform/log/index.ts";
import { cmsConsentClient, consentModeState, consentResolvedEvent, type CmsConsentClient } from "./consent-mode.ts";
import { consentChoiceCookieName, consentPurposes, parseConsentCookie } from "./consent-cookie.ts";
import { createCmsDevice, type CmsDevice, type CmsDeviceOptions } from "./device.client.ts";
import { cmsBrowserRequest, createCmsIdentity, type CmsIdentity } from "./identity.client.ts";

const subscriberLog = { module: "theme", feature: "cms-subscribe" } as const;

export type { CmsConsentClient } from "./consent-mode.ts";

export type CmsPageContext = Readonly<{
  url: string;
  path: string;
  title: string;
  locale: string;
  entryId: string;
  moduleKey: string;
}>;

export type CmsCampaignContext = Readonly<{
  source: string;
  medium: string;
  campaign: string;
}>;

export type CmsEventContext = Readonly<{
  page: CmsPageContext;
  campaign: CmsCampaignContext;
}>;

export type CmsEventEnvelope = Readonly<{
  name: string;
  id: string;
  time: number;
  context: CmsEventContext;
  data: Readonly<Record<string, unknown>> | readonly unknown[];
}>;

export type CmsSubscribeHandler = (event: CmsEventEnvelope) => void;

export type CmsClient = Readonly<{
  context: CmsPageContext;
  consent: CmsConsentClient;
  pageViewId: string;
  event: (name: string, data?: Readonly<Record<string, unknown>>, id?: string) => string;
  subscribe: (name: string, handler: CmsSubscribeHandler) => () => void;
  identity: CmsIdentity;
  device: CmsDevice;
}>;

declare global {
  interface Window {
    cms?: CmsClient;
  }
}

const historyLimit = 50;

function copyEventData(data: Readonly<Record<string, unknown>> | readonly unknown[] | undefined) {
  if (!data || typeof data !== "object") return {};
  if (Array.isArray(data)) return data.slice();
  return { ...data };
}

export function cmsPageContext(input: Readonly<{
  url?: string;
  path?: string;
  title?: string;
  locale?: string;
  entryId?: string;
  moduleKey?: string;
}>): CmsPageContext {
  return {
    url: String(input.url ?? ""),
    path: String(input.path ?? ""),
    title: String(input.title ?? ""),
    locale: String(input.locale ?? ""),
    entryId: String(input.entryId ?? ""),
    moduleKey: String(input.moduleKey ?? ""),
  };
}

export function cmsKernelScript(page: CmsPageContext, input?: Readonly<{ consent?: CmsConsentClient; preview?: boolean; device?: CmsDeviceOptions; deferredConsent?: boolean }>) {
  const consent = input?.consent ?? cmsConsentClient(undefined, undefined);
  const deferred = input?.deferredConsent === true && input?.preview !== true;
  const boot = JSON.stringify({
    page,
    consent: deferred ? { ...consent, choice: "", granted: [], mode: consentModeState(new Set(), true) } : consent,
    preview: input?.preview === true,
    device: input?.device,
  }).replaceAll("<", "\\u003c");
  return `(function(){
var boot=${boot};
var page=Object.freeze(boot.page||{});
function freezeConsent(value){
  return Object.freeze({
    active:!!(value&&value.active),
    choice:(value&&value.choice)||"",
    granted:Object.freeze(value&&Array.isArray(value.granted)?value.granted.slice():[]),
    mode:Object.freeze(value&&value.mode||{})
  });
}
var consent=freezeConsent(boot.consent);
${deferred ? `window.addEventListener(${JSON.stringify(consentResolvedEvent)},function(event){
  consent=freezeConsent(event.detail);
},{once:true});` : ""}
var listeners=Object.create(null);
var history=[];
function campaign(){
  var params=new URLSearchParams(location.search);
  return {
    source:params.get("utm_source")||"",
    medium:params.get("utm_medium")||"",
    campaign:params.get("utm_campaign")||""
  };
}
function copyData(data){
  if(!data||typeof data!=="object") return {};
  if(Array.isArray(data)) return data.slice();
  return Object.assign({}, data);
}
function validEventId(value){
  return typeof value==="string"&&/^[A-Za-z0-9-]{8,80}$/.test(value)?value:"";
}
function newId(){
  var generated="";
  try{ if(typeof crypto!=="undefined"&&typeof crypto.randomUUID==="function") generated=crypto.randomUUID(); }catch(error){}
  if(!validEventId(generated)) generated=String(Date.now())+"-"+Math.random().toString(16).slice(2);
  return validEventId(generated)||String(Date.now());
}
var pageViewId=newId();
function envelope(name,data,id){
  return Object.freeze({
    name:String(name||""),
    id:validEventId(id)||newId(),
    time:Date.now(),
    context:Object.freeze({page:page,campaign:Object.freeze(campaign())}),
    data:Object.freeze(copyData(data))
  });
}
function sandboxFrames(){
  if(typeof document==="undefined"||!document.querySelectorAll) return [];
  return Array.prototype.slice.call(document.querySelectorAll('iframe[data-cms-sandbox="1"]'));
}
function postFrame(frame,message){
  try{ if(frame&&frame.contentWindow) frame.contentWindow.postMessage(message,"*"); }catch(error){}
}
function broadcast(event,origin){
  var frames=sandboxFrames();
  var message={source:"cms-host",type:"event",name:event.name,id:event.id,time:event.time,data:event.data,campaign:event.context&&event.context.campaign};
  for(var i=0;i<frames.length;i++){
    if(origin&&frames[i].contentWindow===origin) continue;
    postFrame(frames[i], message);
  }
}
function emit(name,data,origin,id){
  var event=envelope(name,data,id);
  history.push(event);
  if(history.length>${historyLimit}) history.shift();
  var list=(listeners[event.name]||[]).slice();
  for(var i=0;i<list.length;i++){
    try{list[i](event);}catch(error){${inlineErrorLog(subscriberLog)}}
  }
  broadcast(event, origin);
  return event.id;
}
function subscribe(name,handler){
  var key=String(name||"");
  if(typeof handler!=="function") return function(){};
  if(!listeners[key]) listeners[key]=[];
  listeners[key].push(handler);
  var pending=history.slice();
  for(var i=0;i<pending.length;i++){
    if(pending[i].name===key){
      try{handler(pending[i]);}catch(error){${inlineErrorLog(subscriberLog)}}
    }
  }
  return function(){
    var list=listeners[key]||[];
    var index=list.indexOf(handler);
    if(index<0) return;
    var next=list.slice();
    next.splice(index,1);
    listeners[key]=next;
  };
}
function onSandbox(message){
  var data=message&&message.data;
  if(!data||data.source!=="cms-sandbox") return;
  var frames=sandboxFrames();
  var frame=null;
  for(var i=0;i<frames.length;i++){
    if(frames[i].contentWindow===message.source) frame=frames[i];
  }
  if(!frame) return;
  if(data.type==="ready"){
    var pending=history.slice();
    for(var j=0;j<pending.length;j++) postFrame(frame,{source:"cms-host",type:"event",name:pending[j].name,id:pending[j].id,time:pending[j].time,data:pending[j].data,campaign:pending[j].context&&pending[j].context.campaign});
    return;
  }
  if(data.type==="event") emit(data.name, data.data, message.source, data.id);
}
if(typeof window.addEventListener==="function") window.addEventListener("message", onSandbox);
var createIdentity=(${createCmsIdentity.toString()});
var browserRequest=(${cmsBrowserRequest.toString()});
var createDevice=(${createCmsDevice.toString()});
Object.defineProperty(window,"cms",{
  value:Object.freeze({
    context:page,
    ${deferred ? "get consent(){return consent;}" : "consent:consent"},
    pageViewId:pageViewId,
    event:function(name,data,id){return emit(name,data,undefined,id);},
    subscribe:subscribe,
    identity:createIdentity(browserRequest,function(error){${inlineErrorLog({ module: "theme", feature: "cms-identity" })}},boot.preview),
    device:createDevice(boot.preview?undefined:boot.device,function(url){return import(url);},undefined,{
      name:${JSON.stringify(consentChoiceCookieName)},
      purposes:${JSON.stringify(consentPurposes)},
      parse:(${parseConsentCookie.toString()})
    })
  }),
  writable:false,
  configurable:false,
  enumerable:true
});
})();`;
}

const cmsEventIdPattern = /^[A-Za-z0-9-]{8,80}$/;

/** Browser event id. A missing or throwing randomUUID must not block the lead request. */
export function cmsEventId(randomUUID: (() => string) | undefined = globalThis.crypto?.randomUUID?.bind(globalThis.crypto)) {
  try {
    const generated = randomUUID?.() ?? "";
    if (cmsEventIdPattern.test(generated)) return generated;
  } catch {
    /* Use the same fallback shape as the inline kernel. */
  }
  const fallback = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return cmsEventIdPattern.test(fallback) ? fallback : String(Date.now());
}

export function emitCmsEvent(name: string, data: Readonly<Record<string, unknown>> = {}, id?: string) {
  if (typeof window === "undefined" || !window.cms?.event) return;
  return window.cms.event(name, data, id);
}

/** Test helper: create an in-memory bus matching the inline kernel semantics. */
export function createCmsEventBus(page: CmsPageContext = cmsPageContext({})) {
  const listeners = new Map<string, CmsSubscribeHandler[]>();
  const history: CmsEventEnvelope[] = [];
  const campaign = (): CmsCampaignContext => ({ source: "", medium: "", campaign: "" });
  const event = (name: string, data: Readonly<Record<string, unknown>> = {}) => {
    const envelope: CmsEventEnvelope = Object.freeze({
      name: String(name || ""),
      id: `test-${history.length + 1}`,
      time: Date.now(),
      context: Object.freeze({ page, campaign: Object.freeze(campaign()) }),
      data: Object.freeze(copyEventData(data)),
    });
    history.push(envelope);
    if (history.length > historyLimit) history.shift();
    for (const handler of [...(listeners.get(envelope.name) ?? [])]) {
      try {
        handler(envelope);
      } catch (error) {
        log.error({ ...subscriberLog, error: errorText(error) });
      }
    }
  };
  const subscribe = (name: string, handler: CmsSubscribeHandler) => {
    const key = String(name || "");
    const list = listeners.get(key) ?? [];
    list.push(handler);
    listeners.set(key, list);
    for (const item of history.slice()) {
      if (item.name === key) {
        try {
          handler(item);
        } catch (error) {
          log.error({ ...subscriberLog, error: errorText(error) });
        }
      }
    }
    return () => {
      const current = listeners.get(key) ?? [];
      const index = current.indexOf(handler);
      if (index < 0) return;
      listeners.set(key, current.filter((_, entryIndex) => entryIndex !== index));
    };
  };
  return { event, subscribe, history: () => history.slice() };
}
