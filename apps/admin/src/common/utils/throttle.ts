export type ThrottleTimer = {
  cancel: () => void
}

export type ThrottleSchedule = (run: () => void, delayMs: number) => ThrottleTimer

export function throttleLatest<T>(intervalMs: number, emit: (value: T) => void, schedule: ThrottleSchedule) {
  if (!Number.isFinite(intervalMs) || intervalMs < 0) throw new TypeError('Throttle interval must be a non-negative finite number')
  let pending: { value: T } | undefined
  let timer: ThrottleTimer | undefined
  return {
    submit(value: T) {
      pending = { value }
      if (timer) return
      timer = schedule(() => {
        timer = undefined
        const next = pending
        pending = undefined
        if (next) emit(next.value)
      }, intervalMs)
    },
    cancel() {
      timer?.cancel()
      timer = undefined
      pending = undefined
    },
  }
}

export function scheduleTimeout(run: () => void, delayMs: number): ThrottleTimer {
  const timer = setTimeout(run, delayMs)
  return { cancel: () => clearTimeout(timer) }
}
