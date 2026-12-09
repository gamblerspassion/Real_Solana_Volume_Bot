'use strict';
// Executes actual live-mode distributor against an in-memory, no-network
// fake RPC. No private user keys, no broadcast to any Solana node.
process.env.RPC_URL='https://offline.invalid';process.env.DRY_RUN='false';
const assert=require('node:assert/strict');
const bs58=require('bs58');
const {Keypair,Transaction}=require('@solana/web3.js');
const {TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync}=require('@solana/spl-token');
const Wallet=require('./wallet.ts').default;
const {distributeTokens}=require('./utility.ts');
const mint=Keypair.generate().publicKey,admin=new Wallet(),recipients=[new Wallet(),new Wallet()];
const sourceKeys=[Keypair.generate().publicKey,Keypair.generate().publicKey];
const sourceAmounts=new Map([[sourceKeys[0].toBase58(),400n],[sourceKeys[1].toBase58(),600n]]);
const destinationAccounts=new Map(recipients.map(w=>[getAssociatedTokenAddressSync(mint,w.keypair.publicKey,false,TOKEN_2022_PROGRAM_ID).toBase58(),{owner:w.keypair.publicKey,amount:0n}]));
let sends=0,sentUnits=0n,signatures=[],tokenProgramSeen=true;
function acc(mintKey,ownerKey,amount) {
 const b=Buffer.alloc(165);mintKey.toBuffer().copy(b,0);ownerKey.toBuffer().copy(b,32);b.writeBigUInt64LE(amount,64);b[108]=1;
 return{data:b,owner:TOKEN_2022_PROGRAM_ID,lamports:1000000,executable:false,rentEpoch:0};
}
const mintB=Buffer.alloc(82);mintB[44]=6;mintB[45]=1;
const mkMint=()=>({data:mintB,owner:TOKEN_2022_PROGRAM_ID,lamports:1000000,executable:false,rentEpoch:0});
const conn={
 getAccountInfo:async pubkey=>{
   const addr=pubkey.toBase58();
   if(addr===mint.toBase58())return mkMint();
   const dest=destinationAccounts.get(addr);
   if(dest)return acc(mint,dest.owner,dest.amount);
   return null;
 },
 getTokenAccountsByOwner:async(owner,filter)=>{
   assert.equal(filter.programId.toBase58(),TOKEN_2022_PROGRAM_ID.toBase58());
   if(owner.toBase58()!==admin.publicKey)return{value:[]};
   return{value:sourceKeys.map(a=>({pubkey:a,account:acc(mint,admin.keypair.publicKey,sourceAmounts.get(a.toBase58()))}))};
 },
 getLatestBlockhash:async()=>({blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:999}),
 sendRawTransaction:async raw=>{
   sends++;
   const tx=Transaction.from(raw);
   assert.equal(tx.instructions.length,1);
   const ix=tx.instructions[0];
   if(!ix.programId.equals(TOKEN_2022_PROGRAM_ID))tokenProgramSeen=false;
   assert.equal(ix.data[0],12,'TransferChecked opcode');
   const amount=ix.data.readBigUInt64LE(1);
   assert.equal(ix.data[9],6,'must use real mint decimals');
   const source=ix.keys[0].pubkey.toBase58(),target=ix.keys[2].pubkey.toBase58();
   assert(sourceAmounts.has(source),'transfer must originate from actual admin source account');
   assert(destinationAccounts.has(target),'must target valid recipient associated account');
   assert(sourceAmounts.get(source)>=amount,'no overdraft');
   sourceAmounts.set(source,sourceAmounts.get(source)-amount);
   destinationAccounts.get(target).amount+=amount;
   sentUnits+=amount;
   const sig=bs58.encode(tx.signature);signatures.push(sig);return sig;
 },
 getSignatureStatuses:async sigs=>{assert(signatures.includes(sigs[0]));return{value:[{err:null,confirmationStatus:'confirmed'}]}},
 getBlockHeight:async()=>1,
};
(async()=>{
 await distributeTokens(admin,admin.keypair.publicKey,recipients,mint,.001,6,conn);
 assert.equal(sentUnits,1000n);
 assert.equal(sends,3,'one recipient must be sourced from TWO admin accounts');
 assert.equal(sourceAmounts.get(sourceKeys[0].toBase58()),0n);
 assert.equal(sourceAmounts.get(sourceKeys[1].toBase58()),0n);
 assert.deepEqual([...destinationAccounts.values()].map(x=>x.amount),[500n,500n]);
 assert(tokenProgramSeen);
 console.log('REAL_DISTRIBUTOR_MOCK_PASS '+JSON.stringify({program:'Token-2022',sources:2,recipients:2,signedTransfers:sends,recipientUnits:[...destinationAccounts.values()].map(x=>x.amount.toString()),broadcastsToRealRPC:0}));
})().catch(e=>{console.error('REAL_DISTRIBUTOR_MOCK_FAILED',e.stack||e);process.exitCode=1});
