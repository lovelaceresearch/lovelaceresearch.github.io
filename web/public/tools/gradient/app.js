// Ambient Gradient (github.com/chanulee/ambient-gradient). The four scan methods and the colour extraction are the
// original’s; motion, playback and export were extended here. The interface follows the shared UI (../ui.css, ../ui.js).
UI.topBar('gradient');
const toast=UI.toast, $=s=>document.querySelector(s), M=ambientMotion();
const demoColors=['#d8d3c9','#93aca2','#c4aab9','#485a5b'];
const methodNotes={
  stripes:'Each row takes the most common colour in a narrow centre strip. Hard edges stay hard.',
  soft:'Stripes, then each row is averaged with nearby rows of a similar colour. Small jitter settles; strong edges stay.',
  accent:'Stripes, with some of a second, vivid colour mixed into rows that have one.',
  zen:'86% Soft Scan and 14% a wide blur of the stripes, so broad colour flows connect.',
  time:'Prototype. Over time, each row goes through the colours it holds across the picture’s width, and back. In one cycle it shows them in the picture’s own proportions.'};
const state={flow:20,wave:25,timeTable:null,p3:false,shape:'linear',join:'blend',spin:25,detail:100,blur:0,method:'stripes',scanWidth:12,softness:28,
  playing:!matchMedia('(prefers-reduced-motion: reduce)').matches,clock:0,drift:40,shimmer:40,motionSpeed:50,
  inputImage:null,imageProfile:null,profilePixels:null,framePixels:null,strip:null,imageColors:null,imageVisible:true,sourceUrl:null,frame:0,
  size:'window',custom:{w:2560,h:1440},format:'png',quality:{jpeg:92,webp:90,avif:70},withImage:true,
  duration:10,fps:30,bitrate:'high',container:'',loop:true,recorder:null};
let canvas=$('#art');const stage=$('#stage'),sourceImage=$('#sourceImage');
function currentColors(){return state.imageColors||demoColors}
// the working colour space: every canvas the picture passes through uses it, so Display P3 colours survive to the export
const CAN_P3=(()=>{try{return document.createElement('canvas').getContext('2d',{colorSpace:'display-p3'}).getContextAttributes().colorSpace==='display-p3'}catch{return false}})();
const space=()=>state.p3?'display-p3':'srgb';
const ctxOf=(c,options={})=>c.getContext('2d',{colorSpace:space(),...options});
const pixelsOf=(data,height)=>new ImageData(data,1,height,{colorSpace:space()});
function rgb(hex){return [0,2,4].map(i=>parseInt(hex.slice(i+1,i+3),16))}
function hexOf(color){return '#'+color.map(v=>Math.round(v).toString(16).padStart(2,'0')).join('')}
function keyColorRole(hex){const [r,g,b]=rgb(hex).map(v=>v/255),max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;if(delta<.12)return max>.82?'White':max<.2?'Ink':'Gray';let hue=0;if(max===r)hue=((g-b)/delta+(g<b?6:0))/6;else if(max===g)hue=((b-r)/delta+2)/6;else hue=((r-g)/delta+4)/6;return hue<.055||hue>.95?'Red':hue<.09?(max<.72?'Brown':'Orange'):hue<.12?'Sand':hue<.17?'Gold':hue<.24?'Lime':hue<.43?'Green':hue<.55?'Cyan':hue<.72?'Blue':hue<.87?'Violet':'Pink'}

// ---- from image to a one-pixel-wide colour profile (the original’s methods)
function makeProfile(img,algorithm='center'){
  const scale=Math.min(1,768/Math.max(img.naturalWidth,img.naturalHeight)),w=Math.max(1,Math.round(img.naturalWidth*scale)),h=Math.max(1,Math.round(img.naturalHeight*scale));
  const sample=document.createElement('canvas'),sampleCtx=ctxOf(sample,{willReadFrequently:true});sample.width=w;sample.height=h;sampleCtx.fillStyle='#fff';sampleCtx.fillRect(0,0,w,h);sampleCtx.imageSmoothingEnabled=true;sampleCtx.imageSmoothingQuality='high';sampleCtx.drawImage(img,0,0,w,h);
  const pixels=sampleCtx.getImageData(0,0,w,h).data,profile=document.createElement('canvas'),profileCtx=ctxOf(profile,{willReadFrequently:true});profile.width=1;profile.height=h;
  if(algorithm==='center'){
    profileCtx.putImageData(pixelsOf(PaletteProjection.scanProfile(pixels,w,h,state.scanWidth),h),0,0);return profile;
  }
  const row=profileCtx.createImageData(1,h);
  const setMode=(y,left,right,accent=false)=>{
    const bins=new Map();
    for(let x=Math.max(0,left);x<Math.min(w,right);x++){
      const p=(y*w+x)*4,a=pixels[p+3]/255,r=pixels[p]*a+255*(1-a),g=pixels[p+1]*a+255*(1-a),b=pixels[p+2]*a+255*(1-a),key=(r>>4)*256+(g>>4)*16+(b>>4),bin=bins.get(key)||[0,0,0,0];
      bin[0]+=r;bin[1]+=g;bin[2]+=b;bin[3]++;bins.set(key,bin);
    }
    let mode=null,best=-Infinity;for(const bin of bins.values())if(bin[3]>best){mode=bin;best=bin[3]}
    let color=mode.slice(0,3).map(value=>value/mode[3]);
    if(accent&&mode){
      const minCount=Math.max(1,(Math.min(w,right)-Math.max(0,left))*.025);let vivid=null,vividScore=0;
      for(const bin of bins.values()){
        const candidate=bin.slice(0,3).map(value=>value/bin[3]),max=Math.max(...candidate),min=Math.min(...candidate),saturation=max?(max-min)/max:0,separation=Math.hypot(...candidate.map((value,c)=>value-color[c]));
        if(bin===mode||bin[3]<minCount||saturation<.2||separation<38)continue;
        const score=bin[3]/Math.max(1,right-left)*(.35+.65*saturation);
        if(score>vividScore){vivid=bin;vividScore=score}
      }
      if(vivid){const accentColor=vivid.slice(0,3).map(value=>value/vivid[3]),mix=Math.min(.56,.14+vivid[3]/Math.max(1,right-left)*1.4),baseLab=toLab(color),accentLab=toLab(accentColor);color=fromLab(baseLab.map((value,c)=>value*(1-mix)+accentLab[c]*mix))}
    }
    const i=y*4;row.data[i]=color[0];row.data[i+1]=color[1];row.data[i+2]=color[2];row.data[i+3]=255;
  };
  const left=Math.floor(w*(.5-state.scanWidth/200)),right=Math.max(left+1,Math.ceil(w*(.5+state.scanWidth/200)));
  for(let y=0;y<h;y++)setMode(y,left,right,algorithm==='accent');
  profileCtx.putImageData(row,0,0);return profile;
}
function blurProfile(pixels,height,sigma){
  const output=new Float32Array(height*3),radius=Math.max(1,Math.ceil(sigma*3));
  for(let y=0;y<height;y++){
    let total=0;const sums=[0,0,0];
    for(let offset=-radius;offset<=radius;offset++){
      const sourceY=Math.max(0,Math.min(height-1,y+offset)),weight=Math.exp(-.5*(offset/sigma)**2),index=sourceY*4;
      total+=weight;for(let c=0;c<3;c++)sums[c]+=pixels[index+c]*weight;
    }
    for(let c=0;c<3;c++)output[y*3+c]=sums[c]/total;
  }
  return output;
}
function bilateralProfile(pixels,height,softness){
  const output=new Uint8ClampedArray(height*4),sigma=Math.max(1,height*(.003+softness*.00025)),radius=Math.ceil(sigma*3),rangeSigma=.09+softness*.003;
  for(let y=0;y<height;y++){
    const center=y*4,lab=toLab([pixels[center],pixels[center+1],pixels[center+2]]),sum=[0,0,0];let total=0;
    for(let dy=-radius;dy<=radius;dy++){
      const source=Math.max(0,Math.min(height-1,y+dy)),index=source*4,color=toLab([pixels[index],pixels[index+1],pixels[index+2]]),distance=Math.hypot(color[0]-lab[0],color[1]-lab[1],color[2]-lab[2]);
      const weight=Math.exp(-.5*(dy/sigma)**2-.5*(distance/rangeSigma)**2);total+=weight;
      for(let c=0;c<3;c++)sum[c]+=pixels[index+c]*weight;
    }
    for(let c=0;c<3;c++)output[center+c]=sum[c]/total;output[center+3]=255;
  }
  return output;
}
function makeZenProfile(pixels,height,softness){
  const edgeAware=bilateralProfile(pixels,height,softness),broad=blurProfile(pixels,height,Math.max(2,height*.055)),output=new Uint8ClampedArray(height*4);
  for(let y=0;y<height;y++)for(let c=0;c<3;c++)output[y*4+c]=edgeAware[y*4+c]*.86+broad[y*3+c]*.14;
  for(let y=0;y<height;y++)output[y*4+3]=255;
  return output;
}
function toLab(color){
  const [r,g,b]=color.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4});
  const l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b),m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b),s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
  return [.2104542553*l+.793617785*m-.0040720468*s,1.9779984951*l-2.428592205*m+.4505937099*s,.0259040371*l+.7827717662*m-.808675766*s];
}
function fromLab([L,a,b]){
  const l=(L+.3963377774*a+.2158037573*b)**3,m=(L-.1055613458*a-.0638541728*b)**3,s=(L-.0894841775*a-1.291485548*b)**3;
  const linear=[4.0767416621*l-3.3077115913*m+.2309699292*s,-1.2684380046*l+2.6097574011*m-.3413193965*s,-.0041960863*l-.7034186147*m+1.707614701*s];
  return linear.map(v=>Math.max(0,Math.min(255,255*(v<=.0031308?12.92*v:1.055*Math.max(0,v)**(1/2.4)-.055))));
}
function extractColors(img){
  const scale=Math.min(1,192/Math.max(img.naturalWidth,img.naturalHeight)),sample=document.createElement('canvas'),w=Math.max(1,Math.round(img.naturalWidth*scale)),h=Math.max(1,Math.round(img.naturalHeight*scale));
  sample.width=w;sample.height=h;const sampleCtx=sample.getContext('2d',{willReadFrequently:true});sampleCtx.drawImage(img,0,0,w,h);
  return PaletteProjection.extractColors(sampleCtx.getImageData(0,0,w,h).data,w,h);
}
function installProfile(img){
  const algorithm=state.method==='accent'?'accent':'center';
  state.imageProfile=makeProfile(img,algorithm);
  const raw=ctxOf(state.imageProfile,{willReadFrequently:true}).getImageData(0,0,1,state.imageProfile.height).data,height=state.imageProfile.height;
  state.profilePixels=state.method==='soft'?bilateralProfile(raw,height,state.softness):state.method==='zen'?makeZenProfile(raw,height,state.softness):raw;
  state.timeTable=state.method==='time'?timeTable(img):null;
}

// ---- motion (motion.js). One period, set by Speed, drives everything
// Time Axis reads the whole picture (see time-axis.js). The table is kept for the picture it was made from
const madeTables=new WeakMap();
function timeTable(img){
  let made=madeTables.get(img);if(made?.p3===state.p3)return made.table;
  const scale=Math.min(1,768/Math.max(img.naturalWidth,img.naturalHeight)),w=Math.max(1,Math.round(img.naturalWidth*scale)),h=Math.max(1,Math.round(img.naturalHeight*scale));
  const c=document.createElement('canvas');c.width=w;c.height=h;const g=ctxOf(c,{willReadFrequently:true});g.imageSmoothingQuality='high';g.drawImage(img,0,0,w,h);
  made={p3:state.p3,table:TimeAxis.build(g.getImageData(0,0,w,h).data,w,h,toLab)};madeTables.set(img,made);return made.table;
}
let softened={};
function softenedTable(){
  if(softened.from!==state.timeTable||softened.flow!==state.flow)softened={from:state.timeTable,flow:state.flow,table:TimeAxis.smooth(state.timeTable,state.flow)};
  return softened.table;
}
// the column the motion reads from: the profile (or the demo colours), held in fewer, thicker bands when detail is low
let held={};
function baseColumn(){
  const source=state.imageProfile?state.profilePixels:null,detail=state.detail;
  if(held.source===source&&held.detail===detail&&held.p3===state.p3&&held.data)return held.data;
  let raw=source;
  if(!raw){const c=document.createElement('canvas');c.width=1;c.height=256;const g=ctxOf(c,{willReadFrequently:true}),fade=g.createLinearGradient(0,0,0,256);demoColors.forEach((color,i)=>fade.addColorStop(i/(demoColors.length-1),color));g.fillStyle=fade;g.fillRect(0,0,1,256);raw=g.getImageData(0,0,1,256).data}
  const rows=raw.length/4,bands=M.bandCount(rows,detail),data=new Uint8ClampedArray(rows*4);
  for(let y=0;y<rows;y++){const from=M.bandRow(y,rows,bands);for(let c=0;c<4;c++)data[y*4+c]=raw[from*4+c]}
  held={source,detail,p3:state.p3,data};return data;
}
// this moment’s column: moved along the rows’ own colours, or drifted and lit
function movingColumn(t,loop){
  if(state.method==='time'&&state.timeTable&&state.imageProfile)return M.travelling(softenedTable(),t,loop,state);
  const pixels=baseColumn();
  return state.imageProfile?M.drifting(pixels,t,loop,state):new Uint8ClampedArray(pixels);
}
const blurColumn=column=>M.blur(column,state.blur);
// round shapes turn about the middle (the stage sits beside the controls, so its middle is the middle of the free area)
function centreOf(width,height){return [width/2,height/2]}
function paint(target,w,h,t=state.clock,loop=0,onScreen=true){
  const ctx=ctxOf(target);if(!w||!h)return;
  const column=blurColumn(movingColumn(t,loop));state.framePixels=column;
  M.draw(ctx,w,h,column,state,{t,loop,centre:centreOf(w,h,onScreen),p3:state.p3,keep:state});
}
let lastTick=0;
function tick(now){
  if(state.playing)state.clock+=Math.max(0,Math.min(.1,(now-lastTick)/1000));
  lastTick=now;paint(canvas,canvas.width,canvas.height);
  state.frame=state.playing&&state.imageProfile?requestAnimationFrame(tick):0;
}
function draw(){if(state.frame)cancelAnimationFrame(state.frame);lastTick=performance.now();tick(lastTick)}
function setPlaying(on){state.playing=on;syncPlay();draw()}
function syncPlay(){const b=$('#play');b.disabled=$('#exportCode').disabled=!state.imageProfile;b.firstChild.textContent=state.playing&&state.imageProfile?'Pause ':'Play ';b.setAttribute('aria-pressed',String(state.playing))}
function updateMotionNote(){
  const T=M.period(state.motionSpeed),time=state.method==='time';
  $('#drift').disabled=$('#shimmer').disabled=time;
  if(time){$('#motionNote').textContent=`One cycle takes about ${Math.round(T*2)} s. Drift and shimmer are off, so each row keeps its own colour proportions.`;return}
  $('#motionNote').textContent=`Bands drift up to ±${(6.5*state.drift/100).toFixed(1)}% of the height; light moves by up to ±${(M.shimmerBase(state.method)*4*state.shimmer/100).toFixed(0)} of 255. One cycle takes about ${Math.round(T)} s.`;
}

// ---- the window, and what gets exported
function windowSize(){const r=stage.getBoundingClientRect(),scale=Math.min(devicePixelRatio||1,2);return {width:Math.max(90,Math.round(r.width*scale)),height:Math.max(70,Math.round(r.height*scale))}}
const SIZES={'1080p':[1920,1080],'4k':[3840,2160],square:[2160,2160],story:[1080,1920]};
function outputSize(){
  if(state.size==='window')return windowSize();
  const [w,h]=SIZES[state.size]||[state.custom.w,state.custom.h],clamp=v=>Math.max(16,Math.min(8192,Math.round(v)||16));
  return {width:clamp(w),height:clamp(h)};
}
function resize(){const size=windowSize();canvas.width=size.width;canvas.height=size.height;syncExport();draw()}
// where the input picture goes in an export: as on screen for a window-sized one, centred otherwise
function imageRect(width,height){
  if(!state.withImage||!state.imageProfile||!sourceImage.naturalWidth)return null;
  const onScreen=state.size==='window';
  if(onScreen&&!sourceImage.hidden){
    const s=stage.getBoundingClientRect(),r=sourceImage.getBoundingClientRect(),k=width/s.width;
    return {x:(r.left-s.left)*k,y:(r.top-s.top)*k,w:r.width*k,h:r.height*k};
  }
  const k=Math.min(width*.5/sourceImage.naturalWidth,height*.66/sourceImage.naturalHeight),w=sourceImage.naturalWidth*k,h=sourceImage.naturalHeight*k,[cx,cy]=centreOf(width,height,onScreen);
  return {x:cx-w/2,y:cy-h/2,w,h};
}
// one finished frame, with the picture on top
function frameInto(out,t,loop=0){
  const {width,height}=out,ctx=ctxOf(out);
  paint(out,width,height,t,loop,state.size==='window');
  const r=imageRect(width,height);if(r){ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(sourceImage,r.x,r.y,r.w,r.h)}
}
// AVIF goes through the converter’s encoder (../avif/worker.js)
let avif=null,avifId=0;const avifJobs=new Map();
function avifStop(message){avifJobs.forEach(j=>j.reject(new Error(message)));avifJobs.clear();avif?.terminate();avif=null}
function encodeAvif(image,quality){
  if(!avif){
    avif=new Worker('/tools/avif/worker.js',{type:'module'});
    avif.onmessage=({data})=>{if(data.type==='failed')return avifStop('The AVIF encoder could not start');const job=avifJobs.get(data.id);if(!job)return;if(data.type==='done'){avifJobs.delete(data.id);job.resolve(data.data)}else avifStop(data.error)};
    avif.onerror=e=>{e.preventDefault();avifStop('The AVIF encoder stopped')};
  }
  return new Promise((resolve,reject)=>{
    const id=++avifId,pixels=image.data.buffer;avifJobs.set(id,{resolve,reject});
    avif.postMessage({id,pixels,width:image.width,height:image.height,p3:image.colorSpace==='display-p3',options:{quality,qualityAlpha:-1,speed:6,subsample:1,enableSharpYUV:false,chromaDeltaQ:false,sharpness:0,denoiseLevel:0,tune:0,tileRowsLog2:0,tileColsLog2:0,bitDepth:8}},[pixels]);
  });
}
const FORMATS={png:'PNG',jpeg:'JPEG',webp:'WebP',avif:'AVIF'};
async function exportImage(){
  const {width,height}=outputSize(),out=document.createElement('canvas'),button=$('#export'),format=state.format;out.width=width;out.height=height;
  button.disabled=true;
  try{
    if(!ctxOf(out,{willReadFrequently:format==='avif'}))throw new Error('This size is too large for the browser');
    frameInto(out,state.clock);
    let blob;
    if(format==='avif'){button.firstChild.textContent='Encoding AVIF… ';blob=new Blob([await encodeAvif(ctxOf(out).getImageData(0,0,width,height),state.quality.avif)],{type:'image/avif'})}
    else{blob=await new Promise(done=>out.toBlob(done,`image/${format}`,format==='png'?undefined:state.quality[format]/100));if(!blob||blob.type!==`image/${format}`)throw new Error(`This browser can’t save ${FORMATS[format]}`)}
    download(blob,`ambient-gradient-${width}x${height}.${format==='jpeg'?'jpg':format}`);
  }catch(e){toast(e.message||'Export failed',4000)}
  finally{button.disabled=false;syncExport()}
}
// the column’s colours as sRGB numbers (a conversion only when working in Display P3)
function inSrgb(column){
  if(!state.p3)return column;
  const rows=column.length/4,wide=document.createElement('canvas'),flat=document.createElement('canvas');wide.width=flat.width=1;wide.height=flat.height=rows;
  ctxOf(wide).putImageData(pixelsOf(column,rows),0,0);
  const g=flat.getContext('2d',{colorSpace:'srgb',willReadFrequently:true});g.drawImage(wide,0,0);return g.getImageData(0,0,1,rows).data;
}
// SVG: linear and radial gradients for lines and rings; SVG has no sweep, so that one is drawn as thin wedges
function exportSvg(){
  const {width,height}=outputSize(),onScreen=state.size==='window',column=inSrgb(blurColumn(movingColumn(state.clock,0))),[cx,cy]=centreOf(width,height,onScreen),n=v=>+v.toFixed(2);
  const stops=colours=>M.stops(colours,state.blur===0,M.rgbText).map(([offset,colour])=>`<stop offset="${n(offset*100)}%" stop-color="${colour}"/>`).join('');
  const reach=Math.hypot(Math.max(cx,width-cx),Math.max(cy,height-cy));
  let body;
  if(state.shape==='linear')body=`<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">${stops(M.triples(column))}</linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>`;
  else if(state.shape==='rings')body=`<defs><radialGradient id="g" gradientUnits="userSpaceOnUse" cx="${n(cx)}" cy="${n(cy)}" r="${n(reach)}">${stops(M.triples(column))}</radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>`;
  else{
    const colours=M.ring(column,state.join),count=colours.length,turn=M.spin(state.clock,0,state.spin)-Math.PI/2,far=reach*1.05,point=a=>`${n(cx+far*Math.cos(a))} ${n(cy+far*Math.sin(a))}`;
    // [from, to, colour] in turns: the flat bands themselves with hard edges, else thin steps along the blend
    const wedges=[],round=c=>c.map(Math.round).join(',');
    if(state.blur===0)colours.forEach((c,i)=>{const last=wedges.at(-1),colour=round(c);if(last&&last[2]===colour)last[1]=(i+1)/count;else wedges.push([i/count,(i+1)/count,colour])});
    else for(let i=0;i<1440;i++){const at=(i+.5)/1440*count-.5,i0=Math.max(0,Math.floor(at)),i1=Math.min(count-1,i0+1),f=Math.max(0,Math.min(1,at-i0));wedges.push([i/1440,(i+1)/1440,round(colours[i0].map((v,c)=>v*(1-f)+colours[i1][c]*f))])}
    // each wedge reaches a little under the next, so no seam shows between them
    body=wedges.map(([from,to,colour],i)=>`<path d="M${n(cx)} ${n(cy)}L${point(turn+2*Math.PI*from)}L${point(turn+2*Math.PI*to+(i<wedges.length-1?.004:0))}Z" fill="rgb(${colour})"/>`).join('');
  }
  let image='';const r=imageRect(width,height);
  if(r){
    const embed=document.createElement('canvas');embed.width=Math.max(1,Math.min(sourceImage.naturalWidth,Math.round(r.w)));embed.height=Math.max(1,Math.round(embed.width*r.h/r.w));embed.getContext('2d').drawImage(sourceImage,0,0,embed.width,embed.height);
    image=`<image x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" href="${embed.toDataURL('image/png')}"/>`;
  }
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}${image}</svg>`;
  download(new Blob([svg],{type:'image/svg+xml;charset=utf-8'}),`ambient-gradient-${width}x${height}.svg`);
}
// ---- video: recorded in real time from a canvas of the chosen size
const VIDEO_TYPES=[['mp4','video/mp4;codecs=avc1.640034'],['mp4','video/mp4'],['webm','video/webm;codecs=vp9'],['webm','video/webm;codecs=vp8'],['webm','video/webm']];
const videoTypes=()=>VIDEO_TYPES.filter(([,type],i,all)=>window.MediaRecorder?.isTypeSupported?.(type)).filter(([ext],i,all)=>all.findIndex(x=>x[0]===ext)===i);
const MEGABITS={standard:4,high:8,max:16};   // per megapixel at 30 frames a second
function recordVideo(){
  if(state.recorder){state.recorder.cancelled=true;state.recorder.stop();return}
  const type=videoTypes().find(([ext])=>ext===state.container);
  if(!canvas.captureStream||!type){toast('Video recording is not available in this browser');return}
  const size=outputSize(),width=size.width&~1,height=size.height&~1,out=document.createElement('canvas');out.width=width;out.height=height;
  out.getContext('2d',{colorSpace:'srgb'});   // video is saved in sRGB
  const {duration,fps,loop}=state,origin=loop?0:state.clock;frameInto(out,origin,loop?duration:0);
  const stream=out.captureStream(fps),bits=Math.round(MEGABITS[state.bitrate]*1e6*width*height/1e6*fps/30);
  let recorder;try{recorder=new MediaRecorder(stream,{mimeType:type[1],videoBitsPerSecond:bits})}catch{stream.getTracks().forEach(track=>track.stop());toast('This size or format can’t be recorded here');return}
  const button=$('#recordVideo'),chunks=[];state.recorder=recorder;
  const done=()=>{state.recorder=null;button.textContent='Record video';stream.getTracks().forEach(track=>track.stop())};
  recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
  recorder.onerror=()=>{recorder.cancelled=true;done();toast('Video recording failed')};
  recorder.onstop=()=>{done();if(!recorder.cancelled&&chunks.length)download(new Blob(chunks,{type:recorder.mimeType||type[1]}),`ambient-gradient-${width}x${height}.${type[0]}`)};
  recorder.start(250);const start=performance.now();
  const frame=now=>{if(state.recorder!==recorder||recorder.state!=='recording')return;const t=Math.max(0,(now-start)/1000);
    if(t>=duration){recorder.stop();return}
    frameInto(out,origin+t,loop?duration:0);button.textContent=`Cancel · ${Math.ceil(duration-t)} s left`;requestAnimationFrame(frame)};
  requestAnimationFrame(frame);
}
function renderPalette(){
  const entries=state.imageColors?.map(hex=>({hex,role:keyColorRole(hex)}))||[];
  document.querySelector('#paletteTitle').textContent=entries.length?`Key colours · ${entries.length}`:'Key colours · awaiting image';
  document.querySelector('#copyPalette').disabled=!entries.length;
  document.querySelector('#swatches').innerHTML=entries.map(({hex,role})=>`<button class="swatch" type="button" data-copy="${hex}" aria-label="Copy ${hex} ${role}"><span class="swatch-dot" style="--swatch:${hex}"></span><span class="swatch-name"><strong>${role}</strong><span class="hex">${hex}</span></span></button>`).join('');
  document.querySelectorAll('[data-copy]').forEach(b=>b.onclick=()=>copy(b.dataset.copy));
}
function download(blob,name){const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1500)}
async function copy(value,said=value.includes('\n')?'Palette':value){try{await navigator.clipboard.writeText(value)}catch{const field=document.createElement('textarea');field.value=value;field.style.position='fixed';field.style.opacity='0';document.body.append(field);field.select();const copied=document.execCommand('copy');field.remove();if(!copied){toast('Copy failed');return}}toast(`${said} copied`)}

// ---- the panel
function syncExport(){
  const {width,height}=outputSize(),format=state.format,quality=$('#quality');
  $('#export').firstChild.textContent=`Export ${FORMATS[format]} `;
  $('#exportResolution').textContent=$('#dockSize').textContent=`${width} × ${height} px`;
  $('#customSize').hidden=state.size!=='custom';
  $('#qualityField').hidden=format==='png';
  if(format!=='png'){quality.value=state.quality[format];$('#qualityValue').textContent=state.quality[format];$('#qualityNote').textContent=format==='avif'?'Raise it if you see banding. For finer control, use the AVIF tool.':'Raise it if you see banding.';UI.fill(quality)}
}
$('#upload').onclick=$('#pickBig').onclick=()=>$('#file').click();
$('#file').onchange=e=>{const file=e.target.files[0];e.target.value='';addImage(file)};
function addImage(file){
  if(!file)return;
  const heic=/\.(heic|heif)$/i.test(file.name)||/hei[cf]/.test(file.type);
  if(!heic&&file.type&&!file.type.startsWith('image/')){toast(`${file.name} isn’t an image`);return}
  const img=new Image(),url=URL.createObjectURL(file);
  img.onload=()=>{state.imageColors=extractColors(img);state.inputImage=img;installProfile(img);if(state.sourceUrl)URL.revokeObjectURL(state.sourceUrl);state.sourceUrl=url;sourceImage.onload=()=>{syncExport();if(!state.frame)draw()};sourceImage.src=url;$('#sourceThumbImage').src=url;showSource(true);showInput(true);renderPalette();syncPlay();resize();updateMotionNote();toast(`${state.imageColors.length} key colours extracted`)};
  img.onerror=()=>{URL.revokeObjectURL(url);toast(heic?'HEIC isn’t supported in this browser. Export it as JPG or PNG first.':'Could not read this image',4000)};img.src=url;
}
function showSource(there){document.body.classList.toggle('waiting',!there);$('#emptyState').hidden=there;$('#clear').hidden=!there;$('#showRow').hidden=!there;$('#upload').classList.toggle('primary',!there);if(!there){sourceImage.hidden=true;$('#sourceThumb').hidden=true}}
// on the gradient, or put away into the Source card
function showInput(on){state.imageVisible=on;$('#showInput').checked=on;sourceImage.hidden=!on;$('#sourceThumb').hidden=on;state.withImage=on;$('#withImage').checked=on}
// the picture travels between the two places, so it is clear where it went
function moveInput(on){
  const from=(on?$('#sourceThumbImage'):sourceImage).getBoundingClientRect();showInput(on);
  const target=on?sourceImage:$('#sourceThumbImage'),to=target.getBoundingClientRect();
  if(matchMedia('(prefers-reduced-motion: reduce)').matches||!from.width||!to.width)return;
  document.querySelectorAll('.flying').forEach(e=>e.remove());
  const copy=new Image();copy.src=state.sourceUrl;copy.className='flying';Object.assign(copy.style,{left:to.left+'px',top:to.top+'px',width:to.width+'px',height:to.height+'px'});document.body.append(copy);target.style.visibility='hidden';
  const done=()=>{copy.remove();target.style.visibility=''};
  copy.animate([{transform:`translate(${from.left-to.left}px,${from.top-to.top}px) scale(${from.width/to.width},${from.height/to.height})`},{transform:'none'}],{duration:480,easing:'cubic-bezier(.3,.7,.2,1)'}).finished.then(done,done);
  setTimeout(done,900);   // in case frames were paused
}
$('#showInput').onchange=e=>moveInput(e.target.checked);
$('#clear').onclick=()=>{if(state.recorder)recordVideo();state.imageProfile=state.profilePixels=state.timeTable=state.inputImage=state.imageColors=null;if(state.sourceUrl)URL.revokeObjectURL(state.sourceUrl);state.sourceUrl=null;sourceImage.removeAttribute('src');showSource(false);renderPalette();syncPlay();resize()};
addEventListener('dragover',e=>{if(![...e.dataTransfer.types].includes('Files'))return;e.preventDefault();document.body.classList.add('dragging')});
addEventListener('dragleave',e=>{if(!e.relatedTarget)document.body.classList.remove('dragging')});
addEventListener('drop',e=>{e.preventDefault();document.body.classList.remove('dragging');addImage(e.dataTransfer.files[0])});
addEventListener('paste',e=>{const file=e.clipboardData.files[0];if(file){e.preventDefault();addImage(file)}});
const refreshMethod=()=>{$('#methodNote').textContent=methodNotes[state.method];$('#softness').disabled=!['soft','zen'].includes(state.method);const time=state.method==='time';$('#scanOptions').hidden=time;$('#timeOptions').hidden=!time;if(state.inputImage){installProfile(state.inputImage);resize()}updateMotionNote()};
UI.segment($('#method'),value=>{state.method=value;refreshMethod()});
const slider=(id,key,unit,after)=>$('#'+id).oninput=e=>{state[key]=Number(e.target.value);$(`#${id}Value`).textContent=`${state[key]}${unit}`;after?.()};
const reprofile=()=>{if(state.inputImage){installProfile(state.inputImage);resize()}};
slider('scanWidth','scanWidth','%',reprofile);slider('softness','softness','%',reprofile);
slider('flow','flow','%',()=>{if(!state.frame)draw()});slider('wave','wave','%',()=>{if(!state.frame)draw()});
for(const key of ['drift','shimmer','motionSpeed'])slider(key,key,'%',()=>{updateMotionNote();if(!state.frame)draw()});
$('#play').onclick=()=>setPlaying(!state.playing);
addEventListener('keydown',e=>{if(e.code!=='Space'||e.repeat||!state.imageProfile||e.target.closest?.('button,a,input,select,textarea'))return;e.preventDefault();setPlaying(!state.playing)});
// colour space: a canvas keeps its own for life, so the one on screen is replaced, and the profile read again
function setSpace(p3){
  if(state.recorder)recordVideo();
  state.p3=p3;
  const fresh=canvas.cloneNode();canvas.replaceWith(fresh);canvas=fresh;state.strip=null;
  if(state.inputImage)installProfile(state.inputImage);
  resize();
}
UI.segment($('#space'),value=>setSpace(value==='p3'));
if(!CAN_P3)$('#space button[data-value=p3]').disabled=true;
// shape and render
const redraw=()=>{if(!state.frame)draw()};
const syncShape=()=>{$('#sweepOptions').hidden=state.shape!=='sweep'};
UI.segment($('#shape'),value=>{state.shape=value;syncShape();redraw()});
UI.segment($('#join'),value=>{state.join=value;redraw()});
slider('spin','spin','%',redraw);slider('detail','detail','%',redraw);slider('blur','blur','%',redraw);
if(!CanvasRenderingContext2D.prototype.createConicGradient)$('#shape button[data-value=sweep]').hidden=true;
UI.segment($('#size'),value=>{state.size=value;syncExport()});
for(const [id,k] of [['customW','w'],['customH','h']])$('#'+id).oninput=e=>{const n=Number(e.target.value);if(n>0){state.custom[k]=n;syncExport()}};
UI.segment($('#format'),value=>{state.format=value;syncExport()});
$('#quality').oninput=e=>{state.quality[state.format]=Number(e.target.value);$('#qualityValue').textContent=e.target.value};
$('#withImage').onchange=e=>state.withImage=e.target.checked;
$('#export').onclick=exportImage;
$('#exportSvg').onclick=exportSvg;
slider('duration','duration',' s');
UI.segment($('#fps'),value=>state.fps=Number(value));
UI.segment($('#bitrate'),value=>state.bitrate=value);
UI.segment($('#container'),value=>state.container=value);
$('#loop').onchange=e=>state.loop=e.target.checked;
$('#recordVideo').onclick=recordVideo;
$('#copyPalette').onclick=()=>copy((state.imageColors||[]).join('\n'));
{ const types=videoTypes();state.container=types[0]?.[0]||'';$('#container').innerHTML=types.map(([ext])=>`<button type="button" data-value="${ext}" aria-pressed="${ext===state.container}">${ext==='mp4'?'MP4':'WebM'}</button>`).join('')||'<span class="note">Not available in this browser</span>';$('#recordVideo').disabled=!types.length; }
syncShape();showSource(false);refreshMethod();new ResizeObserver(resize).observe(stage);renderPalette();syncPlay();resize();updateMotionNote();
UI.fillAll();
