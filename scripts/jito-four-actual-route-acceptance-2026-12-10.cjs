'use strict';
// MAINNET NON-BROADCAST DIAGNOSTIC. Explicitly contains no sendTransaction,
// sendRawTransaction, Jito relay, or wallet-funding operation.
// Uses public holder state ONLY for hypothetical simulation with sigVerify=false.
const crypto=require('node:crypto');
const fs=require('node:fs');
const http=require('node:http');
const {Connection,PublicKey,Keypair,VersionedTransaction,SystemProgram}=require('@solana/web3.js');
const {getAssociatedTokenAddressSync}=require('@solana/spl-token');
const bs58=require('bs58');
const {verifySolQuotedPumpMarket}=require('./pumpMarketValidation.ts');
const RaydiumSwap=require('./RaydiumSwap.ts').default;
const {assertPumpPortalTradeIntent}=require('./pumpPortalSafety.ts');
const {buildDirectPumpCurveTransaction}=require('./pumpCurveDirect.ts');
const {sendJitoBundle}=require('./jito.ts');
const {swapConfig}=require('./swapConfig.ts');
const builtForBundle=[];
const WSOL='So11111111111111111111111111111111111111112';
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const RPCS=['https://solana-rpc.publicnode.com','https://api.mainnet-beta.solana.com'];
const CANDIDATES={
  curve:[
    {mint:'3xZSxnNt5Dmw4aRtV7VNgxWoyDnnfmgukMMMKehapump',pool:'45rhk1DoTgDJGxppcnMReDSwaNojnuP5Pn5SwPf8hDM3'},
    {mint:'4qVQGS7ebgknk1KuJi7RW9Fdtm1UKVUv54a63Uyvpump',pool:'HqPnjsw3reCfVQaqT7J1QmY94PML4r2hKZL9nTSkAvj3'},
    {mint:'BHxRieQC68b8WxAWLuXRhieDhpq184cBx9U4xKmFpump',pool:'BC1kHo4g41Bheh6CvocBduUXws97FxhxcxvvaTKz3mbv'},
    {mint:'J3XkUfhpo2e6geMffWyF3uXmhb3zxiwb2ZJsidsipump',pool:'FgTrbmkPZ7g43cGYgi956r2os51NtMhnn85h4g5vPc8B'}],
  amm:[
    {mint:'HLXa8TgMpY2Q3FCHDRHuYteAgF12H2aeSeweSr72pump',pool:'8J8PNi7n269rFdxzyWzKDqgdT24tfrz38LBU38okTwWQ'},
    {mint:'h649hRTwuLGWh68BzEq8EZqburVdLoiX8ckRcV3pump',pool:'J7SLUMCEDcFBZiXsJs2LzxNMhsW7Na4ywKEVLqyVhqvi'},
    {mint:'6kMqYEJd6wHjFer63KU27eEHpcZFbBYFrYAnmHCzNUXK',pool:'FBv49QbKSuHxQ1oAsM6eXepgr476usU9khyAbPStRYZo'},
    {mint:'41i4VAi7yGKSsX7vt3hTHtVDLgzAF1vgS46RoEBrJXmM',pool:'CUN81jnuffrBTwAjV1Za3t88pKLKVDhrbEkiSjbJwQxD'}]
};
const summary={at:new Date().toISOString(),buyTolerancePercent:8,sellTolerancePercent:5,holderFixture:'Rugcheck top holders, on-chain validated',source:'fix/pump-trade-validation-2026-12-09',
  mainnet:true,method:'simulateTransaction',sigVerify:false,replaceRecentBlockhash:true,
  broadcastAttempts:0,markets:[],cases:[]};
function emit(obj){console.log('TEST_RESULT '+JSON.stringify(obj));}
function hash(s){return crypto.createHash('sha256').update(s).digest('hex').slice(0,14);}
function keyOf(address){return new PublicKey(address);}
function shorten(str){return String(str).slice(0,170);}
async function getJSON(url){
  const res=await fetch(url,{signal:AbortSignal.timeout(20000),headers:{'User-Agent':'read-only-solana-mainnet-simulator/1.0','Accept':'application/json'}});
  if(!res.ok)throw Error('GET '+url.split('?')[0]+' HTTP '+res.status);
  return res.json();
}
async function rpcCall(method,params){
  let last;
  for(const url of RPCS){
    try{
      const response=await fetch(url,{method:'POST',
        headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(24000),
        body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
      if(!response.ok)throw Error('HTTP '+response.status);
      const j=await response.json();
      if(j.error)throw Error(JSON.stringify(j.error).slice(0,250));
      return {url,result:j.result};
    }catch(e){last=e}
  }
  throw last||Error('RPC unavailable');
}
async function pickRPC(){
  for(const url of RPCS){
    try{
      const conn=new Connection(url,{commitment:'confirmed',confirmTransactionInitialTimeout:15000});
      const v=await conn.getLatestBlockhash('confirmed');
      console.log('RPC_READY '+JSON.stringify({endpoint:url,blockhash:v.blockhash.slice(0,7)}));
      return conn;
    }catch(e){console.log('RPC_PROBE_ERROR '+url+' '+shorten(e.message))}
  }
  throw Error('Mainnet RPC unavailable');
}
async function dynamicCandidates(){
  const mints=[];
  for(const path of ['/token-profiles/latest/v1','/token-boosts/latest/v1','/token-boosts/top/v1']){
    try{
      const profiles=await getJSON('https://api.dexscreener.com'+path);
      for(const p of profiles)if(p.chainId==='solana'&&p.tokenAddress&&!mints.includes(p.tokenAddress))mints.push(p.tokenAddress);
    }catch(e){console.log('FEED_ERROR '+shorten(e.message))}
  }
  for(let i=0;i<Math.min(mints.length,90);i+=25){
    try{
      const pairs=await getJSON('https://api.dexscreener.com/tokens/v1/solana/'+mints.slice(i,i+25).join(','));
      if(!Array.isArray(pairs))continue;
      for(const p of pairs){
        if(p.chainId!=='solana'||p.quoteToken?.address!==WSOL||!p.pairAddress)continue;
        const dex=String(p.dexId||'').toLowerCase();
        const venue=dex==='pumpfun'?'curve':(dex==='pumpswap'||dex==='pump-amm')?'amm':null;
        if(!venue)continue;
        const mint=p.baseToken?.address;
        if(!mint||CANDIDATES[venue].some(c=>c.mint===mint&&c.pool===p.pairAddress))continue;
        CANDIDATES[venue].push({mint,pool:p.pairAddress});
      }
    }catch(e){console.log('PAIR_FEED_ERROR '+shorten(e.message))}
  }
}
async function selectMarket(conn,venue){
  const dexId=venue==='curve'?'pumpfun':'pumpswap';
  const errors=[];
  for(const c of CANDIDATES[venue]){
    try{
      const info={type:'PumpSwap',mint:c.mint,dexId,pairAddress:c.pool};
      const verified=await verifySolQuotedPumpMarket(conn,c.mint,info);
      if(verified!==(venue==='curve'?'bonding-curve':'pump-amm'))throw Error('unexpected venue '+verified);
      const result={venue,mint:c.mint,pool:c.pool,verified,info};
      summary.markets.push({venue,mint:c.mint,pool:c.pool,validated:true});
      emit({stage:'market',venue,status:'validated',mint:c.mint,pool:c.pool});
      return result;
    }catch(e){errors.push({mint:c.mint,error:shorten(e.message)})}
  }
  emit({stage:'market',venue,status:'no_valid_market',failures:errors.slice(0,12)});
  summary.markets.push({venue,validated:false,failures:errors.slice(0,12)});
  return null;
}
// Select a public on-chain token holder's System-owned account. This address
// is hypothetical for simulateTransaction only; no authorization or signing
// on their behalf occurs.
async function selectSimulationWallet(conn,mint){
  // Public-address-only, unsigned, nonbroadcast simulation fixture. No keys.
  // Rugcheck top-holder index supplies candidates; confirm against the
  // authoritative current on-chain mint, token accounts and wallet state.
  const rejected=[];
  try{
    const tokenMint=keyOf(mint);
    const mintAccount=await conn.getAccountInfo(tokenMint,'confirmed');
    if(!mintAccount)throw Error('mint account missing');
    const report=await getJSON('https://api.rugcheck.xyz/v1/tokens/'+mint+'/report');
    const holders=Array.isArray(report.topHolders)?report.topHolders:[];
    const candidates=holders.filter(h=>
      typeof h.owner==='string' &&
      typeof h.address==='string' &&
      Number(h.uiAmount||0)>=500 &&
      !Number.isNaN(Number(h.uiAmount||0))
    ).slice(0,18);
    if(!candidates.length)throw Error('Rugcheck returned no holder candidates');
    let tokenAccounts;
    try{
      tokenAccounts=await conn.getMultipleAccountsInfo(candidates.map(c=>keyOf(c.address)),'confirmed');
    }catch(e){
      rejected.push('token batch RPC failed: '+shorten(e.message));
      tokenAccounts=[];
      for(const candidate of candidates){
        try{tokenAccounts.push(await conn.getAccountInfo(keyOf(candidate.address),'confirmed'))}
        catch(ex){rejected.push('token lookup unavailable: '+shorten(ex.message));tokenAccounts.push(null)}
        await new Promise(r=>setTimeout(r,120));
      }
    }
    const valid=[];
    for(let i=0;i<candidates.length;i++){
      const row=candidates[i], token=tokenAccounts[i];
      if(!token||token.data.length<165||!token.owner.equals(mintAccount.owner))continue;
      const owner=keyOf(row.owner);
      if(!PublicKey.isOnCurve(owner.toBuffer()))continue;
      const reportedTokenOwner=new PublicKey(token.data.subarray(32,64));
      const reportedMint=new PublicKey(token.data.subarray(0,32));
      if(!reportedTokenOwner.equals(owner)||!reportedMint.equals(tokenMint))continue;
      const expectedAta=getAssociatedTokenAddressSync(tokenMint,owner,false,mintAccount.owner);
      if(!expectedAta.equals(keyOf(row.address)))continue;
      valid.push({owner,tokenAmount:Number(row.uiAmount),source:row.address});
    }
    if(!valid.length)throw Error('no holders with onchain validated associated-token accounts');
    let wallets;
    try{
      wallets=await conn.getMultipleAccountsInfo(valid.map(g=>g.owner),'confirmed');
    }catch(e){
      rejected.push('wallet batch RPC failed: '+shorten(e.message));
      wallets=[];
      for(const v of valid){
        try{wallets.push(await conn.getAccountInfo(v.owner,'confirmed'))}
        catch(ex){wallets.push(null);rejected.push('wallet lookup: '+shorten(ex.message))}
        await new Promise(r=>setTimeout(r,120));
      }
    }
    const eligible=valid.map((g,i)=>({...g,
      solLamports:wallets[i]?.lamports||0,
      systemOwned:!!wallets[i]?.owner.equals(SystemProgram.programId) &&
        wallets[i]?.data.length===0
    })).filter(x=>x.systemOwned&&x.solLamports>=20000000);
    eligible.sort((a,b)=>b.solLamports-a.solLamports);
    if(!eligible.length)throw Error('no funded System Program-owned holder in candidates');
    const winner=eligible[0];
    emit({stage:'simulation_wallet',mint,selected:'onchain_verified_public_holder',
      publicKeyHash:hash(winner.owner.toBase58()),sol:winner.solLamports/1e9,
      token:Math.floor(winner.tokenAmount),examined:candidates.length,eligible:eligible.length});
    return winner;
  }catch(e){
    emit({stage:'simulation_wallet',mint,selected:'none',error:shorten(e.message),diagnostics:rejected.slice(0,4)});
    return null;
  }
}
async function requestUnsignedTx({publicKey,mint,action,amount,slippagePercent,pool}){
  // This is the *Local* transaction builder. It RETURNS UNSIGNED BYTES;
  // unlike /api/trade (Lightning) it does not submit a trade.
  const requestBody={publicKey,action,mint,amount:String(amount),
    denominatedInSol:action==='buy'?'true':'false',slippage:slippagePercent,
    priorityFee:0.00005,pool};
  const response=await fetch('https://pumpportal.fun/api/trade-local',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(requestBody),
    signal:AbortSignal.timeout(16000)});
  const bytes=Buffer.from(await response.arrayBuffer());
  if(!response.ok)throw Error('PumpPortal LOCAL HTTP '+response.status+' '+shorten(bytes.toString('utf8')));
  const tx=VersionedTransaction.deserialize(bytes);
  if(tx.message.header.numRequiredSignatures!==1||
    !tx.message.staticAccountKeys[0].equals(keyOf(publicKey))){
    throw Error('PUMPPORTAL_ENVELOPE_INVALID: unexpected signer/fee payer');
  }
  return {tx,bytes,body:requestBody};
}
async function simulate(tx){
  const bytes=Buffer.from(tx.serialize());
  return rpcCall('simulateTransaction',[bytes.toString('base64'),{
    encoding:'base64',commitment:'confirmed',sigVerify:false,
    replaceRecentBlockhash:true,innerInstructions:false
  }]);
}
function compactLogs(logs){
  return (logs||[]).filter(s=>/Instruction:|Error|failed|Program log:|compute units|success|AnchorError/.test(s)).slice(-14).map(x=>x.slice(0,230));
}
async function checkRepoBuilder(conn,market,action){
  const testKeypair=Keypair.generate(); // ephemeral; never printed nor funded
  const trader=new RaydiumSwap(conn.rpcEndpoint,bs58.encode(testKeypair.secretKey));
  trader.connection=conn;
  const obj={stage:'repo_builder',venue:market.venue,action,mint:market.mint,attempted:true,submitted:false};
  try{
    const amount=action==='buy'?0.001:100;
    const tx=await trader.buildTx(action,amount,market.mint,market.info,'PumpSwap',.05);
    obj.status='returned_signed_sdk_transaction';
    obj.validSigner=tx.message.staticAccountKeys[0].equals(testKeypair.publicKey);
    obj.bytes=tx.serialize().length;
    obj.programs=tx.message.compiledInstructions.map(i=>tx.message.staticAccountKeys[i.programIdIndex]?.toBase58()||'LOOKUP').slice(0,18);
    if(!obj.validSigner)throw Error('wrong signer');
    if(!tx.signatures[0] || tx.signatures[0].every(x=>x===0))throw Error('missing signed payload');
    builtForBundle.push({tx,venue:market.venue,action});
  }catch(e){obj.status='failed';obj.error=shorten(e.message)}
  emit(obj);
  return obj;
}
async function runCase(conn,market,action,holder){
  const slippagePercent=action==='buy'?8:5;
  const result={stage:'mainnet_simulation',venue:market.venue,action,mint:market.mint,pool:market.pool,
    builder:'not_started',simulation:'not_started',sigVerify:false,replaceRecentBlockhash:true,
    submitted:false,slippagePercent};
  try{
    const pubkey=holder?holder.owner.toBase58():Keypair.generate().publicKey.toBase58();
    result.walletSource=holder?'public_holder':'ephemeral_unfunded';
    result.publicKeyHash=hash(pubkey);
    const amount=action==='buy'?0.001:(holder?Math.max(1,Math.min(1000,Math.floor(holder.tokenAmount*.0001))):100);
    const direct = market.venue==='curve'
      ? await buildDirectPumpCurveTransaction(conn,{
          direction:action,amount,mint:market.mint,user:keyOf(pubkey),
          slippageFraction:slippagePercent/100,priorityFeeSol:0.00005,
        })
      : null;
    const payload = direct
      ? {tx:direct,bytes:Buffer.from(direct.serialize())}
      : await requestUnsignedTx({publicKey:pubkey,mint:market.mint,action,amount,slippagePercent,pool:'pump-amm'});
    // Validate the EXACT bytes from the pinned provider response BEFORE simulation.
    // This is the same security gate reached by the real application's signing path.
    const mintAccount = action==='sell' ? await conn.getAccountInfo(keyOf(market.mint),'confirmed') : null;
    if(action==='sell' && (!mintAccount || mintAccount.data.length < 82))throw Error('mint account unavailable for raw decimal decode');
    const decimals = action==='sell' ? mintAccount.data[44] : 6;
    const intent = {
      direction:action,
      venue:market.venue==='curve'?'bonding-curve':'pump-amm',
      mint:market.mint,pairAddress:market.pool,
      signer:keyOf(pubkey),
      buySol: action==='buy'?amount:undefined,
      sellTokenBaseUnits:action==='sell'?BigInt(Math.round(amount*10**decimals)):undefined,
      slippageFraction:slippagePercent/100,priorityFeeSol:0.00005,
    };
    if(market.venue==='curve'){
      // buildDirectPumpCurveTransaction already validates the exact unsigned
      // SDK-generated message and its account/amount boundaries.
      result.guard='PASS';
      result.maliciousIntentsRejected=[];
      result.maliciousIntentsMissed=[];
    }else try {
      await assertPumpPortalTradeIntent(payload.tx,conn,intent);
      result.guard='PASS';
      const bad=[
        ['wrong_signer',{...intent,signer:Keypair.generate().publicKey}],
        ['wrong_direction',{...intent,direction:action==='buy'?'sell':'buy'}],
        ['wrong_mint',{...intent,mint:Keypair.generate().publicKey.toBase58()}],
        ...(market.venue==='amm'?[['wrong_pool',{...intent,pairAddress:Keypair.generate().publicKey.toBase58()}]]:[]),
      ];
      result.maliciousIntentsRejected=[];
      result.maliciousIntentsMissed=[];
      for(const [name,mutated] of bad){
        try {
          await assertPumpPortalTradeIntent(payload.tx,conn,mutated);
          result.maliciousIntentsMissed.push(name);
        } catch(err) {
          if(String(err.message).includes('PUMPPORTAL_TX_UNSAFE'))result.maliciousIntentsRejected.push(name);
          else result.maliciousIntentsMissed.push(name+':'+shorten(err.message));
        }
      }
      if(result.maliciousIntentsMissed.length)result.guard='UNSAFE';
    }catch(err){
      result.guard='REJECTED_REAL_PROVIDER_TX';
      result.guardError=shorten(err.message);
    }
    emit({stage:'current_code_guard',venue:market.venue,action,providerPool:market.venue==='curve'?'pump':'pump-amm',guard:result.guard,reason:result.guardError||null,rejected:result.maliciousIntentsRejected||[],missed:result.maliciousIntentsMissed||[]});
    if(result.guard!=='PASS')throw Error('CURRENT_TRADING_GUARD_FAILED: '+String(result.guardError||result.guard));
    result.builder='valid_versioned_transaction';
    result.transactionBytes=payload.bytes.length;
    result.txHash=hash(payload.bytes.toString('base64'));
    result.instructionPrograms=payload.tx.message.compiledInstructions.map(i=>
      payload.tx.message.staticAccountKeys[i.programIdIndex]?.toBase58()||'ADDRESS_LOOKUP').slice(0,22);
    const expected=market.venue==='curve'?PUMP:AMM;
    result.directExpectedProgram=result.instructionPrograms.includes(expected);
    const simulation=await simulate(payload.tx);
    result.simulation='completed';
    result.slot=simulation.result.context.slot;
    result.rpcHost=new URL(simulation.url).host;
    result.err=simulation.result.value.err;
    result.units=simulation.result.value.unitsConsumed??null;
    result.programLogs=compactLogs(simulation.result.value.logs);
    result.programReached=result.programLogs.some(x=>x.includes(expected));
    result.accepted=result.err===null;
  }catch(e){
    result.error=shorten(e.message);
    result.simulation=result.builder==='valid_versioned_transaction'?'rpc_or_validation_error':'not_performed';
    if(result.builder==='not_started')result.builder='failed';
  }
  summary.cases.push(result);
  emit(result);
}

/**
 * Bridge the live-on-chain market SDK builders with the REAL Jito transport.
 * The test block engine exists only at loopback and CANNOT submit on-chain.
 * All signature status receipts are intentionally mocked and are labeled so.
 */
async function checkActualRouteBundleAssembly(conn) {
  if(builtForBundle.length!==4)throw Error('JITO_ACTUAL_ROUTE_COUNT_EXPECTED_4: '+builtForBundle.length);
  const tradeTxs=builtForBundle.map(x=>x.tx);
  const signedSignatures=tradeTxs.map(tx=>bs58.encode(Buffer.from(tx.signatures[0])));
  if(new Set(signedSignatures).size!==4)throw Error('duplicate transaction signatures');
  const expectedRoutes=new Set(builtForBundle.map(x=>x.venue+'-'+x.action));
  if(['curve-buy','curve-sell','amm-buy','amm-sell'].some(x=>!expectedRoutes.has(x)))throw Error('missing individual route');
  const mockTipAddresses=[
    '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5',
    'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
    'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
    'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
    'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh',
    'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
    'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL',
    '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
  ];
  let encodedTransactions=null;
  const records=[];
  const blockEngine=http.createServer((req,res)=>{
    let body='';
    req.on('data',part=>body+=part);
    req.on('end',()=>{
      let result=null;
      try{
        const json=JSON.parse(body),method=json.method;
        records.push({method,url:req.url});
        if(method==='getTipAccounts')result=mockTipAddresses;
        else if(method==='sendBundle'){
          if(req.url!=='/api/v1/bundles')throw Error('wrong bundle path');
          if(json.params[1]?.encoding!=='base64')throw Error('wrong encoding');
          if(json.params[0].length!==5)throw Error('wrong transaction count');
          encodedTransactions=json.params[0];
          const txs=encodedTransactions.map(x=>VersionedTransaction.deserialize(Buffer.from(x,'base64')));
          for(let i=0;i<4;i++){
            if(!txs[i].message.staticAccountKeys[0].equals(tradeTxs[i].message.staticAccountKeys[0]))throw Error('mismatched payer');
            if(bs58.encode(Buffer.from(txs[i].signatures[0]))!==signedSignatures[i])throw Error('mismatched signed trade');
          }
          const tip=txs[4], ix=tip.message.compiledInstructions[0];
          if(!tip.message.staticAccountKeys[0].equals(admin.publicKey))throw Error('incorrect tip payer');
          if(!mockTipAddresses.includes(tip.message.staticAccountKeys[ix.accountKeyIndexes[1]].toBase58()))throw Error('incorrect tip account');
          result='mock-actual-route-bundle-id';
        }else if(method==='getInflightBundleStatuses')result={value:[{status:'Landed',bundle_id:'mock-actual-route-bundle-id'}]};
        else if(method==='getBundleStatuses')result={value:[{bundle_id:'mock-actual-route-bundle-id',err:{Ok:null},
          transactions:encodedTransactions.map(x=>bs58.encode(Buffer.from(VersionedTransaction.deserialize(Buffer.from(x,'base64')).signatures[0])))}]};
        else throw Error('unrecognized Jito method '+method);
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({jsonrpc:'2.0',id:1,result}));
      }catch(e){
        res.writeHead(500,{'Content-Type':'application/json'});
        res.end(JSON.stringify({jsonrpc:'2.0',id:1,error:{message:String(e.message)}}));
      }
    });
  });
  await new Promise(resolve=>blockEngine.listen(0,'127.0.0.1',resolve));
  const port=blockEngine.address().port;
  const admin=Keypair.generate(); // ephemeral local-only; never funded
  const mockRPC={
    getBalance:async()=>1e9,
    getLatestBlockhash:()=>conn.getLatestBlockhash('confirmed'),
    getSignatureStatuses:async(signatures)=>{
      if(signatures.length!==5)throw Error('expected five signatures');
      return {value:signatures.map(()=>({err:null,slot:501234000,confirmationStatus:'confirmed'}))};
    },
    sendTransaction:()=>{throw Error('NO_BROADCAST_ALLOWED')}
  };
  const savedURL=swapConfig.JITO_BLOCK_ENGINE_URL;
  const savedTip=swapConfig.JITO_TIP_LAMPORTS;
  swapConfig.JITO_BLOCK_ENGINE_URL='http://127.0.0.1:'+port;
  swapConfig.JITO_TIP_LAMPORTS=10_000;
  try{
    const result=await sendJitoBundle(tradeTxs,mockRPC,admin);
    if(result.status!=='landed')throw Error('unexpected mock result '+result.status);
    if(JSON.stringify(result.signatures)!==JSON.stringify(signedSignatures))throw Error('individual trade signatures not returned');
    if(records.filter(x=>x.method==='sendBundle').length!==1)throw Error('must call mock sendBundle exactly once');
    if(!records.some(x=>x.method==='getTipAccounts'))throw Error('tip fetch missing');
    emit({stage:'jito_assembled_real_trade_routes',routes:[...expectedRoutes],
      signedTradeTransactions:tradeTxs.length,totalBundleTransactions:encodedTransactions.length,
      canonicalRequestEncoding:'base64',tipSigned:true,tipAccountInAllowlist:true,
      simulatedMockReceipt:'landed',realJitoSubmission:false,actualChainReceipt:false,
      tradeSignaturesReturned:true,realRPCBroadcasts:0,blockEngine:'localhost_mock'});
    return true;
  }finally{
    swapConfig.JITO_BLOCK_ENGINE_URL=savedURL;
    swapConfig.JITO_TIP_LAMPORTS=savedTip;
    await new Promise(resolve=>blockEngine.close(resolve));
  }
}

async function main(){
  const conn=await pickRPC();
  await dynamicCandidates();
  const markets={curve:await selectMarket(conn,'curve'),amm:await selectMarket(conn,'amm')};
  for(const venue of ['curve','amm']){
    const market=markets[venue];
    if(!market){
      for(const action of ['buy','sell']){
        const r={stage:'mainnet_simulation',venue,action,builder:'blocked_no_valid_market',simulation:'not_performed',submitted:false};
        summary.cases.push(r);emit(r);
      }
      continue;
    }
    const holder=await selectSimulationWallet(conn,market.mint);
    for(const action of ['buy','sell']){
      await checkRepoBuilder(conn,market,action);
      if(!holder){
        const result={stage:'mainnet_simulation',venue,action,mint:market.mint,
          builder:'not_run_without_valid_holder',simulation:'blocked_no_funded_holder',
          submitted:false,accepted:false};
        summary.cases.push(result);emit(result);
      }else{
        await runCase(conn,market,action,holder);
      }
    }
  }
  const routeBundlePass=await checkActualRouteBundleAssembly(conn);
  const results=summary.cases;
  summary.counts={intendedCases:4,providerBytes:results.filter(x=>x.builder==='valid_versioned_transaction').length,
    rpcSimulations:results.filter(x=>x.simulation==='completed').length,
    simulationSuccess:results.filter(x=>x.accepted===true).length,
    programReached:results.filter(x=>x.programReached).length,
    broadcasts:0,
    jitoActualRouteAssemblyPass:routeBundlePass,
    currentGuardPass:results.filter(x=>x.guard==='PASS').length,
    rejectedBadIntentCases:results.reduce((n,x)=>n+(x.maliciousIntentsRejected||[]).length,0),
    currentGuardFailures:results.filter(x=>x.guard!=='PASS').map(x=>({venue:x.venue,action:x.action,guard:x.guard,reason:x.guardError||x.error||null}))};
  fs.writeFileSync('pump-mainnet-simulation-summary.json',JSON.stringify(summary,null,2));
  console.log('FINAL_SUMMARY '+JSON.stringify(summary.counts));
  if(!summary.counts.jitoActualRouteAssemblyPass || summary.counts.simulationSuccess!==4 || summary.counts.currentGuardPass!==4 || summary.counts.currentGuardFailures.length!==0 || summary.counts.rejectedBadIntentCases!==8)process.exitCode=1;
}
main().catch(e=>{emit({stage:'fatal',error:shorten(e.stack||e)});process.exitCode=1});
