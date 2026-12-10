'use strict';
// Remaining historical wallets whose SPL or Token-2022 queries were rate-limited.
// Public addresses only. Does not sign, broadcast, import or access private keys.
const jobs=[
 ['6cvEQcm1TQeVKtMEiBsGya1zYMFffTjsCwT7zEaL7vez',['SPL','Token-2022']],
 ['6g2j3gA4egBzsKHMnVEKfkmJmuiGTqa5vahMQq6r486Q',['SPL','Token-2022']],
 ['AWW1GeCdAB29oZ6atpf8DLdeAcSFcMMmHLxJN1qiwMrQ',['SPL','Token-2022']],
 ['B8ketPn6qi2w1mfiCE9u9sz4SdKBusSWL1HR9XazUpL4',['SPL']],
 ['CwT84RyuYZQKwzL2J8V16z4Rx7Btd1SdBQo4DXXgPPhz',['SPL']],
 ['E49AooxPoxAxeedbbQpgcXE4D5dc2rnHAX8jqdc8kTL',['Token-2022']],
 ['EAJ8mmeaoHRX97db5GZ9d7rMLQgKC58kzbuzhmtxmXmB',['SPL']],
 ['ER4hFQZDnyrQVDuK5jY68yHknRJ9p5G5PKetjw4hkU7M',['SPL']],
 ['J5DQKPBtJcgEhVWWMDzGVhEeqyVy1KBoreYStqb8P6Tc',['SPL']],
];
const programs={SPL:'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','Token-2022':'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'};
const endpoint='https://api.mainnet-beta.solana.com';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function rpc(address,program){
 let last='';
 for(let attempt=0;attempt<6;attempt++){
  try{
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),9000);let response;
   try{response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getTokenAccountsByOwner',params:[address,{programId:programs[program]},{encoding:'jsonParsed',commitment:'confirmed'}]}),signal:controller.signal});}finally{clearTimeout(timer);}
   if(response.status===429){last='HTTP 429';await sleep(7500+attempt*1500);continue;}
   if(!response.ok){last='HTTP '+response.status;await sleep(4000);continue;}
   const data=await response.json();if(data.error){last=JSON.stringify(data.error).slice(0,130);await sleep(4000);continue;}
   if(!data.result || !Array.isArray(data.result.value))throw Error('Missing token account result');
   return {accounts:data.result.value,slot:data.result.context?.slot,error:null};
  }catch(e){last=String(e.message).slice(0,130);await sleep(3500);}
 }
 return {accounts:[],slot:null,error:last};
}
async function run(){console.log('HISTORICAL_RECHECK_REQUESTS '+jobs.reduce((n,r)=>n+r[1].length,0));let failed=0,found=0;for(const [address,programs] of jobs){const record={address,checked:[],accounts:[],errors:[]};for(const label of programs){const result=await rpc(address,label);if(result.error){record.errors.push(label+':'+result.error);failed++;}else{record.checked.push(label);for(const a of result.accounts){const info=a.account?.data?.parsed?.info||{},bal=info.tokenAmount||{};record.accounts.push({program:label,mint:info.mint,amountRaw:bal.amount,decimals:bal.decimals});found++;}}await sleep(3800);}console.log('HISTORICAL_RECHECK_RESULT '+JSON.stringify(record));}console.log('HISTORICAL_RECHECK_DONE '+JSON.stringify({queriesFailed:failed,tokenAccountsFound:found,numberWallets:jobs.length}));}
run().catch(e=>{console.error('HISTORICAL_RECHECK_ERROR '+String(e.message));process.exitCode=1;});