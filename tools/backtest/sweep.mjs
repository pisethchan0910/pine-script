#!/usr/bin/env node
// =============================================================================
//  sweep.mjs - run a battery of variants over the same bars and rank them.
//
//  The point is COMPARISON, not optimisation. Every row uses identical data and
//  identical costs, so differences are attributable to the one setting changed.
//
//  Read the `n` column first. A variant with a great PF on 6 trades is noise;
//  the ranking is only meaningful where the sample survives.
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

const file=process.argv[2];
const dxyFile=process.argv.indexOf('--dxy')>-1?process.argv[process.argv.indexOf('--dxy')+1]:null;
const bars=parseCsv(await readFile(file,'utf8'));
const dxy=dxyFile?parseCsv(await readFile(dxyFile,'utf8')):null;

const VARIANTS=[
  ['baseline',{}],
  ['long only',{direction:'long only'}],
  ['short only',{direction:'short only'}],
  ['vol: low only',{volRegime:'low only'}],
  ['vol: high only',{volRegime:'high only'}],
  ['runner 1.5R',{runnerR:1.5}],
  ['runner 2.5R',{runnerR:2.5}],
  ['runner 3.0R',{runnerR:3.0}],
  ['no partial, 2R',{usePartial:false,rr:2}],
  ['no partial, 3R',{usePartial:false,rr:3}],
  ['trail atr',{trailMode:'atr'}],
  ['trail structure',{trailMode:'structure'}],
  ['entry proximal',{entryLevel:'proximal'}],
  ['entry distal',{entryLevel:'distal'}],
  ['stop: sweep',{stopAnchor:'sweep'}],
  ['stop: widest',{stopAnchor:'widest'}],
  ['no displacement',{requireDisp:false}],
  ['no P/D filter',{usePdFilter:false}],
  ['no HTF bias',{useHtfBias:false}],
  ['no killzones',{useKillzones:false}],
  ['no IFVG',{useIfvg:false}],
  ['swingLen 3',{swingLen:3}],
  ['swingLen 8',{swingLen:8}],
  ['LONG + lowvol',{direction:'long only',volRegime:'low only'}],
  ['LONG + 2.5R',{direction:'long only',runnerR:2.5}],
];
if(dxy){ VARIANTS.push(['dxy trend',{dxyMode:'trend'}],['dxy smt',{dxyMode:'smt'}],['LONG + dxy smt',{direction:'long only',dxyMode:'smt'}]); }

const rows=[];
for(const [name,opt] of VARIANTS){
  try{
    const r=runStrategy(bars,opt,dxy);
    rows.push({name,n:r.trades,pf:r.profitFactor,net:r.netProfit,dd:r.maxDrawdown,exp:r.expectancyR,mfe:r.mfe.avg,h2:r.mfe.hit2});
  }catch(e){ rows.push({name,err:e.message}); }
}

console.log(`\n${C}${file}${X}  ${bars.length} bars  ${dxy?`(+dxy ${dxy.length})`:''}`);
console.log(`${D}${'variant'.padEnd(18)} ${'n'.padStart(4)} ${'PF'.padStart(7)} ${'net'.padStart(9)} ${'maxDD'.padStart(8)} ${'exp R'.padStart(7)} ${'avgMFE'.padStart(7)} ${'2R%'.padStart(6)}${X}`);
for(const r of rows){
  if(r.err){ console.log(`${r.name.padEnd(18)} ${R}error${X} ${r.err}`); continue; }
  const pfc=r.pf>=1.15?G:r.pf>=1?'':R;
  const pf=Number.isFinite(r.pf)?r.pf.toFixed(3):'inf';
  console.log(`${r.name.padEnd(18)} ${String(r.n).padStart(4)} ${pfc}${pf.padStart(7)}${X} ${(r.net>=0?G:R)}${r.net.toFixed(2).padStart(9)}${X} ${r.dd.toFixed(0).padStart(8)} ${r.exp.toFixed(3).padStart(7)} ${r.mfe.toFixed(2).padStart(7)} ${(r.h2*100).toFixed(0).padStart(5)}%`);
}
console.log(`\n${D}Sorted by nothing - read in order. Low n means noise, not edge.${X}`);
