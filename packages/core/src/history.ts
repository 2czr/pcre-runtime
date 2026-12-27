import {fieldRequest} from './admission.js'
import { resolveQuestion,type Vocabulary } from './dialogue.js'
import {factIdentity,factLabel,valuesFor} from './attributes.js'
type Request={query:string;current:string;previous?:string;priorTurns?:string[]; supplied?:string[]; delivery?:{history:string};needs?:string[];lookup?:unknown}
const standalone=/^(?:(?:\d|你好|您好|早上好|谢谢|好的|收到|再见|hi|hello|thanks)[。！!，,\s]*|(?:请(?:问|计算)?\s*)?[-+*/×÷\d ().]{1,80}[-+*/×÷]\s*\d+(?:等于多少|是多少|=)?[？?]?)$/iu
export function planHistory(x:Request,aliases?:Vocabulary){
 if(x.delivery?.history==='none')return {reason:'disabled',skip:true}
 if(x.lookup||x.needs?.length)return {reason:'explicit',skip:false}
 if(x.current.trim()===x.query&&standalone.test(x.query))return {reason:'standalone',skip:true}
 if(x.previous!==undefined&&x.priorTurns!==undefined&&x.previous!==x.priorTurns.at(-1))
   return {reason:'ambiguous',skip:true,clarification:'请明确要查询的对象、字段或版本。'}
 const query=resolveQuestion(x.query,x.priorTurns??(x.previous?[x.previous]:[]),aliases)
 if(!query)return {reason:'ambiguous',skip:true,clarification:'请明确要查询的对象、字段或版本。'}
 const field=fieldRequest(query)
 if(!field||!('facts' in field)||field.requireConstraint)
   return {reason:'requested',skip:false,field,query}
 const sources=[...(x.query===x.current.trim()?[]:[x.current]),...(x.supplied??[])]
 if(!sources.length)return {reason:'requested',skip:false,field,query}
 const evidence=field.facts.map(f=>new Set(sources.flatMap(text=>[...valuesFor(text,f)].map(v=>factIdentity(f,v)))))
 if(evidence.some(set=>set.size>1))return {reason:'conflict',skip:true,clarification:'当前资料对同一字段给出了不同的值，请核对来源或有效版本。'}
 const missing=field.facts.filter((_,i)=>!evidence[i].size)
 return {reason:missing.length?'gap':'current',skip:!missing.length,query,
   covered:field.facts.filter(f=>!missing.includes(f)).map(factLabel),field:{...field,facts:missing}}
}

// Optional, local service-side advisor. It cannot supply facts, change the
// route or override a decision. Usage is unknown unless reported.
export type Advisor=(query:string, signal:AbortSignal)=>Promise<{history:boolean;input?:number;output?:number;cost?:number}>
export async function advise(advisor:Advisor|undefined,query:string,skip:boolean,timeout:number){
 if(!advisor||skip)return {state:'skipped',calls:0}
 const controller=new AbortController()
 let timer:ReturnType<typeof setTimeout>|undefined
 try{
   const reply=await Promise.race([Promise.resolve().then(()=>advisor(query,controller.signal)),new Promise<never>((_,reject)=>{
     timer=setTimeout(()=>{controller.abort();reject(Error('timeout'))},timeout)
   })])
   if(typeof reply?.history!=='boolean')throw Error('invalid')
   const count=(v?:number)=>v!==undefined&&Number.isFinite(v)&&v>=0?v:null
   return {state:reply.history?'agreed':'overruled',calls:1,input:count(reply.input),output:count(reply.output),cost:count(reply.cost)}
 }catch{return {state:controller.signal.aborted?'timeout':'unavailable',calls:1,input:null,output:null,cost:null}}
 finally{clearTimeout(timer)}
}
