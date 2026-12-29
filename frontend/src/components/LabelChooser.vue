<script setup lang="ts">
import { computed, ref } from 'vue'
import Icon from './Icon.vue'
import OptionPicker, { type PickerOption } from './OptionPicker.vue'
import {
  COLORS,
  GROUP_NAMES,
  POCKET,
  labelDefById,
  labelGroupDetail,
  labelGroupInfos,
  type LabelGroup,
} from '../model.ts'
import { faceClass, faceText, memberLabels, state } from '../store.ts'

interface ChoiceItem {
  id: number
  name: string
  member?: boolean
  who?: string
  color: string
}

interface ChoiceGroup {
  key: string
  title: string
  items: ChoiceItem[]
}

const props = defineProps<{
  selected: number[]
  mode: 'filter' | 'tags'
  shared: boolean
}>()

const emit = defineEmits<{
  (event: 'toggle', id: number): void
  (event: 'create', name: string, groupId: string): void
}>()

const query = ref('')
const createGroup = ref('custom')
const raw = computed(() => query.value.trim().replace(/^#/, '').trim())
const lower = computed(() => raw.value.toLowerCase())
const labelGroups: LabelGroup[] = ['project', 'priority', 'importance', 'urgency', 'work']

const groups = computed<ChoiceGroup[]>(() => {
  const data = state.data
  if (!data) return []
  const result: ChoiceGroup[] = []
  const matches = (name: string) => name.toLowerCase().includes(lower.value)

  if (props.mode === 'filter' && props.shared) {
    for (const key of ['owner', 'agent'] as const) {
      const items = memberLabels()
        .filter(
          (person) =>
            person.group === key &&
            matches(person.name) &&
            !person.app &&
            (person.who === '' || person.assignable !== false) &&
            !(key === 'agent' && person.who === ''),
        )
        .map((person) => ({
          id: person.id,
          name: person.name,
          member: true,
          who: person.who,
          color: COLORS[person.c][0],
        }))
      if (items.length) result.push({ key, title: GROUP_NAMES[key], items })
    }
  }

  for (const group of labelGroups) {
    const defs = data.labels.filter((label) => label.group === group && matches(label.name))
    const items: ChoiceItem[] = defs.map((label) => ({
      id: label.id,
      name: label.name,
      color: label.color || COLORS[label.c][0],
    }))
    if (
      group === 'project' &&
      matches(POCKET.name) &&
      data.labels.some((label) => label.group === 'project')
    ) {
      items.push({ id: POCKET.id, name: POCKET.name, color: COLORS[POCKET.c][0] })
    }
    if (items.length) result.push({ key: group, title: GROUP_NAMES[group], items })
  }

  const custom = data.labels.filter((label) => label.group === 'custom' && matches(label.name))
  const categories = data.categories ?? []
  for (const category of categories) {
    const items: ChoiceItem[] = custom
      .filter((label) => label.categoryId === category.remoteId)
      .map((label) => ({
        id: label.id,
        name: label.name,
        color: label.color || COLORS[label.c][0],
      }))
    if (items.length) {
      result.push({
        key: `category:${category.remoteId}`,
        title: category.name,
        items,
      })
    }
  }
  const known = new Set(categories.map((category) => category.remoteId))
  const uncategorized = custom
    .filter((label) => !label.categoryId || !known.has(label.categoryId))
    .map((label) => ({
      id: label.id,
      name: label.name,
      color: label.color || COLORS[label.c][0],
    }))
  if (uncategorized.length) {
    result.push({
      key: 'custom',
      title: GROUP_NAMES.custom,
      items: uncategorized,
    })
  }
  return result
})

const groupInfos = computed(() => (state.data ? labelGroupInfos(state.data) : []))
const createGroups = computed(() => {
  const all = groupInfos.value.filter((group) => group.creatable)
  return [...all.filter((group) => group.builtin), ...all.filter((group) => !group.builtin)]
})
const builtinCreateGroups = computed(() => createGroups.value.filter((group) => group.builtin))
const customCreateGroups = computed(() => createGroups.value.filter((group) => !group.builtin))
const fixedGroups = computed(() => groupInfos.value.filter((group) => !group.creatable))
const createGroupOptions = computed<PickerOption[]>(() => [
  ...builtinCreateGroups.value.map((group) => ({
    value: group.id,
    label: group.name,
    detail: labelGroupDetail(group),
    section: '内置标签组',
  })),
  ...customCreateGroups.value.map((group) => ({
    value: group.id,
    label: group.name,
    detail: labelGroupDetail(group),
    section: '自定义标签组',
  })),
  ...fixedGroups.value.map((group) => ({
    value: group.id,
    label: group.name,
    detail: labelGroupDetail(group),
    disabled: true,
    section: '固定标签组（不能新增）',
  })),
])
const createKind = computed(() => (createGroup.value === 'project' ? '项目' : '标签'))

const allGroups = computed(() => groups.value.flatMap((group) => group.items))
const firstMatch = computed(() => allGroups.value[0])

const canCreate = computed(() => {
  if (props.mode !== 'tags' || !raw.value) return false
  const data = state.data
  if (!data) return false
  return ![...data.labels.map((label) => label.name), POCKET.name].some(
    (name) => name.toLowerCase() === lower.value,
  )
})

const hasProject = computed(() => {
  const data = state.data
  if (!data) return false
  return props.selected.some((id) => labelDefById(data.labels, id)?.group === 'project')
})

function isOn(id: number): boolean {
  if (props.mode === 'tags' && id === POCKET.id) return !hasProject.value
  if (props.mode === 'tags' && state.data) {
    const labels = state.data.labels
    if (labelDefById(labels, id)?.priority === 0) {
      return !props.selected.some((item) => labelDefById(labels, item)?.group === 'priority')
    }
  }
  return props.selected.includes(id)
}

function onToggle(id: number): void {
  emit('toggle', id)
}

function create(groupId: string): void {
  if (!raw.value) return
  emit('create', raw.value, groupId)
  query.value = ''
}

function onEnter(): void {
  if (!raw.value) return
  if (firstMatch.value) {
    emit('toggle', firstMatch.value.id)
    return
  }
  if (canCreate.value) create(createGroup.value)
}
</script>

<template>
  <div class="label-chooser">
    <div class="findlabel">
      <Icon name="search" :n="16" />
      <input
        v-model="query"
        type="search"
        autocomplete="off"
        maxlength="36"
        :aria-label="mode === 'filter' ? '搜索标签' : '搜索或创建标签'"
        :placeholder="mode === 'filter' ? '搜索标签' : '搜索或创建标签'"
        @keydown.enter.prevent="onEnter"
      />
    </div>
    <div class="picklist">
      <template
        v-if="mode === 'tags' && !raw && !state.data?.labels.some((def) => def.group === 'project')"
      >
        <div class="groupname">项目</div>
        <p class="muted">当前团队暂无可选项目，可先在 Linear 中创建。</p>
      </template>
      <template v-for="group in groups" :key="group.key">
        <div class="groupname">{{ group.title }}</div>
        <div class="pickgroup">
          <button
            v-for="item in group.items"
            :key="item.id"
            type="button"
            :data-label-id="item.id"
            :aria-pressed="isOn(item.id)"
            @click="onToggle(item.id)"
          >
            <span v-if="item.member" class="face" :class="faceClass(item.who)" aria-hidden="true">{{
              faceText(item.who)
            }}</span>
            <i v-else class="dot" :style="{ '--c': item.color }"></i>
            <span>{{ item.name }}</span>
            <Icon v-if="isOn(item.id)" name="check" :n="14" />
          </button>
        </div>
      </template>
      <template v-if="canCreate">
        <div class="groupname">新建并选中</div>
        <div class="pickgroup newlabel-group">
          <OptionPicker v-model="createGroup" :options="createGroupOptions" label="新标签组" />
          <button type="button" @click="create(createGroup)">
            <Icon name="plus" :n="14" /><span>{{ createKind }}「{{ raw }}」</span>
          </button>
        </div>
      </template>
      <div v-if="!groups.length && !canCreate" class="empty">
        <Icon name="inbox" :n="30" />没有匹配的标签
      </div>
    </div>
  </div>
</template>
