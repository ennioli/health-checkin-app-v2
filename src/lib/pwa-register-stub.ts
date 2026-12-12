/**
 * The server build has no service worker (the page needs its server anyway), so `virtual:pwa-register/react`
 * is aliased to this stub there and the update prompt never shows. See vite.config.ts.
 */
type Flag = [boolean, (value: boolean) => void]

export function useRegisterSW(): {
  needRefresh: Flag
  offlineReady: Flag
  updateServiceWorker: (reloadPage?: boolean) => Promise<void>
} {
  return {
    needRefresh: [false, () => {}],
    offlineReady: [false, () => {}],
    updateServiceWorker: async () => {},
  }
}
