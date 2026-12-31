import { readFile } from 'node:fs/promises';
import { runStrategy } from './engine.mjs';
const G='\x1b[32m',R='\x1b[31m',C='\x1b[36m',X='\x1b[0m';
function parseCsv(t){const L=t.replace(/\r/g,'').split('\n').filter(x=>x.trim());const h=L[0].split(',').map(s=>s.trim().toLowerCase());const ix=n=>h.indexOf(n);const iT=ix('time'),iO=ix('open'),iH=ix('high'),iL=ix('low'),iC=ix('close');const o=[];for(let k=1;k<L.length;k++){const f=L[k].split(',');const r=(f[iT]||'').trim();let tt=/^\d+$/.test(r)?(+r>1e12?+r:+r*1000):Date.parse(r);const a=+f[iO],b=+f[iH],c=+f[iL],d=+f[iC];if([tt,a,b,c,d].every(Number.isFinite))o.push({time:tt,open:a,high:b,low:c,close:d,volume:0});}return o.sort((x,y)=>x.time-y.time);}
const bars=parseCsv(await readFile('data/xauusd-5m.csv','utf8'));
const mid=Math.floor(bars.length/2); const H1=bars.slice(0,mid),H2=bars.slice(mid);
const row=(label,opt)=>{
  const f=bs=>{try{return runStrategy(bs,opt);}catch(e){return null;}};
  const A=f(H1),B=f(H2),F=f(bars);
  const p=v=>v==null?'  -  ':(Number.isFinite(v.profitFactor)?v.profitFactor.toFixed(2):'inf').padStart(5);
  const c=v=>v==null?'':(v.profitFactor>=1?G:R);
  const both=A&&B&&A.profitFactor>=1&&B.profitFactor>=1;
  console.log(`${label.padEnd(22)} full ${c(F)}${p(F)}${X}/n${String(F?.trades??0).padStart(3)} net${String(F?Math.round(F.netProfit):0).padStart(6)}  H1 ${c(A)}${p(A)}${X}/n${String(A?.trades??0).padStart(3)}  H2 ${c(B)}${p(B)}${X}/n${String(B?.trades??0).padStart(3)}  ${both?G+'holds'+X:''}`);
};
console.log(`\n${C}minStopAtr calibration (mid entry, rr=3, noDisp)${X}`);
for(const m of [0,0.26,0.3,0.35,0.4,0.5,0.75]) row(`minStop ${m}`,{minStopAtr:m});
console.log(`\n${C}does the guard still block the distal artifact?${X}`);
for(const m of [0,0.26,0.3,0.35]) row(`distal minStop ${m}`,{minStopAtr:m,entryLevel:'distal'});
console.log(`\n${C}proximal, for reference${X}`);
for(const m of [0.3]) row(`prox minStop ${m}`,{minStopAtr:m,entryLevel:'proximal'});
