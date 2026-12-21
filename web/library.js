// Each person gets a random private access code. The directory contains only
// X25519 public keys, public IDs and availability. No account names are needed.
const enc=new TextEncoder(), dec=new TextDecoder(), subtle=globalThis.crypto?.subtle
const random=n=>crypto.getRandomValues(new Uint8Array(n))
const join=(...arrays)=>{
  const out=new Uint8Array(arrays.reduce((n,a)=>n+a.length,0))
  let pos=0
  for(const arr of arrays){out.set(arr,pos);pos+=arr.length}
  return out
}
function b64(bytes){
  let str=''
  for(let i=0;i<bytes.length;i+=8192)str+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(str).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
}
const bytes=s=>Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
export async function issue(){
  const pair=await subtle.generateKey('X25519',true,['deriveBits'])
  const publicKey=b64(new Uint8Array(await subtle.exportKey('raw',pair.publicKey)))
  const privateCode=b64(new Uint8Array(await subtle.exportKey('pkcs8',pair.privateKey)))
  return {publicKey,privateCode}
}
async function privateKey(code){
  return subtle.importKey('pkcs8',bytes(code.trim()),'X25519',true,['deriveBits'])
}
export async function signIn(directory,code){
  let secret,pub
  try{
    secret=await privateKey(code)
    pub=(await subtle.exportKey('jwk',secret)).x
  }catch(e){
    if(e.name==='NotSupportedError')throw Error('Please use a current browser with X25519 support.')
    throw Error('Incorrect access code. Try again.')
  }
  const record=directory.members.find(m=>m.publicKey===pub&&m.active)
  if(!record)throw Error('Incorrect or disabled access code.')
  return {directory,secret,id:record.id,isOwner:record.id==='owner'}
}
function owner(session){
  if(!session?.isOwner)throw Error('Owner access required.')
}
export function listKeys(session){
  owner(session)
  return session.directory.members.map(({id,label,active})=>({id,label,active}))
}
export async function updateKey(session,{action,id,label,current}){
  owner(session)
  const members=session.directory.members, target=members.find(m=>m.id===id)
  if(action!=='add'&&!target)throw Error('Unknown code.')
  if(id==='owner'&&action!=='change')throw Error('The owner cannot be disabled.')
  if(action==='add'){
    if(!label?.trim()||label.length>40||members.some(m=>m.label.toLowerCase()===label.trim().toLowerCase()))throw Error('Use a unique public label of up to 40 characters.')
    if(members.length>=64)throw Error('This library supports up to 64 access codes.')
  }else if(id==='owner'){
    const check=await signIn(session.directory,current)
    if(!check.isOwner)throw Error('Check the current owner code.')
  }
  let result=null
  if(action==='add'||action==='change'){
    const {publicKey,privateCode}=await issue()
    if(action==='add')members.push({id:crypto.randomUUID(),label:label.trim(),publicKey,active:true})
    else target.publicKey=publicKey
    result=privateCode
  }else if(action==='remove')members.splice(members.indexOf(target),1)
  else if(['enable','disable'].includes(action))target.active=action==='enable'
  else throw Error('Unknown action.')
  session.directory.version=crypto.randomUUID()
  return result
}
async function mediaKey(raw){
  return subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt'])
}
async function seal(key,data,context){
  const iv=random(12)
  return join(iv,new Uint8Array(await subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(context)},key,data)))
}
async function open(key,data,context){
  return new Uint8Array(await subtle.decrypt({name:'AES-GCM',iv:data.subarray(0,12),additionalData:enc.encode(context)},key,data.subarray(12)))
}
// A fresh ephemeral sender key and random content key are used for each game.
// Wrap the content key independently for each enabled recipient.
async function wrappingKey(secret,otherPublic,salt){
  const peer=await subtle.importKey('raw',bytes(otherPublic),'X25519',false,[])
  const bits=await subtle.deriveBits({name:'X25519',public:peer},secret,256)
  const input=await subtle.importKey('raw',bits,'HKDF',false,['deriveKey'])
  return subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:bytes(salt),info:enc.encode('LMC package v2')},input,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])
}
export async function pack(session,info,cover,compressed){
  owner(session)
  const sender=await subtle.generateKey('X25519',true,['deriveBits'])
  const ephemeral=b64(new Uint8Array(await subtle.exportKey('raw',sender.publicKey)))
  const salt=b64(random(32)), raw=random(32), key=await mediaKey(raw), id=crypto.randomUUID()
  const grants=[]
  for(const member of session.directory.members.filter(m=>m.active)){
    const wrap=await wrappingKey(sender.privateKey,member.publicKey,salt)
    grants.push([member.id,b64(await seal(wrap,raw,'share/'+member.id))])
  }
  const preview=await seal(key,enc.encode(JSON.stringify({...info,id,cover:b64(cover)})),'preview')
  const headerData=enc.encode(JSON.stringify({ephemeral,salt,grants,preview:b64(preview)}))
  const prefix=new Uint8Array(8)
  prefix.set(enc.encode('LMC2'))
  new DataView(prefix.buffer).setUint32(4,headerData.length)
  return join(prefix,headerData,await seal(key,compressed,'game/'+id))
}
export function header(data){
  if(data.length<8||dec.decode(data.subarray(0,4))!=='LMC2')throw Error('Unsupported package.')
  const length=new DataView(data.buffer,data.byteOffset,8).getUint32(4)
  if(length<64||length>2000000)throw Error('Invalid header.')
  return {offset:length+8}
}
export async function openPreview(session,data){
  const {offset}=header(data)
  const {ephemeral,salt,grants,preview,parts=1}=JSON.parse(dec.decode(data.subarray(8,offset)))
  if(!Number.isInteger(parts)||parts<1||parts>8)throw Error('Invalid package part count.')
  const grant=grants.find(g=>g[0]===session.id)
  if(!grant)return null
  const wrap=await wrappingKey(session.secret,ephemeral,salt)
  const key=await mediaKey(await open(wrap,bytes(grant[1]),'share/'+session.id))
  const info=JSON.parse(dec.decode(await open(key,bytes(preview),'preview')))
  return {...info,key,offset,parts,cover:bytes(info.cover)}
}
export async function openGame(session,info,data){
  if(!session)throw Error('Sign in again.')
  return (await open(info.key,data,'game/'+info.id)).buffer
}
