import fs from "node:fs";
import {execFileSync as run} from "node:child_process";
const read = path=>fs.readFileSync(path,'utf8');
const exe = '.tools/esbuild/esbuild.exe';
if (!fs.existsSync(exe)) {
  for(const [dir,url,files] of [
    ['three','three/-/three-0.180.0',['build/three.module.js','build/three.core.js','LICENSE']],
    ['font800','@fontsource/barlow-condensed/-/barlow-condensed-5.2.5',['files/barlow-condensed-latin-800-normal.woff2','LICENSE']],
    ['esbuild','@esbuild/win32-x64/-/win32-x64-0.25.10',['esbuild.exe']]
  ]) {
    const root='.tools/'+dir;
    fs.mkdirSync(root,{recursive:true});
    run('curl.exe',['-fsSL','https://registry.npmjs.org/'+url+'.tgz','-o',root+'/package.tgz']);
    run('tar',['-xzf',root+'/package.tgz','--strip-components','1','-C',root,...files.map(x=>'package/'+x)]);
  }
}
if (!fs.existsSync('.tools/rapier/rapier.mjs')||!fs.existsSync('.tools/rapier/LICENSE')){
  const root='.tools/rapier';
  fs.mkdirSync(root,{recursive:true});
  run('curl.exe',['-fsSL','https://registry.npmjs.org/@dimforge/rapier3d-compat/-/rapier3d-compat-0.19.3.tgz','-o',root+'/pkg.tgz']);
  run('tar',['-xzf',root+'/pkg.tgz','--strip-components','1','-C',root,'package/rapier.mjs']);
  run('curl.exe',['-fsSL','https://www.apache.org/licenses/LICENSE-2.0.txt','-o',root+'/LICENSE']);
}
// Only the build uses a package manager. Both the network libraries and
// the room simulation travel inside the standalone HTML.
const online='.tools/online',modules=online+'/node_modules';
fs.mkdirSync(online,{recursive:true});
const packages={'nostr-tools':'2.17.0',trystero:'0.27.0',mqtt:'5.18.1'};
if(Object.entries(packages).some(([name,v])=>!fs.existsSync(modules+'/'+name+'/package.json')||
  JSON.parse(read(modules+'/'+name+'/package.json')).version!==v)){
  fs.writeFileSync(online+'/package.json',JSON.stringify({private:true,dependencies:packages}));
  run('pnpm',['install','--ignore-scripts'],{cwd:online,shell:process.platform==='win32',stdio:'inherit'});
}
process.env.NODE_PATH=fs.realpathSync(modules);
const browserArgs=['--bundle','--minify','--legal-comments=none','--target=es2022'];
run(exe,['src/main.js',...browserArgs,'--metafile=.tools/web-bundle.json','--outfile=.tools/game.js']);
const credits=new Set([read(modules+'/mqtt/LICENSE.md')]);
for(const path of Object.keys(JSON.parse(read('.tools/web-bundle.json')).inputs)){
  const pkg=path.match(/^.*\/node_modules\/(?:@[^/]+\/)?[^/]+\//)?.[0];
  if(pkg&&fs.existsSync(pkg+'LICENSE'))credits.add(read(pkg+'LICENSE'));
}
const font=fs.readFileSync('.tools/font800/files/barlow-condensed-latin-800-normal.woff2').toString('base64');
const licenses=read('.tools/three/LICENSE')+'\nBarlow Condensed\n'+read('.tools/font800/LICENSE')+'\nRapier 3D 0.19.3, Dimforge contributors\n'+read('.tools/rapier/LICENSE');

// Build the same city with the headless renderer in the embedded room worker.
const simulation='.tools/room';
fs.mkdirSync(simulation,{recursive:true});
for(const file of fs.readdirSync('src').filter(n=>n.endsWith('.js'))){
  const source=read('src/'+(file==='render.js'?'headless.js':file)).replaceAll("../.tools/rapier/","../rapier/");
  fs.writeFileSync(simulation+'/'+file,source);
}
run(exe,[simulation+'/room.js',...browserArgs,'--outfile=.tools/city-worker.js']);
const inline=path=>read(path).replace(/<\/script/gi,'<\\/script');
fs.writeFileSync('index.html',read('src/shell.html')
  .replace('FONT_DATA',font).replace('LICENSES',()=>[licenses,...credits].join('\n').replaceAll('-->','-- >'))
  .replace('CITY_WORKER',()=>inline('.tools/city-worker.js')).replace('GAME_CODE',()=>inline('.tools/game.js')));


