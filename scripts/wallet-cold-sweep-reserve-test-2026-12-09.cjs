'use strict';
process.env.RPC_URL='https://offline.invalid';process.env.DRY_RUN='false';
const assert=require('node:assert/strict');
const {Keypair,Transaction,SystemProgram}=require('@solana/web3.js');
const bs58=require('bs58');
const Wallet=require('./wallet.ts').default;
const {swapConfig}=require('./swapConfig.ts');
const {sweepToColdWallet}=require('./coldSweep.ts');
(async()=>{
 const admin=new Wallet(),cold=Keypair.generate().publicKey;
 swapConfig.COLD_WALLET_ADDRESS=cold.toBase58();
 swapConfig.COLD_WALLET_MIN_KEEP_SOL=.4;
 let attempts=0,sentLamports=null,sig=null;
 const conn={
   getBalance:async()=>1000000000,
   getLatestBlockhash:async()=>({blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:100}),
   sendRawTransaction:async raw=>{
     attempts++;
     const tx=Transaction.from(raw);
     assert.equal(tx.instructions.length,1);
     const ix=tx.instructions[0];
     assert(ix.programId.equals(SystemProgram.programId));
     assert(ix.keys[0].pubkey.equals(admin.keypair.publicKey));
     assert(ix.keys[1].pubkey.equals(cold));
     sentLamports=ix.data.readBigUInt64LE(4);
     sig=bs58.encode(tx.signature);return sig;
   },
   getSignatureStatuses:async ([q])=>{assert.equal(q,sig);return{value:[{err:null,confirmationStatus:'confirmed'}]}},
   getBlockHeight:async()=>1,
 };
 const amount=await sweepToColdWallet(admin,conn);
 assert.equal(attempts,1);
 assert(amount<.6);
 assert.equal(sentLamports,599950000n,'keep 0.4 SOL and reserve 50k lamports');
 swapConfig.COLD_WALLET_MIN_KEEP_SOL=-1;
 let rejected=false;try{await sweepToColdWallet(admin,conn)}catch(e){rejected=e.message.includes('minimum keep')}
 assert(rejected);assert.equal(attempts,1);
 console.log('COLD_SWEEP_LIVE_MODE_MOCK_PASS '+JSON.stringify({reserveLamports:50000,sweptLamports:sentLamports.toString(),attempts,realBroadcasts:0}));
})().catch(e=>{console.error('COLD_SWEEP_LIVE_MODE_MOCK_FAILED',e.stack||e);process.exitCode=1});
