<script setup lang="ts">
import GoStatus from './GoStatus.vue'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import DatePicker from './DatePicker.vue'
import LabelChooser from './LabelChooser.vue'
import StatusMark from './StatusMark.vue'
import { depsWouldCycle, parentWouldCycle, type MemberLabel } from '../model.ts'
import {
  defaultStateFor,
  isCompletedStateType,
  issueState,
  orderedStates,
  type WorkflowState,
} from '../domain.ts'
import {
  assignableMembers,
  closeEditor,
  editorToggleLabel,
  editorToggleMember,
  faceClass,
  faceText,
  getIssue,
  isShared,
  newLabel,
  saveEditor,
  sendEditorComment,
  state,
  whoName,
  type EditorSession,
} from '../store.ts'

const session = state.editor as EditorSession
const dialogEl = ref<HTMLDialogElement | null>(null)
const titleEl = ref<HTMLInputElement | null>(null)
const threadEl = ref<HTMLElement | null>(null)
const relQuery = ref('')
let gripStart: { pid: number; y: number } | null = null

const shared = computed(() => isShared())
const issue = computed(() => (session.id ? getIssue(session.id) : undefined))
const comments = computed(() => issue.value?.comments ?? [])
const children = computed(() =>
  state.data && session.id ? state.data.board.issues.filter((item) => item.parent === session.id) : [],
)
const editorMembers = computed(() => assignableMembers().filter((person) => !!person.who))
const tools = [
  { key: 'details', icon: 'align-left', name: '详情' },
  { key: 'tags', icon: 'tag', name: '标签' },
  { key: 'dates', icon: 'calendar-days', name: '计划截止时间' },
  { key: 'parent', icon: 'corner-left-up', name: '选择父任务' },
  { key: 'deps', icon: 'git-pull-request', name: '选择前置任务' },
  { key: 'kids', icon: 'list-tree', name: '子任务' },
  { key: 'comments', icon: 'message', name: '评论' },
]

const isLookup = computed(() => session.active === 'parent' || session.active === 'deps')
const relPlaceholder = computed(() =>
  session.active === 'parent' ? '选择父任务 · 标题或编号' : '选择前置任务 · 标题或编号',
)
const parentIssue = computed(() => (session.parent ? getIssue(session.parent) : undefined))
const depIssues = computed(() =>
  session.deps.flatMap((id) => {
    const item = getIssue(id)
    return item ? [item] : []
  }),
)
const candidates = computed(() => {
  const data = state.data
  if (!data || !isLookup.value) return []
  const board = data.board
  const selfId = session.id
  const query = relQuery.value.trim().toLowerCase().replace(/^#/, '')
  return board.issues.filter((item) => {
    if (item.id === selfId) return false
    if (selfId) {
      if (session.active === 'parent' && parentWouldCycle(board, selfId, item.id)) return false
      if (session.active === 'deps' && depsWouldCycle(board, selfId, item.id)) return false
    }
    if (!query) return true
    return (
      item.title.toLowerCase().includes(query) ||
      item.identifier.toLowerCase().replace('#', '').includes(query) ||
      String(800 + Number(item.id)).includes(query)
    )
  })
})

const boardStates = computed<WorkflowState[]>(() => (state.data ? orderedStates(state.data.board) : []))
const defaultState = computed<WorkflowState>(
  () =>
    (state.data ? defaultStateFor(state.data.board) : undefined) ?? {
      id: '',
      name: '待办',
      type: 'unstarted',
      color: '#8b8d98',
    },
)
const currentState = computed<WorkflowState>(() => {
  const found = boardStates.value.find((item) => item.id === session.stateId)
  return (
    found ?? {
      id: session.stateId,
      name: '未知状态',
      type: 'unstarted',
      color: '#8b8d98',
    }
  )
})

const actualsText = computed(() => {
  if (!session.id || !issue.value) return ''
  const parts: string[] = []
  if (issue.value.started) parts.push(`实际开始 ${issue.value.started}`)
  if (issue.value.finished) {
    const label = isCompletedStateType(issue.value.stateType) ? '完成' : '实际结束'
    parts.push(`${label} ${issue.value.finished}`)
  }
  return parts.join('　')
})

function filled(key: string): boolean {
  if (key === 'comments') return comments.value.length > 0 || !!session.reply.trim()
  if (key === 'details') return !!session.details.trim()
  if (key === 'tags') return session.labels.length > 0
  if (key === 'dates') return !!session.due
  if (key === 'parent') return !!session.parent
  if (key === 'deps') return session.deps.length > 0
  if (key === 'kids') {
    return children.value.length > 0 || session.newChildren.some((child) => child.title.trim())
  }
  return false
}

function scrollThread(): void {
  const element = threadEl.value
  if (element) element.scrollTop = element.scrollHeight
}

function part(key: string): void {
  session.active = session.active === key ? '' : key
  session.error = ''
  if (key === 'parent' || key === 'deps') relQuery.value = ''
  if (session.active === 'comments') nextTick(scrollThread)
}

function memberSelected(member: MemberLabel): boolean {
  return member.group === 'agent' ? session.delegate === member.who : session.assignee === member.who
}

function memberText(member: MemberLabel): string {
  if (member.group === 'agent') {
    return memberSelected(member) ? `已委托 ${member.name}` : `委托 ${member.name}`
  }
  if (member.who === 'me') return memberSelected(member) ? '我' : '认领'
  return memberSelected(member) ? `负责 · ${member.name}` : member.name
}

function toggleMember(member: MemberLabel): void {
  editorToggleMember(member.id)
}

function toggleLabel(id: number): void {
  editorToggleLabel(id)
}

async function createLabel(name: string, groupId: string): Promise<void> {
  const id = await newLabel(name, groupId)
  if (id) editorToggleLabel(id)
}

function setDue(value: string | null): void {
  session.due = value
  session.error = ''
}

async function sendComment(): Promise<void> {
  if (await sendEditorComment()) nextTick(scrollThread)
}

function addChild(): void {
  session.newChildren.push({ key: session.childKey++, title: '' })
  nextTick(() => {
    const inputs = dialogEl.value?.querySelectorAll<HTMLInputElement>('.newchild')
    inputs?.[inputs.length - 1]?.focus()
  })
}

function removeChild(key: number): void {
  session.newChildren = session.newChildren.filter((child) => child.key !== key)
}

function removeParent(): void {
  session.parent = null
  session.error = ''
}

function removeDep(id: string): void {
  session.deps = session.deps.filter((dep) => dep !== id)
  session.error = ''
}

function isDraftLinked(id: string): boolean {
  return session.active === 'parent' ? session.parent === id : session.deps.includes(id)
}

function chooseLink(id: string): void {
  if (session.active === 'parent') {
    session.parent = id
    relQuery.value = ''
  } else {
    session.deps = session.deps.includes(id)
      ? session.deps.filter((dep) => dep !== id)
      : [...session.deps, id]
  }
  session.error = ''
}

function setState(stateId: string): void {
  session.stateId = stateId
  session.error = ''
}

async function submit(): Promise<void> {
  await saveEditor()
}

function onDialogClose(): void {
  closeEditor()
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
    closeEditor()
  }
}

function commentTime(at: string): string {
  return new Date(at).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function gripDown(event: PointerEvent): void {
  if (event.button !== 0 || !event.isPrimary) return
  gripStart = { pid: event.pointerId, y: event.clientY }
  try {
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  } catch {
    // Pointer capture is best effort.
  }
}

function gripEnd(event: PointerEvent): void {
  if (!gripStart || gripStart.pid !== event.pointerId) return
  const distance = event.clientY - gripStart.y
  gripStart = null
  if (event.type === 'pointerup' && distance > 30) closeEditor()
}

watch(
  () => [comments.value.length, session.active] as const,
  () => {
    if (session.active === 'comments') nextTick(scrollThread)
  },
)

onMounted(() => {
  dialogEl.value?.showModal()
  nextTick(() => {
    if (!session.id && !session.active) titleEl.value?.focus()
    if (session.active === 'comments') scrollThread()
  })
})
</script>

<template>
  <dialog
    ref="dialogEl"
    class="sheet"
    aria-label="任务编辑"
    @close="onDialogClose"
    @click="onDialogClick"
  >
    <div class="modal edit">
      <button
        class="grip"
        type="button"
        aria-label="下滑关闭"
        @pointerdown="gripDown"
        @pointerup="gripEnd"
        @pointercancel="gripEnd"
      />
      <form id="record" class="record" @submit.prevent="submit">
        <div class="flex subject">
          <button
            id="cardstate"
            type="button"
            :data-state-id="currentState.id"
            :style="{ color: currentState.color }"
            :title="currentState.name"
            :aria-label="'状态 ' + currentState.name"
            @click="part('status')"
          >
            <StatusMark :state="currentState" />
          </button>
          <input
            ref="titleEl"
            v-model="session.title"
            aria-label="任务标题"
            autocomplete="off"
            name="title"
            required
            placeholder="任务标题"
            @input="session.error = ''"
          />
          <span v-if="session.id" class="num">{{ session.identifier }}</span>
          <button class="ico" type="button" aria-label="关闭" title="关闭" @click="closeEditor">
            <Icon name="x" :n="18" />
          </button>
        </div>

        <div v-if="shared" id="members">
          <small>负责</small>
          <button
            v-for="member in editorMembers"
            :key="member.id"
            type="button"
            :data-member="member.id"
            :aria-pressed="memberSelected(member)"
            @click="toggleMember(member)"
          >
            <span class="face" :class="faceClass(member.who)" aria-hidden="true">{{
              faceText(member.who)
            }}</span>
            {{ memberText(member) }}
          </button>
        </div>

        <div id="part-comments" v-show="session.active === 'comments'" class="piece">
          <div id="thread" ref="threadEl">
            <article v-for="comment in comments" :key="comment.id">
              <span class="face" :class="faceClass(comment.author)" aria-hidden="true">{{
                faceText(comment.author)
              }}</span>
              <div>
                <small>{{ whoName(comment.author) }}　{{ commentTime(comment.at) }}</small>
                <div class="bubble">{{ comment.text }}</div>
                <GoStatus v-if="session.id" :id="session.id" :reply-id="comment.id" />
              </div>
            </article>
            <GoStatus v-if="session.id" :id="session.id" detail />
            <p v-if="!comments.length" class="muted">还没有评论</p>
          </div>
          <div class="reply">
            <textarea
              id="reply"
              v-model="session.reply"
              rows="1"
              aria-label="评论"
              :placeholder="session.id ? '写评论…' : '创建时同时发布评论…'"
              @input="session.error = ''"
            ></textarea>
            <button
              v-if="session.id"
              type="button"
              class="green"
              :disabled="state.saving"
              @click="sendComment"
            >
              发送
            </button>
          </div>
        </div>

        <div id="part-status" v-show="session.active === 'status'" class="piece">
          <div class="stateChoices">
            <button
              v-for="item in boardStates"
              :key="item.id"
              type="button"
              class="option stateOption"
              :data-state-id="item.id"
              :aria-pressed="session.stateId === item.id"
              @click="setState(item.id)"
            >
              <StatusMark :state="item" />{{ item.name }}
            </button>
          </div>
          <div id="actuals">{{ actualsText }}</div>
        </div>

        <div id="part-details" v-show="session.active === 'details'" class="piece">
          <textarea
            v-model="session.details"
            name="details"
            aria-label="详情"
            rows="2"
            placeholder="详情、结果摘要或交付物地址…"
            @input="session.error = ''"
          ></textarea>
        </div>

        <div id="part-tags" v-show="session.active === 'tags'" class="piece">
          <LabelChooser
            :selected="session.labels"
            mode="tags"
            :shared="shared"
            @toggle="toggleLabel"
            @create="createLabel"
          />
        </div>

        <div id="part-dates" v-show="session.active === 'dates'" class="piece">
          <div class="dates">
            <DatePicker :model-value="session.due" @update:model-value="setDue" />
          </div>
        </div>

        <div id="part-lookup" v-show="isLookup" class="piece">
          <div id="connections">
            <template v-if="session.active === 'parent'">
              <button v-if="session.parent" type="button" @click="removeParent">
                <Icon name="corner-left-up" :n="15" />父任务 {{ parentIssue?.identifier
                }}<span class="title">{{ parentIssue?.title }}</span
                ><Icon name="x" :n="14" />
              </button>
            </template>
            <template v-else>
              <button v-for="dep in depIssues" :key="dep.id" type="button" @click="removeDep(dep.id)">
                <Icon name="git-pull-request" :n="15" />前置 {{ dep.identifier
                }}<span class="title">{{ dep.title }}</span
                ><Icon name="x" :n="14" />
              </button>
            </template>
          </div>
          <div class="findlabel">
            <Icon name="search" :n="16" />
            <input
              v-model="relQuery"
              type="search"
              autocomplete="off"
              :aria-label="relPlaceholder"
              :placeholder="relPlaceholder"
            />
          </div>
          <div id="relList" class="picklist">
            <button
              v-for="item in candidates"
              :key="item.id"
              type="button"
              :data-task-id="item.id"
              :aria-pressed="isDraftLinked(item.id)"
              @click="chooseLink(item.id)"
            >
              <span class="num">{{ item.identifier }}</span><span class="title">{{ item.title }}</span
              ><Icon name="check" :n="16" />
            </button>
            <div v-if="!candidates.length" class="empty">
              <Icon name="inbox" :n="30" />没有匹配的任务
            </div>
          </div>
        </div>

        <div id="part-kids" v-show="session.active === 'kids'" class="piece">
          <div id="newkids">
            <div v-for="child in children" :key="child.id" class="kid">
              <StatusMark :state="issueState(state.data!.board, child)" />
              <span class="num">{{ child.identifier }}</span>
              <span>{{ child.title }}</span>
            </div>
            <div v-for="draft in session.newChildren" :key="draft.key" class="kid">
              <StatusMark :state="defaultState" />
              <input
                v-model="draft.title"
                class="newchild"
                type="text"
                aria-label="子任务标题"
                placeholder="子任务标题"
                @input="session.error = ''"
              />
              <button
                class="ico"
                type="button"
                aria-label="移除草稿"
                title="移除草稿"
                @click="removeChild(draft.key)"
              >
                <Icon name="x" :n="15" />
              </button>
            </div>
          </div>
          <button class="green" type="button" @click="addChild">
            <Icon name="plus" :n="15" />子任务
          </button>
        </div>

        <div id="warning" role="alert">{{ session.error }}</div>

        <div class="act">
          <button
            v-for="tool in tools"
            :key="tool.key"
            type="button"
            class="tool"
            :data-tool="tool.key"
            :data-filled="filled(tool.key) ? '' : null"
            :aria-expanded="session.active === tool.key"
            :aria-label="tool.name"
            :title="tool.name"
            @click="part(tool.key)"
          >
            <Icon :name="tool.icon" :n="18" />
          </button>
          <span class="grow"></span>
          <button class="primary" type="submit" :disabled="state.saving">
            {{ state.saving ? '保存中…' : session.id ? '保存' : '创建' }}
          </button>
        </div>
      </form>
    </div>
  </dialog>
</template>
