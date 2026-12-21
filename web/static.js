import { signIn, listKeys, updateKey, pack, header, openPreview, openGame } from './library.js'
import { installPackager } from './package-game.js'

const $=id=>document.getElementById(id)
let session, expires, pendingAccess, localGames=[], partial=0
const files=new Map()
async function json(url){
  const r=await fetch(url,{cache:'no-store',credentials:'omit',redirect:'error'})
  if(!r.ok)throw Error('The library is unavailable. Please try again shortly.')
  return r.json()
}
function save(data,name){
  const url=URL.createObjectURL(data)
  const a=document.createElement('a')
  a.href=url;a.download=name
  document.body.append(a);a.click();a.remove()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}
function clear(){
  session=null;pendingAccess=null
  for(const g of localGames)URL.revokeObjectURL(g.cover)
  files.clear();localGames=[];partial=0
  $('pendingAccess').hidden=true
  $('newCode').value=''
}
async function part(url,start,end){
  const response=await fetch(url,{headers:{Range:'bytes='+start+'-'+(end??'')},credentials:'omit'})
  if(!response.ok)throw Error('Game file unavailable.')
  if(response.status===206){
    const range=response.headers.get('content-range')||''
    if(!range.startsWith('bytes '+start+'-'))throw Error('Invalid file range.')
    return new Uint8Array(await response.arrayBuffer())
  }
  return new Uint8Array(await response.arrayBuffer()).subarray(start,end===undefined?undefined:end+1)
}
async function readCard(url,active){
  let data=await part(url,0,65535)
  const {offset}=header(data)
  if(offset>data.length)data=await part(url,0,offset-1)
  const rec=await openPreview(active,data)
  if(session!==active||!rec)return
  const cover=URL.createObjectURL(new Blob([rec.cover],{type:'image/webp'}))
  const {id,title,description,genre,featured,key}=rec
  files.set(id,{id,key,offset,url})
  localGames.push({id,title,description,genre,featured,cover,large:cover})
}
async function loadLibrary(active){
  const names=await json('./catalog.json')
  if(!Array.isArray(names))throw Error('Invalid catalogue.')
  const entries=names.filter(s=>typeof s==='string'&&/^[a-zA-Z0-9_.-]+\.lmc$/.test(s))
  const load=async()=>{
    while(entries.length && active===session){
      const name=entries.shift()
      try{await readCard('./games/'+encodeURIComponent(name),active)}
      catch{partial++}
    }
  }
  await Promise.all(Array.from({length:6},load))
  localGames.sort((a,b)=>Number(b.featured)-Number(a.featured)||a.title.localeCompare(b.title))
}
function check(){
  if(!session||Date.now()>expires)throw Error('Please sign in again.')
}
async function api(path,body){
  if(path==='state')return session?{signedIn:true,owner:!!session.isOwner,games:localGames}:{signedIn:false,setup:false}
  if(path==='logout'){clear();return {ok:true}}
  if(path==='login'){
    clear()
    if(!globalThis.isSecureContext || !crypto.subtle)throw Error('Open this page over HTTPS to unlock games.')
    const access=await json('./members.json')
    session=await signIn(access,body.password)
    session.originalVersion=access.version
    expires=Date.now()+8*3600000
    try{await loadLibrary(session)}
    catch{clear();throw Error('Could not load the library. Please refresh and try again.')}
    return {ok:true}
  }
  check()
  if(path==='session'){
    const active=session
    const latest=await json('./members.json')
    if(active===session && latest.version!==active.originalVersion)throw Error('Passwords have changed. Please sign in again.')
    return {ok:true}
  }
  if(path==='play'){
    const info=files.get(body.id)
    if(!info)throw Error('Game unavailable.')
    const active=session, bytes=await part(info.url,info.offset)
    if(active!==session)throw Error('Sign in again.')
    return openGame(active,info,bytes)
  }
  if(path==='keys' && session.isOwner){
    if(!body)return {keys:listKeys(session)}
    const active=session, draft={...active,directory:structuredClone(active.directory)}
    const newCode=await updateKey(draft,body)
    const file=draft.directory
    if(active!==session)throw Error('The library was locked.')
    pendingAccess=new Blob([JSON.stringify(file)+'\n'],{type:'application/json'})
    session=draft
    $('pendingAccess').hidden=false
    if(newCode){$('copyCode').textContent='Copy code';$('newCode').value=newCode;$('issued').showModal();$('newCode').select()}
    return {ok:true}
  }
  throw Error('Owner access required.')
}
async function packageGame({file,title,description,genre,featured,cover}){
  check()
  if(!session.isOwner)throw Error('Owner access required.')
  if(pendingAccess)throw Error('Publish members.json and sign in again before adding games.')
  const zipped=await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
  const data=await pack(session,{title,description,genre:genre||'Other',featured:!!featured},new Uint8Array(await cover.arrayBuffer()),new Uint8Array(zipped))
  if(data.length>24*1024**2)throw Error('This package is over 24 MiB. Reduce the game size and try again.')
  const id=crypto.randomUUID()
  save(new Blob([data],{type:'application/octet-stream'}),id+'.lmc')
}
function setup({toast,preview}){
  installPackager({packageGame,toast,preview})
  $('issued').onclose=()=>{$('newCode').value=''}
  $('copyCode').onclick=async()=>{
    try{await navigator.clipboard.writeText($('newCode').value);$('copyCode').textContent='Copied'}catch{$('newCode').select();$('copyCode').textContent='Press Ctrl+C to copy'}
  }
  $('exportAccess').onclick=()=>{if(pendingAccess)save(pendingAccess,'members.json')}
  $('admin').addEventListener('close',()=>{if(pendingAccess)toast('Upload the latest members.json to publish these changes.')})
}
function show(owner,games,toast){
  $('packageButton').hidden=!owner||!games.length
  $('firstPackage').hidden=!owner||!!games.length
  if(owner && !games.length){
    $('emptyText').textContent='Choose an HTML game to prepare an encrypted file for your library.'
    $('first').className='secondary'
    $('localHint').textContent='Your original file stays on this device.'
  }
  if(partial)toast('Some games need a fresh export for this code.')
}
window.arcadeAdapter={api,clear,setup,show}
await import('./app.js?v=4')
