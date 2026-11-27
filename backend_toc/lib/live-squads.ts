import { normalizeSquadIconKey } from "@/lib/squad-icons";

export type LiveSquad = {
  sessionId: string;
  eventId: string;
  squadId: string;
  squadCode: string;
  squadName: string;
  isOnline: boolean;
  lastLatitude: number | null;
  lastLongitude: number | null;
  lastAccuracy: number | null;
  lastFixAt: string | null;
  mapColor: string;
  mapIconKey: string;
};

export function hasCoordinates(squad: LiveSquad): boolean {
  return (
    typeof squad.lastLatitude === "number" &&
    typeof squad.lastLongitude === "number" &&
    !Number.isNaN(squad.lastLatitude) &&
    !Number.isNaN(squad.lastLongitude)
  );
}

export function normalizeMapColor(raw: string | null | undefined): string {
  const v = (raw ?? "").trim();
  if (/^#[0-9A-Fa-f]{6}$/.test(v)) {
    return v;
  }
  return "#079B42";
}

/** Punto TRK live (jsonb su squad_live_trails.points). */
export type LiveTrailPoint = {
  lat: number;
  lon: number;
  t?: number;
  gap?: boolean;
};

/** Traccia TRK in registrazione di una sessione online. */
export type LiveTrail = {
  sessionId: string;
  mapColor: string;
  points: LiveTrailPoint[];
};

/** Spezza la traccia nei segmenti continui (salta i buchi GPS). */
export function splitTrailSegments(
  points: LiveTrailPoint[],
): Array<Array<[number, number]>> {
  if (points.length === 0) {
    return [];
  }
  const segments: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [];
  for (const p of points) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) {
      continue;
    }
    if (p.gap && current.length > 0) {
      if (current.length >= 2) {
        segments.push(current);
      }
      current = [];
    }
    current.push([p.lat, p.lon]);
  }
  if (current.length >= 2) {
    segments.push(current);
  }
  return segments;
}

type SquadEmbed = {
  squad_code: string;
  squad_name: string;
  map_color: string | null;
  map_icon_key: string | null;
};

function asSquad(raw: SquadEmbed | SquadEmbed[] | null | undefined): SquadEmbed | null {
  if (!raw) {
    return null;
  }
  return Array.isArray(raw) ? (raw[0] ?? null) : raw;
}

export function liveSquadsFromSessionRows(rows: Record<string, unknown>[]): LiveSquad[] {
  return rows.flatMap((row) => {
    const squad = asSquad(row.squads as SquadEmbed | SquadEmbed[] | null);
    if (!squad) {
      return [];
    }
    return [
      {
        sessionId: row.id as string,
        eventId: row.event_id as string,
        squadId: row.squad_id as string,
        squadCode: squad.squad_code,
        squadName: squad.squad_name,
        isOnline: Boolean(row.is_online),
        lastLatitude: (row.last_latitude as number | null) ?? null,
        lastLongitude: (row.last_longitude as number | null) ?? null,
        lastAccuracy: (row.last_accuracy as number | null) ?? null,
        lastFixAt: (row.last_fix_at as string | null) ?? null,
        mapColor: normalizeMapColor(squad.map_color),
        mapIconKey: normalizeSquadIconKey(squad.map_icon_key),
      },
    ];
  });
}
