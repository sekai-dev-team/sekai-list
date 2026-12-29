function reducedMotion(): boolean {
  return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

function portPoint(id: string, side: 0 | 1): [number, number] | null {
  const task = document.querySelector<HTMLElement>(`.task[data-id="${CSS.escape(id)}"]`)
  const span = task?.querySelector<HTMLElement>(`[data-side="${side}"] span`)
  if (!span) return null
  const rect = span.getBoundingClientRect()
  return [side ? rect.right - 11 : rect.left + 11, rect.top + rect.height / 2]
}

// Draw the short directional wire used by the V3.5 prototype when a relation
// is added. The SVG element lives in the list view; missing it is harmless.
export function flashLink(fromId: string, toId: string): void {
  if (reducedMotion()) return
  const wire = document.querySelector<SVGSVGElement>('#wire')
  if (!wire) return
  const from = portPoint(fromId, 0)
  const to = portPoint(toId, 1)
  if (!from || !to) return
  const [x, y] = from
  const [u, v] = to
  const mid = (y + v) / 2
  wire.getAnimations().forEach((animation) => animation.cancel())
  wire.replaceChildren()
  const ns = 'http://www.w3.org/2000/svg'
  const path = document.createElementNS(ns, 'path')
  path.setAttribute(
    'd',
    `M${x} ${y} C${x - 40} ${mid} ${x} ${mid} ${(x + u) / 2} ${mid} S${u + 40} ${mid} ${u} ${v}`,
  )
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', '#6866dc')
  path.setAttribute('stroke-width', '2')
  path.setAttribute('pathLength', '1')
  path.style.strokeDasharray = '1'
  const start = document.createElementNS(ns, 'circle')
  start.setAttribute('cx', String(x))
  start.setAttribute('cy', String(y))
  start.setAttribute('r', '4')
  start.setAttribute('fill', '#6866dc')
  const end = document.createElementNS(ns, 'circle')
  end.setAttribute('cx', String(u))
  end.setAttribute('cy', String(v))
  end.setAttribute('r', '4')
  end.setAttribute('fill', '#147c6b')
  wire.append(path, start, end)
  path.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], {
    duration: 370,
    easing: 'ease-out',
  })
  wire
    .animate([{ opacity: 1 }, { opacity: 1, offset: 0.68 }, { opacity: 0 }], { duration: 760 })
    .addEventListener('finish', () => wire.replaceChildren())
}

export function clearWire(): void {
  const wire = document.querySelector<SVGSVGElement>('#wire')
  wire?.replaceChildren()
}
