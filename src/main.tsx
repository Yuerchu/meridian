import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import App from './App'
import { ErrorBoundary } from './components/error-boundary'
import { FontProvider } from './lib/fonts'
import { ThemeProvider } from './lib/theme'
import { isDemo } from './lib/transport'
import i18n from './i18n'
import { AriaLocaleProvider } from './i18n/aria-locale'
import './index.css'
import './main.css'

const root = createRoot(document.getElementById('root')!)

const isDev = import.meta.env.DEV
const isBrowserDev = isDev && !('__TAURI_INTERNALS__' in window)

function renderAppCrashFallback(error: Error) {
  return (
    <main data-slot="app-crash-fallback" className="m-app-crash">
      <h1 data-slot="app-crash-title" className="m-app-crash__title">
        {i18n.t('errorBoundary.title')}
      </h1>
      <p data-slot="app-crash-description" className="m-app-crash__description">
        {i18n.t('errorBoundary.description')}
      </p>
      <p data-slot="app-crash-error" className="m-app-crash__error">
        {String(error)}
      </p>
      <Button variant="secondary" onPress={() => window.location.reload()}>
        {i18n.t('errorBoundary.reload')}
      </Button>
    </main>
  )
}

// A Tauri window has no address bar, so `VITE_PLAYGROUND=webview pnpm tauri dev`
// is the only way in. Written with replaceState rather than by assigning the
// hash, which would fire the reload listener below and loop.
const wantedPlayground = isDev ? import.meta.env.VITE_PLAYGROUND : undefined
if (wantedPlayground && !window.location.hash.startsWith('#playground')) {
  const route = wantedPlayground === 'true' ? '#playground' : `#playground/${wantedPlayground}`
  window.history.replaceState(null, '', route)
}

// Browser only: the address bar is the sole way to switch playground routes
// there, and nothing picks up a hash change on its own. Under Tauri the hash is
// set once at startup and never edited by hand, so the same listener would only
// reload the whole app whenever someone clicks an `#anchor` in a message.
if (isBrowserDev) {
  window.addEventListener('hashchange', () => window.location.reload())
}

// Dev-only component playground; the dynamic import below is dead code in
// production builds, so the chunk is never emitted. `#playground/…` selects a
// sub-view — see `dev/playground.tsx`.
//
// Reachable under Tauri as well as from a plain browser. It began as
// browser-only, but the differences worth catching in a preview are the ones
// the browser does not have: WebView2 has its own opinions about what it will
// render, and it has crashed on CSS the browser was happy with.
const tauriWindowLabel = (window as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } })
  .__TAURI_INTERNALS__?.metadata?.currentWindow?.label

if (tauriWindowLabel === 'voice-assist-hud' || window.location.hash === '#voice-assist-hud') {
  import('./components/voice-assist/voice-assist-hud').then(({ VoiceAssistHud }) => {
    root.render(
      <StrictMode>
        <AriaLocaleProvider>
          <ThemeProvider>
            <FontProvider>
              <MotionConfig reducedMotion="user">
                <ErrorBoundary fallback={renderAppCrashFallback}>
                  <VoiceAssistHud />
                </ErrorBoundary>
              </MotionConfig>
            </FontProvider>
          </ThemeProvider>
        </AriaLocaleProvider>
      </StrictMode>,
    )
  })
} else if (isDev && window.location.hash.startsWith('#playground')) {
  import('./dev/playground').then(({ default: Playground }) => {
    root.render(
      <StrictMode>
        <AriaLocaleProvider>
          <ThemeProvider>
            <FontProvider>
              <MotionConfig reducedMotion="user">
                <Playground />
              </MotionConfig>
            </FontProvider>
          </ThemeProvider>
        </AriaLocaleProvider>
      </StrictMode>,
    )
  })
} else {
  root.render(
    <StrictMode>
      <AriaLocaleProvider>
        <ThemeProvider>
          <FontProvider>
            <MotionConfig reducedMotion="user">
              <ErrorBoundary fallback={renderAppCrashFallback}>
                <App />
              </ErrorBoundary>
            </MotionConfig>
          </FontProvider>
        </ThemeProvider>
      </AriaLocaleProvider>
    </StrictMode>,
  )
  // Answered by fixtures rather than a backend — say so on screen. `DEV` first
  // so a release build folds this away with the fixtures themselves.
  if (isDev && isDemo) void import('./dev/demo/mount-badge').then(({ mountDemoBadge }) => mountDemoBadge())
}
