<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { state } from '../store.ts'
import { projectBinding, type ProjectBinding } from '../linear-api.ts'
const projects = computed(
  () => state.data?.labels.filter((p) => p.group === 'project' && p.remoteId) ?? [],
)
const id = ref('')
const form = ref<ProjectBinding>()
const message = ref('')
const busy = ref(false)
async function load(save = false) {
  const key = id.value
  if (!save) form.value = undefined
  message.value = ''
  if (!key) return
  busy.value = true
  try {
    const result = await projectBinding(key, save ? form.value : undefined)
    if (key === id.value) {
      form.value = result
      message.value = save ? '已保存' : ''
    }
  } catch {
    message.value = save
      ? '保存失败，请检查地址、目录和分支'
      : '无法读取，请确认编排服务已接入且账号有权访问'
  } finally {
    busy.value = false
  }
}
watch(id, () => load())
</script>
<template>
  <details class="binding">
    <summary>项目设置 · /go 工作目录</summary>
    <select v-model="id" aria-label="选择绑定项目" :disabled="busy">
      <option value="">选择项目</option>
      <option v-for="p in projects" :key="p.id" :value="p.remoteId">{{ p.name }}</option>
    </select>
    <form v-if="form" @submit.prevent="load(true)">
      <select v-model="form.kind" aria-label="目录类型" :disabled="busy">
        <option value="none">未绑定 · 每单独立临时目录</option>
        <option value="github">GitHub 仓库</option>
        <option value="local">本机路径 · 自动识别 Git</option>
        <option v-if="form.kind === 'git'" value="git">本机 Git 仓库</option>
        <option v-if="form.kind === 'directory'" value="directory">普通目录 · 多单共享</option>
      </select>
      <template v-if="form.kind !== 'none'">
        <input
          v-model.trim="form.source"
          required
          :disabled="busy"
          aria-label="仓库或目录"
          :placeholder="form.kind === 'github' ? 'https://github.com/组织/仓库' : '本机绝对路径'"
        />
        <input
          v-model.trim="form.branch"
          :disabled="busy"
          aria-label="基准分支"
          placeholder="Git 基准分支"
        />
        <p class="hint">Git 每单独立，普通目录由多单直接共用。变更后下次执行需确认。</p>
      </template>
      <button class="manage green" :disabled="busy">保存绑定</button>
    </form>
    <p role="status">{{ message }}</p>
  </details>
</template>
<style scoped>
.binding {
  margin: 16px 0;
  font-size: 14px;
}
.binding input,
.binding select {
  width: 100%;
  box-sizing: border-box;
  min-height: 44px;
  margin-top: 8px;
  padding: 8px;
  border: 1px solid #9996;
  border-radius: 10px;
  background: transparent;
  color: inherit;
  font-size: 16px;
}
</style>
