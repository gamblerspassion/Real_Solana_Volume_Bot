'use strict';
/**
 * Actual bot PumpPortal adapter, latest Pump v3 exact-quote instruction fixture,
 * zero external network and zero SOL. Exercises original signature reconciliation.
 */
process.env.RPC_URL='https://offline.invalid';
process.env.DRY_RUN='false';
const assert=require('node:assert/strict'),bs58=require('bs58');
const {Keypair,PublicKey,TransactionInstruction,VersionedTransaction,TransactionMessage,ComputeBudgetProgram}=require('@solana/web3.js');
const owner=Keypair.generate(),badOwner=Keypair.generate(),mint=Keypair.generate().publicKey;
const pump=new PublicKey('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
const curve=PublicKey.findProgramAddressSync([Buffer.from('bonding-curve'),mint.toBuffer()],pump)[0];
const blockhash=Keypair.generate().publicKey.toBase58();
const tradeData=Buffer.alloc(24);
Buffer.from('e1f7501ed5b38488','hex').copy(tradeData,0);
tradeData.writeBigUInt64LE(15000000n,8);
tradeData.writeBigUInt64LE(1n,16);
const purchase=new TransactionInstruction({programId:pump,
 keys:[curve,mint,owner.publicKey].map(pubkey=>({pubkey,isSigner:pubkey.equals(owner.publicKey),isWritable:true})),
 data:tradeData});
const instructions=[ComputeBudgetProgram.setComputeUnitLimit({units:220000}),purchase];
const create=(payer)=>new VersionedTransaction(new TransactionMessage({
 payerKey:payer,recentBlockhash:blockhash,instructions,
}).compileToV0Message());
const fetchPath=require.resolve('node-fetch');require('node-fetch');
let malicious=false,requestCount=0;
require.cache[fetchPath].exports=async(_url,opts)=>{
  const body=JSON.parse(opts.body);
  requestCount++;
  assert.equal(body.publicKey,owner.publicKey.toBase58());
  assert.equal(body.pool,'pump','bot must pin onchain-verified bonding curve');
  assert.equal(body.action,'buy');
  assert.equal(body.mint,mint.toBase58());
  assert.equal(body.denominatedInSol,'true');
  return {ok:true,status:200,arrayBuffer:async()=>Buffer.from(create(malicious?badOwner.publicKey:owner.publicKey).serialize())};
};
const RaydiumSwap=require('./RaydiumSwap.ts').default;
const adapter=new RaydiumSwap('https://offline.invalid',bs58.encode(owner.secretKey));
const expectedTx=create(owner.publicKey);expectedTx.sign([owner]);
const sig=bs58.encode(Buffer.from(expectedTx.signatures[0]));
const originalTimeout=global.setTimeout,oldNow=Date.now;
global.setTimeout=(fn,_ms,...args)=>originalTimeout(fn,1,...args);
let clock=0;
async function exercise(mode){
 let submitted=0,lookups=0;
 adapter.connection.sendRawTransaction=async bytes=>{
  submitted++;
  assert.equal(Buffer.compare(Buffer.from(bytes),Buffer.from(expectedTx.serialize())),0);
  if(mode!=='ack')throw Error('INJECTED_RPC_ACK_LOST_AFTER_BROADCAST');
  return sig;
 };
 adapter.connection.getSignatureStatus=async id=>{
  assert.equal(id,sig,'exact original signature must be reconciled');
  lookups++;
  if(mode==='onchain_failed')return {value:{err:{InstructionError:[1,{Custom:101}]},confirmationStatus:'confirmed'}};
  return mode==='unknown'?{value:null}:{value:{err:null,confirmationStatus:'confirmed'}};
 };
 Date.now=mode==='unknown'?()=>++clock*20000:oldNow;
 let result='',error='';
 try{result=await adapter._swapViaPumpPortal('buy',.015,mint.toBase58(),.05,'pump')}catch(e){error=e.message||String(e)}
 Date.now=oldNow;
 assert.equal(submitted,1,'must submit original only once');
 assert(lookups>0);
 if(mode==='ack'||mode==='lost_ack_confirmed'){assert.equal(result,sig);assert.equal(error,'')}
 if(mode==='onchain_failed')assert(error.startsWith('SWAP_ONCHAIN_FAILED:'),error);
 if(mode==='unknown'){assert(error.startsWith('SWAP_OUTCOME_UNKNOWN:'),error);assert(error.includes(sig))}
 return {mode,submitted,lookups,result:error?error.split(':')[0]:'confirmed'};
}
(async()=>{try{
 const cases=[];
 for(const mode of ['ack','lost_ack_confirmed','onchain_failed','unknown'])cases.push(await exercise(mode));
 malicious=true;let extra=0;adapter.connection.sendRawTransaction=async()=>{extra++;throw Error('unexpected submission')};
 let error='';
 try{await adapter._swapViaPumpPortal('buy',.015,mint.toBase58(),.05,'pump')}catch(e){error=e.message||String(e)}
 assert(error.includes('unexpected signer or fee payer'));
 assert.equal(extra,0);
 cases.push({mode:'unexpected_signer',submitted:0,result:'rejected_before_signing'});
 assert.equal(requestCount,5);
 console.log('PUMPPORTAL_V3_SIGNATURE_AND_VENUE_PASS '+JSON.stringify({cases,realTrades:0,externalNetwork:0}));
 }finally{Date.now=oldNow;global.setTimeout=originalTimeout}
})().catch(e=>{console.error('PUMPPORTAL_V3_SIGNATURE_AND_VENUE_FAILED',e.stack||e);process.exitCode=1});
