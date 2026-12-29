import { reactive } from 'vue'

export interface ToolFeedbackState {
  tip: { text: string; seq: number } | null
}

// Transient status shown inside the tool hint, mirroring the V3.5 prototype.
export const toolFeedback = reactive<ToolFeedbackState>({ tip: null })

let seq = 0
let tipTimer: ReturnType<typeof setTimeout> | undefined

export function showToolTip(text: string): void {
  if (tipTimer) clearTimeout(tipTimer)
  seq += 1
  const current = seq
  toolFeedback.tip = { text, seq: current }
  tipTimer = setTimeout(() => {
    tipTimer = undefined
    if (toolFeedback.tip?.seq === current) toolFeedback.tip = null
  }, 2200)
}

export function clearToolTip(): void {
  if (tipTimer) clearTimeout(tipTimer)
  tipTimer = undefined
  toolFeedback.tip = null
}
