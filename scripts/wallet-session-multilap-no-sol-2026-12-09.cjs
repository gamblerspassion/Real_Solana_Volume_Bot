'use strict';
/**
 * FULL SESSION lifecycle proof on REAL production modules:
 * 3 consecutive synthetic trading laps, buys/sells, wallet collection,
 * verified encrypted backup, archived key retention, wallet rotation,
 * token/SOL redistribution, stop-after-collect.
 * Absolutely no RPC transfers, mainnet SOL, or on-chain trades.
 */
const scenario=process.env.OFFLINE_LIFECYCLE_CASE||'happy';
if(!['happy','early_shutdown','swap_unknown','backup_failure','storage_failure','jito_gate','low_collected_sol','partial_sol'].includes(scenario))throw Error('Invalid scenario');
process.env.NODE_ENV='test';
process.env.DRY_RUN='true';
process.env.RPC_URL='https://offline.invalid';
process.env.PLATFORM_FEE_BPS='0';
process.env.COLD_WALLET_SWEEP_EVERY_N_LAPS='0';
process.env.JITO_ENABLED=scenario==='jito_gate'?'true':'false';
process.env.TRADE_DURATION_MAKER_MS='750';
process.env.buyDuration='140';
process.env.sellDuration='400';
process.env.loopInterval='1200';
process.env.LAP_DURATION_JITTER_PERCENT='0';
process.env.DIST_JITTER_PERCENT='0';
process.env.SIM_INITIAL_SOL='0.001';
process.env.SIM_TOKEN_DECIMALS='6';
process.env.SIM_TOKEN_PRICE_SOL='0.000001';
process.env.DUST_HOLDER_PERCENT='0';
process.env.SESSION_ENCRYPTION_KEY='3'.repeat(64);
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'bot-real-multilap-'));
process.env.SESSION_DIR=path.join(temp,'sessions');
process.env.RECOVERY_DIR=path.join(temp,'recovery');
fs.mkdirSync(process.env.SESSION_DIR,{recursive:true});
const {Connection,PublicKey,Keypair}=require('@solana/web3.js');
const {swapConfig}=require('./swapConfig.ts');
const Wallet=require('./wallet.ts').default;
const {saveSession,distributeSol,distributeTokens}=require('./utility.ts');
const sim=require('./RaydiumSwap.ts');
const {backupWalletsVerified,readRecoveryFile}=require('../lib/wallet-recovery.ts');
// Fail the test if ANY unexpected external HTTP or Solana RPC is attempted.
const externalRequests=[];
global.fetch=async(url)=>{
 const u=String(url);
 if(u.startsWith('https://api.dexscreener.com/latest/dex/tokens/'))
   return {json:async()=>({pairs:[{baseToken:{name:'Synthetic Test',symbol:'TST'}}]})};
 externalRequests.push(u);
 throw Error('OFFLINE_NETWORK_FORBIDDEN: '+u.slice(0,150));
};
const pool=require('./pool-keys.ts');pool.getPoolInfoForToken=async()=>null;
const {dynamicTrade,setLapEventCallback,setWalletBackupCallback}=require('./dynamicTrade.ts');
const {requestShutdown,isShutdownRequested}=require('./shutdown.ts');
const originalSetTimeout=global.setTimeout;
global.setTimeout=function(callback,ms,...args){return originalSetTimeout(callback,Math.max(1,Math.min(70,Math.floor((ms||0)*0.025))),...args)};
const sessionId='test-multilap-2026-12-09';
const userId='test-offline-user';
const mint=Keypair.generate().publicKey.toBase58();
const admin=new Wallet(),initial=[new Wallet(),new Wallet()];
const backup=(wallets,lap)=>backupWalletsVerified(wallets.map(w=>({
 sessionId,userId,lap,role:lap===0&&w===admin?'admin':'trading',
 publicKey:w.publicKey,privateKey:w.privateKey,
 tokenAddress:mint,createdAt:new Date().toISOString()
})));
let laps=[],snapshots=[],rotated=[],sessionPath=path.join(process.env.SESSION_DIR,sessionId+'_session.json');
setLapEventCallback(event=>{
 laps.push(event);
 const file=JSON.parse(fs.readFileSync(sessionPath,'utf8'));
 snapshots.push({
  lap:event.lap,
  active:file.wallets.map(w=>w.address),
  archived:(file.archivedWallets||[]).map(w=>w.address),
  tokenCollected:event.totalTokensCollected,
  solCollected:event.totalSolCollected
 });
 if(scenario==='storage_failure' && event.lap===1)fs.unlinkSync(sessionPath);
 if(scenario==='happy' && event.lap>=3)requestShutdown();
});
setWalletBackupCallback((wallets,lap)=>{
 if(scenario==='backup_failure')throw Error('INJECTED_RECOVERY_BACKUP_UNAVAILABLE');
 backup(wallets,lap);rotated.push({lap,addresses:wallets.map(w=>w.publicKey)});
});
(async()=>{try{
 const seeded=.95;
 sim.setSimSolBalance(admin.publicKey,seeded);
 sim.setSimTokenBalance(admin.publicKey,mint,1000);
 const saved=await saveSession(admin,initial,process.env.SESSION_DIR,'Synthetic Test',new Date().toISOString(),mint,null,sessionId+'_session.json');
 assert(saved,'initial session persistence');
 backup([admin,...initial],0);
 const distribution=await distributeSol(admin,initial,.12,new Connection(process.env.RPC_URL));
 assert.equal(distribution.successWallets.length,2,'both initial wallets funded');
 await distributeTokens(admin,new PublicKey(admin.publicKey),initial,new PublicKey(mint),200,6,new Connection(process.env.RPC_URL));
 assert.equal(sim.getSimTokenBalance(initial[0].publicKey,mint),100);
 assert.equal(sim.getSimTokenBalance(initial[1].publicKey,mint),100);
 // Keep no false initial SOL on trading wallets: full session must only use
 // balances that distributor accounted for.
 if(scenario==='low_collected_sol')swapConfig.RENT_EXEMPT_SWAP_FEE=0.25;
 if(scenario==='partial_sol'){
  Math.random=()=>0.5; // ensure two new wallets for the partial-funding case
  const utility=require('./utility.ts');
  utility.distributeSol=async(_admin,wallets,_amount,_connection)=>({
   successWallets:wallets.slice(0,1)
  });
 }
 const flag={value:true};
 if(scenario==='swap_unknown'){
  const originalSwap=sim.default.prototype.swap;
  sim.default.prototype.swap=async function(direction,amount,...rest){
   if(direction==='buy' && this.keypair.publicKey.toBase58()===initial[0].publicKey){
    throw Error('SWAP_OUTCOME_UNKNOWN: INJECTED_ACK_LOSS_AND_UNKNOWN_RECEIPT');
   }
   return originalSwap.call(this,direction,amount,...rest);
  };
 }
 if(scenario==='early_shutdown')originalSetTimeout(()=>requestShutdown(),10);
 let runtimeFailure='';
 try{
  await dynamicTrade(admin,initial,mint,'INCREASE_MAKERS_VOLUME',
    new Connection(process.env.RPC_URL),new Date().toISOString(),
    'SyntheticTest',flag,1,sessionId+'_session.json');
 }catch(e){runtimeFailure=e.message||String(e)}
 if(scenario!=='happy'){
  const expected={
   early_shutdown:null,
   swap_unknown:'Unable to drain trading tasks before wallet collection',
   backup_failure:'Wallet recovery backup failed before distribution',
   storage_failure:'Failed to persist newly generated wallet keys',
   jito_gate:'Jito bundle simulation is not offline-safe',
   low_collected_sol:null,
   partial_sol:'Partial SOL distribution'
  }[scenario];
  if(expected)assert(runtimeFailure.includes(expected), 'Expected '+expected+'; got '+runtimeFailure);
  else assert.equal(runtimeFailure,'','early stop must collect without error');
  if(scenario==='low_collected_sol'){
   assert.equal(laps.length,1,'initial cycle must collect before stopping');
   assert.equal(rotated.length,0,'no token transfer to an unfunded new wallet');
   assert(sim.getSimTokenBalance(admin.publicKey,mint)>800,'collected unsold tokens must remain in admin');
   assert(initial.every(w=>sim.getSimTokenBalance(w.publicKey,mint)===0),'retiring wallets have no unsold tokens');
   assert.equal(runtimeFailure,'','not enough SOL is a clean stop');
  }else if(scenario==='early_shutdown'){
   assert(isShutdownRequested());assert.equal(laps.length,1);assert.equal(rotated.length,0);
   assert(sim.getSimSolBalance(admin.publicKey)>.94,'funded SOL must return before stop');
   assert(sim.getSimTokenBalance(admin.publicKey,mint)>=1000,'funded tokens returned');
  }else if(scenario==='swap_unknown'||scenario==='jito_gate'){
   assert.equal(laps.length,0,'no lap reported completed after swap failure');
   assert.equal(rotated.length,0);
  }else{
   assert.equal(laps.length,1,'collection succeeded before next-round failure');
   assert(sim.getSimSolBalance(initial[0].publicKey)<=.001,'retiring wallet collected before failure');
  }
  if(scenario==='partial_sol'){
   assert.equal(rotated.length,1,'new wallets must have been created before simulated partial funding');
   const file=JSON.parse(fs.readFileSync(sessionPath,'utf8'));
   assert.equal(file.wallets.length,2,'both wallets persisted despite only one reported funded');
   for(const wallet of file.wallets)assert(readRecoveryFile(userId).some(x=>x.publicKey===wallet.address));
  }
  const backups=readRecoveryFile(userId);
  assert(backups.length>=3,'original wallet keys recoverable');
  assert.equal(externalRequests.length,0,'forbidden network: '+externalRequests.join(','));
  assert.equal(flag.value,false,'all trading stopped');
  console.log('FULL_SYNTHETIC_FAILURE_HANDLING_PASS '+JSON.stringify({
   scenario,completedLaps:laps.length,rotations:rotated.length,
   runtimeFailure:runtimeFailure.slice(0,160),originalKeysBackedUp:true,
   externalRequests:0,actualSol:0,realTrades:0
  }));
  return;
 }
 assert(isShutdownRequested(),'session stops only after third completed collection');
 assert.equal(laps.length,3,'three actual dynamicTrade laps must complete');
 assert.deepEqual(laps.map(x=>x.lap),[1,2,3]);
 assert(rotated.length>=2,'2 wallet rotation transitions');
 assert(rotated.every(r=>r.addresses.every(a=>!initial.some(w=>w.publicKey===a))),'no old wallet recycled');
 assert(laps.every(l=>l.totalSolCollected>0&&l.totalTokensCollected>0),'every lap collected SOL and tokens');
 const persisted=JSON.parse(fs.readFileSync(sessionPath,'utf8'));
 assert(persisted.archivedWallets.length>=initial.length);
 const all=[...(persisted.wallets||[]),...(persisted.archivedWallets||[]),...(persisted.holderWallets||[]),persisted.admin];
 const distinct=new Set(all.map(w=>w.address));
 assert.equal(distinct.size,all.length,'all active and archived wallet keys unique');
 const bs58=require('bs58'),{decrypt}=require('./sessionEncryption.ts');
 for(const w of all){
  assert.equal(Keypair.fromSecretKey(bs58.decode(decrypt(w.privateKey))).publicKey.toBase58(),w.address);
  assert(!fs.readFileSync(sessionPath,'utf8').includes(decrypt(w.privateKey)),'no plaintext keys on disk');
 }
 const recovered=readRecoveryFile(userId);
 assert(recovered.length>=5,'recovery backup includes original and rotated wallet keys');
 for(const w of all){
  assert(recovered.some(x=>x.publicKey===w.address&&x.privateKey===decrypt(w.privateKey)),
   'every current/archived wallet exists in durable recovery backup: '+w.address);
 }
 assert.equal(externalRequests.length,0,'no forbidden HTTP/RPC transport attempted: '+externalRequests.join(','));
 assert.equal(flag.value,false,'trading loop flags no longer active at stop');
 const finalSol=sim.getSimSolBalance(admin.publicKey);
 const finalToken=sim.getSimTokenBalance(admin.publicKey,mint);
 assert(Number.isFinite(finalSol)&&finalSol>0);
 assert(Number.isFinite(finalToken)&&finalToken>0);
 console.log('FULL_SYNTHETIC_LIFECYCLE_PASS '+JSON.stringify({
  completedLaps:laps.length,
  rotations:rotated.length,
  archivedWalletKeys:persisted.archivedWallets.length,
  currentWalletKeys:persisted.wallets.length,
  backupRecords:recovered.length,
  allKeysDecryptAndMatch:true,
  tokenAndSolRecoveredEachLap:true,
  finalAdminTestSol:Number(finalSol.toFixed(7)),
  finalAdminTestTokens:Number(finalToken.toFixed(3)),
  noNetworkRequests:true,actualSol:0,actualTrades:0
 }));
}finally{
 global.setTimeout=originalSetTimeout;
 fs.rmSync(temp,{recursive:true,force:true});
 process.exitCode=process.exitCode||0;
 // The real stdin readline from startTrading.ts can keep Node alive in CI.
 originalSetTimeout(()=>process.exit(process.exitCode),5);
}})().catch(e=>{
 console.error('FULL_SYNTHETIC_LIFECYCLE_FAILED',e.stack||e);
 process.exitCode=1;
 originalSetTimeout(()=>process.exit(1),5);
});
