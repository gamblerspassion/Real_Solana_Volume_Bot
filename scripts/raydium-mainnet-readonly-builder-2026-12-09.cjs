'use strict';
// Read current on-chain Raydium pool state, build and sign transactions with
// a disposable unfunded keypair, NEVER submit or simulate on mainnet.
// The SDK's actual buildTx methods for AMM/CLMM/CPMM are exercised.
process.env.DRY_RUN='false';
process.env.NODE_ENV='test';
process.env.RPC_URL=process.env.RAYDIUM_READ_RPC||'https://api.mainnet.solana.com';
process.env.RPC_URL_FALLBACK_1='https://api.mainnet-beta.solana.com';
process.env.PLATFORM_FEE_BPS='0';
const assert=require('node:assert/strict'),bs58=require('bs58'),axios=require('axios');
const {Keypair,Connection,VersionedTransaction,PublicKey}=require('@solana/web3.js');
const adapterMod=require('./RaydiumSwap.ts');
const RaydiumSwap=adapterMod.default;
const WSOL='So11111111111111111111111111111111111111112';
const USDC='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const programs={
 Standard:'AMM',
 Concentrated:'CLMM',
 StandardCpmm:'CPMM',
};
let attemptedBroadcasts=0;
for(const name of ['sendTransaction','sendRawTransaction','sendEncodedTransaction']){
 if(typeof Connection.prototype[name]==='function'){
  Connection.prototype[name]=function(){attemptedBroadcasts++;throw Error('LIVE_BROADCAST_FORBIDDEN')};
 }
}
(async()=>{
 const wallet=Keypair.generate();
 const ray=await RaydiumSwap.create(bs58.encode(wallet.secretKey));
 const response=await axios.get('https://api-v3.raydium.io/pools/info/mint',{
  params:{mint1:USDC,mint2:WSOL,poolType:'all',poolSortField:'liquidity',sortType:'desc',pageSize:100,page:1},
  timeout:15000
 });
 assert(response.data?.success===true,'Raydium pool API unavailable');
 const pools=response.data.data?.data||[];
 const byType={};
 for(const pool of pools){
  const type=programs[pool?.type];
  if(!type||byType[type])continue;
  if(![pool.mintA?.address,pool.mintB?.address].includes(USDC)||![pool.mintA?.address,pool.mintB?.address].includes(WSOL))continue;
  byType[type]=pool;
 }
 // Raydium's official CPMM demo provides a known SOL/USDC pool ID.
 // API's first liquidity-ranked page does not necessarily include all types.
 if(!byType.CPMM)byType.CPMM={id:'7JuwJuNU88gurFnyWeiyGKbFmExMWcmRZntn9imEzdny',
    type:'StandardCpmm',mintA:{address:USDC},mintB:{address:WSOL}};
 const results=[];
 for(const type of ['AMM','CLMM','CPMM']){
  const pool=byType[type];
  if(!pool){results.push({type,result:'POOL_NOT_RETURNED',txBuilt:false});continue}
  let error='',report=null;
  try{
   // 0.0005 SOL: enough to build a realistic exact-input swap without
   // requiring actual SOL because nothing is broadcast.
   const tx=await ray.buildTx('buy',.0005,USDC,pool,type,0.005);
   assert(tx instanceof VersionedTransaction);
   assert(tx.message.staticAccountKeys[0].equals(wallet.publicKey),'wrong fee payer');
   assert(tx.signatures[0].some(v=>v!==0),'missing fee payer signature');
   const serialized=tx.serialize();
   assert(serialized.length>150,'truncated transaction');
   report={type,result:'BUILT_SIGNED_LOCALLY',pool:pool.id,size:serialized.length,
     compiledInstructions:tx.message.compiledInstructions.length,txBuilt:true};
  }catch(e){error=e?.message||String(e);
   report={type,result:'BUILD_FAILED',pool:pool.id,error:error.slice(0,300),txBuilt:false};
  }
  results.push(report);
 }
 assert.equal(attemptedBroadcasts,0,'SDK tried to broadcast during build-only audit');
 console.log('RAYDIUM_READ_ONLY_BUILDER_RESULTS '+JSON.stringify({realSOL:0,transactionsBroadcast:0,poolsFromAPI:pools.length,results}));
 if(results.some(x=>x.result==='BUILD_FAILED'))process.exitCode=2;
 if(results.every(x=>!x.txBuilt))process.exitCode=3;
})().catch(e=>{console.error('RAYDIUM_READ_ONLY_BUILD_INFRA_FAILURE',e?.stack||e);process.exitCode=4});
