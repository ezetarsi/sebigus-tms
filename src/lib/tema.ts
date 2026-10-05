export type Tema = 'dark' | 'light' | 'system'

export function temaEfectivo(t: Tema): 'dark' | 'light' {
  if (t !== 'system') return t
  return matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

export function aplicarTema(t: Tema): void {
  try {
    localStorage.setItem('tms:tema', t)
  } catch {
    /* modo privado */
  }
  const efectivo = temaEfectivo(t)
  document.documentElement.dataset.theme = efectivo
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', efectivo === 'dark' ? '#14161d' : '#f6f2ec')
  window.dispatchEvent(new CustomEvent('tms:tema', { detail: efectivo }))
}

export function temaGuardado(): Tema {
  try {
    return (localStorage.getItem('tms:tema') as Tema) || 'dark'
  } catch {
    return 'dark'
  }
}
