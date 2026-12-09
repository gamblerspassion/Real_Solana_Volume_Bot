'use strict';
process.env.RPC_URL='https://offline.invalid';process.env.DRY_RUN='true';process.env.SIM_INITIAL_SOL='1';
const assert=require('node:assert/strict');
const Wallet=require('./wallet.ts').default;
const Swap=require('./RaydiumSwap.ts').default;
const {setSimSolBalance,getSimSolBalance,setSimTokenBalance,getSimTokenBalance}=require('./RaydiumSwap.ts');
const {Keypair}=require('@solana/web3.js');
(async()=>{
 const w=new Wallet(),mint=Keypair.generate().publicKey.toBase58();
 const swap=new Swap('https://offline.invalid',w.privateKey),wallet=w.publicKey;
 setSimSolBalance(wallet,0.1);setSimTokenBalance(wallet,mint,10);
 let failedBuys=0,failedSells=0;
 try{await swap.swap('buy',0.2,mint,{},'AMM',0.05)}catch(e){assert(e.message.includes('Insufficient simulated SOL'));failedBuys++}
 assert.equal(getSimSolBalance(wallet),0.1);assert.equal(getSimTokenBalance(wallet,mint),10);
 try{await swap.swap('sell',20,mint,{},'AMM',0.05)}catch(e){assert(e.message.includes('Insufficient simulated tokens'));failedSells++}
 assert.equal(getSimSolBalance(wallet),0.1);assert.equal(getSimTokenBalance(wallet,mint),10);
 assert.equal(failedBuys,1);assert.equal(failedSells,1);
 const cfg=require('./swapConfig.ts').swapConfig;
 const initialPrice=cfg.SIM_TOKEN_PRICE_SOL;
 cfg.SIM_TOKEN_PRICE_SOL=0;
 let invalidPriceRejected=false;
 try{await swap.swap('buy',.01,mint,{},'AMM',.05)}catch(e){invalidPriceRejected=e.message.includes('Invalid dry-run token price')}
 cfg.SIM_TOKEN_PRICE_SOL=initialPrice;
 assert(invalidPriceRejected);assert.equal(getSimSolBalance(wallet),0.1);
 const buy=await swap.swap('buy',.01,mint,{},'AMM',.05);assert(buy.startsWith('DRY'));
 assert(Math.abs(getSimSolBalance(wallet)-.09)<1e-10);
 const prior=getSimTokenBalance(wallet,mint);
 const sell=await swap.swap('sell',5,mint,{},'AMM',.05);assert(sell.startsWith('DRY'));
 assert(Math.abs(getSimTokenBalance(wallet,mint)-(prior-5))<1e-10);
 console.log('DRY_SWAP_GUARDS_PASS '+JSON.stringify({failedBuys,failedSells,validBuyAndSell:true,realBroadcasts:0}));
})().catch(e=>{console.error('DRY_SWAP_GUARDS_FAILED',e.stack||e);process.exitCode=1});
