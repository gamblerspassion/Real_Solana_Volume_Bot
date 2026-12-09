'use strict';
// Tests actual RaydiumSwap._swapViaPumpPortal() using synthetic V0 txs,
// offline RPC/fetch stubs and no mainnet SOL; never broadcasts anything.
process.env.RPC_URL='https://offline.invalid';
process.env.DRY_RUN='false';
const assert=require('node:assert/strict'),bs58=require('bs58');
const {Keypair,VersionedTransaction,TransactionMessage,ComputeBudgetProgram}=require('@solana/web3.js');
const fakeOwner=Keypair.generate(),wrongOwner=Keypair.generate();
const placeholderBlockhash=Keypair.generate().publicKey.toBase58();
const fetchPath=require.resolve('node-fetch');require('node-fetch');
let malicious=false,buildCount=0;
const responseFor=()=>{
  buildCount++;
  const tx=new VersionedTransaction(new TransactionMessage({
    payerKey:malicious?wrongOwner.publicKey:fakeOwner.publicKey,
    recentBlockhash:placeholderBlockhash,
    instructions:[ComputeBudgetProgram.setComputeUnitLimit({units:220000})]
  }).compileToV0Message());
  return Buffer.from(tx.serialize());
};
require.cache[fetchPath].exports=async(_url,opts)=>{
  const body=JSON.parse(opts.body);
  assert.equal(body.publicKey,fakeOwner.publicKey.toBase58());
  assert.equal(body.pool,'auto');
  assert.equal(body.action,'buy');
  return {ok:true,status:200,arrayBuffer:async()=>responseFor()};
};
const RaydiumSwap=require('./RaydiumSwap.ts').default;
const adapter=new RaydiumSwap('https://offline.invalid',bs58.encode(fakeOwner.secretKey));
const expectedTx=new VersionedTransaction(new TransactionMessage({
 payerKey:fakeOwner.publicKey,recentBlockhash:placeholderBlockhash,
 instructions:[ComputeBudgetProgram.setComputeUnitLimit({units:220000})]
}).compileToV0Message());expectedTx.sign([fakeOwner]);
const expectedSig=bs58.encode(Buffer.from(expectedTx.signatures[0]));
const originalSetTimeout=global.setTimeout,realNow=Date.now;
global.setTimeout=(fn,_ms,...args)=>originalSetTimeout(fn,1,...args);
let n=0;
async function caseRun(mode){
 let broadcasts=0,statusRequests=0;
 adapter.connection.sendRawTransaction=async(bytes)=>{
  broadcasts++;
  assert.equal(Buffer.compare(Buffer.from(bytes),Buffer.from(expectedTx.serialize())),0,'signed bytes changed');
  if(mode!=='ack')throw Error('INJECTED_RPC_ACK_LOST_AFTER_BROADCAST');
  return expectedSig;
 };
 adapter.connection.getSignatureStatus=async(sig)=>{
  assert.equal(sig,expectedSig,'must reconcile original deterministic signature');
  statusRequests++;
  if(mode==='onchain_failed')return {value:{err:{InstructionError:[0,{Custom:1}]},confirmationStatus:'confirmed'}};
  if(mode==='unknown')return {value:null};
  return {value:{err:null,confirmationStatus:'confirmed'}};
 };
 Date.now=mode==='unknown'?(()=>++n*20000):realNow;
 let outcome='',error='';
 try{outcome=await adapter._swapViaPumpPortal('buy',0.015,Keypair.generate().publicKey.toBase58(),0.05)}catch(e){error=e.message||String(e)}
 Date.now=realNow;
 assert.equal(broadcasts,1,'no second tx');
 assert(statusRequests>=1,'must verify exact receipt');
 if(['ack','lost_ack_confirmed'].includes(mode)){
  assert.equal(outcome,expectedSig);assert.equal(error,'');
 }else if(mode==='onchain_failed'){
  assert(error.startsWith('SWAP_ONCHAIN_FAILED:'),'onchain failure cannot be mistaken for success');
 }else if(mode==='unknown'){
  assert(error.startsWith('SWAP_OUTCOME_UNKNOWN:'),'timeout must be unknown, no new trade');
  assert(error.includes(expectedSig),'unknown must carry signature');
 }
 return {case:mode,broadcastCalls:broadcasts,verifiedStatusRequests:statusRequests,classified:!error?'confirmed':error.split(':')[0]};
}
(async()=>{
 const a=[];
 try{
  for(const mode of ['ack','lost_ack_confirmed','onchain_failed','unknown'])a.push(await caseRun(mode));
  malicious=true;let submission=0;
  adapter.connection.sendRawTransaction=async()=>{submission++;throw Error('should not send')};
  let err='';
  try{await adapter._swapViaPumpPortal('buy',0.01,Keypair.generate().publicKey.toBase58(),0.05)}catch(e){err=e.message||String(e)}
  assert(err.includes('unexpected signer or fee payer'));
  assert.equal(submission,0);
  a.push({case:'wrong_fee_payer',broadcastCalls:0,classified:'rejected_before_signing'});
  assert.equal(buildCount,5,'API request once per case');
  console.log('PUMPPORTAL_SIGNATURE_ACK_LOSS_PASS '+JSON.stringify({passed:a.length,mainnetBroadcasts:0,cases:a}));
 }finally{
  global.setTimeout=originalSetTimeout;Date.now=realNow;
 }
})().catch(e=>{console.error('PUMPPORTAL_SIGNATURE_ACK_LOSS_FAILED',e.stack||e);process.exitCode=1});
