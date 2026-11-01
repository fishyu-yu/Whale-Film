// Read-only smoke check against an already running deployment.
const base=process.env.SMOKE_BASE_URL||'http://127.0.0.1:4322';
(async()=>{for(const url of ['/health/ready','/api/movies?pagination=cursor&pageSize=1']){const r=await fetch(base+url,{signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('Check failed: '+url+' '+r.status);await r.arrayBuffer();}console.log('服务就绪与分页接口检查通过');})().catch(e=>{console.error(e.message);process.exitCode=1;});
