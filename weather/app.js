/* GPL-3.0-or-later — © 2025 Your Name */

const LOCALE = "de-DE";
const GEO_LANGUAGE = "de";
const UNKNOWN_PLACE = "Unbekannter Ort";
const WARN_CAP_FEED = "https://www.dwd.de/DWD/warnungen/cap/Deutschland_Latest.xml"; // DWD CAP Sammelfeed
const WARN_GATEWAY = "https://cors.isomorphic-git.org/"; // CORS-Gateway, später ggf. eigener Proxy
const WARN_SEVERITY_WEIGHT = { Unknown:0, Minor:1, Moderate:2, Severe:3, Extreme:4 };
const WARN_SEVERITY_LABEL = {
  Unknown:"Hinweis",
  Minor:"Stufe 1",
  Moderate:"Stufe 2",
  Severe:"Stufe 3",
  Extreme:"Stufe 4"
};
const STORAGE_SETTINGS = "daswetter-settings";
const SYNODIC_DAYS = 29.53058867;
const MOON_PHASE_EVENTS = [
  {key:"new", label:"Neumond", value:0},
  {key:"first-quarter", label:"Erstes Viertel", value:0.25},
  {key:"full", label:"Vollmond", value:0.5},
  {key:"last-quarter", label:"Letztes Viertel", value:0.75}
];
const MOON_PHASE_TOLERANCE = 0.03;
let SETTINGS = { last:null };
const $ = s=>document.querySelector(s);
const $id = id=>document.getElementById(id);
const XLINK_NS = "http://www.w3.org/1999/xlink";
const statusNode = ()=> $id("weatherStatus");

function setStatus(text, isError=false){
  const node = statusNode();
  if(!node){
    if(isError && text) console.error(text);
    return;
  }
  node.textContent = text || "";
  node.style.color = isError ? "#e04949" : "";
  node.style.display = text ? "block" : "none";
}

function formatDateTime(value){
  if(!value) return "—";
  const d = new Date(value);
  if(Number.isNaN(d.getTime())) return value;
  return d.toLocaleString(LOCALE, {weekday:"short", hour:"2-digit", minute:"2-digit"});
}

function parsePolygonString(str){
  if(!str) return [];
  return str.trim().split(/\s+/).map(pair=>{
    const parts = pair.split(/[;, ]+/).map(Number).filter(v=>Number.isFinite(v));
    if(parts.length>=2){ return [parts[0], parts[1]]; }
    return null;
  }).filter(Boolean);
}

function pointInPolygon(point, polygon){
  if(!polygon || polygon.length<3) return false;
  let inside = false;
  const [lat, lon] = point;
  const y = lat; const x = lon;
  for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
    const [latI, lonI] = polygon[i];
    const [latJ, lonJ] = polygon[j];
    const yi = latI, xi = lonI;
    const yj = latJ, xj = lonJ;
    const denom = (yj - yi);
    const slope = denom === 0 ? 0 : (xj - xi) * (y - yi) / denom;
    const intersect = ((yi > y) !== (yj > y)) && (x < slope + xi);
    if(intersect) inside = !inside;
  }
  return inside;
}

function severityKey(level){
  const text = (level||"").toLowerCase();
  if(text.includes("extreme")) return "extreme";
  if(text.includes("severe") || text.includes("hoch")) return "severe";
  if(text.includes("moderate") || text.includes("mittel")) return "moderate";
  if(text.includes("minor") || text.includes("gering")) return "minor";
  return "unknown";
}

function normalizeSeverity(level){
  const text = (level||"").toLowerCase();
  if(text.includes("extreme")) return "Extreme";
  if(text.includes("severe") || text.includes("hoch")) return "Severe";
  if(text.includes("moderate") || text.includes("mittel")) return "Moderate";
  if(text.includes("minor") || text.includes("gering") || text.includes("klein")) return "Minor";
  return "Unknown";
}

function loadJsonStorage(key, fallback){
  if(typeof localStorage === "undefined") return fallback;
  try{
    const raw = localStorage.getItem(key);
    if(!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  }catch(e){
    console.warn("Storage lesen fehlgeschlagen", key, e);
    return fallback;
  }
}

function saveJsonStorage(key, value){
  if(typeof localStorage === "undefined") return;
  try{
    localStorage.setItem(key, JSON.stringify(value));
  }catch(e){
    console.warn("Storage schreiben fehlgeschlagen", key, e);
  }
}

function loadSettings(){
  SETTINGS = loadJsonStorage(STORAGE_SETTINGS, {last:null}) || {last:null};
}

function saveSettings(){
  saveJsonStorage(STORAGE_SETTINGS, SETTINGS);
}

function rememberLastLocation(lat, lon){
  SETTINGS.last = {lat, lon};
  saveSettings();
}
const BrightSky = {
  base:"https://api.brightsky.dev",
  async current(lat, lon){
    const r = await fetch(`${this.base}/current_weather?lat=${lat}&lon=${lon}`, {cache:"no-store"});
    if(!r.ok) throw new Error("current_weather failed");
    return r.json();
  },
  async hourly(lat, lon, hours=48){
    const now = new Date();
    const from = now.toISOString().slice(0,19)+"Z";
    const until = new Date(now.getTime()+hours*3600e3).toISOString().slice(0,19)+"Z";
    const url = `${this.base}/weather?lat=${lat}&lon=${lon}&date=${from}&last_date=${until}`;
    const r = await fetch(url, {cache:"no-store"});
    if(!r.ok) throw new Error("weather failed");
    return r.json();
  },
  async daily(lat, lon, days=8){
    const hours = (await this.hourly(lat, lon, 24*days)).weather||[];
    const map = new Map();
    for(const w of hours){
      const ts = w.timestamp || w.time || w.date;
      if(!ts) continue;
      const d = ts.slice(0,10);
      const e = map.get(d)||{temps:[], prec:0, sample:null, hours:[], precProb:null};
      if(typeof w.temperature==="number") e.temps.push(w.temperature);
      e.prec += (w.precipitation||w.precipitation_rate||0);
      e.hours.push(w);
      const probCandidates = [
        w.precipitation_probability,
        w.precipitation_probability_1h,
        w.precipitation_probability_3h,
        w.precipitation_probability_6h,
        w.precipitation_probability_percent,
        w.probability && w.probability.precipitation
      ];
      for(const candidate of probCandidates){
        if(candidate==null) continue;
        const num = Number(candidate);
        if(Number.isNaN(num)) continue;
        let prob = num;
        if(prob<=1) prob*=100;
        prob = Math.max(0, Math.min(100, prob));
        if(e.precProb==null || prob>e.precProb){
          e.precProb = prob;
        }
        break;
      }
      if(!e.sample && w) e.sample = w;
      map.set(d,e);
    }
    const out=[];
    for(const [d,e] of map){
      const temps = e.temps;
      const min = temps.length?Math.min(...temps):null;
      const max = temps.length?Math.max(...temps):null;
      const hoursForDay = e.hours||[];
      const total = hoursForDay.length || 24;
      const isDay = record=>{
        const icon = (record && record.icon || "").toLowerCase();
        return icon ? !icon.includes("night") : false;
      };
      let sunriseIdx = hoursForDay.findIndex(isDay);
      let sunsetIdx = -1;
      for(let idx=hoursForDay.length-1; idx>=0; idx--){
        if(isDay(hoursForDay[idx])){ sunsetIdx = idx; break; }
      }
      const defaultStart = Math.round(total*0.25);
      const defaultEnd = Math.round(total*0.75);
      if(sunriseIdx<0) sunriseIdx = defaultStart;
      if(sunsetIdx<0 || sunsetIdx<sunriseIdx) sunsetIdx = defaultEnd;
      const sunriseRecord = hoursForDay[sunriseIdx] || hoursForDay[Math.min(sunriseIdx, hoursForDay.length-1)] || null;
      const sunsetRecord = hoursForDay[sunsetIdx] || hoursForDay[Math.max(Math.min(sunsetIdx, hoursForDay.length-1),0)] || null;
      const toTs = rec => rec ? (rec.timestamp || rec.time || rec.date || null) : null;
      const sunriseTs = toTs(sunriseRecord);
      const sunsetTs = toTs(sunsetRecord);
      const daylightStart = Math.min(Math.max(sunriseIdx/total, 0), 1);
      const daylightEnd = Math.min(Math.max((sunsetIdx+1)/total, daylightStart+0.05), 1);
      out.push({
        date:d,
        tmin:min,
        tmax:max,
        sample:e.sample,
        prec:e.prec,
        precProb:e.precProb,
        daylight:{start:daylightStart, end:daylightEnd, sunrise:sunriseTs, sunset:sunsetTs}
      });
    }
    return out.sort((a,b)=>a.date.localeCompare(b.date)).slice(0,days);
  }
};

const S = { coords:null, place:"—", placeFallback:false, environment:"plain", current:null, hourly:[], daily:[], warnings:[] };

function fmt(n,d=0){ return (n==null||Number.isNaN(n))?"—":Number(n).toFixed(d); }
function clamp(v,min,max){ return Math.min(Math.max(v,min), max); }
function firstNumber(...values){
  for(const value of values){
    if(value==null) continue;
    const num = Number(value);
    if(!Number.isNaN(num)) return num;
  }
  return null;
}
function dir(deg){
  const dirs=["N","NE","E","SE","S","SW","W","NW","N"];
  const num = firstNumber(deg);
  if(num==null) return "—";
  const normalized = ((num%360)+360)%360;
  return dirs[Math.round(normalized/45)];
}
function dayShort(dateStr){ const d = new Date(dateStr+"T12:00:00Z"); return d.toLocaleDateString(LOCALE, {weekday:"short"}); }
function timeHM(ts){ const d = new Date(ts); return d.toLocaleTimeString(LOCALE, {hour:"2-digit", minute:"2-digit"}); }
function timeH(ts){
  const d = new Date(ts);
  if(Number.isNaN(d.getTime())) return "";
  return String(d.getHours()).padStart(2,"0");
}
function catmullRomPath(points, tension=0.5){
  if(!points.length) return "";
  if(points.length===1) return `M${points[0].x} ${points[0].y}`;
  let d = `M${points[0].x} ${points[0].y}`;
  for(let i=0;i<points.length-1;i++){
    const p0 = points[i-1] || points[i];
    const p1 = points[i];
    const p2 = points[i+1];
    const p3 = points[i+2] || p2;
    const t = tension;
    const cp1x = p1.x + (p2.x - p0.x) * t / 6;
    const cp1y = p1.y + (p2.y - p0.y) * t / 6;
    const cp2x = p2.x - (p3.x - p1.x) * t / 6;
    const cp2y = p2.y - (p3.y - p1.y) * t / 6;
    d += ` C${cp1x} ${cp1y},${cp2x} ${cp2y},${p2.x} ${p2.y}`;
  }
  return d;
}
function fractionToDate(baseDate, frac){
  if(!Number.isFinite(frac)) return null;
  const f = clamp(frac, 0, 1);
  const date = new Date(baseDate);
  date.setHours(0,0,0,0);
  date.setMinutes(Math.round(f * 1440));
  return date;
}
function minutesBetween(a,b){ if(!a || !b) return null; return Math.round((b.getTime()-a.getTime())/60000); }
function formatDuration(minutes){
  if(!Number.isFinite(minutes)) return "—";
  const abs = Math.max(0, Math.round(minutes));
  const hours = Math.floor(abs/60);
  const mins = abs%60;
  if(hours<=0) return `${mins} min`;
  if(mins===0) return `${hours} h`;
  return `${hours} h ${mins} min`;
}

function normalizePhase(value){
  if(value==null) return null;
  let v = Number(value);
  if(!Number.isFinite(v)) return null;
  v = v % 1;
  if(v<0) v += 1;
  return v;
}

function computeMoonPhase(date){
  const d = date instanceof Date ? new Date(date) : new Date(date);
  if(Number.isNaN(d.getTime())) return null;
  const epoch = Date.UTC(2000, 0, 6, 18, 14, 0); // known new moon
  const days = (d.getTime() - epoch) / 86400000;
  const phase = (days / SYNODIC_DAYS) % 1;
  return normalizePhase(phase);
}

const ICON_MAP = {
  "clear-day":"i-clear-day","clear-night":"i-clear-night",
  "partly-cloudy-day":"i-partly-cloudy-day","partly-cloudy-night":"i-partly-cloudy-day",
  "cloudy":"i-partly-cloudy-day","fog":"i-cloudy","rain":"i-rain","sleet":"i-snow","snow":"i-snow","wind":"i-wind",
  "mostly-cloudy-day":"i-partly-cloudy-day"
};

const RAD = Math.PI / 180;
const MS_PER_HOUR = 3600000;
const MS_PER_DAY = 86400000;
const JULIAN_1970 = 2440588;
const JULIAN_2000 = 2451545;
const OBLIQUITY = 23.4397 * RAD;
const SOLAR_PERIHELION = RAD * 102.9372;

function toJulian(date){
  return date.valueOf() / MS_PER_DAY - 0.5 + JULIAN_1970;
}
function toDays(date){
  return toJulian(date) - JULIAN_2000;
}
function rightAscension(l, b){
  return Math.atan2(Math.sin(l) * Math.cos(OBLIQUITY) - Math.tan(b) * Math.sin(OBLIQUITY), Math.cos(l));
}
function declination(l, b){
  return Math.asin(Math.sin(b) * Math.cos(OBLIQUITY) + Math.cos(b) * Math.sin(OBLIQUITY) * Math.sin(l));
}
function azimuth(H, phi, dec){
  return Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
}
function altitude(H, phi, dec){
  return Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
}
function siderealTime(d, lw){
  return RAD * (280.16 + 360.9856235 * d) - lw;
}
function astroRefraction(h){
  if(h < 0) h = 0;
  return 0.0002967 / Math.tan(h + 0.00312536 / (h + 0.08901179));
}
function moonCoords(d){
  const L = RAD * (218.316 + 13.176396 * d);
  const M = RAD * (134.963 + 13.064993 * d);
  const F = RAD * (93.272 + 13.229350 * d);
  const l = L + RAD * 6.289 * Math.sin(M);
  const b = RAD * 5.128 * Math.sin(F);
  const dt = 385001 - 20905 * Math.cos(M);
  return {
    ra:rightAscension(l, b),
    dec:declination(l, b),
    dist:dt
  };
}
function getMoonPosition(date, lat, lon){
  const lw = RAD * -lon;
  const phi = RAD * lat;
  const d = toDays(date);
  const c = moonCoords(d);
  const H = siderealTime(d, lw) - c.ra;
  const h = altitude(H, phi, c.dec);
  const ref = astroRefraction(h);
  return {
    azimuth: azimuth(H, phi, c.dec),
    altitude: h + ref,
    distance: c.dist
  };
}
function getMoonTimes(date, lat, lon){
  if(!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const t = new Date(date);
  t.setHours(0,0,0,0);
  let h0 = getMoonPosition(t, lat, lon).altitude - 0.133 * RAD;
  let riseHour = null;
  let setHour = null;
  let h1, h2;
  for(let i=1;i<=24;i+=2){
    const t1 = new Date(t.getTime() + i * MS_PER_HOUR);
    const t2 = new Date(t.getTime() + (i+1) * MS_PER_HOUR);
    h1 = getMoonPosition(t1, lat, lon).altitude - 0.133 * RAD;
    h2 = getMoonPosition(t2, lat, lon).altitude - 0.133 * RAD;
    const a = (h0 + h2) / 2 - h1;
    const b = (h2 - h0) / 2;
    let roots = 0;
    let x1 = 0;
    let x2 = 0;
    if(Math.abs(a) < 1e-12){
      const denom = h2 - h1;
      if(Math.abs(denom) > 1e-12){
        const x = -h1 / denom;
        if(Math.abs(x) <= 1){
          if(h0 < 0) riseHour = i + x;
          else setHour = i + x;
        }
      }
    }else{
      const xe = -b / (2 * a);
      const d = b * b - 4 * a * h1;
      if(d >= 0){
        const dx = Math.sqrt(d) / (Math.abs(a) * 2);
        x1 = xe + dx;
        x2 = xe - dx;
        if(Math.abs(x1) <= 1) roots++;
        if(Math.abs(x2) <= 1) roots++;
        if(x1 < -1) x1 = x2;
      }
      if(roots === 1){
        if(h0 < 0) riseHour = i + x1;
        else setHour = i + x1;
      }else if(roots === 2){
        riseHour = i + Math.min(x1, x2);
        setHour = i + Math.max(x1, x2);
      }
    }
    if(riseHour != null && setHour != null) break;
    h0 = h2;
  }
  const result = {rise:null, set:null, alwaysUp:false, alwaysDown:false};
  if(riseHour != null) result.rise = new Date(t.getTime() + riseHour * MS_PER_HOUR);
  if(setHour != null) result.set = new Date(t.getTime() + setHour * MS_PER_HOUR);
  if(result.rise==null && result.set==null){
    if(h0 > 0) result.alwaysUp = true;
    else result.alwaysDown = true;
  }
  return result;
}

function fromJulian(j){
  return new Date((j + 0.5 - JULIAN_1970) * MS_PER_DAY);
}
function solarMeanAnomaly(d){
  return RAD * (357.5291 + 0.98560028 * d);
}
function eclipticLongitude(M){
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2*M) + 0.0003 * Math.sin(3*M));
  return M + C + SOLAR_PERIHELION + Math.PI;
}
function getSunTimes(date, lat, lon){
  if(!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const lw = RAD * -lon;
  const phi = RAD * lat;
  const d = toDays(date);
  const n = Math.round(d - 0.0009 - lw / (2 * Math.PI));
  const ds = n + 0.0009 + lw / (2 * Math.PI);
  const M = solarMeanAnomaly(ds);
  const L = eclipticLongitude(M);
  const dec = declination(L, 0);
  const Jtransit = JULIAN_2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
  const h0 = -0.83 * RAD;
  const cosOmega = (Math.sin(h0) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
  if(cosOmega <= -1){
    return {rise:null, set:null, alwaysUp:true, alwaysDown:false};
  }
  if(cosOmega >= 1){
    return {rise:null, set:null, alwaysUp:false, alwaysDown:true};
  }
  const omega = Math.acos(Math.min(Math.max(cosOmega, -1), 1));
  const Jrise = Jtransit - omega / (2 * Math.PI);
  const Jset = Jtransit + omega / (2 * Math.PI);
  return {
    rise: fromJulian(Jrise),
    set: fromJulian(Jset),
    alwaysUp:false,
    alwaysDown:false
  };
}

function describeMoonPhase(phase){
  const p = normalizePhase(phase);
  const unknown = {label:"Unbekannt", icon:"i-moon-new"};
  if(p==null) return unknown;
  if(p < MOON_PHASE_TOLERANCE || p >= 1 - MOON_PHASE_TOLERANCE) return {label:"Neumond", icon:"i-moon-new"};
  if(p < 0.25 - MOON_PHASE_TOLERANCE) return {label:"Zunehmende Sichel", icon:"i-moon-waxing-crescent"};
  if(p < 0.25 + MOON_PHASE_TOLERANCE) return {label:"Erstes Viertel", icon:"i-moon-first-quarter"};
  if(p < 0.5 - MOON_PHASE_TOLERANCE) return {label:"Zunehmender Mond", icon:"i-moon-waxing-gibbous"};
  if(p < 0.5 + MOON_PHASE_TOLERANCE) return {label:"Vollmond", icon:"i-moon-full"};
  if(p < 0.75 - MOON_PHASE_TOLERANCE) return {label:"Abnehmender Mond", icon:"i-moon-waning-gibbous"};
  if(p < 0.75 + MOON_PHASE_TOLERANCE) return {label:"Letztes Viertel", icon:"i-moon-last-quarter"};
  return {label:"Abnehmende Sichel", icon:"i-moon-waning-crescent"};
}

function moonPhaseName(phase){
  return describeMoonPhase(phase).label;
}

function moonPhaseIconSvg(key){
  const map = {
    "new":"i-moon-new",
    "first-quarter":"i-moon-first-quarter",
    "full":"i-moon-full",
    "last-quarter":"i-moon-last-quarter"
  };
  const iconId = map[key] || "i-moon-full";
  return `<svg class="moon-phase-svg" viewBox="0 0 512 512" width="36" height="36" role="img" aria-hidden="true"><use href="#${iconId}" xlink:href="#${iconId}" /></svg>`;
}

function formatMoonPhaseDate(date){
  if(!(date instanceof Date) || Number.isNaN(date.getTime())) return "—";
  const months = ["Jan","Feb","Mär","Apr","Mai","Jun","Jul","Aug","Sep","Okt","Nov","Dez"];
  const day = date.getDate().toString().padStart(2,"0");
  const month = months[date.getMonth()] || "";
  return `${day}. ${month}`;
}

function formatDateLabel(dateStr){
  if(!dateStr) return "—";
  const d = new Date(dateStr+"T00:00:00Z");
  if(Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString(LOCALE,{ weekday:"short", day:"2-digit", month:"2-digit" });
}

function sceneFromWeather(current){
  if(!current) return "cloudy";
  const icon = (current.icon||"").toLowerCase();
  if(icon.includes("clear") && icon.includes("night")) return "clear-night";
  if(icon.includes("clear")) return "clear-day";
  if(icon.includes("snow") || icon.includes("sleet")) return "snow";
  if(icon.includes("thunder") || icon.includes("storm")) return "storm";
  if(icon.includes("rain")) return "rain";
  if(icon.includes("fog") || icon.includes("mist")) return "fog";
  if(icon.includes("night")) return "clear-night";
  if(icon.includes("cloud")) return "cloudy";
  const summary = (current.condition||"").toLowerCase();
  if(summary.includes("nacht")) return "clear-night";
  if(summary.includes("snow")) return "snow";
  if(summary.includes("storm") || summary.includes("thunder")) return "storm";
  if(summary.includes("rain") || summary.includes("shower") || summary.includes("drizzle")) return "rain";
  if(summary.includes("fog") || summary.includes("mist")) return "fog";
  if(summary.includes("clear") || summary.includes("sonn")) return "clear-day";
  return "cloudy";
}

const HERO_SCENE_STYLES = {
  "clear-day":{
    from:"#22d3ee", to:"#0284c7", accent:"#fbbf24",
    glow:"rgba(255,255,255,.36)", highlight:"rgba(255,255,255,.42)", pattern:.4,
    pageDark:{ top:"#0c1f33", mid:"#061526", bottom:"#031020", glow:"rgba(45,212,191,.2)", shadow:"rgba(2,6,23,.78)" },
    pageLight:{ top:"#eef7ff", mid:"#d7ecff", bottom:"#c1e2ff", glow:"rgba(59,130,246,.22)", shadow:"rgba(71,85,105,.16)" }
  },
  "clear-night":{
    from:"#0b1120", to:"#1e1b4b", accent:"#a855f7",
    glow:"rgba(148,163,184,.26)", highlight:"rgba(129,140,248,.34)",
    nightGlow:"rgba(148,163,184,.32)", nightHighlight:"rgba(129,140,248,.4)", pattern:.28,
    pageDark:{ top:"#080b1a", mid:"#060816", bottom:"#04060f", glow:"rgba(129,140,248,.22)", shadow:"rgba(2,6,23,.74)" },
    pageLight:{ top:"#f1f2ff", mid:"#dee2ff", bottom:"#cad4ff", glow:"rgba(148,163,184,.22)", shadow:"rgba(79,88,120,.18)" }
  },
  "cloudy":{
    from:"#1e293b", to:"#0f172a", accent:"#e2e8f0",
    glow:"rgba(226,232,240,.24)", highlight:"rgba(226,232,240,.22)", pattern:.3,
    pageDark:{ top:"#131d2c", mid:"#0c1624", bottom:"#070c15", glow:"rgba(148,163,184,.2)", shadow:"rgba(2,6,23,.7)" },
    pageLight:{ top:"#f2f5f9", mid:"#e1e7f0", bottom:"#ced6e2", glow:"rgba(203,213,225,.26)", shadow:"rgba(94,106,128,.16)" }
  },
  "rain":{
    from:"#0f172a", to:"#1f2937", accent:"#38bdf8",
    glow:"rgba(148,163,184,.25)", highlight:"rgba(148,163,184,.21)", pattern:.34,
    pageDark:{ top:"#0a1524", mid:"#07101b", bottom:"#040912", glow:"rgba(56,189,248,.22)", shadow:"rgba(2,6,23,.78)" },
    pageLight:{ top:"#ebf4ff", mid:"#d6e6fa", bottom:"#c2d9f3", glow:"rgba(96,165,250,.24)", shadow:"rgba(71,85,105,.16)" }
  },
  "snow":{
    from:"#cbd5f5", to:"#64748b", accent:"#f8fafc",
    glow:"rgba(255,255,255,.42)", highlight:"rgba(255,255,255,.48)", pattern:.46,
    pageDark:{ top:"#dbe4ff", mid:"#aebfe1", bottom:"#7c8fb2", glow:"rgba(255,255,255,.42)", shadow:"rgba(71,85,105,.32)" },
    pageLight:{ top:"#ffffff", mid:"#edf3ff", bottom:"#d8e4ff", glow:"rgba(191,219,254,.3)", shadow:"rgba(148,163,184,.2)" }
  },
  "storm":{
    from:"#0f172a", to:"#111827", accent:"#facc15",
    glow:"rgba(250,204,21,.22)", highlight:"rgba(250,204,21,.26)", pattern:.28,
    pageDark:{ top:"#0a101d", mid:"#060b16", bottom:"#03050c", glow:"rgba(250,204,21,.18)", shadow:"rgba(2,6,23,.82)" },
    pageLight:{ top:"#f3f3ff", mid:"#dee1f8", bottom:"#cbd0f0", glow:"rgba(251,191,36,.24)", shadow:"rgba(79,70,229,.14)" }
  },
  "fog":{
    from:"#94a3b8", to:"#64748b", accent:"#e2e8f0",
    glow:"rgba(226,232,240,.3)", highlight:"rgba(226,232,240,.28)", pattern:.32,
    pageDark:{ top:"#b5c4d8", mid:"#8ea1b9", bottom:"#6c7f95", glow:"rgba(226,232,240,.3)", shadow:"rgba(44,58,76,.42)" },
    pageLight:{ top:"#f4f6fa", mid:"#dfe6ee", bottom:"#cad5df", glow:"rgba(203,213,225,.3)", shadow:"rgba(94,106,128,.18)" }
  }
};

function applyHeroScene(scene){
  const hero = $id("heroCard");
  if(!hero) return null;
  const palette = HERO_SCENE_STYLES[scene] || HERO_SCENE_STYLES["cloudy"];
  hero.dataset.scene = scene;
  hero.style.setProperty("--hero-from", palette.from);
  hero.style.setProperty("--hero-to", palette.to);
  if(palette.accent) hero.style.setProperty("--hero-accent", palette.accent);
  if(palette.glow) hero.style.setProperty("--hero-glow", palette.glow);
  if(palette.highlight) hero.style.setProperty("--hero-highlight", palette.highlight);
  if(palette.pattern != null) hero.style.setProperty("--hero-pattern-opacity", palette.pattern.toString());
  const meta = document.querySelector('meta[name="theme-color"]');
  if(meta) meta.setAttribute("content", palette.to);
  return palette;
}

function applyHeroDecor(scene, palette){
  const hero = $id("heroCard");
  if(!hero) return;
  const rootStyle = document.documentElement.style;
  const setRootVar = (name, value)=>{
    if(value!=null){
      rootStyle.setProperty(name, value);
    }else{
      rootStyle.removeProperty(name);
    }
  };
  const env = (S.environment==="coast" || S.environment==="mountain") ? S.environment : "plain";
  hero.dataset.env = env;
  const coords = S.coords || {};
  const lon = Number(coords.lon);
  let angle = 135;
  if(Number.isFinite(lon)){
    const wrapped = ((lon % 360) + 360) % 360;
    angle = 110 + (wrapped/360)*140;
  }
  hero.style.setProperty("--hero-angle", angle.toFixed(2)+"deg");
  const lat = Number(coords.lat);
  if(Number.isFinite(lat)){
    const clamped = Math.max(-60, Math.min(60, lat));
    const pos = 84 + ((clamped + 60)/120)*10;
    hero.style.setProperty("--hero-pattern-y", pos.toFixed(2)+"%");
  }else{
    hero.style.setProperty("--hero-pattern-y", "88%");
  }
  const currentPalette = palette || HERO_SCENE_STYLES[scene] || HERO_SCENE_STYLES["cloudy"];
  const timestamp = S.current && S.current.timestamp ? new Date(S.current.timestamp) : new Date();
  const hour = timestamp.getHours();
  const isNight = hour >= 20 || hour < 6;
  const basePattern = typeof currentPalette.pattern === "number"
    ? currentPalette.pattern
    : parseFloat(getComputedStyle(hero).getPropertyValue("--hero-pattern-opacity")) || .33;
  const patternValue = isNight ? Math.max(0.22, basePattern * 0.9) : Math.min(0.55, basePattern * 1.05);
  hero.style.setProperty("--hero-pattern-opacity", patternValue.toFixed(2));
  if(currentPalette){
    if(isNight && currentPalette.nightGlow){
      hero.style.setProperty("--hero-glow", currentPalette.nightGlow);
    }else if(currentPalette.glow){
      hero.style.setProperty("--hero-glow", currentPalette.glow);
    }
    if(isNight && currentPalette.nightHighlight){
      hero.style.setProperty("--hero-highlight", currentPalette.nightHighlight);
    }else if(currentPalette.highlight){
      hero.style.setProperty("--hero-highlight", currentPalette.highlight);
    }
    const darkPalette = currentPalette.pageDark || {
      top: currentPalette.pageTop,
      mid: currentPalette.pageMid || currentPalette.pageTop,
      bottom: currentPalette.pageBottom,
      glow: currentPalette.pageGlow || currentPalette.glow,
      shadow: currentPalette.pageShadow || "rgba(2,6,23,.75)"
    };
    const lightPalette = currentPalette.pageLight || darkPalette;
    setRootVar("--page-bg-top-dark", darkPalette.top);
    setRootVar("--page-bg-mid-dark", darkPalette.mid);
    setRootVar("--page-bg-bottom-dark", darkPalette.bottom);
    setRootVar("--page-bg-glow-dark", darkPalette.glow);
    setRootVar("--page-bg-shadow-dark", darkPalette.shadow);
    setRootVar("--page-bg-top-light", lightPalette.top);
    setRootVar("--page-bg-mid-light", lightPalette.mid);
    setRootVar("--page-bg-bottom-light", lightPalette.bottom);
    setRootVar("--page-bg-glow-light", lightPalette.glow);
    setRootVar("--page-bg-shadow-light", lightPalette.shadow);
  }
}

function requestPosition(options){
  return new Promise((resolve, reject)=>{
    if(!("geolocation" in navigator)){
      reject(new Error("geolocation unsupported"));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

async function resolvePlace(lat, lon){
  try{
    const locale = GEO_LANGUAGE;
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&localityLanguage=${locale}`;
    const res = await fetch(url, {cache:"no-store"});
    if(!res.ok) throw new Error("reverse geocode failed");
    const data = await res.json();
    const parts = [];
    const pushUnique = value=>{
      if(!value) return;
      const clean = String(value).trim();
      if(!clean) return;
      if(!parts.some(p=>p.toLowerCase()===clean.toLowerCase())) parts.push(clean);
    };
    pushUnique(data.city);
    pushUnique(data.locality);
    if(data.localityInfo && Array.isArray(data.localityInfo.administrative)){
      const admin = data.localityInfo.administrative.find(entry=>entry.order>=4 && entry.order<=6);
      pushUnique(admin && (admin.city || admin.name));
    }
    pushUnique(data.principalSubdivision);
    const country = data.countryName || data.countryCode;
    if(parts.length===0 && country) pushUnique(country);

    const informative = (data.localityInfo && Array.isArray(data.localityInfo.informative)) ? data.localityInfo.informative : [];
    const infoText = informative.map(entry=>(entry && (entry.description || entry.name) || "").toLowerCase()).join(" ");
    const distanceToCoast = typeof data.distanceToNearestCoast === "number" ? data.distanceToNearestCoast : (typeof data.distanceToCoast === "number" ? data.distanceToCoast : null);
    const coastal = data.isInOcean || (distanceToCoast != null && distanceToCoast <= 30);
    const mountainLike = /berg|mountain|alp|ridge|peak|massif|gebirge|alps|mont/i.test(infoText);
    let environment = "plain";
    if(coastal) environment = "coast";
    else if(mountainLike) environment = "mountain";
    else if(/moor|forest|wood|wald|plain|feld/i.test(infoText)) environment = "plain";

    const name = parts.slice(0,2).join(", ") || parts[0] || country || null;
    return {name, environment};
  }catch(err){
    console.warn("Reverse geocode failed", err);
    return null;
  }
}

async function fetchCapFeed(){
  if(!WARN_CAP_FEED) return null;
  const url = WARN_GATEWAY ? `${WARN_GATEWAY}${WARN_CAP_FEED}` : WARN_CAP_FEED;
  const res = await fetch(url, {cache:"no-store"});
  if(!res.ok) throw new Error("CAP Feed konnte nicht abgerufen werden");
  return res.text();
}

function extractCapWarnings(xmlText, ctx={}){
  if(!xmlText) return [];
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, "application/xml");
  if(doc.querySelector("parsererror")) throw new Error("CAP Feed unlesbar");
  const entries = Array.from(doc.getElementsByTagName("entry"));
  const coords = ctx.coords;
  const placeLower = (ctx.place||"").toLowerCase();
  const warnings = [];

  entries.forEach(entry=>{
    const info = entry.getElementsByTagNameNS("*","info")[0];
    if(!info) return;
    const event = (info.getElementsByTagNameNS("*","event")[0]?.textContent||"").trim();
    const headline = (info.getElementsByTagNameNS("*","headline")[0]?.textContent||"").trim();
    const description = (info.getElementsByTagNameNS("*","description")[0]?.textContent||"").trim() || (entry.getElementsByTagName("summary")[0]?.textContent||"").trim();
    const instruction = (info.getElementsByTagNameNS("*","instruction")[0]?.textContent||"").trim();
    const severityText = normalizeSeverity(info.getElementsByTagNameNS("*","severity")[0]?.textContent||"");
    const certainty = (info.getElementsByTagNameNS("*","certainty")[0]?.textContent||"").trim();
    const urgency = (info.getElementsByTagNameNS("*","urgency")[0]?.textContent||"").trim();
    const effective = info.getElementsByTagNameNS("*","onset")[0]?.textContent||"";
    const expires = info.getElementsByTagNameNS("*","expires")[0]?.textContent||"";
    const areaNodes = Array.from(info.getElementsByTagNameNS("*","area"));
    const polygons = [];
    const geoValues = [];
    const areas = [];
    areaNodes.forEach(area=>{
      const areaDesc = (area.getElementsByTagNameNS("*","areaDesc")[0]?.textContent||"").trim();
      if(areaDesc) areas.push(areaDesc);
      Array.from(area.getElementsByTagNameNS("*","polygon")).forEach(poly=>{
        const parsed = parsePolygonString(poly.textContent||"");
        if(parsed.length) polygons.push(parsed);
      });
      Array.from(area.getElementsByTagNameNS("*","geocode")).forEach(geo=>{
        const name = (geo.getElementsByTagNameNS("*","valueName")[0]?.textContent||"").trim();
        const value = (geo.getElementsByTagNameNS("*","value")[0]?.textContent||"").trim();
        if(name && value) geoValues.push({name,value});
      });
    });
    const summary = headline || event || (entry.getElementsByTagName("title")[0]?.textContent||"").trim();
    const sevKey = severityKey(severityText) || "minor";
    const severityClass = `warn-severity-${sevKey}`;
    const weight = WARN_SEVERITY_WEIGHT[severityText] ?? 0;

    let matches = false;
    if(coords && polygons.length){
      matches = polygons.some(poly=>pointInPolygon(coords, poly));
    }
    if(!matches && placeLower){
      matches = areas.some(a=>a.toLowerCase().includes(placeLower));
    }

    warnings.push({
      summary,
      description,
      instruction,
      event,
      severity:severityText,
      severityClass,
      certainty,
      urgency,
      effective,
      expires,
      polygons,
      areas,
      geocodes:geoValues,
      matched:matches,
      weight
    });
  });

  warnings.sort((a,b)=> (b.matched?1:0)-(a.matched?1:0) || (b.weight - a.weight));
  let list = warnings.filter(w=>w.matched);
  if(!list.length){
    list = warnings.filter(w=>w.weight>=2);
  }
  if(!list.length){
    list = warnings.slice(0,3);
  }
  return list.slice(0,5);
}

async function loadWarnings(lat, lon){
  const listNode = $id("warningsList");
  if(listNode){ listNode.innerHTML = `<div class="warn-empty">Lade Warnungen …</div>`; }
  try{
    const xml = await fetchCapFeed();
    const warnings = extractCapWarnings(xml, {coords:[lat, lon], place:S.place});
    S.warnings = warnings;
    renderWarnings();
  }catch(err){
    console.warn("Warnungen fehlgeschlagen", err);
    S.warnings = [];
    renderWarnings();
  }
}

function renderWarnings(){
  const root = $id("warningsList");
  const card = $id("warningsCard");
  if(!root || !card) return;
  root.innerHTML = "";
  const items = S.warnings || [];
  if(!items.length){
    card.classList.add("hidden");
    return;
  }
  card.classList.remove("hidden");
  items.forEach(warn=>{
    const item = document.createElement("div");
    item.className = `warn-item ${warn.severityClass}`;
    const head = document.createElement("div");
    head.className = "warn-head";
    head.innerHTML = `<span>${warn.summary||warn.event||"Warnung"}</span><span>${WARN_SEVERITY_LABEL[warn.severity]||warn.severity}</span>`;
    const meta = document.createElement("div");
    meta.className = "warn-meta";
    const times = [];
    if(warn.effective) times.push(`von ${formatDateTime(warn.effective)}`);
    if(warn.expires) times.push(`bis ${formatDateTime(warn.expires)}`);
    if(times.length){
      const spanTimes = document.createElement("span");
      spanTimes.textContent = times.join(" · ");
      meta.appendChild(spanTimes);
    }
    if(warn.urgency){
      const urgency = document.createElement("span");
      urgency.textContent = warn.urgency;
      meta.appendChild(urgency);
    }
    if(warn.certainty){
      const certainty = document.createElement("span");
      certainty.textContent = warn.certainty;
      meta.appendChild(certainty);
    }
    const body = document.createElement("div");
    body.textContent = warn.description || warn.instruction || "Keine Details verfügbar.";
    item.appendChild(head);
    if(meta.childNodes.length) item.appendChild(meta);
    item.appendChild(body);
    if(warn.instruction && warn.instruction !== warn.description){
      const instr = document.createElement("div");
      instr.textContent = warn.instruction;
      instr.style.fontStyle = "italic";
      item.appendChild(instr);
    }
    root.appendChild(item);
  });
}

function setHero(){
  const c = S.current; if(!c) return;
  const heroMain = $(".hero-main");
  const removeHeroComment = ()=>{
    if(!heroMain) return;
    Array.from(heroMain.childNodes||[]).forEach(n=>{
      if(n && n.nodeType===8 && typeof n.nodeValue==="string" && n.nodeValue.trim().startsWith("Zustand:")){
        heroMain.removeChild(n);
      }
    });
  };
  const addHeroComment = ()=>{
    if(!heroMain) return;
    const fmtField = (v, unit="", d=1)=>{
      const num = firstNumber(v);
      if(num==null) return "—";
      return `${fmt(num,d)}${unit ? ` ${unit}` : ""}`;
    };
    const precipVal = firstNumber(c.precipitation, c.precipitation_rate);
    const precipProbRaw = firstNumber(
      c.precipitation_probability,
      c.precipitation_probability_1h,
      c.precipitation_probability_percent,
      c.precipitation_probability_6h,
      c.probability && c.probability.precipitation
    );
    let probText = "—";
    if(precipProbRaw!=null){
      let prob = precipProbRaw;
      if(prob<=1) prob*=100;
      probText = `${Math.round(clamp(prob,0,100))} %`;
    }
    const gustVal = firstNumber(
      c.wind_gust_speed,
      c.wind_gust_speed_10,
      c.wind_max_speed
    );
    const commentText = [
      `Zustand: condition=${c.condition||"—"}`,
      `icon=${c.icon||"—"}`,
      `clouds=${fmtField(c.cloud_cover,"%",0)}`,
      `precip=${fmtField(precipVal,"mm/h",1)} (prob=${probText})`,
      `temp=${fmtField(c.temperature,"°C",1)}`,
      `humidity=${fmtField(firstNumber(c.relative_humidity, c.humidity),"%",0)}`,
      `wind=${fmtField(firstNumber(c.wind_speed, c.wind_speed_10, c.wind_avg_speed),"m/s",1)}`,
      `gust=${fmtField(gustVal,"m/s",1)}`,
      `visibility=${fmtField(c.visibility,"m",0)}`,
      `pressure=${fmtField(c.pressure_msl,"hPa",0)}`
    ].join("; ");
    heroMain.insertBefore(document.createComment(commentText), heroMain.firstChild||null);
  };
  removeHeroComment();
  const placeText = S.placeFallback ? UNKNOWN_PLACE : (S.place || UNKNOWN_PLACE);
  const iconId = ICON_MAP[c.icon] || "i-partly-cloudy-day";
  const heroIcon = $("#heroIcon");
  if(heroIcon){
    heroIcon.setAttribute("href", "#"+iconId);
    heroIcon.setAttributeNS(XLINK_NS, "xlink:href", "#"+iconId);
  }
  $("#place").textContent = placeText;
  $("#temp").textContent = fmt(c.temperature,0)+"°";
  const feelsLike = c.apparent_temperature ?? c.dew_point ?? null;
  $("#apparent").textContent = feelsLike==null ? "fühlt sich an wie —" : `fühlt sich an wie ${fmt(feelsLike,0)}°`;
  const updatedAt = new Date(c.timestamp||Date.now());
  const updatedStr = updatedAt.toLocaleString(LOCALE);
  const creditsUpdated = $id("creditsUpdated");
  if(creditsUpdated) creditsUpdated.textContent = `Die Daten wurden zuletzt aktualisiert: ${updatedStr}`;
  const hourlyWindSource = (S.hourly||[]).find(entry=>entry && entry.wind_speed!=null);
  const windSpeedVal = firstNumber(
    c.wind_speed,
    c.wind_speed_10,
    c.wind_avg_speed,
    c.wind_gust_speed,
    hourlyWindSource && hourlyWindSource.wind_speed,
    hourlyWindSource && hourlyWindSource.wind_speed_10
  );
  const windDirVal = firstNumber(
    c.wind_direction,
    c.wind_direction_10,
    c.wind_avg_direction,
    c.wind_gust_direction,
    hourlyWindSource && hourlyWindSource.wind_direction
  );
  const windDirText = dir(windDirVal);
  const windText = windSpeedVal==null ? "—" : `${fmt(windSpeedVal,1)} m/s${windDirText==="—"?"":" "+windDirText}`;
  const humidityText = `${fmt(firstNumber(c.relative_humidity, c.humidity),0)} %`;
  const pressureText = `${fmt(c.pressure_msl,0)} hPa`;
  const windDetail = $id("wind"); if(windDetail) windDetail.textContent = windText;
  const humidityDetail = $id("humidity"); if(humidityDetail) humidityDetail.textContent = humidityText;
  const pressureDetail = $id("pressure"); if(pressureDetail) pressureDetail.textContent = pressureText;
  const heroWind = $id("heroWind"); if(heroWind) heroWind.textContent = windText;
  const heroHumidity = $id("heroHumidity"); if(heroHumidity) heroHumidity.textContent = humidityText;
  const heroPressure = $id("heroPressure"); if(heroPressure) heroPressure.textContent = pressureText;
  addHeroComment();
  const scene = sceneFromWeather(c);
  const palette = applyHeroScene(scene);
  applyHeroDecor(scene, palette);
}

function renderHourlyChart(){
  const svg = $("#hourlyChart");
  while(svg.firstChild) svg.removeChild(svg.firstChild);
  svg.classList.remove("chart-ready", "chart-prefade");
  const W = svg.clientWidth || 1024, H = svg.clientHeight || 360;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const m = {l:28, r:32, t:56, b:96};
  const innerW = Math.max(10, W - m.l - m.r);
  const innerH = Math.max(10, H - m.t - m.b);

  const data = (S.hourly||[]).slice(0,24);
  if(data.length<2){ return; }
  const prefersReduced = typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if(!prefersReduced){
    svg.classList.add("chart-prefade");
  }
  const temps = data.map(d=>d.temperature??0);
  const tmin = Math.min(...temps), tmax = Math.max(...temps);
  const rawSpan = tmax - tmin;
  const paddedSpan = Math.max(4, rawSpan);
  const paddingSide = (paddedSpan - rawSpan) / 2;
  const drawMin = tmin - paddingSide;
  const drawMax = tmax + paddingSide;
  const tempSpan = Math.max(2, drawMax - drawMin);
  const rangeLabel = $id("hourlyRangeLabel");
  if(rangeLabel) rangeLabel.textContent = `min ${fmt(tmin,0)}° · max ${fmt(tmax,0)}°`;
  const tempTop = m.t;
  const timeLabelY = H - 6;
  const tempBottom = Math.max(tempTop + 50, timeLabelY - 48);
  const tempAreaHeight = Math.max(10, tempBottom - tempTop);
  const x = i => m.l + (i/(data.length-1)) * innerW;
  const clamp = (v,min,max)=>Math.max(min, Math.min(max, v));
  const yT = v=>{
    const ratio = ( (v ?? drawMin) - drawMin ) / tempSpan;
    return clamp(tempBottom - ratio * tempAreaHeight, tempTop + 12, tempBottom - 32);
  };

  data.forEach((d,i)=>{
    const lab = document.createElementNS("http://www.w3.org/2000/svg","text");
    lab.setAttribute("x", x(i)); lab.setAttribute("y", timeLabelY);
    lab.setAttribute("class","time-label");
    lab.textContent = timeH(d.timestamp||d.time||d.date||"");
    svg.appendChild(lab);
  });

  // temp line
  const line = document.createElementNS("http://www.w3.org/2000/svg","path");
  const points = data.map((d,i)=>({x:x(i), y:yT(d.temperature??tmin)}));
  line.setAttribute("d", catmullRomPath(points, 0.8));
  line.setAttribute("class","temp-line");
  svg.appendChild(line);
  const lineLength = typeof line.getTotalLength === "function" ? line.getTotalLength() : 0;
  const canAnimateLine = !prefersReduced && typeof line.animate === "function" && Number.isFinite(lineLength) && lineLength>0;
  const lineDashValue = canAnimateLine ? lineLength : null;
  if(canAnimateLine){
    const dashStr = lineLength.toFixed(2);
    line.style.strokeDasharray = dashStr;
    line.style.strokeDashoffset = dashStr;
  }else{
    line.style.removeProperty("stroke-dasharray");
    line.style.removeProperty("stroke-dashoffset");
  }

  data.forEach((d,i)=>{
    const tempVal = d.temperature;
    if(tempVal==null) return;
    const tx = x(i);
    const ty = yT(tempVal);
    const chip = document.createElementNS("http://www.w3.org/2000/svg","g");
    chip.setAttribute("class","temp-chip");
    chip.setAttribute("transform", `translate(${tx},${ty})`);

    const bg = document.createElementNS("http://www.w3.org/2000/svg","circle");
    bg.setAttribute("r","14");
    bg.setAttribute("class","temp-chip-bg");
    chip.appendChild(bg);

    const label = document.createElementNS("http://www.w3.org/2000/svg","text");
    label.setAttribute("class","temp-label");
    label.setAttribute("dy",".35em");
    label.textContent = fmt(tempVal,0);
    chip.appendChild(label);

    const precipProbRaw = firstNumber(
      d.precipitation_probability,
      d.precipitation_probability_1h,
      d.precipitation_probability_3h,
      d.precipitation_probability_6h,
      d.precipitation_probability_percent,
      d.probability && d.probability.precipitation
    );
    let precipDisplay = null;
    let precipTitle = "";
    if(precipProbRaw!=null){
      let probPct = precipProbRaw;
      if(probPct<=1) probPct*=100;
      const pct = Math.round(clamp(probPct, 0, 100));
      if(pct>0){
        precipDisplay = `${pct}`;
        precipTitle = "Niederschlagswahrscheinlichkeit";
      }
    }
    if(!precipDisplay){
      const precipVal = firstNumber(d.precipitation, d.precipitation_rate);
      if(precipVal!=null && precipVal>0){
        precipDisplay = `${fmt(precipVal,1)} mm`;
        precipTitle = "Niederschlagsmenge";
      }
    }
    if(precipDisplay){
      const precipGroup = document.createElementNS("http://www.w3.org/2000/svg","g");
      precipGroup.setAttribute("class","precip-info");
      const precipGap = 18;
      precipGroup.setAttribute("transform", `translate(0,${precipGap})`);
      if(precipTitle) precipGroup.setAttribute("aria-label", precipTitle);

      const precipLabel = document.createElementNS("http://www.w3.org/2000/svg","text");
      precipLabel.setAttribute("class","precip-value");
      precipLabel.setAttribute("dy",".35em");
      precipLabel.setAttribute("y", -4);
      precipLabel.setAttribute("text-anchor","middle");
      precipLabel.textContent = precipDisplay;
      precipGroup.appendChild(precipLabel);

      const icon = document.createElementNS("http://www.w3.org/2000/svg","use");
      const iconSize = 14;
      icon.setAttribute("href", "#i-humidity");
      icon.setAttributeNS(XLINK_NS, "xlink:href", "#i-humidity");
      icon.setAttribute("x", -iconSize/2);
      icon.setAttribute("y", 6);
      icon.setAttribute("width", iconSize);
      icon.setAttribute("height", iconSize);
      icon.setAttribute("class","precip-icon");
      precipGroup.appendChild(icon);

      chip.appendChild(precipGroup);
    }

    svg.appendChild(chip);

    const iconId = ICON_MAP[(d.icon||"").toLowerCase()] || ICON_MAP[d.icon] || "i-partly-cloudy-day";
    if(iconId){
      const icon = document.createElementNS("http://www.w3.org/2000/svg","use");
      const iconSize = 36;
      const iconTop = Math.max(16, ty - iconSize - 22);
      icon.setAttribute("href", "#"+iconId);
      icon.setAttributeNS(XLINK_NS, "xlink:href", "#"+iconId);
      icon.setAttribute("x", tx - iconSize/2);
      icon.setAttribute("y", iconTop);
      icon.setAttribute("width", iconSize);
      icon.setAttribute("height", iconSize);
      icon.setAttribute("class","temp-icon");
      svg.appendChild(icon);
    }
  });
  if(prefersReduced){
    svg.classList.remove("chart-prefade");
    if(lineDashValue!=null){
      line.style.strokeDashoffset = "0";
    }
    return;
  }
  requestAnimationFrame(()=>requestAnimationFrame(()=>{
    svg.classList.add("chart-ready");
    svg.classList.remove("chart-prefade");
    if(canAnimateLine){
      const duration = Math.max(450, Math.min(1200, 600 + data.length*12));
      try{
        const anim = line.animate(
          [
            { strokeDashoffset: lineDashValue },
            { strokeDashoffset: 0 }
          ],
          { duration, easing:"ease-out", fill:"forwards" }
        );
        const ensureFinal = ()=>{ line.style.strokeDashoffset = "0"; };
        if(anim){
          anim.onfinish = ensureFinal;
          anim.oncancel = ensureFinal;
        }else{
          ensureFinal();
        }
      }catch(e){
        line.style.strokeDashoffset = "0";
      }
    }else{
      line.style.strokeDashoffset = "0";
    }
  }));
}

function renderDaily(){
  const root = $("#daily"); root.innerHTML="";
  const days = S.daily||[];
  if(!days.length){
    const empty = document.createElement("div");
    empty.className = "daily-empty";
    empty.textContent = "Keine Daten verfügbar.";
    root.appendChild(empty);
    return;
  }

  const header = document.createElement("div");
  header.className = "daily-header";
  header.innerHTML = `<span>Tag</span><span>Wetter</span><span>Min</span><span>Max</span><span>Nied.%</span>`;
  root.appendChild(header);

  days.forEach(d=>{
    const entry = document.createElement("div");
    entry.className="daily-entry";

    const dayCell = document.createElement("div");
    dayCell.className = "daily-day";
    dayCell.textContent = dayShort(d.date);
    entry.appendChild(dayCell);

    const iconCell = document.createElement("div");
    iconCell.className = "daily-icon";
    const icon = document.createElementNS("http://www.w3.org/2000/svg","svg");
    icon.setAttribute("width","24");
    icon.setAttribute("height","24");
    icon.setAttribute("viewBox","0 0 512 512");
    const use = document.createElementNS("http://www.w3.org/2000/svg","use");
    const iconId = (ICON_MAP[(d.sample&&d.sample.icon)||""] || "i-partly-cloudy-day");
    use.setAttribute("href","#"+iconId);
    use.setAttributeNS(XLINK_NS, "xlink:href", "#"+iconId);
    icon.appendChild(use);
    iconCell.appendChild(icon);
    entry.appendChild(iconCell);

    const minCell = document.createElement("div");
    minCell.className = "daily-temp daily-temp-min";
    minCell.setAttribute("data-label","Min");
    minCell.textContent = fmt(d.tmin,0)+"°";
    entry.appendChild(minCell);

    const maxCell = document.createElement("div");
    maxCell.className = "daily-temp daily-temp-max";
    maxCell.setAttribute("data-label","Max");
    maxCell.textContent = fmt(d.tmax,0)+"°";
    entry.appendChild(maxCell);

    const precCell = document.createElement("div");
    precCell.className = "daily-precip";
    precCell.setAttribute("data-label","Niederschlag");
    const probVal = (typeof d.precProb === "number" && Number.isFinite(d.precProb)) ? Math.round(d.precProb) : null;
    if(probVal!=null){
      precCell.textContent = `${probVal} %`;
      precCell.setAttribute("title","höchste Niederschlagswahrscheinlichkeit");
    }else{
      const precText = fmt(d.prec,1);
      precCell.textContent = precText==="—" ? "—" : `${precText} mm`;
      precCell.removeAttribute("title");
    }
    entry.appendChild(precCell);

    root.appendChild(entry);
  });
}

function renderSolarCard(){
  const card = $id("solarCard");
  if(!card) return;
  card.dataset.sunState = "unknown";
  card.classList.remove("hidden");
  const sunriseEl = $id("solarSunrise");
  const sunsetEl = $id("solarSunset");
  const statusEl = $id("solarStatus");
  const sunEl = $id("solarSun");

  const now = S.current && S.current.timestamp ? new Date(S.current.timestamp) : new Date();
  const today = now.toISOString().slice(0,10);
  const days = S.daily||[];
  const day = days.find(d=>d.date===today) || days[0] || null;
  if(!day){
    if(sunriseEl) sunriseEl.textContent = "—";
    if(sunsetEl) sunsetEl.textContent = "—";
    if(statusEl) statusEl.textContent = "Keine Tagesdaten";
    card.classList.remove("hidden");
    return;
  }

  const daylight = day.daylight || {};
  let startFrac = clamp(daylight.start ?? 0.25, 0, 1);
  let endFrac = clamp(daylight.end ?? 0.75, 0, 1);
  if(endFrac - startFrac < 0.05){ endFrac = clamp(startFrac + 0.05, 0, 1); }

  const totalMinutes = 1440;
  const startOfDay = new Date(now);
  startOfDay.setHours(0,0,0,0);
  const nowMinutesRaw = Math.round((now.getTime() - startOfDay.getTime())/60000);
  const nowMinutes = Math.min(Math.max(nowMinutesRaw, 0), totalMinutes);
  const nowFrac = clamp(nowMinutes/totalMinutes, 0, 1);

  const sunriseSource = S.current && (S.current.sunrise || S.current.sunrise_time);
  const sunsetSource = S.current && (S.current.sunset || S.current.sunset_time);
  let sunriseDate = sunriseSource ? new Date(sunriseSource) : null;
  let sunsetDate = sunsetSource ? new Date(sunsetSource) : null;
  if(!sunriseDate || Number.isNaN(sunriseDate.getTime())) sunriseDate = daylight.sunrise ? new Date(daylight.sunrise) : null;
  if(!sunriseDate || Number.isNaN(sunriseDate.getTime())) sunriseDate = fractionToDate(now, startFrac);
  if(!sunsetDate || Number.isNaN(sunsetDate.getTime())) sunsetDate = daylight.sunset ? new Date(daylight.sunset) : null;
  if(!sunsetDate || Number.isNaN(sunsetDate.getTime())) sunsetDate = fractionToDate(now, endFrac);

  let sunAlwaysUp = false;
  let sunAlwaysDown = false;
  const coords = S.coords || {};
  const lat = Number(coords.lat);
  const lon = Number(coords.lon);
  if(Number.isFinite(lat) && Number.isFinite(lon)){
    const sunTimes = getSunTimes(now, lat, lon);
    if(sunTimes){
      sunAlwaysUp = !!sunTimes.alwaysUp;
      sunAlwaysDown = !!sunTimes.alwaysDown;
      if(sunAlwaysUp){
        sunriseDate = null;
        sunsetDate = null;
        startFrac = 0;
        endFrac = 1;
      }else if(sunAlwaysDown){
        sunriseDate = null;
        sunsetDate = null;
        startFrac = 0;
        endFrac = 0;
      }else{
        if(sunTimes.rise) sunriseDate = sunTimes.rise;
        if(sunTimes.set) sunsetDate = sunTimes.set;
        if(sunriseDate && sunsetDate){
          const sunriseMinutesRaw = Math.round((sunriseDate.getTime() - startOfDay.getTime())/60000);
          const sunsetMinutesRaw = Math.round((sunsetDate.getTime() - startOfDay.getTime())/60000);
          const sunriseMinutes = Math.min(Math.max(sunriseMinutesRaw, 0), totalMinutes);
          const sunsetMinutes = Math.min(Math.max(sunsetMinutesRaw, sunriseMinutes + 1), totalMinutes);
          startFrac = clamp(sunriseMinutes/totalMinutes, 0, 1);
          endFrac = clamp(sunsetMinutes/totalMinutes, startFrac + 0.01, 1);
          if(endFrac - startFrac < 0.05) endFrac = clamp(startFrac + 0.05, 0, 1);
        }
      }
    }
  }

  const adjSunrise = sunriseDate ? new Date(sunriseDate) : null;
  const adjSunset = sunsetDate ? new Date(sunsetDate) : null;
  if(adjSunrise && adjSunrise.getTime() <= now.getTime()) adjSunrise.setDate(adjSunrise.getDate()+1);
  if(adjSunset && adjSunset.getTime() <= now.getTime() && !sunAlwaysDown && endFrac > startFrac){ adjSunset.setDate(adjSunset.getDate()+1); }

  if(sunriseEl) sunriseEl.textContent = sunriseDate ? timeHM(sunriseDate) : "—";
  if(sunsetEl) sunsetEl.textContent = sunsetDate ? timeHM(sunsetDate) : "—";

  const cx = 100, cy = 100, r = 80;
  const pathEl = card.querySelector(".solar-path");
  const pathLength = pathEl && typeof pathEl.getTotalLength==="function" ? pathEl.getTotalLength() : null;
  const iconXOffset = -16; // nudge icon horizontally onto the arc end
  const iconYOffset = -9; // lift icon onto the stroke
  const positionOnArc = frac=>{
    const f = clamp(frac, 0, 1);
    if(pathEl && pathLength){
      const len = f * pathLength;
      const pt = pathEl.getPointAtLength(len);
      return {x: pt.x + iconXOffset, y: pt.y + iconYOffset};
    }
    const angle = Math.PI * f;
    const x = cx - r * Math.cos(angle);
    const y = cy - r * Math.sin(angle);
    return {x: x + iconXOffset, y: y + iconYOffset};
  };
  const setSunPosition = fraction=>{
    if(!sunEl) return;
    const pos = positionOnArc(fraction);
    sunEl.setAttribute("transform", `translate(${pos.x.toFixed(2)} ${pos.y.toFixed(2)})`);
  };
  const setSunOpacity = value=>{
    if(!sunEl) return;
    sunEl.style.opacity = String(value ?? 1);
  };

  let isDay = nowFrac >= startFrac && nowFrac <= endFrac;
  if(sunAlwaysUp) isDay = true;
  if(sunAlwaysDown) isDay = false;

  let sunState = "down";
  if(sunAlwaysUp) sunState = "up";
  else if(sunAlwaysDown) sunState = "down";
  else sunState = isDay ? "up" : "down";
  card.dataset.sunState = sunState;

  let statusText = "";
  if(isDay){
    const span = endFrac - startFrac;
    const progress = span > 0 ? clamp((nowFrac - startFrac)/span, 0, 1) : clamp(nowFrac, 0, 1);
    setSunPosition(progress);
    setSunOpacity(1);
    if(sunAlwaysUp){
      statusText = "Sonne bleibt über dem Horizont";
    }else{
      const minutesLeft = minutesBetween(now, adjSunset || sunsetDate);
      statusText = minutesLeft!=null ? `Noch ${formatDuration(minutesLeft)} Tageslicht` : "Sonne ist über dem Horizont";
    }
  }else{
    // In der Nacht bleibt die Sonne am rechten Ende stehen (auch vor dem ersten Aufgang des Tages).
    setSunPosition(1);
    setSunOpacity(0.85);
    if(sunAlwaysDown){
      statusText = "Sonne bleibt unter dem Horizont";
    }else{
      const nextSunrise = adjSunrise || (sunriseDate ? new Date(sunriseDate.getTime()+86400000) : null);
      const sunriseDiff = minutesBetween(now, nextSunrise);
      statusText = sunriseDiff!=null ? `Sonne in ${formatDuration(sunriseDiff)}` : "Nacht";
    }
  }
  if(statusEl) statusEl.textContent = statusText || "—";
}

function renderMoonCard(){
  const card = $id("moonCard");
  if(!card) return;
  card.classList.remove("hidden");
  const nameEl = $id("moonPhaseName");
  const illumEl = $id("moonIllumination");
  const list = $id("moonPhaseList");
  const moonIcon = $id("moonPhaseIcon");
  const riseEl = $id("moonRiseTime");
  const setEl = $id("moonSetTime");
  const noteEl = $id("moonRiseNote");

  const now = S.current && S.current.timestamp ? new Date(S.current.timestamp) : new Date();
  const currentPhaseValue = computeMoonPhase(now);
  const phaseName = moonPhaseName(currentPhaseValue);
  const illuminationPercent = currentPhaseValue==null ? null : clamp(Math.round(((1 - Math.cos(2*Math.PI*currentPhaseValue)) / 2) * 100), 0, 100);

  if(nameEl) nameEl.textContent = phaseName;
  if(illumEl) illumEl.textContent = illuminationPercent==null ? "—" : `${illuminationPercent}% beleuchtet`;

  if(moonIcon){
    try{
      const iconId = moonPhaseIconId(currentPhaseValue) || "i-moon-full";
      moonIcon.setAttribute("href", "#"+iconId);
      moonIcon.setAttributeNS(XLINK_NS, "xlink:href", "#"+iconId);
    }catch(err){
      console.warn("Mond-Icon konnte nicht gesetzt werden", err);
    }
  }

  let moonRise = null;
  let moonSet = null;
  let moonNote = "";
  const coords = S.coords || {};
  const lat = Number(coords.lat);
  const lon = Number(coords.lon);
  if(Number.isFinite(lat) && Number.isFinite(lon)){
    const moonTimes = getMoonTimes(now, lat, lon);
    if(moonTimes){
      if(moonTimes.rise instanceof Date && !Number.isNaN(moonTimes.rise.getTime())){
        moonRise = moonTimes.rise;
      }
      if(moonTimes.set instanceof Date && !Number.isNaN(moonTimes.set.getTime())){
        moonSet = moonTimes.set;
      }
      if(moonTimes.alwaysUp) moonNote = "Bleibt heute über dem Horizont.";
      else if(moonTimes.alwaysDown) moonNote = "Bleibt heute unter dem Horizont.";
    }
  }
  if(riseEl) riseEl.textContent = moonRise ? timeHM(moonRise) : "—";
  if(setEl) setEl.textContent = moonSet ? timeHM(moonSet) : "—";
  if(noteEl){
    if(moonNote){
      noteEl.textContent = moonNote;
      noteEl.classList.remove("hidden");
    }else{
      noteEl.textContent = "";
      noteEl.classList.add("hidden");
    }
  }

  if(list){
    list.innerHTML = "";
    if(currentPhaseValue==null){
      const empty = document.createElement("div");
      empty.className = "moon-phase-empty";
      empty.textContent = "Keine Mondphasen verfügbar.";
      list.appendChild(empty);
    }else{
      const upcoming = [];
      let basePhase = currentPhaseValue;
      let baseDate = new Date(now);
      for(let i=0;i<4;i++){
        let best=null;
        MOON_PHASE_EVENTS.forEach(evt=>{
          let diff = (evt.value - basePhase + 1) % 1;
          if(diff < 1e-5) diff += 1;
          if(!best || diff < best.diff){
            best = {evt, diff};
          }
        });
        if(!best) break;
        const date = new Date(baseDate.getTime() + best.diff * SYNODIC_DAYS * 86400000);
        upcoming.push({evt:best.evt, date});
        basePhase = normalizePhase(basePhase + best.diff);
        baseDate = date;
      }

      upcoming.forEach(entry=>{
        const item = document.createElement("div");
        item.className = "moon-phase-item";
        const iconSpan = document.createElement("span");
        iconSpan.className = "moon-phase-icon";
        iconSpan.innerHTML = moonPhaseIconSvg(entry.evt.key);
        const infoSpan = document.createElement("span");
        infoSpan.className = "moon-phase-info";
        const labelEl = document.createElement("span");
        labelEl.className = "moon-phase-label";
        labelEl.textContent = entry.evt.label;
        const dateEl = document.createElement("span");
        dateEl.className = "moon-phase-date";
        dateEl.textContent = formatMoonPhaseDate(entry.date);
        infoSpan.appendChild(labelEl);
        infoSpan.appendChild(dateEl);
        item.appendChild(iconSpan);
        item.appendChild(infoSpan);
        list.appendChild(item);
      });
    }
  }
}

function moonPhaseIconId(phaseValue){
  return describeMoonPhase(phaseValue).icon;
}

async function loadAll(lat, lon, opts){
  setStatus("Lade Wetter …");
  try{
    const curRes = await BrightSky.current(lat, lon);
    const hourlyRes = await BrightSky.hourly(lat, lon, 48);
    const dailyRes = await BrightSky.daily(lat, lon, 8);

    const nextState = {
      coords:{lat, lon},
      current:(curRes||{}).weather || curRes || {},
      hourly: hourlyRes.weather || [],
      daily: dailyRes || [],
      environment:"plain",
      place:null,
      placeFallback:true
    };

    const stationName =
      (curRes && curRes.station && (curRes.station.name || curRes.station.id || curRes.station.identifier)) ||
      (curRes && curRes.source && (curRes.source.station_name || curRes.source.name)) ||
      (nextState.current && (nextState.current.station_name || nextState.current.station || nextState.current.source_station_name)) ||
      (curRes && curRes.city) ||
      null;
    const geoInfo = await resolvePlace(lat, lon);
    if(geoInfo && geoInfo.name){
      nextState.place = geoInfo.name;
      nextState.placeFallback = false;
    }else if(stationName){
      nextState.place = stationName;
      nextState.placeFallback = false;
    }
    if(geoInfo && geoInfo.environment){
      nextState.environment = geoInfo.environment;
    }else if(stationName){
      if(/see|meer|hafen|port|coast|küste|marina/i.test(stationName)) nextState.environment = "coast";
      else if(/berg|alp|mount|horn|gipfel|zugspitze|brocken/i.test(stationName)) nextState.environment = "mountain";
    }

    // commit state only after everything succeeded
    Object.assign(S, nextState);
    setHero(); renderHourlyChart(); renderDaily(); renderSolarCard(); renderMoonCard();
    loadWarnings(lat, lon);
    if(!(opts && opts.remember === false)){
      rememberLastLocation(lat, lon);
    }
    const label = S.place || `${fmt(lat,2)}, ${fmt(lon,2)}`;
    setStatus(`Geladen für ${label}`);
    return true;
  }catch(err){
    console.error("Wetter laden fehlgeschlagen", err);
    setStatus(`Konnte Wetterdaten nicht laden: ${err && err.message ? err.message : err}`, true);
    return false;
  }
}

async function init(){
  loadSettings();
  setStatus("Lade Standort …");
  let loaded = false;
  const qs = new URLSearchParams(location.search);
  if(qs.has("lat") && qs.has("lon")){
    loaded = await loadAll(+qs.get("lat"), +qs.get("lon"));
  }
  if(!loaded){
    const last = SETTINGS.last;
    if(last && Number.isFinite(last.lat) && Number.isFinite(last.lon)){
      loaded = await loadAll(last.lat, last.lon);
    }
  }
  if(!loaded){
    try{
      const pos = await requestPosition({enableHighAccuracy:true, timeout:10000});
      loaded = await loadAll(pos.coords.latitude, pos.coords.longitude);
    }catch(err){
      console.warn("Auto geolocation failed", err);
      setStatus("Standort nicht freigegeben – bitte ?lat=…&lon=… angeben.", true);
    }
  }
  if(!loaded){
    const berlin = {lat:52.52, lon:13.405};
    setStatus("Kein Standort ermittelbar – lade Berlin …");
    loaded = await loadAll(berlin.lat, berlin.lon, {remember:false});
    if(!loaded){
      setStatus("Konnte keine Wetterdaten laden.", true);
    }
  }
}
init();
