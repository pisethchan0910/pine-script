import { readFile } from 'node:fs/promises';
import { runStrategy } from './engine.mjs';
const G='\x1b[32m',R='\x1b[31m',C='\x1b[36m',D='\x1b[2m',X='\x1b[0m';
function parseCsv(t){const L=t.replace(/\r/g,'').split('\n').filter(x=>x.trim());const h=L[0].split(',').map(s=>s.trim().toLowerCase());const ix=n=>h.indexOf(n);const iT=ix('time'),iO=ix('open'),iH=ix('high'),iL=ix('low'),iC=ix('close');const o=[];for(let k=1;k<L.length;k++){const f=L[k].split(',');const r=(f[iT]||'').trim();let tt=/^\d+$/.test(r)?(+r>1e12?+r:+r*1000):Date.parse(r);const a=+f[iO],b=+f[iH],c=+f[iL],d=+f[iC];if([tt,a,b,c,d].every(Number.isFinite))o.push({time:tt,open:a,high:b,low:c,close:d,volume:0});}return o.sort((x,y)=>x.time-y.time);}
const bars=parseCsv(await readFile('data/xauusd-5m.csv','utf8'));
const mid=Math.floor(bars.length/2); const H1=bars.slice(0,mid),H2=bars.slice(mid);
const row=(label,opt)=>{
  const f=bs=>{try{return runStrategy(bs,opt);}catch(e){return null;}};
  const A=f(H1),B=f(H2),F=f(bars);
  const p=v=>v==null?'  -  ':(Number.isFinite(v.profitFactor)?v.profitFactor.toFixed(2):'inf').padStart(5);
  const c=v=>v==null?'':(v.profitFactor>=1?G:R);
  const holds=A&&B&&A.profitFactor>=1&&B.profitFactor>=1;
  console.log(`${label.padEnd(26)} full ${c(F)}${p(F)}${X}/n${String(F?.trades??0).padStart(3)} net${String(F?Math.round(F.netProfit):0).padStart(6)}  H1 ${c(A)}${p(A)}${X}/n${String(A?.trades??0).padStart(3)}  H2 ${c(B)}${p(B)}${X}/n${String(B?.trades??0).padStart(3)}  ${holds?G+'holds'+X:''}`);
  return F;
};
console.log(`\n${C}MODEL COMPARISON  (identical bars, identical costs)${X}`);
const ict=row('ict (measured best)',{});
const z=row('zones (default)',{entryModel:'zones'});
console.log(`\n${C}zones: reversal-score sensitivity${X}`);
for(const m of [0,1,2,3,4]) row(`zones minRevScore=${m}`,{entryModel:'zones',minRevScore:m});
console.log(`\n${C}zones: fresh-only on/off${X}`);
row('zones freshOnly=true',{entryModel:'zones',freshOnly:true});
row('zones freshOnly=false',{entryModel:'zones',freshOnly:false});
console.log(`\n${C}zones: target${X}`);
for(const rr of [1.5,2,3,4]) row(`zones rr=${rr}`,{entryModel:'zones',rr});
if(z) console.log(`\n${D}zone events: ${JSON.stringify(z.zoneStats)}${X}`);

console.log(`\n${C}zones: momentum vote as TURN rather than STATE${X}`);
for(const m of [1,2,3]) row(`turn minRevScore=${m}`,{entryModel:'zones',momentumVote:'turn',minRevScore:m});
row('turn score2 rr=4',{entryModel:'zones',momentumVote:'turn',minRevScore:2,rr:4});
row('turn score3 rr=4',{entryModel:'zones',momentumVote:'turn',minRevScore:3,rr:4});
