/** True for the errors a browser raises when the code for an on-demand panel
 *  could not be downloaded (offline, or a deploy replaced the file). The
 *  wording differs per browser: Chromium, Firefox, Safari, and Vite's CSS
 *  preloader. */
export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading chunk/i.test(
    message,
  )
}
