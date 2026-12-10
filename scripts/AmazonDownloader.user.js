// ==UserScript==
// @name         Amazon Kindle Manga Downloader
// @namespace    https://github.com/minh282906/tampermonkey-manga-tools
// @version      2.0.0
// @icon         https://www.amazon.co.jp/favicon.ico
// @description  Download manga from the Amazon Kindle Web Reader.
// @author       anonymous & AI
// @match        https://read.amazon.co.jp/manga/*
// @match        https://read.amazon.co.jp/sample/*
// @match        https://read.amazon.com/manga/*
// @match        https://read.amazon.com/sample/*
// @match        https://read.amazon.de/manga/*
// @match        https://read.amazon.de/sample/*
// @match        https://read.amazon.co.uk/manga/*
// @match        https://read.amazon.co.uk/sample/*
// @match        https://www.amazon.co.jp/*
// @match        https://www.amazon.com/*
// @run-at       document-start
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @connect      *
//
// --- AUTOMATIC VERSION DOWNLOAD AND UPDATE ---
// @updateURL    https://raw.githubusercontent.com/minh282906/tampermonkey-manga-tools/main/scripts/AmazonDownloader.user.js
// @downloadURL  https://raw.githubusercontent.com/minh282906/tampermonkey-manga-tools/main/scripts/AmazonDownloader.user.js
//
// --- AUTOMATIC LOADING FOR STANDALONE JSDELIVR INSTALLS ---
// @require      https://cdn.jsdelivr.net/gh/minh282906/tampermonkey-manga-tools@main/cores/PureZipWriter.js
// @require      https://cdn.jsdelivr.net/gh/minh282906/tampermonkey-manga-tools@main/cores/UniversalUI.js
// @require      https://cdn.jsdelivr.net/gh/minh282906/tampermonkey-manga-tools@main/cores/RouteWatcher.js
// @require      https://cdn.jsdelivr.net/gh/minh282906/tampermonkey-manga-tools@main/cores/MangaUtils.js
// ==/UserScript==

(function amazonKindleMangaUniversalDownloader() {
  'use strict';

  /* =========================================================================
   * SYSTEM CONFIGURATION
   * ========================================================================= */
  const CONFIG = {
    NAV_BATCH_SIZE: 6,     // Number of pages grouped by each createNavigationOptions call
    OPERATION_TIMEOUT: 60000 // Maximum timeout for decrypting one page (ms)
  };

  const WIN = typeof unsafeWindow === "undefined" ? window : unsafeWindow;
  const DOC = WIN.document;
  const sleep = ms => new Promise(resolve => WIN.setTimeout(resolve, ms));

  // 1. When on the parent page (www.amazon), wait for the ZIP file from the iframe and download it to disk!
  if (WIN.top === WIN.self && !WIN.location.hostname.includes('read.amazon')) {
    WIN.addEventListener('message', (e) => {
      if (e.data?.action === 'AMAZON_KINDLE_DOWNLOAD' && e.data.buffer) {
        const blob = new Blob([e.data.buffer], { type: 'application/zip' });
        const url = URL.createObjectURL(blob);
        const a = DOC.createElement('a');
        a.href = url;
        a.download = e.data.fileName;
        (DOC.body || DOC.documentElement).appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    });
    return; // Stop on the parent page; do not show extra UI!
  }

  const state = {
    running: false,
    ui: null,
    runtime: null,
    bookMetadata: null,
    totalImages: 0,
    detectedFormat: null,
    lastAsin: "",
    lastUrl: ""
  };

  /* =========================================================================
   * 1. STANDARD TWO-LAYER UNIVERSAL UI
   * ========================================================================= */
  function getUI() {
    if (state.ui) return state.ui;
    const createUI = window.createMangaDownloaderUI || globalThis.createMangaDownloaderUI;

    if (typeof createUI === "function" && DOC.body) {

      const isSample = WIN.location.pathname.includes('/sample/');
      const topOffset = isSample ? "110px" : "97px";


      const uiConfig = {
        storagePrefix: "amazon-dl",
        title: "Amazon",
        engine: "KINDLE WEB READER",
        themeColor: "#ED6C2D",
        themeBg: "#1c1917",
        titleColor: "#fdba74",
        btnBg: "#ED6C2D",
        btnColor: "#ffffff",
        topOffset: topOffset,
        onDownload: startDownload
      };

      state.ui = createUI(uiConfig);
      state.ui.setBusy(true);

      if (state.ui?.panel) {
        const titleEl = state.ui.panel.querySelector('[style*="font: 800 13px"], [style*="font:800 13px"]');
        if (titleEl) {
          titleEl.innerHTML = `
            <div style="all:initial;display:block;font:800 13px/1.2 system-ui,sans-serif;color:${uiConfig.titleColor};letter-spacing:0.2px;">${uiConfig.title}</div>
            <div style="all:initial;display:block;font:700 9px/1.2 system-ui,sans-serif;color:#94a3b8;text-transform:uppercase;letter-spacing:0.8px;margin-top:2px;">${uiConfig.engine}</div>
          `;
        }
      }
    }
    return state.ui;
  }

  /* =========================================================================
   * 2. STRING, URL & METADATA HELPERS
   * ========================================================================= */
  function getAsin() {
    try {
      const match = WIN.location.pathname.match(/\/(?:manga|sample)\/([A-Z0-9]{10})/i);
      if (match && match[1]) return match[1];
      const url = new URL(WIN.location.href);
      const qAsin = url.searchParams.get("asin");
      if (qAsin && /^[A-Z0-9]{10}$/i.test(qAsin)) return qAsin;
    } catch (e) {}
    return "AMAZON_MANGA";
  }

  function isEpisodeUrl() {
    return /\/(?:manga|sample)\/[A-Z0-9]{10}/i.test(WIN.location.pathname) || WIN.location.search.includes("asin=");
  }

  function cleanString(str) {
    if (!str) return "";
    return str
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .replace(/【(?!(?:フルカラー版|カラー版|完全版|特装版))[^】]*】/gi, '')
      .replace(/[\\/*?:"<>|]/g, '')
      .trim();
  }

  function getCleanTitle(metadata) {
    try {
      let bookTitle = metadata?.bookTitle || "";
      if (!bookTitle) {
        const titleEl = DOC.getElementById('readerChromeTitle') || DOC.querySelector('.kw-rd-chrome-book-title');
        if (titleEl && titleEl.textContent) bookTitle = titleEl.textContent;
      }
      if (!bookTitle) {
        let t = DOC.title || "";
        t = t.replace(/^Kindle\s*-\s*/i, '');
        bookTitle = t.split(/[|｜]/)[0].trim();
      }

      bookTitle = cleanString(bookTitle);

      // Automatically split the story title and volume/chapter number: 第...巻, 第...話, Vol..., Chapter...
      const m = bookTitle.match(/^(.*?)(?:[\s\u3000]+)((?:第\s*[0-9０-９一二三四五六七八九十百千万]+[巻話回].*)|(?:Vol|Volume|Chapter|Ch)\.?\s*\d+.*)$/i);
      if (m) {
        const s = cleanString(m[1]);
        const e = cleanString(m[2]);
        if (s && e) return `${s} - ${e}`;
      }

      if (bookTitle) return bookTitle;
    } catch (e) {}

    return `Kindle_${getAsin()}`;
  }

  /* =========================================================================
   * 3. REACT FIBER TRAVERSAL (LOCATE THE KARAMEL RUNTIME IN 0MS)
   * ========================================================================= */
  function findRuntime() {
    // Prioritize elements that actually contain Karamel's React Fiber
    const candidates = [
      DOC.getElementById('reader'),
      DOC.getElementById('renderer-container'),
      DOC.querySelector('.litb-reading-area'),
      DOC.getElementById('mainContainer'),
      DOC.getElementById('root')
    ].filter(Boolean);

    for (const root of candidates) {
      const fiberKey = Object.keys(root).find(name => name.startsWith('__reactContainer') || name.startsWith('__reactFiber'));
      if (!fiberKey) continue; // Skip elements without React Fiber and check the next one!

      const fiber = root?._reactRootContainer?._internalRoot?.current
                 || root?.[fiberKey]?.stateNode?.current
                 || root?.[fiberKey];

      if (!fiber) continue;

      const pending = [fiber];
      for (let count = 0; pending.length && count < 10000; count++) {
        const node = pending.pop();
        if (!node) continue;
        if (node.sibling) pending.push(node.sibling);
        if (node.child) pending.push(node.child);

        let hook = node.memoizedState;
        for (let index = 0; hook && index < 150; index++, hook = hook.next) {
          const reader = hook.memoizedState?.current;
          const factory = reader?.options?.bookProviderFactory;
          const controller = reader?.client?.options?.rendererController;

          if (reader && typeof factory?.get === 'function' &&
              typeof controller?.getRenderSettings === 'function' &&
              typeof controller?.createNavigationOptions === 'function' &&
              typeof reader.client?.getMetadata === 'function') {
            return { reader, factory, controller };
          }
        }
      }
    }
    return null;
  }

  function getEstimatedTotalPages(runtime) {
    try {
      const client = runtime?.reader?.client;
      if (client?.getManifest?.()?.bookType === 'FixedFormat') {
        const locations = client.getLocationMap?.()?.locations;
        if (Array.isArray(locations) && locations.length > 0) {
          const isSample = WIN.location.pathname.includes('/sample/');
          // Sample: subtract the final purchase HTML page to show exactly 37! Purchased: keep the original count!
          return isSample ? (locations.length - 1) : locations.length;
        }
      }
    } catch (e) {}
    return null;
  }

  /* =========================================================================
   * 4. EXTRACT IMAGE ID ARRAYS (BREADTH-FIRST SEARCH PRESERVES PAGE ORDER)
   * ========================================================================= */
  function extractImageReferences(page) {
    const refs = [];
    const queue = [page];

    while (queue.length) {
      const node = queue.shift();
      if (!node || typeof node !== 'object') continue;

      if (typeof node.imageReference === 'string') {
        if (/^resource\/[a-z0-9_.-]+$/i.test(node.imageReference)) {
          refs.push(node.imageReference);
        }
      }

      if (Array.isArray(node.children)) {
        queue.push(...node.children);
      }
    }
    return refs;
  }

  function withTimeout(promise, ms, errorMsg) {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = WIN.setTimeout(() => reject(new Error(errorMsg)), ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => WIN.clearTimeout(timer));
  }

  /* =========================================================================
   * 5. MAIN DOWNLOAD PROCESS (IN-MEMORY NATIVE DECRYPTION & ZERO-COPY ZIP)
   * ========================================================================= */
  async function startDownload() {
    if (state.running) return;
    const ui = getUI();

    const runtime = state.runtime || findRuntime();
    if (!runtime) {
      if (ui) ui.updateProgress({ status: "Error: Kindle reader runtime not found." });
      return;
    }

    state.running = true;
    if (ui) ui.setBusy(true);

    try {
      const { reader, factory, controller } = runtime;
      const { asin, revision } = reader.options;
      const metadata = await withTimeout(Promise.resolve(reader.client.getMetadata()), 15000, "Metadata read timed out.");

      const firstPos = metadata.firstPositionId;
      const lastPos = metadata.lastPositionId;
      if (!Number.isSafeInteger(firstPos) || !Number.isSafeInteger(lastPos) || firstPos < 0 || lastPos < firstPos) {
        throw new Error("Reader did not provide a valid position range.");
      }

      const totalEstimated = state.totalImages || getEstimatedTotalPages(runtime) || (lastPos - firstPos + 1);
      if (ui) ui.updateProgress({ completed: 0, total: totalEstimated, status: "Downloading..." });

      const ZipClass = window.PureZipWriter || globalThis.PureZipWriter;
      const Utils = window.MangaUtils || globalThis.MangaUtils;
      const zip = new ZipClass();

      // Attach an ASIN identifier file
      zip.addFile(`${asin}.txt`, new Uint8Array(0));

      const settings = { ...controller.getRenderSettings() };
      const seenRefs = new Set();
      let cursor = firstPos;
      let completed = 0;

      while (cursor <= lastPos) {
        const navigation = controller.createNavigationOptions(cursor, 0, 'Forward', CONFIG.NAV_BATCH_SIZE);
        let providers = null;

        try {
          providers = await withTimeout(
            factory.get(asin, revision, navigation, settings),
            CONFIG.OPERATION_TIMEOUT,
            `Timed out loading data packet at position ${cursor}.`
          );
        } catch (err) {
          throw new Error(`Could not load data at position ${cursor}: ${err?.message}`);
        }

        if (!Array.isArray(providers) || !providers.length) {
          break;
        }

        // Read the structure of each page in the batch
        const pagesData = await Promise.all(providers.map(async (provider) => ({
          provider,
          page: await withTimeout(provider.getPage(), 20000, "Timed out reading page information.")
        })));

        // Sort by startPositionId to preserve reading order 100%
        pagesData.sort((a, b) => (Number(a.page?.startPositionId) || 0) - (Number(b.page?.startPositionId) || 0));

        let end = cursor - 1;

        for (const { provider, page } of pagesData) {
          const refs = extractImageReferences(page);

          for (const ref of refs) {
            if (seenRefs.has(ref)) continue;
            seenRefs.add(ref);

            // Native decryption: Kindle runtime downloads from the CDN and decrypts via imageDecipher in RAM
            const blob = await withTimeout(
              provider.getImage(ref),
              CONFIG.OPERATION_TIMEOUT,
              `Timed out decrypting image ${ref}.`
            );

            if (!blob || blob.size === 0) {
              throw new Error(`Decrypted image ${ref} is empty.`);
            }

            const arrayBuffer = await blob.arrayBuffer();
            const uint8 = new Uint8Array(arrayBuffer);

            // Detect the actual extension through Magic Bytes (JPEG, PNG, WEBP)
            const ext = Utils.detectExt(arrayBuffer);

            completed++;
            zip.addFile(`${completed}.${ext}`, uint8);

            if (ui) {
              const displayTotal = Math.max(completed, totalEstimated);
              ui.updateProgress({
                completed,
                total: displayTotal,
                status: "Downloading..."
              });
            }
          }

          if (Number.isSafeInteger(page?.endPositionId)) {
            end = Math.max(end, page.endPositionId);
          }
        }

        if (end < cursor) {
          // Prevent an infinite loop if the reader cannot advance the position
          cursor += 1;
        } else {
          cursor = end + 1;
        }
      }

      if (completed === 0) {
        throw new Error("Could not decrypt any images in the book.");
      }

      if (ui) ui.updateProgress({ completed, total: completed, status: "Packaging ZIP file..." });
      await sleep(50);

      // Standard ZIP name: [Story Title] - [Volume Title].zip
      const finalTitle = getCleanTitle(metadata);
      const zipName = `${finalTitle}.zip`;
      const blob = zip.generateBlob();

      // If inside an iframe, send the byte array to the www.amazon parent page
      if (WIN.top !== WIN.self) {
        try {
          const buf = await blob.arrayBuffer();
          WIN.parent.postMessage({
            action: 'AMAZON_KINDLE_DOWNLOAD',
            buffer: buf,
            fileName: zipName
          }, '*');
        } catch (postErr) {
        }
      } else {
        // Purchased full-screen edition: download directly
        zip.download(zipName);
      }

      if (ui) {
        ui.updateProgress({ completed, total: completed, status: "Complete." });
        ui.setBusy(false);
      }
    } catch (err) {
      console.error("[amazon-dl] Download error:", err);
      if (ui) {
        ui.updateProgress({ status: "Error: " + (err?.message || err) });
      }
    } finally {
      state.running = false;
    }
  }

  /* =========================================================================
   * 6. INITIALIZATION & SPA ROUTE TRACKING
   * ========================================================================= */
  async function boot() {
    while (!DOC.body) await sleep(20);
    const ui = getUI();

    if (!isEpisodeUrl()) {
      if (ui?.panel) ui.panel.style.display = "none";
      return;
    }

    if (ui?.panel) {
      ui.panel.style.display = "block";
      ui.setBusy(true);
      ui.updateProgress({ completed: 0, total: 0, status: "Checking..." });
    }

    try {
      // 1. Poll for the React Fiber runtime and patiently wait for the first render
      let runtime = null;
      let metadata = null;

      for (let i = 0; i < 60; i++) {
        runtime = findRuntime();
        if (runtime?.reader?.client) {
          try {
            // Try to read metadata; if Kindle is not fully rendered, catch the error and keep waiting
            metadata = await runtime.reader.client.getMetadata();
            if (metadata && metadata.firstPositionId !== undefined) {
              break; // Render complete and metadata available!
            }
          } catch (metaErr) {
            // Ignore "Metadata is not available before rendering" while the page is being built
          }
        }
        await sleep(300);
      }

      if (!runtime || !metadata) {
        throw new Error("Kindle reader was not detected. Please wait for the book to finish loading.");
      }

      state.runtime = runtime;
      state.bookMetadata = metadata;
      const { reader, factory, controller } = runtime;
      const { asin, revision } = reader.options;

      // 2. Count estimated pages
      const totalEstimated = getEstimatedTotalPages(runtime) || (metadata.lastPositionId ? (metadata.lastPositionId - metadata.firstPositionId + 1) : 0);
      state.totalImages = totalEstimated;

      // 3. Inspect page 1's Magic Bytes through an in-memory native call
      const settings = { ...controller.getRenderSettings() };
      const navFirst = controller.createNavigationOptions(metadata.firstPositionId, 0, 'Forward', 1);
      const providers = await withTimeout(factory.get(asin, revision, navFirst, settings), 15000, "Timed out loading page 1.");

      let realExt = null;
      if (Array.isArray(providers) && providers.length > 0) {
        const page1 = await providers[0].getPage();
        const refs = extractImageReferences(page1);
        if (refs.length > 0) {
          const testBlob = await providers[0].getImage(refs[0]);
          if (testBlob && testBlob.size > 0) {
            const Utils = window.MangaUtils || globalThis.MangaUtils;
            const buf = await testBlob.slice(0, 32).arrayBuffer();
            realExt = Utils.detectExt(buf);
          }
        }
      }
      state.detectedFormat = realExt;

      if (ui) {
        ui.updateProgress({
          completed: 0,
          total: totalEstimated || 1,
          status: "Ready.",
          format: realExt
        });
        ui.setBusy(false);
      }
    } catch (err) {
      console.error("[amazon-dl] Boot error:", err);
      if (ui) {
        ui.updateProgress({ status: "Error: " + (err?.message || "Unable to load the page.") });
      }
    }
  }

  const watchRoute = window.initRouteWatcher || globalThis.initRouteWatcher;
  if (typeof watchRoute === "function") {
    watchRoute((newUrl) => {
      if (!isEpisodeUrl()) {
        const ui = getUI();
        if (ui?.panel) ui.panel.style.display = "none";
        state.runtime = null;
        state.bookMetadata = null;
        state.lastAsin = "";
        state.lastUrl = "";
        state.running = false;
        return;
      }

      const currentAsin = getAsin();
      if (state.lastAsin && state.lastAsin === currentAsin) return;

      state.lastUrl = newUrl;
      state.lastAsin = currentAsin;
      state.runtime = null;
      state.bookMetadata = null;
      state.running = false;

      const ui = getUI();
      if (ui) {
        ui.setBusy(true);
        ui.updateProgress({ completed: 0, total: 0, status: "Checking..." });
      }
      boot();
    });
  }

  boot();
})();
