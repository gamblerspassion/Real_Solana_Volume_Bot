'use strict';
// ACTUAL collector path with the network forced unavailable. No transaction
// signing, no broadcast, no live keys. SOL collection should still be attempted.
process.env.RPC_URL='https://offline.invalid';
process.env.DRY_RUN='false';
process.env.maxRetries='1';
const assert=require('node:assert/strict'),fs=require('node:fs');
const Wallet=require('./wallet.ts').default;
const Swap=require('./RaydiumSwap.ts').default;
const {Keypair}=require('@solana/web3.js');
const {swapConfig}=require('./swapConfig.ts');
const originalRead=Swap.prototype.getTokenBalance;
const originalTimeout=global.setTimeout;
(async()=>{
  const src=fs.readFileSync('./dynamicTrade.ts','utf8'),marker='async function collectSolAndTokensFromTradingWallets(';
  assert(src.includes(marker));
  const tmp='dynamicTrade.collector-outage-test.ts';
  fs.writeFileSync(tmp,src.replace(marker,'export '+marker));
  let collector;
  try{collector=require('./'+tmp).collectSolAndTokensFromTradingWallets}
  finally{fs.unlinkSync(tmp)}
  Swap.prototype.getTokenBalance=async()=>{throw Error('TEST_INJECTED_TOKEN_RPC_FAILURE')};
  global.setTimeout=(fn,delay,...args)=>originalTimeout(fn,Math.min(delay,2),...args);
  const a=new Wallet(),w=new Wallet(),mint=Keypair.generate().publicKey.toBase58();
  let balanceReads=0,networkSends=0;
  const conn={
    getBalance:async()=>{balanceReads++;return 0},
    sendTransaction:async()=>{networkSends++;throw Error('FORBIDDEN_BROADCAST')},
    sendRawTransaction:async()=>{networkSends++;throw Error('FORBIDDEN_BROADCAST')},
    getAccountInfo:async()=>{throw Error('UNEXPECTED_ACCOUNT_LOOKUP')}
  };
  const result=await collector(a,[w],mint,conn);
  assert.equal(result.tokenTransfersCompleted,false,'must not claim successful token recovery on RPC error');
  assert.equal(result.solTransfersCompleted,true,'must still independently attempt SOL recovery');
  assert(balanceReads>0,'SOL recovery check must execute');
  assert.equal(networkSends,0);
  console.log('COLLECTION_OUTAGE_PASS '+JSON.stringify({tokenRecoveryReported:false,solRecoveryChecked:true,balanceReads,networkSends,liveTrades:0}));
})().catch(e=>{console.error('COLLECTION_OUTAGE_FAIL',e.stack||e);process.exitCode=1}).finally(()=>{Swap.prototype.getTokenBalance=originalRead;global.setTimeout=originalTimeout});
