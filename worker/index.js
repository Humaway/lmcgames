// scripts/build.mjs prepends a server-only release manifest. Never serialize it to the client.
const utf8 = new TextEncoder()
const hex = bytes => Array.from(new Uint8Array(bytes), x=>x.toString(16).padStart(2,'0')).join('')
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)))
const digest = async value => hex(await crypto.subtle.digest('SHA-256', utf8.encode(value)))
const life = 8*3600*1000
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'"
const sandbox = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob: data:; style-src 'unsafe-inline' data:; img-src data: blob:; media-src data: blob:; font-src data:; worker-src blob:; connect-src blob: data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-pointer-lock"
function response(body, type, status=200, extras={}, frame=false) {
  return new Response(body, {status,headers:{
    'Content-Type':type, 'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':frame?sandbox:policy, 'X-Frame-Options': frame?'SAMEORIGIN':'DENY',
    'Strict-Transport-Security':'max-age=31536000', 'Cross-Origin-Resource-Policy':'same-origin',
    'Referrer-Policy':'no-referrer', 'Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=()',
    'X-Robots-Tag':'noindex, nofollow', ...extras
  }})
}
const json = (obj,status=200,headers) => response(JSON.stringify(obj),'application/json; charset=utf-8',status,headers)
const fail = (status,error) => json({error},status)
const missing = () => fail(404,'Not found.')
const valid = value => typeof value==='string' && value.trim().length>=12 && value.length<=128
const cookieName = env => env.local?'lmc_local':'__Host-lmc'
function cookie(env, token) {
  return {'Set-Cookie':cookieName(env)+'='+token+'; Path=/; HttpOnly; SameSite=Strict'+
    (env.local?'':'; Secure')+(token?'':'; Max-Age=0')}
}
async function keyed(env,value) {
  const key=await crypto.subtle.importKey('raw',utf8.encode(env.LMC_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC',key,utf8.encode(value)))
}
// A password-only lookup takes a single slow derivation even with many access keys.
// The private installation key produces a different salt per distinct password.
// A database backup alone cannot reproduce these salts.
async function verifier(env,password) {
  const salt=await keyed(env,'lmc/v1/salt/'+password)
  if (!release.hosted) return hex(await env.derive(password,salt))
  const key=await crypto.subtle.importKey('raw',utf8.encode(password),'PBKDF2',false,['deriveBits'])
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations:100000,hash:'SHA-256'},key,256))
}
function same(a,b) {
  if (a.length!==b.length) return false
  let diff=0
  for(let i=0;i<a.length;i++) diff |= a[i]^b[i]
  return diff===0
}
function allowedSetup(request,env) {
  if (release.hosted) return request.headers.get('oai-authenticated-user-id')?'private':null
  if (env.local) return 'private'
  return env.LMC_SETUP?.trim().length>=16?'code':null
}
async function readBody(request) {
  if(!request.body || Number(request.headers.get('content-length'))>8192) return null
  const reader=request.body.getReader(), bytes=new Uint8Array(8192)
  let used=0
  while(true) {
    const {done,value}=await reader.read()
    if(done) break
    if(value.length+used>bytes.length){await reader.cancel();return null}
    bytes.set(value,used)
    used+=value.length
  }
  try {
    const obj=JSON.parse(new TextDecoder().decode(bytes.subarray(0,used)))
    return obj && typeof obj==='object' && !Array.isArray(obj)?obj:null
  } catch { return null }
}
async function asset(env,path) {
  if(!release.hosted && !Object.hasOwn(release.assets,path)) return env.getAsset(path)
  const str=atob(release.assets[path]), bytes=new Uint8Array(str.length)
  for(let i=0;i<str.length;i++) bytes[i]=str.charCodeAt(i)
  return bytes
}
async function route(request,env) {
  const url=new URL(request.url), path=url.pathname, get=request.method==='GET'
  const html='text/html; charset=utf-8', now=Date.now()
  if(!get && request.method!=='POST') return missing()
  if(get && path==='/health') return response('ok','text/plain')
  if(get && path==='/') return response(release.pages['index.html'],html)
  const pub={'Cache-Control':'public, max-age=86400, immutable'}
  if(get && path==='/app.js') return response(release.pages['app.js'],'text/javascript; charset=utf-8',200,pub)
  if(get && path==='/style.css') return response(release.pages['style.css'],'text/css; charset=utf-8',200,pub)
  if(get && path==='/pad.svg') return response(release.pages['pad.svg'],'image/svg+xml',200,pub)
  if(get && ['/valley.webp','/valley-small.webp'].includes(path)) return response(await asset(env,path),'image/webp',200,pub)
  if(!path.startsWith('/api/') && path!=='/stage' && !Object.hasOwn(release.covers,path)) return missing()
  if(!env.DB || !env.LMC_KEY || env.LMC_KEY.length<32) return fail(503,'Access has not been configured on the server.')
  const db=env.DB
  const sql=(query,...params)=>params.length?db.prepare(query).bind(...params):db.prepare(query)
  const ownerExists=async()=>Boolean(await sql("SELECT 1 FROM access_keys WHERE id='owner'").first())
  let body
  if(!get) {
    if(request.headers.get('origin')!==url.origin || request.headers.get('x-lmc')!=='1' ||
      request.headers.get('content-type')?.split(';')[0].trim()!=='application/json') return fail(403,'Request blocked.')
    body=await readBody(request)
    if (!body) return fail(400,'Invalid request.')
  }
  const token=(request.headers.get('cookie')||'').split(/;\s*/).find(s=>s.startsWith(cookieName(env)+'='))?.split('=')[1]
  const handle=token && /^[0-9a-f]{64}$/.test(token)?await digest(token):''
  if(!get && path==='/api/logout') {
    if(handle) await sql('DELETE FROM sessions WHERE token=?',handle).run()
    return json({ok:true},200,cookie(env,''))
  }
  if(!get && (path==='/api/login' || path==='/api/setup')) {
    const ip=env.ip||request.headers.get('cf-connecting-ip')||request.headers.get('oai-authenticated-user-id')||'unknown'
    const bucket=hex(await keyed(env,'throttle/'+ip))
    const throttle=await sql('INSERT INTO attempts (bucket,hits,expires) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET hits=CASE WHEN expires<=? THEN 1 ELSE hits+1 END,expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END RETURNING hits, expires',bucket,now+300000,now,now).first()
    if(throttle.hits>10) return json({error:'Too many attempts. Try again in a few minutes.'},429,{'Retry-After':String(Math.ceil((throttle.expires-now)/1000))})
    const setup=path==='/api/setup'
    if(setup) {
      const mode=allowedSetup(request,env)
      if(!mode || await ownerExists()) return fail(403,'Setup is unavailable. Reload the page.')
      if(mode==='code' && (typeof body.code!=='string' || !same(await keyed(env,'setup/'+body.code),await keyed(env,'setup/'+env.LMC_SETUP)))) return fail(403,'Incorrect setup code.')
    }
    if(!valid(body.password)) return fail(setup?400:401,setup?'Use 12 to 128 characters.':'Incorrect password. Try again.')
    const tag=await verifier(env,body.password)
    if(setup) {
      const result=await sql("INSERT OR IGNORE INTO access_keys(id,label,verifier,created) VALUES('owner','Owner',?,?)",tag,now).run()
      if(!result.meta.changes) return fail(409,'Setup is complete. Reload and sign in.')
    }
    const pass=await sql('SELECT id, revision FROM access_keys WHERE active=1 AND verifier=?',tag).first()
    if(!pass) return fail(401,'Incorrect password. Try again.')
    const ticket=random()
    await db.batch([
      sql('DELETE FROM sessions WHERE expires<=? OR token=?',now,handle),
      sql('DELETE FROM attempts WHERE expires<=? OR bucket=?',now,bucket),
      sql('INSERT INTO sessions(token,key_id,revision,expires) VALUES(?,?,?,?)',await digest(ticket),pass.id,pass.revision,now+life)
    ])
    return json({ok:true},200,cookie(env,ticket))
  }
  const user=handle && await sql('SELECT a.id, s.expires FROM sessions s JOIN access_keys a ON s.key_id=a.id AND s.revision=a.revision WHERE s.token=? AND s.expires>? AND a.active=1',handle,now).first()
  if(get && path==='/api/state') {
    if(!user) return json({signedIn:false,setup: (await ownerExists())?false:(allowedSetup(request,env)||'blocked')})
    return json({signedIn:true,owner:user.id==='owner',games:release.games})
  }
  if(!user) return fail(401,'Please sign in again.')
  if(get && path==='/api/session') return json({ok:true})
  if(get && Object.hasOwn(release.covers,path)) {
    const tag='"'+path.split('/').pop()+'"'
    const headers={'Cache-Control':'private, no-cache, must-revalidate',ETag:tag}
    if(request.headers.get('if-none-match')===tag) return response(null,'image/webp',304,headers)
    return response(await asset(env,path),'image/webp',200,headers)
  }
  if(get && path==='/stage' && request.headers.get('sec-fetch-dest')==='iframe') return response(release.pages['stage.html'],html,200,{},true)
  if(!get && path==='/api/play') {
    const game=release.games.find(g=>g.id===body.id)
    if(!game) return missing()
    return response(await asset(env,'/payload/'+game.id+'.bin'),'application/octet-stream')
  }
  if(user.id!=='owner') return fail(403,'Owner access required.')
  if(get && path==='/api/keys') {
    const {results}=await sql("SELECT id,label,active FROM access_keys ORDER BY (id='owner') DESC, created").all()
    return json({keys:results})
  }
  if(!get && path==='/api/keys') {
    const {action,id,password,label}=body
    const target=typeof id==='string' && id.length<=64 && await sql('SELECT id,revision FROM access_keys WHERE id=?',id).first()
    if(action!=='add' && !target) return missing()
    if(action==='add' || action==='change') {
      if(!valid(password)) return fail(400,'Use a password of 12 to 128 characters.')
      if(action==='add' && (typeof label!=='string' || !label.trim() || label.trim().length>40)) return fail(400,'Choose a name of up to 40 characters.')
      if(action==='change' && id==='owner') {
        if(!valid(body.current) || !await sql("SELECT 1 FROM access_keys WHERE id='owner' AND verifier=?",await verifier(env,body.current)).first()) return fail(400,'Check your current password.')
      }
      const tag=await verifier(env,password)
      if(await sql('SELECT 1 FROM access_keys WHERE verifier=?',tag).first()) return fail(409,'Choose a different password.')
      if(action==='add'){
        const result=await sql('INSERT OR IGNORE INTO access_keys(id,label,verifier,created) VALUES(?,?,?,?)',random(),label.trim(),tag,now).run()
        if(!result.meta.changes) return fail(409,'That password or name is already in use.')
        return json({ok:true})
      }
      await db.batch([sql('UPDATE access_keys SET verifier=?,revision=revision+1 WHERE id=?',tag,id),sql('DELETE FROM sessions WHERE key_id=?',id)])
      return id==='owner'?json({signOut:true},200,cookie(env,'')):json({ok:true})
    }
    if(id==='owner' || !['enable','disable','remove'].includes(action)) return fail(400,'This action is unavailable.')
    await db.batch([action==='remove'?sql('DELETE FROM access_keys WHERE id=?',id):sql('UPDATE access_keys SET active=?,revision=revision+1 WHERE id=?',action==='enable'?1:0,id),sql('DELETE FROM sessions WHERE key_id=?',id)])
    return json({ok:true})
  }
  return missing()
}
export default {
  async fetch(request,env) {
    try {return await route(request,env)}
    catch {return fail(503,'The arcade is temporarily unavailable. Please try again.')}
  }
}
