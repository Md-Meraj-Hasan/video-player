const $=s=>document.querySelector(s);const audio=$('#audio');let tag='',request=0,items=[];const FAVORITES_KEY='niceStreamFavoritesV1';let favorites=new Map();let showingFavorites=false;try{const saved=JSON.parse(localStorage.getItem(FAVORITES_KEY)||'[]');if(Array.isArray(saved))favorites=new Map(saved.filter(x=>x&&x.id).map(x=>[x.id,x]));}catch(e){favorites=new Map()}function saveFavorites(){try{localStorage.setItem(FAVORITES_KEY,JSON.stringify([...favorites.values()]))}catch(e){setStatus('Could not save favorites on this device.')}}function toggleFavorite(track){if(favorites.has(track.id))favorites.delete(track.id);else favorites.set(track.id,{...track});saveFavorites();render();syncFavoriteButton();}function syncFavoriteButton(){const b=$('#showFavorites');if(!b)return;b.textContent=(showingFavorites?'← Search':'♡ Favorites')+(favorites.size?' ('+favorites.size+')':'');b.setAttribute('aria-pressed',String(showingFavorites));}
const fallbackArt='data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 80 80%22%3E%3Crect width=%2280%22 height=%2280%22 fill=%22%23252530%22/%3E%3Ctext x=%2240%22 y=%2252%22 text-anchor=%22middle%22 font-size=%2238%22 fill=%22%23ff4d5a%22%3E%E2%99%AB%3C/text%3E%3C/svg%3E';
function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function duration(v){v=Number(v)||0;return Math.floor(v/60)+':'+String(Math.floor(v%60)).padStart(2,'0')}
function setStatus(s){$('#status').textContent=s}
let bridgeSequence=0;const bridgePending=new Map();let nativeMode=false,nativePlaying=false,currentIndex=-1;
function nativeRequest(action,payload={}){return new Promise((resolve,reject)=>{const requestId='stream-'+(++bridgeSequence);const timer=setTimeout(()=>{bridgePending.delete(requestId);reject(new Error('Native player bridge timed out'))},10000);bridgePending.set(requestId,{resolve,reject,timer});parent.postMessage({bridge:'nice-stream-native',requestId,action,payload},'*')})}
window.addEventListener('message',event=>{
 const m=event.data;
 if(m?.bridge==='nice-stream-native-result'&&bridgePending.has(m.requestId)){const p=bridgePending.get(m.requestId);clearTimeout(p.timer);bridgePending.delete(m.requestId);m.ok?p.resolve(m.result):p.reject(new Error(m.error||'Native playback failed'));return}
 if(m?.type!=='nice-stream-native-event')return;
 if(m.eventName==='trackChanged'){const idx=items.findIndex(x=>x.url===m.data?.mediaId||x.id===m.data?.mediaId);if(idx>=0){currentIndex=idx;updatePlayer(items[idx])}}
 if(m.eventName==='playbackState'){nativePlaying=!!m.data?.isPlaying;$('#nativeToggle').textContent=nativePlaying?'Ⅱ':'▶'}
 if(m.eventName==='trackEnded')skipTrack(1);
});
function updatePlayer(t){$('#trackTitle').textContent=t.title;$('#artist').textContent=t.artist+' · '+t.source;$('#cover').src=t.art||fallbackArt;$('#player').hidden=false;const b=$('#favoriteCurrent');if(b){b.textContent=favorites.has(t.id)?'♥ Saved':'♡ Save';b.classList.toggle('is-favorite',favorites.has(t.id));b.onclick=()=>toggleFavorite(t)}}
async function togglePlayback(){try{if(nativeMode){if(nativePlaying)await nativeRequest('pause');else await nativeRequest('resume')}else if(audio.paused)await audio.play();else audio.pause()}catch(e){setStatus('Playback control failed: '+e.message)}}
const SEARCH_PAGE_SIZE=50;
const searchState={query:'',source:'all',audiusOffset:0,archivePage:1,hasMoreAudius:false,hasMoreArchive:false,loadingMore:false};
let audiusHostPromise;
async function fetchJSON(url,timeoutMs=18000){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
 try{const response=await fetch(url,{signal:controller.signal,headers:{Accept:'application/json'}});if(!response.ok)throw new Error('HTTP '+response.status);return await response.json()}
 finally{clearTimeout(timer)}
}
async function getAudiusHost(){
 if(!audiusHostPromise)audiusHostPromise=(async()=>{try{const d=await fetchJSON('https://api.audius.co');return d.data?.[0]||'https://discoveryprovider.audius.co'}catch{return 'https://discoveryprovider.audius.co'}})();
 return audiusHostPromise;
}
function queryVariants(q){
 const clean=String(q||'').trim().replace(/\s+/g,' ');
 if(!clean)return ['hindi urdu ghazal sufi qawwali','indian pakistani music','bollywood hindi songs','pakistani old songs'];
 const normalized=clean.normalize('NFKC').replace(/[^\p{L}\p{N}\s]/gu,' ').replace(/\s+/g,' ').trim();
 const words=normalized.split(' ').filter(Boolean),variants=[clean];
 if(normalized&&normalized.toLocaleLowerCase()!==clean.toLocaleLowerCase())variants.push(normalized);
 if(words.length>1){variants.push(words.join(' '));if(words.length>3)variants.push(words.slice(0,3).join(' '));if(words.length>4)variants.push(words.slice(-3).join(' '));}
 return [...new Set(variants)].slice(0,6);
}
function mapAudiusTrack(x,host){
 if(!x?.id||!x.title||x.is_streamable===false)return null;
 return{id:'a:'+x.id,title:x.title,artist:x.user?.name||x.user?.handle||'Independent Artist',album:x.album?.name||x.release_name||'',art:x.artwork?.['480x480']||x.artwork?.['150x150']||'',duration:x.duration||0,source:'Audius',url:host+'/v1/tracks/'+encodeURIComponent(x.id)+'/stream?app_name=NiceStream'};
}
async function audiusSearchPage(q,offset){
 const host=await getAudiusHost(),variants=queryVariants(q);
 const pages=await Promise.allSettled(variants.map(async term=>{
  const u=new URL(host+'/v1/tracks/search');u.searchParams.set('query',term);u.searchParams.set('app_name','NiceStream');u.searchParams.set('limit',String(SEARCH_PAGE_SIZE));u.searchParams.set('offset',String(offset));u.searchParams.set('sort_method','relevant');
  const d=await fetchJSON(u.href);return(d.data||[]).map(x=>mapAudiusTrack(x,host)).filter(Boolean);
 }));
 const ok=pages.filter(x=>x.status==='fulfilled').flatMap(x=>x.value);
 if(!ok.length&&pages.every(x=>x.status==='rejected'))throw pages[0].reason;
 return{items:ok,hasMore:pages.some(x=>x.status==='fulfilled'&&x.value.length===SEARCH_PAGE_SIZE)};
}
function archiveQuery(term){
 const phrase=String(term||'').replace(/\\/g,' ').replace(/"/g,' ').replace(/[^\p{L}\p{N}\s]/gu,' ').replace(/\s+/g,' ').trim();
 if(!phrase)return'mediatype:audio AND (subject:ghazal OR subject:qawwali OR subject:sufi OR subject:hindustani OR subject:bollywood OR subject:indian OR subject:pakistani)';
 const safe='"'+phrase+'"',fields=['title','creator','subject','description'];
 const exact=fields.map(field=>field+':'+safe).join(' OR ');
 const words=[...new Set(phrase.split(' ').filter(word=>word.length>1))];
 const tokenMatch=words.length>1?' OR ('+words.map(word=>'('+fields.map(field=>field+':'+word).join(' OR ')+')').join(' AND ')+')':'';
 return'mediatype:audio AND (('+exact+')'+tokenMatch+')';
}
async function mapArchiveItem(doc){
 try{
  const meta=await fetchJSON('https://archive.org/metadata/'+encodeURIComponent(doc.identifier),22000);
  const files=(meta.files||[]).filter(f=>/\.(mp3|ogg|m4a|flac|opus|wav|aac)$/i.test(f.name||'')&&!String(f.name).includes('_64kb')&&!String(f.name).includes('__ia_thumb'));
  return files.map(f=>({
   id:'ia:'+doc.identifier+':'+f.name,
   title:String(f.title||f.name||doc.title||'Audio track').replace(/\.(mp3|ogg|m4a|flac|opus|wav|aac)$/i,''),
   artist:Array.isArray(doc.creator)?doc.creator.join(', '):(doc.creator||meta.metadata?.creator||'Internet Archive'),
   album:doc.title||meta.metadata?.title||'',
   art:'',
   duration:Number(f.length)||0,
   source:'Internet Archive',
   url:'https://archive.org/download/'+encodeURIComponent(doc.identifier)+'/'+String(f.name).split('/').map(encodeURIComponent).join('/')
  }));
 }catch(error){return[]}
}
async function archiveSearchPage(q,page){
 const variants=queryVariants(q),queries=[...new Set(variants.map(archiveQuery))];
 const searches=await Promise.allSettled(queries.map(async query=>{
  const u=new URL('https://archive.org/advancedsearch.php');u.searchParams.set('q',query);
  ['identifier','title','creator','date','year'].forEach(field=>u.searchParams.append('fl[]',field));
  u.searchParams.set('rows',String(SEARCH_PAGE_SIZE));u.searchParams.set('page',String(page));u.searchParams.set('output','json');u.searchParams.set('sort[]','downloads desc');
  const d=await fetchJSON(u.href,22000);return{docs:d.response?.docs||[],numFound:Number(d.response?.numFound)||0};
 }));
 const successful=searches.filter(x=>x.status==='fulfilled').map(x=>x.value);
 if(!successful.length)throw searches[0].reason;
 const docs=[...new Map(successful.flatMap(x=>x.docs).map(x=>[x.identifier,x])).values()];
 const results=[];
 for(let i=0;i<docs.length;i+=5){
  const batch=await Promise.all(docs.slice(i,i+5).map(mapArchiveItem));results.push(...batch.flat());
 }
 return{items:results,hasMore:successful.some(x=>x.docs.length===SEARCH_PAGE_SIZE&&page*SEARCH_PAGE_SIZE<x.numFound)};
}
function normalizeSearchText(value){
 return String(value||'').normalize('NFKC').toLocaleLowerCase().replace(/[^\\p{L}\\p{N}]+/gu,' ').trim().replace(/\\s+/g,' ');
}
function trackRelevance(track,query){
 const phrase=normalizeSearchText(query);
 if(!phrase)return 0;
 const tokens=[...new Set(phrase.split(' ').filter(Boolean))];
 const title=normalizeSearchText(track.title),artist=normalizeSearchText(track.artist),album=normalizeSearchText(track.album);
 const metadata=[title,artist,album].filter(Boolean).join(' ');
 let titleHits=0,allTitle=tokens.length>0;
 for(const token of tokens){if(title.includes(token))titleHits++;else allTitle=false;}
 const metadataHits=tokens.filter(token=>metadata.includes(token)).length;
 let score=0;
 if(title===phrase)score+=1200;
 else if(title.includes(phrase))score+=1000;
 if(allTitle)score+=650;
 score+=Math.round(titleHits/Math.max(tokens.length,1)*400);
 score+=Math.round(metadataHits/Math.max(tokens.length,1)*180);
 if(title.startsWith(phrase))score+=150;
 return score;
}
function sortTracksByRelevance(list,query){
 return list.map((track,index)=>({track,index,score:trackRelevance(track,query)}))
  .sort((a,b)=>b.score-a.score||a.index-b.index).map(x=>x.track);
}
function mergeTracks(existing,incoming,query=searchState.query){
 const seen=new Set(existing.map(x=>x.id));
 return sortTracksByRelevance(existing.concat(incoming.filter(x=>!seen.has(x.id)&&seen.add(x.id))),query);
}
async function search(){
 const id=++request,q=$('#query').value.trim(),source=$('#source').value;
 searchState.query=q;searchState.source=source;searchState.audiusOffset=0;searchState.archivePage=1;searchState.hasMoreAudius=false;searchState.hasMoreArchive=false;
 $('#resultTitle').textContent=q?'Results for “'+q+'”':'Discover music';setStatus('Searching all available sources…');$('#results').replaceChildren();$('#loadMore').hidden=true;
 const jobs=[];
 if(source==='all'||source==='audius')jobs.push(['Audius',audiusSearchPage(q,0)]);
 if(source==='all'||source==='archive')jobs.push(['Internet Archive',archiveSearchPage(q,1)]);
 const settled=await Promise.allSettled(jobs.map(x=>x[1]));
 if(id!==request)return;
 items=[];let successes=0,failures=[];
 settled.forEach((result,index)=>{
  if(result.status==='fulfilled'){
   successes++;items=mergeTracks(items,result.value.items,q);
   if(jobs[index][0]==='Audius'){searchState.audiusOffset=SEARCH_PAGE_SIZE;searchState.hasMoreAudius=result.value.hasMore}
   if(jobs[index][0]==='Internet Archive'){searchState.archivePage=1;searchState.hasMoreArchive=result.value.hasMore}
  }else failures.push(jobs[index][0]);
 });
 render();$('#loadMore').hidden=!(searchState.hasMoreAudius||searchState.hasMoreArchive);
 if(items.length)setStatus(items.length+' tracks found'+(failures.length?' · '+failures.join(', ')+' unavailable':''));
 else setStatus(successes?'No playable tracks found. Try a shorter title, artist name or album.':'Music sources unavailable: '+failures.join(', ')+'. Check internet and retry.');
}
async function loadMore(){
 if(searchState.loadingMore)return;searchState.loadingMore=true;$('#loadMore').disabled=true;$('#loadMore').textContent='Loading…';
 const jobs=[];
 if((searchState.source==='all'||searchState.source==='audius')&&searchState.hasMoreAudius)jobs.push(['Audius',audiusSearchPage(searchState.query,searchState.audiusOffset)]);
 if((searchState.source==='all'||searchState.source==='archive')&&searchState.hasMoreArchive)jobs.push(['Internet Archive',archiveSearchPage(searchState.query,searchState.archivePage+1)]);
 const settled=await Promise.allSettled(jobs.map(x=>x[1]));let added=0,failed=[];
 settled.forEach((result,index)=>{
  if(result.status==='fulfilled'){
   const before=items.length;items=mergeTracks(items,result.value.items,searchState.query);added+=items.length-before;
   if(jobs[index][0]==='Audius'){searchState.audiusOffset+=SEARCH_PAGE_SIZE;searchState.hasMoreAudius=result.value.hasMore}
   if(jobs[index][0]==='Internet Archive'){searchState.archivePage++;searchState.hasMoreArchive=result.value.hasMore}
  }else failed.push(jobs[index][0]);
 });
 render();searchState.loadingMore=false;$('#loadMore').disabled=false;$('#loadMore').textContent='Load more songs';
 $('#loadMore').hidden=!(searchState.hasMoreAudius||searchState.hasMoreArchive);
 setStatus(items.length+' tracks found · '+added+' more added'+(failed.length?' · '+failed.join(', ')+' failed':'')+(added===0&&!failed.length?' · No additional matches on this page':''));
}
function render(){const box=$('#results');box.replaceChildren();const visible=showingFavorites?[...favorites.values()]:items;for(const t of visible){const row=document.createElement('article');row.className='track';const img=document.createElement('img');img.src=t.art||fallbackArt;img.alt='';img.onerror=()=>img.src=fallbackArt;const info=document.createElement('div');info.className='track-info';const title=document.createElement('b');title.textContent=t.title;const sub=document.createElement('small');sub.textContent=t.artist+' · '+t.source+(t.album?' · '+t.album:'')+(t.duration?' · '+duration(t.duration):'');info.append(title,sub);const actions=document.createElement('div');actions.className='track-actions';const fav=document.createElement('button');fav.className='favorite-track'+(favorites.has(t.id)?' is-favorite':'');fav.textContent=favorites.has(t.id)?'♥':'♡';fav.setAttribute('aria-label',favorites.has(t.id)?'Remove '+t.title+' from favorites':'Save '+t.title+' to favorites');fav.setAttribute('aria-pressed',String(favorites.has(t.id)));fav.onclick=()=>toggleFavorite(t);const play=document.createElement('button');play.className='play-track';play.textContent='▶';play.setAttribute('aria-label','Play '+t.title);play.onclick=()=>playTrack(t);actions.append(fav,play);row.append(img,info,actions);box.append(row)}if(showingFavorites&&!visible.length)setStatus('No favorite songs saved yet. Tap ♡ beside any song to save it.');syncFavoriteButton()}
async function playTrack(t){currentIndex=items.findIndex(x=>x.id===t.id);updatePlayer(t);$('#player').scrollIntoView({block:'nearest'});if('mediaSession'in navigator){navigator.mediaSession.metadata=new MediaMetadata({title:t.title,artist:t.artist,album:'Nice Stream · '+t.source,artwork:t.art?[{src:t.art}]:[]});}try{await nativeRequest('setQueue',{items:items.map(x=>({id:x.id,uri:x.url,title:x.title,artist:x.artist})),startIndex:Math.max(0,currentIndex)});nativeMode=true;nativePlaying=true;$('#nativeToggle').textContent='Ⅱ';audio.pause();audio.hidden=true;if('mediaSession'in navigator)navigator.mediaSession.playbackState='playing';}catch(e){nativeMode=false;audio.hidden=false;audio.src=t.url;audio.play().catch(()=>setStatus('Playback could not start. Tap Play again or try another result.'));if('mediaSession'in navigator)navigator.mediaSession.playbackState='playing';}} 
async function skipTrack(delta){if(!items.length)return;const next=(Math.max(0,currentIndex)+delta+items.length)%items.length;if(nativeMode){try{await nativeRequest('playAt',{index:next});currentIndex=next;updatePlayer(items[next]);}catch(e){setStatus('Could not skip track: '+e.message)}}else playTrack(items[next]);}
audio.addEventListener('ended',()=>skipTrack(1));
if('mediaSession'in navigator){try{navigator.mediaSession.setActionHandler('play',()=>nativeMode?nativeRequest('resume'):audio.play());navigator.mediaSession.setActionHandler('pause',()=>nativeMode?nativeRequest('pause'):audio.pause());navigator.mediaSession.setActionHandler('nexttrack',()=>skipTrack(1));navigator.mediaSession.setActionHandler('previoustrack',()=>skipTrack(-1));}catch{}}

$('#showFavorites').onclick=()=>{showingFavorites=!showingFavorites;$('#resultTitle').textContent=showingFavorites?'Your favorite songs':(searchState.query?'Results for “'+searchState.query+'”':'Discover music');$('#searchForm').hidden=showingFavorites;$('#tags').hidden=showingFavorites;$('#source').disabled=showingFavorites;$('#loadMore').hidden=showingFavorites||!(searchState.hasMoreAudius||searchState.hasMoreArchive);render()};$('#loadMore').onclick=loadMore;$('#nativePrev').onclick=()=>skipTrack(-1);$('#nativeNext').onclick=()=>skipTrack(1);$('#nativeToggle').onclick=togglePlayback;audio.addEventListener('play',()=>{if('mediaSession'in navigator)navigator.mediaSession.playbackState='playing'});audio.addEventListener('pause',()=>{if(!nativeMode&&'mediaSession'in navigator)navigator.mediaSession.playbackState='paused'});$('#searchForm').addEventListener('submit',e=>{e.preventDefault();showingFavorites=false;$('#searchForm').hidden=false;$('#tags').hidden=false;$('#source').disabled=false;search()});$('#refresh').onclick=search;$('#source').onchange=search;$('#tags').addEventListener('click',e=>{const b=e.target.closest('button[data-tag]');if(!b)return;tag=b.dataset.tag;[...document.querySelectorAll('#tags button')].forEach(x=>x.classList.toggle('selected',x===b));if(tag&&!$('#query').value.trim())$('#query').value=tag;else if(tag)$('#query').value=$('#query').value.trim()+' '+tag;search()});$('#backHome').onclick=()=>parent.postMessage({type:'nice-stream-switch-home'},'*');$('#closePlayer').onclick=()=>{if(nativeMode)nativeRequest('pause').catch(()=>{});else audio.pause();$('#player').hidden=true};window.addEventListener('message',e=>{if(e.data?.type==='nice-stream-parent-show')search()});search();
window.addEventListener('message',event=>{
 const message=event.data;
 if(message?.type==='nice-stream-theme'&&typeof message.theme==='string'){
   const allowed=['default','green','red','silver','graphite','blue','ocean','sunset','gold','ice'];
   document.documentElement.dataset.theme=allowed.includes(message.theme)?message.theme:'default';
 }
});

// Theme bridge is shared with the parent multimedia shell.
