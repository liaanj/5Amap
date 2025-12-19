(() => {
  const APP_UTIL = window.__APP_UTIL__ || {};
  const APP_CONFIG = APP_UTIL.APP_CONFIG || window.__APP__ || {};
  const TILESERVER_ORIGIN = APP_UTIL.TILESERVER_ORIGIN || "";
  const TILESET_ID = APP_UTIL.TILESET_ID || "v3";

  // Below this zoom, only render waterways (lines) with `major=1` (set at slicing time).
  const WATER_MAJOR_ONLY_BELOW_ZOOM = Number(
    APP_CONFIG.waterMajorOnlyBelowZoom ??
      APP_CONFIG.waterLabelMajorUntilZoom ??
      APP_CONFIG.waterLabelWhitelistUntilZoom ??
      8
  );

  const nameExpr = ["coalesce", ["get", "name:latin"], ["get", "name"]];
  const majorExpr = ["any", ["==", ["get", "major"], 1], ["==", ["get", "major"], "1"]];
  const majorOnlyOpacityExpr = [
    "step",
    ["zoom"],
    ["case", majorExpr, 1, 0],
    WATER_MAJOR_ONLY_BELOW_ZOOM,
    1,
  ];

  const capitalNumExpr = ["to-number", ["get", "capital"], 0];
  const rankNumExpr = ["to-number", ["get", "rank"], 999];

  // 规则：
  // 1) 省会/首都等（capital<=4 且 >0）始终显示（通过单独图层 + ignore-placement/allow-overlap 实现）
  // 2) capital=5 的城市强制 rank=2（用于显示阈值与排序）
  const isCapitalLe4Expr = ["all", [">", capitalNumExpr, 0], ["<=", capitalNumExpr, 4]];
  const adjustedRankExpr = ["case", ["==", capitalNumExpr, 5], 2, rankNumExpr];

  // 不显示“社区/街道”等过细粒度地名（通常是 place=suburb/neighbourhood/... 或名称包含这些词）
  const hideSmallPlaceClassExpr = [
    "match",
    ["get", "class"],
    ["borough", "suburb", "quarter", "neighbourhood", "hamlet", "isolated_dwelling", "locality"],
    true,
    false,
  ];
  const hideSmallPlaceNameExpr = [
    "any",
    [">=", ["index-of", "社区", ["coalesce", ["get", "name:latin"], ""]], 0],
    [">=", ["index-of", "街道", ["coalesce", ["get", "name:latin"], ""]], 0],
  ];

  // 地名标签显示逻辑：effectiveRank = adjustedRank + capital
  const placeEffRankExpr = ["+", adjustedRankExpr, capitalNumExpr];
  const placeLabelOpacityExpr = [
    "step", ["zoom"],
    ["case", ["<=", placeEffRankExpr, 6], 1, 0],  // zoom < 6: 只显示首都+省会
    6, ["case", ["<=", placeEffRankExpr, 7], 1, 0],
    7, ["case", ["<=", placeEffRankExpr, 9], 1, 0],
    8, ["case", ["<=", placeEffRankExpr, 10], 1, 0],
    9, ["case", ["<=", placeEffRankExpr, 11], 1, 0],
    10, ["case", ["<=", placeEffRankExpr, 12], 1, 0],
    11, 1,
  ];

  // 地名文字大小
  const classExpr = ["get", "class"];
  const isCapitalExpr = isCapitalLe4Expr;
  const isCityNonCapitalExpr = ["all", ["==", classExpr, "city"], ["!", isCapitalExpr]];
  const isTownVillageNonCapitalExpr = [
    "all",
    ["any", ["==", classExpr, "town"], ["==", classExpr, "village"]],
    ["!", isCapitalExpr],
  ];
  const sizeAt = (normal, city, townVillage) => [
    "case",
    isTownVillageNonCapitalExpr,
    townVillage,
    isCityNonCapitalExpr,
    city,
    normal,
  ];
  const placeLabelSizeExpr = [
    "interpolate",
    ["linear"],
    ["zoom"],
    3, sizeAt(10, 9, 8.5),
    7, sizeAt(13, 11.5, 10.5),
    12, sizeAt(16, 14, 12.5),
  ];

  function buildBaseStyle(mode) {
    const isDark = mode === "dark";
    return {
      version: 8,
      name: isDark ? "Offline Dark" : "Offline Vector",
      glyphs: `${TILESERVER_ORIGIN}/fonts/{fontstack}/{range}.pbf`,
      sources: {
        china: {
          type: "vector",
          tiles: [`${TILESERVER_ORIGIN}/data/${TILESET_ID}/{z}/{x}/{y}.pbf`],
          minzoom: 0,
          maxzoom: 14,
        },
      },
      layers: [
        {
          id: "background",
          type: "background",
          paint: { "background-color": isDark ? "#0b1220" : "#ffffff" },
        },
        {
          id: "landcover",
          type: "fill",
          source: "china",
          "source-layer": "landcover",
          paint: {
            "fill-color": [
              "match",
              ["get", "class"],
              "wood", isDark ? "#0f2a24" : "#d8f3dc",
              "grass", isDark ? "#0f2a18" : "#e9f5db",
              "scrub", isDark ? "#152a1d" : "#eaf4f4",
              isDark ? "#101827" : "#eef2f7",
            ],
            "fill-opacity": isDark ? 0.6 : 0.75,
          },
        },
        {
          id: "landuse",
          type: "fill",
          source: "china",
          "source-layer": "landuse",
          paint: {
            "fill-color": [
              "match",
              ["get", "class"],
              "park", isDark ? "#0f2a24" : "#cdeac0",
              "residential", isDark ? "#141d2d" : "#f1f5f9",
              "industrial", isDark ? "#1b2233" : "#e2e8f0",
              isDark ? "#141d2d" : "#eef2f7",
            ],
            "fill-opacity": isDark ? 0.5 : 0.55,
          },
        },
        {
          id: "park",
          type: "fill",
          source: "china",
          "source-layer": "park",
          minzoom: 6,
          paint: {
            "fill-color": [
              "match",
              ["get", "class"],
              "national_park",
              isDark ? "#0a3d2e" : "#bbf7d0",
              "protected_area",
              isDark ? "#064e3b" : "#86efac",
              "nature_reserve",
              isDark ? "#064e3b" : "#a7f3d0",
              "attraction",
              isDark ? "#1f2a44" : "#dbeafe",
              "theme_park",
              isDark ? "#312e81" : "#ddd6fe",
              "zoo",
              isDark ? "#1f2937" : "#ffe4e6",
              "aquarium",
              isDark ? "#0f3d55" : "#cffafe",
              isDark ? "#0f2a24" : "#d1fae5",
            ],
            "fill-opacity": ["interpolate", ["linear"], ["zoom"], 6, 0.06, 8, isDark ? 0.16 : 0.2],
          },
        },
        {
          id: "park-outline",
          type: "line",
          source: "china",
          "source-layer": "park",
          minzoom: 6,
          paint: {
            "line-color": isDark ? "#10b981" : "#16a34a",
            "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.6, 10, 1.6],
            "line-opacity": ["interpolate", ["linear"], ["zoom"], 3, 0.55, 8, 0.9],
          },
        },
        {
          id: "water",
          type: "fill",
          source: "china",
          "source-layer": "water",
          paint: {
            "fill-color": isDark ? "#0b3b5a" : "#a5d8ff",
            "fill-opacity": isDark ? 0.75 : 0.9,
          },
        },
        {
          id: "waterway",
          type: "line",
          source: "china",
          "source-layer": "waterway",
          paint: {
            "line-color": isDark ? "#0e557c" : "#74c0fc",
            "line-width": ["interpolate", ["linear"], ["zoom"], 5, 0.6, 12, 1.6],
            "line-opacity": majorOnlyOpacityExpr,
          },
        },
        {
          id: "boundary",
          type: "line",
          source: "china",
          "source-layer": "boundary",
          paint: {
            "line-color": isDark ? "#374151" : "#9ca3af",
            "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.5, 10, 1.5],
            "line-dasharray": [3, 2],
            "line-opacity": 0.6,
          },
        },
        {
          id: "transportation",
          type: "line",
          source: "china",
          "source-layer": "transportation",
          // Railways are rendered in a dedicated toggleable layer ("railway").
          filter: ["all", ["!=", ["get", "class"], "rail"], ["!=", ["get", "class"], "transit"]],
          paint: {
            "line-color": [
              "match",
              ["get", "class"],
              "motorway", "#ffb347",
              "trunk", "#ffd699",
              "primary", "#ffe066",
              "secondary", isDark ? "#4b5563" : "#fff",
              "tertiary", isDark ? "#374151" : "#fff",
              isDark ? "#1f2937" : "#fff",
            ],
            "line-width": [
              "interpolate",
              ["exponential", 1.5],
              ["zoom"],
              4, ["match", ["get", "class"], "motorway", 1, "trunk", 0.8, "primary", 0.6, 0.3],
              8, ["match", ["get", "class"], "motorway", 2.5, "trunk", 2, "primary", 1.8, 1],
              12, ["match", ["get", "class"], "motorway", 6, "trunk", 5, "primary", 4, "secondary", 3, 2],
              16, ["match", ["get", "class"], "motorway", 14, "trunk", 12, "primary", 10, "secondary", 8, 5],
            ],
          },
        },
        // Railways (toggleable): highspeed vs conventional passenger, and hide freight-ish lines.
        // Note: "line-dasharray" cannot be data-driven, so we use multiple layers.
        {
          id: "railway-hsr",
          type: "line",
          source: "china",
          "source-layer": "transportation",
          minzoom: 4,
          filter: [
            "all",
            ["==", ["get", "class"], "rail"],
            ["==", ["get", "highspeed"], true],
            ["!", ["has", "service"]],
            ["!=", ["get", "traffic_mode"], "freight"],
            ["!=", ["get", "traffic_mode"], "freight_only"],
            ["!=", ["get", "usage"], "industrial"],
            ["!=", ["get", "passenger"], "no"],
          ],
          layout: {
            visibility: "none",
          },
          paint: {
            "line-color": isDark ? "#e5e7eb" : "#111827",
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 1.04, 8, 2.08, 12, 3.9, 14, 5.2],
            "line-opacity": ["interpolate", ["linear"], ["zoom"], 4, 0.65, 8, 0.85, 12, 0.95],
          },
        },
        {
          id: "railway-hsr-dash",
          type: "line",
          source: "china",
          "source-layer": "transportation",
          minzoom: 4,
          filter: [
            "all",
            ["==", ["get", "class"], "rail"],
            ["==", ["get", "highspeed"], true],
            ["!", ["has", "service"]],
            ["!=", ["get", "traffic_mode"], "freight"],
            ["!=", ["get", "traffic_mode"], "freight_only"],
            ["!=", ["get", "usage"], "industrial"],
            ["!=", ["get", "passenger"], "no"],
          ],
          layout: {
            visibility: "none",
          },
          paint: {
            "line-color": isDark ? "#0b1220" : "#ffffff",
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.65, 8, 1.43, 12, 2.86, 14, 3.9],
            "line-opacity": ["interpolate", ["linear"], ["zoom"], 4, 0.75, 8, 0.9, 12, 1],
            "line-dasharray": [8, 18],
          },
        },
        {
          id: "railway-conventional",
          type: "line",
          source: "china",
          "source-layer": "transportation",
          minzoom: 4,
          filter: [
            "all",
            ["==", ["get", "class"], "rail"],
            ["!=", ["get", "highspeed"], true],
            ["!", ["has", "service"]],
            ["!=", ["get", "traffic_mode"], "freight"],
            ["!=", ["get", "traffic_mode"], "freight_only"],
            ["!=", ["get", "usage"], "industrial"],
            ["!=", ["get", "passenger"], "no"],
          ],
          layout: {
            visibility: "none",
          },
          paint: {
            "line-color": isDark ? "#9ca3af" : "#6b7280",
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.78, 8, 1.56, 12, 2.86, 14, 3.9],
            "line-opacity": ["interpolate", ["linear"], ["zoom"], 4, 0.55, 8, 0.75, 12, 0.9],
          },
        },
        {
          id: "railway-transit",
          type: "line",
          source: "china",
          "source-layer": "transportation",
          minzoom: 8,
          filter: ["==", ["get", "class"], "transit"],
          layout: {
            visibility: "none",
          },
          paint: {
            "line-color": isDark ? "#94a3b8" : "#475569",
            "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.91, 12, 1.82, 14, 2.6],
            "line-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 12, 0.75, 14, 0.85],
            "line-dasharray": [1.2, 1.2],
          },
        },
        {
          id: "park-label",
          type: "symbol",
          source: "china",
          "source-layer": "park",
          minzoom: 8,
          layout: {
            "text-font": ["Noto Sans Regular"],
            "text-field": nameExpr,
            "text-size": ["interpolate", ["linear"], ["zoom"], 6, 11, 12, 14],
            "text-allow-overlap": false,
            "symbol-sort-key": [
              "case",
              ["==", ["get", "class"], "national_park"],
              30,
              ["==", ["get", "class"], "nature_reserve"],
              31,
              ["==", ["get", "class"], "protected_area"],
              32,
              32,
            ],
          },
          paint: {
            "text-color": isDark ? "#86efac" : "#166534",
            "text-halo-color": isDark ? "#0b1220" : "#f8fafc",
            "text-halo-width": 1.0,
            "text-opacity": ["interpolate", ["linear"], ["zoom"], 6, 0.75, 10, 1],
          },
        },
        {
          id: "scenic-poi-circle",
          type: "circle",
          source: "china",
          "source-layer": "scenic_poi",
          minzoom: 8,
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 2.6, 12, 4.2, 14, 5.2],
            "circle-color": [
              "match",
              ["get", "class"],
              "tourism",
              "#f97316",
              "historic",
              "#f59e0b",
              "natural",
              "#38bdf8",
              "waterway",
              "#60a5fa",
              "#9ca3af",
            ],
            "circle-stroke-color": isDark ? "#0b1220" : "#ffffff",
            "circle-stroke-width": 1.2,
            "circle-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.55, 10, 0.8],
          },
        },
        {
          id: "scenic-poi-label",
          type: "symbol",
          source: "china",
          "source-layer": "scenic_poi",
          minzoom: 9,
          layout: {
            "text-font": ["Noto Sans Regular"],
            "text-field": nameExpr,
            "text-size": ["interpolate", ["linear"], ["zoom"], 9, 10.5, 12, 13],
            "text-offset": [0, 1.0],
            "text-anchor": "top",
            "text-allow-overlap": false,
          },
          paint: {
            "text-color": isDark ? "#e2e8f0" : "#0f172a",
            "text-halo-color": isDark ? "#0b1220" : "#f8fafc",
            "text-halo-width": 1.0,
            "text-opacity": ["interpolate", ["linear"], ["zoom"], 9, 0.7, 11, 1],
          },
        },
        {
          id: "place-label",
          type: "symbol",
          source: "china",
          "source-layer": "place",
          filter: ["all", ["!", isCapitalLe4Expr], ["!", hideSmallPlaceClassExpr], ["!", hideSmallPlaceNameExpr]],
          layout: {
            "text-font": ["Noto Sans Regular"],
            "text-field": nameExpr,
            "text-size": placeLabelSizeExpr,
            "text-allow-overlap": false,
            "symbol-sort-key": adjustedRankExpr,
          },
          paint: {
            "text-color": isDark ? "#e2e8f0" : "#0f172a",
            "text-halo-color": isDark ? "#0b1220" : "#f8fafc",
            "text-halo-width": 1.0,
            "text-opacity": placeLabelOpacityExpr,
          },
        },
        {
          id: "water-label",
          type: "symbol",
          source: "china",
          "source-layer": "water_name",
          layout: {
            "text-font": ["Noto Sans Regular"],
            "text-field": nameExpr,
            "text-size": ["interpolate", ["linear"], ["zoom"], 5, 10, 10, 12],
          },
          paint: {
            "text-color": isDark ? "#93c5fd" : "#2563eb",
            "text-halo-color": isDark ? "#0b1220" : "#ffffff",
            "text-halo-width": 0.8,
            "text-opacity": majorOnlyOpacityExpr,
          },
        },
        {
          id: "place-label-capital",
          type: "symbol",
          source: "china",
          "source-layer": "place",
          filter: isCapitalLe4Expr,
          layout: {
            "text-font": ["Noto Sans Regular"],
            "text-field": nameExpr,
            "text-size": placeLabelSizeExpr,
            "text-allow-overlap": true,
            "text-ignore-placement": true,
            "symbol-sort-key": adjustedRankExpr,
          },
          paint: {
            "text-color": isDark ? "#e2e8f0" : "#0f172a",
            "text-halo-color": isDark ? "#0b1220" : "#f8fafc",
            "text-halo-width": 1.0,
            "text-opacity": 1,
          },
        },
      ],
    };
  }

  window.__MAP_STYLE__ = { buildBaseStyle };
})();
