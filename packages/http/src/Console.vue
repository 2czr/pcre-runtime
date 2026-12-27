<script setup lang="ts">
import { computed, ref, shallowRef, watch, onUnmounted } from 'vue'
import Ledger from './Ledger.vue'
import History from './History.vue'
type Row = Record<string, any>
const tabs = [
  '宿主与概览',
  '分区与预算',
  '知识库',
  '权限',
  '知识与版本',
  '检索与装配',
  '监控',
  '审计',
  '历史策略',
]
const section = ref(0),
  host = ref('dsh'),
  secret = ref(''),
  key = ref('')
const data = shallowRef<Row>(),
  metrics = shallowRef<Row>(),
  log = shallowRef<Row>()
const notice = ref('填写本机密钥后连接。业务操作使用独立授权。'),
  bad = ref(false),
  busy = ref(false)
const output = ref(''),
  form = ref<Row>({}),
  partition = ref(''),
  library = ref('')
const policyFields = {
  cap: '上限',
  floor_tokens: '保底',
  threshold: '压缩阈值',
  priority: '优先级',
  revision: '回退到修订',
}
const selected = computed(() => data.value?.partitions.find((p: Row) => p.name === partition.value))
const harness = computed(() => host.value.trim())
const cards = computed(() =>
  data.value && metrics.value
    ? [
        [
          '启用分区',
          data.value.partitions.filter((p: Row) => p.enabled).length +
            ' / ' +
            data.value.partitions.length,
        ],
        ['知识库', data.value.libraries.length],
        ['记录', data.value.knowledge.length],
        ['请求', metrics.value.requests],
        ['P95 · ms', metrics.value.samples ? metrics.value.p95.toFixed(1) : '暂无'],
      ]
    : [],
)
const tables = computed<Array<[string, Row[]]>>(() => {
  const d = data.value
  if (!d) return []
  switch (section.value) {
    case 0:
      return [
        [
          '分区',
          d.partitions.map((p: Row) => ({
            名称: p.name,
            启用: p.enabled,
            上限: p.cap,
            保底: p.floor_tokens,
            压缩阈值: p.threshold,
            优先级: p.priority,
            修订: p.revision,
          })),
        ],
        ['近期访问', d.audit.slice(0, 8)],
      ]
    case 1:
      return [
        ['当前分区', d.partitions],
        ['策略版本', d.versions],
      ]
    case 2:
      return [['知识库及索引', d.libraries]]
    case 3:
      return [['生效授权', d.grants]]
    case 4:
      return [['知识版本与来源', d.knowledge]]
    case 6:
      return [
        [
          '进程指标',
          Object.entries(metrics.value ?? {}).map(([k, v]) => ({ 指标: k, 当前值: v ?? '未标注' })),
        ],
      ]
    case 7:
      return [
        ['管理变更', [...log.value!.changes].reverse()],
        ['业务访问', d.audit],
        ['历史授权回放，仅供复核', log.value!.historicalGrants],
      ]
    default:
      return []
  }
})
let generation = 0
let connection = new AbortController()
let refreshing = false
function resetForm() {
  const p = selected.value
  form.value = {
    project: 'local',
    topic: '',
    login: 'v2_' + harness.value,
    role: 'reader',
    actions: 'read,retrieve,inject',
    record: '',
    origin: 'console',
    text: '',
    query: '',
    budget: 1024,
    newHost: '',
    name: p?.name ?? '',
    parent: p?.parent_name ?? '',
    enabled: p?.enabled === false ? '0' : '1',
    cap: p?.cap ?? 8192,
    floor_tokens: p?.floor_tokens ?? 0,
    threshold: p?.threshold ?? 2048,
    priority: p?.priority ?? 50,
    revision: p?.revision ?? 1,
  }
}
watch(section, () => {
  output.value = ''
  resetForm()
})
watch(partition, () => {
  if (section.value === 1) resetForm()
})
function clear() {
  generation++
  connection.abort()
  connection = new AbortController()
  busy.value = false
  data.value = log.value = metrics.value = undefined
  output.value = library.value = partition.value = ''
  resetForm()
  bad.value = false
  notice.value = '已断开'
}
function disconnect() {
  secret.value = key.value = ''
  clear()
}
async function request(path: string, x?: Row) {
  const ticket = generation
  const auth = (path === '/v2/execute' ? key.value : secret.value).trim()
  if (!auth) throw Error('请填写对应密钥')
  const r = await fetch(path, {
    method: x ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + auth, 'content-type': 'application/json' },
    body: JSON.stringify(x),
    redirect: 'error',
    signal: AbortSignal.any([connection.signal, AbortSignal.timeout(30000)]),
  })
  const result = await r.json()
  if (ticket !== generation) throw Error('连接已变更')
  if (!r.ok) throw Error(r.status + ' · ' + result.error)
  return result
}
const control = (x: Row) => request('/v2/control', x)
async function load() {
  const id = harness.value
  const [d, m, h] = await Promise.all([
    control({ op: 'inventory', harness: id }),
    request('/metrics'),
    control({ op: 'history', harness: id }),
  ])
  data.value = d
  metrics.value = m
  log.value = h
  if (!d.partitions.some((p: Row) => p.name === partition.value))
    partition.value = d.partitions[0]?.name ?? ''
  if (!d.libraries.some((b: Row) => b.l === library.value)) library.value = d.libraries[0]?.l ?? ''
  resetForm()
}
async function run(work: () => Promise<void>) {
  if (busy.value) return
  const ticket = generation
  output.value = ''
  notice.value = '正在请求本地服务…'
  bad.value = false
  busy.value = true
  try {
    await work()
    if (ticket === generation) notice.value = '已更新　' + new Date().toLocaleTimeString()
  } catch (error) {
    if (ticket === generation) {
      bad.value = true
      notice.value = String(error)
    }
  } finally {
    if (ticket === generation) busy.value = false
  }
}
function command(op: string) {
  const f = form.value
  const base = { harness: harness.value, name: f.name, expected: selected.value?.revision ?? 0 }
  const lib = { library: library.value }
  const acl = { ...lib, login: f.login }
  const query = { project: f.project, query: f.query }
  const actions: Row = {
    harness: { harness: f.newHost },
    partition: {
      ...base,
      parent: f.parent || null,
      enabled: f.enabled === '1',
      floor: f.floor_tokens,
      threshold: f.threshold,
      priority: f.priority,
      cap: f.cap,
    },
    rollback: { ...base, revision: f.revision },
    create: {
      project: f.project,
      topic: f.topic,
      harness: harness.value,
      partition: partition.value,
    },
    move: { name: partition.value, libraries: [library.value], harness: harness.value },
    rebuild: lib,
    grant: { ...acl, role: f.role, actions: f.actions.split(',').map((a: string) => a.trim()) },
    revoke: acl,
    save: {
      ...lib,
      body: f.text,
      source: f.origin,
      event: crypto.randomUUID(),
      parent: f.record || undefined,
    },
    read: { record: f.record, task: f.task || undefined },
    delete: { ...lib, record: f.record },
    restore: { ...lib, record: f.record },
    restoreWindow: {
      ...lib,
      project: data.value?.libraries.find((b: Row) => b.l === library.value)?.project,
      task: f.task, budget: f.budget, records: f.record ? [f.record] : undefined,
    },
    search: query,
    context: { ...query, current: f.query, window: f.budget },
  }
  const x = { op, ...actions[op] }
  const business = ['save', 'read', 'delete', 'restore', 'search', 'context', 'restoreWindow'].includes(op)
  if (
    ['grant', 'revoke', 'delete', 'restore', 'partition', 'rollback', 'move'].includes(op) &&
    !confirm('请确认本次变更\n' + JSON.stringify(x, null, 2))
  )
    return
  return run(async () => {
    const result = await request(business ? '/v2/execute' : '/v2/control', x)
    output.value = JSON.stringify(result, null, 2)
    if (op === 'harness') host.value = x.harness
    if (!business || ['save', 'restore', 'delete'].includes(op)) {
      if (result.l) library.value = result.l
      if (op === 'partition') partition.value = x.name
      await load()
    }
  })
}
const tick = window.setInterval(async () => {
  if (!data.value || section.value !== 6 || document.hidden || busy.value || refreshing) return
  refreshing = true
  const ticket = generation
  try {
    const snapshot = await request('/metrics')
    if (ticket === generation && section.value === 6 && !busy.value) metrics.value = snapshot
  } catch {
    if (ticket === generation) {
      notice.value = '监控刷新失败，显示上次采样'
      bad.value = true
    }
  } finally {
    refreshing = false
  }
}, 5000)
onUnmounted(() => {
  connection.abort()
  window.clearInterval(tick)
})
resetForm()
</script>
<template>
  <header>
    <div><i></i><strong>PCRE</strong>　上下文管理</div>
    <small>LOCAL　/　V2.0</small>
  </header>
  <nav aria-label="管理页面">
    <button
      v-for="(title, i) in tabs"
      :key="title"
      :class="{ active: section === i }"
      :disabled="busy" :aria-current="section === i ? 'page' : undefined" @click="section = i"
    >
      {{ title }}
    </button>
  </nav>
  <main>
    <div class="row box">
      <label
        >宿主 Harness<input id="host" v-model="host" @input="clear" autocomplete="off"
      /></label>
      <label
        >管理密钥<input
          id="control"
          type="password"
          v-model="secret"
          @input="clear"
          autocomplete="off"
      /></label>
      <label
        >业务密钥<input id="key" type="password" v-model="key" @input="clear" autocomplete="off"
      /></label>
      <button id="load" class="primary" :disabled="busy" @click="run(load)">连接并刷新</button
      ><button id="clear" @click="disconnect">断开</button>
    </div>
    <div role="status" id="notice" :class="{ bad }">{{ notice }}</div>
    <div id="cards" class="row">
      <div class="stat" v-for="[label, value] in cards" :key="label">
        {{ label }}<b>{{ value }}</b>
      </div>
    </div>
    <h1>{{ tabs[section] }}</h1>
    <div id="forms" class="row box" v-if="section === 0 || (data && section <= 5)">
      <template v-if="section === 0"
        ><label>新宿主名称<input id="newHost" v-model.trim="form.newHost" /></label
        ><button @click="command('harness')">创建宿主</button></template
      >
      <label v-if="section === 1 || section === 2"
        >{{ section === 1 ? '选择分区' : '目标分区' }}
        <select id="part" v-model="partition">
          <option v-for="p in data!.partitions" :key="p.name">{{ p.name }}</option>
          <option v-if="section === 1" value="">新建…</option>
        </select>
      </label>
      <template v-if="section === 1">
        <label>名称<input id="name" v-model.trim="form.name" :disabled="!!partition" /></label>
        <label
          >上级分区<select id="parent" v-model="form.parent">
            <option value="">无</option>
            <option v-for="p in data!.partitions" :key="p.name">{{ p.name }}</option>
          </select></label
        >
        <label
          >状态<select id="enabled" v-model="form.enabled">
            <option value="1">启用</option>
            <option value="0">停用</option>
          </select></label
        >
        <label v-for="(title, k) in policyFields" :key="k"
          >{{ title }}<input type="number" :id="k" v-model.number="form[k]"
        /></label>
        <button class="primary" @click="command('partition')">保存策略</button
        ><button @click="command('rollback')">回退策略</button>
      </template>
      <label v-if="section === 2 || section === 5"
        >项目<input id="project" v-model.trim="form.project"
      /></label>
      <template v-if="section === 2"
        ><label>主题<input id="topic" v-model.trim="form.topic" /></label
        ><button class="primary" @click="command('create')">建库</button></template
      >
      <label v-if="section >= 2 && section <= 4"
        >知识库<select id="lib" v-model="library">
          <option v-for="b in data!.libraries" :key="b.l" :value="b.l">
            {{ b.project }} / {{ b.topic }} · {{ b.l.slice(-6) }}
          </option>
        </select></label
      >
      <template v-if="section === 2"
        ><button @click="command('move')">迁移到目标分区</button
        ><button @click="command('rebuild')">重建索引</button></template
      >
      <template v-if="section === 3">
        <label>数据库登录<input id="login" v-model.trim="form.login" /></label>
        <label
          >角色<select id="role" v-model="form.role">
            <option value="reader">只读</option>
            <option value="editor">编辑</option>
          </select></label
        >
        <label>动作，用英文逗号分隔<input id="actions" v-model="form.actions" /></label>
        <button class="primary" @click="command('grant')">更新授权</button
        ><button @click="command('revoke')">撤权</button>
      </template>
      <template v-if="section === 4">
        <label>记录或父版本 ID<input id="record" v-model.trim="form.record" /></label>
        <label>归档任务 ID<input id="task" v-model.trim="form.task" /></label>
        <label>回读预算 · Token<input id="restore-budget" type="number" min="1" max="1000000" v-model.number="form.budget" /></label>
        <button :disabled="busy || !form.task || !library" @click="command('restoreWindow')">回读任务原文</button>
        <small>填写记录 ID 只回读该条。留空按顺序回读最近一次历史计划，超过预算则整批拒绝。</small>
        <label>来源<input id="origin" v-model.trim="form.origin" /></label>
        <label>正文<textarea id="text" v-model="form.text"></textarea></label>
        <button class="primary" @click="command('save')">保存新记录或版本</button>
        <button @click="command('read')">按 ID 回读</button
        ><button @click="command('delete')">软删除</button
        ><button @click="command('restore')">恢复</button>
      </template>
      <template v-if="section === 5">
        <label>检索词<input id="query" v-model.trim="form.query" /></label>
        <label>窗口<input id="budget" type="number" v-model.number="form.budget" /></label>
        <button class="primary" @click="command('search')">检索</button
        ><button @click="command('context')">装配预览</button>
      </template>
    </div>
    <pre>{{ output }}</pre>
    <div id="tables">
      <History v-if="data && section === 8" :harness="harness" :control="control" />
      <small v-if="data && section === 6"
        >当前页面可见时每 5 秒刷新，延迟分位数统计最近 {{ metrics?.samples }} 次请求。</small
      >
      <p v-if="section === 6 && metrics?.deliveryErrors" role="alert">告警投递失败 {{ metrics.deliveryErrors }} 次，请核对本机接收端。</p>
      <Ledger v-for="[title, rows] in tables" :key="title" :title="title" :rows="rows" />
    </div>
    <footer>仅连接本机服务 · 密钥只保留在当前页面 · 监控计数从服务启动开始</footer>
  </main>
</template>
