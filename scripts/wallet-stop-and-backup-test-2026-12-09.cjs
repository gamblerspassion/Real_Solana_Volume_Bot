'use strict';
// Prove asynchronous wallet task drain and encrypted readback persistence.
// No bot trading starts, no real RPC and no user keys.
process.env.RPC_URL='https://offline.invalid';
process.env.DRY_RUN='true';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
(async()=>{
 const src=fs.readFileSync('./startTrading.ts','utf8');
 const marker='let activeTradingTasks: Promise<void>[] = [];';
 assert(src.includes(marker),'trading tasks must be tracked');
 const tmp='startTrading.wallet-drain-audit-tmp.ts';
 fs.writeFileSync(tmp,src.replace(marker,marker+'\nexport function _testSetWalletTasks(tasks: Promise<void>[]) {trackTradingTasks(tasks, {value:true});}'));
 let mod;try{mod=require('./'+tmp)}finally{fs.unlinkSync(tmp)}
 let finish;const task=new Promise(resolve=>{finish=resolve});
 mod._testSetWalletTasks([task]);
 let settled=false;const waiting=mod.waitForTradingSettlement().then(()=>{settled=true});
 await new Promise(r=>setTimeout(r,5));
 assert.equal(settled,false,'collector must wait while wallet swap is in flight');
 finish();await waiting;assert.equal(settled,true);
 let error=null;mod._testSetWalletTasks([Promise.reject(Error('TEST_PENDING_SWAP_FAILED'))]);
 try{await mod.waitForTradingSettlement()}catch(e){error=e.message}
 assert(error&&error.includes('tasks rejected'),'settlement failure must not be hidden');
 console.log('TRADING_DRAIN_PASS '+JSON.stringify({waitsForInflight:true,rejectionsSurfaced:true}));

 const runner=fs.readFileSync('./sessionRunner.ts','utf8');
 const signal=runner.slice(runner.indexOf("process.on('SIGTERM'"),runner.indexOf('// ── Main'));
 assert(signal.includes('requestShutdown()'));assert(!signal.includes('process.exit('));
 assert(runner.indexOf('await dynamicTrade(')<runner.lastIndexOf('await sellAllTokens()'));
 console.log('SESSION_STOP_CODE_PASS '+JSON.stringify({signalRequestsRecovery:true,noImmediateExit:true,sellAllAfterCollect:true}));
 const manager=fs.readFileSync('../lib/session-manager.ts','utf8');
 const statuses=fs.readFileSync('../lib/types.ts','utf8');
 assert(manager.includes("live.status = 'stopping'"));
 assert(manager.includes('No active trading process to collect funds'));
 assert(manager.includes("live.status === 'stopping'"));
 assert(statuses.includes("'stopping'"));
 console.log('DASHBOARD_STOP_STATUS_PASS '+JSON.stringify({pendingStatusTracked:true,missingProcessNotCompleted:true}));

 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'custody-backup-'));
 const oldKey=process.env.SESSION_ENCRYPTION_KEY,oldNode=process.env.NODE_ENV,oldDir=process.env.RECOVERY_DIR;
 try{
  process.env.SESSION_ENCRYPTION_KEY='d'.repeat(64);
  process.env.NODE_ENV='production';
  process.env.RECOVERY_DIR=dir;
  const {backupWalletsVerified,readRecoveryFile}=require('../lib/wallet-recovery');
  const rec={sessionId:'audit',userId:'audit-user',lap:0,role:'trading',publicKey:'FAKEPUBKEY',privateKey:'SYNTHETIC_ONLY_NOT_VALID_FOR_REAL_FUNDS',tokenAddress:'TOKEN',createdAt:'2026-12-09T00:00:00Z'};
  backupWalletsVerified([rec]);assert.equal(readRecoveryFile('audit-user')[0].privateKey,rec.privateKey);
  assert(!fs.readFileSync(path.join(dir,'audit-user.csv'),'utf8').includes(rec.privateKey));
  delete process.env.SESSION_ENCRYPTION_KEY;
  let rejected=false;try{backupWalletsVerified([{...rec,userId:'no-key'}])}catch{rejected=true}
  assert(rejected);assert(!fs.existsSync(path.join(dir,'no-key.csv')));
  console.log('VERIFIED_BACKUP_PASS '+JSON.stringify({encryptedDisk:true,roundTrip:true,productionNoKeyRejected:true}));
 }finally{
  if(oldKey===undefined)delete process.env.SESSION_ENCRYPTION_KEY;else process.env.SESSION_ENCRYPTION_KEY=oldKey;
  if(oldNode===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=oldNode;
  if(oldDir===undefined)delete process.env.RECOVERY_DIR;else process.env.RECOVERY_DIR=oldDir;
  fs.rmSync(dir,{recursive:true,force:true});
 }
})().catch(e=>{console.error('TASK_DRAIN_OR_BACKUP_FAILED',e.stack||e);process.exitCode=1});
