/* Made by tools/site.mjs in the app project. Change it there. */
const $=i=>document.getElementById(i);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,8);
const day=t=>{const d=new Date(t);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
const fromDay=s=>{const [y,m,d]=s.split('-').map(Number);return new Date(y,m-1,d,12).getTime()};
const nice=t=>new Date(t).toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'});
let toastT;function toast(s){const t=$('toast');(document.querySelector('dialog[open]')||document.body).append(t);t.textContent=s;t.hidden=false;clearTimeout(toastT);toastT=setTimeout(()=>t.hidden=true,5000)}
const STORES=['photos','patches','measures','sessions','kv','tombs'];
const idb=true,isDemo=false,blank=()=>({photos:[],patches:[],measures:[],sessions:[],kv:[],tombs:[]});let S=blank();
const keepRaw=async(s,o)=>{const i=S[s].findIndex(x=>x.id===o.id);if(i<0)S[s].push(o);else S[s][i]=o;return o},drop=async(s,id)=>{S[s]=S[s].filter(x=>x.id!==id)},tx=async()=>{};
const urls=new Map(),url=p=>{if(!urls.has(p.id))urls.set(p.id,URL.createObjectURL(p.blob));return urls.get(p.id)};
const POSES=[['face','Face, front','Look straight ahead, hair off your face.'],['faceL','Face, left side','Turn so your left ear faces the camera.'],['faceR','Face, right side','Turn so your right ear faces the camera.'],['neck','Neck','Lift your chin a little.'],['chest','Chest and stomach','Stand straight, arms slightly out.'],['back','Back','Turn around. Ask someone to help, or use the timer.'],['armL','Left arm','Hold it out, palm down.'],['armR','Right arm','Hold it out, palm down.'],['handL','Left hand','Spread your fingers on a plain surface.'],['handR','Right hand','Spread your fingers on a plain surface.'],['legL','Left leg','Stand with your weight even.'],['legR','Right leg','Stand with your weight even.'],['feet','Feet','Stand on a plain floor, shoot from above.']];
const pose=k=>POSES.find(p=>p[0]===k);
const kv=(k,d)=>S.kv.find(x=>x.id===k)?.v??d;
const base=()=>+kv('base',0);
const monthOf=t=>new Date(t).toLocaleDateString(undefined,{month:'long',year:'numeric'});
const sesText=t=>{const d=day(t),old=S.sessions.filter(s=>day(s.date)<d).length,before=base()+old,n=S.sessions.filter(s=>day(s.date)===d).length,sure=old||!base()||d>=day(S.kv.find(k=>k.id==='base').u);return n?'UVB session '+Array.from({length:n},(_,i)=>before+i+1).join(' and '):before&&sure?`After ${before} UVB session${before===1?'':'s'}`:''};
const copied=async f=>new Blob([await f.arrayBuffer()],{type:f.type});
async function chosen(f){let bad;for(const way of[()=>copied(f),()=>f])try{const u=URL.createObjectURL(await way());try{return await loadImg(u)}finally{URL.revokeObjectURL(u)}}catch(e){bad=e;console.warn(e)}throw bad.name==='Error'?bad:new Error('This photo could not be opened. Please choose another one')}
async function takenOn(b){try{const v=new DataView(await b.slice(0,2e5).arrayBuffer());let p=2,s='';if(v.getUint16(0)!==0xFFD8)return'';
  while(v.getUint16(p)!==0xFFE1||v.getUint32(p+4)!==0x45786966){if(v.getUint8(p)!==0xFF||v.getUint16(p)===0xFFDA)return'';p+=2+v.getUint16(p+2)}
  const t=p+10,le=v.getUint16(t)===0x4949,n=o=>v.getUint16(t+o,le),find=(d,tag)=>{for(let i=0;d&&i<n(d);i++)if(n(d+2+i*12)===tag)return v.getUint32(t+d+10+i*12,le);return 0},d=find(find(v.getUint32(t+4,le),0x8769),0x9003);
  if(d)for(let i=0;i<10;i++)s+=String.fromCharCode(v.getUint8(t+d+i));s=s.replaceAll(':','-');return/^(19|20)\d\d-\d\d-\d\d$/.test(s)&&s<=day(Date.now())?s:''}catch{return''}}
async function shrink(src,w,h,max=1440){const k=Math.min(1,max/Math.max(w,h)),c=document.createElement('canvas');c.width=Math.round(w*k);c.height=Math.round(h*k);c.getContext('2d').drawImage(src,0,0,c.width,c.height);return new Promise((ok,no)=>c.toBlob(b=>b?ok(b):no(new Error('Photo could not be saved')),'image/jpeg',.9))}
const loadImg=src=>new Promise((ok,no)=>{const i=new Image();i.onload=()=>ok(i);i.onerror=()=>no(new Error('This photo could not be opened. Please choose another one'));i.src=src});
