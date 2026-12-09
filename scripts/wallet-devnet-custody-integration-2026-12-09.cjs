'use strict';
// ISOLATED TEST NETWORK ONLY: disposable test wallets and synthetic SPL token.
// When CUSTODY_TEST_RPC is localhost, all transfers stay on the local validator.
process.env.DRY_RUN='false';
const network=process.env.CUSTODY_TEST_NETWORK || 'devnet';
process.env.RPC_URL=process.env.CUSTODY_TEST_RPC || 'https://api.devnet.solana.com';
if(!/^http:\/\/127\.0\.0\.1:8899$/.test(process.env.RPC_URL) && !/^https:\/\/api\.devnet\.solana\.com$/.test(process.env.RPC_URL)){throw Error('Unsafe test RPC: only localhost validator or public Devnet allowed')}
process.env.PLATFORM_FEE_BPS='0';
process.env.SESSION_ENCRYPTION_KEY='f'.repeat(64);
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Connection,Keypair,LAMPORTS_PER_SOL}=require('@solana/web3.js');
const spl=require('@solana/spl-token');
const tokenProgramLabel=process.env.CUSTODY_TEST_TOKEN_PROGRAM || 'classic';
if(!['classic','2022'].includes(tokenProgramLabel))throw Error('Unsupported test token program');
const tokenProgram=tokenProgramLabel==='2022'?spl.TOKEN_2022_PROGRAM_ID:spl.TOKEN_PROGRAM_ID;
const Wallet=require('./wallet.ts').default;
const {distributeSol,distributeTokens}=require('./utility.ts');
const {swapConfig}=require('./swapConfig.ts');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'devnet-custody-'));
process.env.CUSTODY_JOURNAL_DIR=path.join(dir,'journal');
process.env.BOT_SESSION_ID='disposable_devnet_2026_12_09';
const connection=new Connection(process.env.RPC_URL,{commitment:'confirmed',confirmTransactionInitialTimeout:60000});
function sleep(ms){return new Promise(r=>setTimeout(r,ms))}
async function confirmAirdrop(wallet){
 let signature;
 try{signature=await connection.requestAirdrop(wallet.keypair.publicKey,1.5*LAMPORTS_PER_SOL)}
 catch(err){
  if(network==='local')throw err;
  console.log('DEVNET_INFRA_BLOCKED '+JSON.stringify({phase:'airdrop',reason:String(err.message||err).slice(0,300),trades:0,mainnetTransfers:0}));
  return false;
 }
 for(let i=0;i<24;i++){
  try{
   const b=await connection.getBalance(wallet.keypair.publicKey,'confirmed');
   if(b>1*LAMPORTS_PER_SOL)return true;
  }catch(e){if(i>=23)throw e}
  await sleep(2000);
 }
 if(network==='local')throw Error('Local validator airdrop confirmation failed');
 console.log('DEVNET_INFRA_BLOCKED '+JSON.stringify({phase:'airdrop_confirmation',signature,reason:'balance not credited',trades:0,mainnetTransfers:0}));
 return false;
}
(async()=>{
 const admin=new Wallet(),wallets=[new Wallet(),new Wallet()];
 const funded=await confirmAirdrop(admin);
 if(!funded)return;
 swapConfig.PLATFORM_FEE_BPS=0;swapConfig.DIST_JITTER_PERCENT=0;
 const mintKey=Keypair.generate();
 const mint=await spl.createMint(connection,admin.keypair,admin.keypair.publicKey,null,6,mintKey,undefined,tokenProgram);
 const adminToken=await spl.getOrCreateAssociatedTokenAccount(connection,admin.keypair,mint,admin.keypair.publicKey,false,undefined,undefined,tokenProgram);
 await spl.mintTo(connection,admin.keypair,mint,adminToken.address,admin.keypair,200000000n,[],undefined,tokenProgram);
 const sourceBefore=(await spl.getAccount(connection,adminToken.address,undefined,tokenProgram)).amount;
 assert.equal(sourceBefore,200000000n);
 const fundedWallets=await distributeSol(admin,wallets,.04,connection);
 assert.equal(fundedWallets.successWallets.length,2,'both test wallets must receive SOL');
 const fundingBalances=await Promise.all(wallets.map(w=>connection.getBalance(w.keypair.publicKey)));
 assert(fundingBalances.every(v=>v>=19000000));
 await distributeTokens(admin,admin.keypair.publicKey,wallets,mint,200,6,connection);
 for(const w of wallets){
   const ata=await spl.getAssociatedTokenAddress(mint,w.keypair.publicKey,false,tokenProgram);
   assert.equal((await spl.getAccount(connection,ata,undefined,tokenProgram)).amount,100000000n);
 }
 // Real multi-account on-chain test: move 25 tokens from a recipient ATA to
 // a SECOND separate token account, which the collector must discover and drain.
 let secondAccount=null;
 if(process.env.CUSTODY_TEST_SECOND_ACCOUNT==='true'){
   const w=wallets[0];
   const ata=await spl.getAssociatedTokenAddress(mint,w.keypair.publicKey,false,tokenProgram);
   secondAccount=await spl.createAccount(connection,w.keypair,mint,w.keypair.publicKey,Keypair.generate(),undefined,tokenProgram);
   await spl.transferChecked(connection,w.keypair,ata,mint,secondAccount,w.keypair,25000000n,6,[],undefined,tokenProgram);
   assert.equal((await spl.getAccount(connection,ata,undefined,tokenProgram)).amount,75000000n);
   assert.equal((await spl.getAccount(connection,secondAccount,undefined,tokenProgram)).amount,25000000n);
 }
 const src=fs.readFileSync('./dynamicTrade.ts','utf8');
 const mark='async function collectSolAndTokensFromTradingWallets(';
 assert(src.includes(mark));const tmp='dynamicTrade.devnet-custody-test.ts';
 fs.writeFileSync(tmp,src.replace(mark,'export '+mark));
 let collect;try{collect=require('./'+tmp).collectSolAndTokensFromTradingWallets}finally{fs.unlinkSync(tmp)}
 const result=await collect(admin,wallets,mint.toBase58(),connection);
 assert.deepEqual(result,{tokenTransfersCompleted:true,solTransfersCompleted:true});
 const adminAfter=(await spl.getAccount(connection,adminToken.address,undefined,tokenProgram)).amount;
 assert.equal(adminAfter,200000000n);
 for(const w of wallets){
   const ata=await spl.getAssociatedTokenAddress(mint,w.keypair.publicKey,false,tokenProgram);
   assert.equal((await spl.getAccount(connection,ata,undefined,tokenProgram)).amount,0n);
   const lam=await connection.getBalance(w.keypair.publicKey);
   assert(lam>=0&&lam<=1500000,'SOL should be collected except fee reserve');
 }
 if(secondAccount){assert.equal((await spl.getAccount(connection,secondAccount,undefined,tokenProgram)).amount,0n)}
 const {listCustodyJournal}=require('./custodyJournal.ts');
 const journal=listCustodyJournal();
 assert(journal.length>=8);
 assert(journal.every(e=>e.state==='confirmed'));
 console.log((network==='local'?'LOCAL_VALIDATOR_ONCHAIN_CUSTODY_PASS':'DEVNET_ONCHAIN_CUSTODY_PASS')+' '+JSON.stringify({network,tokenProgram:tokenProgramLabel,extraTokenAccounts:secondAccount?1:0,wallets:2,mintDecimals:6,distributedBaseUnits:'200000000',recoveredBaseUnits:adminAfter.toString(),custodyReceipts:journal.length,confirmedAll:true,trades:0,mainnetTransfers:0,realMainnetFunds:0}));
})().catch(e=>{console.error((network==='local'?'LOCAL_VALIDATOR_ONCHAIN_CUSTODY_FAILED':'DEVNET_ONCHAIN_CUSTODY_FAILED'),e.stack||e);process.exitCode=1}).finally(()=>{fs.rmSync(dir,{recursive:true,force:true})});
