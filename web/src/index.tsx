import React, { Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/base.css';

import App, { findRoutePreload } from './App';

import { SkeletonPage } from './components/Skeleton/Skeleton';
import { RootErrorBoundary } from './components/RootErrorBoundary/RootErrorBoundary';
import { initTheme } from './lib/theme';
import { initI18n } from './lib/i18n';
import { isLocaleChunkFailure } from './lib/i18n/localeChunkFailure';
import { rememberLandingCampaign } from './lib/adClick';
import { isChunkLoadError, recoverFromChunkError } from './lib/chunkReload';
import { startLayoutShiftReport } from './lib/layoutShiftReport';
import {
  reportClientError,
  reportDeclinedChunkRecovery,
} from './lib/reportClientError';
import { installUncaughtErrorReporting } from './lib/reportUncaughtError';
import { captureConnectorClaim } from './pages/PricingPage/connectorClaim';

installUncaughtErrorReporting(window);

window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  const preloadError = (event as Event & { payload?: unknown }).payload;
  if (isLocaleChunkFailure(preloadError)) {
    return;
  }
  recoverFromChunkError(preloadError);
});

async function renderApp() {
  const container = document.getElementById('root')!;
  // createRoot clears the prerendered page on its first commit, so that commit
  // has to be the real page and not the route's loading skeleton.
  if (container.hasChildNodes()) {
    await findRoutePreload(window.location.pathname)?.();
  }
  const root = createRoot(container);

  root.render(
    <React.StrictMode>
      <Suspense fallback={<SkeletonPage />}>
        <RootErrorBoundary
          onError={(error, errorInfo) => {
            const context = { componentStack: errorInfo.componentStack };
            if (isChunkLoadError(error)) {
              reportDeclinedChunkRecovery(error, context);
              return;
            }
            reportClientError(error, context);
          }}
        >
          <App />
        </RootErrorBoundary>
      </Suspense>
    </React.StrictMode>
  );
  startLayoutShiftReport();
}

function main() {
  // Before window load, so no session recorder sees the claim in the address.
  captureConnectorClaim();
  rememberLandingCampaign(window.location.search);
  initTheme();
  initI18n().then(renderApp);
}

main();
