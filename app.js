'use strict';
const $=s=>document.querySelector(s);
const state={cfg:{url:'',provider:'gemini'},rows:[],posts:[],report:null,ab:null,trends:[]};
let db,current='home';

// Stockage IndexedDB
const idb=(mode,fn)=>new Promise((ok,ko)=>{const t=db.transaction('kv',mode),r=fn(t.objectStore('kv'));t.oncomplete=()=>ok(r.result);t.onerror=()=>ko(t.error)});
const get=k=>idb('readonly',s=>s.get(k));
const set=(k,v)=>idb('readwrite',s=>s.put(v,k));
const save=k=>set(k,state[k]);
const openDb=()=>new Promise((ok,ko)=>{const r=indexedDB.open('viracore',1);r.onupgradeneeded=()=>r.result.createObjectStore('kv');r.onsuccess=()=>ok(r.result);r.onerror=()=>ko(r.error)});

// Chiffrement AES-GCM (clé non exportable)
async function cryptoKey(){let k=await get('ck');if(!k){k=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);await set('ck',k)}return k}
async function seal(name,text){const iv=crypto.getRandomValues(new Uint8Array(12));const data=await crypto.subtle.encrypt({name:'AES-GCM',iv},await cryptoKey(),new TextEncoder().encode(text));await set('s:'+name,{iv,data})}
async function unseal(name){const v=await get('s:'+name);if(!v)return '';return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:v.iv},await cryptoKey(),v.data))}

// DOM sans innerHTML : tout texte passe par des nœuds texte
function h(tag,props={},...kids){const e=document.createElement(tag);Object.assign(e,props);e.append(...kids.flat().filter(x=>x!=null&&x!==false));return e}
const card=(...k)=>h('div',{className:'card'},...k);
const btn=(text,fn,cls='')=>h('button',{textContent:text,className:cls,onclick:async e=>{const b=e.currentTarget;b.disabled=true;try{await fn()}catch(err){toast(err.message)}b.disabled=false}});
const field=(label,el)=>h('label',{},label,el);
const input=(type='text',value='')=>h('input',{type,value,maxLength:500});
const select=(list,value)=>{const s=h('select',{},list.map(x=>h('option',{value:x,textContent:x})));if(value)s.value=value;return s};
let timer;function toast(m){$('#toast').textContent=m;clearTimeout(timer);timer=setTimeout(()=>$('#toast').textContent='',5000)}
function ring(score){const ns='http://www.w3.org/2000/svg',n=Math.max(0,Math.min(100,Number(score)||0));
const make=(t,a)=>{const e=document.createElementNS(ns,t);for(const k in a)e.setAttribute(k,a[k]);return e};
const s=make('svg',{viewBox:'0 0 120 120',class:'ring',role:'img','aria-label':'Score '+n+' sur 100'});
const c={cx:60,cy:60,r:52};const label=make('text',{x:60,y:70});label.textContent=n;
s.append(make('circle',{...c,class:'bg'}),make('circle',{...c,class:'fg',pathLength:100,'stroke-dasharray':n+' 100',transform:'rotate(-90 60 60)'}),label);return s}
function show(data){
if(Array.isArray(data))return h('div',{},data.map(x=>card(show(x))));
if(data&&typeof data==='object')return h('div',{},Object.entries(data).map(([k,v])=>h('div',{},h('small',{textContent:k.replaceAll('_',' ')}),show(v))));
const t=String(data??'Non disponible');return h('div',{},h('p',{textContent:t}),t.length>20&&btn('Copier',async()=>{await navigator.clipboard.writeText(t);toast('Texte copié')}))}

// Appels au Worker
async function api(action,payload){
if(!state.cfg.url)throw new Error('Ajoutez d’abord l’URL du Worker dans « Clés API ».');
const provider=state.cfg.provider,yt=action==='youtube'||action==='trends';
const headers={'Content-Type':'application/json'};
const token=await unseal('token'),key=await unseal(yt?'youtube':provider);
if(token)headers['X-App-Token']=token;if(key)headers['X-User-Key']=key;
const r=await fetch(state.cfg.url,{method:'POST',headers,body:JSON.stringify({action,provider,payload}),signal:AbortSignal.timeout(60000)});
const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||'Erreur '+r.status);return j.data}

// Import CSV / JSON
function parseCsv(text){const d=(text.split('\n')[0].match(/;/g)||[]).length>(text.split('\n')[0].match(/,/g)||[]).length?';':',';
const rows=[[]];let cell='',q=false;
for(let i=0;i<text.length;i++){const c=text[i];
if(q){if(c==='"'){if(text[i+1]==='"'){cell+='"';i++}else q=false}else cell+=c}
else if(c==='"')q=true;else if(c===d){rows.at(-1).push(cell);cell=''}
else if(c==='\n'){rows.at(-1).push(cell);cell='';rows.push([])}else if(c!=='\r')cell+=c}
rows.at(-1).push(cell);const head=rows.shift().map(x=>x.replace('\uFEFF','').trim());
return rows.filter(r=>r.some(Boolean)).map(r=>Object.fromEntries(head.map((k,i)=>[k,r[i]??''])))}
const alias={title:['title','titre','video title'],date:['date','published','publishedat','date de publication'],views:['views','vues','video views'],retention3s:['retention3s','rétention 3s'],retention:['retention','rétention','average percentage viewed (%)'],comments:['comments','commentaires'],shares:['shares','partages'],likes:['likes',"j'aime"],hour:['hour','heure'],active:['active','abonnés actifs']};
function normalize(o){const low=Object.fromEntries(Object.entries(o).map(([k,v])=>[k.toLowerCase().trim(),v]));const out={};
for(const [k,names] of Object.entries(alias)){const n=names.find(x=>low[x]!==undefined&&low[x]!=='');if(!n)continue;
if(k==='title'||k==='date')out[k]=String(low[n]).slice(0,200);else{const v=Number(String(low[n]).replace(/[\s%]/g,'').replace(',','.'));if(Number.isFinite(v))out[k]=v}}return out}
async function addRows(list){const clean=list.map(normalize).filter(r=>['views','retention','active'].some(k=>k in r));
if(!clean.length)throw new Error('Aucune colonne reconnue (titre, date, vues, rétention, heure, abonnés actifs).');
const id=r=>JSON.stringify([r.title,r.date,r.hour]);const map=new Map([...state.rows,...clean].map(r=>[id(r),r]));
state.rows=[...map.values()].slice(-1000);await save('rows');toast(clean.length+' lignes importées');render()}

// Meilleures heures
function bestHours(){const activity=state.rows.some(r=>'hour' in r&&'active' in r),groups={};
for(const r of state.rows){let hour,val;if(activity){hour=r.hour;val=r.active}else{if(!/\d:\d\d/.test(r.date||'')||!('views' in r))continue;hour=new Date(r.date).getHours();val=r.views}
if(Number.isInteger(hour)&&hour>=0&&hour<24&&Number.isFinite(val))(groups[hour]??=[]).push(val)}
const median=a=>{a.sort((x,y)=>x-y);const m=a.length>>1;return a.length%2?a[m]:(a[m-1]+a[m])/2};
return {activity,list:Object.entries(groups).map(([hour,a])=>({hour:+hour,n:a.length,value:Math.round(median(a))})).sort((a,b)=>b.value-a.value).slice(0,3)}}

// Calendrier .ics
const icsText=s=>String(s).replace(/\\/g,'\\\\').replace(/\r?\n/g,'\\n').replace(/[,;]/g,'\\$&');
const icsDate=d=>new Date(d).toISOString().replace(/[-:]|\.\d{3}/g,'');
const fold=l=>l.match(/.{1,36}/gu).join('\r\n ');
function exportIcs(){if(!state.posts.length)throw new Error('Aucune publication programmée.');
const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//ViraCore//FR'];
for(const p of state.posts)lines.push('BEGIN:VEVENT','UID:'+p.id+'@viracore','DTSTAMP:'+icsDate(Date.now()),'DTSTART:'+icsDate(p.when),'DURATION:PT15M','SUMMARY:'+icsText('Publier sur '+p.network),'DESCRIPTION:'+icsText(p.text),'BEGIN:VALARM','TRIGGER:-PT15M','ACTION:DISPLAY','DESCRIPTION:Rappel ViraCore','END:VALARM','END:VEVENT');
lines.push('END:VCALENDAR');
const url=URL.createObjectURL(new Blob([lines.map(fold).join('\r\n')+'\r\n'],{type:'text/calendar'}));
h('a',{href:url,download:'viracore.ics'}).click();setTimeout(()=>URL.revokeObjectURL(url),1000)}

// Test A/B : score Z de deux proportions
function zTest({va,ra,vb,rb}){const a=ra/100,b=rb/100,p=(a*va+b*vb)/(va+vb),se=Math.sqrt(p*(1-p)*(1/va+1/vb));
const small=Math.min(va*p,va*(1-p),vb*p,vb*(1-p))<10;return {z:se?(b-a)/se:0,small}}

const networks=['TikTok','YouTube Shorts','Reels','LinkedIn','X'];
const views={
home(){const r=state.report;return [h('h2',{textContent:'Votre diagnostic'}),
r?[ring(r.score),show(r)]:card('Importez vos statistiques dans Profil, puis lancez un diagnostic dans Analyse IA.'),
card(state.rows.length+' vidéos ou mesures en local, '+state.posts.length+' publications programmées')]},
ia(){const niche=input(),net=select(networks),out=h('div'),out2=h('div');
const pa=input('number'),pb=input('number'),pc=input('number'),pd=input('number'),ta=input(),tb=input(),com=h('textarea',{maxLength:2000});
const result=h('div');
const drawAb=()=>{const t=state.ab;if(!t)return;const {z,small}=zTest(t),sure=!small&&Math.abs(z)>=1.96;
result.replaceChildren(card(h('b',{textContent:sure?'Gagnante : variante '+(z>0?'B':'A'):'Pas de différence démontrée'}),h('small',{textContent:'Z = '+z.toFixed(2)+', seuil 1,96 (95 %)'+(small?'. Échantillon trop petit.':'')})))};
if(state.ab){[ta.value,tb.value,pa.value,pb.value,pc.value,pd.value]=[state.ab.ta,state.ab.tb,state.ab.va,state.ab.ra,state.ab.vb,state.ab.rb]}drawAb();
return [h('h2',{textContent:'Diagnostic'}),
btn('Analyser mes statistiques',async()=>{if(!state.rows.length)throw new Error('Importez d’abord des statistiques.');
let trends=[];try{trends=await api('trends',{})}catch(e){toast('Tendances YouTube indisponibles : '+e.message)}
state.report=await api('diagnostic',{videos:state.rows.slice(-80),trends});await save('report');current='home';render()},'primary'),
h('h2',{textContent:'Hooks, scripts et SEO'}),field('Niche ou sujet',niche),field('Réseau',net),
btn('Générer la stratégie',async()=>{if(!niche.value.trim())throw new Error('Saisissez un sujet.');out.replaceChildren(show(await api('hooks',{sujet:niche.value,reseau:net.value})))},'primary'),out,
h('h2',{textContent:'Test A/B'}),field('Accroche A',ta),field('Vues A',pa),field('Rétention A (%)',pb),field('Accroche B',tb),field('Vues B',pc),field('Rétention B (%)',pd),
btn('Calculer le score Z',async()=>{const t={ta:ta.value,tb:tb.value,va:+pa.value,ra:+pb.value,vb:+pc.value,rb:+pd.value};
if(!(Number.isInteger(t.va)&&Number.isInteger(t.vb)&&t.va>0&&t.vb>0&&pb.value&&pd.value&&[t.ra,t.rb].every(x=>x>=0&&x<=100)))throw new Error('Vues : entiers positifs. Rétention : 0 à 100.');
state.ab=t;await save('ab');drawAb()},'primary'),result,
h('h2',{textContent:'Partie 2'}),field('Commentaires reçus en nombre (collez-les)',com),
btn('Générer la suite',async()=>{if(!com.value.trim())throw new Error('Collez des commentaires.');out2.replaceChildren(show(await api('suite',{sujet:niche.value,commentaires:com.value})))},'primary'),out2]},
plan(){const text=h('textarea',{maxLength:2000}),net=select(networks),when=input('datetime-local'),best=bestHours();
return [h('h2',{textContent:'Meilleures heures'}),
best.list.length?best.list.map(b=>card(b.hour+' h',h('small',{textContent:(best.activity?'Abonnés actifs médians : ':'Vues médianes par heure de publication : ')+b.value+' ('+b.n+' mesure(s)'+(b.n<3?', peu fiable':'')+')'}))):card('Importez des dates avec heure, ou les colonnes heure et abonnés actifs.'),
h('h2',{textContent:'Programmer'}),field('Réseau',net),field('Texte',text),
btn('Adapter au réseau avec l’IA',async()=>{if(!text.value.trim())throw new Error('Saisissez un texte.');const r=await api('adapt',{texte:text.value,reseau:net.value});text.value=String(r.texte).slice(0,2000)}),
field('Date et heure',when),
btn('Enregistrer la publication',async()=>{if(!text.value.trim()||!(new Date(when.value)>new Date()))throw new Error('Saisissez un texte et une date future.');
state.posts.push({id:crypto.randomUUID(),network:net.value,text:text.value,when:new Date(when.value).toISOString()});await save('posts');render()},'primary'),
btn('Télécharger le calendrier .ics',async()=>exportIcs(),'primary'),
state.posts.map(p=>card(h('b',{textContent:p.network+', '+new Date(p.when).toLocaleString('fr-FR')}),h('p',{textContent:p.text}),btn('Supprimer',async()=>{state.posts=state.posts.filter(x=>x.id!==p.id);await save('posts');render()})))]},
profil(){const channel=input(),file=h('input',{type:'file',accept:'.csv,.json'});
return [h('h2',{textContent:'Chaîne YouTube'}),field('Identifiant @nom ou UC…',channel),
btn('Importer les 50 dernières vidéos',async()=>addRows(await api('youtube',{channel:channel.value.trim()})),'primary'),
h('h2',{textContent:'Fichier TikTok, Reels ou Web'}),field('CSV ou JSON (2 Mo maximum)',file),
btn('Importer le fichier',async()=>{const f=file.files[0];if(!f||f.size>2e6)throw new Error('Choisissez un fichier de moins de 2 Mo.');
const t=await f.text();const data=f.name.toLowerCase().endsWith('.json')?JSON.parse(t):parseCsv(t);
if(!Array.isArray(data)||!data.every(x=>x&&typeof x==='object'))throw new Error('Le JSON doit être une liste d’objets.');await addRows(data)},'primary'),
btn('Effacer mes statistiques',async()=>{state.rows=[];state.report=null;await save('rows');await save('report');render()})]},
keys(){const url=input('url',state.cfg.url),prov=select(['gemini','groq'],state.cfg.provider),fields={token:input('password'),gemini:input('password'),groq:input('password'),youtube:input('password')};
const names={token:'Jeton de l’application (APP_TOKEN)',gemini:'Clé Gemini (facultative)',groq:'Clé Groq (facultative)',youtube:'Clé YouTube (facultative)'};
return [h('h2',{textContent:'Configuration'}),field('URL du Worker',url),field('Moteur IA',prov),Object.entries(fields).map(([k,el])=>field(names[k],el)),
h('small',{textContent:'Un champ vide conserve la valeur déjà enregistrée. Les secrets sont chiffrés sur cet appareil.'}),
btn('Enregistrer',async()=>{const u=new URL(url.value);if(u.protocol!=='https:'||!u.hostname.endsWith('.workers.dev'))throw new Error('URL attendue : https://….workers.dev');
state.cfg={url:u.href,provider:prov.value};await save('cfg');for(const [k,el] of Object.entries(fields))if(el.value)await seal(k,el.value.trim());toast('Configuration enregistrée');render()},'primary'),
btn('Supprimer les secrets',async()=>{for(const k in fields)await idb('readwrite',s=>s.delete('s:'+k));toast('Secrets supprimés')})]}
};
function render(){$('#app').replaceChildren(...views[current]().flat(3).filter(Boolean));
document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('on',b.dataset.view===current))}

(async()=>{try{db=await openDb();for(const k of Object.keys(state))state[k]=(await get(k))??state[k];
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{current=b.dataset.view;render()});
$('#cfg').onclick=()=>{current='keys';render()};render();
if('serviceWorker' in navigator)await navigator.serviceWorker.register('sw.js')}catch(e){toast('Démarrage impossible : '+e.message)}})();
