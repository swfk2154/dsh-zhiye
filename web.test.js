import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

// Exercise the registered components without a browser, network or disk store.
function client(reply){
  const slots={},calls=[],storage=new Map(),hooks=new Map()
  let state,index,effects=[]
  const react={
    createElement:(type,props,...children)=>({type,props:{...props,children}}),
    useState(initial){
      const cells=state,i=index++
      if(!(i in cells))cells[i]=typeof initial==='function'?initial():initial
      return [cells[i],v=>{cells[i]=typeof v==='function'?v(cells[i]):v}]
    },
    useRef:current=>react.useState({current})[0],
    useEffect(fn,deps){
      const cells=state,i=index++,old=cells[i]
      if(!old||deps.some((v,j)=>v!==old.deps[j]))effects.push(()=>{old?.cleanup?.();cells[i]={deps,cleanup:fn()}})
    }
  }
  const window={sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    __ModuleLoader__:{load:({factory})=>factory(name=>name==='react'?react:{}).apply({effect:f=>f(),slots:{inject:(_,f)=>f(),register:({name},render)=>{slots[name]=render}}})}}
  runInNewContext(readFileSync(new URL('./lib/client.js',import.meta.url),'utf8'),{
    window,document:{getElementById:()=>({scrollTo(){}})},setTimeout:fn=>fn(),clearTimeout(){},
    fetch:async(_,options)=>{
      const body=JSON.parse(options.body),token=options.headers['X-Zhiye-Token']
      calls.push({body,token})
      const result=reply(body,token)
      return {ok:!!result,status:result?200:403,json:async()=>result||{error:'token required'}}
    }
  })
  function render(component){
    if(!hooks.has(component.type))hooks.set(component.type,[])
    state=hooks.get(component.type);index=0
    return component.type(component.props)
  }
  async function flush(){
    for(const run of effects.splice(0))run()
    await new Promise(resolve=>setImmediate(resolve))
  }
  // conversation.view now renders the section navigation (Root) around the
  // memory panel, so the tests below unwrap the panel element instead of
  // assuming the registered tab render is the panel DOM itself.
  const shell=render(slots['conversation.view']({sessionId:'s'}))
  const library=nodes(shell).find(n=>typeof n.type==='function'&&n.type.name==='MemoryPanel')||shell
  const section=slots['settings.section']
  return {render,flush,calls,storage,settings:section?section().props.children[0]:null,library}
}
function nodes(root){return root?.props?[root,...root.props.children.flat(Infinity).flatMap(nodes)]:[]}
const button=(tree,text)=>nodes(tree).find(n=>n.type==='button'&&n.props.children.includes(text))

test('settings 403 accepts a session token, retries projects and renders multiple workspaces',async t=>{
  const {render,flush,calls,storage,settings}=client((_,token)=>token==='sample'?{projects:[{cwd:'/a'},{cwd:'/b'}]}:null)
  if(!settings){t.skip('Web 设置项已关闭');return}
  render(settings);await flush()
  const prompt=nodes(render(settings)).find(n=>n.type.name==='TokenPrompt')
  nodes(render(prompt)).find(n=>n.props.type==='password').props.onChange({target:{value:' sample '}})
  button(render(prompt),'保存令牌').props.onClick()
  render(settings);await flush()
  assert.equal(storage.get('dsh-zhiye.token'),'sample')
  assert.deepEqual(calls.map(c=>[c.body.action,c.token]),[['projects',undefined],['projects','sample']])
  assert.equal(nodes(render(settings)).filter(n=>n.props.className==='box bar').length,2)
})

test('settings submit only the changed switch and respect the returned values',async t=>{
  const {render,flush,calls,library,settings}=client(({action})=>action==='list'?{capture:false,autoRecall:true,autoAccept:false}:{capture:true,autoRecall:false,autoAccept:false})
  if(!settings){t.skip('Web 设置项已关闭');return}
  render(library);await flush()
  const switches=()=>nodes(render(library)).filter(n=>n.props.type==='checkbox')
  await switches()[0].props.onChange({target:{checked:true}})
  assert.deepEqual(calls.at(-1).body,{action:'settings',sessionId:'s',capture:true})
  assert.deepEqual(switches().map(n=>n.props.checked),[true,false,false])
})

test('expired entries allow edits and unpinning but not approval, replacement or pinning',async()=>{
  const rows=[{state:'pending'},{state:'pending',conflict:'old'},{state:'active'},{state:'active',pin:true}].map((r,i)=>({...r,expired:true,id:String(i)}))
  const {render,flush,library}=client(()=>({rows}))
  render(library);await flush()
  const tree=render(library)
  for(const label of ['确认入库','确认替换并归档旧条目','置顶','标记已验证'])assert.equal(button(tree,label),undefined)
  assert.ok(button(tree,'编辑'));assert.ok(button(tree,'取消置顶'))
})

test('related navigation and saving use exact IDs, resetting incompatible filters',async()=>{
  const rows=[{id:'a',track:'user',state:'active',text:'example',related:[{id:'b',text:'x'.repeat(200)}]}]
  const {render,flush,calls,library}=client(({action})=>action==='list'?{rows}:{row:{id:'a',track:'user'}})
  render(library);await flush()
  const tree=render(library)
  nodes(tree).find(n=>n.props.type==='search').props.onChange({target:{value:'old'}})
  nodes(tree).find(n=>n.props.key==='b').props.onClick()
  render(library);await flush()
  const expected={action:'list',sessionId:'s',query:'',state:'all',page:0,track:'all',issue:'all',since:'',until:'',memoryId:'b'}
  assert.deepEqual(calls.at(-1).body,expected)
  button(render(library),'编辑').props.onClick()
  button(render(library),'保存并重新审核').props.onClick();await flush()
  render(library);await flush()
  assert.deepEqual(calls.at(-1).body,{...expected,state:'pending',track:'user',memoryId:'a'})
  button(render(library),'清除定位').props.onClick()
  render(library);await flush()
  assert.equal(calls.at(-1).body.memoryId,undefined)
})
