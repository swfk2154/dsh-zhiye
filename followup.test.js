import {test} from 'node:test'
import assert from 'node:assert/strict'
import {autoQuery} from './lib/followup.js'

const user = text => ({role:'user', text})
const topic = '检查数据库连接池配置'
const query = (text, ...history) => autoQuery(text, 'a', id => ({id, turns:[...history, user(text)]}))

test('连续追问取最近实质话题，跳过助手、注入和寒暄', () => {
  for (const text of ['继续','来吧！','再来','验证','请再验证一下']) {
    assert.equal(query(text, user(topic), {role:'assistant',text:'换题'}, user('【知页 · 内部记忆索引】'), user('你好'), user('继续')), topic)
  }
})

test('独立进度追问和完成反馈沿用最近话题，无话题时放弃', () => {
  for (const text of ['可以了','咋样了','好了吗','重启完了','弄好了','安装完了','已经打开了','进度如何',
    ' 可以了！','咋样了呀？？','好了没？','我已经重启完啦～','装好了。','现在进度怎么样了…']) {
    assert.equal(query(text, user(topic), user('重启完了')), topic, text)
    assert.equal(query(text), '', text)
  }
})

test('明确主题独立检索，停止指令阻断后续追问', () => {
  for (const text of ['数据库好了吗？','插件安装完了','迁移进度如何','可以了，检查日志']) {
    assert.equal(autoQuery(text,'a',assert.fail), text)
  }
  for (const text of ['可以了，停止','好了，别继续','好，现在停止']) {
    assert.equal(autoQuery(text,'a',assert.fail), '')
    assert.equal(query('咋样了', user(topic), user(text)), '')
  }
})

test('无话题、过期、停止及会话不符时放弃', () => {
  assert.equal(query('继续', user('来吧')), '')
  assert.equal(query('继续', user(topic), ...Array(6).fill(user('继续'))), '')
  assert.equal(query('继续', user(topic), user('停止')), '')
  assert.equal(autoQuery('继续','a',()=>({id:'b',turns:[user(topic)]})), '')
  assert.equal(autoQuery('继续','a',()=>null), '')
})

test('换题独立，寒暄和停止不读取历史', () => {
  for (const text of ['谢谢','在吗？','停止','算了','<system-reminder>内容','Current runtime context.']) {
    assert.equal(autoQuery(text,'a',assert.fail), '')
  }
  const next = '验证备份文件'
  assert.equal(autoQuery(next,'a',assert.fail), next)
  assert.equal(query('再来', user(topic), user(next)), next)
})
