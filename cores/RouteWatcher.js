// cores/RouteWatcher.js
(function(global) {
  'use strict';

  function initRouteWatcher(onRouteChange) {
    if (typeof onRouteChange !== 'function') return;

    let lastUrl = window.location.href;

    const checkUrl = () => {
      const currentUrl = window.location.href;
      if (currentUrl !== lastUrl) {
        lastUrl = currentUrl;
        onRouteChange(currentUrl);
      }
    };

    // Detect implicit page changes (SPA History Push/Replace)
    const origPush = window.history.pushState;
    window.history.pushState = function(...args) {
      origPush.apply(this, args);
      checkUrl();
    };

    const origReplace = window.history.replaceState;
    window.history.replaceState = function(...args) {
      origReplace.apply(this, args);
      checkUrl();
    };

    // Detect Back/Forward buttons and hash changes (#)
    window.addEventListener("popstate", checkUrl);
    window.addEventListener("hashchange", checkUrl);

    // Polling fallback to check every 500ms
    window.setInterval(checkUrl, 500);
  }

  (typeof globalThis !== 'undefined' ? globalThis : window).initRouteWatcher = initRouteWatcher;
})(typeof window !== 'undefined' ? window : this);
