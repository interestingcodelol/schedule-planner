const KEY = 'schedule-planner-look'

/** Whether someone still has to hear what moved when the planner got its new look. */
export const knowsNewLook = () => {
  try { return localStorage.getItem(KEY) === '2' } catch { return true }
}
/** They've read it, or they never knew the old one. */
export const markNewLookKnown = () => {
  try { localStorage.setItem(KEY, '2') } catch { /* no storage: it shows again next time */ }
}
