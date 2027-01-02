const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { chromium, firefox } = require('../../../frontend/node_modules/playwright');
const { setTimeout: wait } = require('node:timers/promises');
const origins = JSON.parse(fs.readFileSync(0,'utf8'));
const root = path.join(__dirname,'evidence');
const save = (name,data)=>fs.writeFileSync(path.join(root,name+'.json'),JSON.stringify(data,null,2));
const result = [];
const fingerprint = {commit:process.env.GITHUB_SHA, cpu:os.cpus()[0].model, cores:os.cpus().length,
  ram:os.totalmem(), platform:os.release(), timestamp:new Date().toISOString()};
function stats(){
  let bytes=0,ticks=0,threads=0,count=0;
  for(const pid of fs.readdirSync('/proc').filter(p=>/^\d+$/.test(p))){
    try{
      const txt=fs.readFileSync('/proc/'+pid+'/status','utf8');
      const executable=fs.readlinkSync('/proc/'+pid+'/exe');
      if(!/(firefox|chrome|headless_shell)/.test(executable))continue;
      const rec=fs.readFileSync('/proc/'+pid+'/stat','utf8').split(') ')[1].split(' ');
      bytes+=+(txt.match(/VmRSS:\s+(\d+)/)?.[1]??0)*1024;
      ticks+=+rec[11]+ +rec[12];
      threads+=+rec[17];
      count++;
    }catch{}
  }
  return {ms:Date.now(),bytes,ticks,threads,count};
}
async function shot(page,key,keep=true){
  const before=await page.evaluate(()=>inspectTrial());
  const data=await page.screenshot({timeout:5000});
  const after=await page.evaluate(()=>inspectTrial());
  if(keep) fs.writeFileSync(path.join(root,key+'.png'),data);
  const score=await page.evaluate(async encoded=>{
    const b=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
    const pic=await createImageBitmap(new Blob([b],{type:'image/png'}));
    const c=new OffscreenCanvas(pic.width,pic.height);
    const ctx=c.getContext('2d');
    ctx.drawImage(pic,0,0);
    const area=(y,h)=>{
      const rgba=ctx.getImageData(0,Math.floor(pic.height*y),pic.width,Math.floor(pic.height*h)).data;
      let n=0;
      for(let i=0;i<rgba.length;i+=4) if(rgba[i]>140&&rgba[i+1]>130)n++;
      return n;
    };
    const score={top:area(0.02,0.24),bottom:area(0.74,0.24)};
    pic.close();
    return score;
  },data.toString('base64'));
  return {before:before.now,after:after.now,clock:[before.time,after.time],...score};
}
const bounded=(work,ms)=>Promise.race([work,new Promise((_,reject)=>{
  const timer=setTimeout(()=>reject(new Error('timeout')),ms);
  timer.unref();
})]);
async function measure(engine,origin,rep){
  const browser=await engine.launch({headless:true});
  const key=engine.name()+'-'+Number(origin.isolated)+'-'+rep;
  let external=0;
  const faults=[];
  let wasmBytes=0;
  let workerScriptRequests=0;
  try{
    const ctx=await browser.newContext({viewport:{width:960,height:540},serviceWorkers:'block'});
    await ctx.route('**/*',route=>{
      const url=route.request().url();
      if(url.startsWith(origin.origin+'/')||url.startsWith('blob:'))return route.continue();
      external++;
      return route.abort();
    });
    const page=await ctx.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>faults.push(e.name));
    page.on('console',msg=>{if(msg.type()==='error')faults.push('console-error');});
    page.on('response',response=>{
      const url = new URL(response.url());
      if (url.pathname.endsWith('.wasm')) wasmBytes += Number(response.headers()['content-length'] ?? 0);
      if (url.pathname.endsWith('worker-modern.js')||url.pathname.endsWith('worker.js')) workerScriptRequests++;
    });
    const resp=await page.goto(origin.origin+'/');
    await page.waitForFunction(()=>window.trialReady);
    const headers={coop:resp.headers()['cross-origin-opener-policy'],coep:resp.headers()['cross-origin-embedder-policy']};
    const wrong=await page.evaluate(async()=>Promise.all(['/trial.sup','/trial.ass','/sub/master.m3u8']
      .map(async uri=>(await fetch(uri)).status)));
    if(wrong.some(x=>x!==401))throw Error('grant');
    await ctx.addCookies([{name:'trial',value:origin.auth,url:origin.origin,httpOnly:true,sameSite:'Strict'}]);
    const denied=await page.evaluate(()=>checkDeny());
    const modes=['vtt','hard','ass','pgs'];
    for(const mode of modes.slice(rep).concat(modes.slice(0,rep))){
      for(const temp of ['cold','warm']){
        const ident=key+'-'+mode+'-'+temp;
        const row={ident,mode,rep,temp,browser:engine.name(),version:browser.version(),headers,denied,wrong};
        result.push(row);
        const startFault=faults.length;
        try{
          row.pre=stats();
          wasmBytes=0;
          workerScriptRequests=0;
          await bounded(page.evaluate(value=>begin(value),mode),8000);
          await page.waitForFunction(()=>typeof events.ready==='number'||events.failure,null,{timeout:11000});
          row.initial=await page.evaluate(()=>inspectTrial());
          row.wasmBytes=wasmBytes;
          row.workerScriptRequests=workerScriptRequests;
          if(row.initial.failure)throw Error('media');
          row.first=[];
          do{
            const item=await shot(page,ident+'-first'+row.first.length,rep===0&&row.first.length===0);
            row.first.push(item);
            if(item.top>80&&item.bottom>80)break;
            await wait(45);
          }while(row.first.at(-1).after-row.initial.now<2500);
          row.active=stats();
          row.workers=page.workers().length;
          await page.evaluate(()=>document.querySelector('video').play());
          const startPlay=Date.now();
          await wait(130);
          row.playing=await shot(page,ident+'-playing',rep===0&&temp==='cold');
          await wait(Math.max(0,1300-(Date.now()-startPlay)));
          await page.evaluate(()=>document.querySelector('video').pause());
          row.play=await page.evaluate(()=>inspectTrial());
          row.cpu=stats();
          if(row.play.time<0.25)throw Error('stalled');
          row.seeks=[];
          for(const time of [7.65,2.88,11.25,1.3,21.2]){
            const seekStart=Date.now();
            await bounded(page.evaluate(t=>jump(t),time),3500);
            await wait(110);
            const observed=await shot(page,ident+'-seek'+time,rep===0&&temp==='cold');
            row.seeks.push({time,elapsedMs:Date.now()-seekStart,...observed});
          }
          if(rep===0&&temp==='cold'){
            await page.setViewportSize({width:384,height:216});
            await wait(250);
            row.narrow=await shot(page,ident+'-narrow');
            await page.setViewportSize({width:960,height:540});
            await page.evaluate(()=>{document.querySelector('video').playbackRate=1.5;});
            await page.evaluate(()=>document.querySelector('video').play());
            await wait(520);
            await page.evaluate(()=>document.querySelector('video').pause());
            row.rate=await shot(page,ident+'-rate');
            try{
              await bounded(page.evaluate(()=>toggleFullscreen()),2500);
              await wait(150);
              row.fullscreen=await shot(page,ident+'-full');
              await bounded(page.evaluate(()=>toggleFullscreen()),2500);
            }catch{row.fullscreen='unsupported';}
          }
          row.last=await page.evaluate(()=>inspectTrial());
          await bounded(page.evaluate(()=>clearTrial()),4000);
          await wait(160);
          row.post=stats();
          row.teardown={workers:page.workers().length,canvas:await page.locator('canvas').count()};
        }catch(err){
          row.failure=['grant','timeout','media','stalled'].includes(err.message)?err.message:err.name;
          row.failureStage=String(err.stack??'').match(/measure\.cjs:(\d+)/)?.[1];
          await page.reload();
          await page.waitForFunction(()=>window.trialReady);
        }
        row.faults=faults.slice(startFault);
        row.wasmBytes=wasmBytes;
        row.external=external;
        save('trial',result);
        console.log(ident,row.failure??'measured',row.first?.at(-1)?.bottom??0,row.seeks?.length??0);
      }
    }
    await ctx.clearCookies();
    const afterRevoke=await page.evaluate(async()=>Promise.all(['/trial.ass','/trial.sup','/voice']
      .map(async uri=>(await fetch(uri)).status)));
    save(key+'-access',{afterRevoke,external});
  }finally{await browser.close();}
}
async function longRun(mode,origin){
  const browser=await chromium.launch({headless:true});
  const rows=[];
  try{
    const ctx=await browser.newContext({viewport:{width:960,height:540},serviceWorkers:'block'});
    await ctx.addCookies([{name:'trial',value:origin.auth,url:origin.origin,httpOnly:true,sameSite:'Strict'}]);
    const page=await ctx.newPage();
    await ctx.route('**/*',route=>route.request().url().startsWith(origin.origin+'/')?route.continue():route.abort());
    await page.goto(origin.origin);
    await page.waitForFunction(()=>window.trialReady);
    const start=Date.now();
    for(let i=0;i<100&&Date.now()-start<24*60*1000;i++){
      const selected=i%3===1?'hard':mode;
      await page.evaluate(m=>begin(m),selected);
      await page.waitForFunction(()=>typeof events.ready==='number',null,{timeout:10000});
      await page.evaluate(()=>document.querySelector('video').play());
      await wait(11000);
      const mid=await shot(page,mode+'-long-'+i,i%10===0);
      await wait(10500);
      const state=await page.evaluate(()=>inspectTrial());
      const active=stats();
      await bounded(page.evaluate(()=>clearTrial()),5000);
      await wait(250);
      rows.push({i,selected,mid,active,state,after:stats(),workers:page.workers().length,
        canvas:await page.locator('canvas').count(),elapsed:Date.now()-start});
      save('long-'+mode,rows);
      if(i%10===0)console.log('long',mode,i,Math.round((Date.now()-start)/1000));
    }
  }finally{await browser.close();}
}
(async()=>{
  save('environment',fingerprint);
  for(const engine of [chromium,firefox])for(const origin of origins)for(let i=0;i<3;i++){
    try{await measure(engine,origin,i);}
    catch(err){console.log('Trial interrupted',engine.name(),origin.isolated,i,err.name);}
  }
  if(result.length!==96||result.some(r=>r.failure||r.external))process.exitCode=1;
})().catch(e=>{console.log('Measurement failed',e.name);process.exitCode=1;});
