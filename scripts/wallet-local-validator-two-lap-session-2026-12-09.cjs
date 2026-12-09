'use strict';
/**
 * Two full on-chain CUSTODY rounds on an isolated localhost Solana validator.
 * Real SOL + classic/Token-2022 transfers, REAL session persistence,
 * REAL wallet rotation, but no simulated or live DEX execution.
 */
process.env.NODE_ENV='test';
process.env.DRY_RUN='false';
process.env.JITO_ENABLED='false';
process.env.PLATFORM_FEE_BPS='0';
process.env.COLD_WALLET_SWEEP_EVERY_N_LAPS='0';
process.env.DUST_HOLDER_PERCENT='0';
process.env.DIST_JITTER_PERCENT='0';
process.env.TRADE_DURATION_MAKER_MS='500';
process.env.SESSION_ENCRYPTION_KEY='6'.repeat(64);
process.env.RPC_URL=process.env.CUSTODY_TEST_RPC||'http://127.0.0.1:8899';
if(process.env.RPC_URL!=='http://127.0.0.1:8899')throw Error('This test strictly requires localhost Solana');
const tokenVariant=process.env.CUSTODY_TEST_TOKEN_PROGRAM||'classic';
if(!['classic','2022'].includes(tokenVariant))throw Error('Unsupported token variant');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),bs58=require('bs58');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'solana-2lap-e2e-'));
process.env.SESSION_DIR=path.join(temp,'session');
process.env.RECOVERY_DIR=path.join(temp,'recovery');
process.env.CUSTODY_JOURNAL_DIR=path.join(temp,'journal');
fs.mkdirSync(process.env.SESSION_DIR,{recursive:true});
process.env.BOT_SESSION_ID='onchain_two_lap_'+tokenVariant;
const {Connection,Keypair,PublicKey,LAMPORTS_PER_SOL}=require('@solana/web3.js'),spl=require('@solana/spl-token');
const program=tokenVariant==='2022'?spl.TOKEN_2022_PROGRAM_ID:spl.TOKEN_PROGRAM_ID;
const connection=new Connection(process.env.RPC_URL,'confirmed');
const Wallet=require('./wallet.ts').default;
const {saveSession,distributeSol,distributeTokens}=require('./utility.ts');
const {readRecoveryFile,backupWalletsVerified}=require('../lib/wallet-recovery.ts');
const {listCustodyJournal}=require('./custodyJournal.ts');
const pool=require('./pool-keys.ts');pool.getPoolInfoForToken=async()=>null;
// Only the DEX scheduler is replaced by a deterministic no-swap stub.
// dynamicTrade/collection/distribution/persistence use the exact bot code.
const scheduling=require('./startTrading.ts');
let beginLaps=[];
scheduling.startTrading=async(flag,wallets)=>{
 assert.equal(flag.value,true);
 beginLaps.push(wallets.map(w=>w.publicKey));
};
scheduling.waitForTradingSettlement=async()=>{};
scheduling.listenForPauseCommand=()=>{};
const {dynamicTrade,setLapEventCallback,setWalletBackupCallback}=require('./dynamicTrade.ts');
const {requestShutdown,isShutdownRequested}=require('./shutdown.ts');
const originalTimeout=global.setTimeout;
global.setTimeout=(cb,ms,...args)=>originalTimeout(cb,Math.min(65,Math.max(1,Math.floor((ms||0)*.025))),...args);
const userId='test-local-user';
const sessionId=process.env.BOT_SESSION_ID;
const sessionName=sessionId+'_session.json';
const sessionPath=path.join(process.env.SESSION_DIR,sessionName);
const admin=new Wallet(),initial=[new Wallet(),new Wallet()];
const backup=(list,lap)=>backupWalletsVerified(list.map(w=>({
 userId,sessionId,lap,role:w.publicKey===admin.publicKey?'admin':'trading',
 publicKey:w.publicKey,privateKey:w.privateKey,tokenAddress:mint.toBase58(),createdAt:new Date().toISOString()
})));
let mint,laps=[],rotations=[];
setLapEventCallback(event=>{laps.push(event);if(event.lap>=2)requestShutdown()});
setWalletBackupCallback((list,lap)=>{backup(list,lap);rotations.push(list.map(w=>w.publicKey))});
const spin=async(key,min)=>{
 for(let i=0;i<40;i++){
  const balance=await connection.getBalance(key,'confirmed');
  if(balance>=min)return;
  await new Promise(r=>originalTimeout(r,300));
 }
 throw Error('Local validator air drop not credited');
};
(async()=>{try{
 await connection.requestAirdrop(admin.keypair.publicKey,1500000000);
 await spin(admin.keypair.publicKey,1200000000);
 const mintKey=Keypair.generate();
 mint=await spl.createMint(connection,admin.keypair,admin.keypair.publicKey,null,6,mintKey,undefined,program);
 const adminAta=await spl.getOrCreateAssociatedTokenAccount(connection,admin.keypair,mint,admin.keypair.publicKey,false,undefined,undefined,program);
 await spl.mintTo(connection,admin.keypair,mint,adminAta.address,admin.keypair,300000000n,[],undefined,program);
 const saved=await saveSession(admin,initial,process.env.SESSION_DIR,
  'Test OnChain',new Date().toISOString(),mint.toBase58(),null,sessionName);
 assert(saved);
 backup([admin,...initial],0);
 const funded=await distributeSol(admin,initial,.12,connection);
 assert.equal(funded.successWallets.length,2);
 await distributeTokens(admin,admin.keypair.publicKey,initial,mint,200,6,connection);
 for(const wallet of initial){
  const ata=await spl.getAssociatedTokenAddress(mint,wallet.keypair.publicKey,false,program);
  assert.equal((await spl.getAccount(connection,ata,undefined,program)).amount,100000000n);
 }
 const flag={value:true};
 await dynamicTrade(admin,initial,mint.toBase58(),'INCREASE_MAKERS_VOLUME',connection,
  new Date().toISOString(),'TestOnChain',flag,1,sessionName);
 assert(isShutdownRequested()&&flag.value===false);
 assert.deepEqual(laps.map(x=>x.lap),[1,2]);
 assert.equal(rotations.length,1);
 assert.equal(beginLaps.length,2);
 assert(beginLaps[0].every(a=>initial.some(w=>w.publicKey===a)));
 assert(beginLaps[1].every(a=>rotations[0].includes(a)));
 assert(beginLaps[1].every(a=>!beginLaps[0].includes(a)));
 const finalTokens=(await spl.getAccount(connection,adminAta.address,undefined,program)).amount;
 assert.equal(finalTokens,300000000n,'all originally minted tokens returned to admin');
 const savedFile=JSON.parse(fs.readFileSync(sessionPath,'utf8'));
 assert(savedFile.archivedWallets.length>=2);
 const recovery=readRecoveryFile(userId);
 const {decrypt}=require('./sessionEncryption.ts');
 const wallets=[savedFile.admin,...savedFile.wallets,...savedFile.archivedWallets];
 for(const w of wallets){
  const privateKey=decrypt(w.privateKey);
  assert.equal(Keypair.fromSecretKey(bs58.decode(privateKey)).publicKey.toBase58(),w.address);
  assert(recovery.some(b=>b.publicKey===w.address&&b.privateKey===privateKey),'wallet key missing from backup');
 }
 for(const old of initial){
  const ata=await spl.getAssociatedTokenAddress(mint,old.keypair.publicKey,false,program);
  assert.equal((await spl.getAccount(connection,ata,undefined,program)).amount,0n);
 }
 for(const current of savedFile.wallets){
  const ata=await spl.getAssociatedTokenAddress(mint,new PublicKey(current.address),false,program);
  assert.equal((await spl.getAccount(connection,ata,undefined,program)).amount,0n);
 }
 const journal=listCustodyJournal();
 assert(journal.length>=14);
 assert(journal.every(x=>x.state==='confirmed'));
 console.log('REAL_LOCAL_TWO_LAP_SESSION_PASS '+JSON.stringify({
  tokenProgram:tokenVariant,completedLaps:2,rotations:1,
  originalAndRotatedWalletsConfirmed:true,
  totalRecoveredBaseUnits:finalTokens.toString(),expectedBaseUnits:'300000000',
  onchainCustodyReceipts:journal.length,
  backupRecords:recovery.length,allReceiptsConfirmed:true,allKeysRecoverable:true,
  realDexTrades:0,mainnetSol:0,mainnetBroadcasts:0
 }));
}finally{
 global.setTimeout=originalTimeout;
 fs.rmSync(temp,{recursive:true,force:true});
 originalTimeout(()=>process.exit(process.exitCode||0),20);
}})().catch(e=>{
 console.error('REAL_LOCAL_TWO_LAP_SESSION_FAILED',e.stack||e);
 process.exitCode=1;
 originalTimeout(()=>process.exit(1),20);
});
