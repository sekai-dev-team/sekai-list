<script lang="ts">
export interface PickerOption {
  value: string
  label: string
  detail?: string
  disabled?: boolean
  section?: string
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import Icon from './Icon.vue'

const props = defineProps<{
  modelValue: string
  options: PickerOption[]
  label: string
  placeholder?: string
}>()

const emit = defineEmits<{
  (event: 'update:modelValue', value: string): void
  (event: 'close'): void
}>()

const triggerEl = ref<HTMLButtonElement | null>(null)
const dialogEl = ref<HTMLDialogElement | null>(null)
const open = ref(false)
let disposed = false
const position = ref({ left: 8, top: 8 })

const selected = computed(() => props.options.find((option) => option.value === props.modelValue))
const sections = computed(() => {
  const result: Array<{ title: string; options: PickerOption[] }> = []
  for (const option of props.options) {
    const title = option.section ?? ''
    const current = result[result.length - 1]
    if (current?.title === title) current.options.push(option)
    else result.push({ title, options: [option] })
  }
  return result
})

async function openPicker(): Promise<void> {
  const dialog = dialogEl.value
  const trigger = triggerEl.value
  if (!dialog || !trigger || dialog.open) return
  open.value = true
  dialog.showModal()
  await nextTick()
  const rect = trigger.getBoundingClientRect()
  const width = dialog.offsetWidth
  const height = dialog.offsetHeight
  const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.left))
  let top = rect.bottom + 4
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 4)
  position.value = { left, top }
  dialog.querySelector<HTMLButtonElement>('.picker-option.selected:not(:disabled)')?.focus()
}

function closePicker(): void {
  const dialog = dialogEl.value
  if (dialog?.open) dialog.close()
  else open.value = false
}

function onDialogClose(): void {
  const wasOpen = open.value
  open.value = false
  if (wasOpen && !disposed) emit('close')
}

function onDialogClick(event: MouseEvent): void {
  if (event.target === dialogEl.value) closePicker()
}

function choose(option: PickerOption): void {
  if (option.disabled) return
  emit('update:modelValue', option.value)
  closePicker()
}

onBeforeUnmount(() => {
  disposed = true
  if (dialogEl.value?.open) dialogEl.value.close()
})
</script>

<template>
  <div class="option-picker">
    <button
      ref="triggerEl"
      class="option-picker-trigger"
      type="button"
      :aria-label="label"
      :aria-expanded="open"
      aria-haspopup="listbox"
      @click="openPicker"
    >
      <span class="option-picker-value">
        <span>{{ selected?.label ?? placeholder ?? '' }}</span>
        <small v-if="selected?.detail">{{ selected.detail }}</small>
      </span>
      <Icon name="chevron-down" :n="14" />
    </button>
    <Teleport to="body">
      <dialog
        ref="dialogEl"
        class="picker-dialog"
        :aria-label="label"
        :style="{ left: position.left + 'px', top: position.top + 'px' }"
        @close="onDialogClose"
        @click="onDialogClick"
      >
        <div class="picker-list" role="listbox" :aria-label="label">
          <section v-for="section in sections" :key="section.title" class="picker-section">
            <div v-if="section.title" class="picker-section-title">{{ section.title }}</div>
            <button
              v-for="option in section.options"
              :key="option.value"
              type="button"
              class="picker-option"
              :class="{ selected: option.value === modelValue }"
              :disabled="option.disabled"
              role="option"
              :aria-selected="option.value === modelValue"
              @click="choose(option)"
            >
              <span class="picker-option-main">
                <span class="picker-option-label">{{ option.label }}</span>
                <small v-if="option.detail" class="picker-option-detail">{{ option.detail }}</small>
              </span>
              <Icon v-if="option.value === modelValue && !option.disabled" name="check" :n="13" />
            </button>
          </section>
        </div>
      </dialog>
    </Teleport>
  </div>
</template>
