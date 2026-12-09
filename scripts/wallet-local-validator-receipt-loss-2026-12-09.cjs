'use strict';
// REAL local validator but SYNTHETIC wallets. Network transport faults are
// injected AFTER genuine signed SOL transfers hit the local validator.
// Mainnet URLs/private keys are prohibited.
process.env.RPC_URL=process.env.CUSTODY_TEST_RPC||'http://127.0.0.1:8899';
if(process.env.RPC_URL!=='http://127.0.0.1:8899')throw Error('Refusing nonlocal RPC');
process.env.DRY_RUN='false';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Connection,Keypair,Transaction,SystemProgram,LAMPORTS_PER_SOL}=require('@solana/web3.js');
const Wallet=require('./wallet.ts').default;
const {submitCustodyTransfer}=require('./custodySettlement.ts');
const {listCustodyJournal,reconcileCustodyJournal,pendingCustodyJournal}=require('./custodyJournal.ts');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'real-ack-loss-'));
process.env.CUSTODY_JOURNAL_DIR=path.join(temp,'journal');process.env.BOT_SESSION_ID='synthetic_ack_loss';
const conn=new Connection(process.env.RPC_URL,'confirmed'),sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function verifiedAmount(key,atLeast){for(let i=0;i<40;i++){const n=await conn.getBalance(key,'confirmed');if(n>=atLeast)return n;await sleep(600)}throw Error('Timed out waiting for actual validator balance');}
async function transferWithFault(mode,source,target,lamports){
 const baseline=await conn.getBalance(target,'confirmed');
 const actualSend=conn.sendRawTransaction.bind(conn);
 let sendCalls=0,sentSignature='';
 const proxy=Object.create(conn);
 proxy.sendRawTransaction=async(raw,opts)=>{
   sendCalls++;
   sentSignature=await actualSend(raw,opts);
   if(mode==='lost_ack')throw Error('INJECTED_ACK_LOST_AFTER_CHAIN_BROADCAST');
   return sentSignature;
 };
 if(mode==='missing_status')proxy.getSignatureStatuses=async()=>({value:[null]});
 const tx=new Transaction().add(SystemProgram.transfer({
  fromPubkey:source.keypair.publicKey,toPubkey:target,lamports
 }));
 let returned='',error='';
 try{returned=await submitCustodyTransfer(proxy,tx,source.keypair,[],{timeoutMs:mode==='missing_status'?120:15000,pollIntervalMs:15})}
 catch(e){error=e.message}
 console.log('REAL_ACK_FAULT_CONTEXT '+JSON.stringify({mode,sendCalls,signature:sentSignature,returned,error}));
 assert.equal(sendCalls,1,'cannot transmit transfer more than once');
 if(sentSignature){
   const status=await conn.getSignatureStatus(sentSignature,{searchTransactionHistory:true});
   console.log('REAL_ACK_FAULT_CHAIN_STATUS '+JSON.stringify({mode,signature:sentSignature,status:status.value}));
 }
 await verifiedAmount(target,baseline+lamports);
 const after=await conn.getBalance(target,'confirmed');
 assert.equal(after,baseline+lamports,'actual signed transfer must execute exactly once');
 const record=listCustodyJournal().find(e=>e.signature===sentSignature);
 assert(record,'receipt must persist original signature');
 if(mode==='lost_ack'){
   assert.equal(returned,sentSignature);assert.equal(record.state,'confirmed');
 }else{
   assert(error.startsWith('CUSTODY_OUTCOME_UNKNOWN'),error);
   assert.equal(record.state,'unknown');
   const recon=await reconcileCustodyJournal(conn);
   assert(recon.confirmed>=1);
   assert.equal(pendingCustodyJournal().length,0);
 }
 const afterRecon=await conn.getBalance(target,'confirmed');
 assert.equal(afterRecon,baseline+lamports,'reconciliation may not broadcast');
 console.log('REAL_VALIDATOR_RECEIPT_FAULT_PASS '+JSON.stringify({
   mode,realLocalSolanaExecution:true,sendCalls,lamports,
   receiptState:listCustodyJournal().find(e=>e.signature===sentSignature).state,
   exactlyOnceEffect:true,mainnetBroadcasts:0,swaps:0
 }));
}
(async()=>{try{
 const admin=new Wallet(),recipient=Keypair.generate().publicKey;
 const sig=await conn.requestAirdrop(admin.keypair.publicKey,0.5*LAMPORTS_PER_SOL);
 await verifiedAmount(admin.keypair.publicKey,400000000);
 // Creating a fresh address requires >= the validator's rent-exempt
 // minimum (a previous 10,000-lamport probe was rejected on-chain).
 await transferWithFault('lost_ack',admin,recipient,2000000);
 await transferWithFault('missing_status',admin,recipient,1200000);
 console.log('REAL_VALIDATOR_RECEIPT_FAULT_SUMMARY '+JSON.stringify({passed:2,failed:0,actualLocalTransfers:2,mainnetTransfers:0}));
}finally{fs.rmSync(temp,{recursive:true,force:true})}})().catch(e=>{console.error('REAL_VALIDATOR_RECEIPT_FAULT_FAILED',e.stack||e);process.exitCode=1});
