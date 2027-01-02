import JASSUB from 'jassub';
import { PgsRenderer } from 'libpgs';
const video = document.querySelector('video');
const topLabel = document.querySelector('#top');
const bottom = document.querySelector('#bottom');
let instance, media, url, generation = 0;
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
  if (url) URL.revokeObjectURL(url);
  url = undefined;
  video.removeAttribute('src');
  video.load();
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
        if (run===generation) (i?topLabel:bottom).textContent=track.track.activeCues?.[0]?.text??'';
      };
      track.track.oncuechange = paint;
      remove.push(()=>{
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
      libassMemoryLimit:32, libassGlyphLimit:8, workerUrl:'/ass-worker.js',
      wasmUrl:location.origin+'/jassub-worker.wasm', modernWasmUrl:location.origin+'/jassub-worker-modern.wasm',
      wasmWorkerUrl:location.origin+'/jassub-worker.js',modernWasmWorkerUrl:location.origin+'/jassub-worker-modern.js'
    });
  } else {
    url=URL.createObjectURL(new Blob([data],{type:'application/octet-stream'}));
    instance=new PgsRenderer({video,workerUrl:'/pgs-worker.js',subUrl:url});
  }
  await instance.ready;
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
  if(video.requestVideoFrameCallback) video.requestVideoFrameCallback(frame);
  video.onloadeddata=()=>{
    if (run!==generation) return;
    stamp('loaded');
    events.concurrency=navigator.hardwareConcurrency;
    subtitles(mode,run).then(()=>{
      if (run===generation) stamp('ready');
    }).catch(error=>{
      if (run===generation) events.failure=['font','invalid','denied'].includes(error.message)
        ? error.message : 'renderer';
    });
  };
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
window.jump=async time=>{
  if(video.currentTime===time)return;
  const done=new Promise(resolve=>video.addEventListener('seeked',resolve,{once:true}));
  video.currentTime=time;
  await done;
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
