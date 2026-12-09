'use strict';
// Actual custodySettlement + custodyJournal, synthetic keys, fake RPC, no network calls.
process.env.RPC_URL='https://offline.invalid';process.env.DRY_RUN='false';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Keypair,Transaction,SystemProgram}=require('@solana/web3.js'),bs58=require('bs58');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'custody-crash-audit-'));
process.env.CUSTODY_JOURNAL_DIR=path.join(root,'persistent');process.env.BOT_SESSION_ID='audit.2026-12-09';
const {submitCustodyTransfer}=require('./custodySettlement.ts');
const {prepareCustodyJournal,listCustodyJournal,pendingCustodyJournal,reconcileCustodyJournal}=require('./custodyJournal.ts');
let passed=0;function ok(name,details={}){passed++;console.log('JOURNAL_RESTART_PASS '+JSON.stringify({name,...details}))}
function transfer(){const s=Keypair.generate(),r=Keypair.generate();return{s,t:new Transaction().add(SystemProgram.transfer({fromPubkey:s.publicKey,toPubkey:r.publicKey,lamports:10000}))}}
function rpc(mode){
 let sends=0,sig=null;
 return{connection:{
 getLatestBlockhash:async()=>({blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:100}),
 sendRawTransaction:async bytes=>{sends++;sig=bs58.encode(Transaction.from(bytes).signature);assert(pendingCustodyJournal().some(e=>e.signature===sig&&e.state==='prepared'));if(mode==='lost')throw Error('RPC ack lost');return sig},
 getSignatureStatuses:async ids=>{if(sig)assert.equal(ids[0],sig);if(mode==='none')return{value:[null]};if(mode==='failed')return{value:[{err:{InstructionError:[0,1]},confirmationStatus:'confirmed'}]};return{value:[{err:null,confirmationStatus:'confirmed'}]}},
 getBlockHeight:async()=>1},get:()=>({sends,sig})};
}
(async()=>{try{
 for(const mode of ['confirmed','lost','none','failed']){
  const m=rpc(mode),{s,t}=transfer();let result,error;
  try{result=await submitCustodyTransfer(m.connection,t,s,[],{timeoutMs:13,pollIntervalMs:1})}catch(e){error=e.message}
  const {sig,sends}=m.get();assert.equal(sends,1);
  const record=listCustodyJournal().find(e=>e.signature===sig);
  assert(record&&record.lastValidBlockHeight===100);
  const file=path.join(process.env.CUSTODY_JOURNAL_DIR,record.sessionId+'__'+sig+'.json');
  assert(!fs.readFileSync(file,'utf8').includes(bs58.encode(s.secretKey)),'private key must not be in journal');
  if(mode==='confirmed'||mode==='lost'){assert.equal(result,sig);assert.equal(record.state,'confirmed')}
  else if(mode==='none'){assert(error.startsWith('CUSTODY_OUTCOME_UNKNOWN'));assert.equal(record.state,'unknown')}
  else{assert(error.startsWith('CUSTODY_ONCHAIN_FAILED'));assert.equal(record.state,'failed')}
  ok('original_signature_'+mode,{state:record.state});
 }
 const outstanding=pendingCustodyJournal();assert.equal(outstanding.length,1);
 let checked=null;
 const recon=await reconcileCustodyJournal({getSignatureStatuses:async([sig])=>{checked=sig;return{value:[{err:null,confirmationStatus:'confirmed'}]}}});
 assert.equal(recon.unresolved,0);assert.equal(recon.confirmed,1);assert.equal(checked,outstanding[0].signature);
 ok('restart_reconciles_original_signature_without_resend');
 // Crash immediately after writing a signed intent, before RPC submission.
 const {s,t}=transfer();t.feePayer=s.publicKey;t.recentBlockhash=Keypair.generate().publicKey.toBase58();t.sign(s);
 const signed=bs58.encode(t.signature);prepareCustodyJournal(t,signed,100);
 assert.equal(pendingCustodyJournal().length,1);
 const stillUnknown=await reconcileCustodyJournal({getSignatureStatuses:async()=>({value:[null]})});
 assert.equal(stillUnknown.unresolved,1);ok('crash_after_journal_before_send_stays_unknown');
 let err='';
 try{await reconcileCustodyJournal({getSignatureStatuses:async()=>{throw Error('SIMULATED_RPC_OUTAGE')}})}catch(e){err=e.message}
 assert(err.includes('SIMULATED_RPC_OUTAGE'));assert.equal(pendingCustodyJournal().length,1);
 ok('rpc_outage_does_not_mark_transfer_failed');
 await reconcileCustodyJournal({getSignatureStatuses:async([x])=>{assert.equal(x,signed);return{value:[{err:null,confirmationStatus:'finalized'}]}}});
 assert.equal(pendingCustodyJournal().length,0);ok('crashed_intent_reconciles_after_rpc_recovers');
 let duplicateBlocked=false;try{prepareCustodyJournal(t,signed,100)}catch{duplicateBlocked=true}
 assert(duplicateBlocked);ok('duplicate_signature_blocked_before_network');
 const bad=path.join(root,'not-directory');fs.writeFileSync(bad,'x');process.env.CUSTODY_JOURNAL_DIR=bad;
 const m=rpc('confirmed'),another=transfer();let blocked='';
 try{await submitCustodyTransfer(m.connection,another.t,another.s,[],{timeoutMs:5,pollIntervalMs:1})}catch(e){blocked=e.message}
 assert(blocked);assert.equal(m.get().sends,0);ok('failed_journal_write_prevents_rpc_send');
 console.log('JOURNAL_RESTART_SUMMARY '+JSON.stringify({passed,failed:0,realNetworkBroadcasts:0}));
 }finally{fs.rmSync(root,{recursive:true,force:true})}})().catch(e=>{console.error('JOURNAL_RESTART_FAILED',e.stack||e);process.exitCode=1});
