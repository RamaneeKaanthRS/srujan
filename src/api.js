const base = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '');
const DEVICE = 'voicelock.device.v1', SESSION = 'voicelock.session.v1', STATE = 'voicelock.state.v1';
export function deviceKey(){
  let key = localStorage.getItem(DEVICE);
  if(!/^[a-f0-9]{64}$/.test(key || '')){
    key=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
    localStorage.setItem(DEVICE,key);
  }
  return key;
}
export const session = {get:()=>sessionStorage.getItem(SESSION),set:v=>v?sessionStorage.setItem(SESSION,v):sessionStorage.removeItem(SESSION)};
export function forgetDevice(){session.set(null); localStorage.removeItem(DEVICE); localStorage.removeItem(STATE);}
export async function api(path,{method='GET',body,token=session.get()}={}){
  const headers={'X-Device-Token':deviceKey()};
  const st=localStorage.getItem(STATE);
  if(st) headers['X-Device-State']=st;
  if(token) headers.Authorization='Bearer '+token;
  if(body && !(body instanceof FormData)){headers['Content-Type']='application/json'; body=JSON.stringify(body);}
  let response;
  try {response=await fetch(base+'/api/'+path,{method,headers,body,cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(175000)});}
  catch(error){throw new Error(error.name==='TimeoutError'?'The server took too long. Start a fresh challenge.':'Could not reach the Python API. Check the deployment or start the backend.');}
  const data=await response.json().catch(()=>({}));
  if(data.state_token) localStorage.setItem(STATE,data.state_token);
  if(!response.ok){const err=new Error(typeof data.detail==='string'?data.detail:`API request failed (${response.status}).`);err.status=response.status;throw err;}
  return data;
}
