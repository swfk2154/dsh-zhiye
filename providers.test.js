import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {once} from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {enabled,semanticHits,warm,close} from './lib/semantic.js'

import {modelStatus,startModelAction as act} from './lib/model-panel.js'

async function idle(){
  const deadline=Date.now()+5000
  while(modelStatus().busy){
    assert.ok(Date.now()<deadline)
    await new Promise(resolve=>setTimeout(resolve,10))
  }
}

test('panel probes fixed text before switching; environment wins over persisted backend',async t=>{
  let calls=0
  const dir=await fixture(t,async(req,res)=>{
    let data=''
    for await(const c of req)data+=c
    assert.deepEqual(JSON.parse(data).input,['知页模型测试'])
    res.end(JSON.stringify({embeddings:[[calls++,0]]}))
  })
  assert.equal(modelStatus().backend,'onnx')
  assert.deepEqual(await fs.readdir(dir),[])
  act('off')
  assert.equal(typeof act('ollama'),'string')
  assert.match(act('install'),/进行中/)
  await idle()
  assert.equal(modelStatus().backend,'off')
  act('ollama')
  assert.equal(enabled(),false)
  await idle()
  assert.equal(enabled(),true)
  assert.equal(modelStatus().ready,true)
  act('onnx')
  await idle()
  assert.equal(modelStatus().backend,'ollama')
  env.ZHIYE_EMBED_OFF='1'
  assert.equal(modelStatus().locked,true)
  assert.match(act('off'),/锁定/)
  assert.equal(enabled(),false)
  delete env.ZHIYE_EMBED_OFF
  assert.equal(enabled(),true)
  assert.deepEqual(await fs.readdir(dir),['provider.json'])
})

test('panel timeout releases mutex without saving test settings',async t=>{
  const dir=await fixture(t,()=>{})
  env.ZHIYE_EMBED_PROVIDER='ollama'
  env.ZHIYE_EMBED_TIMEOUT='1000'
  act('test')
  await idle()
  assert.match(modelStatus().message,/超时/)
  assert.deepEqual(await fs.readdir(dir),[])
})

const rows=[{id:'a',state:'active',text:'apple'}]
const env=process.env
async function fixture(t,handler){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zhiye-test-'))
  const old={...env}
  const keys=['ZHIYE_EMBED','ZHIYE_EMBED_PROVIDER','ZHIYE_EMBED_HOME','ZHIYE_EMBED_OFF','ZHIYE_OLLAMA_URL','ZHIYE_OLLAMA_MODEL','ZHIYE_EMBED_TIMEOUT']
  for(const k of keys)delete env[k]
  env.ZHIYE_EMBED_HOME=dir
  const server=http.createServer(handler)
  t.after(async()=>{
    await close()
    server.close()
    for(const k of keys)if(old[k]===undefined)delete env[k];else env[k]=old[k]
    await fs.rm(dir,{recursive:true,force:true})
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  env.ZHIYE_OLLAMA_URL=`http://127.0.0.1:${server.address().port}`
  return dir
}

test('default requires local files; off overrides Ollama; only loopback origins',async t=>{
  await fixture(t)
  assert.equal(enabled(),false)
  env.ZHIYE_EMBED_PROVIDER='ollama'
  assert.equal(enabled(),true)
  env.ZHIYE_EMBED_OFF='1'
  assert.equal(enabled(),false)
  delete env.ZHIYE_EMBED_OFF
  for(const url of ['http://example.org','http://127.0.0.1@evil.test','http://localhost:80/a','http://0.0.0.0','http://localhost.evil.test']){
    env.ZHIYE_OLLAMA_URL=url
    assert.equal(enabled(),false)
  }
  env.ZHIYE_EMBED_PROVIDER='off'
  assert.deepEqual(await semanticHits(rows,'fruit'),[])
})

test('cache tracks model and actual dimension across calls and reopen',async t=>{
  let docs=0,dim=2
  const dir=await fixture(t,async(req,res)=>{
    assert.equal(req.url,'/api/embed')
    assert.equal(req.method,'POST')
    let data=''
    for await(const c of req)data+=c
    const {model,input}=JSON.parse(data)
    if(input.includes('apple'))docs++
    res.end(JSON.stringify({model,embeddings:input.map(()=>Array(dim).fill(1))}))
  })
  env.ZHIYE_EMBED_PROVIDER='ollama'
  assert.equal(await warm(rows),1)
  await close()
  const hit=async()=>assert.equal((await semanticHits(rows,'fruit'))[0]?.score,1)
  await hit()
  assert.equal(docs,1)
  env.ZHIYE_OLLAMA_MODEL='another'
  await hit()
  dim=3
  await hit()
  await close()
  assert.equal(docs,3)
  assert.equal((await fs.readdir(path.join(dir,'cache'))).length,3)
})

test('redirect, invalid vectors and stalled server yield empty semantic channel',async t=>{
  let calls=0
  await fixture(t,(req,res)=>{
    calls++
    if(calls===1)res.writeHead(307,{Location:'/redirect'}).end()
    if(calls===2)res.end('{"embeddings":[[0,0]]}')
  })
  env.ZHIYE_EMBED_PROVIDER='ollama'
  env.ZHIYE_EMBED_TIMEOUT='1000'
  for(let i=1;i<=3;i++){
    assert.deepEqual(await semanticHits(rows,'fruit'),[])
    assert.equal(calls,i)
    await close()
  }
})
