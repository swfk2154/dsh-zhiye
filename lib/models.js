#!/usr/bin/env node
import fs from 'node:fs'
import {join,resolve,basename,dirname} from 'node:path'
import {homedir} from 'node:os'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {pipeline} from 'node:stream/promises'

const json=file=>JSON.parse(fs.readFileSync(file,'utf8'))
const spec=json(new URL('./bge.json',import.meta.url))
const embed=fileURLToPath(new URL('./embed.py',import.meta.url))
const root=resolve(process.env.ZHIYE_EMBED_HOME?.trim()||join(homedir(),'.local/share/zhiye-embed'))
const python=dir=>join(dir,'venv/bin/python')
const model=(dir,name)=>join(dir,'model',name)
const entries=Object.entries(spec.files)
const remove=dir=>fs.rmSync(dir,{recursive:true,force:true})

function digest(file){
  const hash=createHash('sha256'),buf=Buffer.alloc(256*1024),fd=fs.openSync(file,'r')
  try{
    let n
    while((n=fs.readSync(fd,buf))>0) hash.update(buf.subarray(0,n))
    return hash.digest('hex')
  }finally{fs.closeSync(fd)}
}
function valid(file,sha){return fs.existsSync(file)&&digest(file)===sha}
function verifyFiles(dir){
  for(const [name,{sha256}] of entries){
    if(!valid(model(dir,name),sha256)) throw Error(`${name} missing or SHA256 mismatch`)
  }
}
function check(dir,py=python(dir)){
  const env={...process.env,ZHIYE_EMBED_HOME:dir,ZHIYE_EMBED_MODEL:model(dir,'model.onnx'),
    ZHIYE_EMBED_TOKENIZER:model(dir,'tokenizer.json')}
  const result=JSON.parse(execFileSync(py,['-IB',embed,'--check'],{env,timeout:60000,stdio:'pipe'}))
  if(result.dim!==512||result.count!==3) throw Error('BGE inference check failed')
  return result.dim
}
function pip(py,args,offline=false){
  const env={...process.env}
  // Ignore pip.conf, URL requirements and cache when consuming a wheelhouse.
  for(const key of Object.keys(env)) if(/^PIP_/i.test(key)&&(offline||!/^PIP_(EXTRA_INDEX_URL|INDEX_URL|CERT|TRUSTED_HOST)$/.test(key))) delete env[key]
  env.PIP_CONFIG_FILE='/dev/null'
  execFileSync(py,['-IB','-m','pip','--disable-pip-version-check','--no-input','--no-cache-dir',...args],{env,stdio:'inherit'})
}
function wheels(dir){
  const folder=join(dir,'wheels'),names=fs.readdirSync(folder).sort()
  if(!names.length) throw Error('empty wheelhouse')
  return Object.fromEntries(names.map(name=>{
    const file=join(folder,name)
    if(!/^[\w.+-]+\.whl$/.test(name)||!fs.lstatSync(file).isFile()) throw Error('invalid wheel')
    return [name,digest(file)]
  }))
}
function bundle(dir){
  verifyFiles(root)
  fs.mkdirSync(dir,{recursive:true})
  if(fs.readdirSync(dir).length) throw Error('bundle requires an empty directory')
  const tmp=fs.mkdtempSync(join(dirname(dir),'.bundle-'))
  try{
    fs.mkdirSync(join(tmp,'model'))
    for(const [name] of entries) fs.copyFileSync(model(root,name),model(tmp,name))
    verifyFiles(tmp)
    pip(fs.existsSync(python(root))?python(root):'python3',['download','--only-binary=:all:','-d',join(tmp,'wheels'),...spec.requirements])
    fs.writeFileSync(join(tmp,'bundle.json'),JSON.stringify({revision:spec.revision,wheels:wheels(tmp)},null,2))
    fs.renameSync(tmp,dir)
  }finally{remove(tmp)}
}
async function prepare(dir,offline){
  fs.mkdirSync(join(dir,'model'))
  for(const [name,{sha256,path}] of entries){
    const src=model(offline||root,name),dest=model(dir,name)
    if(offline||valid(src,sha256)) fs.copyFileSync(src,dest)
    else {
      const base=(process.env.HF_ENDPOINT||'https://huggingface.co').replace(/\/+$/,'')
      const url=new URL(`${base}/${spec.repo}/resolve/${spec.revision}/${path}`)
      if(url.protocol!=='https:') throw Error('HF_ENDPOINT requires HTTPS')
      const res=await fetch(url,{signal:AbortSignal.timeout(300000)})
      if(!res.ok||!res.url.startsWith('https:')) throw Error(`${name} HTTP ${res.status}`)
      await pipeline(res.body,fs.createWriteStream(dest))
    }
    if(!valid(dest,sha256)) throw Error(`${name} SHA256 mismatch`)
  }
}

// Swap only managed entries; retain backups until the live paths pass inference.
function publish(stage,names){
  const undo=[]
  try{
    for(const name of names){
      const dest=join(root,name),old=join(stage,'old-'+name)
      if(fs.lstatSync(dest,{throwIfNoEntry:false})){
        fs.renameSync(dest,old)
        undo.push(()=>fs.renameSync(old,dest))
      }
      fs.renameSync(join(stage,name),dest)
      undo.push(()=>fs.renameSync(dest,join(stage,name)))
    }
    check(root)
  }catch(err){
    for(const rollback of undo.reverse()) rollback()
    throw err
  }
}
async function install(offline){
  let good=true
  if(offline){
    verifyFiles(offline)
    const manifest=json(join(offline,'bundle.json'))
    if(manifest.revision!==spec.revision||JSON.stringify(manifest.wheels)!==JSON.stringify(wheels(offline))) throw Error('bundle revision or wheel SHA256 mismatch')
  }
  try{verifyFiles(root)}catch{good=false}
  if(good){try{check(root);return 'reused'}catch{ /* rebuild venv */ }}
  fs.mkdirSync(root,{recursive:true})
  const stage=fs.mkdtempSync(join(root,'.install-'))
  let runtime,done=false
  try{
    if(!good) await prepare(stage,offline)
    const source=good?root:stage,names=good?[]:['model']
    try{check(source,python(root))}catch{
      // Keep the real venv path stable: pip console scripts have absolute shebangs.
      runtime=fs.mkdtempSync(join(root,'.runtime-'))
      execFileSync('python3',['-IB','-m','venv',runtime],{stdio:'inherit'})
      const py=join(runtime,'bin/python')
      if(offline){
        const files=Object.keys(wheels(offline)).map(name=>join(offline,'wheels',name))
        pip(py,['install','--no-index','--no-deps',...files],true)
        pip(py,['check'],true)
      }else pip(py,['install','--only-binary=:all:',...spec.requirements])
      check(source,py)
      fs.symlinkSync(basename(runtime),join(stage,'venv'))
      names.push('venv')
    }
    publish(stage,names)
    done=true
    return 'installed'
  }finally{
    if(!done&&runtime) remove(runtime)
    if(!fs.readdirSync(stage).some(n=>n.startsWith('old-'))) remove(stage)
    else if(done) remove(stage)
  }
}
async function main(args){
  const [cmd,arg,dir]=args
  const info={home:root,repo:spec.repo,revision:spec.revision}
  if(cmd==='status'&&args.length===1){
    return {...info,python:fs.existsSync(python(root)),...Object.fromEntries(entries.map(([name,{sha256}])=>[name,valid(model(root,name),sha256)]))}
  }
  if(cmd==='verify'&&args.length===1){verifyFiles(root);return {...info,dim:check(root)}}
  if(cmd==='bundle'&&args.length===2&&arg&&!arg.startsWith('-')){bundle(resolve(arg));return {...info,bundle:resolve(arg)}}
  if(cmd==='install'&&(args.length===1||(args.length===3&&arg==='--offline'&&dir&&!dir.startsWith('-')))) return {...info,result:await install(dir&&resolve(dir))}
  throw Error('node lib/models.js status | verify | install [--offline DIR] | bundle DIR')
}
main(process.argv.slice(2)).then(result=>console.log(JSON.stringify(result))).catch(err=>{
  console.error(err.message,err.cause?.message||'');process.exitCode=1
})
