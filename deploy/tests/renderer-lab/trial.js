import JASSUB from 'jassub';
import { PgsRenderer } from 'libpgs';
let video = document.querySelector('video');
const topLabel = document.querySelector('#top');
const bottom = document.querySelector('#bottom');
let instance, media, generation = 0;
const remove = [];
window.events = {};
let start;
function stamp(key) {
  if (!(key in events)) events[key] = performance.now() - start;
}
async function get(path) {
  const response = await fetch(path, {cache: 'no-store'});
  if (!response.ok) throw new Error('denied');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > 256 * 1024 || bytes.byteLength < 8) throw new Error('invalid');
  return bytes;
}
function text(data) {
  return new TextDecoder('utf-8', {fatal:true}).decode(data);
}
window.clearTrial = async () => {
  generation++;
  video.pause();
  remove.splice(0).forEach(f=>f());
  if (instance instanceof JASSUB) await instance.destroy();
  else instance?.dispose();
  instance = undefined;
  media?.destroy();
  media = undefined;
  video.onloadeddata=video.onplaying=video.onplay=null;
  video.removeAttribute('src');
  video.load();
  // A pending library video-frame callback can keep a detached renderer alive.
  const replacement=video.cloneNode(false);
  video.replaceWith(replacement);
  video=replacement;
  document.querySelectorAll('canvas').forEach(c=>c.remove());
  topLabel.textContent = bottom.textContent = '';
};
async function subtitles(mode,run) {
  if (mode === 'hard') return;
  if (mode === 'vtt') {
    const texts = await Promise.all(['/voice','/signs'].map(async p=>text(await get(p))));
    if (run!==generation) return;
    for (const [i,source] of texts.entries()) {
      const track = document.createElement('track');
      const src = URL.createObjectURL(new Blob([source],{type:'text/vtt'}));
      track.kind = 'subtitles';
      track.src = src;
      const loaded = new Promise((resolve,reject)=>{
        track.onload=resolve;
        track.onerror=reject;
      });
      video.append(track);
      track.track.mode='hidden';
      const paint = () => {
        if(run!==generation)return;
        const cue=Array.from(track.track.cues??[]).find(x=>x.startTime<=video.currentTime&&video.currentTime<x.endTime);
        (i?topLabel:bottom).textContent=cue?.text??'';
      };
      track.track.oncuechange = paint;
      video.addEventListener('loadeddata',paint);
      remove.push(()=>{
        video.removeEventListener('loadeddata',paint);
        track.track.oncuechange = null;
        track.remove();
        URL.revokeObjectURL(src);
      });
      await loaded;
      paint();
    }
    return;
  }
  const data=await get(mode==='ass'?'/trial.ass':'/trial.sup');
  if (run!==generation) return;
  if (mode==='ass') {
    const response = await fetch('/font.ttf');
    if (!response.ok || response.headers.get('Content-Length') !== '759720') throw new Error('font');
    const font = new Uint8Array(await response.arrayBuffer());
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',font));
    const hex = [...digest].map(byte => byte.toString(16).padStart(2,'0')).join('');
    if (hex !== '57f73e11f51999432bf7ab22ce55b6f945d5eca1bf824404cfa9ec2e3718c84e') throw new Error('font');
    stamp('font');
    if (run!==generation) return;
    instance=new JASSUB({
      video, subContent:text(data), fonts:[font], defaultFont:'dejavu sans', queryFonts:false,
      libassMemoryLimit:16, libassGlyphLimit:4, workerUrl:'/ass-worker.js',
      wasmUrl:location.origin+'/jassub-worker.wasm', modernWasmUrl:location.origin+'/jassub-worker.wasm',
      wasmWorkerUrl:location.origin+'/jassub-worker.js',modernWasmWorkerUrl:location.origin+'/jassub-worker.js'
    });
  } else {
    // This fixture authors PTS zero. Validate the demuxed PCS clock against every authored edge.
    const view=new DataView(data);
    const markers=[0,2750,3000,5700,6000,7500,9750,10000,13800,15000,18750,20000,23500];
    const ticks=[];
    for(let i=0;i<data.byteLength;i+=13+view.getUint16(i+11)){
      if(view.getUint16(i)!==0x5047||i+13+view.getUint16(i+11)>data.byteLength)throw Error('invalid');
      if(view.getUint8(i+10)===22)ticks.push(view.getUint32(i+2));
    }
    if(ticks.length!==markers.length||markers.some((ms,i)=>ticks[i]-ticks[0]!==90*ms))throw Error('invalid');
    events.originTicks=ticks[0];
    instance=new PgsRenderer({video,workerUrl:'/pgs-worker.js',timeOffset:ticks[0]/90000});
    await instance.loadFromBuffer(data);
    if(run!==generation)return;
    // libpgs 0.9 initializes its previous index to zero, suppressing the first PCS.
    // Invalidate that cache with the public empty timestamp before painting the actual clock.
    instance.renderAtTimestamp(-1);
    instance.renderAtTimestamp(video.currentTime+instance.timeOffset);
  }
  const renderer=instance;
  if(run!==generation)return;
  await renderer.ready;
  if(run!==generation)return;
  const paint=async()=>{
    if(run!==generation||video.readyState<2)return;
    const mediaTime=video.currentTime;
    if(mode==='ass')await renderer.manualRender({mediaTime,width:video.videoWidth,height:video.videoHeight,
      expectedDisplayTime:performance.now()},true);
    else renderer.renderAtTimestamp(mediaTime+renderer.timeOffset);
    if(run===generation)stamp('draw');
  };
  for(const type of ['loadeddata','seeked','play','pause']){
    video.addEventListener(type,paint);
    remove.push(()=>video.removeEventListener(type,paint));
  }
  if(mode==='pgs'&&video.requestVideoFrameCallback){
    const tick=(_,frame)=>{
      if(run!==generation)return;
      renderer.renderAtTimestamp(frame.mediaTime+renderer.timeOffset);
      ticket=video.requestVideoFrameCallback(tick);
    };
    let ticket=video.requestVideoFrameCallback(tick);
    remove.push(()=>video.cancelVideoFrameCallback(ticket));
  }
  await paint();
}
window.begin = async mode=>{
  await window.clearTrial();
  const run=++generation;
  window.events={mode,isolated:crossOriginIsolated,pip:!!document.pictureInPictureEnabled,docPip:!!window.documentPictureInPicture};
  performance.clearResourceTimings();
  start=performance.now();
  video.muted=true;
  video.playbackRate=1;
  media=new Hls({enableWorker:false,maxBufferLength:24});
  media.on(Hls.Events.ERROR,(_,e)=>{if(e.fatal) events.failure=e.type;});
  const frame=()=>{
    if(run===generation) stamp('frame');
  };
  if(video.requestVideoFrameCallback){
    const ticket=video.requestVideoFrameCallback(frame);
    remove.push(()=>video.cancelVideoFrameCallback(ticket));
  }
  video.onplay=()=>stamp('playEvent');
  video.onplaying=()=>stamp('playing');
  video.onloadeddata=()=>{
    if (run!==generation) return;
    stamp('loaded');
    events.concurrency=navigator.hardwareConcurrency;
  };
  subtitles(mode,run).then(()=>{
      if (run===generation) stamp('ready');
    }).catch(error=>{
      if (run===generation) events.failure=['font','invalid','denied'].includes(error.message)
        ? error.message : 'renderer';
    });
  media.attachMedia(video);
  media.loadSource((mode==='hard'?'/hard':'/sub')+'/master.m3u8');
};
window.inspectTrial = () => {
  const q=video.getVideoPlaybackQuality();
  return {...events,now:performance.now()-start,time:video.currentTime,paused:video.paused,
    height:video.videoHeight,frames:q.totalVideoFrames,dropped:q.droppedVideoFrames,
    layers:document.querySelectorAll('canvas').length,
    wasm:performance.getEntriesByType('resource').filter(x=>x.name.endsWith('.wasm')).length,
    bytes:performance.getEntriesByType('resource').reduce((n,x)=>n+x.transferSize,0)};
};
window.playTrial=()=>{
  stamp('playRequest');
  video.play().catch(()=>events.failure='play');
  return events.playRequest;
};
window.jump=async time=>{
  events.seekStart=performance.now()-start;
  delete events.seekEnd;
  if(video.currentTime===time)return;
  const done=new Promise(resolve=>video.addEventListener('seeked',resolve,{once:true}));
  video.currentTime=time;
  await done;
  events.seekEnd=performance.now()-start;
};
window.checkDeny=async()=>{
  const rejected=[];
  for(const path of ['/expired','/denied','/bad-sup','/missing']) {
    try { await get(path); } catch {rejected.push(path);}
  }
  return rejected.length;
};
window.toggleFullscreen=async()=>{
  if (document.fullscreenElement) await document.exitFullscreen();
  else await document.querySelector('main').requestFullscreen();
};
window.trialReady=true;
