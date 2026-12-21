import { profiles, remember, forget, unsealCode, sealCode, readCode } from './device.js?v=6'
import { signIn } from './library.js?v=5'

const $=id=>document.getElementById(id)
const dialog=$('deviceDialog'), profile=$('profile')
const file=$('keyFile'), pick=$('pickKey'), secret=$('setupSecret')
const save=$('storeShort'), setup=$('deviceSetup')
let saved=[], mode='file', revision=0
const selected=()=>saved.find(p=>p.publicKey===profile.value)

function error(message=''){
  $('deviceError').textContent=message
  $('deviceError').hidden=!message
}
function display(list,preferred){
  saved=list
  profile.replaceChildren(...list.map(p=>new Option(p.label,p.publicKey)))
  if(list.some(p=>p.publicKey===preferred))profile.value=preferred
  profile.hidden=list.length<2
  $('intro').textContent=list.length?'Enter your password to play.':'Enter your access code to play.'
  $('password').placeholder=list.length?'Password':'Access code'
  $('password').setAttribute('aria-label',$('password').placeholder)
  setup.querySelector('span').textContent=list.length?'Manage short password':'Set up a short password'
  setup.hidden=false
}
export async function onLock(){
  const tick=++revision
  const previous=profile.value
  display(saved,previous)
  try{
    const list=await profiles()
    if(tick===revision)display(list,previous)
  }catch{/* Direct sign-in still works when local browser storage is blocked. */}
}

export async function resolveCode(password,memberKey){
  if(/^[\w-]{64}$/.test(password.trim()))return password.trim()
  const publicKey=memberKey||profile.value
  let records
  try{records=await profiles()}catch{records=[]}
  const record=records.find(p=>p.publicKey===publicKey)||(!publicKey&&records.length===1?records[0]:null)
  if(!record)throw Error('Use your full access code or set up a short password with your private file.')
  return unsealCode(record,password)
}

function fileLabel(){
  const name=file.files[0]?.name
  pick.querySelector('span').textContent=name||'Choose private .txt file'
  pick.classList.toggle('chosen',!!name)
}
function setMode(next){
  mode=next
  error()
  const change=mode==='change',choose=mode==='file'
  $('deviceTitle').textContent=change?'Change short password':'Set up a short password'
  $('deviceHint').textContent=change?
    'Update the password for '+selected().label+' in this browser. Other devices will keep their passwords.':
    'Choose your private text file or paste your code once. Next time, just enter your password in this browser.'
  secret.value=''
  secret.placeholder=change?'Current password':'Paste access code'
  secret.setAttribute('aria-label',secret.placeholder)
  secret.parentElement.hidden=choose
  pick.hidden=!choose
  $('switchSetup').textContent=change?'Reset or add a player with a private file':choose?'Paste an access code instead':'Choose a private file instead'
  $('forgetLocal').hidden=!change
  file.value='';fileLabel()
}

export function installPasswords({directory,enter,toast,clearPasswords}){
  function reset(){
    clearPasswords('deviceFields')
    file.value='';fileLabel()
    error()
  }
  setup.onclick=()=>{
    if($('enter').disabled || save.disabled)return
    clearPasswords('credentials')
    $('loginError').hidden=true
    reset()
    setMode(selected()?'change':'file')
    dialog.showModal()
    ;(pick.hidden?secret:pick).focus()
  }
  profile.onchange=()=>{clearPasswords('credentials');$('loginError').hidden=true}
  dialog.addEventListener('close',reset)
  window.addEventListener('pagehide',reset)
  $('switchSetup').onclick=()=>{
    clearPasswords('deviceFields')
    setMode(mode==='file'?'paste':'file')
    ;(pick.hidden?secret:pick).focus()
  }
  pick.onclick=()=>file.click()
  file.onchange=()=>{
    fileLabel();error()
    if(file.files.length)$('shortPass').focus()
  }
  $('deviceFields').onkeydown=e=>{
    if(e.key!=='Enter'||e.target.tagName!=='INPUT')return
    e.preventDefault()
    if(e.target===secret)$('shortPass').focus()
    else if(e.target===$('shortPass'))$('shortConfirm').focus()
    else save.click()
  }
  $('forgetLocal').onclick=async()=>{
    const p=selected()
    if(!p||!confirm('Forget '+p.label+' in this browser? You will need the private file or access code to sign in again.'))return
    try{
      await forget(p.publicKey)
      dialog.close()
      await onLock()
      toast('Local password removed.')
    }catch(e){error(e.message)}
  }
  save.onclick=async()=>{
    if(save.disabled)return
    error()
    const password=$('shortPass').value
    const chosen=file.files[0]
    if(mode==='file'&&!chosen)return error('Choose your private .txt file first.')
    if(mode==='file'&&chosen.size>65536)return error('Choose a small .txt access file.')
    if(mode!=='file'&&!secret.value)return error(mode==='change'?'Enter your current password.':'Paste your access code first.')
    if(password.trim().length<6)return error('Use at least 6 characters. A six-digit PIN works too.')
    if(password!==$('shortConfirm').value)return error('The passwords do not match.')
    const controls=dialog.querySelectorAll('button,input')
    for(const control of controls)control.disabled=true
    save.textContent='Checking access…'
    try{
      if(!globalThis.isSecureContext||!crypto.subtle)throw Error('Open this page over HTTPS to set up your password.')
      if(!globalThis.indexedDB)throw Error('Enable site storage to set up a short password.')
      const code=mode==='change'?await unsealCode(selected(),secret.value):
        readCode(mode==='file'?await chosen.text():secret.value)
      const access=await directory()
      const {id}=await signIn(access,code)
      const {publicKey,label}=access.members.find(m=>m.id===id)
      const sealed=await sealCode(code,password)
      if(!dialog.open)return
      await remember({publicKey,label,...sealed})
      display(await profiles(),publicKey)
      if(!dialog.open)return
      await enter(code)
      dialog.close()
      toast('Short password saved in this browser.')
    }catch(e){
      if(dialog.open)error(e.message||'Please check your file and try again.')
    }finally{
      for(const control of controls)control.disabled=false
      save.textContent='Save and enter arcade'
    }
  }
}
