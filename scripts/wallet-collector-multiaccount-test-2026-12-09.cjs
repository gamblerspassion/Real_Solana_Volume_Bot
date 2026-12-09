'use strict';
// Executes the ACTUAL live-mode token collector and independent SOL check
// against an in-memory fake RPC. No network send and no real funds.
process.env.RPC_URL='https://offline.invalid';process.env.DRY_RUN='false';
const assert=require('node:assert/strict'),fs=require('node:fs'),bs58=require('bs58');
const {Keypair,Transaction}=require('@solana/web3.js');
const {TOKEN_PROGRAM_ID,getAssociatedTokenAddressSync}=require('@solana/spl-token');
const Wallet=require('./wallet.ts').default;
const admin=new Wallet(),wallet=new Wallet(),mint=Keypair.generate().publicKey;
const sources=[Keypair.generate().publicKey,Keypair.generate().publicKey];
const balances=new Map([[sources[0].toBase58(),400n],[sources[1].toBase58(),600n]]);
const adminATA=getAssociatedTokenAddressSync(mint,admin.keypair.publicKey,false,TOKEN_PROGRAM_ID);
let adminTokens=0n,sends=0;
function acc(owner,amount){
 const data=Buffer.alloc(165);mint.toBuffer().copy(data,0);owner.toBuffer().copy(data,32);
 data.writeBigUInt64LE(amount,64);data[108]=1;
 return {data,owner:TOKEN_PROGRAM_ID,lamports:1000000,executable:false,rentEpoch:0};
}
const mintData=Buffer.alloc(82);mintData[44]=6;mintData[45]=1;
const conn={
 getAccountInfo:async pubkey=>{
  const address=pubkey.toBase58();
  if(address===mint.toBase58())return{data:mintData,owner:TOKEN_PROGRAM_ID,lamports:1000000,executable:false,rentEpoch:0};
  if(address===adminATA.toBase58())return acc(admin.keypair.publicKey,adminTokens);
  return null;
 },
 getTokenAccountsByOwner:async(owner,filter)=>{
  assert(filter.programId.equals(TOKEN_PROGRAM_ID));
  if(owner.equals(wallet.keypair.publicKey)){
   return{value:sources.map(s=>({pubkey:s,account:acc(wallet.keypair.publicKey,balances.get(s.toBase58()))}))};
  }
  return{value:[{pubkey:adminATA,account:acc(admin.keypair.publicKey,adminTokens)}]};
 },
 getBalance:async()=>0,
 getLatestBlockhash:async()=>({blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:100}),
 sendRawTransaction:async raw=>{
  sends++;const tx=Transaction.from(raw);assert.equal(tx.instructions.length,1);const ix=tx.instructions[0];
  assert(ix.programId.equals(TOKEN_PROGRAM_ID));assert.equal(ix.data[0],12);
  const amt=ix.data.readBigUInt64LE(1),source=ix.keys[0].pubkey.toBase58(),dest=ix.keys[2].pubkey.toBase58();
  assert.equal(dest,adminATA.toBase58());assert(balances.has(source));assert(balances.get(source)>=amt);
  balances.set(source,balances.get(source)-amt);adminTokens+=amt;
  return bs58.encode(tx.signature);
 },
 getSignatureStatuses:async()=>({value:[{err:null,confirmationStatus:'confirmed'}]}),
 getBlockHeight:async()=>1,
};
(async()=>{
 const src=fs.readFileSync('./dynamicTrade.ts','utf8');
 const tmp='dynamicTrade.multiaccount-audit-tmp.ts';
 fs.writeFileSync(tmp,src.replace('async function collectSolAndTokensFromTradingWallets(','export async function collectSolAndTokensFromTradingWallets('));
 let collect;try{collect=require('./'+tmp).collectSolAndTokensFromTradingWallets}finally{fs.unlinkSync(tmp)}
 const original=global.setTimeout;global.setTimeout=(fn,ms,...args)=>original(fn,Math.min(ms,2),...args);
 try{
  const result=await collect(admin,[wallet],mint.toBase58(),conn);
  assert.equal(result.tokenTransfersCompleted,true);assert.equal(result.solTransfersCompleted,true);
  assert.equal(adminTokens,1000n);assert.equal(balances.get(sources[0].toBase58()),0n);
  assert.equal(balances.get(sources[1].toBase58()),0n);assert.equal(sends,2);
  console.log('COLLECTOR_MULTISOURCE_PASS '+JSON.stringify({tokenAccountsRecovered:2,baseUnitsRecovered:adminTokens.toString(),signedReceipts:sends,liveBroadcasts:0}));
 }finally{global.setTimeout=original}
})().catch(e=>{console.error('COLLECTOR_MULTISOURCE_FAILED',e.stack||e);process.exitCode=1});
