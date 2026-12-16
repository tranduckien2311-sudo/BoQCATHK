/*
 * semantic_engine.js — Tìm kiếm ngữ nghĩa đa ngôn ngữ ngay trên trình duyệt (0 API)
 * Dùng Xenova/paraphrase-multilingual-MiniLM-L12-v2 (@xenova/transformers) + vector int8.
 * Gắn vào window.BoQCATHKSemantic. Tải lười (opt-in) khi người dùng bật chế độ Ngữ nghĩa.
 */
(function (global) {
  'use strict';

  var CACHE_NAME = 'boqcathk-semantic-v2';
  var TRANSFORMERS_CDN = 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2';

  var state = {
    ready: false,
    loading: false,
    error: null,
    extractor: null,
    meta: null,
    scales: null,
    shardViews: [], // [{ start, count, data: Int8Array }]
    initPromise: null
  };

  async function fetchCached(url, asType) {
    var cache = (typeof caches !== 'undefined') ? await caches.open(CACHE_NAME).catch(function () { return null; }) : null;
    if (cache) {
      var hit = await cache.match(url);
      if (hit) return asType === 'json' ? await hit.json() : await hit.arrayBuffer();
    }
    var res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status + ' (' + url + ')');
    var cloned = res.clone();
    var data = asType === 'json' ? await res.json() : await res.arrayBuffer();
    if (cache) cache.put(url, cloned).catch(function () {});
    return data;
  }

  async function init(onProgress) {
    if (state.ready) return true;
    if (state.initPromise) return state.initPromise;

    state.loading = true;
    state.error = null;
    var report = function (pct, label) {
      if (typeof onProgress === 'function') onProgress({ percent: pct, label: label });
    };

    state.initPromise = (async function () {
      try {
        report(5, 'Đang tải chỉ mục vector...');
        var meta = await fetchCached('./semantic_meta.json', 'json');
        var scalesBuf = await fetchCached('./' + meta.scales_file, 'bin');
        var scales = new Float32Array(scalesBuf);

        var shardViews = [];
        var totalShards = meta.shards.length;
        for (var i = 0; i < totalShards; i++) {
          var sh = meta.shards[i];
          report(10 + Math.round((i / Math.max(1, totalShards)) * 25),
            'Đang tải dữ liệu vector (' + (i + 1) + '/' + totalShards + ')...');
          var buf = await fetchCached('./' + sh.file, 'bin');
          shardViews.push({ start: sh.start, count: sh.count, data: new Int8Array(buf) });
        }

        report(40, 'Đang nạp mô hình ngôn ngữ đa ngữ (lần đầu ~115 MB, sẽ lưu Cache)...');
        var mod = await import(TRANSFORMERS_CDN);
        if (mod.env) {
          mod.env.allowLocalModels = false;
          mod.env.useBrowserCache = true;
        }

        var extractor = await mod.pipeline('feature-extraction', meta.model, {
          quantized: true,
          progress_callback: function (p) {
            if (p && typeof p.progress === 'number') {
              var pct = 40 + Math.round(p.progress * 0.58);
              report(Math.min(98, pct), 'Đang tải model AI cục bộ (' + Math.round(p.progress) + '%)...');
            }
          }
        });

        state.meta = meta;
        state.scales = scales;
        state.shardViews = shardViews;
        state.extractor = extractor;
        state.ready = true;
        state.loading = false;
        report(100, 'Sẵn sàng tìm kiếm ngữ nghĩa (0 API)');
        return true;
      } catch (err) {
        state.error = err && err.message ? err.message : String(err);
        state.loading = false;
        state.initPromise = null;
        throw err;
      }
    })();

    return state.initPromise;
  }

  async function embedQuery(text) {
    if (!state.ready || !state.extractor) throw new Error('Semantic engine chưa sẵn sàng');
    var out = await state.extractor(String(text || '').trim(), { pooling: 'mean', normalize: true });
    return out.data; // Float32Array(384)
  }

  async function searchVectors(queryText, options) {
    options = options || {};
    var scope = options.scope || 'all';
    var targetDocIds = options.targetDocIds || null; // Set hoặc object {docId: true}
    var topK = options.topK || 24;

    var qVec = await embedQuery(queryText);
    var meta = state.meta;
    var dim = meta.dim;
    var items = meta.items; // [g, b, d, k, i, p, s]
    var scales = state.scales;
    var shardViews = state.shardViews;

    var hasTarget = targetDocIds && Object.keys(targetDocIds).length > 0;
    var top = [];
    var minSim = 0.25;

    for (var si = 0; si < shardViews.length; si++) {
      var sh = shardViews[si];
      var arr = sh.data;
      var baseIdx = sh.start;
      for (var local = 0; local < sh.count; local++) {
        var idx = baseIdx + local;
        var it = items[idx];
        var g = it[0], b = it[1], d = it[2];

        if (hasTarget) {
          if (!targetDocIds[d]) continue;
        } else if (scope !== 'all') {
          if (scope === 'legal' && g !== 'legal') continue;
          if ((scope === 'procedures' || scope === 'mel' || scope === 'amp') && (g !== 'manual' || b !== scope)) continue;
        }

        var off = local * dim;
        var dot = 0;
        for (var j = 0; j < dim; j++) {
          dot += qVec[j] * arr[off + j];
        }
        var sim = (dot * scales[idx]) / 127.0;

        if (sim > minSim) {
          top.push({
            idx: idx,
            sim: sim,
            group: g,
            bucket: b,
            docId: d,
            kind: it[3],
            itemId: it[4] || null,
            page: it[5] || null,
            sectionId: it[6] || null
          });
          if (top.length > topK * 4) {
            top.sort(function (a, b) { return b.sim - a.sim; });
            top.length = topK;
            minSim = top[top.length - 1].sim;
          }
        }
      }
    }

    top.sort(function (a, b) { return b.sim - a.sim; });
    return top.slice(0, topK);
  }

  async function hybridSearch(queryText, bm25Result, options) {
    options = options || {};
    if (!state.ready || !global.BoQCATHKAssistant) return bm25Result;

    var scope = options.scope || 'all';
    var targetDocIds = {};
    (bm25Result.targetDocs || []).forEach(function (t) { targetDocIds[t.docId] = true; });

    var semHits = await searchVectors(queryText, {
      scope: scope,
      targetDocIds: targetDocIds,
      topK: 24
    });

    // Ánh xạ sang chunk thật của BoQCATHKAssistant._state.chunks để lấy snippet + citation
    var chunks = (global.BoQCATHKAssistant._state && global.BoQCATHKAssistant._state.chunks) || [];
    var chunkMap = new Map();
    for (var ci = 0; ci < chunks.length; ci++) {
      var ch = chunks[ci];
      var key = ch.docId + '::' + (ch.kind === 'page' ? ('p' + ch.page) : (ch.kind + ':' + ch.itemId));
      chunkMap.set(key, ch);
    }

    var RRF_K = 40;
    var fusedByKey = new Map();

    function hitKey(h) {
      return h.docId + '::' + (h.group === 'manual' ? ('p' + h.page) : (h.kind + ':' + h.itemId));
    }

    function addGroup(list, isManual) {
      (list || []).forEach(function (h, rank) {
        var k = hitKey(h);
        var entry = fusedByKey.get(k) || { hit: h, rrf: 0, semSim: 0, bm25Rank: rank + 1 };
        entry.rrf += 1.0 / (RRF_K + rank + 1);
        fusedByKey.set(k, entry);
      });
    }
    addGroup(bm25Result.legal, false);
    addGroup(bm25Result.manuals, true);

    var expanded = global.BoQCATHKAssistant.expandQuery(global.BoQCATHKAssistant.foldText(queryText), scope, queryText);
    var intents = bm25Result.intents || [];
    var domainTerms = expanded.filter(function (et) { return et.weight >= 0.5; }).map(function (et) { return et.term; });

    semHits.forEach(function (sh, rank) {
      var k = sh.docId + '::' + (sh.group === 'manual' ? ('p' + sh.page) : (sh.kind + ':' + sh.itemId));
      var existingEntry = fusedByKey.get(k);
      // Yêu cầu ngưỡng liên quan >= 60% (cosine >= 0.60) cho kết quả chỉ tìm bằng ngữ nghĩa
      // (không có trong BM25), đồng thời nếu câu có từ khóa chuyên ngành (vd DI, MEL, NDT, FOD...)
      // thì bắt buộc trang phải chứa ít nhất 1 từ khóa chuyên ngành đó để không kéo quy trình lạc đề lên #1.
      if (!existingEntry) {
        if (sh.sim < 0.60) return;
      } else {
        if (sh.sim < 0.45) return;
      }
      var ch = chunkMap.get(k);
      if (!ch) return;
      if (!existingEntry && domainTerms.length > 0) {
        var hay = (ch.fold || '') + ' ' + (ch.titleFold || '');
        var hasDomainMatch = domainTerms.some(function (t) {
          return global.BoQCATHKAssistant.phraseInText
            ? global.BoQCATHKAssistant.phraseInText(t, hay)
            : hay.indexOf(t) !== -1;
        });
        if (!hasDomainMatch) return;
      }

      // Phạt trang Preamble / TOC của MEL nếu không hỏi định nghĩa
      var semWeight = existingEntry ? 0.65 : 0.55;
      if ((scope === 'mel' || /mel/i.test(sh.docId || '')) && intents.indexOf('definition') === -1) {
        var head = (ch.fold || '').slice(0, 280);
        if (/\b00\s*-\s*preamble\b|\b00-07\s*-\s*definitions\b|\bpreliminary pages\b|\btable of contents\b|\bgeneral information\b/.test(head)) {
          semWeight = 0.15;
        }
      }

      var entry = existingEntry;
      if (!entry) {
        var rawText = String(ch.text || '').replace(/\s+/g, ' ').trim();
        var snip = rawText.length > 220 ? rawText.slice(0, 217) + '...' : rawText;
        var hit = {
          docId: ch.docId,
          group: ch.group,
          kind: ch.kind,
          itemId: ch.itemId,
          code: ch.code,
          title: ch.title,
          sectionTitle: ch.title,
          sectionTitleVi: ch.titleVi || '',
          titleVi: ch.titleVi || '',
          sectionId: ch.sectionId,
          page: ch.page,
          score: Math.round(sh.sim * 100) / 100,
          semSim: Math.round(sh.sim * 1000) / 1000,
          snippet: snip,
          citation: {
            docId: ch.docId, itemId: ch.itemId, code: ch.code,
            title: ch.title, page: ch.page, sectionId: ch.sectionId
          }
        };
        entry = { hit: hit, rrf: 0, semSim: sh.sim, bm25Rank: 999 };
      } else {
        entry.semSim = sh.sim;
        entry.hit.semSim = Math.round(sh.sim * 1000) / 1000;
      }
      entry.rrf += semWeight * (1.0 / (RRF_K + rank + 1)) + Math.max(0, sh.sim - 0.35) * 0.04;
      fusedByKey.set(k, entry);
    });

    var allEntries = Array.from(fusedByKey.values()).sort(function (a, b) { return b.rrf - a.rrf; });
    var limit = (scope === 'all' && !(bm25Result.targetDocs || []).length) ? 3 : 4;

    var legal = [];
    var manuals = [];
    var hasTargets = (bm25Result.targetDocs || []).length > 0;
    var manualDocCount = {};
    var deferredManuals = [];
    allEntries.forEach(function (e) {
      if (e.hit.group === 'legal' && (scope === 'all' || scope === 'legal' || hasTargets)) {
        if (legal.length < limit) legal.push(e.hit);
      } else if (e.hit.group === 'manual' && (scope !== 'legal' || hasTargets)) {
        if (manuals.length < limit) {
          if (hasTargets || !manualDocCount[e.hit.docId]) {
            manualDocCount[e.hit.docId] = 1;
            manuals.push(e.hit);
          } else {
            deferredManuals.push(e.hit);
          }
        }
      }
    });
    for (var di = 0; di < deferredManuals.length && manuals.length < limit; di++) {
      manuals.push(deferredManuals[di]);
    }
    if (manuals.length && typeof global.BoQCATHKAssistant.evaluateManualHitsByKeywordCount === 'function') {
      manuals = global.BoQCATHKAssistant.evaluateManualHitsByKeywordCount(manuals, expanded, {
        scope: scope,
        hasTargets: hasTargets
      });
    }

    return {
      query: bm25Result.query,
      queryToken: bm25Result.queryToken,
      intents: bm25Result.intents,
      targetDocs: bm25Result.targetDocs,
      directHits: bm25Result.directHits,
      legal: legal,
      manuals: manuals,
      groups: [
        { key: 'legal', label: 'Pháp quy', hits: legal },
        { key: 'manual', label: 'Quy trình nội bộ', hits: manuals }
      ],
      found: !!(bm25Result.directHits.length || legal.length || manuals.length),
      semanticUsed: true
    };
  }

  global.BoQCATHKSemantic = {
    init: init,
    embedQuery: embedQuery,
    searchVectors: searchVectors,
    hybridSearch: hybridSearch,
    isReady: function () { return state.ready; },
    isLoading: function () { return state.loading; },
    getError: function () { return state.error; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
