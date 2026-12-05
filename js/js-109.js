// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-green; icon-glyph: bus-alt;
this.name = "BusGo";
this.widget_ID = "js-109";
this.version = "v3.0";

let installation, showMRTLines, showLoadingAndFetchData;
await CheckKu();
await installation(this.widget_ID, this.version);

const fm = FileManager.local();

const apiUrls = {
  busRoutes:
    "https://datamall2.mytransport.sg/ltaodataservice/BusRoutes?$skip=",
  busServices:
    "https://datamall2.mytransport.sg/ltaodataservice/BusServices?$skip=",
  busStops: "https://datamall2.mytransport.sg/ltaodataservice/BusStops?$skip=",
  BusArrival:
    "https://datamall2.mytransport.sg/ltaodataservice/v3/BusArrival?BusStopCode=",
  MrtUrl: "https://transport.nestia.com/api/v4.5/stations-for-sync?",
  TimetableUrl: "https://transport.nestia.com/api/v4.5/stations/"
};

const maxSkip = { busRoutes: 26000, busServices: 1000, busStops: 5500 };

const cachePaths = {
  busRoutes: fm.joinPath(fm.documentsDirectory(), "busRoutesCache.json"),
  busServices: fm.joinPath(fm.documentsDirectory(), "busServicesCache.json"),
  busStops: fm.joinPath(fm.documentsDirectory(), "busStopsCache.json"),
  mrtMap: fm.joinPath(fm.documentsDirectory(), "subway-map.json"),
  timeTable: fm.joinPath(fm.documentsDirectory(), "station-timetable.json")
};

async function checkAndFetchData(forceUpdate = false) {
  let tasksToUpdate = [];

  if (forceUpdate) {
    tasksToUpdate = Object.keys(cachePaths);
    console.log("⚠️ 强制更新模式：正在更新所有数据");
  } else {
    for (const key in cachePaths) {
      if (!fm.fileExists(cachePaths[key])) {
        console.log(`[${key}] 缓存不存在，需要更新`);
        tasksToUpdate.push(key);
      } else {
        console.log(`[${key}] 缓存有效`);
      }
    }
  }

  if (tasksToUpdate.length > 0) {
    await showLoadingAndFetchData(
      tasksToUpdate,
      null,
      fetchAllData,
      fm,
      updateTimeCachePath
    );
  }
}

const headers = {
  AccountKey: atob("WFhQZ2RyNVFTZGlGZUROaGdoR0dydz09"),
  Accept: "application/json"
};

async function fetchAndCacheData(apiKey) {
  const apiUrl = apiUrls[apiKey],
    cachePath = cachePaths[apiKey],
    max = maxSkip[apiKey];

  try {
    let allData = [];
    for (let skip = 0; skip <= max; skip += 500) {
      console.log(`Fetching ${apiKey}, skip=${skip}...`);
      const req = new Request(apiUrl + skip);
      req.headers = headers;
      const data = await req.loadJSON();
      if (data.value) allData = allData.concat(data.value);
    }
    fm.writeString(cachePath, JSON.stringify(allData));
    console.log(`Saved ${allData.length} records to ${cachePath}`);
  } catch (error) {
    console.error(`Failed to fetch ${apiKey}: ${error}`);
    throw error;
  }
}

async function fetchAndCacheMrtMap() {
  const req = new Request(apiUrls.MrtUrl);
  try {
    const raw = await req.loadJSON();
    fm.writeString(cachePaths.mrtMap, JSON.stringify(raw));
  } catch (e) {
    console.error("下载 subway-map.json 失败：", e);
    throw e;
  }
}

function formatTimeStr(t) {
  if (!t || typeof t !== "string" || !t.includes(":")) return t;
  const [h, m] = t.split(":").map(n => n.trim());
  if (isNaN(h) || isNaN(m)) return t;
  return `${h.padStart(2, "0")}:${m.padStart(2, "0")}`;
}

async function fetchAndCacheTimeTable() {
  try {
    const mrtMap = JSON.parse(fm.readString(cachePaths.mrtMap));
    const stations = [];
    for (const line of mrtMap) {
      if (Array.isArray(line.stations)) {
        stations.push(...line.stations);
      }
    }
    const uniqueStations = [];
    const seenIds = new Set();
    for (const station of stations) {
      if (!seenIds.has(station.id)) {
        seenIds.add(station.id);
        uniqueStations.push(station);
      }
    }

    let successCount = 0;
    const timetableCache = {};

    for (let i = 0; i < uniqueStations.length; i++) {
      const stationId = uniqueStations[i].id;
      const url = `${apiUrls.TimetableUrl}${stationId}`;
      const req = new Request(url);
      try {
        const stationData = await req.loadJSON();
        const firstTrainTimes = stationData.timetables.flatMap(t =>
          t.first.map(entry => ({
            time: formatTimeStr(entry.weekday),
            direction: entry.description,
            to: entry.to?.name || "未知"
          }))
        );
        const lastTrainTimes = stationData.timetables.flatMap(t =>
          t.last.map(entry => ({
            time: formatTimeStr(entry.weekday),
            direction: entry.description,
            to: entry.to?.name || "未知"
          }))
        );
        timetableCache[stationId] = { firstTrainTimes, lastTrainTimes };
        successCount++;

        if ((i + 1) % 10 === 0) {
          fm.writeString(cachePaths.timeTable, JSON.stringify(timetableCache));
          console.log(
            `写入进度：${i + 1}/${uniqueStations.length}，成功：${successCount}`
          );
        }
      } catch (e) {
        console.error(`站点 ${stationId} 时刻表获取失败: `, e);
        timetableCache[stationId] = {
          firstTrainTimes: [],
          lastTrainTimes: [],
          error: `获取失败: ${e.message}`
        };
      }
    }

    fm.writeString(cachePaths.timeTable, JSON.stringify(timetableCache));
    console.log(
      `时刻表下载完成，共${uniqueStations.length}个站点，成功${successCount}个`
    );

    if (successCount === 0) {
      throw new Error("所有站点时刻表下载失败");
    }

    return successCount;
  } catch (e) {
    throw e;
  }
}

const updateTimeCachePath = fm.joinPath(
  fm.documentsDirectory(),
  "updateTimeCache.json"
);

async function fetchAllData(tasks, onProgress) {
  try {
    const failedTasks = [];
    const partialSuccessTasks = [];

    const tasksToProcess = tasks === true ? Object.keys(cachePaths) : tasks;
    const total = tasksToProcess.length;

    for (let i = 0; i < total; i++) {
      const key = tasksToProcess[i];
      const current = i + 1;

      if (onProgress) {
        await onProgress(current, total, key);
      }

      try {
        if (key === "mrtMap") {
          await fetchAndCacheMrtMap();
        } else if (key === "timeTable") {
          await fetchAndCacheTimeTable();
        } else {
          await fetchAndCacheData(key);
        }
        console.log(`[${key}] 更新成功`);
      } catch (error) {
        console.error(`[${key}] 更新失败:`, error);
        failedTasks.push(key);
      }
    }

    if (failedTasks.length === 0) {
      console.log("全部数据更新成功");
      const now = new Date().toISOString();
      fm.writeString(updateTimeCachePath, JSON.stringify({ lastUpdate: now }));
    } else {
      throw new Error(`以下任务失败: ${failedTasks.join(", ")}`);
    }
  } catch (error) {
    throw error;
  }
}

function readCache(cacheKey) {
  if (!fm.fileExists(cachePaths[cacheKey]))
    throw new Error(`${cacheKey} 数据不存在`);
  return JSON.parse(fm.readString(cachePaths[cacheKey]));
}

function calculateDistance(lat1, lon1, lat2, lon2) {
  const toRadians = deg => deg * (Math.PI / 180),
    R = 6371;
  const dLat = toRadians(lat2 - lat1),
    dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getNearestBusStops(userLat, userLon, busStops) {
  return busStops
    .map(stop => ({
      ...stop,
      distance: calculateDistance(
        userLat,
        userLon,
        stop.Latitude,
        stop.Longitude
      )
    }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 10);
}

async function getStopArrivalInfo(stopCode) {
  try {
    const req = new Request(apiUrls.BusArrival + stopCode);
    req.headers = headers;
    return await req.loadJSON();
  } catch (error) {
    console.error(`Error fetching stop arrival info: ${error}`);
    return null;
  }
}

function formatArrivalTime(busInfo) {
  if (!busInfo || !busInfo.EstimatedArrival) return "未发车";

  const diff = (new Date(busInfo.EstimatedArrival) - new Date()) / 1000;

  if (diff <= 0) return "已到站";

  const minutes = Math.floor(diff / 60)
    .toString()
    .padStart(2, "0");
  const seconds = Math.floor(diff % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${seconds}`;
}

const ACTION_SCHEME = "busgo://";

const ARR_HEAD_ROW = `<tr><th>巴士</th><th>第一班</th><th>第二班</th><th>第三班</th></tr>`;

function htmlEscape(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function actionLink(action, params = {}) {
  const q = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  return `${ACTION_SCHEME}${action}${q ? "?" + q : ""}`;
}

let currentView = { mode: "main" };
let rendering = false;

const favoritesPath = fm.joinPath(fm.documentsDirectory(), "BusGo-favorites.json");

const searchHistoryPath = fm.joinPath(fm.documentsDirectory(), "BusGo-search-history.json");

function normalizeFavorite(f) {
  if (typeof f === "string") return { name: "", stopCode: "", busCodes: [f], enabled: true, disabledBuses: [] };
  if (!f || typeof f !== "object") return null;
  const busCodes = [...new Set(Array.isArray(f.busCodes)
    ? f.busCodes.map(b => String(b).trim()).filter(Boolean)
    : (typeof f.busCodes === "string" ? f.busCodes.split(/[,，、\s]+/).map(b => b.trim()).filter(Boolean) : []))];
  const stopCode = String(f.stopCode ?? "").trim();
  if (!stopCode && !busCodes.length) return null;
  const disabledBuses = [...new Set(Array.isArray(f.disabledBuses)
    ? f.disabledBuses.map(b => String(b).trim()).filter(Boolean)
    : [])].filter(b => busCodes.includes(b));
  return {
    name: String(f.name ?? "").trim(),
    stopCode,
    busCodes,
    enabled: f.enabled !== false,
    disabledBuses
  };
}

function readFavorites() {
  try {
    if (fm.fileExists(favoritesPath)) {
      const raw = JSON.parse(fm.readString(favoritesPath));
      if (Array.isArray(raw)) {
        const list = raw.map(normalizeFavorite).filter(Boolean);
        if (JSON.stringify(list) !== JSON.stringify(raw)) saveFavorites(list);
        return list;
      }
    }
  } catch (e) {
    console.error("读取收藏失败:", e);
  }
  return [];
}

function saveFavorites(list) {
  try {
    fm.writeString(favoritesPath, JSON.stringify(list));
  } catch (e) {
    console.error("保存收藏失败:", e);
  }
}

function readSearchHistory() {
  try {
    if (fm.fileExists(searchHistoryPath)) {
      const raw = JSON.parse(fm.readString(searchHistoryPath));
      if (Array.isArray(raw)) return raw.filter(h => h && h.code).map(h => ({ code: String(h.code).trim(), type: h.type === "bus" ? "bus" : "stop" }));
    }
  } catch (e) {
    console.error("读取搜索历史失败:", e);
  }
  return [];
}

function saveSearchHistory(list) {
  try {
    fm.writeString(searchHistoryPath, JSON.stringify(list));
  } catch (e) {
    console.error("保存搜索历史失败:", e);
  }
}

function inferSearchType(code) {
  return /^\d{5}$/.test(code) ? "stop" : "bus";
}

function addSearchHistory(code, type) {
  const list = readSearchHistory().filter(h => h.code.toUpperCase() !== code.toUpperCase());
  list.unshift({ code, type });
  saveSearchHistory(list.slice(0, 10));
}

function enabledFavorites() {
  return readFavorites().filter(f => f.enabled && f.stopCode);
}

function enabledBusCodes(fav) {
  const off = fav.disabledBuses || [];
  return (fav.busCodes || []).filter(b => !off.includes(b));
}

function favoriteDisplayName(fav, busStops) {
  if (fav.name) return fav.name;
  const info = busStops && busStops.find(s => s.BusStopCode === fav.stopCode);
  if (info) return info.Description;
  return fav.stopCode || "未命名站点";
}

function topButtonsHTML() {
  const label = `🗂️ 数据更新: ${getFormattedUpdateTime()}`;
  return `<div class="topbar">
    <a class="btn" href="${actionLink("update")}">${htmlEscape(label)}</a>
    <a class="btn gray" href="${actionLink("clear")}">🗑️ 清除缓存</a>
    <a class="btn green" href="${actionLink("refresh")}">🔄 刷新</a>
  </div>
  <div class="topbar">
    <a class="btn" href="${actionLink("nearby")}">🛰️ 附近站点</a>
    <a class="btn" href="${actionLink("search")}">🔍 搜索</a>
    <a class="btn" href="${actionLink("favorites")}">💟 收藏</a>
  </div>
  <div class="topbar">
    <a class="btn gray" href="${actionLink("mrt")}">MRT站点</a>
  </div>`;
}

function footerHTML() {
  const back = currentView.mode === "main"
    ? ""
    : `<a class="btn" href="${actionLink("back")}">← 返回</a>`;
  return `<div class="topbar" style="margin-top:12px">${back}<a class="btn red" href="${actionLink("exit")}">退出</a></div>`;
}

function pageShell(bodyHTML) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; margin: 0; padding: 12px; background: #f2f2f7; color: #111; }
  @media (prefers-color-scheme: dark) { body { background: #000; color: #f5f5f7; } }
  .topbar { display: flex; gap: 8px; margin-bottom: 10px; }
  .topbar a { flex: 1; }
  .btn { display: block; padding: 11px 4px; text-align: center; border-radius: 10px; background: #007aff; color: #fff; text-decoration: none; font-size: 15px; font-weight: 600; white-space: nowrap; }
  .btn.gray { background: #8e8e93; }
  .btn.green { background: #34c759; }
  .btn.red { background: #ff3b30; }
  button.btn { width: 100%; border: 0; font-family: inherit; }
  label.f { display: block; font-size: 16px; font-weight: 600; color: #8e8e93; margin: 10px 0 5px; }
  input[type=text] { width: 100%; padding: 13px 10px; font-size: 18px; border-radius: 10px; border: 1px solid rgba(128,128,128,.4); background: #fff; color: #111; margin-bottom: 4px; }
  @media (prefers-color-scheme: dark) { input[type=text] { background: #1c1c1e; color: #f5f5f7; } }
  .tag { display: inline-block; font-size: 14px; font-weight: 700; padding: 3px 10px; border-radius: 20px; background: #34c759; color: #fff; vertical-align: middle; }
  .tag.off { background: #8e8e93; }
  .buschip { display: inline-block; padding: 8px 14px; margin: 0 6px 8px 0; border-radius: 20px; background: #34c759; color: #fff; font-size: 17px; font-weight: 700; text-decoration: none; }
  .buschip.off { background: #8e8e93; text-decoration: line-through; }
  .now { text-align: center; color: #34c759; font-size: 15px; margin: 4px 0 12px; }
  .card { background: #fff; border-radius: 12px; padding: 12px 14px; margin-bottom: 12px; }
  @media (prefers-color-scheme: dark) { .card { background: #1c1c1e; } }
  .stop { font-size: 19px; font-weight: 700; margin-bottom: 8px; }
  .stop a { color: inherit; text-decoration: none; }
  .fav-title { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .fav-card { position: relative; }
  .fav-card.dragging { opacity: .85; box-shadow: 0 8px 20px rgba(0,0,0,.3); z-index: 10; }
  .fav-card.drop-before { border-top: 3px solid #007aff; }
  .fav-card.drop-after { border-bottom: 3px solid #007aff; }
  .drag-handle { touch-action: none; font-size: 24px; line-height: 1; color: #8e8e93; padding: 4px 8px; cursor: grab; -webkit-user-select: none; user-select: none; flex-shrink: 0; }
  .buscell { display: inline-flex; align-items: center; gap: 6px; }
  .fav-toggle { text-decoration: none; font-size: 17px; flex-shrink: 0; }
  .hist-wrap { display: flex; flex-wrap: wrap; gap: 10px; }
  .hist-chip { display: inline-flex; align-items: center; gap: 4px; padding: 6px 6px 6px 14px; border-radius: 20px; background: rgba(128,128,128,.18); font-size: 16px; font-weight: 600; }
  .hist-chip a.rowlink { color: inherit; text-decoration: none; }
  .hist-del { color: #ff3b30; text-decoration: none; font-size: 18px; padding: 2px 8px; flex-shrink: 0; }
  table.arr tr.stoprow td { font-size: 18px; font-weight: 700; padding-top:14px; }
  table.arr { width: 100%; border-collapse: collapse; }
  table.arr th, table.arr td { padding: 10px 4px; font-size: 17px; text-align: left; border-top: 1px solid rgba(128,128,128,.25); }
  table.arr th { color: #8e8e93; font-weight: 600; font-size: 15px; border-top: none; }
  .busno { font-weight: 700; white-space: nowrap; }
  .t { color: #007aff; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .muted { color: #8e8e93; font-size:16px; }
  .warn { color: #ff9500; font-size:16px; }
  a.rowlink { display: block; color: inherit; text-decoration: none; }
  .detail-title { font-size: 19px; font-weight: 700; margin-bottom: 6px; }
  .kv { font-size: 17px; line-height: 1.8; }
  .route-now { font-weight: 700; color: #007aff; }
  .section { font-size: 16px; font-weight: 700; color: #8e8e93; text-align: center; margin: 16px 0 8px; }
</style></head><body>
${topButtonsHTML()}
${bodyHTML}
${footerHTML()}
</body></html>`;
}

function repairFavoriteNames() {
  try {
    const favs = readFavorites();
    if (!favs.some(f => / - \d+ m$/.test(f.name || ""))) return;
    const busStops = readCache("busStops");
    if (!busStops) return;
    let fixed = false;
    for (const f of favs) {
      if (/ - \d+ m$/.test(f.name || "")) {
        const info = busStops.find(s => s.BusStopCode === f.stopCode);
        if (info && info.Description) { f.name = info.Description; fixed = true; }
      }
    }
    if (fixed) saveFavorites(favs);
  } catch (e) {}
}

function favToggleHTML(stopCode, bus, name) {
  const favs = readFavorites();
  const entry = favs.find(f => f.stopCode === stopCode);
  const on = entry && entry.busCodes.includes(bus);
  return `<a class="fav-toggle" href="${actionLink("toggle-fav-stop-bus", { stop: stopCode, bus, name })}">${on ? "❤️" : "🤍"}</a>`;
}

function canonicalStopName(stopCode, fallback) {
  try {
    const busStops = readCache("busStops");
    const info = busStops && busStops.find(s => s.BusStopCode === stopCode);
    if (info && info.Description) return info.Description;
  } catch (e) {}
  return fallback;
}

async function stopSectionHTML(busstop, stopCode, allowedBusCodes) {
  const info = await getStopArrivalInfo(stopCode);
  let inner = "";
  if (!info || !info.Services || !info.Services.length) {
    inner = `<div class="muted">⚠️无时间信息</div>`;
  } else if (allowedBusCodes && !allowedBusCodes.length) {
    inner = `<div class="muted">该站点的巴士都已停用</div>`;
  } else {
    let rows = "";
    let hasAllowed = false;
    for (const service of info.Services) {
      const no = service.ServiceNo.trim();
      if (allowedBusCodes && !allowedBusCodes.includes(no)) continue;
      hasAllowed = true;
      const times = [service.NextBus, service.NextBus2, service.NextBus3].map(formatArrivalTime);
      const detailHref = actionLink("detail", { name: busstop, stop: stopCode, bus: no });
      rows += `<tr><td class="busno"><span class="buscell"><a class="rowlink" href="${detailHref}">🚌 ${htmlEscape(no)}</a>${favToggleHTML(stopCode, no, busstop)}</span></td>${times.map(t => `<td class="t">${htmlEscape(t)}</td>`).join("")}</tr>`;
    }
    if (allowedBusCodes && !hasAllowed) {
      for (const busCode of allowedBusCodes) {
        rows += `<tr><td class="busno"><span class="buscell"><span>🚌 ${htmlEscape(busCode)}</span>${favToggleHTML(stopCode, busCode, busstop)}</span></td><td class="warn" colspan="3">⚠️无时间信息</td></tr>`;
      }
    }
    inner = `<table class="arr">${ARR_HEAD_ROW}${rows}</table>`;
  }
  const stopHref = actionLink("stop", { code: stopCode });
  return `<div class="card"><div class="stop"><a href="${stopHref}">🚏 ${htmlEscape(busstop)} (${htmlEscape(stopCode)})</a></div>${inner}</div>`;
}

async function stopRowsHTML(busstop, stopCode, allowedBusCodes) {
  const info = await getStopArrivalInfo(stopCode);
  const stopHref = actionLink("stop", { code: stopCode });
  let rows = `<tr class="stoprow"><td colspan="4"><a class="rowlink" href="${stopHref}">🚏 ${htmlEscape(busstop)} (${htmlEscape(stopCode)})</a></td></tr>`;
  if (!info || !info.Services || !info.Services.length) {
    rows += `<tr><td colspan="4" class="muted">⚠️无时间信息</td></tr>`;
  } else if (allowedBusCodes && !allowedBusCodes.length) {
    rows += `<tr><td colspan="4" class="muted">该站点的巴士都已停用</td></tr>`;
  } else {
    let hasAllowed = false;
    for (const service of info.Services) {
      const no = service.ServiceNo.trim();
      if (allowedBusCodes && !allowedBusCodes.includes(no)) continue;
      hasAllowed = true;
      const times = [service.NextBus, service.NextBus2, service.NextBus3].map(formatArrivalTime);
      const detailHref = actionLink("detail", { name: busstop, stop: stopCode, bus: no });
      rows += `<tr><td class="busno"><span class="buscell"><a class="rowlink" href="${detailHref}">🚌 ${htmlEscape(no)}</a>${favToggleHTML(stopCode, no, busstop)}</span></td>${times.map(t => `<td class="t">${htmlEscape(t)}</td>`).join("")}</tr>`;
    }
    if (allowedBusCodes && !hasAllowed) {
      for (const busCode of allowedBusCodes) {
        rows += `<tr><td class="busno"><span class="buscell"><span>🚌 ${htmlEscape(busCode)}</span>${favToggleHTML(stopCode, busCode, busstop)}</span></td><td class="warn" colspan="3">⚠️无时间信息</td></tr>`;
      }
    }
  }
  return rows;
}

async function buildMainHTML() {
  const busStops = readCache("busStops");
  const now = `<div class="now">${htmlEscape(new Date().toLocaleString())}</div>`;
  const favs = enabledFavorites();
  if (favs.length) {
    let rows = "";
    for (const fav of favs) {
      rows += await stopRowsHTML(favoriteDisplayName(fav, busStops), fav.stopCode, enabledBusCodes(fav));
    }
    return pageShell(`${now}<div class="section">💟 收藏的站点</div><div class="card"><table class="arr">${ARR_HEAD_ROW}${rows}</table></div>`);
  }
  let lat = currentView.latitude;
  let lon = currentView.longitude;
  if (lat == null || lon == null) {
    try {
      const loc = await Location.current();
      lat = loc.latitude;
      lon = loc.longitude;
      currentView.latitude = lat;
      currentView.longitude = lon;
    } catch (e) {
      console.error(`定位失败: ${e}`);
    }
  }
  if (lat != null && lon != null) return await buildNearbyHTML(lat, lon);
  return pageShell(`${now}<div class="card"><div class="muted">定位失败，也没有收藏的站点。<br>点上面“🚏 搜索站点”查一个站，或去“💟 收藏”添加。</div></div>`);
}

async function buildStopHTML(stopCode) {
  const busStops = readCache("busStops");
  const stopInfo = busStops.find(s => s.BusStopCode === stopCode);
  if (!stopInfo) return pageShell(`<div class="card">未找到该站点</div>`);
  const favs = readFavorites();
  const favIdx = favs.findIndex(f => f.stopCode === stopCode);
  const favBtn = favIdx >= 0
    ? `<a class="btn" href="${actionLink("fav-form", { idx: favIdx })}">💟 编辑本站收藏</a>`
    : `<a class="btn green" href="${actionLink("fav-form", { stop: stopCode, name: stopInfo.Description })}">💟 收藏本站</a>`;
  return pageShell(`<div class="topbar">${favBtn}</div>${await stopSectionHTML(stopInfo.Description, stopCode, null)}`);
}

async function buildBusHTML(busCode) {
  const busRoutes = readCache("busRoutes");
  const busStops = readCache("busStops");
  const matched = busRoutes
    .filter(r => r.ServiceNo === busCode)
    .sort((a, b) => a.Direction - b.Direction || a.StopSequence - b.StopSequence);
  if (!matched.length) return pageShell(`<div class="card">未找到该巴士的路线信息</div>`);
  let rows = "";
  for (const route of matched) {
    const stopInfo = busStops.find(s => s.BusStopCode === route.BusStopCode);
    const name = stopInfo ? stopInfo.Description : "未知站点";
    rows += `<tr><td><a class="rowlink" href="${actionLink("stop", { code: route.BusStopCode })}">${htmlEscape(route.BusStopCode)}</a></td><td>${htmlEscape(name)}</td></tr>`;
  }
  return pageShell(`<div class="card"><div class="stop">🚌 ${htmlEscape(busCode)} 路线</div><table class="arr"><tr><th>站点代码</th><th>站点名称</th></tr>${rows}</table></div>`);
}

async function buildFavoritesHTML() {
  const favs = readFavorites();
  const canDrag = favs.length > 1;
  let body = `<div class="card"><div class="muted">💡 点一下巴士号码，可以单独停用 / 启用那路巴士，不用删除；${canDrag ? "按住每条右边的 ⠿ 上下拖动，可以调整显示顺序，首页和小组件都按这个顺序显示。" : ""}</div></div>`;
  if (!favs.length) {
    body += `<div class="card"><div class="muted">还没有收藏。点下面“＋ 添加收藏”，填站名、站点号码和巴士号码就行。</div></div>`;
  } else {
    body += `<div id="fav-list">`;
    for (let i = 0; i < favs.length; i++) {
      const f = favs[i];
      const off = f.disabledBuses || [];
      const title = f.name || f.stopCode || "未命名站点";
      const tag = f.enabled ? `<span class="tag">启用中</span>` : `<span class="tag off">已停用</span>`;
      const toggleBtn = f.enabled
        ? `<a class="btn gray" href="${actionLink("toggle-fav-enabled", { idx: i })}">⏸️ 停用</a>`
        : `<a class="btn green" href="${actionLink("toggle-fav-enabled", { idx: i })}">✅ 启用</a>`;
      const viewBtn = f.stopCode ? `<a class="btn" href="${actionLink("favstop", { idx: i })}">查看</a>` : "";
      const handle = canDrag ? `<span class="drag-handle">⠿</span>` : "";
      const chips = f.busCodes.map(b => `<a class="buschip${off.includes(b) ? " off" : ""}" href="${actionLink("toggle-fav-bus", { idx: i, bus: b })}">${off.includes(b) ? "⏸️ " : ""}🚌 ${htmlEscape(b)}</a>`).join("");
      body += `<div class="card fav-card" data-idx="${i}">
        <div class="stop fav-title"><span>${htmlEscape(title)} ${tag}</span>${handle}</div>
        <div class="muted" style="margin-bottom:8px">${f.stopCode ? `站点号码 ${htmlEscape(f.stopCode)}` : "旧版收藏，请点编辑补上站点号码"}</div>
        ${chips ? `<div style="margin-bottom:4px">${chips}</div>` : ""}
        <div class="topbar" style="margin-bottom:0">
          ${viewBtn}${toggleBtn}
          <a class="btn" href="${actionLink("fav-form", { idx: i })}">编辑</a>
          <a class="btn red" href="${actionLink("remove-favorite", { idx: i })}">删除</a>
        </div>
      </div>`;
    }
    body += `</div>`;
    if (canDrag) body += dragScriptHTML();
  }
  body += `<div class="topbar" style="margin-top:12px"><a class="btn green" href="${actionLink("fav-form")}">＋ 添加收藏</a></div>`;
  return pageShell(body);
}

function dragScriptHTML() {
  return `<script>
(function() {
  var list = document.getElementById('fav-list');
  if (!list) return;
  var cards = Array.prototype.slice.call(list.querySelectorAll('.fav-card'));
  if (cards.length < 2) return;
  var drag = null;
  function targetIndex() {
    var center = drag.el.offsetTop + drag.el.offsetHeight / 2 + drag.dy;
    var t = 0;
    cards.forEach(function(c, i) {
      if (i === drag.idx) return;
      if (center > c.offsetTop + c.offsetHeight / 2) t++;
    });
    return t;
  }
  function markTarget(t) {
    cards.forEach(function(c) { c.classList.remove('drop-before'); c.classList.remove('drop-after'); });
    if (t === drag.idx) return;
    if (t >= cards.length - 1 && drag.idx < cards.length - 1) {
      cards[cards.length - 1].classList.add('drop-after');
    } else {
      cards[t < drag.idx ? t : t + 1].classList.add('drop-before');
    }
  }
  function onStart(e) {
    var h = e.target && e.target.closest ? e.target.closest('.drag-handle') : null;
    if (!h) return;
    var el = h.closest('.fav-card');
    if (!el) return;
    e.preventDefault();
    drag = { el: el, idx: Number(el.getAttribute('data-idx')), startY: e.touches[0].clientY, dy: 0 };
    el.classList.add('dragging');
  }
  function onMove(e) {
    if (!drag) return;
    e.preventDefault();
    drag.dy = e.touches[0].clientY - drag.startY;
    drag.el.style.transform = 'translateY(' + drag.dy + 'px)';
    markTarget(targetIndex());
  }
  function onEnd() {
    if (!drag) return;
    var from = drag.idx;
    var to = targetIndex();
    drag.el.classList.remove('dragging');
    drag.el.style.transform = '';
    cards.forEach(function(c) { c.classList.remove('drop-before'); c.classList.remove('drop-after'); });
    drag = null;
    if (to !== from) {
      var a = document.createElement('a');
      a.href = 'busgo://move-fav?from=' + from + '&to=' + to;
      document.body.appendChild(a);
      a.click();
    }
  }
  list.addEventListener('touchstart', onStart, { passive: false });
  list.addEventListener('touchmove', onMove, { passive: false });
  list.addEventListener('touchend', onEnd);
  list.addEventListener('touchcancel', onEnd);
})();
</script>`;
}

function buildFavFormHTML(params = {}) {
  const favs = readFavorites();
  const idx = params.idx != null && params.idx !== "" ? Number(params.idx) : null;
  const existing = idx != null && favs[idx] ? favs[idx] : null;
  const name = params.name ?? (existing ? existing.name : "");
  const stop = params.stop ?? (existing ? existing.stopCode : "");
  const buses = params.buses ?? (existing ? existing.busCodes.join(", ") : "");
  const title = existing ? "编辑收藏" : "添加收藏";
  return pageShell(`<div class="card">
    <div class="stop">${title}</div>
    <form method="get" action="${ACTION_SCHEME}save-favorite">
      ${existing ? `<input type="hidden" name="idx" value="${idx}">` : ""}
      <label class="f">站名</label>
      <input type="text" name="name" value="${htmlEscape(name)}" placeholder="例如 🏠Blk 236">
      <label class="f">站点号码 *</label>
      <input type="text" name="stop" value="${htmlEscape(stop)}" placeholder="例如 59241" inputmode="numeric">
      <label class="f">巴士号码 *（多个用逗号隔开）</label>
      <input type="text" name="buses" value="${htmlEscape(buses)}" placeholder="例如 804, 812">
      <div class="topbar" style="margin-top:12px"><button class="btn green" type="submit">保存</button></div>
    </form>
  </div>
  <div class="topbar"><a class="btn gray" href="${actionLink("favorites")}">取消</a></div>`);
}

function buildSearchFormHTML(view = {}) {
  const hist = readSearchHistory();
  let histHTML = "";
  if (hist.length) {
    const chips = hist.map((h, i) => {
      const label = h.type === "bus" ? `🚌 ${htmlEscape(h.code)}` : `🚏 ${htmlEscape(h.code)}`;
      return `<span class="hist-chip"><a class="rowlink" href="${actionLink("search-history", { code: h.code, type: h.type })}">${label}</a><a class="hist-del" href="${actionLink("remove-history", { idx: i })}">✕</a></span>`;
    }).join("");
    histHTML = `<div class="card"><div class="stop">搜索历史</div><div class="hist-wrap">${chips}</div><div class="topbar" style="margin-top:10px"><a class="btn gray" href="${actionLink("clear-history")}">清空全部</a></div></div>`;
  }
  return pageShell(`<div class="card">
    <div class="stop">搜索</div>
    <form method="get" action="${ACTION_SCHEME}do-search">
      <label class="f">站点代码或巴士号码</label>
      <input type="text" name="code" value="" placeholder="例如 59241 或 804">
      ${view.hint ? `<div class="warn">${htmlEscape(view.hint)}</div>` : ""}
      <div class="topbar" style="margin-top:12px"><button class="btn green" type="submit">搜索</button></div>
    </form>
  </div>
  ${histHTML}
  <div class="topbar"><a class="btn gray" href="${actionLink("back")}">取消</a></div>`);
}

async function buildFavStopHTML(idx) {
  const favs = readFavorites();
  const fav = favs[idx];
  if (!fav || !fav.stopCode) return pageShell(`<div class="card">未找到该收藏</div>`);
  const busStops = readCache("busStops");
  return pageShell(await stopSectionHTML(favoriteDisplayName(fav, busStops), fav.stopCode, enabledBusCodes(fav)));
}

async function buildNearbyHTML(latitude, longitude) {
  const busStops = readCache("busStops");
  const nearest = getNearestBusStops(latitude, longitude, busStops);
  const now = `<div class="now">${htmlEscape(new Date().toLocaleString())}</div>`;
  if (!nearest.length) return pageShell(`${now}<div class="card">未找到附近站点</div>`);
  let rows = "";
  for (const stop of nearest) {
    rows += await stopRowsHTML(`${stop.Description} - ${(stop.distance * 1000).toFixed(0)} m`, stop.BusStopCode, null);
  }
  return pageShell(`${now}<div class="section">🛰️ 附近站点</div><div class="card"><table class="arr">${ARR_HEAD_ROW}${rows}</table></div>`);
}

async function buildDetailHTML(busstop, stopCode, busCode) {
  const busTimes = getFirstLastBusTimes(stopCode, busCode);
  const busRoute = getBusRoute(busCode);
  if (!busTimes) return pageShell(`<div class="card">未找到该巴士的首末班车时间</div>`);
  let routeRows = "";
  for (const route of busRoute) {
    const cls = route.busStopCode === stopCode ? ` class="route-now"` : "";
    routeRows += `<tr><td${cls}><a class="rowlink" href="${actionLink("stop", { code: route.busStopCode })}">${htmlEscape(route.busStopCode)}</a></td><td${cls}>${htmlEscape(route.stopName)}</td></tr>`;
  }
  return pageShell(`<div class="card">
    <div class="detail-title">站点: ${htmlEscape(busstop)} (${htmlEscape(stopCode)})</div>
    <div class="detail-title">巴士: ${htmlEscape(busTimes.serviceNo)}</div>
    <div class="kv">🗓️ 工作日: ${htmlEscape(busTimes.weekday)}<br>🗓️ 星期六: ${htmlEscape(busTimes.saturday)}<br>🗓️ 星期日: ${htmlEscape(busTimes.sunday)}</div>
  </div>
  <div class="section">—— 巴士完整路线 ——</div>
  <div class="card"><table class="arr"><tr><th>站点代码</th><th>站点名称</th></tr>${routeRows}</table></div>`);
}

const webview = new WebView();

webview.shouldAllowRequest = (request) => {
  const url = request.url || "";
  if (!url.startsWith(ACTION_SCHEME)) return true;
  handleAction(url).catch(e => console.error("处理点击出错:", e));
  return false;
};

function parseAction(url) {
  const rest = url.slice(ACTION_SCHEME.length);
  const [action, query = ""] = rest.split("?");
  const params = {};
  if (query) {
    for (const pair of query.split("&")) {
      const [k, v = ""] = pair.split("=");
      try { params[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, " ")); } catch (e) { params[k] = v; }
    }
  }
  return { action, params };
}

async function handleAction(url) {
  const { action, params } = parseAction(url);
  if (action === "refresh") {
    await renderCurrentView();
  } else if (action === "update") {
    await showLoadingAndFetchData(
      true,
      async () => { await renderCurrentView(); },
      fetchAllData,
      fm,
      updateTimeCachePath
    );
  } else if (action === "clear") {
    await clearCache();
  } else if (action === "nearby") {
    try {
      const loc = await Location.current();
      currentView = { mode: "nearby", latitude: loc.latitude, longitude: loc.longitude };
      await renderCurrentView();
    } catch (error) {
      console.error(`定位失败: ${error}`);
      let failAlert = new Alert();
      failAlert.title = Script.name();
      failAlert.message = `定位失败: ${error}: \n请稍候再试！`;
      failAlert.addCancelAction("取消");
      await failAlert.presentAlert();
    }
  } else if (action === "search") {
    currentView = { mode: "search-form" };
    await renderCurrentView();
  } else if (action === "do-search") {
    const code = (params.code || "").trim();
    if (!code) {
      currentView = { mode: "search-form", hint: "请先输入站点代码或巴士号码" };
    } else {
      const type = inferSearchType(code);
      addSearchHistory(code, type);
      currentView = type === "bus" ? { mode: "bus", busCode: code } : { mode: "stop", stopCode: code };
    }
    await renderCurrentView();
  } else if (action === "search-history") {
    const code = (params.code || "").trim();
    if (code) {
      const type = params.type === "bus" ? "bus" : "stop";
      addSearchHistory(code, type);
      currentView = type === "bus" ? { mode: "bus", busCode: code } : { mode: "stop", stopCode: code };
      await renderCurrentView();
    }
  } else if (action === "remove-history") {
    const hist = readSearchHistory();
    const idx = Number(params.idx);
    if (!isNaN(idx) && hist[idx]) { hist.splice(idx, 1); saveSearchHistory(hist); }
    currentView = { mode: "search-form" };
    await renderCurrentView();
  } else if (action === "clear-history") {
    saveSearchHistory([]);
    currentView = { mode: "search-form" };
    await renderCurrentView();
  } else if (action === "favorite" || action === "back") {
    currentView = { mode: "main" };
    await renderCurrentView();
  } else if (action === "favorites") {
    currentView = { mode: "favorites" };
    await renderCurrentView();
  } else if (action === "fav-form") {
    currentView = { mode: "fav-form", idx: params.idx, name: params.name, stop: params.stop, buses: params.buses };
    await renderCurrentView();
  } else if (action === "save-favorite") {
    const stop = (params.stop || "").trim();
    const buses = [...new Set((params.buses || "").split(/[,，、\s]+/).map(b => b.trim()).filter(Boolean))];
    const name = (params.name || "").trim();
    if (!stop || !buses.length) {
      let alert = new Alert();
      alert.title = Script.name();
      alert.message = "请填写站点号码和至少一路巴士号码。";
      alert.addCancelAction("知道了");
      await alert.presentAlert();
      currentView = { mode: "fav-form", idx: params.idx, name, stop, buses: params.buses || "" };
      await renderCurrentView();
    } else {
      const favs = readFavorites();
      const entry = { name, stopCode: stop, busCodes: buses, enabled: true, disabledBuses: [] };
      const idx = params.idx != null && params.idx !== "" ? Number(params.idx) : null;
      const mergeInto = (target) => {
        target.busCodes = [...new Set([...target.busCodes, ...buses])];
        if (!target.name && name) target.name = name;
      };
      if (idx != null && favs[idx]) {
        entry.enabled = favs[idx].enabled;
        entry.disabledBuses = (favs[idx].disabledBuses || []).filter(b => buses.includes(b));
        const dup = favs.findIndex((f, i) => i !== idx && f.stopCode === stop);
        if (dup >= 0) {
          const gone = favs[idx];
          mergeInto(favs[dup]);
          const keepOff = (gone.disabledBuses || []).filter(b => favs[dup].busCodes.includes(b));
          favs[dup].disabledBuses = [...new Set([...(favs[dup].disabledBuses || []), ...keepOff])];
          favs.splice(idx, 1);
        } else {
          favs[idx] = entry;
        }
      } else {
        const existing = favs.findIndex(f => f.stopCode === stop);
        if (existing >= 0) mergeInto(favs[existing]);
        else favs.push(entry);
      }
      saveFavorites(favs);
      currentView = { mode: "favorites" };
      await renderCurrentView();
    }
  } else if (action === "remove-favorite") {
    const favs = readFavorites();
    const idx = Number(params.idx);
    if (!isNaN(idx) && favs[idx]) {
      favs.splice(idx, 1);
      saveFavorites(favs);
    }
    currentView = { mode: "favorites" };
    await renderCurrentView();
  } else if (action === "toggle-fav-enabled") {
    const favs = readFavorites();
    const idx = Number(params.idx);
    if (!isNaN(idx) && favs[idx]) {
      favs[idx].enabled = !favs[idx].enabled;
      saveFavorites(favs);
    }
    currentView = { mode: "favorites" };
    await renderCurrentView();
  } else if (action === "toggle-fav-bus") {
    const favs = readFavorites();
    const idx = Number(params.idx);
    const bus = params.bus;
    if (!isNaN(idx) && favs[idx] && bus) {
      const off = favs[idx].disabledBuses || [];
      const i = off.indexOf(bus);
      if (i >= 0) off.splice(i, 1);
      else off.push(bus);
      favs[idx].disabledBuses = off;
      saveFavorites(favs);
    }
    currentView = { mode: "favorites" };
    await renderCurrentView();
  } else if (action === "move-fav") {
    const favs = readFavorites();
    const from = Number(params.from);
    const to = Number(params.to);
    if (!isNaN(from) && !isNaN(to) && favs[from] && to >= 0 && to < favs.length) {
      const item = favs.splice(from, 1)[0];
      favs.splice(to, 0, item);
      saveFavorites(favs);
    }
    currentView = { mode: "favorites" };
    await renderCurrentView();
  } else if (action === "toggle-fav-stop-bus") {
    const stop = params.stop;
    const bus = params.bus;
    const name = canonicalStopName(stop, (params.name || "").trim());
    if (stop && bus) {
      const favs = readFavorites();
      const entry = favs.find(f => f.stopCode === stop);
      if (entry && entry.busCodes.includes(bus)) {
        entry.busCodes = entry.busCodes.filter(b => b !== bus);
        entry.disabledBuses = (entry.disabledBuses || []).filter(b => b !== bus);
        if (!entry.busCodes.length) favs.splice(favs.indexOf(entry), 1);
        saveFavorites(favs);
      } else if (entry) {
        entry.busCodes.push(bus);
        entry.disabledBuses = (entry.disabledBuses || []).filter(b => b !== bus);
        if (!entry.name && name) entry.name = name;
        saveFavorites(favs);
      } else {
        favs.push({ name, stopCode: stop, busCodes: [bus], enabled: true, disabledBuses: [] });
        saveFavorites(favs);
      }
      if (currentView.mode === "favstop" && !readFavorites().some(f => f.stopCode === stop)) {
        currentView = { mode: "favorites" };
      }
    }
    await renderCurrentView();
  } else if (action === "favstop") {
    currentView = { mode: "favstop", idx: Number(params.idx) };
    await renderCurrentView();
  } else if (action === "stop") {
    currentView = { mode: "stop", stopCode: params.code };
    await renderCurrentView();
  } else if (action === "bus") {
    currentView = { mode: "bus", busCode: params.code };
    await renderCurrentView();
  } else if (action === "detail") {
    currentView = { mode: "detail", busstop: params.name, stopCode: params.stop, busCode: params.bus };
    await renderCurrentView();
  } else if (action === "mrt") {
    await showMRTLines(readCache);
  } else if (action === "exit") {
    Safari.open(URLScheme.forRunningScript() + "&exit=true");
  }
}

async function renderCurrentView() {
  if (rendering) return;
  rendering = true;
  try {
    repairFavoriteNames();
    let html;
    if (currentView.mode === "stop") html = await buildStopHTML(currentView.stopCode);
    else if (currentView.mode === "bus") html = await buildBusHTML(currentView.busCode);
    else if (currentView.mode === "favorites") html = await buildFavoritesHTML();
    else if (currentView.mode === "fav-form") html = buildFavFormHTML(currentView);
    else if (currentView.mode === "search-form") html = buildSearchFormHTML(currentView);
    else if (currentView.mode === "favstop") html = await buildFavStopHTML(currentView.idx);
    else if (currentView.mode === "nearby") html = await buildNearbyHTML(currentView.latitude, currentView.longitude);
    else if (currentView.mode === "detail") html = await buildDetailHTML(currentView.busstop, currentView.stopCode, currentView.busCode);
    else html = await buildMainHTML();
    await webview.loadHTML(html);
  } catch (error) {
    console.error("渲染页面时出错:", error);
    await webview.loadHTML(pageShell(`<div class="card">页面加载出错：${htmlEscape(error.message || error)}</div>`));
  } finally {
    rendering = false;
  }
}

async function startHTMLUI() {
  await renderCurrentView();
  webview.present(true);
  const timer = new Timer();
  timer.repeats = true;
  timer.timeInterval = 20000; // 20秒刷新
  timer.schedule(() => {
    if (!["main", "nearby", "stop", "favstop"].includes(currentView.mode)) return;
    renderCurrentView().catch(e => console.error("自动刷新出错:", e));
  });
}
function getFirstLastBusTimes(stopCode, busCode) {
  const busRoutes = readCache("busRoutes");
  const matchedRoute = busRoutes.find(
    route => route.BusStopCode === stopCode && route.ServiceNo === busCode
  );

  if (!matchedRoute) return null;

  return {
    serviceNo: busCode,
    firstBus: matchedRoute.WD_FirstBus || "未知",
    lastBus: matchedRoute.WD_LastBus || "未知",
    weekday: `   首班:  ${matchedRoute.WD_FirstBus || "未知"} - 末班:  ${
      matchedRoute.WD_LastBus || "未知"
    }`,
    saturday: `   首班:  ${matchedRoute.SAT_FirstBus || "未知"} - 末班:  ${
      matchedRoute.SAT_LastBus || "未知"
    }`,
    sunday: `   首班:  ${matchedRoute.SUN_FirstBus || "未知"} - 末班:  ${
      matchedRoute.SUN_LastBus || "未知"
    }`
  };
}

function getBusRoute(busCode) {
  const busRoutes = readCache("busRoutes");
  const busStops = readCache("busStops");

  const matchedRoutes = busRoutes
    .filter(route => route.ServiceNo === busCode)
    .sort(
      (a, b) => a.Direction - b.Direction || a.StopSequence - b.StopSequence
    );

  return matchedRoutes.map(route => {
    const stopInfo = busStops.find(
      stop => stop.BusStopCode === route.BusStopCode
    );
    return {
      busStopCode: route.BusStopCode,
      stopName: stopInfo ? stopInfo.Description : "未知站点"
    };
  });
}

async function getArrivalInfoForStop(stopCode, busCodes) {
  const busArrivalInfo = [];

  const stopArrivalInfo = await getStopArrivalInfo(stopCode);

  if (stopArrivalInfo?.Services?.length) {
    for (const service of stopArrivalInfo.Services) {
      if (busCodes && busCodes.includes(service.ServiceNo)) {
        busArrivalInfo.push({
          buscode: service.ServiceNo,
          arrivalTime: {
            First: formatArrivalTime(service.NextBus),
            Second: formatArrivalTime(service.NextBus2),
            Third: formatArrivalTime(service.NextBus3)
          }
        });
      }
    }
  }
  return busArrivalInfo;
}

function getFormattedUpdateTime() {
  if (!fm.fileExists(updateTimeCachePath)) {
    return "未更新";
  }

  try {
    const { lastUpdate } = JSON.parse(fm.readString(updateTimeCachePath));
    const updateDate = new Date(lastUpdate);
    const updateMonth = (updateDate.getMonth() + 1).toString().padStart(2, "0");
    const updateDay = updateDate.getDate().toString().padStart(2, "0");
    return `${updateDate.getFullYear()}-${updateMonth}-${updateDay}`;
  } catch (error) {
    console.error("Error reading update time:", error);
    return "时间格式错误";
  }
}

function getCurrentTime() {
  const now = new Date();
  const hours = now.getHours().toString().padStart(2, "0");
  const minutes = now.getMinutes().toString().padStart(2, "0");
  const seconds = now.getSeconds().toString().padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
}

async function createWidget() {
  const widget = new ListWidget();
  let gradient = new LinearGradient();
  gradient.locations = [0, 1];
  gradient.colors = [new Color("#6CC6CB"), new Color("#0090FF")];
  widget.backgroundGradient = gradient;

  const titleStack = widget.addStack();
  titleStack.layoutHorizontally();

  const title = titleStack.addText("🚌 巴士到站信息 ");
  title.font = Font.boldSystemFont(16);
  title.textColor = Color.white();

  const updateTime = titleStack.addText(`(${getCurrentTime()})`);
  updateTime.font = Font.systemFont(16);
  updateTime.textColor = Color.white();

  widget.addSpacer(5);
  
  const favStops = enabledFavorites();
  if (!favStops.length) {
    const hint = widget.addText("💟 没有收藏的站点，请在 App 里添加");
    hint.font = Font.systemFont(14);
    hint.textColor = Color.white();
  }
  for (const fav of favStops) {
    const busstop = favoriteDisplayName(fav, null);
    const stopCode = fav.stopCode;
    const busCodes = enabledBusCodes(fav);
    if (!busCodes.length) continue;
    const stopArrivalInfo = await getStopArrivalInfo(stopCode);
    const stopTitle = widget.addText(`🚏${busstop} (${stopCode})`);
    stopTitle.font = Font.mediumSystemFont(14);
    stopTitle.textColor = Color.cyan();

    widget.addSpacer(1);

    if (stopArrivalInfo?.Services) {
      for (const busCode of busCodes) {
        const service = stopArrivalInfo.Services.find(
          s => s.ServiceNo.trim() === busCode
        );

        const row = widget.addStack();
        row.layoutHorizontally();

        const busNumber = row.addText(`${busCode}`);
        busNumber.font = Font.mediumSystemFont(14);
        busNumber.textColor = Color.white();
        row.addSpacer(25);

        if (service) {
          [service.NextBus, service.NextBus2, service.NextBus3]
            .map(formatArrivalTime)
            .forEach((text, i) => {
              if (i > 0) row.addSpacer(30);
              const timeText = row.addText(text);
              timeText.font = Font.systemFont(14);
              timeText.textColor = new Color("#FFD700");
            });
        } else {
          const noBusText = row.addText(`⚠️无时间信息`);
          noBusText.font = Font.systemFont(14);
          noBusText.textColor = new Color("#cccccc");
        }
      }
    }
    widget.addSpacer();
  }
  return widget;
}

async function clearCache() {
  const deletedFiles = [];

  for (const key in cachePaths) {
    const path = cachePaths[key];
    if (fm.fileExists(path)) {
      await fm.remove(path);
      const fileName = path.split("/").pop();
      console.log(`已删除缓存文件: ${fileName}`);
      deletedFiles.push(fileName);
      Safari.open("scriptable:///run?scriptName=");
    } else {
      console.log(`缓存文件不存在: ${path}`);
    }
  }

  console.log("缓存清除完成！");

  const alert = new Alert();
  alert.title = "缓存清除完成";
  if (deletedFiles.length > 0) {
    alert.message = `已清除以下缓存文件：\n${deletedFiles.join(
      "\n"
    )}\n点击确定退出！`;
  } else {
    alert.message = "没有缓存文件被清除。";
  }
  alert.addAction("确定");
  await alert.present();
}

async function promptUserForInput(type) {
  const alert = new Alert();
  alert.title = type === "stop" ? "搜索站点" : "搜索巴士";
  alert.addTextField(type === "stop" ? "站点代码" : "巴士号码", "");
  alert.addAction("确定");
  alert.addCancelAction("取消");
  return (await alert.present()) === 0 ? alert.textFieldValue(0) : null;
}

async function CheckKu() {
  const fm = FileManager.local();
  const path = fm.joinPath(fm.documentsDirectory(), "Ku.js");
  const url = "https://bing.0515364.xyz/js/Ku.js";
  let needDownload = false;

  try {
    if (!fm.fileExists(path) || !fm.readString(path).includes("installation")) {
      console.log("数据库异常，准备重新下载");
      notify("数据库异常", "本地数据库无效，准备重新下载");
      needDownload = true;
    }
  } catch {
    console.log("数据库异常，准备重新下载");
    notify("数据库异常", "读取数据库出错，准备重新下载");
    needDownload = true;
  }

  async function notify(title, body) {
    const n = new Notification();
    n.title = title;
    n.body = body;
    await n.schedule();
  }

  if (needDownload) {
    const req = new Request(url);
req.headers = { "X-Auth-Key": "scriptable-key" };
fm.writeString(path, await req.loadString());

if (fm.isFileStoredIniCloud(path)) await fm.downloadFileFromiCloud(path);
    console.log("数据库下载完成");
  }

  ({ installation, showMRTLines, showLoadingAndFetchData } = importModule(
    "Ku"
  ));
  if (typeof installation !== "function") throw new Error("数据库模块无效");
}

if (config.runsInWidget) {
  await checkAndFetchData(false).catch(e => console.error("小组件更新数据失败:", e));
  let widget;
  try {
    widget = await createWidget();
  } catch (e) {
    console.error("小组件生成失败:", e);
    widget = new ListWidget();
    const g = new LinearGradient();
    g.locations = [0, 1];
    g.colors = [new Color("#6CC6CB"), new Color("#0090FF")];
    widget.backgroundGradient = g;
    const t = widget.addText("🚌 巴士到站信息");
    t.font = Font.boldSystemFont(16);
    t.textColor = Color.white();
    widget.addSpacer(5);
    const h = widget.addText("小组件加载失败，打开 App 看一下");
    h.font = Font.systemFont(14);
    h.textColor = Color.white();
  }
  Script.setWidget(widget);
} else if (args.queryParameters.exit) {
  // 退出按钮重新运行本脚本时带 exit=true，只为关闭之前打开的 WebView，不做任何事
} else if (args.queryParameters.widget) {
  // 软件内测试小组件：用 Safari 打开 scriptable:///run/BusGo%20HTML?widget=1
  await checkAndFetchData(false);
  let widget = await createWidget();
  await widget.presentExtraLargePortrait();
} else {
  await checkAndFetchData(false);
  await startHTMLUI();
}
Script.complete();