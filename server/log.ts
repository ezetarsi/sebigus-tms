/**
 * Logger mínimo con hora local. Los tests usan `silentLogger`.
 */
export type Logger = {
  info: (msg: string, ...rest: unknown[]) => void
  warn: (msg: string, ...rest: unknown[]) => void
  error: (msg: string, ...rest: unknown[]) => void
}

function stamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export const consoleLogger: Logger = {
  info: (msg, ...rest) => console.log(`[${stamp()}] ${msg}`, ...rest),
  warn: (msg, ...rest) => console.warn(`[${stamp()}] ⚠ ${msg}`, ...rest),
  error: (msg, ...rest) => console.error(`[${stamp()}] ✖ ${msg}`, ...rest),
}

export const silentLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
}
