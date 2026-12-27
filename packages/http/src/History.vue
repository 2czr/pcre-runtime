<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
const props = defineProps<{ harness: string; control: (x: object) => Promise<any> }>()
const current = shallowRef<any>()
const form = ref<Record<string, number | null | string>>({})
const busy = ref(false),
  message = ref('正在读取策略…'),
  bad = ref(false),
  revision = ref(0)
const project = ref(''),
  task = ref(''),
  login = ref('v2_' + props.harness)
const rows = shallowRef<any[]>([])
let ticket = 0
watch([project, task, login], () => {
  ticket++
  rows.value = []
}, {flush: 'sync'})
onBeforeUnmount(() => { ticket++ })
const fields = [
  ['high', '高水位 · Token', 2, 1000000],
  ['lowPercent', '低水位 · %', 1, 99],
  ['hot', '保留最近条数', 1, 100],
  ['batch', '每批最多条数', 1, 128],
  ['level', '最高压缩级别', 1, 2],
  ['relevance', '当前需求', 0, 100],
  ['importance', '重要性', 0, 100],
  ['dependency', '因果依赖', 0, 100],
  ['frequency', '回读频率', 0, 100],
  ['recency', '近期权重', 0, 100],
  ['redundancy', '重复扣分', 0, 100],
] as const
const high = computed(() =>
  Math.min(current.value.cap, Number(form.value.high || current.value.threshold)),
)
async function run(work: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  bad.value = false
  try {
    await work()
  } catch (e) {
    bad.value = true
    message.value = String(e)
  } finally {
    busy.value = false
  }
}
function update(change: Record<string, unknown> = {}) {
  if (current.value && !confirm('确认对 ' + props.harness + ' 修改历史策略？')) return
  return run(async () => {
    const data = await props.control({
      op: 'historyPolicy',
      harness: props.harness,
      expected: current.value?.revision,
      ...change,
    })
    form.value = { ...data.settings }
    current.value = data
    revision.value = Math.max(0, data.revision - 1)
    message.value = '已读取历史策略 · 版本 ' + data.revision
  })
}
function loadTrace() {
  const currentTicket = ++ticket
  rows.value = []
  return run(async () => {
    const query = {
      op: 'trace',
      harness: props.harness,
      project: project.value,
      login: login.value,
      task: task.value,
    }
    let after = 0,
      more = true
    const events = []
    for (let page = 0; page < 10 && more; page++) {
      const result = await props.control({ ...query, after })
      if (currentTicket !== ticket) return
      events.push(...result.rows)
      more = result.rows.length === 200
      if (more) after = Number(result.rows.at(-1).n)
    }
    rows.value = events.reverse()
    message.value = '已读取 ' + events.length + ' 个任务事件' + (more ? '，已达本次查询上限' : '')
  })
}
onMounted(() => update())
</script>
<template>
  <div role="status" id="policy-status" :class="{ bad }">{{ message }}</div>
  <form
    v-if="current"
    class="box"
    @submit.prevent="update({ settings: { ...form, high: form.high || null } })"
  >
    <h2>累计历史预算与权重</h2>
    <p>
      高水位留空时跟随分区阈值。达到 <b>{{ high }}</b> Token 时开始处理，降至
      <b>{{ Math.floor((high * Number(form.lowPercent)) / 100) }}</b> Token 或仅剩受保护内容时停止。
    </p>
    <div class="row">
      <label v-for="[key, title, min, max] in fields" :key="key"
        >{{ title }}
        <input
          type="number"
          :id="'policy-' + key"
          v-model.number="form[key]"
          :required="key !== 'high'"
          :min="min"
          :max="max"
          :placeholder="String(current.threshold)"
        />
      </label>
    </div>
    <p>
      <small
        >一级引用重复内容，二级为可识别的寒暄建立索引。授权、关键事实、未完成任务及未识别文本始终保留。</small
      >
    </p>
    <div class="row">
      <button type="submit" class="primary" :disabled="busy">保存历史策略</button>
      <label
        >历史版本<select v-model="revision">
          <option v-for="v in current.versions.slice(1)" :key="v.revision" :value="v.revision">
            {{ v.revision }}
          </option>
        </select></label
      >
      <button
        type="button"
        :disabled="busy || !current.revision"
        @click="update({ rollback: revision })"
      >
        回滚历史策略
      </button>
    </div>
  </form>
  <section class="box">
    <h2>任务回放</h2>
    <form class="row" @submit.prevent="loadTrace">
      <label>项目<input required v-model.trim="project" /></label>
      <label>登录名<input required v-model.trim="login" /></label>
      <label>任务 ID<input required v-model.trim="task" /></label>
      <button :disabled="busy">查任务轨迹</button>
    </form>
    <p v-if="rows.length">计划差值按本地估算，每次计划单独展示。实际发送量以宿主请求及供应商用量为准。</p>
    <details v-for="row in rows" :key="row.n">
      <summary>
        {{ row.at }} · {{ row.stage }} {{ row.status }}
        <span v-if="row.stage === 'historyPlan'">
          · {{ row.raw }} → {{ row.active }} Token · 计划差值 {{ row.saved }} · 回读
          {{ row.recalled }} · {{ row.windowPressure ? '窗口不足' : row.overBudget ? '分区超额' : row.pending ? '待下一批' : '预算内' }}</span
        >
        <span v-else-if="row.stage === 'restoreWindow'"> · 第 {{ row.generation }} 版 · 已核验 {{ row.records?.length }} 条 · {{ row.used }} Token</span>
        <span v-else-if="row.historyReceipt"> · 已核验第 {{ row.historyReceipt.generation }} 版</span>
      </summary>
      <p v-if="row.stage === 'historyPlan'">策略 {{ row.rule }} · 水位 {{ row.low }} / {{ row.high }} · 冷层原文 {{ row.cold }} Token · 本批变更 {{ row.changed }} 条 · {{ row.prefixChanged ? '前缀有变化' : '前缀未变' }}</p>
      <pre>{{ JSON.stringify(row, null, 2) }}</pre>
    </details>
  </section>
</template>
