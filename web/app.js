'use strict'
const $=id=>document.getElementById(id)
const hide=(el,hidden=true)=>el.hidden=hidden
const field=(id,show)=>{hide($(id).parentElement,!show);$(id).disabled=!show}
const message=(id,text='')=>{ $(id).textContent=text; hide($(id),!text) }
const icon=name=>{
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
  svg.setAttribute('class','i');svg.setAttribute('aria-hidden','true')
  const use=document.createElementNS(svg.namespaceURI,'use')
  use.setAttribute('href','#i-'+name);svg.append(use)
  return svg
}
function node(tag,cls,text){
  const n=document.createElement(tag)
  if(cls) n.className=cls
  if(text) n.textContent=text
  return n
}
function button(text,run,cls='secondary'){
  const n=node('button',cls,text)
  n.onclick=run
  return n
}
let signed=false, owner=false, setup=false, games=[], filter='', heartbeat, toastTimer
function toast(text){message('toast',text);clearTimeout(toastTimer);toastTimer=setTimeout(()=>hide($('toast')),4200)}
function visible(btn,shown){
  const input=btn.previousElementSibling
  input.type=shown?'text':'password'
  btn.setAttribute('aria-pressed',String(shown))
  btn.setAttribute('aria-label',shown?'Hide password':'Show password')
  btn.replaceChildren(icon(shown?'hidden':'eye'))
}
for(const btn of document.querySelectorAll('.show')) btn.onclick=()=>visible(btn,btn.previousElementSibling.type==='password')
function clearPasswords(area){
  for(const btn of $(area).querySelectorAll('.show')){
    btn.previousElementSibling.value=''
    visible(btn,false)
  }
}
for(const btn of document.querySelectorAll('[data-close]')) btn.onclick=()=>btn.closest('dialog').close()
for(const dialog of document.querySelectorAll('.modal')) {
  dialog.addEventListener('click',e=>{
    const r=dialog.getBoundingClientRect()
    if(e.target===dialog && (e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom))dialog.close()
  })
}
async function api(path,body,binary=false){
  if(window.arcadeAdapter)return window.arcadeAdapter.api(path,body)
  const options={cache:'no-store',credentials:'same-origin',redirect:'error'}
  if(body) Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json','X-LMC':'1'},body:JSON.stringify(body)})
  let r
  try{r=await fetch('/api/'+path,options)}
  catch{throw new Error('Could not reach the arcade. Check your connection and try again.')}
  if(r.ok && binary)return r.arrayBuffer()
  const data=await r.json().catch(()=>({error:'Unexpected server response.'}))
  if(!r.ok || data.error){
    if(r.status===401 && signed) lock(false,'Session ended. Please sign in again.')
    throw new Error(data.error||'Please try again.')
  }
  return data
}
function lock(mode=false,problem=''){
  window.arcadeAdapter?.clear()
  signed=false;owner=false;setup=mode
  clearInterval(heartbeat)
  for(const d of document.querySelectorAll('dialog[open]'))d.close()
  stopGame()
  document.body.classList.remove('populated')
  hide($('library'));hide($('gate'),false)
  games=[];filter='';$('query').value=''
  for(const id of ['featureText','featureTitle','cards','genres','keys'])$(id).replaceChildren()
  $('featureImage').removeAttribute('src')
  clearPasswords('credentials');clearPasswords('editor')
  field('code',setup==='code');field('confirm',!!setup)
  $('password').placeholder=setup?'New password (12+ characters)':'Password'
  $('password').setAttribute('aria-label',$('password').placeholder)
  $('intro').textContent=setup?'Set your owner password to get started.':'Enter your password to play.'
  $('enter').querySelector('span').textContent=setup?'Create owner password':'Enter arcade'
  $('enter').disabled=setup==='blocked'
  message('loginError',setup==='blocked'?'Owner setup is unavailable. Check your private hosting settings.':problem)
  window.arcadeAdapter?.onLock?.()
}
async function health(){
  if(!signed)return
  try{await api('session')}catch{if(signed)lock(false,'Connection lost. Please sign in again.')}
}
async function refresh(){
  try {
    const state=await api('state')
    if(!state.signedIn){lock(state.setup);return}
    clearPasswords('credentials')
    signed=true;owner=state.owner;games=state.games
    hide($('gate'));hide($('library'),false)
    hide($('manage'),!owner);hide($('try'),!owner||!games.length)
    home()
    window.arcadeAdapter?.show(owner,games,toast)
    clearInterval(heartbeat);heartbeat=setInterval(health,30000)
  } catch(err){
    lock(false,err.message)
    $('enter').querySelector('span').textContent='Retry connection'
    $('enter').dataset.retry='yes'
  }
}
async function enter(){
  const btn=$('enter')
  if(btn.disabled)return
  if(btn.dataset.retry){delete btn.dataset.retry;btn.disabled=true;return refresh()}
  const password=$('password').value,code=$('code').value
  if(!password)return message('loginError',window.arcadeAdapter?'Enter your password or guest code.':'Enter your password.')
  if(setup){
    if(setup==='code' && !code)return message('loginError','Enter the setup code from your host.')
    if(password.trim().length<12)return message('loginError','Use at least 12 characters.')
    if(password!==$('confirm').value)return message('loginError','The passwords do not match.')
  }
  btn.disabled=true;message('loginError')
  btn.querySelector('span').textContent='Checking…'
  clearPasswords('credentials')
  try{
    await api(setup?'setup':'login',setup?{password,code}:{password})
    await refresh()
    if(!signed && !btn.dataset.retry)message('loginError','Allow cookies for this site and sign in again.')
  }catch(err){
    message('loginError',err.message)
    btn.querySelector('span').textContent=setup?'Create owner password':'Enter arcade'
    $('password').focus()
  }finally{btn.disabled=setup==='blocked'}
}
$('credentials').addEventListener('keydown',e=>{
  if(e.key==='Enter' && e.target.tagName==='INPUT'){
    if(e.target===$('code'))$('password').focus()
    else if(e.target===$('password') && setup)$('confirm').focus()
    else enter()
  }
})
$('enter').onclick=enter
$('logout').onclick=async()=>{
  try{await api('logout',{});lock()}
  catch{lock(false,'Could not end your server session. Reconnect and sign out again.')}
}
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
window.addEventListener('pagehide',()=>{clearPasswords('credentials');clearPasswords('editor')})
document.addEventListener('visibilitychange',()=>{if(!document.hidden)health()})

function home(){
  document.body.classList.toggle('populated',!!games.length)
  hide($('empty'),!!games.length);hide($('collection'),!games.length)
  if(!games.length){
    $('emptyText').textContent=owner?'Add your HTML files to the games folder in your connected repository. You can also try a file here before publishing.':'No games have been published yet.'
    hide($('first'),!owner);hide($('localHint'),!owner)
    return
  }
  const main=games.find(g=>g.featured)
  hide($('feature'),!main)
  if(main){
    $('featureImage').src=main.large
    $('featureTitle').textContent=main.title
    $('featureText').textContent=main.description
    $('featurePlay').onclick=()=>play(main)
  }
  const genres=Array.from(new Set(games.map(g=>g.genre))).sort()
  $('genres').replaceChildren()
  hide($('genres'),genres.length<2)
  for(const kind of ['',...genres]){
    const b=button(kind||'All',()=>{filter=kind;render()},'filter')
    b.dataset.kind=kind;$('genres').append(b)
  }
  render()
}
function render(){
  const q=$('query').value.trim().toLowerCase()
  for(const b of $('genres').children){
    b.classList.toggle('selected',b.dataset.kind===filter)
    b.setAttribute('aria-pressed',String(b.dataset.kind===filter))
  }
  const shown=games.filter(g=>(!filter||filter===g.genre)&&[g.title,g.description,g.genre].some(t=>t.toLowerCase().includes(q)))
  const cards=document.createDocumentFragment()
  shown.forEach((g,i)=>{
    const card=button('',()=>play(g),'game')
    card.setAttribute('aria-label','Play '+g.title+(g.description?'. '+g.description:''))
    const art=node('span','art'),img=new Image()
    img.alt='';img.width=480;img.height=270;img.decoding='async'
    img.loading=i<3?'eager':'lazy'
    img.sizes='(max-width:650px) 91vw, (max-width:900px) 44vw, (max-width:1320px) 30vw, 385px'
    if(g.cover!==g.large)img.srcset=g.cover+' 480w, '+g.large+' 960w'
    img.src=g.cover
    art.append(img,icon('play'))
    const text=node('span','cardText')
    if(g.genre!=='Other')text.append(node('small','',g.genre))
    text.append(node('strong','',g.title))
    if(g.description)text.append(node('span','desc',g.description))
    card.append(art,text);cards.append(card)
  })
  $('cards').replaceChildren(cards)
  hide($('noResults'),shown.length>0)
}
$('query').oninput=render
$('reset').onclick=()=>{$('query').value='';filter='';render()}

let gameRun=0, frame, pending, ready=false, timer
const gameView=$('gameView'),player=$('player')
function leaveFullscreen(){
  if((document.fullscreenElement||document.webkitFullscreenElement)!==gameView)return
  try{
    const exit=document.exitFullscreen||document.webkitExitFullscreen
    exit?.call(document)?.catch(()=>{})
  }catch{/* The browser may already be closing fullscreen. */}
}
function fillScreen(){
  // A dialog cannot itself enter fullscreen. Its inner view can, while the
  // dialog still fills the viewport if fullscreen is unavailable or declined.
  const request=gameView.requestFullscreen||gameView.webkitRequestFullscreen
  try{request?.call(gameView)?.catch(()=>{})}catch{}
}
for(const event of ['fullscreenchange','webkitfullscreenchange']){
  document.addEventListener(event,()=>{if(!player.open)leaveFullscreen()})
}
function stopGame(){
  gameRun++;clearTimeout(timer)
  pending=null;frame=null;ready=false
  $('screen').replaceChildren();player.setAttribute('aria-label','Game player')
  leaveFullscreen()
}
function launch(){
  if(!pending || !ready || !frame)return
  clearTimeout(timer)
  frame.contentWindow.postMessage(pending,'*',[pending])
  pending=null;ready=false
  hide($('playerStatus'));frame.focus()
}
window.addEventListener('message',ev=>{
  if(!frame || ev.source!==frame.contentWindow || ev.origin!=='null')return
  if(ev.data==='player-ready'){ready=true;launch()}
  if(ev.data==='player-error')message('playerStatus','This browser could not load the game. Try an up-to-date browser.')
})
async function play(game,file){
  stopGame()
  const run=gameRun
  player.setAttribute('aria-label',game.title)
  player.showModal()
  fillScreen()
  message('playerStatus','Loading game…')
  const iframe=document.createElement('iframe')
  const rooms=!!window.arcadeAdapter&&!file&&game.roomRelays===true
  iframe.setAttribute('sandbox','allow-scripts allow-pointer-lock')
  // Room creation and joining use local submit events. The frame's CSP
  // still forbids sending form data to any URL.
  if(rooms)iframe.sandbox.add('allow-forms')
  iframe.setAttribute('allow','xr-spatial-tracking *; gamepad *; fullscreen *')
  iframe.title=game.title
  iframe.src=window.arcadeAdapter?'./web/stage.html?v=11'+(rooms?'#rooms':''):'/stage'
  frame=iframe;$('screen').append(iframe)
  timer=setTimeout(()=>{if(run===gameRun)message('playerStatus','The player could not start. Close it and try again.')},20000)
  try{
    const bytes=file?await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer():await api('play',{id:game.id},true)
    if(run!==gameRun)return
    pending=bytes;launch()
  }catch(e){if(run===gameRun){clearTimeout(timer);message('playerStatus',e.message)}}
}
player.onclose=()=>{if(!player.open)stopGame()}
$('exit').onclick=()=>player.close()
$('first').onclick=$('try').onclick=()=>{message('previewError');$('preview').showModal()}
$('drop').onclick=()=>$('file').click()
$('file').onchange=()=>{previewFile($('file').files[0]);$('file').value=''}
for(const e of ['dragover','dragleave','drop'])$('drop').addEventListener(e,event=>{
  event.preventDefault();$('drop').classList.toggle('over',e==='dragover')
  if(e==='drop')previewFile(event.dataTransfer.files[0])
})
function previewFile(file){
  if(!file||!owner)return
  if(!/\.html?$/i.test(file.name)||!file.size||file.size>24*1024**2)return message('previewError','Choose an HTML file up to 24 MB.')
  $('preview').close()
  play({title:file.name.replace(/\.html?$/i,'')+' · Local preview'},file)
}

let editAction,editKey
async function keys(){
  message('adminError')
  try{
    const result=await api('keys')
    if(!signed)return
    const list=document.createDocumentFragment()
    for (const k of result.keys){
      const row=node('div','keyRow'),name=node('div'),actions=node('div','keyActions')
      name.append(node('strong','',k.label),node('small',k.active?'':'off',k.id==='owner'?'Administrator':k.active?'Enabled':'Disabled'))
      actions.append(button(window.arcadeAdapter?(k.id==='owner'?'Replace owner key':'Change code'):'Change',()=>edit('change',k)))
      if(k.id!=='owner'){
        const toggle=button(k.active?'Disable':'Enable',async()=>{
          toggle.disabled=true
          try{await api('keys',{action:k.active?'disable':'enable',id:k.id});await keys()}
          catch(e){message('adminError',e.message);toggle.disabled=false}
        })
        const del=button('',()=>edit('remove',k),'bare')
        del.setAttribute('aria-label','Remove '+k.label);del.append(icon('trash'));actions.append(toggle,del)
      }
      row.append(name,actions);list.append(row)
    }
    $('keys').replaceChildren(list)
  }catch(e){message('adminError',e.message)}
}
$('manage').onclick=()=>{$('keys').replaceChildren();$('admin').showModal();keys()}
$('add').onclick=()=>edit('add',{})
function edit(action,k){
  editAction=action;editKey=k
  $('editTitle').textContent=action==='add'?'Add password':action==='remove'?'Remove password?':'Change password'
  $('editHelp').textContent=action==='add'?'Give this guest password a name. Use at least 12 characters.':
    action==='remove'?'Remove “'+k.label+'” and sign out everyone using it?':
    'Set a new password of at least 12 characters for “'+k.label+'”. Current sessions will end.'
  clearPasswords('editor');$('label').value=''
  hide($('editor'),action==='remove');hide($('label'),action!=='add')
  field('current',k.id==='owner')
  if(window.arcadeAdapter){
    const guest=k.id!=='owner'&&action!=='remove'
    field('next',guest);field('again',guest)
    $('editTitle').textContent=action==='remove'?'Remove guest?':guest?(action==='add'?'Add guest code':'Change guest code'):'Replace owner key?'
    $('editHelp').textContent=action==='remove'?'Remove this guest from the next published directory?':guest?
      'Choose a unique code of at least '+window.arcadeAdapter.guestMinimum+' characters. This guest can play every game, including future uploads.':
      'Save the new owner file before publishing. Reconnect your browsers with that file to keep using a short password.'
  }
  $('save').classList.toggle('danger',action==='remove')
  $('save').textContent=action==='remove'?'Remove password':'Save password'
  if(window.arcadeAdapter)$('save').textContent=action==='remove'?'Remove guest':k.id==='owner'?'Replace owner key':action==='add'?'Create guest code':'Change guest code'
  message('editError');$('edit').showModal()
  $(action==='remove'?'save':action==='add'?'label':k.id==='owner'?'current':'next').focus()
}
$('edit').onclose=()=>clearPasswords('editor')
$('editor').onkeydown=e=>{if(e.key==='Enter' && e.target.tagName==='INPUT')$('save').click()}
$('save').onclick=async()=>{
  const action=editAction,id=editKey.id,label=$('label').value.trim(),password=$('next').value,current=$('current').value
  if(action==='add' && !label)return message('editError','Choose a label for this guest.')
  if(window.arcadeAdapter&&action!=='remove'&&id!=='owner'){
    const minimum=window.arcadeAdapter.guestMinimum
    if([...password.trim().normalize('NFC')].length<minimum)return message('editError','Use at least '+minimum+' characters for the guest code.')
    if(password!==$('again').value)return message('editError','The guest codes do not match.')
  }
  if(action!=='remove' && !window.arcadeAdapter){
    if(password.trim().length<12)return message('editError','Use at least 12 characters.')
    if(password!==$('again').value)return message('editError','The passwords do not match.')
  }
  $('save').disabled=true;message('editError')
  try{
    const result=await api('keys',{action,id,label,password,current})
    $('edit').close()
    if(result.signOut){lock();toast('Password changed. Sign in again.');return}
    await keys()
  }catch(e){message('editError',e.message)}
  finally{$('save').disabled=false}
}
window.arcadeAdapter?.setup({toast,preview:previewFile,refresh,clearPasswords})
refresh()
