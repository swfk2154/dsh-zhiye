import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {withLock,commit,readDB,validate,Notice} from './lib/disk.js'
import {backup,restore} from './lib/backup.js'

function fixture(t){
  const root=fs.mkdtempSync(join(tmpdir(),'zhiye-disk-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return root
}
const name='a'.repeat(64)+'.json'
const db=settings=>({version:2,settings,rows:[]})

test('settings accept only known boolean fields and preserve migration',()=>{
  for(const value of [null,1,'true',[],{capture:1},{autoRecall:null},{rows:true},JSON.parse('{"__proto__":true}')]){
    assert.throws(()=>validate(db(value),false),Notice)
  }
  assert.deepEqual(validate({version:1,rows:[]},false),db({}))
  validate(db({autoRecall:true,capture:false}),false)
})

test('busy writer fails without sleeping and errors release the lock',t=>{
  const root=fixture(t)
  t.mock.method(Atomics,'wait',()=>assert.fail('blocking wait'))
  assert.throws(()=>withLock(root,()=>{
    assert.throws(()=>withLock(root,()=>assert.fail()),Notice)
    throw Error('callback failed')
  }),/callback failed/)
  assert.equal(withLock(root,()=>42),42)
})

test('recovers crashed writers, legacy owners and old empty directories',t=>{
  const root=fixture(t),lock=join(root,'.writing')
  const child=spawnSync(process.execPath,['--input-type=module','-e',
    "import {withLock} from '"+new URL('./lib/disk.js',import.meta.url).href+"'; withLock(process.argv[1],()=>process.exit(7))",root])
  assert.equal(child.status,7,String(child.stderr))
  assert.equal(withLock(root,()=>1),1)
  fs.mkdirSync(lock)
  fs.writeFileSync(join(lock,'owner'),child.pid+' 1')
  assert.equal(withLock(root,()=>2),2)
  fs.mkdirSync(lock)
  fs.utimesSync(lock,1,1)
  assert.equal(withLock(root,()=>3),3)
})

test('delayed reaper cannot unlink a replacement generation',t=>{
  const root=fixture(t),lock=join(root,'.writing')
  fs.mkdirSync(lock)
  fs.writeFileSync(join(lock,'owner'),'invalid')
  fs.utimesSync(lock,1,1)
  const next='owner-'+process.pid+'-00000000-0000-0000-0000-000000000000'
  const unlink=fs.unlinkSync
  t.mock.method(fs,'unlinkSync',path=>{
    fs.renameSync(lock,join(root,'retired'))
    fs.mkdirSync(lock)
    fs.writeFileSync(join(lock,next),'')
    unlink(path)
  },{times:1})
  assert.throws(()=>withLock(root,()=>assert.fail()),Notice)
  assert.deepEqual(fs.readdirSync(lock),[next])
})

test('equal size and mtime do not hide a replaced partition',t=>{
  const root=fixture(t),path=join(root,name)
  for(const capture of [true,false]){
    fs.writeFileSync(path+'.new',JSON.stringify(db({capture,autoRecall:!capture})))
    fs.utimesSync(path+'.new',100,100)
    fs.renameSync(path+'.new',path)
    const result=readDB(root,name)
    assert.equal(result.settings.capture,capture)
    result.settings.capture=!capture
    assert.equal(readDB(root,name).settings.capture,capture)
  }
})

test('restore publishes both partitions together and rolls back staging errors',t=>{
  const root=fixture(t),source=join(root,'src'),dest=join(root,'out'),file=join(root,'archive')
  fs.mkdirSync(source)
  commit(source,name,db({capture:true}))
  commit(source,'shared.json',db({}))
  assert.equal(backup(file,source),2)
  const rename=fs.renameSync
  const mock=t.mock.method(fs,'renameSync',(from,to)=>{
    assert.equal(fs.existsSync(dest),false)
    if(to.endsWith('shared.json'))throw Error('disk full')
    rename(from,to)
  })
  assert.throws(()=>restore(file,dest),/disk full/)
  assert.deepEqual(fs.readdirSync(root).sort(),['archive','src'])
  mock.mock.restore()
  assert.equal(restore(file,dest),2)
  assert.deepEqual(readDB(dest,name),db({capture:true}))
  assert.throws(()=>restore(file,dest),Notice)
})
