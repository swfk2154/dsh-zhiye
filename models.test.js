import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'

function fixture(t){
  const tmp=fs.mkdtempSync(join(tmpdir(),'zhiye-test-'))
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}))
  const root=join(tmp,'home'),bundle=join(tmp,'export'),cli=join(tmp,'models.mjs')
  fs.copyFileSync(new URL('./lib/models.js',import.meta.url),cli)
  const spec=JSON.parse(fs.readFileSync(new URL('./lib/bge.json',import.meta.url)))
  fs.mkdirSync(join(root,'model'),{recursive:true})
  for(const [name,entry] of Object.entries(spec.files)){
    fs.writeFileSync(join(root,'model',name),name)
    entry.sha256=createHash('sha256').update(name).digest('hex')
  }
  fs.writeFileSync(join(tmp,'bge.json'),JSON.stringify(spec))
  fs.writeFileSync(join(tmp,'python3'),`#!/bin/sh
set -eu
case "$*" in
  *' venv '*) mkdir -p "$4/bin"; cp "$0" "$4/bin/python" ;;
  *' download '*) while [ "$1" != -d ]; do shift; done; mkdir "$2"; echo wheel > "$2/a.whl" ;;
  *' install --no-index --no-deps '*) test "$PIP_CONFIG_FILE" = /dev/null && test -z "\${PIP_FIND_LINKS-}" ;;
  *' check') exit 0 ;;
  *--check) test "$ZHIYE_EMBED_HOME" != "$FAIL_HOME"; echo '{"dim":512,"count":3}' ;;
  *) exit 2 ;;
esac`,{mode:0o755})
  const env={...process.env,PATH:tmp+':'+process.env.PATH,ZHIYE_EMBED_HOME:root,FAIL_HOME:'',PIP_FIND_LINKS:'https://invalid.invalid'}
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{env,encoding:'utf8'})
  const ok=(...args)=>{const r=run(...args);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout)}
  return {root,bundle,env,run,ok}
}
test('bundle and local-only install into clean home, then reuse',t=>{
  const {root,bundle,ok,run}=fixture(t)
  assert.equal(ok('status').python,false)
  ok('bundle',bundle)
  fs.rmSync(root,{recursive:true})
  assert.notEqual(run('install','--offline').status,0)
  ok('install','--offline',bundle)
  assert.equal(ok('verify').dim,512)
  assert.equal(ok('install').result,'reused')
})
test('corrupt bundle fails before modifying existing paths',t=>{
  const {root,bundle,ok,run}=fixture(t)
  ok('bundle',bundle)
  fs.writeFileSync(join(bundle,'wheels/a.whl'),'bad')
  assert.match(run('install','--offline',bundle).stderr,/wheel SHA256/)
  fs.writeFileSync(join(bundle,'model/tokenizer.json'),'bad')
  assert.match(run('install','--offline',bundle).stderr,/tokenizer.json/)
  assert.deepEqual(fs.readdirSync(root),['model'])
})
test('failed live inference restores previous model and venv',t=>{
  const {root,bundle,env,ok,run}=fixture(t)
  ok('bundle',bundle)
  const file=join(root,'model/model.onnx')
  fs.writeFileSync(file,'old')
  fs.mkdirSync(join(root,'venv'))
  fs.writeFileSync(join(root,'venv/marker'),'old')
  env.FAIL_HOME=root
  assert.notEqual(run('install','--offline',bundle).status,0)
  assert.equal(fs.readFileSync(file,'utf8'),'old')
  assert.equal(fs.readFileSync(join(root,'venv/marker'),'utf8'),'old')
  assert.deepEqual(fs.readdirSync(root).sort(),['model','venv'])
})
