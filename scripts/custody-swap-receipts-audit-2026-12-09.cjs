'use strict';
// Verify against actual latest RaydiumSwap.ts, not copied algorithms.
process.env.DRY_RUN='true'; process.env.RPC_URL='https://offline.invalid';
const assert=require('node:assert/strict'),fs=require('node:fs');
const original=fs.readFileSync('./RaydiumSwap.ts','utf8');
const temp='RaydiumSwap.receipt-audit-temp.ts';
assert(original.includes('async function executeWithTimeout('));
fs.writeFileSync(temp,original.replace('async function executeWithTimeout(','export async function executeWithTimeout('));
let executeWithTimeout;
try{executeWithTimeout=require('./'+temp).executeWithTimeout;}finally{fs.unlinkSync(temp)}
let pass=0;
async function trial(name,mode){
 let sdkExecutes=0,lookups=0,txid='OFFLINE_SIGNATURE_ONLY';
 const connection={getSignatureStatus:async()=>{lookups++;if(mode==='queryError')throw Error('429 throttled');if(mode==='none')return{value:null};if(mode==='failed')return{value:{err:{InstructionError:[0,'Custom']},confirmationStatus:'confirmed'}};return{value:{err:null,confirmationStatus:mode==='finalized'?'finalized':'confirmed'}}}};
 const fn=async()=>{sdkExecutes++;if(mode==='sdkError')throw Error('RPC ack lost');if(mode==='hung')return new Promise(()=>{});if(mode==='missing')return{txId:''};return{txId:txid}};
 let outcome,error;
 try{outcome=await executeWithTimeout(fn,connection,24,1)}catch(e){error=e.message}
 assert.equal(sdkExecutes,1,'SDK execute must be called exactly once');
 if(mode==='confirmed'||mode==='finalized'){assert.equal(outcome,txid)}
 else if(mode==='failed'){assert(error.startsWith('SWAP_ONCHAIN_FAILED:'))}
 else {assert(error.startsWith('SWAP_OUTCOME_UNKNOWN:'))}
 console.log('SWAP_RECEIPT_AUDIT_PASS '+JSON.stringify({name,sdkExecutes,lookups,verified:!error,classifiedError:error?.slice(0,52)||null}));pass++;
}
(async()=>{
 for(const m of ['confirmed','finalized','failed','none','queryError','sdkError','missing','hung'])await trial(m,m);
 // Regression: actual performSwap must not retry when its underlying swap has an unknown receipt.
 const st=fs.readFileSync('./startTrading.ts','utf8'),tmp='startTrading.receipt-audit-temp.ts';
 assert(st.includes('const performSwap = async'));
 fs.writeFileSync(tmp,st.replace('const performSwap = async','export const performSwap = async'));
 let performSwap,getTokenBalance;
 try{({performSwap,getTokenBalance}=require('./'+tmp))}finally{fs.unlinkSync(tmp)}
 let swaps=0,found='';
 const instance={swap:async()=>{swaps++;throw Error('SWAP_OUTCOME_UNKNOWN: simulated RPC disconnect')}};
 try{await performSwap(instance,'buy',0.1,1)}catch(e){found=e.message}
 assert(found.includes('receipt/balance reconciliation'));assert.equal(swaps,1);
 let balanceError='';
 try{await getTokenBalance({getTokenBalance:async()=>{throw Error('SIMULATED_RPC_DOWN')}},'FAKE_MINT')}catch(e){balanceError=e.message}
 assert.equal(balanceError,'SIMULATED_RPC_DOWN');
 console.log('SWAP_RETRY_GUARD_PASS '+JSON.stringify({swaps,balanceRpcFailureSurfaced:true}));pass++;
 console.log('SWAP_RECEIPT_SUMMARY '+JSON.stringify({passed:pass,failed:0,realBroadcasts:0}));
})().catch(e=>{console.error('SWAP_RECEIPT_AUDIT_FAILED',e.stack||e);process.exitCode=1});
