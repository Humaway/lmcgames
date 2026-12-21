// Only the browser which enrolled this code holds the local decryption key.
const enc=new TextEncoder()
const random=n=>crypto.getRandomValues(new Uint8Array(n))
const aes={name:'AES-GCM',length:256}
const params=iv=>({name:'AES-GCM',iv,additionalData:enc.encode('LMC local access v1')})

export function readCode(text){
  const lines=text.split(/\r?\n/).map(s=>s.trim()).filter(s=>/^[\w-]{64}$/.test(s))
  if(lines.length!==1)throw Error('Choose the private .txt file or paste the full access code.')
  return lines[0]
}

async function passwordKey(password,salt){
  const material=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveKey'])
  return crypto.subtle.deriveKey(
    {name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},
    material,aes,false,['encrypt','decrypt'])
}

export async function sealCode(code,password){
  if(password.trim().length<6 || password.length>63)throw Error('Use 6 to 63 characters for your password.')
  const salt=random(16),iv=random(12),outerIV=random(12)
  const key=await passwordKey(password,salt)
  const deviceKey=await crypto.subtle.generateKey(aes,false,['encrypt','decrypt'])
  const inner=await crypto.subtle.encrypt(params(iv),key,enc.encode(readCode(code)))
  const sealed=await crypto.subtle.encrypt(params(outerIV),deviceKey,inner)
  return {salt,iv,outerIV,deviceKey,sealed}
}

export async function unsealCode({salt,iv,outerIV,deviceKey,sealed},password){
  try{
    const inner=await crypto.subtle.decrypt(params(outerIV),deviceKey,sealed)
    const key=await passwordKey(password,salt)
    const bytes=await crypto.subtle.decrypt(params(iv),key,inner)
    return readCode(new TextDecoder().decode(bytes))
  }catch{
    throw Error('Incorrect password. Try again or reset it with your private file.')
  }
}

function localStore(mode,operation){
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(Error('Allow site storage in this browser or sign in with your access code.'))
    const request=indexedDB.open('lmc-local-access',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('profiles',{keyPath:'publicKey'})
    request.onerror=request.onblocked=fail
    request.onsuccess=()=>{
      const db=request.result
      try{
        const tx=db.transaction('profiles',mode)
        tx.onabort=fail
        const result=operation(tx.objectStore('profiles'))
        tx.oncomplete=()=>resolve(result.result)
      }catch{fail()}
      finally{db.close()}
    }
  })
}
export const profiles=()=>localStore('readonly',s=>s.getAll())
export const remember=profile=>localStore('readwrite',s=>s.put(profile))
export const forget=publicKey=>localStore('readwrite',s=>s.delete(publicKey))
