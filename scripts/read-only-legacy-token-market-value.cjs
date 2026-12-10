'use strict';
// Read-only market-valuation of balances previously verified on Solana mainnet.
// No wallet secrets, signatures, swaps, or trade submissions.
const tokens=[
  {label:'Historical token A',mint:'4UmaU9KShAsq7tUcucXNDDFGSp7yETLYxvNtK33gQMDb',raw:'10914396988',decimals:6},
  {label:'Historical token B',mint:'6aCujBi9cVuVwqZ7iViGfAsHbcd2U3Axjy3v23HKSHy2',raw:'2761479219',decimals:6},
  {label:'Historical token C',mint:'F9cXzDUqU62whAsPZKZ578oefvkBzmDo5USZJJ1QxkgL',raw:'13247934716',decimals:6},
];
const SOL='So11111111111111111111111111111111111111112';
const SOL_LAMPORTS=26112966;
const SOURCES={dex:'https://api.dexscreener.com/latest/dex/tokens/',gecko:'https://api.geckoterminal.com/api/v2/networks/solana/tokens/',jupPrice:'https://lite-api.jup.ag/price/v3?ids=',jupQuote:'https://lite-api.jup.ag/swap/v1/quote',solPrice:'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd'};
async function jsonGet(url){
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),10000);
  try{const res=await fetch(url,{headers:{'Accept':'application/json','User-Agent':'ReadOnlyWalletValuation/1.0'},signal:ctrl.signal});
    let data=null;
    try{data=await res.json();}catch{data=null;}
    return {status:res.status,ok:res.ok,data,error:res.ok?null:JSON.stringify(data).slice(0,170)};
  }catch(e){return {status:null,ok:false,data:null,error:String(e.message).slice(0,180)}}
  finally{clearTimeout(timer)}
}
async function run(){
const fx=await jsonGet(SOURCES.solPrice);
console.log('MARKET_CHECK_UTC '+new Date().toISOString());
console.log('SOL_FIAT_REFERENCE '+JSON.stringify({source:'CoinGecko Solana USD price',status:fx.status,priceUSD:fx.data?.solana?.usd??null,solTotal:SOL_LAMPORTS/1e9,solValueUSD:fx.data?.solana?.usd?(SOL_LAMPORTS/1e9)*fx.data.solana.usd:null,error:fx.error}));
const px=await jsonGet(SOURCES.jupPrice+tokens.map(t=>t.mint).join(','));
console.log('JUPITER_PRICE_V3 '+JSON.stringify({status:px.status,prices:px.data,error:px.error}).slice(0,4300));
for(const t of tokens){
  const whole=Number(t.raw)/10**t.decimals;
  const dex=await jsonGet(SOURCES.dex+t.mint);
  const pairs=(Array.isArray(dex.data?.pairs)?dex.data.pairs:[]).filter(p=>p.chainId==='solana'&&(p.baseToken?.address===t.mint||p.quoteToken?.address===t.mint));
  const ordered=pairs.sort((a,b)=>(b.liquidity?.usd||0)-(a.liquidity?.usd||0));
  const pools=ordered.slice(0,6).map(p=>{
    const asBase=p.baseToken?.address===t.mint;
    const unitPrice=asBase?Number(p.priceUsd):Number(p.priceUsd)/Number(p.priceNative);
    return {dex:p.dexId,pairAddress:p.pairAddress,base:p.baseToken?.symbol,quote:p.quoteToken?.symbol,asBase,tokenName:asBase?p.baseToken?.name:p.quoteToken?.name,tokenSymbol:asBase?p.baseToken?.symbol:p.quoteToken?.symbol,tokenPriceUSD:Number.isFinite(unitPrice)?unitPrice:null,indicativeWalletValue:Number.isFinite(unitPrice)?whole*unitPrice:null,liquidityUSD:p.liquidity?.usd??null,volume24hUSD:p.volume?.h24??null,txns24h:p.txns?.h24??null,pairCreatedAt:p.pairCreatedAt??null,web:p.url};
  });
  console.log('DEXSCREENER_MARKETS '+JSON.stringify({mint:t.mint,amount:whole,status:dex.status,count:ordered.length,topPools:pools,error:dex.error}).slice(0,7200));
  const gt=await jsonGet(SOURCES.gecko+t.mint+'/pools?page=1');
  const gtPools=(gt.data?.data||[]).slice(0,5).map(p=>({poolId:p.id,dex:p.relationships?.dex?.data?.id,attributes:{name:p.attributes?.name,baseTokenPriceUSD:p.attributes?.base_token_price_usd,quoteTokenPriceUSD:p.attributes?.quote_token_price_usd,reserveUSD:p.attributes?.reserve_in_usd,volume24hUSD:p.attributes?.volume_usd?.h24},baseToken:p.relationships?.base_token?.data?.id,quoteToken:p.relationships?.quote_token?.data?.id}));
  console.log('GECKOTERMINAL_MARKETS '+JSON.stringify({mint:t.mint,status:gt.status,count:gt.data?.data?.length??null,pools:gtPools,error:gt.error}).slice(0,5500));
  const args=new URLSearchParams({inputMint:t.mint,outputMint:SOL,amount:t.raw,slippageBps:'500',restrictIntermediateTokens:'false'});
  const quote=await jsonGet(SOURCES.jupQuote+'?'+args.toString());
  console.log('JUPITER_EXACT_SELL_QUOTE '+JSON.stringify({mint:t.mint,tokens:whole,status:quote.status,outSol:quote.data?.outAmount?Number(quote.data.outAmount)/1e9:null,priceImpactPct:quote.data?.priceImpactPct??null,routeHops:quote.data?.routePlan?.length??0,contextSlot:quote.data?.contextSlot??null,error:quote.error||quote.data?.error||null}).slice(0,1200));
}
console.log('MARKET_CHECK_COMPLETE');
}
run().catch(e=>{console.error('MARKET_CHECK_ERROR '+String(e.message));process.exitCode=1});
