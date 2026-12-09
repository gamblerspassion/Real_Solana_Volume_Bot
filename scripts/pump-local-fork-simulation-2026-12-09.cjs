'use strict';
// SIMULATION ONLY: a local Surfpool fork with synthetic wallet balances.
// Never calls sendTransaction/sendRawTransaction or a live trading endpoint.
const fs=require('node:fs');
const crypto=require('node:crypto');
const {Connection,Keypair,PublicKey,SystemProgram,TransactionMessage,VersionedTransaction}=require('@solana/web3.js');
const bs58=require('bs58');
const RaydiumSwap=require('./RaydiumSwap.ts').default;
const {verifySolQuotedPumpMarket}=require('./pumpMarketValidation.ts');
const LOCAL='http://127.0.0.1:8899';
const TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const CANDIDATES={
  curve:[
  {mint:'3xZSxnNt5Dmw4aRtV7VNgxWoyDnnfmgukMMMKehapump',pool:'45rhk1DoTgDJGxppcnMReDSwaNojnuP5Pn5SwPf8hDM3'},
  {mint:'4qVQGS7ebgknk1KuJi7RW9Fdtm1UKVUv54a63Uyvpump',pool:'HqPnjsw3reCfVQaqT7J1QmY94PML4r2hKZL9nTSkAvj3'},
  {mint:'BHxRieQC68b8WxAWLuXRhieDhpq184cBx9U4xKmFpump',pool:'BC1kHo4g41Bheh6CvocBduUXws97FxhxcxvvaTKz3mbv'}],
  amm:[
  {mint:'HLXa8TgMpY2Q3FCHDRHuYteAgF12H2aeSeweSr72pump',pool:'8J8PNi7n269rFdxzyWzKDqgdT24tfrz38LBU38okTwWQ'},
  {mint:'h649hRTwuLGWh68BzEq8EZqburVdLoiX8ckRcV3pump',pool:'J7SLUMCEDcFBZiXsJs2LzxNMhsW7Na4ywKEVLqyVhqvi'},
  {mint:'6kMqYEJd6wHjFer63KU27eEHpcZFbBYFrYAnmHCzNUXK',pool:'FBv49QbKSuHxQ1oAsM6eXepgr476usU9khyAbPStRYZo'}]
};
const results={date:new Date().toISOString(),mode:'local Surfpool mainnet fork with synthetic balances',realTrades:0,cases:[]};
function safe(e){return String(e?.message||e).slice(0,250)}
function emit(o){console.log('FORK_TEST '+JSON.stringify(o))}
async function localRpc(method,params){
  const response=await fetch(LOCAL,{method:'POST',headers:{'Content-Type':'application/json'},
    signal:AbortSignal.timeout(25000),body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  if(!response.ok)throw Error('Surfpool HTTP '+response.status);
  const j=await response.json();
  if(j.error)throw Error('Surfpool '+method+' '+JSON.stringify(j.error).slice(0,300));
  return j.result;
}
async function forkAccount(mint,owner){
  return localRpc('surfnet_setAccount',[owner,{lamports:3000000000,
    owner:SystemProgram.programId.toBase58(),data:'',executable:false}]);
}
async function selectMarket(conn,venue){
  for(const c of CANDIDATES[venue]){
    const poolInfo={type:'PumpSwap',mint:c.mint,
      dexId:venue==='curve'?'pumpfun':'pumpswap',pairAddress:c.pool};
    try{
      const verified=await verifySolQuotedPumpMarket(conn,c.mint,poolInfo);
      return {...c,poolInfo,stage:verified,venue};
    }catch(e){emit({phase:'market_validation',venue,mint:c.mint,status:'skipped',error:safe(e)})}
  }
  return null;
}
async function ensureTokenWallet(conn,wallet,mint){
  const mintAccount=await conn.getAccountInfo(new PublicKey(mint),'confirmed');
  if(!mintAccount)throw Error('mint not in streamed account state');
  const program=mintAccount.owner.toBase58();
  await localRpc('surfnet_setTokenAccount',[wallet,mint,{
    amount:100000000000,state:'initialized'
  },program]);
  return program;
}
function logsFor(logs){return (logs||[]).filter(x=>/Program log:|AnchorError|Error|failed|consumed|success|Instruction:/.test(x)).slice(-20).map(x=>x.slice(0,220))}
async function test(conn,market,action){
  const result={venue:market.venue,action,mint:market.mint,
    pool:market.pool,validatedStage:market.stage,transactionBuilt:false,
    localSimulation:false,localOnly:true,realTrades:0};
  try{
    const keypair=Keypair.generate();
    const publicKey=keypair.publicKey.toBase58();
    await forkAccount(market.mint,publicKey);
    result.fundedOnLocalFork=true;
    try{
      result.tokenProgram=await ensureTokenWallet(conn,publicKey,market.mint);
      result.syntheticTokensSet=true;
    }catch(e){result.syntheticTokensSet=false;result.tokenSetupError=safe(e)}
    const trader=new RaydiumSwap(LOCAL,bs58.encode(keypair.secretKey));
    const tx=await trader.buildTx(action,action==='buy'?0.01:100,
      market.mint,market.poolInfo,'PumpSwap',.05);
    result.transactionBuilt=true;
    result.envelopeSignerValid=tx.message.staticAccountKeys[0].equals(keypair.publicKey);
    result.bytes=tx.serialize().length;
    result.messageHash=crypto.createHash('sha256').update(tx.message.serialize()).digest('hex').slice(0,12);
    result.programIds=tx.message.compiledInstructions.map(i=>
      tx.message.staticAccountKeys[i.programIdIndex]?.toBase58()||'lookup').slice(0,22);
    // Surfpool mainnet fork: use a fresh LOCAL blockhash and a valid ephemeral
    // test signature. No transaction leaves this isolated simulator.
    const latest=await conn.getLatestBlockhash('confirmed');
    tx.message.recentBlockhash=latest.blockhash;
    tx.sign([keypair]);
    const response=await conn.simulateTransaction(tx,{
      sigVerify:true,replaceRecentBlockhash:false,commitment:'confirmed'
    });
    result.localSimulation=true;
    result.err=response.value.err;
    result.accepted=response.value.err===null;
    result.unitsConsumed=response.value.unitsConsumed;
    result.programLogs=logsFor(response.value.logs);
    result.targetProgramReached=result.programLogs.some(x=>
      x.includes(market.venue==='curve'?PUMP:AMM));
    result.slot=response.context.slot;
  }catch(e){result.error=safe(e)}
  results.cases.push(result);emit(result);
}
async function main(){
  const conn=new Connection(LOCAL,{commitment:'confirmed',confirmTransactionInitialTimeout:15000});
  const state=await localRpc('getHealth',[]);
  emit({phase:'fork_health',health:state});
  // Control test to distinguish a trade error from a broken fork simulator.
  try {
    const payer=Keypair.generate();
    await forkAccount('control',payer.publicKey.toBase58());
    const recipient=Keypair.generate().publicKey;
    const fresh=(await conn.getLatestBlockhash('confirmed')).blockhash;
    const msg=new TransactionMessage({payerKey:payer.publicKey,recentBlockhash:fresh,
      instructions:[SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:recipient,lamports:1000})]
    }).compileToV0Message();
    const control=new VersionedTransaction(msg);control.sign([payer]);
    const check=await conn.simulateTransaction(control,{sigVerify:true,replaceRecentBlockhash:false,commitment:'confirmed'});
    emit({phase:'local_rpc_canary',valid:check.value.err===null,err:check.value.err,
      logs:logsFor(check.value.logs)});
  }catch(e){emit({phase:'local_rpc_canary',valid:false,rpcError:safe(e)})}
  for(const venue of ['curve','amm']){
    const market=await selectMarket(conn,venue);
    if(!market){
      for(const action of ['buy','sell']){
        const r={venue,action,localSimulation:false,error:'No currently valid SOL-quoted market readable from fork'};
        results.cases.push(r);emit(r);
      }
      continue;
    }
    emit({phase:'market_validated',venue,mint:market.mint,pool:market.pool});
    for(const action of ['buy','sell'])await test(conn,market,action);
  }
  results.totals={
    cases:results.cases.length,
    built:results.cases.filter(r=>r.transactionBuilt).length,
    simulated:results.cases.filter(r=>r.localSimulation).length,
    accepted:results.cases.filter(r=>r.accepted===true).length,
    programReached:results.cases.filter(r=>r.targetProgramReached).length,
    broadcasts:0
  };
  fs.writeFileSync('pump-local-fork-summary.json',JSON.stringify(results,null,2));
  console.log('FORK_SUMMARY '+JSON.stringify(results.totals));
}
main().catch(e=>{emit({phase:'fatal',error:safe(e)});process.exitCode=1});
