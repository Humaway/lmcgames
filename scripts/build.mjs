import { readFile, writeFile, mkdir, copyFile, rm } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { buildCatalog } from './catalog.mjs'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))

const hosted = process.argv.includes('--site')
const { games, files } = await buildCatalog('games')
const content = async file => readFile(file,'utf8')
const assets = {}, covers = {}, pages = {}
const hash = data => createHash('sha256').update(data).digest('hex').slice(0,14)
await rm('dist', { recursive:true, force:true })
await mkdir('dist/server', { recursive:true })
for (const name of ['valley.webp','valley-small.webp']) {
  const buf = await readFile('assets/'+name)
  assets['/'+name] = buf.toString('base64')
}
for (const file of ['style.css','app.js','pad.svg','stage.html','index.html']) {
  pages[file] = await content('web/'+file)
}
for (const [url, raw] of files) {
  const isCover = url.startsWith('/covers/')
  const buf = isCover ? raw : gzipSync(raw, {level:9})
  if (isCover) covers[url] = true
  if (hosted) assets[url] = buf.toString('base64')
  else {
    await mkdir('dist/private/'+url.split('/')[1],{recursive:true})
    await writeFile('dist/private'+url,buf)
  }
}
const version=hash(JSON.stringify(pages)+hash(assets['/valley.webp']))
pages['index.html']=pages['index.html'].replaceAll('!VERSION!',version)
pages['style.css']=pages['style.css'].replaceAll('../assets/','/').replaceAll('?v=4','?v='+version)
const config={hosted,assets,covers,games,pages,version}
const source=await content('worker/index.js')
await writeFile('dist/server/index.js','const release = '+JSON.stringify(config)+';\n'+source)
if(hosted){
  await mkdir('dist/.openai',{recursive:true})
  await copyFile('.openai/hosting.json','dist/.openai/hosting.json')
}
const small = games.map(g=>files.get(g.cover).length)
console.log('Built '+games.length+' games. 480px covers (KiB):',small.map(n=>Math.ceil(n/1024)).join(', '))
