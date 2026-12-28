import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

interface LocationMapPickerProps {
  lat: number | null;
  lng: number | null;
  onPick: (lat: number, lng: number) => void;
  heightClassName?: string;
  showBadge?: boolean;
}

const INDIA_DEFAULT_CENTER: [number, number] = [18.5204, 73.8567];

const PIN_ICON = L.divIcon({
  className: 'shopwithus-map-pin',
  html: `
    <div style="position:relative;width:30px;height:40px;transform:translate(-50%,-100%);">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 32" width="30" height="40" style="filter:drop-shadow(0 3px 6px rgba(0,0,0,0.35));">
        <path d="M12 0C5.37 0 0 5.37 0 12c0 8.5 12 20 12 20s12-11.5 12-20C24 5.37 18.63 0 12 0z" fill="#F9105E"/>
        <circle cx="12" cy="11.5" r="5" fill="#FFFFFF"/>
      </svg>
    </div>
  `,
  iconSize: [0, 0],
  iconAnchor: [0, 0],
});

export function LocationMapPicker({
  lat,
  lng,
  onPick,
  heightClassName = 'h-[240px]',
  showBadge = true,
}: LocationMapPickerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const hasCoords = typeof lat === 'number' && typeof lng === 'number';
    const initialCenter: [number, number] = hasCoords ? [lat, lng] : INDIA_DEFAULT_CENTER;
    const initialZoom = hasCoords ? 16 : 11;

    const map = L.map(containerRef.current, {
      center: initialCenter,
      zoom: initialZoom,
      zoomControl: true,
      attributionControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap',
    }).addTo(map);

    map.on('click', (evt: L.LeafletMouseEvent) => {
      const nextLat = Math.round(evt.latlng.lat * 1_000_000) / 1_000_000;
      const nextLng = Math.round(evt.latlng.lng * 1_000_000) / 1_000_000;
      onPickRef.current(nextLat, nextLng);
    });

    mapRef.current = map;

    if (hasCoords) {
      const marker = L.marker([lat, lng], { draggable: true, icon: PIN_ICON }).addTo(map);
      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        onPickRef.current(
          Math.round(pos.lat * 1_000_000) / 1_000_000,
          Math.round(pos.lng * 1_000_000) / 1_000_000,
        );
      });
      markerRef.current = marker;
    }

    // Ensure proper layout inside animated bottom sheet / modal.
    const resizeTimer = window.setTimeout(() => {
      map.invalidateSize();
    }, 180);

    return () => {
      window.clearTimeout(resizeTimer);
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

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
      const marker = L.marker([lat, lng], { draggable: true, icon: PIN_ICON }).addTo(map);
      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        onPickRef.current(
          Math.round(pos.lat * 1_000_000) / 1_000_000,
          Math.round(pos.lng * 1_000_000) / 1_000_000,
        );
      });
      markerRef.current = marker;
    } else {
      markerRef.current.setLatLng([lat, lng]);
    }

    map.setView([lat, lng], Math.max(map.getZoom(), 16), { animate: true });
    map.invalidateSize();
  }, [lat, lng]);

  return (
    <div className={`relative ${heightClassName} w-full overflow-hidden rounded-xl border border-[#D4D9DF] bg-slate-100`}>
      <div
        ref={containerRef}
        aria-label="Interactive OpenStreetMap delivery location map"
        className="h-full w-full"
        style={{ zIndex: 0 }}
      />
      {showBadge && (
        <span className="pointer-events-none absolute left-2 top-2 z-[400] rounded-md bg-white/92 px-2 py-0.5 text-[10px] font-extrabold tracking-tight text-[#181818] shadow-sm backdrop-blur-sm">
          OpenStreetMap
        </span>
      )}
    </div>
  );
}
