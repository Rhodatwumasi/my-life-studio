const CACHE='my-life-studio-v7';
const FILES=['./','./index.html','./supabase-config.js','./lib/auth.js','./lib/cloud-sync.js','./manifest.webmanifest','./icon.svg','./icon-192.png','./icon-512.png'];
const SUPABASE_SDK_URL='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(FILES.map(path=>new URL(path,self.registration.scope).href))).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>(key.startsWith('my-life-studio-')&&key!==CACHE)||key==='ritm-v2').map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
 const request=event.request;
 if(request.method!=='GET')return;
 if(request.url===SUPABASE_SDK_URL&&request.destination==='script'){
  event.respondWith(caches.open(CACHE).then(async cache=>{
   const cached=await cache.match(request);
   if(cached)return cached;
   const response=await fetch(request);
   if(response.ok||response.type==='opaque')await cache.put(request,response.clone());
   return response;
  }));
  return;
 }
 if(new URL(request.url).origin!==self.location.origin)return;
 if(request.mode==='navigate'){
  event.respondWith(fetch(request).then(response=>{
   if(!response.ok)return response;
   return caches.open(CACHE).then(cache=>cache.put(new URL('./index.html',self.registration.scope).href,response.clone())).then(()=>response,error=>{
    console.error('Could not update the offline app cache.',error);return response;
   });
  }).catch(async()=>{
   const cached=await caches.match(new URL('./index.html',self.registration.scope).href)||await caches.match(new URL('./',self.registration.scope).href);
   if(cached)return cached;
   throw new Error('No cached My Life Studio page is available offline.');
  }));
  return;
 }
 event.respondWith(caches.match(request).then(cached=>cached||fetch(request)));
});