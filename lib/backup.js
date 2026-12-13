import fs from 'node:fs'
import {dirname,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {guard,hash,home,validName,validate,withLock,readDB,commit} from './disk.js'

export function backup(file,root=home()){
  guard(dirname(resolve(file))!==resolve(root),'备份请放在库目录外。')
  const files=withLock(root,()=>{
    const names=fs.readdirSync(root).filter(validName).sort()
    guard(names.length,'没有可备份的分区。')
    return names.map(name=>({name,data:readDB(root,name)}))
  })
  const payload={format:'zhiye-backup-v1',at:new Date().toISOString(),files}
  const archive={payload,sha256:hash(JSON.stringify(payload))}
  fs.writeFileSync(file,JSON.stringify(archive),{flag:'wx',mode:0o600,flush:true})
  return verify(file).length
}
export function verify(file){
  const {payload,sha256}=JSON.parse(fs.readFileSync(file,'utf8'))
  guard(payload?.format==='zhiye-backup-v1'&&hash(JSON.stringify(payload))===sha256,'校验失败。')
  guard(Array.isArray(payload.files)&&payload.files.length>0,'空备份。')
  const seen=new Set()
  for(const {name,data} of payload.files){
    guard(typeof name==='string'&&validName(name)&&!seen.has(name),'分区名异常。')
    seen.add(name)
    validate(data,name==='shared.json')
  }
  return payload.files
}
export function restore(file,target){
  const partitions=verify(file)
  const message='请指定不存在的新目录。'
  guard(typeof target==='string'&&target,message)
  const dest=resolve(target)
  const check=()=>guard(!fs.lstatSync(dest,{throwIfNoEntry:false}),message)
  check()
  const stage=fs.mkdtempSync(dest+'.restore-')
  try{
    for(const {name,data} of partitions){
      commit(stage,name,data)
      guard(JSON.stringify(readDB(stage,name))===JSON.stringify(data),'恢复后校验失败。')
    }
    check()
    fs.renameSync(stage,dest)
    return partitions.length
  }catch(e){
    fs.rmSync(stage,{recursive:true,force:true})
    throw e
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [action,file,target]=process.argv.slice(2)
  try {
    guard(file&&['backup','verify','restore'].includes(action),'用法：node lib/backup.js backup|verify|restore 文件 [恢复到的新目录]')
    const count=action==='backup'?backup(file):action==='verify'?verify(file).length:restore(file,target)
    console.log(action+' 完成，已校验 '+count+' 个分区。')
  } catch(e){console.error(e.message);process.exitCode=1}
}
