import {
  createElement,
  lazy,
  type ComponentProps,
  type ComponentType,
  type LazyExoticComponent,
} from 'react'

/**
 * Like React.lazy, but a failed download is not remembered. React.lazy keeps
 * a rejected import for good, so a panel whose code failed to load once
 * (a dropped connection, a deploy that replaced the file) could only come
 * back after a full reload. Here a failure swaps in a fresh lazy component,
 * so the next render (LazyPanelBoundary clears when the panel is opened
 * again) fetches the code again.
 */
// Same constraint as React.lazy's own signature.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithRetry<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
): ComponentType<ComponentProps<T>> {
  let current: LazyExoticComponent<T>
  const attempt = (): Promise<{ default: T }> =>
    load().catch((error: unknown) => {
      current = lazy(attempt)
      throw error
    })
  current = lazy(attempt)
  function Retrying(props: ComponentProps<T>) {
    // Read at render time, so a render after a failure uses the fresh one.
    return createElement(current, props)
  }
  return Retrying
}
