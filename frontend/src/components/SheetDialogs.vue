<script setup lang="ts">
import ProjectSettings from './ProjectSettings.vue'
import ViewDirectory from './ViewDirectory.vue'
import { currentUsername, logout } from '../linear-api.ts'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import OptionPicker, { type PickerOption } from './OptionPicker.vue'
import StatusMark from './StatusMark.vue'
import { issueState } from '../domain.ts'
import {
  labelGroupDetail,
  labelGroupInfos,
  labelGroupModeLabel,
  viewInfo,
  type LabelCategory,
  type LabelDef,
  type LabelGroupInfo,
} from '../model.ts'
import {
  archiveLabel,
  createLabelCategory,
  createSavedView,
  faceClass,
  faceText,
  filterTabName,
  issueProject,
  issueTagList,
  labelColor,
  memberLabels,
  newLabel,
  openDeleteViewConfirm,
  openEditor,
  renameLabelCategory,
  setHomeView,
  setTagLimit,
  shiftView,
  state,
  switchWorkspace,
  tagName,
  updateLabel as updateStoreLabel,
} from '../store.ts'

const dialogEl = ref<HTMLDialogElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const viewNameInput = ref<HTMLInputElement | null>(null)
const labelInput = ref<HTMLInputElement | null>(null)
const viewName = ref('')
const viewError = ref('')
const labelName = ref('')
const labelGroup = ref('custom')
const labelError = ref('')
const searchQuery = ref('')

const managerLabelName = ref('')
const managerLabelGroup = ref('custom')
const managerLabelError = ref('')
const managerError = ref('')
const managerBusy = ref(false)
const managerGroupName = ref('')
const managerGroupType = ref<'singleSelect' | 'multiSelect'>('singleSelect')
const editingLabelId = ref<number | null>(null)
const editLabelName = ref('')
const editLabelGroup = ref('custom')
const editLabelError = ref('')
const archiveConfirmId = ref<number | null>(null)
const editingCategoryId = ref<string | null>(null)
const editCategoryName = ref('')

const data = computed(() => state.data)
const confirmSheet = computed(() => (state.sheet?.type === 'confirm' ? state.sheet : null))
const teamName = computed(() => data.value?.board.team ?? '')
const categories = computed<LabelCategory[]>(() => data.value?.categories ?? [])
const currentTeamId = computed(() => data.value?.board.workspace ?? '')
const labelGroups = computed<LabelGroupInfo[]>(() => (data.value ? labelGroupInfos(data.value) : []))
const creatableGroups = computed(() => {
  const all = labelGroups.value.filter((group) => group.creatable)
  return [...all.filter((group) => group.builtin), ...all.filter((group) => !group.builtin)]
})
const builtinCreateGroups = computed(() => creatableGroups.value.filter((group) => group.builtin))
const customCreateGroups = computed(() => creatableGroups.value.filter((group) => !group.builtin))
const fixedGroups = computed(() => labelGroups.value.filter((group) => !group.creatable))
const addLabelGroupOptions = computed<PickerOption[]>(() => [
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
const groupTypeOptions: PickerOption[] = [
  {
    value: 'singleSelect',
    label: '互斥（单选）',
    detail: '同一个任务只能选一个标签',
  },
  {
    value: 'multiSelect',
    label: '可多选',
    detail: '同一个任务可以同时选多个标签',
  },
]
const groupTypeModel = computed<string>({
  get: () => managerGroupType.value,
  set: (value) => {
    managerGroupType.value = value === 'multiSelect' ? 'multiSelect' : 'singleSelect'
  },
})
const managerLabels = computed<LabelDef[]>(() => {
  const labels = (data.value?.labels ?? []).filter((label) => label.group === 'custom')
  return [...labels].sort((a, b) => {
    const ac = a.categoryId ?? ''
    const bc = b.categoryId ?? ''
    if (ac !== bc) return ac.localeCompare(bc)
    return a.name.localeCompare(b.name, 'zh-CN')
  })
})
const currentWorkspace = computed(() => data.value?.board.workspace ?? '')
const viewerName = computed(() => state.data?.profile.name ?? 'Linear 用户')
const viewerEmail = computed(() => state.linear?.viewer.email ?? '')
const teamMembers = computed(() => {
  return memberLabels()
    .filter((member) => member.who && !member.app)
    .map((member) => ({
      id: member.id,
      who: member.who,
      name: member.name,
      detail:
        member.who === 'me'
          ? '我 · Linear 当前用户'
          : member.group === 'agent'
            ? 'Agent · 可委托'
            : 'Linear 成员',
    }))
})

const searchResults = computed(() => {
  const current = data.value
  if (!current) return []
  const query = searchQuery.value.trim().toLowerCase()
  return current.board.issues.filter((issue) => {
    const haystack = [
      issue.identifier,
      issue.title,
      issue.details,
      ...issueTagList(issue).map((id) => tagName(id)),
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(query)
  })
})

function viewOf(id: number): ReturnType<typeof viewInfo> {
  return state.data ? viewInfo(state.data, id) : { id, name: '', icon: 'inbox', short: '', type: '' }
}

function isSavedView(id: number): boolean {
  return !!state.data?.filters.some((filter) => filter.id === id)
}

function close(): void {
  if (state.sheet?.type === 'labels') {
    if (editingLabelId.value !== null) void saveLabelEdit()
    if (editingCategoryId.value) void saveCategoryEdit()
  }
  state.sheet = null
}

function onDialogClose(): void {
  if (state.sheet?.type === 'labels') {
    if (editingLabelId.value !== null) void saveLabelEdit()
    if (editingCategoryId.value) void saveCategoryEdit()
  }
  if (state.sheet) state.sheet = null
}

function onDialogClick(event: MouseEvent): void {
  const dialog = dialogEl.value
  if (!dialog || event.target !== dialog) return
  const rect = dialog.getBoundingClientRect()
  if (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  ) {
    close()
  }
}

function suggestion(): string {
  if (!state.data) return ''
  const names = state.filter.ids.map((id) => tagName(id))
  return (names.length ? names.join('、') : filterTabName()).slice(0, 24)
}

async function chooseWorkspace(id: string): Promise<void> {
  await switchWorkspace(id)
}

function setHome(event: Event): void {
  setHomeView(Number((event.target as HTMLSelectElement).value))
}

function setLimit(event: Event): void {
  setTagLimit(Number((event.target as HTMLSelectElement).value))
}

function runConfirm(): void {
  const sheet = state.sheet
  if (!sheet || sheet.type !== 'confirm') return
  const run = sheet.run
  state.sheet = null
  run()
}

function submitView(): void {
  const error = createSavedView(viewName.value)
  if (error) {
    viewError.value = error
    return
  }
  state.sheet = null
}

async function submitLabel(): Promise<void> {
  if (!labelName.value.trim()) {
    labelError.value = '请填写标签名称'
    return
  }
  const id = await newLabel(labelName.value, labelGroup.value)
  if (!id) {
    labelError.value = '标签创建失败'
    return
  }
  state.sheet = null
  state.tool = 'tags'
  state.brush = id
  state.pin = null
  state.menu = null
}

function labelGroupSummary(label: LabelDef): string {
  if (!label.categoryId) return '未分类 · 可多选'
  const category = categories.value.find((item) => item.remoteId === label.categoryId)
  return category ? `${category.name} · ${labelGroupModeLabel(category.groupType)}` : '未分类 · 可多选'
}

function categoryScopeName(teamId?: string | null): string {
  return teamId ? teamName.value || '当前团队' : '工作区'
}

function groupSummary(group: LabelGroupInfo): string {
  if (group.kind === 'category') {
    return `${categoryScopeName(group.teamId)} · ${labelGroupModeLabel(group.groupType)}`
  }
  if (group.kind === 'project') {
    return `内置 · ${labelGroupModeLabel(group.groupType)} · 可新建项目`
  }
  if (group.kind === 'custom') {
    return `内置 · ${labelGroupModeLabel(group.groupType)} · 可新增`
  }
  return `固定 · ${labelGroupModeLabel(group.groupType)}`
}

function groupLabelNames(group: LabelGroupInfo): string[] {
  const current = data.value
  if (!current) return []
  if (group.kind === 'owner' || group.kind === 'agent') {
    return memberLabels()
      .filter((member) => member.group === group.kind && !member.app)
      .map((member) => member.name)
  }
  if (group.kind === 'custom') {
    const known = new Set((current.categories ?? []).map((category) => category.remoteId))
    return current.labels
      .filter((label) => label.group === 'custom' && (!label.categoryId || !known.has(label.categoryId)))
      .map((label) => label.name)
  }
  if (group.kind === 'category') {
    return current.labels
      .filter((label) => label.group === 'custom' && label.categoryId === group.id)
      .map((label) => label.name)
  }
  return current.labels.filter((label) => label.group === group.kind).map((label) => label.name)
}

function labelCategoryOptions(label: { teamId?: string | null }): LabelCategory[] {
  return categories.value.filter((category) => (category.teamId ?? null) === (label.teamId ?? null))
}

function otherScopeCategories(label: { teamId?: string | null }): LabelCategory[] {
  return categories.value.filter((category) => (category.teamId ?? null) !== (label.teamId ?? null))
}

function editLabelGroupOptions(label: LabelDef): PickerOption[] {
  const options: PickerOption[] = [
    { value: 'custom', label: '未分类', detail: '可多选', section: '可移动标签组' },
    { value: 'project', label: '项目', detail: '互斥 · 转为 Linear 项目', section: '可移动标签组' },
    ...labelCategoryOptions(label).map((category) => ({
      value: category.remoteId,
      label: category.name,
      detail: `${labelGroupModeLabel(category.groupType)}${category.teamId ? '' : ' · 工作区'}`,
      section: '可移动标签组',
    })),
  ]
  for (const category of otherScopeCategories(label)) {
    options.push({
      value: category.remoteId,
      label: category.name,
      detail: `${labelGroupModeLabel(category.groupType)} · ${categoryScopeName(category.teamId)} · 范围不同`,
      disabled: true,
      section: '其他范围的自定义标签组（不能移动）',
    })
  }
  for (const group of fixedGroups.value) {
    options.push({
      value: group.id,
      label: group.name,
      detail: labelGroupDetail(group),
      disabled: true,
      section: '固定标签组（不能移动）',
    })
  }
  return options
}

function resetLabelManager(): void {
  managerLabelName.value = ''
  managerLabelGroup.value = 'custom'
  managerLabelError.value = ''
  managerError.value = ''
  managerGroupName.value = ''
  managerGroupType.value = 'singleSelect'
  editingLabelId.value = null
  editLabelName.value = ''
  editLabelGroup.value = 'custom'
  editLabelError.value = ''
  archiveConfirmId.value = null
  editingCategoryId.value = null
  editCategoryName.value = ''
}

async function submitManagerLabel(): Promise<void> {
  if (managerBusy.value) return
  if (!managerLabelName.value.trim()) {
    managerLabelError.value = '请填写标签名称'
    return
  }
  managerBusy.value = true
  const id = await newLabel(managerLabelName.value, managerLabelGroup.value)
  managerBusy.value = false
  if (!id) {
    managerLabelError.value = '标签创建失败'
    return
  }
  managerLabelName.value = ''
  managerLabelError.value = ''
}

async function submitManagerCategory(): Promise<void> {
  if (managerBusy.value) return
  if (!managerGroupName.value.trim()) {
    managerError.value = '请填写标签组名称'
    return
  }
  managerBusy.value = true
  const created = await createLabelCategory(
    managerGroupName.value,
    currentTeamId.value,
    managerGroupType.value,
  )
  managerBusy.value = false
  if (!created) {
    managerError.value = '标签组创建失败'
    return
  }
  managerGroupName.value = ''
  managerError.value = ''
}

function startEditLabel(label: LabelDef): void {
  editingLabelId.value = label.id
  editLabelName.value = label.name
  editLabelGroup.value = label.categoryId ?? 'custom'
  editLabelError.value = ''
  archiveConfirmId.value = null
}

function cancelEditLabel(): void {
  editingLabelId.value = null
  editLabelName.value = ''
  editLabelGroup.value = 'custom'
  editLabelError.value = ''
}

let editGroupPointerDown = false
let editGroupPointerTimer: number | undefined

function onEditLabelGroupPointerDown(): void {
  editGroupPointerDown = true
  window.clearTimeout(editGroupPointerTimer)
  editGroupPointerTimer = window.setTimeout(() => {
    editGroupPointerDown = false
  }, 500)
}

function onEditLabelBlur(event: FocusEvent): void {
  const next = event.relatedTarget as HTMLElement | null
  if (editGroupPointerDown || next?.closest('.option-picker')) {
    editGroupPointerDown = false
    window.clearTimeout(editGroupPointerTimer)
    return
  }
  void saveLabelEdit()
}

function changeEditLabelGroup(value: string): void {
  editLabelGroup.value = value
  editLabelError.value = ''
  void saveLabelEdit()
}

function onEditLabelPickerClose(): void {
  void saveLabelEdit()
}

async function saveLabelEdit(): Promise<void> {
  const id = editingLabelId.value
  if (id === null || managerBusy.value) return
  const label = data.value?.labels.find((item) => item.id === id)
  if (!label) {
    cancelEditLabel()
    return
  }
  const trimmed = editLabelName.value.trim()
  if (!trimmed) {
    editLabelError.value = '请填写标签名称'
    return
  }
  const groupId = editLabelGroup.value
  if (trimmed === label.name && groupId === (label.categoryId ?? 'custom')) {
    editLabelError.value = ''
    cancelEditLabel()
    return
  }
  managerBusy.value = true
  const ok = await updateStoreLabel(id, trimmed, groupId)
  managerBusy.value = false
  if (!ok) {
    editLabelError.value = '保存失败'
    return
  }
  editLabelError.value = ''
  if (
    editingLabelId.value === id &&
    editLabelName.value.trim() === trimmed &&
    editLabelGroup.value === groupId
  ) {
    cancelEditLabel()
  }
}

async function runArchiveLabel(id: number): Promise<void> {
  if (managerBusy.value) return
  managerBusy.value = true
  const ok = await archiveLabel(id)
  managerBusy.value = false
  if (ok) {
    archiveConfirmId.value = null
    if (editingLabelId.value === id) cancelEditLabel()
  }
}

function startEditCategory(group: LabelGroupInfo): void {
  if (group.kind !== 'category') return
  editingCategoryId.value = group.id
  editCategoryName.value = group.name
  managerError.value = ''
}

function cancelEditCategory(): void {
  editingCategoryId.value = null
  editCategoryName.value = ''
}

async function saveCategoryEdit(): Promise<void> {
  const id = editingCategoryId.value
  if (!id || managerBusy.value) return
  const category = categories.value.find((item) => item.remoteId === id)
  if (!category) {
    cancelEditCategory()
    return
  }
  const trimmed = editCategoryName.value.trim()
  if (!trimmed) {
    managerError.value = '请填写标签组名称'
    return
  }
  if (trimmed === category.name) {
    managerError.value = ''
    cancelEditCategory()
    return
  }
  managerBusy.value = true
  const ok = await renameLabelCategory(id, trimmed)
  managerBusy.value = false
  if (!ok) {
    managerError.value = '标签组保存失败'
    return
  }
  managerError.value = ''
  if (editingCategoryId.value === id && editCategoryName.value.trim() === trimmed) {
    cancelEditCategory()
  }
}

function selectSearchResult(id: string): void {
  state.sheet = null
  openEditor(id)
}

function focusTrailing(): void {
  nextTick(() => {
    if (state.sheet?.type === 'search') searchInput.value?.focus()
    if (state.sheet?.type === 'viewForm') {
      viewNameInput.value?.focus()
      viewNameInput.value?.select()
    }
    if (state.sheet?.type === 'newLabel') labelInput.value?.focus()
  })
}

watch(
  () => state.sheet?.type,
  (type) => {
    if (type === 'viewForm') {
      viewName.value = suggestion()
      viewError.value = ''
    }
    if (type === 'newLabel') {
      labelName.value = ''
      labelGroup.value = 'custom'
      labelError.value = ''
    }
    if (type === 'labels') resetLabelManager()
    if (type === 'search') {
      const sheet = state.sheet
      searchQuery.value = sheet?.type === 'search' ? (sheet.q ?? '') : ''
    }
    focusTrailing()
  },
  { immediate: true },
)

onMounted(() => {
  dialogEl.value?.showModal()
  focusTrailing()
})
</script>

<template>
  <dialog
    ref="dialogEl"
    class="sheet-dialog"
    aria-label="对话框"
    @close="onDialogClose"
    @click="onDialogClick"
  >
    <div class="modal">
      <template v-if="state.sheet?.type === 'spaces'">
        <div class="between">
          <h2>工作区</h2>
          <button class="ico" type="button" aria-label="关闭" title="关闭" @click="close">
            <Icon name="x" :n="18" />
          </button>
        </div>
        <div class="spaces">
          <button
            v-for="team in state.teams"
            :key="team.id"
            type="button"
            :data-workspace="team.id"
            :aria-pressed="currentWorkspace === team.id"
            @click="chooseWorkspace(team.id)"
          >
            <b><Icon name="list-tree" :n="15" /></b>
            {{ team.name }}
            <small>{{ team.key }}</small>
            <Icon v-if="currentWorkspace === team.id" name="check" :n="18" />
          </button>
          <hr />
          <button type="button" @click="state.sheet = { type: 'team' }">
            <Icon name="list-tree" :n="18" />团队成员<small>{{ teamName }}</small
            ><Icon name="chevron-right" :n="18" />
          </button>
          <button type="button" @click="state.sheet = { type: 'profile' }">
            <span class="face" :class="faceClass('me')" aria-hidden="true">{{ faceText('me') }}</span>
            我的账号<small style="white-space: normal">{{ currentUsername() || viewerName }}</small
            ><Icon name="chevron-right" :n="18" />
          </button>
        </div>
        <p class="muted" style="margin-top: 12px">
          任务与评论读写 Linear 当前工作区；视图、筛选与快捷球位置只缓存在本机浏览器。
        </p>
      </template>

      <template v-else-if="state.sheet?.type === 'team'">
        <div class="between">
          <h2>{{ teamName }}</h2>
          <button class="ico" type="button" aria-label="关闭" title="关闭" @click="close">
            <Icon name="x" :n="18" />
          </button>
        </div>
        <p class="muted">来自 Linear 工作区的可访问成员</p>
        <div class="spaces">
          <div v-for="member in teamMembers" :key="member.id">
            <span class="face" :class="faceClass(member.who)" aria-hidden="true">{{
              faceText(member.who)
            }}</span>
            {{ member.name }}<small>{{ member.detail }}</small>
          </div>
          <button type="button" @click="state.sheet = { type: 'spaces' }">
            <Icon name="chevron-left" :n="18" />工作区
          </button>
        </div>
      </template>

      <template v-else-if="state.sheet?.type === 'profile'">
        <div class="between">
          <h2>我的账号</h2>
          <button class="ico" type="button" aria-label="关闭" title="关闭" @click="close">
            <Icon name="x" :n="18" />
          </button>
        </div>
        <div class="spaces">
          <div v-if="currentUsername()">
            sekai list 用户名<small>{{ currentUsername() }}</small>
          </div>
          <div>
            <span class="face" :class="faceClass('me')" aria-hidden="true">{{ faceText('me') }}</span>
            <span>已绑定 Linear 账号<br />{{ viewerName }}</span>
            <small v-if="viewerEmail">{{ viewerEmail }}</small>
          </div>
        </div>
        <p class="muted">
          如需更新个人密钥，请退出后选择「更新密钥」，使用 sekai list 原密码和同一 Linear
          用户的新密钥。更新后，所有设备的原会话都会失效。
        </p>
        <div class="act">
          <button class="ghost" type="button" @click="state.sheet = { type: 'spaces' }">
            返回工作区
          </button>
          <button class="green" type="button" @click="logout">退出并切换账号</button>
        </div>
      </template>

      <template v-else-if="state.sheet?.type === 'allViews'">
        <div class="between">
          <h2>全部视图</h2>
          <button class="ico" type="button" aria-label="关闭" title="关闭" @click="close">
            <Icon name="x" :n="18" />
          </button>
        </div>
        <ViewDirectory />
      </template>

      <template v-else-if="state.sheet?.type === 'settings'">
        <div class="between">
          <h2>设置</h2>
          <button class="ico" type="button" aria-label="关闭" title="关闭" @click="close">
            <Icon name="x" :n="18" />
          </button>
        </div>
        <ProjectSettings />
        <div class="prefs">
          <label
            >开屏视图<select :value="data?.home" aria-label="开屏视图" @change="setHome">
              <option v-for="id in data?.order ?? []" :key="id" :value="id">
                {{ viewOf(id).name }}
              </option>
            </select></label
          >
          <label
            >每行最多显示标签<select
              :value="data?.tagLimit"
              aria-label="每行最多显示标签"
              @change="setLimit"
            >
              <option v-for="limit in [0, 1, 2, 3, 4, 5]" :key="limit" :value="limit">
                {{ limit === 0 ? '不显示' : limit + ' 个' }}
              </option>
            </select></label
          >
        </div>
        <h3 class="viewHeading">视图顺序（手机底栏在「全部视图」中设置）</h3>
        <div class="viewRows">
          <div v-for="(id, index) in data?.order ?? []" :key="id" class="viewRow">
            <Icon :name="viewOf(id).icon" :n="17" />
            <span class="title grow">{{ viewOf(id).name }}</span>
            <button
              v-if="isSavedView(id)"
              class="ico remove"
              type="button"
              :aria-label="'删除' + viewOf(id).name"
              title="删除视图"
              @click="openDeleteViewConfirm(id)"
            >
              <Icon name="trash-2" :n="16" />
            </button>
            <button
              class="ico"
              type="button"
              :disabled="index === 0"
              :aria-label="'上移' + viewOf(id).name"
              title="上移"
              @click="shiftView(id, -1)"
            >
              <Icon name="arrow-up" :n="16" />
            </button>
            <button
              class="ico"
              type="button"
              :disabled="index === (data?.order.length ?? 0) - 1"
              :aria-label="'下移' + viewOf(id).name"
              title="下移"
              @click="shiftView(id, 1)"
            >
              <Icon name="arrow-down" :n="16" />
            </button>
          </div>
        </div>
        <button class="manage green" type="button" @click="state.sheet = { type: 'labels' }">
          <Icon name="tag" :n="16" />管理标签
        </button>
        <p class="hint">在清单中选好标签或状态，点「保存视图」即可添加到这里。</p>
      </template>

      <template v-else-if="state.sheet?.type === 'viewForm'">
        <div class="between">
          <h2>保存筛选视图</h2>
          <button class="ico" type="button" aria-label="关闭" title="关闭" @click="close">
            <Icon name="x" :n="18" />
          </button>
        </div>
        <form id="viewForm" @submit.prevent="submitView">
          <label
            >视图名称<input
              id="viewName"
              ref="viewNameInput"
              v-model="viewName"
              autocomplete="off"
              maxlength="24"
              required
              @input="viewError = ''"
          /></label>
          <div class="conditionPreview">
            <span>{{ filterTabName() }}</span>
            <span
              v-for="id in state.filter.ids"
              :key="id"
              class="tag"
              :title="tagName(id)"
              :style="{ '--c': labelColor(id) }"
            >
              <i class="dot"></i><span>{{ tagName(id) }}</span>
            </span>
          </div>
          <p class="hint">符合条件的任务会自动出现在这里。</p>
          <div class="formError" role="alert">{{ viewError }}</div>
          <div class="act"><button class="primary" type="submit">保存视图</button></div>
        </form>
      </template>

      <template v-else-if="state.sheet?.type === 'search'">
        <div class="between">
          <h2>搜索任务</h2>
          <button class="ico" type="button" aria-label="关闭" title="关闭" @click="close">
            <Icon name="x" :n="18" />
          </button>
        </div>
        <input
          ref="searchInput"
          v-model="searchQuery"
          class="wide"
          placeholder="搜索编号、标题、详情或标签"
          aria-label="搜索内容"
        />
        <div class="picklist">
          <button
            v-for="issue in searchResults"
            :key="issue.id"
            type="button"
            :data-result-id="issue.id"
            @click="selectSearchResult(issue.id)"
          >
            <span class="num">{{ issue.identifier }}</span>
            <span v-if="state.data" class="resultState">
              <StatusMark :state="issueState(state.data.board, issue)" />
            </span>
            <span class="title">{{ issue.title }}</span>
            <span
              v-if="issueProject(issue)"
              class="tag"
              :style="{ '--c': labelColor(issueProject(issue)) }"
            >
              <i class="dot"></i><span>{{ tagName(issueProject(issue)) }}</span>
            </span>
          </button>
          <div v-if="!searchResults.length" class="empty">
            <Icon name="inbox" :n="30" />未找到匹配的任务
          </div>
        </div>
      </template>

      <template v-else-if="state.sheet?.type === 'newLabel'">
        <div class="between">
          <h2>新建标签</h2>
          <button class="ico" type="button" aria-label="关闭" title="关闭" @click="close">
            <Icon name="x" :n="18" />
          </button>
        </div>
        <form @submit.prevent="submitLabel">
          <label
            >标签名称<input
              ref="labelInput"
              v-model="labelName"
              maxlength="80"
              required
              autocomplete="off"
              placeholder="标签名称"
              @input="labelError = ''"
          /></label>
          <label
            >标签组<OptionPicker v-model="labelGroup" :options="addLabelGroupOptions" label="标签组"
          /></label>
          <div v-if="labelError" class="formError" role="alert">{{ labelError }}</div>
          <div class="act">
            <button class="ghost" type="button" @click="state.sheet = { type: 'labels' }">
              管理标签
            </button>
            <button class="primary" type="submit">使用标签</button>
          </div>
        </form>
      </template>

      <template v-else-if="state.sheet?.type === 'labels'">
        <div class="between">
          <h2>标签管理</h2>
          <button class="ico" type="button" aria-label="关闭" title="关闭" @click="close">
            <Icon name="x" :n="18" />
          </button>
        </div>
        <div class="labelManager">
          <form class="managerForm" @submit.prevent="submitManagerLabel">
            <label
              >标签名<input
                v-model="managerLabelName"
                maxlength="80"
                required
                autocomplete="off"
                placeholder="标签名称"
                @input="managerLabelError = ''"
            /></label>
            <label
              >标签组<OptionPicker
                v-model="managerLabelGroup"
                :options="addLabelGroupOptions"
                label="新标签组"
            /></label>
            <button class="primary" type="submit" :disabled="managerBusy">
              <Icon name="plus" :n="14" />添加标签
            </button>
            <div v-if="managerLabelError" class="formError" role="alert">
              {{ managerLabelError }}
            </div>
          </form>

          <h3>标签组</h3>
          <p class="hint">
            标签组决定同组标签怎么选：互斥只能选一个，可多选可以同时选多个。项目和未分类、自定义 Linear
            标签组可接收标签；Linear 优先级、重要性、紧急性、负责人、委托执行的值由 Linear
            字段、固定象限标签或成员提供，不能新增或移入标签。编辑普通标签选「项目」会创建同名 Linear
            项目并归档原标签。
          </p>
          <div class="managerRows">
            <div v-for="group in labelGroups" :key="group.id" class="managerGroup">
              <div class="managerRow">
                <template v-if="group.kind === 'category' && editingCategoryId === group.id">
                  <input
                    v-model="editCategoryName"
                    maxlength="80"
                    aria-label="标签组名称"
                    @blur="saveCategoryEdit"
                    @keydown.enter.prevent="saveCategoryEdit"
                  />
                </template>
                <template v-else>
                  <span class="dot" :style="{ '--c': group.color || '#84918f' }"></span>
                  <span class="grow">{{ group.name }}</span>
                  <small>{{ groupSummary(group) }}</small>
                  <button
                    v-if="group.kind === 'category'"
                    class="ico"
                    type="button"
                    aria-label="编辑标签组"
                    title="编辑标签组"
                    @click="startEditCategory(group)"
                  >
                    <Icon name="pencil" :n="15" />
                  </button>
                </template>
              </div>
              <div class="managerGroupLabels">
                <span
                  v-for="(name, index) in groupLabelNames(group)"
                  :key="`${group.id}:${index}`"
                  class="tag"
                  >{{ name }}</span
                >
                <small v-if="!groupLabelNames(group).length" class="muted">暂无标签</small>
              </div>
            </div>
          </div>
          <form class="managerForm compact" @submit.prevent="submitManagerCategory">
            <label
              >新建标签组<input
                v-model="managerGroupName"
                maxlength="80"
                required
                autocomplete="off"
                placeholder="标签组名称"
                @input="managerError = ''"
            /></label>
            <label
              >选择方式<OptionPicker
                v-model="groupTypeModel"
                :options="groupTypeOptions"
                label="标签组选择方式"
            /></label>
            <button class="primary" type="submit" :disabled="managerBusy">新建标签组</button>
          </form>

          <h3>标签</h3>
          <div class="managerRows">
            <div v-for="label in managerLabels" :key="label.id" class="managerRow">
              <template v-if="editingLabelId === label.id">
                <input
                  v-model="editLabelName"
                  maxlength="80"
                  aria-label="标签名称"
                  @input="editLabelError = ''"
                  @blur="onEditLabelBlur"
                  @keydown.enter.prevent="saveLabelEdit"
                />
                <OptionPicker
                  :model-value="editLabelGroup"
                  :options="editLabelGroupOptions(label)"
                  label="标签组"
                  @update:model-value="changeEditLabelGroup"
                  @close="onEditLabelPickerClose"
                  @pointerdown="onEditLabelGroupPointerDown"
                />
              </template>
              <template v-else-if="archiveConfirmId === label.id">
                <span class="grow">归档「{{ label.name }}」？归档后不再显示。</span>
                <button
                  class="primary small"
                  type="button"
                  :disabled="managerBusy"
                  @click="runArchiveLabel(label.id)"
                >
                  归档
                </button>
                <button class="ghost small" type="button" @click="archiveConfirmId = null">取消</button>
              </template>
              <template v-else>
                <span class="dot" :style="{ '--c': label.color || labelColor(label.id) }"></span>
                <span class="grow">{{ label.name }}</span>
                <small>{{ labelGroupSummary(label) }}</small>
                <button
                  class="ico"
                  type="button"
                  aria-label="编辑标签"
                  title="编辑标签"
                  @click="startEditLabel(label)"
                >
                  <Icon name="pencil" :n="15" />
                </button>
                <button
                  class="small archiveBtn"
                  type="button"
                  :aria-label="'归档标签 ' + label.name"
                  @click="archiveConfirmId = label.id"
                >
                  归档
                </button>
              </template>
            </div>
            <div v-if="!managerLabels.length" class="empty">
              <Icon name="inbox" :n="30" />还没有自定义标签
            </div>
          </div>
          <div v-if="editLabelError" class="formError" role="alert">{{ editLabelError }}</div>
          <div v-if="managerError" class="formError" role="alert">{{ managerError }}</div>
        </div>
      </template>

      <template v-else-if="state.sheet?.type === 'confirm'">
        <div class="between">
          <h2>{{ confirmSheet?.title }}</h2>
          <button class="ico" type="button" aria-label="关闭" title="关闭" @click="close">
            <Icon name="x" :n="18" />
          </button>
        </div>
        <p>{{ confirmSheet?.text }}</p>
        <div class="act">
          <button class="ghost" type="button" @click="close">取消</button>
          <button class="danger" type="button" @click="runConfirm">
            {{ confirmSheet?.label }}
          </button>
        </div>
      </template>
    </div>
  </dialog>
</template>
