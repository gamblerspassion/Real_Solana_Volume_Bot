'use strict';
process.env.RPC_URL='https://offline.invalid';process.env.DRY_RUN='false';
const assert=require('node:assert/strict');
const bs58=require('bs58');
const {Keypair,SystemProgram,Transaction}=require('@solana/web3.js');
const {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,ExtensionType}=require('@solana/spl-token');
const {readTokenCustodySnapshot,planTokenRecovery,assertSupportedTokenCustodyMintExtensions,assertSupportedTokenCustodyAccountExtensions}=require('./walletTokenCustody.ts');
const {submitCustodyTransfer}=require('./custodySettlement.ts');
let passed=0;function ok(name,extra={}){passed++;console.log('CUSTODY_ASSERT_PASS '+JSON.stringify({name,...extra}))}
function mintInfo(mint,program,decimals){
 const b=Buffer.alloc(82);b[44]=decimals;b[45]=1;
 return {data:b,owner:program,lamports:1000000,executable:false,rentEpoch:0};
}
function tokenInfo(mint,owner,program,amount){
 const b=Buffer.alloc(165);mint.toBuffer().copy(b,0);owner.toBuffer().copy(b,32);
 b.writeBigUInt64LE(BigInt(amount),64);b[108]=1;
 return {data:b,owner:program,lamports:1000000,executable:false,rentEpoch:0};
}
function mockTokenConnection(program,mint,owner){
 const other=Keypair.generate().publicKey;
 const a=Keypair.generate().publicKey,b=Keypair.generate().publicKey,c=Keypair.generate().publicKey;
 const accounts=[{pubkey:a,account:tokenInfo(mint,owner,program,1000)},
                 {pubkey:b,account:tokenInfo(mint,owner,program,500)},
                 {pubkey:c,account:tokenInfo(other,owner,program,25)}];
 let reads=0;
 return {mock:{
   getAccountInfo:async()=>{reads++;return mintInfo(mint,program,6)},
   getTokenAccountsByOwner:async(_owner,filter)=>{assert.equal(filter.programId.toBase58(),program.toBase58());return {value:accounts}}
 },getReads:()=>reads,accounts};
}
function txFor(from,to){return new Transaction().add(SystemProgram.transfer({fromPubkey:from.publicKey,toPubkey:to.publicKey,lamports:10000}))}
function mockSettlement(mode){
 let sends=0,queries=0,lastSig='',lastRaw;
 const key=Keypair.generate().publicKey.toBase58();
 const c={
  getLatestBlockhash:async()=>({blockhash:key,lastValidBlockHeight:10}),
  sendRawTransaction:async raw=>{sends++;lastRaw=raw;lastSig=bs58.encode(Transaction.from(raw).signature);if(mode==='ambiguous')throw Error('RPC ack lost after submission');return lastSig},
  getSignatureStatuses:async sigs=>{queries++;assert.equal(sigs[0],lastSig);if(mode==='failed')return{value:[{err:{InstructionError:[0,'Custom']},confirmationStatus:'confirmed'}]};
    if(mode==='expired'||mode==='unknown')return{value:[null]};return{value:[{err:null,confirmationStatus:'confirmed'}]};},
  getBlockHeight:async()=>mode==='expired'?11:1,
 };
 return{c,counts:()=>({sends,queries,lastSig}),lastRaw:()=>lastRaw};
}
(async()=>{
  for(const program of [TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID]){
    const mint=Keypair.generate().publicKey,owner=Keypair.generate().publicKey;
    const m=mockTokenConnection(program,mint,owner);
    const snap=await readTokenCustodySnapshot(m.mock,owner,mint);
    assert.equal(snap.decimals,6);assert.equal(snap.accounts.length,2);assert.equal(snap.totalAmount,1500n);
    assert.equal(snap.programId.toBase58(),program.toBase58());
    const plan=planTokenRecovery(snap.accounts,100000,0n);
    assert.equal(plan.reduce((s,p)=>s+p.sendUnits,0n),1350n);
    assert.equal(plan.reduce((s,p)=>s+p.keepUnits,0n),150n);
    assert(m.getReads()>0);
    ok(program.equals(TOKEN_PROGRAM_ID)?'classic_spl_multi_account':'token_2022_multi_account',{accountCount:snap.accounts.length,units:snap.totalAmount.toString()});
  }
  // A classic checked transfer cannot safely support TransferHook extra
  // accounts, confidential balances, transfer fees, permanent delegates or
  // nontransferable mints. Do not silently claim complete custody.
  assertSupportedTokenCustodyMintExtensions([ExtensionType.MetadataPointer,ExtensionType.TokenMetadata]);
  ok('token2022_metadata_extensions_safe');
  const restricted=['TransferFeeConfig','TransferHook','NonTransferable','PermanentDelegate','ConfidentialTransferMint','DefaultAccountState'];
  for(const type of restricted){
    const code=ExtensionType[type];assert.equal(typeof code,'number',type);
    assert.throws(()=>assertSupportedTokenCustodyMintExtensions([code]),/Unsupported Token-2022 mint extension/);
    ok('token2022_mint_'+type+'_rejected');
  }
  assertSupportedTokenCustodyAccountExtensions([ExtensionType.ImmutableOwner]);
  assert.throws(()=>assertSupportedTokenCustodyAccountExtensions([ExtensionType.MemoTransfer]),/Unsupported Token-2022 account extension/);
  ok('token2022_account_memo_required_rejected');
  const from=Keypair.generate(),to=Keypair.generate();
  for(const mode of ['success','ambiguous']){
    const m=mockSettlement(mode);
    const sig=await submitCustodyTransfer(m.c,txFor(from,to),from,[],{pollIntervalMs:1,timeoutMs:15});
    assert.equal(sig,m.counts().lastSig);
    assert.equal(m.counts().sends,1);
    ok(mode==='success'?'signature_confirmed':'ack_lost_but_same_signature_confirmed',{sends:1});
  }
  {
    const m=mockSettlement('failed');let e='';
    try{await submitCustodyTransfer(m.c,txFor(from,to),from,[],{pollIntervalMs:1,timeoutMs:15})}catch(err){e=err.message}
    assert(e.startsWith('CUSTODY_ONCHAIN_FAILED'));assert.equal(m.counts().sends,1);
    ok('onchain_error_is_terminal_without_resubmit');
  }
  {
    const m=mockSettlement('expired');let e='';
    try{await submitCustodyTransfer(m.c,txFor(from,to),from,[],{pollIntervalMs:1,timeoutMs:15})}catch(err){e=err.message}
    assert(e.startsWith('CUSTODY_OUTCOME_UNKNOWN'));assert.equal(m.counts().sends,1);
    ok('expired_unverified_signature_is_not_resubmitted');
  }
  {
    const m=mockSettlement('unknown');let e='';
    try{await submitCustodyTransfer(m.c,txFor(from,to),from,[],{pollIntervalMs:1,timeoutMs:8})}catch(err){e=err.message}
    assert(e.startsWith('CUSTODY_OUTCOME_UNKNOWN'));assert.equal(m.counts().sends,1);
    ok('status_timeout_is_not_resubmitted');
  }
  console.log('CUSTODY_RESULTS '+JSON.stringify({passed,failed:0,liveBroadcasts:0}));
})().catch(e=>{console.error('CUSTODY_TEST_FAILED',e.stack||e);process.exitCode=1});
