/*
 * Isolated validation of the bot's Raydium AMM, CLMM and CPMM buy/sell routes.
 * Network and swap execution are mocked; no live trade, Jito, or RPC send.
 */
const assert=require('node:assert/strict');
const {Keypair,PublicKey,TransactionMessage,ComputeBudgetProgram,VersionedTransaction}=require('@solana/web3.js');
const BN=require('bn.js');
const bs58=require('bs58');
const sdk=require('@raydium-io/raydium-sdk-v2');
const Swap=require('./RaydiumSwap.ts').default;
const owner=Keypair.generate(),token=Keypair.generate().publicKey.toBase58(),pool=Keypair.generate().publicKey.toBase58();
const WSOL='So11111111111111111111111111111111111111112';
const trader=new Swap('https://offline.invalid',bs58.encode(owner.secretKey));
let executeCalls=0,attemptedBroadcast=0,swapBuilds=0;
trader.connection={
  sendTransaction:async()=>{attemptedBroadcast++;throw Error('FORBIDDEN_BROADCAST')},
  sendRawTransaction:async()=>{attemptedBroadcast++;throw Error('FORBIDDEN_BROADCAST')},
  getSignatureStatus:async()=>({value:{confirmationStatus:'confirmed',err:null}}),
  getParsedAccountInfo:async()=>({value:{data:{parsed:{info:{decimals:6}}}}}),
};
trader.tokenDecimals[token]=6;
const FakeTx=(feePayer=owner.publicKey)=>{
  const msg=new TransactionMessage({payerKey:feePayer,recentBlockhash:Keypair.generate().publicKey.toBase58(),
    instructions:[ComputeBudgetProgram.setComputeUnitLimit({units:600000})]}).compileToV0Message();
  return new VersionedTransaction(msg);
};
const executions=[];
const mk=()=>({transaction:FakeTx(),execute:async()=>{executeCalls++;throw Error('FORBIDDEN_EXECUTE')}});
const fake={
 account:{fetchWalletTokenAccounts:async()=>{}},
 liquidity:{
   getPoolInfoFromRpc:async()=>({poolInfo:{},poolKeys:{}}),
   computeAmountOut:()=>({minAmountOut:new BN(1)}),
   swap:async(args)=>{swapBuilds++;assert.equal(args.txVersion,sdk.TxVersion.V0);assert.equal(args.fixedSide,'in');return mk()}
 },
 clmm:{
   getPoolInfoFromRpc:async()=>({poolInfo:{},poolKeys:{observationId:Keypair.generate().publicKey.toBase58()},computePoolInfo:{exBitmapInfo:{positiveTickArrayBitmap:Buffer.alloc(1),negativeTickArrayBitmap:Buffer.alloc(1)}},tickData:{[pool]:{}}}),
   swap:async(args)=>{swapBuilds++;assert.equal(args.txVersion,sdk.TxVersion.V0);return mk()}
 },
 cpmm:{
   getPoolInfoFromRpc:async()=>({poolInfo:{mintA:{address:WSOL}},poolKeys:{},rpcData:{
     baseReserve:new BN(1000000000),quoteReserve:new BN(100000000),
     configInfo:{tradeFeeRate:new BN(2500),creatorFeeRate:new BN(0),protocolFeeRate:new BN(0),fundFeeRate:new BN(0)},
     enableCreatorFee:false,feeOn:sdk.FeeOn.BothToken
   }}),
   swap:async(args)=>{swapBuilds++;assert.equal(args.txVersion,sdk.TxVersion.V0);return mk()}
 },
 fetchEpochInfo:async()=>({})
};
trader.raydium=fake;
sdk.PoolUtils.computeAmountOut=()=>({minAmountOut:{amount:new BN(1)},remainingAccounts:[]});
sdk.CurveCalculator.swapBaseInput=()=>({inputAmount:new BN(100),outputAmount:new BN(50)});
const infos={AMM:{id:pool},CLMM:{id:pool},CPMM:{id:pool}};
(async()=>{
  for(const kind of ['AMM','CLMM','CPMM']){
    for(const direction of ['buy','sell']){
      const tx=await trader.buildTx(direction,direction==='buy'?.001:12,token,infos[kind],kind,.05);
      assert(tx instanceof VersionedTransaction);
      assert(tx.message.staticAccountKeys[0].equals(owner.publicKey));
      assert.equal(tx.signatures.length,tx.message.header.numRequiredSignatures);
      assert(tx.signatures[0].some(x=>x!==0),'must be signed');
      assert.equal(executeCalls,0,'SDK execute must never be called from buildTx');
      assert.equal(attemptedBroadcast,0,'no RPC broadcast allowed');
      console.log('PASS',kind,direction,'V0 constructed and signed WITHOUT SDK execute or RPC send');
    }
  }
  assert.equal(swapBuilds,6);
  await assert.rejects(trader.buildTx('buy',0,token,infos.AMM,'AMM',.05),/positive/);
  await assert.rejects(trader.buildTx('buy',.01,token,infos.AMM,'AMM',1.1),/Slippage/);
  console.log('PASS amount and slippage bounds');

  fake.liquidity.swap=async()=>({transaction:FakeTx(Keypair.generate().publicKey),execute:async()=>{executeCalls++;throw Error('FORBIDDEN_EXECUTE')}});
  await assert.rejects(trader.buildTx('buy',.001,token,infos.AMM,'AMM',.05),/unexpected transaction fee payer/);
  assert.equal(executeCalls,0);
  console.log('PASS unexpected fee payer rejected before execution');

  fake.liquidity.swap=async()=>({transaction:null,execute:async()=>{executeCalls++;throw Error('FORBIDDEN_EXECUTE')}});
  await assert.rejects(trader.buildTx('buy',.001,token,infos.AMM,'AMM',.05),/returned no V0 transaction/);
  assert.equal(executeCalls,0);
  assert.equal(attemptedBroadcast,0);
  console.log('PASS missing SDK transaction rejected');
  // Pure pool routing checks; no external API or RPC access.
  const {selectSolQuotedRaydiumPool}=require('./pool-keys.ts');
  const ids={AMM:'675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8',
    CLMM:'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK',
    CPMM:'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C'};
  const types={AMM:'Standard',CLMM:'Concentrated',CPMM:'StandardCpmm'};
  const arbitrary=Keypair.generate().publicKey.toBase58();
  const poolFixture=(kind,a=token,b=WSOL,program=ids[kind],address=pool)=>({
    type:types[kind],mintA:{address:a},mintB:{address:b},programId:program,id:address,liquidity:1000
  });
  for(const kind of ['AMM','CLMM','CPMM']){
    assert.equal(selectSolQuotedRaydiumPool([poolFixture(kind)],token)?.poolType,kind);
    console.log('PASS',kind,'SOL quote pool authenticated');
  }
  assert.equal(selectSolQuotedRaydiumPool([poolFixture('CPMM',WSOL,token)],token)?.poolType,'CPMM');
  console.log('PASS reversed SOL/mint pair accepted');
  assert.equal(selectSolQuotedRaydiumPool([poolFixture('AMM',token,arbitrary)],token),null);
  assert.equal(selectSolQuotedRaydiumPool([poolFixture('AMM',arbitrary,WSOL)],token),null);
  assert.equal(selectSolQuotedRaydiumPool([poolFixture('AMM',token,WSOL,ids.CLMM)],token),null);
  assert.equal(selectSolQuotedRaydiumPool([{...poolFixture('AMM'),type:'Unknown'}],token),null);
  assert.equal(selectSolQuotedRaydiumPool([poolFixture('AMM',token,WSOL,ids.AMM,'not a public key')],token),null);
  assert.equal(selectSolQuotedRaydiumPool([poolFixture('AMM',token,arbitrary),poolFixture('CPMM')],token)?.poolType,'CPMM');
  console.log('PASS six negative/fallback Raydium pool routing checks');
  console.log('FINAL_RESULT',JSON.stringify({raydiumPathsBuilt:6,negativeChecks:4,executeCalls,attemptedBroadcast,liveTrades:0}));
})().catch(e=>{console.error('FAIL',e?.stack||e);process.exit(1)});
