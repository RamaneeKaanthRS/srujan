import {useEffect,useRef,useState} from 'react';
import {Mic, Square, LoaderCircle, Volume2} from 'lucide-react';
const idle=Array.from({length:37},(_,i)=>7+23*Math.abs(Math.sin(i*.72)*Math.cos(i*.24)));
export default function Recorder({onAudio,onError,disabled=false,phrase}){
  const [recording,setRecording]=useState(false),[starting,setStarting]=useState(false),[elapsed,setElapsed]=useState(0),[bars,setBars]=useState(idle);
  const resources=useRef(null), mounted=useRef(true), cb=useRef({onAudio,onError});cb.current={onAudio,onError};
  function clean(r){if(!r)return;clearTimeout(r.timer);cancelAnimationFrame(r.raf);r.stream?.getTracks().forEach(t=>t.stop());r.ctx?.close().catch(()=>{});if(resources.current===r) resources.current=null;}
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;const r=resources.current;if(r){r.cancel=true;if(r.rec?.state==='recording')r.rec.stop();clean(r);}window.speechSynthesis?.cancel();};},[]);
  async function start(){
    if(disabled||starting||recording)return;
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder){cb.current.onError('Microphone recording requires HTTPS or localhost and a supported browser.');return;}
    setStarting(true);window.speechSynthesis?.cancel();let r={cancel:false};resources.current=r;
    try{
      r.stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
      if(!mounted.current||r.cancel){clean(r);return;}
      const mime=['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus','audio/webm'].find(t=>MediaRecorder.isTypeSupported(t));
      r.rec=new MediaRecorder(r.stream,mime?{mimeType:mime,audioBitsPerSecond:64000}:undefined);r.chunks=[];
      r.rec.ondataavailable=e=>{if(e.data.size)r.chunks.push(e.data);};
      r.rec.onstop=()=>{const blob=new Blob(r.chunks,{type:r.rec.mimeType||mime||'application/octet-stream'});clean(r);if(!mounted.current||r.cancel)return;setRecording(false);setBars(idle);if(blob.size<100)cb.current.onError('No audio was captured. Try again.');else cb.current.onAudio(blob);};
      r.rec.onerror=()=>{r.cancel=true;clean(r);if(mounted.current){setRecording(false);setBars(idle);cb.current.onError('Recording failed. Try again.');}};
      const AudioCtx=window.AudioContext||window.webkitAudioContext;
      if(AudioCtx){try{r.ctx=new AudioCtx();await r.ctx.resume();if(r.cancel||!mounted.current){clean(r);return;}r.analyser=r.ctx.createAnalyser();r.analyser.fftSize=128;r.ctx.createMediaStreamSource(r.stream).connect(r.analyser);}catch{/* waveform is optional */}}
      r.start=performance.now();r.rec.start(200);setRecording(true);setElapsed(0);
      const frame=()=>{if(r.cancel||!mounted.current)return;const t=(performance.now()-r.start)/1000;setElapsed(t);if(r.analyser){const arr=new Uint8Array(r.analyser.frequencyBinCount);r.analyser.getByteFrequencyData(arr);setBars(idle.map((_,i)=>5+Math.min(78,arr[Math.floor(i*arr.length/idle.length)]*.42)));}r.raf=requestAnimationFrame(frame);};frame();
      r.timer=setTimeout(()=>{if(r.rec.state==='recording')r.rec.stop();},9000);
    }catch(e){clean(r);if(mounted.current)cb.current.onError(e.name==='NotAllowedError'?'Microphone permission was denied. Allow microphone access in your browser and retry.':'Microphone unavailable. Connect a microphone and retry.');}
    finally{if(mounted.current)setStarting(false);}
  }
  const speak=()=>{if(!window.speechSynthesis)return;window.speechSynthesis.cancel();const utter=new SpeechSynthesisUtterance(phrase.replace('[your keyword]','your secret keyword, followed by'));utter.lang='en-US';utter.rate=.85;window.speechSynthesis.speak(utter);};
  return <div className="recorder"><div className={'waveform '+(recording?'live':'')} aria-hidden="true">{bars.map((h,i)=><i key={i} style={{height:h}}/>)}</div><div className={'record-orb '+(recording?'recording':'')}><button type="button" className="mic-button" disabled={disabled||starting} onClick={recording?()=>{const r=resources.current;if(r?.rec.state==='recording')r.rec.stop();}:start} aria-label={recording?'Stop recording':starting?'Opening microphone':'Start recording'}>{starting?<LoaderCircle className="spin" size={30}/>:recording?<Square size={27} fill="currentColor"/>:<Mic size={34}/>}</button></div><div className="rec-label">{recording?`RECORDING · ${elapsed.toFixed(1)} / 9 SEC`:starting?'REQUESTING MICROPHONE':disabled?'PROCESSING AUDIO':'TAP TO RECORD'}</div><div className="record-help">{recording?'Speak now, then tap the square to finish.':'Read the full phrase naturally in a quiet room.'}</div>{'speechSynthesis' in window&&<button className="text-button" onClick={speak} disabled={recording||starting||disabled}><Volume2 size={15}/> Hear instruction</button>}</div>;
}
