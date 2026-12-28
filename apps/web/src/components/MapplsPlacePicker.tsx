import { useEffect, useId, useRef, useState } from 'react';
import { Loader2, MapPin } from 'lucide-react';
import { mappls, mappls_plugin } from 'mappls-web-maps';
import type { GeocodePlace } from '../api';

interface MapplsPlacePickerProps {
  accessToken: string;
  initialLat?: number | null;
  initialLng?: number | null;
  onSelect: (place: GeocodePlace) => void;
  onFallbackToOsm?: () => void;
}

interface MapplsPickerPayload {
  lat?: number | string;
  lng?: number | string;
  formatted_address?: string;
  pincode?: string | number;
  houseNumber?: string;
  houseName?: string;
  street?: string;
  subLocality?: string;
  locality?: string;
  village?: string;
  city?: string;
  district?: string;
  state?: string;
  area?: string;
  data?: MapplsPickerPayload;
}

function normalizePickerData(raw: MapplsPickerPayload | null | undefined): GeocodePlace | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw.data && typeof raw.data === 'object' ? raw.data : raw;
  const lat = Number(src.lat);
  const lng = Number(src.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const displayName = String(src.formatted_address ?? src.area ?? '').trim();
  const rawPin = src.pincode !== undefined ? String(src.pincode).replace(/\D/g, '') : '';
  const pinMatch = rawPin.length === 6 ? rawPin : displayName.match(/\b([1-9]\d{5})\b/)?.[1] ?? null;

  const parts = [
    src.houseNumber && src.street ? `${src.houseNumber} ${src.street}` : src.houseName || src.street,
    src.subLocality || src.locality || src.village,
    src.city || src.district,
    src.state,
  ]
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean);

  const deduped: string[] = [];
  for (const part of parts) {
    if (!deduped.some((existing) => existing.toLowerCase() === part.toLowerCase())) {
      deduped.push(part);
    }
  }
  const shortArea = (deduped.join(', ') || displayName || `${lat.toFixed(5)}, ${lng.toFixed(5)}`).slice(0, 80);

  return {
    displayName: displayName || shortArea,
    shortArea,
    pincode: pinMatch,
    lat: Math.round(lat * 1_000_000) / 1_000_000,
    lng: Math.round(lng * 1_000_000) / 1_000_000,
    source: 'mappls',
  };
}

export function MapplsPlacePicker({
  accessToken,
  initialLat,
  initialLng,
  onSelect,
  onFallbackToOsm,
}: MapplsPlacePickerProps) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const mapContainerId = `mappls-picker-${reactId}`;
  const mapRef = useRef<{ remove?: () => void; on?: (evt: string, cb: () => void) => void } | null>(null);
  const pickerRef = useRef<{ remove?: () => void; getLocation?: () => MapplsPickerPayload } | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const mapplsSdk = new mappls();
    const mapplsPlugins = new mappls_plugin();
    const centerLat = typeof initialLat === 'number' && Number.isFinite(initialLat) ? initialLat : 18.5204;
    const centerLng = typeof initialLng === 'number' && Number.isFinite(initialLng) ? initialLng : 73.8567;

    const loadTimeout = window.setTimeout(() => {
      if (!cancelled) {
        setLoading(false);
        setError(
          'Mappls SDK timed out loading. Confirm VITE_MAPPLS_ACCESS_TOKEN is valid and http://localhost:5173 is whitelisted in your Mappls Console.',
        );
      }
    }, 12_000);

    try {
      mapplsSdk.initialize(
        accessToken,
        {
          map: true,
          layer: 'vector',
          version: '3.5',
          plugins: ['placePicker', 'search'],
        },
        () => {
          if (cancelled) return;
          window.clearTimeout(loadTimeout);
          try {
            const mapInstance = mapplsSdk.Map({
              id: mapContainerId,
              properties: {
                center: [centerLat, centerLng],
                zoom: typeof initialLat === 'number' ? 16 : 12,
                zoomControl: true,
                geolocation: true,
              },
            });
            mapRef.current = mapInstance;

            const attachPicker = () => {
              if (cancelled) return;
              try {
                const picker = mapplsPlugins.placePicker(
                  {
                    map: mapInstance,
                    location: { lat: centerLat, lng: centerLng },
                    search: true,
                    geolocation: true,
                    topText: 'Search society / street or drag pin',
                    searchChars: 2,
                  },
                  (data: MapplsPickerPayload) => {
                    if (cancelled) return;
                    const normalized = normalizePickerData(data);
                    if (normalized) {
                      onSelectRef.current(normalized);
                    }
                  },
                );
                pickerRef.current = picker;
                setLoading(false);
              } catch (err) {
                setLoading(false);
                setError(
                  err instanceof Error
                    ? `Mappls Place Picker error: ${err.message}`
                    : 'Could not initialize Mappls Place Picker.',
                );
              }
            };

            if (mapInstance && typeof mapInstance.on === 'function') {
              mapInstance.on('load', attachPicker);
              // Safety fallback in case 'load' already fired
              window.setTimeout(() => {
                if (!pickerRef.current && !cancelled) attachPicker();
              }, 1200);
            } else {
              attachPicker();
            }
          } catch (err) {
            setLoading(false);
            setError(
              err instanceof Error
                ? `Mappls Map init failed: ${err.message}`
                : 'Could not initialize Mappls Map.',
            );
          }
        },
      );
    } catch (err) {
      window.clearTimeout(loadTimeout);
      setLoading(false);
      setError(
        err instanceof Error
          ? `Mappls SDK error: ${err.message}`
          : 'Failed to load Mappls Web Maps JS SDK.',
      );
    }

    return () => {
      cancelled = true;
      window.clearTimeout(loadTimeout);
      try {
        pickerRef.current?.remove?.();
      } catch {
        // Ignore SDK cleanup errors
      }
      try {
        mapRef.current?.remove?.();
      } catch {
        // Ignore SDK cleanup errors
      }
      pickerRef.current = null;
      mapRef.current = null;
    };
  }, [accessToken, mapContainerId]);

  const handleConfirmCurrentPin = () => {
    try {
      const data = pickerRef.current?.getLocation?.();
      const normalized = normalizePickerData(data);
      if (normalized) {
        onSelectRef.current(normalized);
      }
    } catch {
      // Ignore if picker is not ready yet
    }
  };

  return (
    <div className="space-y-2">
      <div className="relative h-[280px] w-full overflow-hidden rounded-xl border border-[#D4D9DF] bg-slate-100">
        <div id={mapContainerId} className="h-full w-full" />
        {loading && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/85 text-xs font-semibold text-[#5A626D]">
            <Loader2 className="h-5 w-5 animate-spin text-[#F9105E]" aria-hidden="true" />
            Loading Mappls map &amp; Place Picker…
          </div>
        )}
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] leading-snug text-amber-950"
        >
          <p className="font-bold">{error}</p>
          {onFallbackToOsm && (
            <button
              type="button"
              onClick={onFallbackToOsm}
              className="mt-1.5 rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
            >
              Switch to OpenStreetMap
            </button>
          )}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 text-[10.5px] text-[#5A626D]">
          <span>Powered by Mappls (MapmyIndia)</span>
          <button
            type="button"
            onClick={handleConfirmCurrentPin}
            className="inline-flex items-center gap-1 rounded-md border border-[#D4D9DF] bg-white px-2 py-1 font-bold text-[#181818] hover:bg-slate-50"
          >
            <MapPin className="h-3 w-3 text-[#F9105E]" aria-hidden="true" />
            Use this pin
          </button>
        </div>
      )}
    </div>
  );
}
