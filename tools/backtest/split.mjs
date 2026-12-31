#!/usr/bin/env node
// =============================================================================
//  split.mjs - the same variants on two halves of the data, side by side.
//
//  Picking the best of 25 variants on 28 trades is textbook overfitting. The
//  only cheap defence is to check whether a result HOLDS on data it was not
//  chosen on. A variant that is strong in H1 and weak in H2 was a fit.
//
//  This is not a substitute for a separate export - both halves come from one
//  regime - but it kills the most obvious false positives for free.
// =============================================================================
import { readFile } from 'node:fs/promises';
import { runStrategy } from './engine.mjs';
const G='\x1b[32m',R='\x1b[31m',D='\x1b[2m',C='\x1b[36m',X='\x1b[0m';

function parseCsv(text){
  const lines=text.replace(/\r/g,'').split('\n').filter(l=>l.trim());
  const head=lines[0].split(',').map(h=>h.trim().toLowerCase());
  const ix=n=>head.indexOf(n);
  const iT=ix('time'),iO=ix('open'),iH=ix('high'),iL=ix('low'),iC=ix('close');
  const out=[];
  for(let k=1;k<lines.length;k++){
    const f=lines[k].split(',');
    const raw=(f[iT]||'').trim();
    let t=/^\d+$/.test(raw)?(Number(raw)>1e12?Number(raw):Number(raw)*1000):Date.parse(raw);
    const o=+f[iO],h=+f[iH],l=+f[iL],c=+f[iC];
    if([t,o,h,l,c].every(Number.isFinite)) out.push({time:t,open:o,high:h,low:l,close:c,volume:0});
  }
  return out.sort((a,b)=>a.time-b.time);
}

const bars=parseCsv(await readFile(process.argv[2],'utf8'));
const mid=Math.floor(bars.length/2);
const H1=bars.slice(0,mid), H2=bars.slice(mid);
const dt=b=>new Date(b.time).toISOString().slice(0,10);

const CAND=[
  ['baseline',{}],
  ['no partial, 3R',{usePartial:false,rr:3}],
  ['no partial, 2R',{usePartial:false,rr:2}],
  ['entry proximal',{entryLevel:'proximal'}],
  ['long only',{direction:'long only'}],
  ['vol: low only',{volRegime:'low only'}],
  ['no displacement',{requireDisp:false}],
  ['stop: sweep',{stopAnchor:'sweep'}],
  ['noPart3R + prox',{usePartial:false,rr:3,entryLevel:'proximal'}],
  ['noPart3R + long',{usePartial:false,rr:3,direction:'long only'}],
  ['noPart3R+prox+long',{usePartial:false,rr:3,entryLevel:'proximal',direction:'long only'}],
];

console.log(`\n${C}H1${X} ${dt(H1[0])} -> ${dt(H1[H1.length-1])}  (${H1.length} bars)`);
console.log(`${C}H2${X} ${dt(H2[0])} -> ${dt(H2[H2.length-1])}  (${H2.length} bars)\n`);
console.log(`${D}${'variant'.padEnd(20)} ${'H1 n'.padStart(5)} ${'H1 PF'.padStart(7)} ${'H1 net'.padStart(9)}   ${'H2 n'.padStart(5)} ${'H2 PF'.padStart(7)} ${'H2 net'.padStart(9)}  verdict${X}`);

for(const [name,opt] of CAND){
  let a,b;
  try{ a=runStrategy(H1,opt); }catch(e){ a=null; }
  try{ b=runStrategy(H2,opt); }catch(e){ b=null; }
  if(!a||!b){ console.log(`${name.padEnd(20)} ${R}insufficient bars${X}`); continue; }
  const f=v=>Number.isFinite(v)?v.toFixed(3):'inf';
  const col=v=>v>=1?G:R;
  const both = a.profitFactor>=1 && b.profitFactor>=1;
  const neither = a.profitFactor<1 && b.profitFactor<1;
  const verdict = both?`${G}holds${X}`:neither?`${R}fails both${X}`:`${D}unstable${X}`;
  console.log(`${name.padEnd(20)} ${String(a.trades).padStart(5)} ${col(a.profitFactor)}${f(a.profitFactor).padStart(7)}${X} ${(a.netProfit>=0?G:R)}${a.netProfit.toFixed(2).padStart(9)}${X}   ${String(b.trades).padStart(5)} ${col(b.profitFactor)}${f(b.profitFactor).padStart(7)}${X} ${(b.netProfit>=0?G:R)}${b.netProfit.toFixed(2).padStart(9)}${X}  ${verdict}`);
}
console.log(`\n${D}"holds" means PF >= 1 in BOTH halves. With 10-20 trades per half that is a`);
console.log(`weak test - it rejects obvious fits, it does not confirm an edge.${X}`);
