'use strict';
process.env.RPC_URL='https://offline.invalid';
process.env.DRY_RUN='false';
const assert=require('node:assert/strict'),BN=require('bn.js');
const {CurveCalculator,FeeOn}=require('@raydium-io/raydium-sdk-v2');
const {cpmmCreatorFeeOnInput,quoteCpmmExactInput}=require('./RaydiumSwap.ts');
const baseConfig={tradeFeeRate:new BN(2500),creatorFeeRate:new BN(900),protocolFeeRate:new BN(1000),fundFeeRate:new BN(1000)};
const b=new BN('14000000000'),q=new BN('8000000000'),input=new BN(3100000);
const checks=[];
for(const feeOn of [FeeOn.BothToken,FeeOn.OnlyTokenA,FeeOn.OnlyTokenB]){
 for(const baseIn of [true,false]){
  for(const enabled of [true,false]){
   const rpcData={baseReserve:b,quoteReserve:q,feeOn,enableCreatorFee:enabled,configInfo:baseConfig};
   const output=quoteCpmmExactInput(rpcData,input,baseIn);
   const onInput=cpmmCreatorFeeOnInput(rpcData,baseIn);
   const oracle=CurveCalculator.swapBaseInput(
     input,baseIn?b:q,baseIn?q:b,baseConfig.tradeFeeRate,
     enabled?baseConfig.creatorFeeRate:new BN(0),baseConfig.protocolFeeRate,
     baseConfig.fundFeeRate,onInput);
   assert.equal(output.outputAmount.toString(),oracle.outputAmount.toString());
   assert.equal(output.creatorFee.toString(),oracle.creatorFee.toString());
   assert(output.outputAmount.gt(new BN(0)),'nonzero quote');
   assert.equal(output.inputAmount.toString(),input.toString());
   checks.push({feeOn,baseIn,creatorFeeEnabled:enabled,creatorFee:output.creatorFee.toString(),amountOut:output.outputAmount.toString()});
  }
 }
}
for(const baseIn of [true,false]){
 const c={baseReserve:b,quoteReserve:q,feeOn:FeeOn.BothToken,enableCreatorFee:false,configInfo:baseConfig};
 assert.equal(quoteCpmmExactInput(c,input,baseIn).creatorFee.toString(),'0');
}
assert.throws(()=>quoteCpmmExactInput({baseReserve:b,quoteReserve:q,feeOn:FeeOn.BothToken,enableCreatorFee:true},input,true),/configuration unavailable/);
assert.throws(()=>quoteCpmmExactInput({baseReserve:b,quoteReserve:q,feeOn:123,enableCreatorFee:true,configInfo:baseConfig},input,true),/Unknown CPMM fee orientation/);
console.log('RAYDIUM_NEW_CPMM_QUOTE_ECONOMICS_PASS '+JSON.stringify({quoteCases:checks.length,disabledCreatorFeeZero:true,negativeCases:2,realTrades:0,networkRequests:0}));
