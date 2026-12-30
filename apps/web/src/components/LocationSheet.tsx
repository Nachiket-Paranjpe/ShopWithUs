import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  CheckCircle2,
  Loader2,
  LocateFixed,
  MapPin,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  CreateLocationInputSchema,
  type CreateLocationInput,
  type LocationItem,
} from '@quicksync/shared';
import { api, type GeocodePlace } from '../api';
import { useDialogFocusTrap } from '../lib/focusTrap';

const LocationMapPicker = lazy(() =>
  import('./LocationMapPicker').then((m) => ({ default: m.LocationMapPicker })),
);
const MapplsPlacePicker = lazy(() =>
  import('./MapplsPlacePicker').then((m) => ({ default: m.MapplsPlacePicker })),
);
const OlaMapPicker = lazy(() =>
  import('./OlaMapPicker').then((m) => ({ default: m.OlaMapPicker })),
);

// Flip to true once VITE_MAPPLS_ACCESS_TOKEN is active & localhost is whitelisted in Mappls Console.
const ENABLE_MAPPLS_PICKER = false;

interface LocationSheetProps {
  isOpen: boolean;
  providerName?: string;
  locations: LocationItem[];
  onClose: () => void;
  onSelectDefault: (id: string) => Promise<void>;
  onCreateLocation: (input: CreateLocationInput) => Promise<void>;
  onUpdateLocation: (id: string, input: CreateLocationInput) => Promise<void>;
  onDeleteLocation: (id: string) => Promise<void>;
  onClearLocations: () => Promise<void>;
}

function parseCityStateFromDisplay(displayName: string): { city: string; state: string } {
  const parts = displayName
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p && !/^\d{6}$/.test(p) && p.toLowerCase() !== 'india');
  if (parts.length >= 2) {
    return {
      city: parts[parts.length - 2].slice(0, 60),
      state: parts[parts.length - 1].slice(0, 60),
    };
  }
  return { city: '', state: '' };
}

export function LocationSheet({
  isOpen,
  providerName,
  locations,
  onClose,
  onSelectDefault,
  onCreateLocation,
  onUpdateLocation,
  onDeleteLocation,
  onClearLocations,
}: LocationSheetProps) {
  const containerRef = useDialogFocusTrap(isOpen, onClose);
  const mapplsToken = ENABLE_MAPPLS_PICKER
    ? (import.meta.env.VITE_MAPPLS_ACCESS_TOKEN ?? '').trim()
    : '';
  const [mapEngine, setMapEngine] = useState<'mappls' | 'osm'>(
    ENABLE_MAPPLS_PICKER && mapplsToken ? 'mappls' : 'osm',
  );
  const [mapConfig, setMapConfig] = useState<{
    provider: 'ola_maps' | 'mappls' | 'openstreetmap_nominatim';
    olaStyleUrl: string | null;
  }>({ provider: 'openstreetmap_nominatim', olaStyleUrl: null });
  const [mapViewTab, setMapViewTab] = useState<'ola' | 'osm'>('ola');
  const [olaMapFailed, setOlaMapFailed] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Authoritative Complete Postal Address fields
  const [label, setLabel] = useState('Home');
  const [flatDetails, setFlatDetails] = useState('');
  const [buildingName, setBuildingName] = useState('');
  const [area, setArea] = useState('');
  const [landmark, setLandmark] = useState('');
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('');
  const [pincode, setPincode] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactNumber, setContactNumber] = useState('');

  // Optional Map Pin Guide state (never overwrites Flat/Building/Landmark/Recipient)
  const [mapQuery, setMapQuery] = useState('');
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [pinSourceLabel, setPinSourceLabel] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<GeocodePlace[]>([]);
  const [searching, setSearching] = useState(false);
  const [reverseBusy, setReverseBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const suppressSearchRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    void api
      .getMapConfig()
      .then((cfg) => {
        if (!cancelled) {
          setMapConfig(cfg);
          setOlaMapFailed(false);
          if (cfg.provider !== 'ola_maps') {
            setMapViewTab('osm');
          }
        }
      })
      .catch(() => {
        // Keep safe fallback silently if map-config fails
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && locations.length === 0) {
      setShowAddForm(true);
    }
  }, [isOpen, locations.length]);

  // Debounced live search strictly for the Map Guide box (never mutates user's flat/building fields)
  useEffect(() => {
    if (!isOpen || !showAddForm) return;
    if (suppressSearchRef.current) {
      suppressSearchRef.current = false;
      return;
    }
    const q = mapQuery.trim();
    if (q.length < 3) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setSearching(true);
      setGeoError(null);
      void api
        .geocodeLocation(q, pincode.trim().length === 6 ? pincode.trim() : undefined)
        .then((results) => setSearchResults(results))
        .catch((err) => {
          setGeoError(err instanceof Error ? err.message : 'Map lookup unavailable.');
          setSearchResults([]);
        })
        .finally(() => setSearching(false));
    }, 450);
    return () => window.clearTimeout(timer);
  }, [mapQuery, pincode, isOpen, showAddForm]);

  if (!isOpen) return null;

  const applyMapGuidePlace = (place: GeocodePlace) => {
    suppressSearchRef.current = true;
    setCoords({ lat: place.lat, lng: place.lng });
    setPinSourceLabel(place.displayName);
    setMapQuery(place.shortArea);
    setSearchResults([]);
    setGeoError(null);

    // Helpful fill only — keeps any Flat/House/Building/Landmark/Recipient the user already typed!
    if (!area.trim()) {
      setArea(place.shortArea);
    }
    if (!pincode.trim() && place.pincode) {
      setPincode(place.pincode);
    }
    const parsed = parseCityStateFromDisplay(place.displayName);
    if (!city.trim() && parsed.city) setCity(parsed.city);
    if (!stateName.trim() && parsed.state) setStateName(parsed.state);
  };

  const handleMapOrGpsPick = async (lat: number, lng: number) => {
    setCoords({ lat, lng });
    setReverseBusy(true);
    setGeoError(null);
    try {
      const place = await api.reverseGeocodeLocation(lat, lng);
      if (place) {
        applyMapGuidePlace({ ...place, lat, lng });
      } else {
        setPinSourceLabel(`Pinned at ${lat.toFixed(6)}, ${lng.toFixed(6)}`);
      }
    } catch (err) {
      setGeoError(err instanceof Error ? err.message : 'Could not look up pin area.');
      setPinSourceLabel(`Pinned at ${lat.toFixed(6)}, ${lng.toFixed(6)}`);
    } finally {
      setReverseBusy(false);
    }
  };

  const handleUseGps = () => {
    setGeoError(null);
    if (!navigator.geolocation) {
      setGeoError('Geolocation is not supported in this browser.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        void handleMapOrGpsPick(
          Math.round(pos.coords.latitude * 1_000_000) / 1_000_000,
          Math.round(pos.coords.longitude * 1_000_000) / 1_000_000,
        );
      },
      () => {
        setGeoError('Could not read GPS location. Allow browser permission or type your address manually.');
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const handleFindOnMapFromPostal = async () => {
    const q = [buildingName.trim(), area.trim(), city.trim(), stateName.trim()]
      .filter(Boolean)
      .join(', ');
    if (!q && pincode.trim().length < 6) {
      setGeoError('Enter your building, area, or pincode first to locate it on the map.');
      return;
    }
    setSearching(true);
    setGeoError(null);
    try {
      const results = await api.geocodeLocation(
        q,
        pincode.trim().length === 6 ? pincode.trim() : undefined,
      );
      setSearchResults(results);
      if (results.length > 0) {
        setCoords({ lat: results[0].lat, lng: results[0].lng });
        setPinSourceLabel(results[0].displayName);
      } else {
        setGeoError('No exact pin match found — drag the map pin manually if you want GPS attached.');
      }
    } catch (err) {
      setGeoError(err instanceof Error ? err.message : 'Map lookup failed.');
    } finally {
      setSearching(false);
    }
  };

  const handleSelect = async (id: string) => {
    try {
      setSelectingId(id);
      await onSelectDefault(id);
      onClose();
    } finally {
      setSelectingId(null);
    }
  };

  const resetForm = () => {
    setEditingId(null);
    setLabel('Home');
    setFlatDetails('');
    setBuildingName('');
    setArea('');
    setLandmark('');
    setCity('');
    setStateName('');
    setPincode('');
    setContactName('');
    setContactNumber('');
    setMapQuery('');
    setCoords(null);
    setPinSourceLabel(null);
    setSearchResults([]);
    setFormError(null);
    setGeoError(null);
  };

  const handleStartEdit = (loc: LocationItem) => {
    suppressSearchRef.current = true;
    setEditingId(loc.id);
    setLabel(loc.label);
    setFlatDetails(loc.flatDetails ?? '');
    setBuildingName(loc.buildingName ?? '');
    setArea(loc.area);
    setLandmark(loc.landmark ?? '');
    setCity(loc.city ?? '');
    setStateName(loc.state ?? '');
    setPincode(loc.pincode);
    setContactName(loc.contactName ?? '');
    setContactNumber(loc.contactNumber ?? '');
    setMapQuery(loc.area);
    if (typeof loc.lat === 'number' && typeof loc.lng === 'number') {
      setCoords({ lat: loc.lat, lng: loc.lng });
      setPinSourceLabel(`${loc.area} (${loc.pincode})`);
    } else {
      setCoords(null);
      setPinSourceLabel(null);
    }
    setSearchResults([]);
    setFormError(null);
    setGeoError(null);
    setShowAddForm(true);
  };

  const handleClearAll = async () => {
    try {
      setClearing(true);
      await onClearLocations();
      resetForm();
      setShowAddForm(true);
    } finally {
      setClearing(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!flatDetails.trim()) {
      setFormError('Enter your Flat / House No. / Floor.');
      return;
    }
    if (!buildingName.trim()) {
      setFormError('Enter your Building / Society name.');
      return;
    }
    const normalizedMobile = contactNumber.trim().replace(/^\+91/, '');
    if (!/^[6-9]\d{9}$/.test(normalizedMobile)) {
      setFormError('Enter a valid 10-digit Indian mobile number to attach this address.');
      return;
    }

    const fullAddress = [
      flatDetails.trim(),
      buildingName.trim(),
      area.trim(),
      landmark.trim() ? `Near ${landmark.trim()}` : '',
      city.trim(),
      stateName.trim(),
      pincode.trim(),
    ]
      .filter(Boolean)
      .join(', ');

    const parsed = CreateLocationInputSchema.safeParse({
      label: label.trim(),
      flatDetails: flatDetails.trim(),
      buildingName: buildingName.trim(),
      area: area.trim(),
      landmark: landmark.trim() || null,
      city: city.trim() || null,
      state: stateName.trim() || null,
      pincode: pincode.trim(),
      fullAddress,
      contactName: contactName.trim() || null,
      contactNumber: normalizedMobile,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
      isDefault: true,
    });

    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Please check the entered postal address.');
      return;
    }

    try {
      setIsSubmitting(true);
      if (editingId) {
        const existingLoc = locations.find((l) => l.id === editingId);
        await onUpdateLocation(editingId, {
          ...parsed.data,
          isDefault: existingLoc?.isDefault ?? true,
        });
      } else {
        await onCreateLocation(parsed.data);
      }
      resetForm();
      setShowAddForm(false);
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not save address.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/45 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="location-sheet-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-up flex max-h-[95vh] w-full max-w-[580px] flex-col overflow-hidden rounded-t-[20px] bg-white shadow-2xl sm:min-h-[560px] sm:rounded-[20px]"
      >
        <div className="flex justify-center pt-2.5 sm:hidden" aria-hidden="true">
          <span className="h-1 w-10 rounded-full bg-slate-300" />
        </div>

        <div className="flex items-center justify-between border-b border-[#EBEBEB] px-4 py-3">
          <div>
            <h2
              id="location-sheet-title"
              className="font-display text-[17px] font-extrabold text-[#181818]"
            >
              {providerName ? `${providerName} Delivery Address` : 'Delivery Address'}
            </h2>
            <p className="text-xs text-[#5A626D]">
              Delivery uses your exact postal address — map is a guide to drop a pin
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close delivery address picker"
            className="flex h-11 w-11 items-center justify-center rounded-full bg-[#F4F6F8] text-[#181818] hover:bg-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="overflow-y-auto px-4 py-3.5 pb-safe">
          {locations.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#D4D9DF] bg-[#F8FAFC] px-4 py-3.5 text-center text-xs text-[#5A626D]">
              No saved addresses yet. Enter your complete postal address below.
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#5A626D]">
                  Saved Addresses ({locations.length})
                </span>
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => void handleClearAll()}
                  className="text-[11px] font-bold text-rose-700 hover:underline disabled:opacity-50"
                >
                  {clearing ? 'Clearing…' : 'Clear all'}
                </button>
              </div>
              {locations.map((loc) => {
                const isDefault = loc.isDefault;
                const displayAddress = loc.fullAddress || loc.area;
                return (
                  <div
                    key={loc.id}
                    className={`flex min-h-[56px] w-full items-start gap-2 rounded-xl border px-3 py-2.5 transition ${
                      isDefault
                        ? 'border-[#0C831F] bg-[#F7FFF9]'
                        : 'border-[#EBEBEB] bg-white hover:bg-[#F7F9FB]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void handleSelect(loc.id)}
                      disabled={selectingId === loc.id}
                      className="flex min-w-0 flex-1 items-start gap-3 text-left"
                    >
                      <span
                        className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                          isDefault ? 'bg-[#0C831F] text-white' : 'bg-[#F4F6F8] text-[#4B5563]'
                        }`}
                      >
                        <MapPin className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-display text-sm font-bold text-[#181818]">
                            {loc.label}
                          </span>
                          <span className="tabular-nums rounded bg-[#F4F6F8] px-1.5 py-0.5 text-[10.5px] font-bold text-[#4B5563]">
                            {loc.pincode}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs leading-snug text-[#374151]">
                          {displayAddress}
                        </p>
                        {(loc.contactName || loc.contactNumber) && (
                          <p className="mt-0.5 text-[10.5px] text-[#5A626D]">
                            {[loc.contactName, loc.contactNumber].filter(Boolean).join(' · ')}
                          </p>
                        )}
                        {typeof loc.lat === 'number' && typeof loc.lng === 'number' && (
                          <p className="mt-0.5 tabular-nums font-mono text-[10px] text-[#66707D]">
                            Map pin: {loc.lat.toFixed(6)}, {loc.lng.toFixed(6)}
                          </p>
                        )}
                      </div>
                      {isDefault && (
                        <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#0C831F] text-white">
                          <Check className="h-3.5 w-3.5 stroke-[3]" aria-hidden="true" />
                        </span>
                      )}
                    </button>
                    <div className="flex shrink-0 flex-col gap-1">
                      <button
                        type="button"
                        onClick={() => handleStartEdit(loc)}
                        aria-label={`Edit ${loc.label}`}
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[#4B5563] hover:bg-slate-100 hover:text-[#181818]"
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void onDeleteLocation(loc.id)}
                        aria-label={`Delete ${loc.label}`}
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[#66707D] hover:bg-rose-50 hover:text-rose-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {!showAddForm ? (
            <button
              type="button"
              onClick={() => setShowAddForm(true)}
              className="mt-3.5 flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-dashed border-[#0C831F] bg-[#F7FFF9] px-4 text-sm font-bold text-[#0A6E1A] transition hover:bg-emerald-50"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add new postal address
            </button>
          ) : (
            <form
              onSubmit={(e) => void handleSubmit(e)}
              className="mt-4 space-y-3.5 rounded-xl border border-[#EBEBEB] bg-[#F8FAFC] p-3.5"
            >
              {/* SECTION 1: AUTHORITATIVE COMPLETE POSTAL ADDRESS */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-display text-sm font-extrabold text-[#181818]">
                    {editingId ? 'Edit Saved Address' : 'Complete Postal Address (Delivery)'}
                  </h3>
                  <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-900">
                    Used for delivery
                  </span>
                </div>

                {/* Label presets */}
                <div className="flex items-center gap-2">
                  {['Home', 'Work', 'Other'].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setLabel(preset)}
                      className={`min-h-[34px] rounded-full border px-3 text-xs font-bold transition ${
                        label === preset
                          ? 'border-[#0C831F] bg-[#0C831F] text-white'
                          : 'border-[#EBEBEB] bg-white text-[#4B5563]'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                  <input
                    id="loc-label"
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    maxLength={40}
                    aria-label="Address label"
                    placeholder="Custom label"
                    className="min-h-[34px] min-w-0 flex-1 rounded-lg border border-[#D4D9DF] bg-white px-2.5 text-xs text-[#181818]"
                    required
                  />
                </div>

                <input
                  id="loc-flat"
                  type="text"
                  value={flatDetails}
                  onChange={(e) => setFlatDetails(e.target.value)}
                  maxLength={120}
                  placeholder="Flat / House No. / Wing / Floor *"
                  aria-label="Flat or House number and floor"
                  className="min-h-[42px] w-full rounded-lg border border-[#D4D9DF] bg-white px-3 text-xs text-[#181818]"
                  required
                />

                <input
                  id="loc-building"
                  type="text"
                  value={buildingName}
                  onChange={(e) => setBuildingName(e.target.value)}
                  maxLength={120}
                  placeholder="Building / Society / Apartment Name *"
                  aria-label="Building or society name"
                  className="min-h-[42px] w-full rounded-lg border border-[#D4D9DF] bg-white px-3 text-xs text-[#181818]"
                  required
                />

                <input
                  id="loc-area"
                  type="text"
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  maxLength={120}
                  placeholder="Street / Locality / Area *"
                  aria-label="Street, locality, or area"
                  className="min-h-[42px] w-full rounded-lg border border-[#D4D9DF] bg-white px-3 text-xs text-[#181818]"
                  required
                />

                <input
                  id="loc-landmark"
                  type="text"
                  value={landmark}
                  onChange={(e) => setLandmark(e.target.value)}
                  maxLength={120}
                  placeholder="Nearby Landmark (optional)"
                  aria-label="Nearby landmark"
                  className="min-h-[42px] w-full rounded-lg border border-[#D4D9DF] bg-white px-3 text-xs text-[#181818]"
                />

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_112px]">
                  <input
                    id="loc-city"
                    type="text"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    maxLength={60}
                    placeholder="City"
                    aria-label="City"
                    className="min-h-[42px] w-full rounded-lg border border-[#D4D9DF] bg-white px-3 text-xs text-[#181818]"
                  />
                  <input
                    id="loc-state"
                    type="text"
                    value={stateName}
                    onChange={(e) => setStateName(e.target.value)}
                    maxLength={60}
                    placeholder="State"
                    aria-label="State"
                    className="min-h-[42px] w-full rounded-lg border border-[#D4D9DF] bg-white px-3 text-xs text-[#181818]"
                  />
                  <input
                    id="loc-pincode"
                    type="text"
                    inputMode="numeric"
                    pattern="\d{6}"
                    maxLength={6}
                    value={pincode}
                    onChange={(e) => setPincode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Pincode *"
                    aria-label="6-digit Indian Pincode"
                    className="tabular-nums min-h-[42px] w-full rounded-lg border border-[#D4D9DF] bg-white px-3 text-xs font-semibold text-[#181818]"
                    required
                  />
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    id="loc-contact-name"
                    type="text"
                    value={contactName}
                    onChange={(e) => setContactName(e.target.value)}
                    maxLength={80}
                    placeholder="Recipient Name (optional)"
                    aria-label="Recipient name"
                    className="min-h-[42px] w-full rounded-lg border border-[#D4D9DF] bg-white px-3 text-xs text-[#181818]"
                  />
                  <input
                    id="loc-contact-phone"
                    type="tel"
                    inputMode="numeric"
                    maxLength={13}
                    value={contactNumber}
                    onChange={(e) =>
                      setContactNumber(e.target.value.replace(/[^\d+]/g, '').slice(0, 13))
                    }
                    placeholder="10-digit Mobile *"
                    required
                    aria-label="Mobile number attached to this address"
                    className="tabular-nums min-h-[42px] w-full rounded-lg border border-[#D4D9DF] bg-white px-3 text-xs text-[#181818]"
                  />
                </div>
              </div>

              {/* SECTION 2: OPTIONAL MAP PIN GUIDE */}
              <div className="space-y-2 border-t border-[#E2E8F0] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <h4 className="text-xs font-extrabold text-[#181818]">
                        Map Guide (optional pin)
                      </h4>
                      <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                        {mapViewTab === 'ola' && mapConfig.provider === 'ola_maps' && !olaMapFailed
                          ? 'Ola Maps'
                          : mapConfig.provider === 'mappls'
                            ? 'Mappls'
                            : 'OpenStreetMap'}
                      </span>
                    </div>
                    <p className="text-[10.5px] text-[#5A626D]">
                      Helps pinpoint your area &amp; attach GPS for store switching.
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleFindOnMapFromPostal()}
                      disabled={searching}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#D4D9DF] bg-white px-2.5 text-[11px] font-bold text-[#181818] hover:bg-slate-50"
                    >
                      <Search className="h-3 w-3" aria-hidden="true" />
                      Locate on map
                    </button>
                    <button
                      type="button"
                      onClick={handleUseGps}
                      disabled={locating || reverseBusy}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#D4D9DF] bg-white px-2.5 text-[11px] font-bold text-[#181818] hover:bg-slate-50 disabled:opacity-60"
                    >
                      {locating ? (
                        <Loader2 className="h-3 w-3 animate-spin text-[#0C831F]" aria-hidden="true" />
                      ) : (
                        <LocateFixed className="h-3 w-3 text-[#0C831F]" aria-hidden="true" />
                      )}
                      Use GPS
                    </button>
                  </div>
                </div>

                {/* Map Provider Switcher (shown only when Mappls is enabled) */}
                {ENABLE_MAPPLS_PICKER && (
                  <div className="flex items-center gap-1.5 rounded-lg bg-[#EAECEF] p-1">
                    <button
                      type="button"
                      onClick={() => setMapEngine('osm')}
                      className={`flex-1 rounded-md py-1.5 text-[11px] font-extrabold transition ${
                        mapEngine === 'osm'
                          ? 'bg-white text-[#181818] shadow-sm'
                          : 'text-[#5A626D] hover:text-[#181818]'
                      }`}
                    >
                      OpenStreetMap
                    </button>
                    <button
                      type="button"
                      onClick={() => setMapEngine('mappls')}
                      className={`flex-1 rounded-md py-1.5 text-[11px] font-extrabold transition ${
                        mapEngine === 'mappls'
                          ? 'bg-white text-[#181818] shadow-sm'
                          : 'text-[#5A626D] hover:text-[#181818]'
                      }`}
                    >
                      Mappls (MapmyIndia)
                    </button>
                  </div>
                )}

                {/* Map area search bar (for OSM guide) */}
                {mapEngine === 'osm' && (
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#66707D]"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={mapQuery}
                      onChange={(e) => setMapQuery(e.target.value)}
                      placeholder="Search landmark or area to move map pin…"
                      aria-label="Search area on map"
                      className="min-h-[38px] w-full rounded-lg border border-[#D4D9DF] bg-white pl-8 pr-8 text-xs text-[#181818]"
                    />
                    {searching && (
                      <Loader2
                        className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[#0C831F]"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                )}

                {mapEngine === 'osm' && searchResults.length > 0 && (
                  <div className="max-h-36 overflow-y-auto rounded-lg border border-[#D4D9DF] bg-white shadow-sm">
                    <ul className="divide-y divide-[#F1F3F5]">
                      {searchResults.map((place, idx) => (
                        <li key={`${place.lat}-${place.lng}-${idx}`}>
                          <button
                            type="button"
                            onClick={() => applyMapGuidePlace(place)}
                            className="flex w-full items-start gap-2 px-2.5 py-2 text-left text-[11px] hover:bg-[#F7FFF9]"
                          >
                            <MapPin className="mt-0.5 h-3 w-3 shrink-0 text-[#F9105E]" aria-hidden="true" />
                            <div className="min-w-0 flex-1">
                              <p className="line-clamp-2 font-semibold text-[#181818]">
                                {place.displayName}
                              </p>
                              <p className="mt-0.5 tabular-nums font-mono text-[10px] text-emerald-700">
                                {place.pincode ? `PIN ${place.pincode} · ` : ''}
                                {place.lat.toFixed(6)}, {place.lng.toFixed(6)}
                                <span className="ml-1.5 rounded bg-slate-100 px-1 py-0.5 font-sans font-semibold text-slate-600">
                                  {place.source === 'ola_maps'
                                    ? 'Ola Maps'
                                    : place.source === 'mappls'
                                      ? 'Mappls'
                                      : 'OSM'}
                                </span>
                              </p>
                            </div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Map View Tabs: Ola Maps | OpenStreetMap */}
                {mapConfig.provider === 'ola_maps' && mapConfig.olaStyleUrl && (
                  <div
                    role="tablist"
                    aria-label="Map provider view"
                    className="flex items-center gap-1 rounded-lg bg-[#EFEAF6] p-1"
                  >
                    {(
                      [
                        { id: 'ola', label: 'Ola Maps' },
                        { id: 'osm', label: 'OpenStreetMap' },
                      ] as const
                    ).map((tab) => {
                      const active = mapViewTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => {
                            setMapViewTab(tab.id);
                            if (tab.id === 'ola') {
                              setOlaMapFailed(false);
                              setGeoError(null);
                            }
                          }}
                          className={`min-h-[34px] flex-1 rounded-md px-2 text-[11px] font-extrabold transition ${
                            active
                              ? 'bg-white text-[#4B0C80] shadow-sm'
                              : 'text-[#605668] hover:text-[#1C1026]'
                          }`}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                <Suspense fallback={<div className="h-[220px] animate-pulse rounded-xl bg-slate-100" />}>
                {ENABLE_MAPPLS_PICKER && mapEngine === 'mappls' ? (
                  mapplsToken ? (
                    <MapplsPlacePicker
                      accessToken={mapplsToken}
                      initialLat={coords?.lat ?? null}
                      initialLng={coords?.lng ?? null}
                      onSelect={(place) => applyMapGuidePlace(place)}
                      onFallbackToOsm={() => setMapEngine('osm')}
                    />
                  ) : (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-950">
                      Add <code>VITE_MAPPLS_ACCESS_TOKEN</code> in <code>.env</code> and whitelist{' '}
                      <code>http://localhost:5173</code> in Mappls Console, or use Ola Maps / OpenStreetMap.
                    </div>
                  )
                ) : mapViewTab === 'ola' && mapConfig.provider === 'ola_maps' && mapConfig.olaStyleUrl && !olaMapFailed ? (
                  <OlaMapPicker
                    styleUrl={mapConfig.olaStyleUrl}
                    lat={coords?.lat ?? null}
                    lng={coords?.lng ?? null}
                    onPick={(lat, lng) => void handleMapOrGpsPick(lat, lng)}
                    onError={(msg) => {
                      setOlaMapFailed(true);
                      setGeoError(msg);
                    }}
                  />
                ) : mapViewTab === 'ola' && olaMapFailed ? (
                  <div className="flex h-[240px] flex-col items-center justify-center gap-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-center text-xs text-amber-950">
                    <p className="font-semibold">Ola Maps could not load tiles right now.</p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setOlaMapFailed(false);
                          setGeoError(null);
                        }}
                        className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                      >
                        Retry Ola Maps
                      </button>
                      <button
                        type="button"
                        onClick={() => setMapViewTab('osm')}
                        className="rounded-lg bg-[#4B0C80] px-3 py-1.5 text-[11px] font-bold text-white"
                      >
                        Switch to OpenStreetMap
                      </button>
                    </div>
                  </div>
                ) : (
                  <LocationMapPicker
                    lat={coords?.lat ?? null}
                    lng={coords?.lng ?? null}
                    onPick={(lat, lng) => void handleMapOrGpsPick(lat, lng)}
                  />
                )}
                </Suspense>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[10.5px]">
                  <span className="inline-flex min-w-0 items-center gap-1.5 font-mono font-bold tabular-nums text-[#374151]">
                    {reverseBusy ? (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        Reading pin area…
                      </>
                    ) : coords ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
                        Pin: {coords.lat.toFixed(6)}, {coords.lng.toFixed(6)}
                      </>
                    ) : (
                      'No pin attached (optional — delivery uses your postal address above)'
                    )}
                  </span>
                </div>
                {pinSourceLabel && (
                  <p className="truncate text-[10px] text-[#66707D]">
                    Map guide near: {pinSourceLabel}
                  </p>
                )}
              </div>

              {geoError && (
                <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">
                  {geoError}
                </p>
              )}

              {formError && (
                <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                  {formError}
                </p>
              )}

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    resetForm();
                    setShowAddForm(false);
                  }}
                  className="min-h-[44px] flex-1 rounded-xl border border-[#D4D9DF] bg-white px-3 text-sm font-bold text-[#4B5563]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="min-h-[44px] flex-[1.6] rounded-xl bg-[#0C831F] px-3 text-sm font-bold text-white transition hover:bg-[#096B19] disabled:opacity-60"
                >
                  {isSubmitting
                    ? 'Saving…'
                    : editingId
                      ? 'Update Delivery Address'
                      : 'Save Delivery Address'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
