'use strict';
/* Mainnet READ-ONLY Raydium SDK transaction construction + simulateTransaction.
   NO execute(), sendTransaction(), sendRawTransaction(), sendEncodedTransaction(),
   secret keys, wallet signing or Jito relay. Public funded holder state is
   a hypothetical simulation fixture ONLY, with sigVerify:false. */
const fs=require('node:fs'),crypto=require('node:crypto');
const {Connection,PublicKey,SystemProgram,VersionedTransaction}=require('@solana/web3.js');
const BN=require('bn.js'),Decimal=require('decimal.js');
const {Raydium,TxVersion,PoolUtils,CurveCalculator}=require('@raydium-io/raydium-sdk-v2');
const WSOL='So11111111111111111111111111111111111111112';
const USDC='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const PROGRAMS={AMM:'675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8',
CLMM:'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK',
CPMM:'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C'};
const API='https://api-v3.raydium.io';
const RPC=process.env.RPC_URL||'https://solana-rpc.publicnode.com';
const out={at:new Date().toISOString(),rpc:RPC,mainnet:true,method:'simulateTransaction',
broadcastAttempts:0,signaturesVerified:false,accountsMutated:false,markets:[],wallet:null,cases:[]};
function hash(s){return crypto.createHash('sha256').update(s).digest('hex').slice(0,12)}
function log(o){console.log('RESULT '+JSON.stringify(o))}
function short(e){return String(e?.message||e).slice(0,220)}
async function getJson(url){const r=await fetch(url,{signal:AbortSignal.timeout(18000)});
 if(!r.ok)throw Error('HTTP '+r.status+' '+url.split('?')[0]);
 return r.json();}
async function findPools(){
 let found=[];
 const urls=[];
 for(const [a,b] of [[USDC,WSOL],[WSOL,USDC]]){
  for(let page=1;page<=4;page++)urls.push(API+'/pools/info/mint?mint1='+a+'&mint2='+b+'&poolType=all&poolSortField=liquidity&sortType=desc&pageSize=100&page='+page);
 }
 for(const url of urls){try{const r=await getJson(url);const arr=r?.data?.data||[];
  if(Array.isArray(arr))found.push(...arr);
 }catch(e){log({stage:'api_pool_list_error',error:short(e)})}}
 const types={Standard:'AMM',Concentrated:'CLMM',StandardCpmm:'CPMM'};
 const good=found.filter(p=>{
  const a=p?.mintA?.address,b=p?.mintB?.address,t=types[p?.type];
  return t&&PROGRAMS[t]===p.programId&&((a===WSOL&&b===USDC)||(a===USDC&&b===WSOL))
     &&typeof p.id==='string';
 });
 const unique=new Map();
 for(const t of Object.keys(PROGRAMS)){
  const picks=good.filter(p=>types[p.type]===t).sort((a,b)=>(b.tvl||b.liquidity||0)-(a.tvl||a.liquidity||0));
  if(picks.length)unique.set(t,picks[0]);
 }
 log({stage:'pools',all:found.length,eligible:good.length,byType:found.reduce((a,p)=>{a[p.type]=(a[p.type]||0)+1;return a},{}),selected:[...unique.entries()].map(([type,p])=>({type,id:p.id,program:p.programId}))});
 for(const [type,p] of unique)out.markets.push({type,pool:p.id,program:p.programId,mints:[p.mintA.address,p.mintB.address]});
 return unique;
}
async function findHolder(conn){
 // No indexed getTokenLargestAccounts RPC call: public nodes throttle that method.
 // Rugcheck provides discovery candidates; every relevant balance/owner is
 // independently verified on-chain before using an address as a simulation
 // fixture. No private keys, signing authority, or broadcast operations.
 try{
  const report=await getJson('https://api.rugcheck.xyz/v1/tokens/'+USDC+'/report');
  const entries=Array.isArray(report?.topHolders)?report.topHolders:[];
  log({stage:'holder_candidates',count:entries.length});
  for(const row of entries.slice(0,18)){
   try{
    if(!row.owner||!row.address)continue;
    const owner=new PublicKey(row.owner);
    if(!PublicKey.isOnCurve(owner.toBuffer()))continue;
    const account=await conn.getParsedAccountInfo(new PublicKey(row.address),'confirmed');
    const info=account.value?.data?.parsed?.info;
    if(info?.mint!==USDC||info?.owner!==owner.toBase58()||Number(info.tokenAmount?.uiAmount||0)<3)continue;
    const state=await conn.getAccountInfo(owner,'confirmed');
    if(!state||!state.owner.equals(SystemProgram.programId)||state.lamports<30000000||state.data.length)continue;
    log({stage:'holder',status:'found',holderHash:hash(owner.toBase58()),sol:state.lamports/1e9,usdc:Number(info.tokenAmount.uiAmount)});
    out.wallet={status:'funded_public_holder',ownerHash:hash(owner.toBase58()),sol:state.lamports/1e9,usdc:Number(info.tokenAmount.uiAmount)};
    return owner;
   }catch(e){log({stage:'holder_candidate_rejected',error:short(e)})}
  }
 }catch(e){log({stage:'holder_lookup_error',error:short(e)})}
 out.wallet={status:'not_found_using_ephemeral_unfunded_fixture'};
 const {Keypair}=require('@solana/web3.js');
 return Keypair.generate().publicKey;
}
function resultLog(program,logs){return (logs||[]).filter(l=>l.includes(program)||/failed|Error|Instruction:/.test(l)).slice(-16).map(l=>l.slice(0,200))}
async function build(r,info,type,direction){
 const isBuy=direction==='buy',inputMint=isBuy?WSOL:USDC,amountIn=new BN(isBuy?300000:1000000),slippage=isBuy?.08:.05;
 const budget={units:600000,microLamports:50000};
 if(type==='AMM'){
  const {poolInfo,poolKeys}=await r.liquidity.getPoolInfoFromRpc({poolId:info.id});
  const {minAmountOut}=r.liquidity.computeAmountOut({poolInfo,mintIn:inputMint,mintOut:isBuy?USDC:WSOL,amountIn,slippage});
  return (await r.liquidity.swap({poolInfo:info,poolKeys,amountIn,amountOut:minAmountOut,fixedSide:'in',inputMint,txVersion:TxVersion.V0,computeBudgetConfig:budget})).transaction;
 }
 if(type==='CLMM'){
  const {poolInfo,poolKeys,computePoolInfo,tickData}=await r.clmm.getPoolInfoFromRpc(info.id);
  const epochInfo=await r.fetchEpochInfo();
  const {minAmountOut,remainingAccounts}=PoolUtils.computeAmountOut({poolInfo:computePoolInfo,tickArrayCache:tickData[info.id],
   baseMint:new PublicKey(inputMint),epochInfo,amountIn,slippage,priceLimit:new Decimal(0),catchLiquidityInsufficient:false});
  return (await r.clmm.swap({poolInfo,poolKeys,inputMint,amountIn,amountOutMin:minAmountOut.amount,remainingAccounts,
   observationId:new PublicKey(poolKeys.observationId),ownerInfo:{useSOLBalance:true},txVersion:TxVersion.V0,computeBudgetConfig:budget})).transaction;
 }
 const {poolInfo,poolKeys,rpcData}=await r.cpmm.getPoolInfoFromRpc(info.id);
 const baseIn=inputMint===poolInfo.mintA.address;
 const quote=CurveCalculator.swapBaseInput(amountIn,baseIn?rpcData.baseReserve:rpcData.quoteReserve,
  baseIn?rpcData.quoteReserve:rpcData.baseReserve,
  rpcData.configInfo.tradeFeeRate,rpcData.configInfo.creatorFeeRate,rpcData.configInfo.protocolFeeRate,
  rpcData.configInfo.fundFeeRate,rpcData.enableCreatorFee);
 return (await r.cpmm.swap({poolInfo,poolKeys,inputAmount:amountIn,swapResult:quote,slippage,baseIn,
  txVersion:TxVersion.V0,computeBudgetConfig:budget})).transaction;
}
async function main(){
 const conn=new Connection(RPC,{commitment:'confirmed'});
 for(const method of ['sendTransaction','sendRawTransaction','sendEncodedTransaction','sendAndConfirmTransaction']){
  conn[method]=()=>{out.broadcastAttempts++;throw Error('FORBIDDEN_BROADCAST_'+method)};
 }
 await conn.getLatestBlockhash('confirmed');
 const pools=await findPools();
 const wallet=await findHolder(conn);
 const r=await Raydium.load({owner:wallet,connection:conn,cluster:'mainnet',
  disableFeatureCheck:true,disableLoadToken:true,blockhashCommitment:'confirmed'});
 await r.account.fetchWalletTokenAccounts();
 for(const type of ['AMM','CLMM','CPMM']){
  for(const direction of ['buy','sell']){
   const data={type,direction,market:pools.get(type)?.id||null,build:false,simulated:false,err:'not_run',units:null};
   try{
    if(!pools.has(type))throw Error('No valid real SOL/USDC pool of this type');
    const tx=await build(r,pools.get(type),type,direction);
    if(!(tx instanceof VersionedTransaction))throw Error('SDK returned no V0 transaction');
    if(!tx.message.staticAccountKeys[0]?.equals(wallet))throw Error('Unexpected fee payer');
    data.build=true;data.bytes=tx.serialize().length;
    const resp=await conn.simulateTransaction(tx,{sigVerify:false,replaceRecentBlockhash:true,commitment:'confirmed'});
    data.simulated=true;data.err=resp.value.err;data.units=resp.value.unitsConsumed;
    data.logs=resultLog(PROGRAMS[type],resp.value.logs);
    data.programReached=data.logs.some(l=>l.includes(PROGRAMS[type]));
    data.passed=data.err===null&&data.programReached;
   }catch(e){data.error=short(e)}
   out.cases.push(data);log({stage:'simulation',...data});
  }
 }
 out.counts={intended:6,built:out.cases.filter(c=>c.build).length,simulated:out.cases.filter(c=>c.simulated).length,
  accepted:out.cases.filter(c=>c.passed).length,broadcasts:out.broadcastAttempts};
 fs.writeFileSync('raydium-mainnet-summary.json',JSON.stringify(out,null,2));
 console.log('FINAL_SUMMARY '+JSON.stringify(out.counts));
}
main().catch(e=>{console.error('FATAL',short(e));fs.writeFileSync('raydium-mainnet-summary.json',JSON.stringify(out,null,2));process.exitCode=1});
