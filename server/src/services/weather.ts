import { z } from "zod";

export const coordsSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
export const locationSchema = coordsSchema.extend({
  label: z.string().min(1).max(60), name: z.string().min(1), admin: z.string(),
});
type Location = z.infer<typeof locationSchema>;

async function request(url: string, timeout = 6000) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    headers: { "User-Agent": "PeriodDashboard/1.0" },
  });
  if (!res.ok) throw Error("天气或地区服务不可用");
  return res;
}

async function load<T>(url: string, timeout?: number): Promise<T> {
  return (await request(url, timeout)).json() as Promise<T>;
}

function locationFields(name: string, parents: (string | undefined)[]) {
  const admin = [...new Set(parents.filter(p => p && p !== name && p !== "中国"))].join(" · ");
  const label = [name, admin].filter(Boolean).join(" · ")
    .slice(0, 60).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
  return { name, admin, label };
}

function locations(rows: { name: string; parents: (string | undefined)[]; lat: number; lon: number }[]) {
  const found = new Map<string, Location>();
  for (const { name, parents, lat, lon } of rows) {
    const fields = locationFields(name, parents);
    const result = locationSchema.safeParse({ ...fields, latitude: lat, longitude: lon });
    if (result.success && !found.has(fields.label)) found.set(fields.label, result.data);
  }
  return [...found.values()].slice(0, 8);
}

// Public Nominatim accepts explicit searches only. Photon supports type-ahead.
async function suggest(query: string) {
  const { features } = await load<{ features: {
    properties: { countrycode: string; type: string; name: string; city?: string; county?: string; state?: string };
    geometry: { coordinates: [number, number] };
  }[] }>("https://photon.komoot.io/api/?limit=20&countrycode=cn&bbox=73.5,18.0,135.1,53.6&q=" + encodeURIComponent(query));
  return locations(features
    .filter(({ properties: p }) => p.countrycode?.toUpperCase() === "CN" &&
      ["state", "city", "county", "district"].includes(p.type))
    .map(({ properties: p, geometry: { coordinates: [lon, lat] } }) =>
      ({ name: p.name, parents: [p.city, p.county, p.state], lat, lon })));
}

const searches = new Map<string, Promise<Location[]>>();
let nextRequest = 0;
async function waitForNominatim() {
  const start = Math.max(nextRequest, Date.now());
  nextRequest = start + 1050;
  if (start > Date.now()) await new Promise(resolve => setTimeout(resolve, start - Date.now()));
}

function nominatimSearchUrl() {
  return process.env.NOMINATIM_URL || "https://nominatim.openstreetmap.org/search";
}

async function nominatim(query: string) {
  await waitForNominatim();
  const base = nominatimSearchUrl();
  if (!/^https?:\/\//i.test(base) || !URL.canParse(base)) return [];
  const rows = await load<{
    name: string; display_name: string; lat: string; lon: string;
    address: Record<string, string>; class: string; type: string;
  }[]>(base + "?q=" + encodeURIComponent(query) + "&format=json&addressdetails=1&accept-language=zh-CN&countrycodes=cn&limit=8");
  return locations(rows
    .filter(r => r.address?.country_code === "cn" && (r.type === "administrative" || r.class === "place"))
    .map(r => ({
      name: r.name, lat: parseFloat(r.lat), lon: parseFloat(r.lon),
      parents: [
        ...r.display_name.split(/[,，] */).slice(1).filter(s => /市$|省$|自治区$|自治州$|特别行政区$/.test(s)),
        r.address.city, r.address.prefecture, r.address.province, r.address.state,
      ],
    })));
}

async function lookup(query: string, autocomplete: boolean) {
  const primary = await (autocomplete ? suggest(query) : nominatim(query)).catch(() => []);
  if (primary.length) return primary;
  const geo = await load<{ results?: {
    name: string; admin1?: string; admin2?: string; latitude: number; longitude: number;
  }[] }>("https://geocoding-api.open-meteo.com/v1/search?language=zh&count=8&countryCode=CN&name=" +
    encodeURIComponent(query.replace(/市$/, "")));
  return locations((geo.results ?? []).map(r =>
    ({ name: r.name, parents: [r.admin2, r.admin1], lat: r.latitude, lon: r.longitude })));
}

export function searchLocations(query: string, autocomplete = false) {
  query = query.trim();
  if (!query) return Promise.resolve([]);
  if (autocomplete) return lookup(query, true);
  const cached = searches.get(query);
  if (cached) return cached;
  const pending = lookup(query, false);
  if (searches.size >= 100) searches.delete(searches.keys().next().value!);
  searches.set(query, pending);
  pending.then(rows => { if (!rows.length) searches.delete(query); }, () => searches.delete(query));
  return pending;
}

export async function reverseLocation(latitude: number, longitude: number): Promise<Location> {
  await waitForNominatim();
  const endpoint = process.env.NOMINATIM_REVERSE_URL;
  const url = new URL(endpoint || nominatimSearchUrl());
  if (!/^https?:$/.test(url.protocol)) throw Error("地区服务地址无效");
  if (!endpoint) url.pathname = url.pathname.replace(/(?:\/search)?\/?$/, "/reverse");
  url.searchParams.set("lat", String(latitude));
  url.searchParams.set("lon", String(longitude));
  url.searchParams.set("format", "json");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("accept-language", "zh-CN");
  const { address: a, display_name } = await load<{ address?: Record<string, string>; display_name?: string }>(url.href);
  if (!a) throw Error("未识别到所在地区");
  // 直辖市的区县有时在 city 字段，suburb 是街道，市名仅出现在完整地址中。
  const district = a.city_district || a.county || a.borough || a.district ||
    (a.city && /[区县旗]$/.test(a.city) ? a.city : a.suburb);
  const city = (a.city !== district && a.city) || a.municipality ||
    display_name?.split(/[,，] */).find(part => part.endsWith("市") && part !== district);
  const province = a.state || a.province;
  const name = district || city || province;
  if (!name) throw Error("未识别到所在地区");
  return locationSchema.parse({ ...locationFields(name, [city, province]), latitude, longitude });
}

export async function detectIpLocation(): Promise<Location> {
  const res = await request("https://whois.pconline.com.cn/ipJson.jsp?json=true");
  const { pro, city, region }: { pro?: string; city?: string; region?: string } =
    JSON.parse(new TextDecoder("gb18030").decode(await res.arrayBuffer()));
  const parts = [...new Set([region, city, pro].map(part => part?.trim()).filter(Boolean))];
  if (!parts.length) throw Error("网络定位未识别到地区");
  // 区县未收录时退到所在市，避免直接搜索同名区县。
  const queries = new Set([parts.join(", "), city && [city, pro].filter(Boolean).join(", "), city]);
  for (const query of queries) {
    if (!query) continue;
    const [location] = await searchLocations(query);
    if (location) return location;
  }
  throw Error("未找到网络定位地区的坐标");
}

function describe(code: number) {
  if (code <= 3) return ["晴", "晴间多云", "多云", "阴"][code]!;
  if (code <= 48) return "雾";
  if (code <= 55) return "毛毛雨";
  if (code <= 57 || code === 66 || code === 67) return "冻雨";
  if (code <= 65) return code === 61 ? "小雨" : code === 63 ? "中雨" : "大雨";
  if (code <= 77) return "降雪";
  if (code <= 82) return "阵雨";
  if (code <= 86) return "阵雪";
  return code === 95 ? "雷暴" : "雷暴伴冰雹";
}
export async function weather(city: string, coords?: z.infer<typeof coordsSchema> | null) {
  const selected = coords ? { ...coords, name: city } : (await searchLocations(city))[0];
  if (!selected) throw Error("未找到该地区");
  const { name, latitude, longitude } = selected;
  const { current: c, daily: d } = await load<{
    current: {
      temperature_2m: number;
      apparent_temperature: number;
      weather_code: number;
      wind_speed_10m: number;
    };
    daily: {
      time: string[];
      weather_code: number[];
      temperature_2m_max: number[];
      temperature_2m_min: number[];
      precipitation_probability_max?: (number | null)[];
    };
  }>(
    `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&timezone=auto&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max`, 8000,
  );
  const forecast = d.time.map((date: string, i: number) => ({
    date,
    summary: describe(d.weather_code[i]!),
    high: d.temperature_2m_max[i]!,
    low: d.temperature_2m_min[i]!,
    precipitationChance: d.precipitation_probability_max?.[i] ?? null,
  }));
  return {
    location: name,
    description: describe(c.weather_code),
    temperature: c.temperature_2m,
    feelsLike: c.apparent_temperature,
    high: forecast[0]?.high ?? null,
    low: forecast[0]?.low ?? null,
    precipitationChance: forecast[0]?.precipitationChance ?? null,
    wind: c.wind_speed_10m + " km/h",
    alerts: [],
    forecast,
  };
}
