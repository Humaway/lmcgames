// The public directory contains recipient public keys and encrypted game
// grants. Owner credentials and guest passphrases stay in the browser.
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
// Use one slow pass over the site's random salt per sign-in. Derive a
// distinct recipient key per guest ID so no username is required.
async function guestRoot(salt,phrase){
  const input=await subtle.importKey('raw',enc.encode(phrase),'PBKDF2',false,['deriveBits'])
  const raw=await subtle.deriveBits({name:'PBKDF2',salt:bytes(salt),iterations:1000000,hash:'SHA-256'},input,256)
  try{return await subtle.importKey('raw',raw,'HKDF',false,['deriveBits'])}
  finally{new Uint8Array(raw).fill(0)}
}
async function guestKey(root,id){
  const bits=await subtle.deriveBits({
    name:'HKDF',hash:'SHA-256',salt:enc.encode(id),info:enc.encode('LMC guest X25519 v1')
  },root,256)
  // RFC 8410 PKCS#8 PrivateKeyInfo for a 32-byte X25519 private key.
  const prefix=Uint8Array.of(0x30,0x2e,2,1,0,0x30,5,6,3,0x2b,0x65,0x6e,4,0x22,4,0x20)
  const der=join(prefix,new Uint8Array(bits))
  new Uint8Array(bits).fill(0)
  try{
    const secret=await subtle.importKey('pkcs8',der,'X25519',true,['deriveBits'])
    return {secret,publicKey:(await subtle.exportKey('jwk',secret)).x}
  }finally{der.fill(0)}
}
async function matchGuest(directory,root){
  for(const member of directory.members){
    if(member.id==='owner'||member.method!=='phrase-v1')continue
    const key=await guestKey(root,member.id)
    if(key.publicKey===member.publicKey)return {member,secret:key.secret}
  }
}
export const guestMinimum=8
export async function signInGuest(directory,password){
  const phrase=password.trim().normalize('NFC')
  if(directory.guestSalt&&[...phrase].length>=guestMinimum&&phrase.length<=128){
    const root=await guestRoot(directory.guestSalt,phrase)
    const match=await matchGuest(directory,root)
    if(match?.member.active){
      const {member,secret}=match
      return {directory,secret,id:member.id,isOwner:false,library:member.library}
    }
  }
  throw Error('Incorrect or disabled guest code.')
}
async function customGuest(directory,id,label,password){
  const phrase=password.trim().normalize('NFC')
  if([...phrase].length<guestMinimum||phrase.length>128)throw Error('Use '+guestMinimum+' to 128 characters for the guest code.')
  if(new Set(phrase).size<5)throw Error('Use a less predictable guest passphrase.')
  if(/^[\w-]{64}$/.test(phrase))throw Error('Choose a passphrase different from an access key.')
  if([label,...directory.members.map(m=>m.label)].some(name=>
    name.trim().toLowerCase().includes(phrase.toLowerCase())))throw Error('Keep the guest code out of public labels.')
  const salt=directory.guestSalt||b64(random(32))
  const root=await guestRoot(salt,phrase)
  if(await matchGuest(directory,root))throw Error('That guest code is already in use. Choose another one.')
  const {publicKey}=await guestKey(root,id)
  directory.guestSalt=salt
  return {publicKey,method:'phrase-v1'}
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
  return {directory,secret,id:record.id,isOwner:record.id==='owner',library:record.library}
}
function owner(session){
  if(!session?.isOwner)throw Error('Owner access required.')
}
export function listKeys(session){
  owner(session)
  return session.directory.members.map(({id,label,active})=>({id,label,active}))
}
export async function updateKey(session,{action,id,label,current,password}){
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
  if((action==='add'||action==='change')&&id!=='owner'&&typeof password==='string'){
    const member=action==='add'?{id:crypto.randomUUID(),label:label.trim(),active:true}:target
    const recipient=await customGuest(session.directory,member.id,member.label,password)
    Object.assign(member,recipient)
    delete member.library
    if(action==='add')members.push(member)
  }else if(action==='add'||action==='change'){
    const {publicKey,privateCode}=await issue()
    if(action==='add')members.push({id:crypto.randomUUID(),label:label.trim(),publicKey,active:true})
    else {target.publicKey=publicKey;delete target.library;delete target.method}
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
function unpackHeader(data){
  const {offset}=header(data)
  if(offset>data.length)throw Error('Incomplete game header.')
  const fields=JSON.parse(dec.decode(data.subarray(8,offset)))
  if(!/^[\w-]{43}$/.test(fields.salt)||!/^[\w-]{43}$/.test(fields.ephemeral))throw Error('Invalid game header.')
  return {...fields,offset}
}
const context=(id,game)=>'library/v1/'+id+'/'+game.salt+'/'+game.ephemeral
async function contentKey(session,game){
  const access=session.library
  const key=access?.keys?.[game.salt]
  if(key){
    const wrap=await wrappingKey(session.secret,access.ephemeral,access.salt)
    return open(wrap,bytes(key),context(session.id,game))
  }
  const grant=game.grants.find(g=>g[0]===session.id)
  if(!grant)return null
  const wrap=await wrappingKey(session.secret,game.ephemeral,game.salt)
  return open(wrap,bytes(grant[1]),'share/'+session.id)
}
// Rewrap just the media keys from the small headers. The game data, covers
// and owner credentials are never copied into a guest's membership record.
export async function grantLibrary(session,packages){
  owner(session)
  const games=packages.map(unpackHeader)
  if(!games.length)return
  const members=session.directory.members.filter(m=>m.active)
  const sender=await subtle.generateKey('X25519',true,['deriveBits'])
  const ephemeral=b64(new Uint8Array(await subtle.exportKey('raw',sender.publicKey)))
  const grants=await Promise.all(members.map(async member=>{
    const salt=b64(random(32))
    const wrap=await wrappingKey(sender.privateKey,member.publicKey,salt)
    return {member,wrap,access:{ephemeral,salt,keys:{}}}
  }))
  for(const game of games){
    const raw=await contentKey(session,game)
    if(!raw)throw Error('Sign in with the original owner key to share this game.')
    try{
      await Promise.all(grants.map(async ({member,wrap,access})=>{
        access.keys[game.salt]=b64(await seal(wrap,raw,context(member.id,game)))
      }))
    }finally{raw.fill(0)}
  }
  for(const {member,access} of grants)member.library=access
}
export async function openPreview(session,data){
  const game=unpackHeader(data)
  const {offset,preview,parts=1}=game
  if(!Number.isInteger(parts)||parts<1||parts>8)throw Error('Invalid package part count.')
  const raw=await contentKey(session,game)
  if(!raw)return null
  const key=await mediaKey(raw)
  raw.fill(0)
  const info=JSON.parse(dec.decode(await open(key,bytes(preview),'preview')))
  return {...info,key,offset,parts,cover:bytes(info.cover)}
}
export async function openGame(session,info,data){
  if(!session)throw Error('Sign in again.')
  return (await open(info.key,data,'game/'+info.id)).buffer
}
