import { describe, expect, it } from 'vitest';
import {
  buildShortArea,
  extractIndianPincode,
  normalizeMapplsRevGeocodeResult,
  normalizeNominatimItem,
  normalizeOlaGeocodeItem,
} from './geocoder.js';

describe('geocoder helpers', () => {
  it('extracts valid 6-digit Indian pincodes from postcode or display name', () => {
    expect(extractIndianPincode('411068')).toBe('411068');
    expect(extractIndianPincode('411 051')).toBe('411051');
    expect(extractIndianPincode(undefined, 'Nanded City, Pune, Maharashtra, 411051, India')).toBe('411051');
    expect(extractIndianPincode('invalid', 'No digits here')).toBeNull();
  });

  it('builds deduplicated shortArea strings capped to 80 chars', () => {
    const area = buildShortArea({
      road: 'Sinhagad Road',
      suburb: 'Nanded',
      city: 'Pune',
      state: 'Maharashtra',
    });
    expect(area).toBe('Sinhagad Road, Nanded, Pune, Maharashtra');
  });

  it('normalizes Nominatim responses with 6-decimal coordinates and rejects invalid coords', () => {
    const normalized = normalizeNominatimItem({
      display_name: 'Nanded City, Pune, Maharashtra, 411051, India',
      lat: '18.4571846123',
      lon: '73.8028688456',
      address: {
        suburb: 'Nanded City',
        city: 'Pune',
        state: 'Maharashtra',
        postcode: '411051',
      },
    });
    expect(normalized).toEqual({
      displayName: 'Nanded City, Pune, Maharashtra, 411051, India',
      shortArea: 'Nanded City, Pune, Maharashtra',
      pincode: '411051',
      lat: 18.457185,
      lng: 73.802869,
      source: 'openstreetmap_nominatim',
    });

    expect(
      normalizeNominatimItem({
        display_name: 'Bad coord',
        lat: '999',
        lon: '73.8',
      }),
    ).toBeNull();
  });

  it('normalizes Mappls reverse geocode results with exact requested pin coords', () => {
    const result = normalizeMapplsRevGeocodeResult(
      {
        houseNumber: '501',
        street: 'Nanded City Road',
        subLocality: 'Nanded City',
        city: 'Pune',
        state: 'Maharashtra',
        pincode: '411068',
        formatted_address: '501, Nanded City Road, Nanded City, Pune, Maharashtra, 411068',
        lat: '18.456300',
        lng: '73.785500',
      },
      18.456273,
      73.785522,
    );
    expect(result).toEqual({
      displayName: '501, Nanded City Road, Nanded City, Pune, Maharashtra, 411068',
      shortArea: '501 Nanded City Road, Nanded City, Pune, Maharashtra',
      pincode: '411068',
      lat: 18.456273,
      lng: 73.785522,
      source: 'mappls',
    });
  });

  it('normalizes Ola Maps geocode and reverse-geocode payloads with postal_code', () => {
    const result = normalizeOlaGeocodeItem({
      formatted_address: 'Nanded City, Pune, Maharashtra 411041, India',
      geometry: { location: { lat: 18.4599542, lng: 73.7855718 } },
      address_components: [
        { long_name: 'Nanded City Road', types: ['route'] },
        { long_name: 'Nanded City', types: ['sublocality_level_1', 'sublocality'] },
        { long_name: 'Pune', types: ['locality'] },
        { long_name: 'Maharashtra', types: ['administrative_area_level_1'] },
        { long_name: '411041', types: ['postal_code'] },
      ],
    });
    expect(result).toEqual({
      displayName: 'Nanded City, Pune, Maharashtra 411041, India',
      shortArea: 'Nanded City Road, Nanded City, Pune, Maharashtra',
      pincode: '411041',
      lat: 18.459954,
      lng: 73.785572,
      source: 'ola_maps',
    });

    expect(
      normalizeOlaGeocodeItem({
        description: 'Suggestion without inline geometry',
      }),
    ).toBeNull();
  });
});
