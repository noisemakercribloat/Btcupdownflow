import {predict,Phi} from './model.js';import assert from 'node:assert';
const I={px:90120,sigma:.0006,regime:'normal',obi:0,volDelta:0,ema9:90120,ema21:90120,vwap:90120};
const mk=(secLeft,px)=>predict({ref:90080,I:{...I,px},secLeft,windowSec:300,marketUp:.68,dataAgeMs:0,candleOpen:px});
assert(Math.abs(Phi(0)-.5)<1e-6);
const a=mk(240,90110),b=mk(10,90110); // same $30 gap, very different time left
assert(b.pUp>a.pUp,'same gap must matter more with less time left');
assert(mk(100,90080).pUp>.45&&mk(100,90080).pUp<.55);
assert.equal(predict({ref:90080,I,secLeft:100,windowSec:300,dataAgeMs:99999}).state,'NO SIGNAL');
console.log('4m left:',a.pUp.toFixed(3),'| 10s left:',b.pUp.toFixed(3),'| ok');
