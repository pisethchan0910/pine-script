import { readFile } from 'node:fs/promises';
import { runStrategy } from './engine.mjs';
const G='\x1b[32m',R='\x1b[31m',C='\x1b[36m',X='\x1b[0m';
function parseCsv(t){const L=t.replace(/\r/g,'').split('\n').filter(x=>x.trim());const h=L[0].split(',').map(s=>s.trim().toLowerCase());const ix=n=>h.indexOf(n);const iT=ix('time'),iO=ix('open'),iH=ix('high'),iL=ix('low'),iC=ix('close');const o=[];for(let k=1;k<L.length;k++){const f=L[k].split(',');const r=(f[iT]||'').trim();let tt=/^\d+$/.test(r)?(+r>1e12?+r:+r*1000):Date.parse(r);const a=+f[iO],b=+f[iH],c=+f[iL],d=+f[iC];if([tt,a,b,c,d].every(Number.isFinite))o.push({time:tt,open:a,high:b,low:c,close:d,volume:0});}return o.sort((x,y)=>x.time-y.time);}
const bars=parseCsv(await readFile('data/xauusd-5m.csv','utf8'));
const mid=Math.floor(bars.length/2); const H1=bars.slice(0,mid),H2=bars.slice(mid);
const show=(label,opt)=>{
  const f=bs=>{try{return runStrategy(bs,opt);}catch(e){return null;}};
  const A=f(H1),B=f(H2),F=f(bars);
  const p=v=>v==null?'  -  ':(Number.isFinite(v.profitFactor)?v.profitFactor.toFixed(2):'inf').padStart(5);
  const c=v=>v==null?'':(v.profitFactor>=1?G:R);
  console.log(`${label.padEnd(24)} full ${c(F)}${p(F)}${X}/n${String(F?.trades??0).padStart(3)}  H1 ${c(A)}${p(A)}${X}/n${String(A?.trades??0).padStart(3)}  H2 ${c(B)}${p(B)}${X}/n${String(B?.trades??0).padStart(3)}`);
};
console.log(`\n${C}RR SENSITIVITY (no partial) - plateau = robust, single spike = fit${X}`);
for(const rr of [1.5,2,2.5,3,3.5,4,5]) show(`rr=${rr}`,{usePartial:false,rr});
console.log(`\n${C}RR SENSITIVITY (no partial + proximal + no displacement)${X}`);
for(const rr of [1.5,2,2.5,3,3.5,4,5]) show(`rr=${rr} prox noDisp`,{usePartial:false,rr,entryLevel:'proximal',requireDisp:false});
console.log(`\n${C}CANDIDATES${X}`);
show('A: noPart 3R',{usePartial:false,rr:3});
show('B: A + proximal',{usePartial:false,rr:3,entryLevel:'proximal'});
show('C: A + noDisp',{usePartial:false,rr:3,requireDisp:false});
show('D: A + prox + noDisp',{usePartial:false,rr:3,entryLevel:'proximal',requireDisp:false});
show('E: D + swingLen 8',{usePartial:false,rr:3,entryLevel:'proximal',requireDisp:false,swingLen:8});
