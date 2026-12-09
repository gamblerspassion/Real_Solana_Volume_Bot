'use strict';
// Isolated audit of ACTUAL bot wallet functions. DRY_RUN prevents all sending;
// Connection calls are forbidden and no real keys/funds are used.
process.env.DRY_RUN='true';process.env.RPC_URL='https://offline.invalid';
process.env.PLATFORM_FEE_BPS='0';
process.env.SESSION_ENCRYPTION_KEY='1'.repeat(64);
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Keypair,PublicKey}=require('@solana/web3.js');
const Wallet=require('./wallet.ts').default;
const {swapConfig}=require('./swapConfig.ts');
const sim=require('./RaydiumSwap.ts');
const u=require('./utility.ts');
const token=Keypair.generate().publicKey;
const mint=token.toBase58();
const admin=new Wallet();const wallets=[new Wallet(),new Wallet()];
const rpc=new Proxy({}, {get:(_t,p)=>{throw Error('FORBIDDEN_RPC_CALL: '+String(p))}});
const {encrypt}=require('./sessionEncryption.ts');
let problems=0,passed=0;
function emit(type,name,data){console.log('WALLET_AUDIT '+JSON.stringify({type,name,...data}));if(type==='UNSAFE_REPRODUCED')problems++;if(type==='PASS')passed++}
function totalSol(w){return w.reduce((s,x)=>s+sim.getSimSolBalance(x.publicKey),0)}
(async()=>{
  // Exercise actual SOL/token distribution and private token+SOL collector:
  // expose one unexported function in an isolated ephemeral runner copy only.
  const source=fs.readFileSync('./dynamicTrade.ts','utf8');
  const marker='async function collectSolAndTokensFromTradingWallets(';
  assert(source.includes(marker));
  const tmpSource='dynamicTrade.wallet-audit-tmp.ts';
  fs.writeFileSync(tmpSource,source.replace(marker,'export '+marker));
  let collector;
  try{collector=require('./'+tmpSource).collectSolAndTokensFromTradingWallets;}
  finally{fs.unlinkSync(tmpSource)}
  assert.equal(typeof collector,'function');

  swapConfig.PLATFORM_FEE_BPS=0;
  swapConfig.DIST_JITTER_PERCENT=0;
  sim.setSimSolBalance(admin.publicKey,2.0);
  sim.setSimTokenBalance(admin.publicKey,mint,300);
  for(const w of wallets){sim.setSimSolBalance(w.publicKey,0);sim.setSimTokenBalance(w.publicKey,mint,0)}
  const before=totalSol([admin,...wallets]);
  const funding=await u.distributeSol(admin,wallets,1.0,rpc);
  assert.equal(funding.successWallets.length,2);
  await u.distributeTokens(admin,new PublicKey(admin.publicKey),wallets,token,200,6,rpc);
  assert.equal(sim.getSimTokenBalance(wallets[0].publicKey,mint),100);
  assert.equal(sim.getSimTokenBalance(wallets[1].publicKey,mint),100);
  const result=await collector(admin,wallets,mint,rpc);
  assert.deepEqual(result,{tokenTransfersCompleted:true,solTransfersCompleted:true});
  assert.equal(sim.getSimTokenBalance(admin.publicKey,mint),300);
  assert(Math.abs(totalSol([admin,...wallets])-before)<1e-9);
  emit('PASS','dry_run_distribution_and_collection_round_trip',{wallets:2,solConserved:true,tokensConserved:true,allRealBroadcasts:0});

  // Failure 1: dry-run sendSol can mint simulated balance by clamping sender at 0.
  sim.setSimSolBalance(admin.publicKey,0.1);
  sim.setSimSolBalance(wallets[0].publicKey,0);
  const initial=totalSol([admin,wallets[0]]);
  let prevented=false;
  try{await u.sendSol(admin,new PublicKey(wallets[0].publicKey),0.2,rpc)}catch{prevented=true}
  const minted=totalSol([admin,wallets[0]])-initial;
  emit(prevented&&Math.abs(minted)<1e-10?'PASS':'UNSAFE_REPRODUCED','insufficient_sol_transfer',{prevented,mintedSol:minted});

  // Failure 2: dry-run token distribution can mint simulated token balances.
  sim.setSimTokenBalance(admin.publicKey,mint,10);
  for(const w of wallets)sim.setSimTokenBalance(w.publicKey,mint,0);
  let tokenPrevented=false;
  try{await u.distributeTokens(admin,new PublicKey(admin.publicKey),wallets,token,20,6,rpc)}catch{tokenPrevented=true}
  const tokensAfter=sim.getSimTokenBalance(admin.publicKey,mint)+wallets.reduce((s,w)=>s+sim.getSimTokenBalance(w.publicKey,mint),0);
  emit(tokenPrevented&&tokensAfter<=10?'PASS':'UNSAFE_REPRODUCED','insufficient_token_transfer',{prevented:tokenPrevented,totalTokensAfter:tokensAfter,initialTokens:10});

  // Failure 3: platform fee transferred even though no wallet can reach floor.
  const feeWallet=new PublicKey(swapConfig.PLATFORM_FEE_WALLET);
  swapConfig.PLATFORM_FEE_BPS=150;swapConfig.DIST_JITTER_PERCENT=0;
  sim.setSimSolBalance(admin.publicKey,1.0);
  sim.setSimSolBalance(feeWallet.toBase58(),0);
  const none=await u.distributeSol(admin,wallets,.001,rpc);
  const feeReceived=sim.getSimSolBalance(feeWallet.toBase58());
  emit(feeReceived===0?'PASS':'UNSAFE_REPRODUCED','fee_charged_without_funding',{walletsFunded:none.successWallets.length,feeReceivedSol:feeReceived});

  // Failure 4: previous trading wallets disappear from session on append.
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wallet-audit-'));
  try{
    const sessionFile=path.join(dir,'test_session.json');
    const oldWallet=new Wallet(),newWallet=new Wallet();
    fs.writeFileSync(sessionFile,JSON.stringify({
      admin:{number:0,address:admin.publicKey,privateKey:encrypt(admin.privateKey)},
      wallets:[{number:1,address:oldWallet.publicKey,privateKey:encrypt(oldWallet.privateKey)}],
      tokenAddress:mint,poolKeys:{},tokenName:'AUDIT',timestamp:new Date().toISOString()
    }));
    assert.equal(await u.appendWalletsToSession([newWallet],sessionFile),true);
    const saved=JSON.parse(fs.readFileSync(sessionFile,'utf8'));
    const retained=JSON.stringify(saved).includes(oldWallet.publicKey);
    emit(retained?'PASS':'UNSAFE_REPRODUCED','retired_wallet_key_remains_recoverable',{oldWalletRetained:retained,newWalletActive:saved.wallets[0].address===newWallet.publicKey});
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
  // Actual cold-wallet sweep logic, still DRY_RUN and no RPC/broadcast.
  const coldWallet=Keypair.generate().publicKey;
  const coldSweep=require('./coldSweep.ts');
  swapConfig.COLD_WALLET_ADDRESS=coldWallet.toBase58();
  swapConfig.COLD_WALLET_MIN_KEEP_SOL=0.4;
  swapConfig.COLD_WALLET_SWEEP_EVERY_N_LAPS=1;
  sim.setSimSolBalance(admin.publicKey,1.0);
  sim.setSimSolBalance(coldWallet.toBase58(),0);
  const coldAmount=await coldSweep.sweepToColdWallet(admin,rpc);
  const coldSafe=Math.abs(coldAmount-0.6)<1e-8 &&
    Math.abs(sim.getSimSolBalance(admin.publicKey)-0.4)<1e-8 &&
    Math.abs(sim.getSimSolBalance(coldWallet.toBase58())-0.6)<1e-8 &&
    coldSweep.shouldSweepOnLap(1)===true;
  emit(coldSafe?'PASS':'UNSAFE_REPRODUCED','cold_wallet_sweep_conserves_sol',{sweptSol:coldAmount,adminSol:sim.getSimSolBalance(admin.publicKey),coldSol:sim.getSimSolBalance(coldWallet.toBase58())});
  swapConfig.COLD_WALLET_ADDRESS=admin.publicKey;
  const selfSweep=await coldSweep.sweepToColdWallet(admin,rpc);
  emit(selfSweep===0?'PASS':'UNSAFE_REPRODUCED','cold_wallet_self_sweep_rejected',{selfSweep});
  console.log('WALLET_AUDIT_SUMMARY '+JSON.stringify({passed,unsafeReproduced:problems,liveTransactions:0}));
  if(problems>0)process.exitCode=1;
})().catch(e=>{console.error('WALLET_AUDIT_FATAL',e?.stack||e);process.exitCode=1});
