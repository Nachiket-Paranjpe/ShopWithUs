import { randomUUID } from 'node:crypto';
import { config } from './config.js';

export type GeocodeSource = 'ola_maps' | 'mappls' | 'openstreetmap_nominatim';

export interface GeocodeResult {
  displayName: string;
  shortArea: string;
  pincode: string | null;
  lat: number;
  lng: number;
  source: GeocodeSource;
}

interface NominatimAddress {
  house_number?: string;
  road?: string;
  neighbourhood?: string;
  suburb?: string;
  quarter?: string;
  village?: string;
  town?: string;
  city_district?: string;
  city?: string;
  county?: string;
  state_district?: string;
  state?: string;
  postcode?: string;
  country?: string;
}

interface NominatimRaw {
  display_name?: string;
  lat?: string;
  lon?: string;
  address?: NominatimAddress;
}

const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org';
const USER_AGENT = 'ShopWithUs/1.0 (local grocery cart sync)';
const CACHE_TTL_MS = 10 * 60 * 1000;
const MIN_REQUEST_INTERVAL_MS = 1050;

const forwardCache = new Map<string, { at: number; results: GeocodeResult[] }>();
const reverseCache = new Map<string, { at: number; result: GeocodeResult | null }>();
let lastRequestAt = 0;

function roundCoord(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function extractIndianPincode(rawPostcode?: string | null, displayName?: string | null): string | null {
  if (rawPostcode) {
    const cleaned = rawPostcode.replace(/\D/g, '');
    if (cleaned.length === 6) return cleaned;
    const match = rawPostcode.match(/\b(\d{6})\b/);
    if (match) return match[1];
  }
  if (displayName) {
    const match = displayName.match(/\b([1-9]\d{5})\b/);
    if (match) return match[1];
  }
  return null;
}

export function buildShortArea(address?: NominatimAddress, displayName = ''): string {
  if (address) {
    const parts = [
      address.house_number && address.road
        ? `${address.house_number} ${address.road}`
        : address.road,
      address.neighbourhood ?? address.quarter ?? address.suburb ?? address.village ?? address.town,
      address.city ?? address.city_district ?? address.state_district ?? address.county,
      address.state,
    ]
      .map((p) => p?.trim())
      .filter((p): p is string => Boolean(p));

    const deduped: string[] = [];
    for (const part of parts) {
      if (!deduped.some((existing) => existing.toLowerCase() === part.toLowerCase())) {
        deduped.push(part);
      }
    }
    if (deduped.length > 0) {
      return deduped.join(', ').slice(0, 80);
    }
  }
  return displayName.split(',').slice(0, 3).join(',').trim().slice(0, 80);
}

export function normalizeNominatimItem(raw: NominatimRaw): GeocodeResult | null {
  const latNum = Number(raw.lat);
  const lngNum = Number(raw.lon);
  if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return null;
  if (latNum < -90 || latNum > 90 || lngNum < -180 || lngNum > 180) return null;

  const displayName = String(raw.display_name ?? '').trim();
  if (!displayName) return null;

  const pincode = extractIndianPincode(raw.address?.postcode, displayName);
  const shortArea = buildShortArea(raw.address, displayName);

  return {
    displayName,
    shortArea: shortArea || displayName.slice(0, 80),
    pincode,
    lat: roundCoord(latNum),
    lng: roundCoord(lngNum),
    source: 'openstreetmap_nominatim',
  };
}

async function waitForRateLimit(): Promise<void> {
  const now = Date.now();
  const waitMs = MIN_REQUEST_INTERVAL_MS - (now - lastRequestAt);
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  lastRequestAt = Date.now();
}

export interface OlaAddressComponent {
  long_name?: string;
  short_name?: string;
  types?: string[];
}

export interface OlaGeocodeRaw {
  formatted_address?: string;
  description?: string;
  geometry?: { location?: { lat?: number | string; lng?: number | string } };
  address_components?: OlaAddressComponent[];
}

function extractOlaPostcode(components?: OlaAddressComponent[], fallbackText?: string): string | null {
  if (Array.isArray(components)) {
    const pinComp = components.find((c) => Array.isArray(c.types) && c.types.includes('postal_code'));
    if (pinComp?.long_name || pinComp?.short_name) {
      const pin = extractIndianPincode(pinComp.long_name ?? pinComp.short_name);
      if (pin) return pin;
    }
  }
  return extractIndianPincode(null, fallbackText);
}

function buildOlaShortArea(components?: OlaAddressComponent[], fallbackText = ''): string {
  if (Array.isArray(components) && components.length > 0) {
    const pick = (type: string) =>
      components.find((c) => Array.isArray(c.types) && c.types.includes(type))?.long_name?.trim();
    const parts = [
      pick('route') || pick('sublocality_level_2'),
      pick('sublocality_level_1') || pick('sublocality') || pick('neighborhood'),
      pick('locality') || pick('administrative_area_level_2'),
      pick('administrative_area_level_1'),
    ].filter((p): p is string => Boolean(p));

    const deduped: string[] = [];
    for (const part of parts) {
      if (!deduped.some((existing) => existing.toLowerCase() === part.toLowerCase())) {
        deduped.push(part);
      }
    }
    if (deduped.length > 0) return deduped.join(', ').slice(0, 80);
  }
  return fallbackText.split(',').slice(0, 3).join(',').trim().slice(0, 80);
}

export function normalizeOlaGeocodeItem(
  raw: OlaGeocodeRaw,
  overrideLat?: number,
  overrideLng?: number,
): GeocodeResult | null {
  const latNum = overrideLat ?? Number(raw.geometry?.location?.lat);
  const lngNum = overrideLng ?? Number(raw.geometry?.location?.lng);
  if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return null;
  if (latNum < -90 || latNum > 90 || lngNum < -180 || lngNum > 180) return null;

  const displayName = String(raw.formatted_address ?? raw.description ?? '').trim();
  if (!displayName) return null;

  return {
    displayName,
    shortArea: buildOlaShortArea(raw.address_components, displayName) || displayName.slice(0, 80),
    pincode: extractOlaPostcode(raw.address_components, displayName),
    lat: roundCoord(latNum),
    lng: roundCoord(lngNum),
    source: 'ola_maps',
  };
}

export interface GeocodeRequestContext {
  origin?: string;
  referer?: string;
}

function buildOlaHeaders(ctx?: GeocodeRequestContext): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Request-Id': randomUUID(),
  };
  if (ctx?.origin) headers.Origin = ctx.origin;
  if (ctx?.referer) headers.Referer = ctx.referer;
  return headers;
}

async function forwardGeocodeWithOla(
  combined: string,
  apiKey: string,
  ctx?: GeocodeRequestContext,
): Promise<GeocodeResult[]> {
  const autoUrl = new URL('https://api.olamaps.io/places/v1/autocomplete');
  autoUrl.searchParams.set('input', combined);
  autoUrl.searchParams.set('api_key', apiKey);

  try {
    const autoRes = await fetch(autoUrl.toString(), {
      headers: buildOlaHeaders(ctx),
      signal: AbortSignal.timeout(8_000),
    });
    if (autoRes.ok) {
      const payload = (await autoRes.json()) as { predictions?: unknown };
      const preds = Array.isArray(payload?.predictions) ? payload.predictions : [];
      const normalized = preds
        .filter((p): p is OlaGeocodeRaw => Boolean(p) && typeof p === 'object')
        .map((p) => normalizeOlaGeocodeItem(p))
        .filter((item): item is GeocodeResult => item !== null);
      if (normalized.length > 0) return normalized.slice(0, 6);
    }
  } catch {
    // Fall through to Ola Maps Geocode endpoint
  }

  const geoUrl = new URL('https://api.olamaps.io/places/v1/geocode');
  geoUrl.searchParams.set('address', combined);
  geoUrl.searchParams.set('api_key', apiKey);

  const geoRes = await fetch(geoUrl.toString(), {
    headers: buildOlaHeaders(ctx),
    signal: AbortSignal.timeout(8_000),
  });
  if (!geoRes.ok) {
    // Never include api_key or full URL in thrown errors.
    throw new Error(`Ola Maps geocoding returned HTTP ${geoRes.status}. Check OLA_MAPS_API_KEY.`);
  }
  const geoPayload = (await geoRes.json()) as { geocodingResults?: unknown; results?: unknown };
  const rawList = Array.isArray(geoPayload?.geocodingResults)
    ? geoPayload.geocodingResults
    : Array.isArray(geoPayload?.results)
      ? geoPayload.results
      : [];
  return rawList
    .filter((entry): entry is OlaGeocodeRaw => Boolean(entry) && typeof entry === 'object')
    .map((entry) => normalizeOlaGeocodeItem(entry))
    .filter((item): item is GeocodeResult => item !== null)
    .slice(0, 6);
}

async function reverseGeocodeWithOla(
  rLat: number,
  rLng: number,
  apiKey: string,
  ctx?: GeocodeRequestContext,
): Promise<GeocodeResult | null> {
  const url = new URL('https://api.olamaps.io/places/v1/reverse-geocode');
  url.searchParams.set('latlng', `${rLat},${rLng}`);
  url.searchParams.set('api_key', apiKey);

  const res = await fetch(url.toString(), {
    headers: buildOlaHeaders(ctx),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) {
    throw new Error(`Ola Maps reverse geocoding returned HTTP ${res.status}. Check OLA_MAPS_API_KEY.`);
  }
  const payload = (await res.json()) as { results?: unknown };
  const first = Array.isArray(payload?.results)
    ? (payload.results[0] as OlaGeocodeRaw | undefined)
    : undefined;
  if (!first || typeof first !== 'object') return null;
  return normalizeOlaGeocodeItem(first, rLat, rLng);
}

export function getActiveGeocoderProvider(): GeocodeSource {
  if (config.olaMapsApiKey) return 'ola_maps';
  if (config.mapplsAccessToken) return 'mappls';
  return 'openstreetmap_nominatim';
}

export async function forwardGeocode(
  query: string,
  pincode?: string,
  ctx?: GeocodeRequestContext,
): Promise<GeocodeResult[]> {
  const cleanQ = query.trim();
  const cleanPin = pincode?.trim() ?? '';
  if (!cleanQ && !cleanPin) return [];

  const combined =
    cleanPin && !cleanQ.includes(cleanPin) ? `${cleanQ} ${cleanPin}`.trim() : cleanQ || cleanPin;
  const olaKey = config.olaMapsApiKey;
  const providerPrefix = olaKey ? 'ola' : 'osm';
  const cacheKey = `${providerPrefix}:${combined.toLowerCase()}`;

  const cached = forwardCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.results;
  }

  if (olaKey) {
    const olaResults = await forwardGeocodeWithOla(combined, olaKey, ctx);
    forwardCache.set(cacheKey, { at: Date.now(), results: olaResults });
    return olaResults;
  }

  await waitForRateLimit();

  const url = new URL(`${NOMINATIM_BASE}/search`);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('countrycodes', 'in');
  url.searchParams.set('limit', '6');
  url.searchParams.set('q', combined);

  const res = await fetch(url.toString(), {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(8_000),
  });

  if (!res.ok) {
    throw new Error(`Geocoding service returned HTTP ${res.status}.`);
  }

  const rawList = (await res.json()) as unknown;
  const results = Array.isArray(rawList)
    ? rawList
        .filter((entry): entry is NominatimRaw => Boolean(entry) && typeof entry === 'object')
        .map(normalizeNominatimItem)
        .filter((item): item is GeocodeResult => item !== null)
    : [];

  forwardCache.set(cacheKey, { at: Date.now(), results });
  return results;
}

export interface MapplsRevGeocodeRaw {
  houseNumber?: string;
  houseName?: string;
  poi?: string;
  street?: string;
  subSubLocality?: string;
  subLocality?: string;
  locality?: string;
  village?: string;
  subDistrict?: string;
  district?: string;
  city?: string;
  state?: string;
  pincode?: string | number;
  formatted_address?: string;
  area?: string;
  lat?: string | number;
  lng?: string | number;
}

export function normalizeMapplsRevGeocodeResult(
  raw: MapplsRevGeocodeRaw,
  fallbackLat: number,
  fallbackLng: number,
): GeocodeResult | null {
  const latNum = raw.lat !== undefined && raw.lat !== '' ? Number(raw.lat) : fallbackLat;
  const lngNum = raw.lng !== undefined && raw.lng !== '' ? Number(raw.lng) : fallbackLng;
  if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return null;

  const displayName = String(raw.formatted_address ?? '').trim();
  const pincode = extractIndianPincode(
    raw.pincode !== undefined ? String(raw.pincode) : null,
    displayName,
  );

  const shortParts = [
    raw.houseNumber && raw.street ? `${raw.houseNumber} ${raw.street}` : raw.houseName || raw.street,
    raw.subLocality || raw.locality || raw.village,
    raw.city || raw.district,
    raw.state,
  ]
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean);

  const deduped: string[] = [];
  for (const part of shortParts) {
    if (!deduped.some((existing) => existing.toLowerCase() === part.toLowerCase())) {
      deduped.push(part);
    }
  }
  const shortArea = (deduped.join(', ') || displayName).slice(0, 80);
  if (!displayName && !shortArea) return null;

  return {
    displayName: displayName || shortArea,
    shortArea: shortArea || displayName.slice(0, 80),
    pincode,
    lat: roundCoord(fallbackLat),
    lng: roundCoord(fallbackLng),
    source: 'mappls',
  };
}

async function reverseGeocodeWithMappls(
  rLat: number,
  rLng: number,
  accessToken: string,
): Promise<GeocodeResult | null> {
  const url = new URL('https://search.mappls.com/search/address/rev-geocode');
  url.searchParams.set('access_token', accessToken);
  url.searchParams.set('lat', String(rLat));
  url.searchParams.set('lng', String(rLng));

  const res = await fetch(url.toString(), {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(8_000),
  });

  if (!res.ok) {
    // Never include access_token or full URL in thrown error messages.
    throw new Error(`Mappls reverse geocode returned HTTP ${res.status}. Check MAPPLS_ACCESS_TOKEN and IP/domain whitelist.`);
  }

  const payload = (await res.json()) as { results?: unknown };
  const first = Array.isArray(payload?.results)
    ? (payload.results[0] as MapplsRevGeocodeRaw | undefined)
    : undefined;
  if (!first || typeof first !== 'object') return null;
  return normalizeMapplsRevGeocodeResult(first, rLat, rLng);
}

export async function reverseGeocode(
  lat: number,
  lng: number,
  ctx?: GeocodeRequestContext,
): Promise<GeocodeResult | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;

  const rLat = roundCoord(lat);
  const rLng = roundCoord(lng);
  const olaKey = config.olaMapsApiKey;
  const mapplsToken = config.mapplsAccessToken;
  const providerPrefix = olaKey ? 'ola' : mapplsToken ? 'mappls' : 'osm';
  const cacheKey = `${providerPrefix}:${rLat.toFixed(5)},${rLng.toFixed(5)}`;

  const cached = reverseCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.result;
  }

  if (olaKey) {
    const olaResult = await reverseGeocodeWithOla(rLat, rLng, olaKey, ctx);
    reverseCache.set(cacheKey, { at: Date.now(), result: olaResult });
    return olaResult;
  }

  if (mapplsToken) {
    const mapplsResult = await reverseGeocodeWithMappls(rLat, rLng, mapplsToken);
    reverseCache.set(cacheKey, { at: Date.now(), result: mapplsResult });
    return mapplsResult;
  }

  await waitForRateLimit();

  const url = new URL(`${NOMINATIM_BASE}/reverse`);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('zoom', '18');
  url.searchParams.set('lat', String(rLat));
  url.searchParams.set('lon', String(rLng));

  const res = await fetch(url.toString(), {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(8_000),
  });

  if (!res.ok) {
    throw new Error(`Reverse geocoding returned HTTP ${res.status}.`);
  }

  const raw = (await res.json()) as NominatimRaw;
  const normalized = normalizeNominatimItem({
    ...raw,
    // Keep the exact pin coordinates requested by the user so pin & readout stay identical.
    lat: String(rLat),
    lon: String(rLng),
  });

  reverseCache.set(cacheKey, { at: Date.now(), result: normalized });
  return normalized;
}
