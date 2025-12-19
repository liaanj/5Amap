(() => {
  const APP_UTIL = window.__APP_UTIL__ || {};
  const APP_CONFIG = APP_UTIL.APP_CONFIG || window.__APP__ || {};
  const IS_MOBILE =
    typeof APP_UTIL.IS_MOBILE === "boolean" ? APP_UTIL.IS_MOBILE : !!APP_CONFIG.isMobile;
  const IS_IOS =
    typeof APP_UTIL.IS_IOS === "boolean"
      ? APP_UTIL.IS_IOS
      : /iphone|ipad|ipod/i.test((navigator.userAgent || "").toLowerCase());
  const TILESERVER_ORIGIN = APP_UTIL.TILESERVER_ORIGIN || "";
  const TILESET_ID = APP_UTIL.TILESET_ID || "v3";
  const isDebugEnabled =
    typeof APP_UTIL.isDebugEnabled === "function" ? APP_UTIL.isDebugEnabled : () => false;
  const MAP_STYLE = window.__MAP_STYLE__ || {};
  const buildStyle = MAP_STYLE.buildBaseStyle || null;

  let map;
  let currentRequestController = null;
  let loadingTimer = null;
  let isDraggingMap = false;

  let railwayEnabled = false;
  let scenicGeojson = { type: "FeatureCollection", features: [] };

  let userLocationMarker = null;

  let hoverHideTimer = null;
  let hoverShowTimer = null;
  let detailTipLngLat = null;

  // Placeholder (avoid runtime ReferenceError); keep hook for future zoom-dependent label tweaks.
  function adjustPlaceLabelsZoom() {}

  function trackEvent(name, data) {
    if (window.umami && typeof window.umami.track === "function") {
      try {
        window.umami.track(name, data || {});
      } catch (_) {}
    }
  }

  function getRatingColor(rating) {
    if (!rating) return "#9ca3af";
    if (rating.includes("★★★★★")) return "#f22c2c";
    if (rating.includes("★★★★☆")) return "#ff9f06";
    if (rating.includes("★★★★")) return "#b3be0d";
    if (rating.includes("★★★☆")) return "#35d632";
    if (rating.includes("★★★")) return "#22c58c";
    if (rating.includes("★★☆")) return "#0ea5e9";
    if (rating.includes("★★")) return "#a8bddf";
    if (rating.includes("★")) return "#9ca3af";
    return "#9ca3af";
  }

  async function applyCoverageBounds() {
    if (!map) return;
    try {
      const res = await fetch(`${TILESERVER_ORIGIN}/data/${TILESET_ID}.json`, { cache: "no-store" });
      if (!res.ok) return;
      const tilejson = await res.json();
      const b = tilejson && tilejson.bounds;
      if (!Array.isArray(b) || b.length !== 4) return;
      const [minLon, minLat, maxLon, maxLat] = b.map(Number);
      if (![minLon, minLat, maxLon, maxLat].every((n) => Number.isFinite(n))) return;
      map.setMaxBounds([
        [minLon, minLat],
        [maxLon, maxLat],
      ]);
    } catch (_) {}
  }

  async function initMap() {
    if (!window.maplibregl) {
      alert("MapLibre 未加载：请确认 maplibre-gl.js 可访问（可改为本地静态文件）。");
      return;
    }
    if (typeof buildStyle !== "function") {
      alert("样式模块未加载：请确认 static/js/app_util.js 与 static/js/map_style.js 已正确引入。");
      return;
    }

    const initialStyle = buildStyle("vector");

    map = new maplibregl.Map({
      container: "mapContainer",
      style: initialStyle,
      center: [104.114129, 37.550339],
      zoom: 5,
      minZoom: 2,
      maxZoom: 14,
      attributionControl: false,
      renderWorldCopies: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");

    if (isDebugEnabled()) {
      map.showTileBoundaries = true;
      map.showCollisionBoxes = true;
      map.on("error", (e) => console.log("map error", e && e.error ? e.error : e));
    }

    map.on("dragstart", () => {
      isDraggingMap = true;
      if (!IS_MOBILE) hideDetailTip();
    });
    map.on("dragend", () => {
      isDraggingMap = false;
    });

    map.on("style.load", () => {
      ensureScenicLayers();
      if (railwayEnabled) ensureRailwayLayer(true);
      adjustPlaceLabelsZoom();
    });

    map.on("load", () => {
      applyCoverageBounds();
      ensureScenicLayers();
      wireMapReloadTriggers();
      bindControlEvents();
      loadScenicData();

      // 调试：实时监控省会的显示状态
      let lastLogTime = 0;
      function debugPlaces() {
        const now = Date.now();
        if (now - lastLogTime < 500) return; // 节流
        lastLogTime = now;

        const zoom = map.getZoom();

        // 查询当前视口内渲染的 place features
        const rendered = map.queryRenderedFeatures({ layers: ["place-label", "place-label-capital"] });

        // 找省会级别的城市 (capital=4)
        const capitals = rendered.filter(f => {
          const p = f.properties || {};
          return p.capital === 4 || p.capital === "4";
        });

        // 查询源数据中的省会
        const sourceFeatures = map.querySourceFeatures("china", { sourceLayer: "place" });
        const sourceCapitals = sourceFeatures.filter(f => {
          const p = f.properties || {};
          return p.capital === 4 || p.capital === "4";
        });

        console.log(`%c===== zoom: ${zoom.toFixed(2)} =====`, "color: blue; font-weight: bold");
        console.log(`源数据中的省会数量: ${sourceCapitals.length}`);
        console.log(`实际渲染的省会数量: ${capitals.length}`);

        if (sourceCapitals.length > 0) {
          console.log("源数据省会列表:");
          sourceCapitals.slice(0, 10).forEach(f => {
            const p = f.properties || {};
            const rank = p.rank ?? "无";
            const capital = p.capital ?? "无";
            const effRank = (p.capital === 5 && p.rank < 2 ? 2 : (p.rank || 999)) + (p.capital || 0);
            console.log(`  ${p.name}: rank=${rank}, capital=${capital}, effRank=${effRank}`);
          });
        }

        if (capitals.length > 0) {
          console.log("渲染的省会列表:");
          capitals.forEach(f => {
            const p = f.properties || {};
            console.log(`  ${p.name}: rank=${p.rank}, capital=${p.capital}`);
          });
        }

        // 找不显示的省会
        const renderedNames = new Set(capitals.map(f => f.properties?.name));
        const hidden = sourceCapitals.filter(f => !renderedNames.has(f.properties?.name));
        if (hidden.length > 0) {
          console.log(`%c未渲染的省会 (${hidden.length}个):`, "color: red");
          hidden.forEach(f => {
            const p = f.properties || {};
            const effRank = (p.capital === 5 && p.rank < 2 ? 2 : (p.rank || 999)) + (p.capital || 0);
            console.log(`  ${p.name}: rank=${p.rank}, capital=${p.capital}, effRank=${effRank}`);
          });
        }
      }

      map.on("zoomend", debugPlaces);
      map.on("moveend", debugPlaces);
      setTimeout(debugPlaces, 1000); // 延迟1秒初始调用
      console.log("省会调试已启用，缩放/移动地图查看状态");

      if (isDebugEnabled()) {
        console.log("Initial zoom:", map.getZoom().toFixed(2));
        map.on("zoomend", () => {
          console.log("Zoom:", map.getZoom().toFixed(2));
        });
      }

      // debug: click to inspect rendered features
      if (window.__debugPlaceClick) {
        map.on("click", (e) => {
          const features = map.queryRenderedFeatures(e.point);
          const placeFeatures = features.filter(
            (f) =>
              f.sourceLayer === "place" ||
              (f.layer && f.layer.id && String(f.layer.id).includes("place"))
          );
          if (placeFeatures.length > 0) {
            console.log(
              "Clicked place features:",
              placeFeatures.map((f) => ({
                layer: f.layer.id,
                sourceLayer: f.sourceLayer,
                properties: f.properties,
              }))
            );
          }

          const waterLabelFeatures = features.filter(
            (f) =>
              f &&
              (f.sourceLayer === "waterway" ||
                f.sourceLayer === "water_name" ||
                f.sourceLayer === "water") &&
              f.layer &&
              f.layer.type === "symbol"
          );
          if (waterLabelFeatures.length > 0) {
            console.log(
              "Clicked water label features:",
              waterLabelFeatures.map((f) => ({
                layer: f.layer.id,
                sourceLayer: f.sourceLayer,
                properties: f.properties,
              }))
            );
          }

          const waterwayLineFeatures = features.filter(
            (f) => f && f.sourceLayer === "waterway" && f.layer && f.layer.type === "line"
          );
          if (waterwayLineFeatures.length > 0) {
            console.log(
              "Clicked waterway line features:",
              waterwayLineFeatures.map((f) => ({
                layer: f.layer.id,
                sourceLayer: f.sourceLayer,
                properties: f.properties,
              }))
            );
          }
        });
      }

      trackEvent("page_loaded", {
        path: window.location.pathname,
        device: IS_MOBILE ? "mobile" : "desktop",
      });
    });
  }

  function ensureScenicLayers() {
    if (!map || !map.isStyleLoaded()) return;

    if (!map.getSource("scenic")) {
      map.addSource("scenic", {
        type: "geojson",
        data: scenicGeojson,
      });
    } else {
      map.getSource("scenic").setData(scenicGeojson);
    }

    if (!map.getLayer("scenic-circle")) {
      map.addLayer({
        id: "scenic-circle",
        type: "circle",
        source: "scenic",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 5, 8, 8, 12, 12, 14, 14],
          "circle-color": ["get", "color"],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
          "circle-opacity": 0.9,
        },
      });
    }

    if (IS_MOBILE && !map.getLayer("scenic-label")) {
      map.addLayer({
        id: "scenic-label",
        type: "symbol",
        source: "scenic",
        minzoom: 7,
        layout: {
          "text-field": ["get", "shortName"],
          "text-size": 10,
          "text-offset": [0, 1.1],
          "text-anchor": "top",
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#111827",
          "text-halo-color": "rgba(255,255,255,0.85)",
          "text-halo-width": 1,
        },
      });
    }

    bindScenicEvents();
  }

  let scenicEventsBound = false;
  const onScenicClick = (e) => {
    const f = e.features && e.features[0];
    if (!f) return;
    const p = f.properties || {};
    const item = {
      name: p.name || "",
      city: p.city || "",
      rating: p.rating || "",
      lng: Number(p.lng),
      lat: Number(p.lat),
      type: p.type || "",
      feature: p.feature || "",
      price: p.price || "",
      duration: p.duration || "",
      tags: p.tags || "",
    };

    trackEvent("scenic_click", {
      name: item.name,
      city: item.city || "",
      rating: item.rating || "",
      lng: item.lng,
      lat: item.lat,
      device: IS_MOBILE ? "mobile" : "desktop",
    });

    if (IS_MOBILE) {
      showDetailTip(item, e.lngLat);
    } else {
      const url = `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(item.name)}`;
      window.open(url, "_blank");
    }
  };

  const onScenicMouseMove = (e) => {
    if (IS_MOBILE) return;
    if (isDraggingMap) return;
    const f = e.features && e.features[0];
    if (!f) return;
    const p = f.properties || {};
    const item = {
      name: p.name || "",
      city: p.city || "",
      rating: p.rating || "",
      lng: Number(p.lng),
      lat: Number(p.lat),
      type: p.type || "",
      feature: p.feature || "",
      price: p.price || "",
      duration: p.duration || "",
      tags: p.tags || "",
    };

    if (hoverHideTimer) {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = null;
    }
    if (hoverShowTimer) {
      clearTimeout(hoverShowTimer);
      hoverShowTimer = null;
    }
    hoverShowTimer = setTimeout(() => {
      showDetailTip(item, e.lngLat);
    }, 220);
  };

  const onScenicMouseLeave = () => {
    if (IS_MOBILE) return;
    if (hoverShowTimer) {
      clearTimeout(hoverShowTimer);
      hoverShowTimer = null;
    }
    hoverHideTimer = setTimeout(() => {
      hideDetailTip();
      hoverHideTimer = null;
    }, 200);
  };

  function bindScenicEvents() {
    if (!map || scenicEventsBound) return;
    if (!map.getLayer("scenic-circle")) return;

    scenicEventsBound = true;
    map.on("click", "scenic-circle", onScenicClick);
    map.on("mousemove", "scenic-circle", onScenicMouseMove);
    map.on("mouseleave", "scenic-circle", onScenicMouseLeave);
    map.on("mouseenter", "scenic-circle", () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", "scenic-circle", () => {
      map.getCanvas().style.cursor = "";
    });
  }

  function ensureRailwayLayer(enable) {
    railwayEnabled = !!enable;
    if (!map || !map.isStyleLoaded()) return;

    // Prefer local vector railways (offline, no CORS); fallback to OpenRailwayMap raster overlay.
    const vectorRailLayerIds = ["railway-hsr", "railway-hsr-dash", "railway-conventional", "railway-transit"];
    const hasVectorRail = vectorRailLayerIds.some((id) => map.getLayer(id));
    if (hasVectorRail) {
      const vis = railwayEnabled ? "visible" : "none";
      vectorRailLayerIds.forEach((id) => {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", vis);
      });
      return;
    }

    if (!railwayEnabled) {
      if (map.getLayer("railway")) map.removeLayer("railway");
      if (map.getSource("railway")) map.removeSource("railway");
      return;
    }

    if (!map.getSource("railway")) {
      map.addSource("railway", {
        type: "raster",
        tiles: ["https://{a,b,c}.tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png"],
        tileSize: 256,
      });
    }
    if (!map.getLayer("railway")) {
      map.addLayer({
        id: "railway",
        type: "raster",
        source: "railway",
        paint: { "raster-opacity": 0.7 },
      });
    }
  }

  function switchBasemap(type) {
    if (!map) return;
    if (type === "satellite") {
      map.setStyle(buildStyle("dark"));
      return;
    }
    map.setStyle(buildStyle("vector"));
  }

  function debounceLoad() {
    if (loadingTimer) clearTimeout(loadingTimer);
    loadingTimer = setTimeout(loadScenicData, 800);
  }

  function wireMapReloadTriggers() {
    map.on("moveend", debounceLoad);
    map.on("zoomend", debounceLoad);
  }

  async function loadScenicData() {
    if (!map) return;
    const rating = document.getElementById("ratingSelect").value;
    const bounds = map.getBounds();
    const sw = bounds.getSouthWest();
    const ne = bounds.getNorthEast();

    try {
      const params = new URLSearchParams({
        星级: rating || "",
        minLng: sw.lng,
        minLat: sw.lat,
        maxLng: ne.lng,
        maxLat: ne.lat,
        limit: "10000",
      });

      if (currentRequestController) currentRequestController.abort();
      currentRequestController = new AbortController();

      const url = `/api/景区数据?${params.toString()}`;
      const response = await fetch(url, { signal: currentRequestController.signal });
      const result = await response.json();

      if (result.error) {
        alert("数据加载失败: " + result.error);
        return;
      }

      updateScenicSource(result.data || []);
    } catch (error) {
      if (error.name !== "AbortError") {
        console.error("加载数据失败:", error);
      }
    }
  }

  function updateScenicSource(dataList) {
    scenicGeojson = {
      type: "FeatureCollection",
      features: (dataList || []).map((item) => {
        const key = `${item.lng},${item.lat},${item.name}`;
        let shortName = item.name || "";
        if (item.city && shortName.startsWith(item.city)) {
          shortName = shortName.substring(item.city.length);
        }
        return {
          type: "Feature",
          id: key,
          geometry: { type: "Point", coordinates: [item.lng, item.lat] },
          properties: {
            key,
            name: item.name || "",
            province: item.province || "",
            city: item.city || "",
            rating: item.rating || "",
            lng: item.lng,
            lat: item.lat,
            type: item.type || "",
            feature: item.feature || "",
            price: item.price || "",
            duration: item.duration || "",
            tags: item.tags || "",
            color: getRatingColor(item.rating),
            shortName,
          },
        };
      }),
    };

    if (map && map.getSource("scenic")) {
      map.getSource("scenic").setData(scenicGeojson);
    }
  }

  function ratingChangeRefresh() {
    if (currentRequestController) currentRequestController.abort();
    scenicGeojson = { type: "FeatureCollection", features: [] };
    if (map && map.getSource("scenic")) {
      map.getSource("scenic").setData(scenicGeojson);
    }
    loadScenicData();
  }

  function updateDetailPopupPosition() {
    if (!detailTipLngLat) return;
    const popup = document.getElementById("detailPopup");
    if (!popup.classList.contains("show")) return;
    const containerPoint = map.project(detailTipLngLat);
    popup.style.left = containerPoint.x - 100 + "px";
    popup.style.top = containerPoint.y - 15 + "px";
  }

  function showDetailTip(item, lngLat) {
    if (hoverHideTimer) {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = null;
    }
    if (hoverShowTimer) {
      clearTimeout(hoverShowTimer);
      hoverShowTimer = null;
    }
    hideDetailTip();

    const popup = document.getElementById("detailPopup");
    const containerPoint = map.project(lngLat);

    let html = `<div class="detail-content">
        <div class="detail-header">
            <div class="detail-title">${item.name}</div>
        </div>
        <div class="detail-body">`;

    if (item.rating) {
      html += `<div class="detail-item"><span class="detail-icon">⭐</span> <span>星级: ${item.rating}</span></div>`;
    }
    if (item.type) {
      html += `<div class="detail-item"><span class="detail-icon">🏞️</span> <span>类型: ${item.type}</span></div>`;
    }
    if (item.feature) {
      html += `<div class="detail-item"><span class="detail-icon">🎨</span> <span>特色: ${item.feature}</span></div>`;
    }
    if (item.price) {
      html += `<div class="detail-item"><span class="detail-icon">💰</span> <span>门票: ${item.price}元</span></div>`;
    }
    if (item.duration) {
      html += `<div class="detail-item"><span class="detail-icon">⏱️</span> <span>时长: ${item.duration}</span></div>`;
    }
    if (item.tags) {
      html += `<div class="detail-item"><span class="detail-icon">🏷️</span> <span>标签: ${item.tags}</span></div>`;
    }
    html += `</div>`;

    if (IS_MOBILE) {
      const escapedName = String(item.name).replace(/'/g, "\\'").replace(/\"/g, "&quot;");
      html += `<div class="detail-footer">
                  <div class="detail-button">
                      <button onclick="window.openXiaohongshu('${escapedName}'); event.stopPropagation();">
                          📖 在小红书查看
                      </button>
                  </div>
              </div>`;
    }
    html += `</div>`;

    popup.innerHTML = html;
    popup.style.left = containerPoint.x - 100 + "px";
    popup.style.top = containerPoint.y - 15 + "px";
    popup.classList.add("show");

    detailTipLngLat = lngLat;

    if (IS_MOBILE) {
      setTimeout(() => {
        map.on("click", hideDetailTip);
      }, 100);
      map.on("move", updateDetailPopupPosition);
      map.on("zoom", updateDetailPopupPosition);
      map.on("drag", updateDetailPopupPosition);
    }
  }

  function hideDetailTip() {
    const popup = document.getElementById("detailPopup");
    popup.classList.remove("show");
    setTimeout(() => {
      if (!popup.classList.contains("show")) popup.innerHTML = "";
    }, 200);

    detailTipLngLat = null;

    if (IS_MOBILE && map) {
      map.off("click", hideDetailTip);
      map.off("move", updateDetailPopupPosition);
      map.off("zoom", updateDetailPopupPosition);
      map.off("drag", updateDetailPopupPosition);
    }
  }

  window.openXiaohongshu = function (keyword) {
    trackEvent("open_xiaohongshu", {
      keyword: keyword,
      device: IS_MOBILE ? "mobile" : "desktop",
    });

    const encoded = encodeURIComponent(keyword);
    const appUrl = `xhsdiscover://search/result?keyword=${encoded}`;
    const webUrl = `https://www.xiaohongshu.com/search_result?keyword=${encoded}`;

    if (IS_IOS) {
      const start = Date.now();
      window.location.href = appUrl;
      setTimeout(function () {
        if (Date.now() - start < 1600) {
          window.open(webUrl, "_blank");
        }
      }, 1500);
    } else {
      const iframe = document.createElement("iframe");
      iframe.style.display = "none";
      iframe.src = appUrl;
      document.body.appendChild(iframe);
      setTimeout(() => {
        try {
          document.body.removeChild(iframe);
        } catch (_) {}
      }, 1000);
    }
  };

  function enhanceSelect(selectId) {
    const select = document.getElementById(selectId);
    if (!select) return;
    const wrapper = select.parentElement;
    if (!wrapper || !wrapper.classList.contains("custom-select-wrapper")) return;

    const menu = document.createElement("div");
    menu.className = "custom-select-menu";

    Array.from(select.options).forEach((option) => {
      const item = document.createElement("div");
      item.className = "custom-select-option";
      item.dataset.value = option.value;
      item.textContent = option.textContent;
      if (option.selected) item.classList.add("active");
      menu.appendChild(item);
    });

    wrapper.appendChild(menu);

    function setValue(value) {
      if (select.value !== value) {
        select.value = value;
        const evt = new Event("change", { bubbles: true });
        select.dispatchEvent(evt);
      }
      Array.from(menu.children).forEach((el) => {
        el.classList.toggle("active", el.dataset.value === value);
      });
    }

    wrapper.addEventListener("click", function (e) {
      if (e.target.classList.contains("custom-select-option")) return;
      wrapper.classList.toggle("open");
    });

    menu.addEventListener("click", function (e) {
      const optEl = e.target.closest(".custom-select-option");
      if (!optEl) return;
      const value = optEl.dataset.value;
      setValue(value);
      wrapper.classList.remove("open");
    });

    document.addEventListener("click", function (e) {
      if (!wrapper.contains(e.target)) {
        wrapper.classList.remove("open");
      }
    });

    setValue(select.value || (select.options[0] && select.options[0].value));
  }

  function bindControlEvents() {
    const basemapSelect = document.getElementById("basemapSelect");
    const railwayToggle = document.getElementById("railwayToggle");
    const ratingSelect = document.getElementById("ratingSelect");

    if (basemapSelect) {
      basemapSelect.addEventListener("change", function () {
        switchBasemap(this.value);
        trackEvent("basemap_change", {
          basemap: this.value,
          device: IS_MOBILE ? "mobile" : "desktop",
        });
      });
    }

    if (railwayToggle) {
      railwayToggle.addEventListener("change", function () {
        ensureRailwayLayer(this.checked);
        trackEvent("railway_toggle", {
          enabled: this.checked,
          device: IS_MOBILE ? "mobile" : "desktop",
        });
      });
    }

    if (ratingSelect) {
      ratingSelect.addEventListener("change", function () {
        ratingChangeRefresh();
        trackEvent("rating_filter_change", {
          rating: this.value || "all",
          device: IS_MOBILE ? "mobile" : "desktop",
        });
      });
    }

    enhanceSelect("basemapSelect");
    enhanceSelect("ratingSelect");

    wireFullscreenAndHelp();
  }

  function wireFullscreenAndHelp() {
    const fullscreenBtn = document.getElementById("fullscreenBtn");

    function isFullscreen() {
      return (
        document.fullscreenElement ||
        document.webkitFullscreenElement ||
        document.mozFullScreenElement ||
        document.msFullscreenElement
      );
    }

    function toggleFullscreen() {
      const elem = document.documentElement;
      if (!isFullscreen()) {
        if (elem.requestFullscreen) elem.requestFullscreen();
        else if (elem.webkitRequestFullscreen) elem.webkitRequestFullscreen();
        else if (elem.mozRequestFullScreen) elem.mozRequestFullScreen();
        else if (elem.msRequestFullscreen) elem.msRequestFullscreen();
      } else {
        if (document.exitFullscreen) document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
        else if (document.mozCancelFullScreen) document.mozCancelFullScreen();
        else if (document.msExitFullscreen) document.msExitFullscreen();
      }
    }

    function updateFullscreenButtonVisibility() {
      if (!fullscreenBtn) return;
      const fullscreen = isFullscreen();
      const availWidth = (window.screen && (window.screen.availWidth || window.screen.width)) || window.innerWidth;
      const availHeight =
        (window.screen && (window.screen.availHeight || window.screen.height)) || window.innerHeight;
      const nearFullWindow = window.innerWidth >= availWidth * 0.95 && window.innerHeight >= availHeight * 0.95;

      const legendContainer = document.querySelector(".bottom-panel-container");
      if (legendContainer) {
        legendContainer.style.display = fullscreen ? "none" : "";
      }

      fullscreenBtn.style.display = fullscreen || nearFullWindow ? "none" : "flex";
    }

    if (fullscreenBtn) {
      fullscreenBtn.addEventListener("click", toggleFullscreen);
      updateFullscreenButtonVisibility();
      window.addEventListener("resize", updateFullscreenButtonVisibility);
      document.addEventListener("fullscreenchange", updateFullscreenButtonVisibility);
      document.addEventListener("webkitfullscreenchange", updateFullscreenButtonVisibility);
      document.addEventListener("mozfullscreenchange", updateFullscreenButtonVisibility);
      document.addEventListener("MSFullscreenChange", updateFullscreenButtonVisibility);
    }

    const helpBtn = document.getElementById("helpBtn");
    const helpOverlay = document.getElementById("helpOverlay");
    const helpContent = document.getElementById("helpContent");
    const helpCloseBtn = document.getElementById("helpCloseBtn");

    function fillHelpContent() {
      if (!helpContent) return;
      if (IS_MOBILE) {
        helpContent.innerHTML = `
            <ol class="welcome-steps">
                <li><strong>分屏使用：</strong>将此网页与小红书 App 通过手机分屏功能分别打开。</li>
                <li><strong>查看景区：</strong>点击地图上的景区圆点，弹出详情卡片，点击「在小红书查看」可跳转 App。</li>
                <li><strong>定位：</strong>点击左下角「📍」按钮，可将地图移动到你的当前位置。</li>
            </ol>
        `;
      } else {
        helpContent.innerHTML = `
            <ol class="welcome-steps">
                <li><strong>打开分屏：</strong>在 Edge 等浏览器中使用「分屏」功能，将左侧地图和右侧小红书并排放置。</li>
                <li><strong>打开小红书：</strong>在右侧搜索并打开小红书网页版，并登录账号。</li>
                <li><strong>浏览地图：</strong>左侧可以通过星级筛选、铁路开关等控制视图，拖动 / 缩放地图查看不同区域。</li>
                <li><strong>查看详情：</strong>将鼠标停在景区圆点上可以查看详情，点击则在小红书中搜索该景区。</li>
                <li><strong>定位：</strong>点击左下角「📍」按钮，可将地图移动到你的当前位置。</li>
            </ol>
        `;
      }
    }

    function openHelp() {
      if (!helpOverlay) return;
      fillHelpContent();
      helpOverlay.classList.add("show");
    }

    function closeHelp() {
      if (!helpOverlay) return;
      helpOverlay.classList.remove("show");
    }

    if (helpBtn && helpOverlay) {
      helpBtn.addEventListener("click", openHelp);
      if (helpCloseBtn) helpCloseBtn.addEventListener("click", closeHelp);
      helpOverlay.addEventListener("click", function (e) {
        if (e.target === helpOverlay) closeHelp();
      });
    }

    const locateBtn = document.getElementById("locateBtn");

    function ensureUserLocationMarker(lngLat) {
      if (!map) return;
      if (!userLocationMarker) {
        const el = document.createElement("div");
        el.className = "user-location-marker";
        userLocationMarker = new maplibregl.Marker({ element: el }).setLngLat(lngLat).addTo(map);
      } else {
        userLocationMarker.setLngLat(lngLat);
      }
    }

    function geolocateOnce() {
      if (!map) return;
      if (!locateBtn) return;

      if (!("geolocation" in navigator)) {
        alert("当前浏览器不支持定位（Geolocation）。");
        return;
      }

      const host = String(window.location && window.location.hostname ? window.location.hostname : "");
      const isLocalhost = host === "localhost" || host === "127.0.0.1";
      if (!window.isSecureContext && !isLocalhost) {
        alert("浏览器定位通常需要 HTTPS（或 localhost）才能使用。");
        return;
      }

      locateBtn.disabled = true;

      navigator.geolocation.getCurrentPosition(
        (pos) => {
          locateBtn.disabled = false;
          const c = (pos && pos.coords) || {};
          const lng = Number(c.longitude);
          const lat = Number(c.latitude);
          if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
            alert("定位成功，但返回的经纬度无效。");
            return;
          }

          const lngLat = [lng, lat];
          ensureUserLocationMarker(lngLat);

          const targetZoom = Math.max(map.getZoom() || 0, 12);
          map.flyTo({ center: lngLat, zoom: targetZoom, speed: 1.2, essential: true });

          trackEvent("geolocate_success", {
            lng,
            lat,
            accuracy: Number.isFinite(Number(c.accuracy)) ? Math.round(Number(c.accuracy)) : undefined,
            device: IS_MOBILE ? "mobile" : "desktop",
          });
        },
        (err) => {
          locateBtn.disabled = false;
          let msg = "定位失败。";
          const code = err && typeof err.code === "number" ? err.code : 0;
          if (code === 1) msg = "定位失败：你拒绝了定位权限。";
          else if (code === 2) msg = "定位失败：无法获取当前位置（可能是网络/信号原因）。";
          else if (code === 3) msg = "定位失败：请求超时，请重试。";
          alert(msg);

          trackEvent("geolocate_error", {
            code,
            message: err && err.message ? String(err.message) : "",
            device: IS_MOBILE ? "mobile" : "desktop",
          });
        },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
      );
    }

    if (locateBtn) {
      locateBtn.addEventListener("click", geolocateOnce);
    }
  }

  window.addEventListener("load", () => {
    initMap().catch((e) => console.error(e));
  });
})();
