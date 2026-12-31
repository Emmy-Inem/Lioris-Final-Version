// Static landmark catalog lives in src/data/campusLandmarks.ts; re-exported here for backwards compatibility.
import { supabase } from './supabase';
export {
  CAMPUS_CENTERS,
  CAMPUS_LANDMARKS,
  type CampusCenter,
  type CampusLandmark,
} from '../data/campusLandmarks';
import {
  CAMPUS_CENTERS,
  CAMPUS_LANDMARKS,
  type CampusLandmark,
} from '../data/campusLandmarks';

/**
 * Calculates straight-line distance in meters between two geocoordinates using the Haversine formula.
 */
export function calculateDistanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000; // metres
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

/**
 * Formats distance in meters into human-readable metric and walking ETA (80 meters/min).
 */
export function formatDistanceAndEta(meters: number): { distanceText: string; etaText: string } {
  const distanceText = meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${meters} m`;
  const minutes = Math.max(1, Math.round(meters / 80));
  const etaText = minutes === 1 ? '1 min walk' : `${minutes} min walk`;
  return { distanceText, etaText };
}

/**
 * Queries OpenStreetMap (Overpass) for live amenities (ATMs, food, health, study areas) around a campus.
 *
 * The request goes through the `overpass-proxy` Supabase edge function: overpass-api.de answers any
 * browser User-Agent with a 406 that has no CORS headers, so a direct browser call can never succeed.
 * Results are cached per campus for 30 minutes because the upstream is slow (10-20s).
 */
const OVERPASS_CACHE_TTL_MS = 30 * 60 * 1000;
const overpassCache = new Map<string, { at: number; data: any }>();

export async function fetchOverpassCampusAmenities(
  campusCode: string,
  userLat?: number,
  userLon?: number
): Promise<CampusLandmark[]> {
  const normalizedCampus = (campusCode && campusCode !== 'GLOBAL' ? campusCode : 'UNILAG').toUpperCase();
  const center = CAMPUS_CENTERS[normalizedCampus] || CAMPUS_CENTERS.UNILAG || CAMPUS_CENTERS.UI;
  const centerLat = center.latitude;
  const centerLon = center.longitude;

  try {
    let data: any = null;
    const cached = overpassCache.get(normalizedCampus);
    if (cached && Date.now() - cached.at < OVERPASS_CACHE_TTL_MS) {
      data = cached.data;
    } else {
      try {
        const { data: invokeData, error: invokeErr } = await supabase.functions.invoke('overpass-proxy', {
          body: { lat: centerLat, lon: centerLon },
        });
        if (!invokeErr && invokeData) {
          data = invokeData;
          overpassCache.set(normalizedCampus, { at: Date.now(), data });
        }
      } catch (invokeFailure) {
        console.warn('[CampusMap] overpass-proxy invocation error:', invokeFailure);
      }
    }

    if (data) {
      const elements: any[] = data.elements || [];

      const liveLandmarks = elements
        .filter((el: any) => el.tags && (el.tags.name || el.tags.amenity || el.tags.operator))
        .map((el: any) => {
          const lat = el.lat || el.center?.lat || centerLat;
          const lon = el.lon || el.center?.lon || centerLon;
          const amenity = el.tags.amenity || '';
          const name = el.tags.name || el.tags.operator || `${amenity.toUpperCase()} Point`;

          let category: CampusLandmark['category'] = 'Administrative';
          if (amenity === 'atm' || amenity === 'bank') category = 'ATM & Bank';
          else if (amenity === 'clinic' || amenity === 'pharmacy' || amenity === 'hospital') category = 'Medical';
          else if (amenity === 'cafe' || amenity === 'restaurant' || amenity === 'fast_food') category = 'Food & Social';
          else if (amenity === 'library') category = 'Library';
          else if (el.tags.building === 'university' || el.tags.building === 'college') category = 'Lecture Hall';

          const dist = calculateDistanceMeters(
            userLat || centerLat,
            userLon || centerLon,
            lat,
            lon
          );

          return {
            id: `osm-${el.id}`,
            name,
            campus: normalizedCampus,
            category,
            latitude: lat,
            longitude: lon,
            description: el.tags['description'] || el.tags['addr:street'] || `Verified OpenStreetMap ${category} on campus.`,
            walkingTip: el.tags['opening_hours'] ? `Hours: ${el.tags['opening_hours']}` : 'Open to campus community',
            amenityType: amenity,
            isOsmLive: true,
            distanceMeters: dist,
          };
        });

      if (liveLandmarks.length > 0) {
        const local = getCampusLandmarks(normalizedCampus);
        const combined = [...local, ...liveLandmarks];
        const seen = new Set<string>();
        return combined.filter((item: CampusLandmark) => {
          if (item.campus.toUpperCase() !== normalizedCampus) return false;
          const key = item.name.toLowerCase().trim();
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      }
    }
  } catch (err) {
    console.warn('[Overpass OSM] API fetch failed, falling back to local campus catalog:', err);
  }

  return getCampusLandmarks(normalizedCampus);
}

export function getCampusLandmarks(campusFilter?: string | null): CampusLandmark[] {
  if (!campusFilter || campusFilter.toUpperCase() === 'GLOBAL') return CAMPUS_LANDMARKS;
  const upper = campusFilter.toUpperCase();
  return CAMPUS_LANDMARKS.filter((l) => l.campus.toUpperCase() === upper);
}

export function searchLandmarks(
  query: string,
  campus?: string | null,
  customList?: CampusLandmark[]
): CampusLandmark[] {
  const campusUpper = (campus && campus.toUpperCase() !== 'GLOBAL') ? campus.toUpperCase() : null;
  const base = customList || getCampusLandmarks(campusUpper);
  const scoped = campusUpper ? base.filter((l) => l.campus.toUpperCase() === campusUpper) : base;
  const q = query.toLowerCase().trim();
  if (!q) return scoped;
  return scoped.filter(
    (l) =>
      l.name.toLowerCase().includes(q) ||
      (l.shortCode && l.shortCode.toLowerCase().includes(q)) ||
      l.category.toLowerCase().includes(q) ||
      l.description.toLowerCase().includes(q) ||
      (l.walkingTip && l.walkingTip.toLowerCase().includes(q))
  );
}

export function getOsmEmbedUrl(lat: number, lon: number, _zoom: number = 17): string {
  const delta = 0.003;
  const minLon = lon - delta;
  const minLat = lat - delta;
  const maxLon = lon + delta;
  const maxLat = lat + delta;
  return `https://www.openstreetmap.org/export/embed.html?bbox=${minLon}%2C${minLat}%2C${maxLon}%2C${maxLat}&layer=mapnik&marker=${lat}%2C${lon}`;
}

export function getDirectionsUrl(toLat: number, toLon: number, name?: string): string {
  // `name` is accepted for callers that want a human-readable label, but
  // Google Maps' `destination_place_id` expects an actual Google Place ID,
  // not free text - passing a name there is silently ignored and Maps falls
  // back to the lat/lon destination below, so we just rely on that directly.
  void name;
  return `https://www.google.com/maps/dir/?api=1&destination=${toLat},${toLon}`;
}
