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
function stats(detail=false){
  let pss=0,privateBytes=0,rollups=0;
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
      if(detail){
        const rollup=fs.readFileSync('/proc/'+pid+'/smaps_rollup','utf8');
        pss+=Number(rollup.match(/^Pss:\s+(\d+)/m)[1])*1024;
        for(const m of rollup.matchAll(/^Private_(?:Dirty|Clean):\s+(\d+)/gm))privateBytes+=Number(m[1])*1024;
        rollups++;
      }
    }catch{}
  }
  return {ms:Date.now(),bytes,ticks,threads,count,pss,privateBytes,rollups};
}
async function shot(page,key,keep=true){
  const before=await page.evaluate(()=>inspectTrial());
  const data=await page.screenshot({timeout:5000,scale:'css'});
  const after=await page.evaluate(()=>inspectTrial());
  if(keep) fs.writeFileSync(path.join(root,key+'.png'),data);
  const score=await page.evaluate(async encoded=>{
    const b=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
    const pic=await createImageBitmap(new Blob([b],{type:'image/png'}));
    let c=window.scorer;
    if(c?.width!==pic.width||c?.height!==pic.height)c=window.scorer=new OffscreenCanvas(pic.width,pic.height);
    const ctx=c.getContext('2d');
    ctx.drawImage(pic,0,0);
    const area=(y,h)=>{
      const rgba=ctx.getImageData(0,Math.floor(pic.height*y),pic.width,Math.floor(pic.height*h)).data;
      let n=0,mask=0;
      for(let i=0;i<rgba.length;i+=4)if(rgba[i]>140&&rgba[i+1]>130){
        n++;
        mask=(Math.imul(mask,31)+i)|0;
      }
      return [n,mask];
    };
    const [top,a]=area(0.02,0.24),[bottom,bottomMask]=area(0.74,0.24);
    const score={top,bottom,mask:[a,bottomMask]};
    pic.close();
    return score;
  },data.toString('base64'));
  const end=await page.evaluate(()=>inspectTrial());
  return {before:before.now,after:after.now,clock:[before.time,after.time],...score,
    cost:end.now-before.now,frame:end.frame,ready:end.ready,draw:end.draw,seekEnd:after.seekEnd};
}
async function observe(page,key,start,keep,gap=false,prior=null){
  const samples=[];
  let matched=false;
  do{
    const sample=await shot(page,key+'-'+samples.length,keep);
    samples.push(sample);
    const expected=gap ? sample.top<=80&&sample.bottom<=80 : sample.top>80&&sample.bottom>80;
    const changed=!prior||sample.mask.every((hash,i)=>hash!==prior.mask[i]);
    if(expected&&changed&&(!prior||sample.seekEnd>=start)){matched=true;break;}
  }while(samples.at(-1).after-start<750);
  const last=samples.at(-1);
  // Classify the first matching mask back to the first observed destination pixels.
  // Retain both endpoints of the actual acquisition, including any straddled deadline.
  const seen=matched?samples.findIndex(x=>x.mask.every((v,i)=>v===last.mask[i])):-1;
  return {samples,matched,upper:seen<0?null:samples[seen].after-start,
    lower:seen>0?samples[seen-1].before-start:0};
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
    page.on('console',msg=>{
      if(msg.type()==='error'){
        const category=['wasm','worker','font','memory','network','canvas','webgl'].find(k=>msg.text().toLowerCase().includes(k));
        faults.push(category??'console-error');
      }
    });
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
          row.pre=stats(true);
          row.peak=row.pre;
          row.sampler=setInterval(()=>{
            const sample=stats();
            if(sample.bytes>row.peak.bytes)row.peak=sample;
          },100);
          wasmBytes=0;
          workerScriptRequests=0;
          await bounded(page.evaluate(value=>begin(value),mode),8000);
          await page.waitForFunction(()=>typeof events.loaded==='number'||events.failure,null,{timeout:11000});
          row.initial=await page.evaluate(()=>inspectTrial());
          if(row.initial.failure)throw Error('media');
          const keep=rep===0&&temp==='cold';
          row.paused=await observe(page,ident+'-first',row.initial.loaded,keep);
          row.first=row.paused.samples;
          row.active=stats(true);
          row.workers=page.workers().length;
          const start=await page.evaluate(()=>playTrial());
          row.started=await observe(page,ident+'-play',start,keep);
          row.playing=row.started.samples.at(-1);
          await page.waitForFunction(()=>typeof events.playing==='number'&&typeof events.ready==='number');
          row.workerScriptRequests=workerScriptRequests;
          row.playBase=stats();
          // Score pixels outside this CPU window for every renderer and control.
          await wait(1300);
          await page.evaluate(()=>document.querySelector('video').pause());
          row.play=await page.evaluate(()=>inspectTrial());
          row.cpu=stats(true);
          if(row.play.time<0.25||row.play.failure)throw Error('stalled');
          row.seeks=[];
          let prior=await shot(page,ident+'-pre',false);
          for(const time of [7.65,2.88,11.25,1.3,21.2]){
            const seekStart=await page.evaluate(t=>{jump(t);return events.seekStart;},time);
            const trace=await observe(page,ident+'-seek'+time,seekStart,keep,time===2.88,prior);
            await page.waitForFunction(()=>typeof events.seekEnd==='number',null,{timeout:3500});
            prior=trace.samples.at(-1);
            row.seeks.push({time,seekStart,elapsedMs:trace.upper,...trace,...prior});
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
          row.post=stats(true);
          row.teardown={workers:page.workers().length,canvas:await page.locator('canvas').count()};
        }catch(err){
          row.failure=['grant','timeout','media','stalled'].includes(err.message)?err.message:err.name;
          row.failureState=await bounded(page.evaluate(()=>inspectTrial()),500).catch(()=>null);
          row.failureStage=String(err.stack??'').match(/measure\.cjs:(\d+)/)?.[1];
          await page.reload();
          await page.waitForFunction(()=>window.trialReady);
        }
        clearInterval(row.sampler);
        delete row.sampler;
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
      const before=stats(true);
      let peak=before;
      const timer=setInterval(()=>{const s=stats();if(s.bytes>peak.bytes)peak=s;},250);
      timer.unref();
      await page.evaluate(m=>begin(m),selected);
      await page.waitForFunction(()=>typeof events.ready==='number',null,{timeout:10000});
      await page.evaluate(()=>document.querySelector('video').play());
      await wait(11000);
      const mid=await shot(page,mode+'-long-'+i,i%10===0);
      await wait(10500);
      const state=await page.evaluate(()=>inspectTrial());
      const active=stats(true);
      clearInterval(timer);
      await bounded(page.evaluate(()=>clearTrial()),5000);
      await wait(250);
      const early=stats(true);
      await wait(1000);
      rows.push({i,selected,mid,active,state,before,early,peak,after:stats(true),workers:page.workers().length,
        canvas:await page.locator('canvas').count(),elapsed:Date.now()-start});
      save('long-'+mode,rows);
      if(i%10===0)console.log('long',mode,i,Math.round((Date.now()-start)/1000));
    }
  }finally{await browser.close();}
}
(async()=>{
  save('environment',fingerprint);
  const mode=process.env.LAB_CASE;
  if(['ass','pgs','vtt','hard'].includes(mode))return longRun(mode,origins[0]);
  if(mode!=='short')throw Error('sample');
  for(const engine of [chromium,firefox])for(const origin of origins)for(let i=0;i<3;i++){
    try{await measure(engine,origin,i);}
    catch(err){console.log('Trial interrupted',engine.name(),origin.isolated,i,err.name);}
  }
  if(result.length!==96||result.some(r=>r.failure||r.external))process.exitCode=1;
})().catch(e=>{console.log('Measurement failed',e.name);process.exitCode=1;});
