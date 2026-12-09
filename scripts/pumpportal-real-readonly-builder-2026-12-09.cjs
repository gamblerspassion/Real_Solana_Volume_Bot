'use strict';
// NO MAINNET SOL, no signing/broadcasts, only requests an unsigned PumpPortal
// transaction with a brand-new disposable, unfunded public key. We do not store
// or emit private keys. Verify current PumpSwap pool building from PumpPortal.
process.env.RPC_URL='https://offline.invalid';
process.env.DRY_RUN='false';
const assert=require('node:assert/strict');
const {Keypair,VersionedTransaction}=require('@solana/web3.js');
const owner=Keypair.generate();
const mint='4LDMnoQfRK979uk8n9Ff1oUK3iHkVNfB8hZjyqJi31UN';
const body={
 publicKey:owner.publicKey.toBase58(),action:'buy',
 mint,amount:'0.001',denominatedInSol:'true',
 slippage:5,priorityFee:0.00005,pool:'pump-amm'
};
(async()=>{
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),16000);
 let result;
 try{
  const response=await fetch('https://pumpportal.fun/api/trade-local',{
   method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify(body),signal:controller.signal
  });
  const content=Buffer.from(await response.arrayBuffer());
  if(!response.ok){
   result={status:'PUBLIC_API_UNAVAILABLE',http:response.status,error:content.toString('utf8').slice(0,220)};
  }else{
   const tx=VersionedTransaction.deserialize(content);
   const staticKeys=tx.message.staticAccountKeys;
   const signerCheck=tx.message.header.numRequiredSignatures===1&&staticKeys[0].equals(owner.publicKey);
   const instructions=tx.message.compiledInstructions.map(ix=>({
    program:staticKeys[ix.programIdIndex]?.toBase58()||'ALT',
    tag:Buffer.from(ix.data).subarray(0,8).toString('hex'),
    accountCount:ix.accountKeyIndexes.length,
   }));
   result={status:'BUILT_UNSIGNED_V0',bytes:content.length,signatureSlots:tx.signatures.length,
    signerCheck,lookupTables:tx.message.addressTableLookups.length,
    instructions};
   assert(signerCheck,'unexpected fee payer in PumpPortal response');
   assert(instructions.length>0,'no transaction instructions');
  }
  console.log('LIVE_PUMPPORTAL_READONLY_RESULT '+JSON.stringify(result));
 }catch(e){
  console.log('LIVE_PUMPPORTAL_READONLY_UNVERIFIED '+JSON.stringify({error:String(e?.message||e).slice(0,260)}));
 }finally{
  clearTimeout(timer);
  console.log('PUMPPORTAL_SAFE_NO_SIGN_NO_BROADCAST '+JSON.stringify({actualSol:0,signed:false,broadcasts:0}));
 }
})().catch(e=>{console.error(e.stack||e);process.exitCode=1});
