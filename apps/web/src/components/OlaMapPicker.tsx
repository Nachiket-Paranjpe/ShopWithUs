import { useEffect, useRef, useState } from 'react';
import {
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  type ErrorEvent,
  type MapMouseEvent,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Loader2 } from 'lucide-react';

interface OlaMapPickerProps {
  styleUrl: string;
  lat: number | null;
  lng: number | null;
  onPick: (lat: number, lng: number) => void;
  onError?: (message: string) => void;
}

const DEFAULT_CENTER_LNG_LAT: [number, number] = [73.8567, 18.5204];

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function createPinElement(): HTMLElement {
  const el = document.createElement('div');
  el.style.width = '30px';
  el.style.height = '40px';
  el.style.cursor = 'grab';
  el.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 32" width="30" height="40" style="filter:drop-shadow(0 3px 6px rgba(0,0,0,0.35));">
      <path d="M12 0C5.37 0 0 5.37 0 12c0 8.5 12 20 12 20s12-11.5 12-20C24 5.37 18.63 0 12 0z" fill="#F9105E"/>
      <circle cx="12" cy="11.5" r="5" fill="#FFFFFF"/>
    </svg>
  `;
  return el;
}

export function OlaMapPicker({ styleUrl, lat, lng, onPick, onError }: OlaMapPickerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const onPickRef = useRef(onPick);
  const onErrorRef = useRef(onError);
  onPickRef.current = onPick;
  onErrorRef.current = onError;

  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    setLoading(true);

    const hasCoords = typeof lat === 'number' && typeof lng === 'number';
    const initialCenter: [number, number] = hasCoords ? [lng, lat] : DEFAULT_CENTER_LNG_LAT;
    const absoluteStyleUrl = styleUrl.startsWith('http')
      ? styleUrl
      : `${window.location.origin}${styleUrl}`;

    const map = new MapLibreMap({
      container: containerRef.current,
      style: absoluteStyleUrl,
      center: initialCenter,
      zoom: hasCoords ? 15.5 : 11,
      attributionControl: { compact: true, customAttribution: '© Ola Maps' },
      transformRequest: (url: string) => {
        if (url.startsWith('https://api.olamaps.io/tiles/')) {
          const proxied = url.replace(
            'https://api.olamaps.io/tiles/',
            `${window.location.origin}/api/locations/ola-proxy/tiles/`,
          );
          return { url: proxied };
        }
        return { url };
      },
    });

    map.addControl(new NavigationControl({ showCompass: false }), 'top-right');

    map.on('load', () => {
      setLoading(false);
      map.resize();
    });

    map.on('error', (evt: ErrorEvent) => {
      // Ignore harmless Ola Maps optional-layer warnings (e.g., "3d_model" missing on "vectordata").
      const msg = evt?.error?.message ?? '';
      if (/does not exist on source|3d_model/i.test(msg)) {
        return;
      }
      if (/401|403|502|503|failed to fetch/i.test(msg)) {
        setLoading(false);
        onErrorRef.current?.(`Ola Maps could not load map tiles (${msg.slice(0, 120)}).`);
      }
    });

    map.on('click', (evt: MapMouseEvent) => {
      onPickRef.current(round6(evt.lngLat.lat), round6(evt.lngLat.lng));
    });

    mapRef.current = map;

    if (hasCoords) {
      const marker = new Marker({
        element: createPinElement(),
        anchor: 'bottom',
        draggable: true,
      })
        .setLngLat([lng, lat])
        .addTo(map);
      marker.on('dragend', () => {
        const pos = marker.getLngLat();
        onPickRef.current(round6(pos.lat), round6(pos.lng));
      });
      markerRef.current = marker;
    }

    const resizeTimer = window.setTimeout(() => {
      map.resize();
    }, 200);

    return () => {
      window.clearTimeout(resizeTimer);
      markerRef.current?.remove();
      markerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, [styleUrl]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (typeof lat !== 'number' || typeof lng !== 'number') {
      if (markerRef.current) {
        markerRef.current.remove();
        markerRef.current = null;
      }
      return;
    }

    if (!markerRef.current) {
      const marker = new Marker({
        element: createPinElement(),
        anchor: 'bottom',
        draggable: true,
      })
        .setLngLat([lng, lat])
        .addTo(map);
      marker.on('dragend', () => {
        const pos = marker.getLngLat();
        onPickRef.current(round6(pos.lat), round6(pos.lng));
      });
      markerRef.current = marker;
    } else {
      markerRef.current.setLngLat([lng, lat]);
    }

    map.flyTo({
      center: [lng, lat],
      zoom: Math.max(map.getZoom(), 15.5),
      duration: 500,
    });
  }, [lat, lng]);

  return (
    <div className="relative h-[240px] w-full overflow-hidden rounded-xl border border-[#D4D9DF] bg-slate-100">
      <div
        ref={containerRef}
        aria-label="Interactive Ola Maps location picker"
        className="h-full w-full"
      />
      {loading && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-white/80 text-xs font-semibold text-[#5A626D]">
          <Loader2 className="h-5 w-5 animate-spin text-[#F9105E]" aria-hidden="true" />
          Loading Ola Maps…
        </div>
      )}
      <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-white/92 px-2 py-0.5 text-[10px] font-extrabold tracking-tight text-[#181818] shadow-sm backdrop-blur-sm">
        Ola Maps
      </span>
    </div>
  );
}
