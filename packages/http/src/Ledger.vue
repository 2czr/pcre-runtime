<script setup lang="ts">
import {computed,ref,watch} from 'vue'
const props=defineProps<{title:string;rows:Record<string,unknown>[]}>()
const columns=computed(()=>Object.keys(props.rows[0]??{}))
const start=ref(0)
const pageSize=100
watch(()=>props.rows,()=>{if(start.value>=props.rows.length)start.value=0})
</script>
<template>
 <section class="box">
  <h2>{{title}}　·　{{rows.length}}</h2>
  <small v-if="!rows.length">暂无记录</small>
  <template v-else>
   <div class="row" v-if="rows.length>pageSize">
    <button :disabled="start===0" @click="start-=pageSize">上一页</button>
    {{start+1}} – {{Math.min(start+pageSize,rows.length)}}
    <button :disabled="start+pageSize>=rows.length" @click="start+=pageSize">下一页</button>
   </div>
   <div class="scroll">
    <table :aria-label="title">
     <thead><tr><th v-for="k in columns" :key="k" scope="col">{{k}}</th></tr></thead>
     <tbody><tr v-for="(row,i) in rows.slice(start,start+pageSize)" :key="start+i">
      <td v-for="k in columns" :key="k">{{typeof row[k]==='object'?JSON.stringify(row[k]):row[k]}}</td>
     </tr></tbody>
    </table>
   </div>
  </template>
 </section>
</template>
