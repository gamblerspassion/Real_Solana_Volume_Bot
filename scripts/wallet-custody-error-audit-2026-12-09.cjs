'use strict';
// No live trading or transfers. An RPC mock always fails before any submission.
// Confirm whether the actual distribution function correctly propagates an error.
process.env.DRY_RUN='false';
process.env.RPC_URL='https://offline.invalid';
const assert=require('node:assert/strict');
const {Keypair,PublicKey}=require('@solana/web3.js');
const Wallet=require('./wallet.ts').default;
const {distributeTokens}=require('./utility.ts');
const admin=new Wallet(),dest=new Wallet(),mint=Keypair.generate().publicKey;
let attemptedSends=0;
const conn={
 getAccountInfo:async()=>{throw Error('TEST_RPC_UNAVAILABLE_BEFORE_TRANSFER')},
 getLatestBlockhash:async()=>{throw Error('TEST_NEVER_REQUEST_BLOCKHASH')},
 sendTransaction:async()=>{attemptedSends++;throw Error('FORBIDDEN_BROADCAST')},
 sendRawTransaction:async()=>{attemptedSends++;throw Error('FORBIDDEN_BROADCAST')},
};
(async()=>{
  let caught=null;
  let value;
  try{value=await distributeTokens(admin,new PublicKey(admin.publicKey),[dest],mint,12,6,conn)}
  catch(e){caught=String(e.message||e)}
  assert.equal(attemptedSends,0);
  const safe=!!caught;
  console.log('WALLET_AUDIT '+JSON.stringify({type:safe?'PASS':'UNSAFE_REPRODUCED',
    name:'token_distribution_rpc_error_propagation',caught,returned:typeof value,attemptedSends,liveTransactions:0}));
  console.log('WALLET_AUDIT_SUMMARY '+JSON.stringify({unsafeReproduced:safe?0:1,liveTransactions:0}));
  if(!safe)process.exitCode=1;
})().catch(e=>{console.error('WALLET_AUDIT_FATAL',e.stack||e);process.exitCode=1});
