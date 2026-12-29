const pad = (value: number) => String(value).padStart(2, '0')

export function isoDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function todayISO(): string {
  return isoDate(new Date())
}

export function dateOf(value: string): Date {
  return new Date(`${value}T12:00:00`)
}

export function addDays(value: string, amount: number): string {
  const date = dateOf(value)
  date.setDate(date.getDate() + amount)
  return isoDate(date)
}

export function diffDays(left: string, right: string): number {
  return Math.round((dateOf(left).getTime() - dateOf(right).getTime()) / 86_400_000)
}
