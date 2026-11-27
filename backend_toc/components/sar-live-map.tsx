"use client";

import "leaflet/dist/leaflet.css";
import "./sar-live-map.css";
import L from "leaflet";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CircleMarker,
  GeoJSON as LeafletGeoJSON,
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
  Tooltip,
  useMap,
} from "react-leaflet";
import {
  hasCoordinates,
  splitTrailSegments,
  type LiveSquad,
  type LiveTrail,
} from "@/lib/live-squads";
import { getMapTileConfig, type LayerMode } from "@/lib/map-layers";
import { loadComuneBoundariesWithGeo, type ComuneBoundary } from "@/lib/comune-boundaries";
import {
  downloadMissionText,
  listMissionCatalog,
  parseMissionTrk,
  parseMissionWpt,
  type MissionCatalogFolder,
  type MissionWaypoint,
} from "@/lib/mission-gps";
import {
  readMissionSelection,
  subscribeMissionSelection,
  writeMissionSelection,
} from "@/lib/mission-map-selection";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { fetchTerrainElevationM } from "@/lib/elevation";
import { isCircleIcon, squadIconMapUrl } from "@/lib/squad-icons";

const DEFAULT_CENTER: L.LatLngExpression = [45.0703, 7.6869];

function formatDistanceMeters(meters: number): string {
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toLocaleString("it-IT", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} km`;
}

function pathLengthMeters(points: L.LatLng[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += points[i - 1]!.distanceTo(points[i]!);
  }
  return total;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Etichetta TRK missione: solo il numero (01_Zona… → 01; …_01 → 01). */
function displayMissionTrackLabel(name: string): string {
  const stem = name.replace(/\.trk$/i, "").trim();
  const leading = stem.match(/^(\d+)(?:_|$)/);
  if (leading?.[1]) {
    return leading[1];
  }
  const trailing = stem.match(/_(\d+)$/);
  return trailing?.[1] ?? stem;
}

function formatLatLon(lat: number, lon: number): string {
  return `${lat.toFixed(6)} / ${lon.toFixed(6)}`;
}

function formatQuotaM(meters: number | null, loading: boolean): string {
  if (loading) {
    return "quota…";
  }
  if (meters == null) {
    return "quota n/d";
  }
  return `${meters} m`;
}

function formatCoordWithQuota(lat: number, lon: number, meters: number | null, loading: boolean): string {
  return `${formatLatLon(lat, lon)} · ${formatQuotaM(meters, loading)}`;
}

function coordPinIcon() {
  return L.divIcon({
    className: "sar-coord-divicon",
    html: `<div class="sar-coord-pin" aria-hidden="true"><span class="sar-coord-x"></span><span class="sar-coord-y"></span><span class="sar-coord-dot"></span></div>`,
    iconSize: [40, 40],
    iconAnchor: [20, 20],
  });
}

function chipWidth(code: string): number {
  return Math.max(56, Math.min(code.length * 8 + 18, 140));
}

function stationaryRingsIcon() {
  return L.divIcon({
    className: "sar-marker-divicon sar-still-icon",
    html:
      '<div class="sar-still-rings" aria-hidden="true">' +
      "<i></i><i></i><i></i><i></i><i></i><i></i><b></b></div>",
    iconSize: [140, 140],
    iconAnchor: [70, 70],
  });
}

function markerIcon(squad: LiveSquad, selected: boolean, alarming: boolean) {
  const color = alarming ? "#c62828" : squad.mapColor;
  const code = escapeHtml(squad.squadCode);
  const chipClass = alarming ? "sar-chip sar-chip-alarm" : "sar-chip";
  const w = chipWidth(squad.squadCode);

  if (isCircleIcon(squad.mapIconKey)) {
    const size = selected ? 22 : 16;
    const ring = selected ? "0 0 0 3px #e0be3a" : "0 1px 3px rgba(0,0,0,.45)";
    const h = size + 22;
    return L.divIcon({
      className: "sar-marker-divicon",
      html: `<div class="sar-pin" style="width:${w}px"><div class="sar-circle-pin" style="width:${size}px;height:${size}px;background:${escapeHtml(color)};box-shadow:${ring}"></div><div class="${chipClass}">${code}</div></div>`,
      iconSize: [w, h],
      iconAnchor: [w / 2, size / 2],
      popupAnchor: [0, -size / 2],
    });
  }

  const img = selected ? 40 : 32;
  const src = escapeHtml(squadIconMapUrl(squad.mapIconKey));
  const h = img + 26;
  return L.divIcon({
    className: "sar-marker-divicon",
    html: `<div class="sar-pin" style="width:${w}px"><img class="sar-png-img" src="${src}" width="${img}" height="${img}" alt="" /><span class="sar-png-dot" style="background:${escapeHtml(color)}"></span><div class="${chipClass}">${code}</div></div>`,
    iconSize: [w, h],
    iconAnchor: [w / 2, img / 2],
    popupAnchor: [0, -img / 2],
  });
}

function InvalidateOnResize() {
  const map = useMap();
  useEffect(() => {
    const invalidate = () => map.invalidateSize({ animate: false });
    invalidate();
    const t1 = window.setTimeout(invalidate, 80);
    const t2 = window.setTimeout(invalidate, 300);
    window.addEventListener("resize", invalidate);
    document.addEventListener("fullscreenchange", invalidate);
    const ro = new ResizeObserver(() => invalidate());
    const el = map.getContainer();
    ro.observe(el);
    if (el.parentElement) {
      ro.observe(el.parentElement);
    }
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener("resize", invalidate);
      document.removeEventListener("fullscreenchange", invalidate);
      ro.disconnect();
    };
  }, [map]);
  return null;
}

function Recenter({ squad, nonce }: { squad: LiveSquad | null; nonce: number }) {
  const map = useMap();
  useEffect(() => {
    if (!squad || !hasCoordinates(squad)) {
      return;
    }
    map.flyTo([squad.lastLatitude!, squad.lastLongitude!], Math.max(map.getZoom(), 14), {
      duration: 0.45,
    });
    // Solo al click (nonce), non a ogni poll GPS.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, nonce]);
  return null;
}

function FocusLatLng({
  point,
  nonce,
}: {
  point: { lat: number; lng: number } | null;
  nonce: number;
}) {
  const map = useMap();
  useEffect(() => {
    if (!point) {
      return;
    }
    map.flyTo([point.lat, point.lng], Math.max(map.getZoom(), 16), { duration: 0.45 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, nonce]);
  return null;
}

const TRACK_COLORS = ["#1565C0", "#00838F", "#6A1B9A", "#EF6C00", "#2E7D32"];

function trackLabelAnchor(segments: Array<Array<[number, number]>>): [number, number] | null {
  let best: Array<[number, number]> | null = null;
  for (const segment of segments) {
    if (!best || segment.length > best.length) {
      best = segment;
    }
  }
  if (!best || best.length === 0) {
    return null;
  }
  return best[Math.floor((best.length - 1) / 2)] ?? null;
}

function trackNameIcon(name: string, color: string): L.DivIcon {
  return L.divIcon({
    className: "sar-trk-label",
    html: `<span style="border-color:${color};color:${color}">${escapeHtml(name)}</span>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

type LoadedMission =
  | { kind: "trk"; name: string; segments: Array<Array<[number, number]>> }
  | { kind: "wpt"; points: MissionWaypoint[] };

function FitLatLngs({ positions, nonce }: { positions: Array<[number, number]>; nonce: number }) {
  const map = useMap();
  useEffect(() => {
    if (positions.length === 0) {
      return;
    }
    const bounds = L.latLngBounds(positions.map(([lat, lon]) => L.latLng(lat, lon)));
    if (!bounds.isValid()) {
      return;
    }
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
    // Solo quando l’utente seleziona WP/TRK.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, nonce]);
  return null;
}

function FitGeoJson({
  items,
  nonce,
}: {
  items: GeoJSON.GeoJsonObject[];
  nonce: number;
}) {
  const map = useMap();
  useEffect(() => {
    if (items.length === 0) {
      return;
    }
    const group = L.featureGroup(items.map((geo) => L.geoJSON(geo)));
    const bounds = group.getBounds();
    if (!bounds.isValid()) {
      return;
    }
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
    // Solo quando l’utente cambia la selezione (nonce), non a ogni poll GPS.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, nonce]);
  return null;
}

function FitWhenNeeded({ squads }: { squads: LiveSquad[] }) {
  const map = useMap();
  const fitted = useRef(false);
  useEffect(() => {
    const gps = squads.filter(hasCoordinates);
    if (fitted.current || gps.length === 0) {
      return;
    }
    const bounds = L.latLngBounds(gps.map((s) => [s.lastLatitude!, s.lastLongitude!] as [number, number]));
    map.fitBounds(bounds, { padding: [48, 48], maxZoom: 14 });
    fitted.current = true;
    window.setTimeout(() => map.invalidateSize({ animate: false }), 80);
  }, [map, squads]);
  return null;
}

function MapToolClicks({
  rulerOn,
  coordOn,
  onRulerAdd,
  onCoordSet,
  onCoordHover,
}: {
  rulerOn: boolean;
  coordOn: boolean;
  onRulerAdd: (latlng: L.LatLng) => void;
  onCoordSet: (latlng: L.LatLng) => void;
  onCoordHover: (latlng: L.LatLng | null) => void;
}) {
  const map = useMap();
  useEffect(() => {
    if (!rulerOn && !coordOn) {
      return;
    }
    const onClick = (e: L.LeafletMouseEvent) => {
      if (coordOn) {
        onCoordSet(e.latlng);
        return;
      }
      onRulerAdd(e.latlng);
    };
    const onMove = (e: L.LeafletMouseEvent) => {
      onCoordHover(e.latlng);
    };
    const onLeave = () => onCoordHover(null);
    map.on("click", onClick);
    if (coordOn) {
      map.on("mousemove", onMove);
      map.on("mouseout", onLeave);
    }
    map.doubleClickZoom.disable();
    map.getContainer().classList.add("sar-ruler-cursor");
    return () => {
      map.off("click", onClick);
      map.off("mousemove", onMove);
      map.off("mouseout", onLeave);
      map.doubleClickZoom.enable();
      map.getContainer().classList.remove("sar-ruler-cursor");
      onCoordHover(null);
    };
  }, [map, rulerOn, coordOn, onRulerAdd, onCoordSet, onCoordHover]);
  return null;
}

export default function SarLiveMap({
  squads,
  liveTrails = [],
  selectedSessionId,
  alarmingSessionIds,
  stationarySessionIds,
  recenterNonce,
  onSelect,
  layerMode = "standard",
  focusPoint = null,
  focusNonce = 0,
  organizationCode,
}: {
  squads: LiveSquad[];
  /** TRK in registrazione (live) — sotto i pin, senza fit automatico. */
  liveTrails?: LiveTrail[];
  selectedSessionId: string | null;
  alarmingSessionIds: ReadonlySet<string>;
  /** Online fermi da soglia (cerchi concentrici rossi). */
  stationarySessionIds?: ReadonlySet<string>;
  recenterNonce: number;
  onSelect: (squad: LiveSquad) => void;
  layerMode?: LayerMode;
  focusPoint?: { lat: number; lng: number } | null;
  focusNonce?: number;
  organizationCode: string;
}) {
  const selected = useMemo(
    () => squads.find((s) => s.sessionId === selectedSessionId) ?? null,
    [squads, selectedSessionId],
  );
  const stillRingsIcon = useMemo(() => stationaryRingsIcon(), []);
  const tile = getMapTileConfig(layerMode);
  const [rulerOn, setRulerOn] = useState(false);
  const [rulerPoints, setRulerPoints] = useState<L.LatLng[]>([]);
  const [coordOn, setCoordOn] = useState(false);
  const [coordPoint, setCoordPoint] = useState<L.LatLng | null>(null);
  const [coordHover, setCoordHover] = useState<L.LatLng | null>(null);
  const [copied, setCopied] = useState(false);
  const [quotaM, setQuotaM] = useState<number | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [confiniOpen, setConfiniOpen] = useState(false);
  const [visibleConfini, setVisibleConfini] = useState<ReadonlySet<string>>(() => new Set());
  const [comuni, setComuni] = useState<ComuneBoundary[]>([]);
  const [geoById, setGeoById] = useState<Record<string, GeoJSON.GeoJsonObject>>({});
  const [fitConfiniNonce, setFitConfiniNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      return;
    }
    const orgCode = organizationCode.trim();
    if (!orgCode) {
      return;
    }
    void loadComuneBoundariesWithGeo(supabase, orgCode)
      .then((rows) => {
        if (cancelled) {
          return;
        }
        setComuni(rows.map(({ id, name, path }) => ({ id, name, path })));
        const next: Record<string, GeoJSON.GeoJsonObject> = {};
        for (const row of rows) {
          next[row.id] = row.geo;
        }
        setGeoById(next);
      })
      .catch(() => {
        if (!cancelled) {
          setComuni([]);
          setGeoById({});
        }
      });
    return () => {
      cancelled = true;
    };
  }, [organizationCode]);

  const [missionOpen, setMissionOpen] = useState(false);
  const [missionFolders, setMissionFolders] = useState<MissionCatalogFolder[]>([]);
  const [missionExpanded, setMissionExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [missionSelected, setMissionSelected] = useState<ReadonlySet<string>>(() =>
    readMissionSelection(organizationCode),
  );
  const [missionLoaded, setMissionLoaded] = useState<Record<string, LoadedMission>>({});
  const [missionFitNonce, setMissionFitNonce] = useState(0);
  const missionSelectedRef = useRef(missionSelected);

  function sameSelection(current: ReadonlySet<string>, paths: readonly string[]): boolean {
    if (current.size !== paths.length) {
      return false;
    }
    return paths.every((path) => current.has(path));
  }

  function commitMissionSelection(next: Set<string>) {
    missionSelectedRef.current = next;
    setMissionSelected(next);
    writeMissionSelection(organizationCode, next);
    setMissionFitNonce((n) => n + 1);
  }

  useEffect(() => {
    const stored = readMissionSelection(organizationCode);
    missionSelectedRef.current = stored;
    setMissionSelected(stored);
    return subscribeMissionSelection(organizationCode, (paths) => {
      if (sameSelection(missionSelectedRef.current, paths)) {
        return;
      }
      const next = new Set(paths);
      missionSelectedRef.current = next;
      setMissionSelected(next);
      setMissionFitNonce((n) => n + 1);
    });
  }, [organizationCode]);

  useEffect(() => {
    let cancelled = false;
    const supabase = getSupabaseBrowserClient();
    const orgCode = organizationCode.trim();
    if (!supabase || !orgCode) {
      return;
    }
    void listMissionCatalog(supabase, orgCode)
      .then((rows) => {
        if (!cancelled) {
          setMissionFolders(rows);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMissionFolders([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [organizationCode]);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      return;
    }
    const missing = [...missionSelected].filter((path) => !missionLoaded[path]);
    if (missing.length === 0) {
      return;
    }
    let cancelled = false;
    void (async () => {
      const next: Record<string, LoadedMission> = {};
      for (const path of missing) {
        const file = missionFolders.flatMap((folder) => folder.files).find((item) => item.path === path);
        if (!file) {
          continue;
        }
        try {
          const text = await downloadMissionText(supabase, path);
          if (file.kind === "trk") {
            next[path] = { kind: "trk", name: file.name, segments: parseMissionTrk(text) };
          } else {
            next[path] = { kind: "wpt", points: parseMissionWpt(text) };
          }
        } catch {
          next[path] = file.kind === "trk"
            ? { kind: "trk", name: file.name, segments: [] }
            : { kind: "wpt", points: [] };
        }
      }
      if (!cancelled && Object.keys(next).length > 0) {
        setMissionLoaded((prev) => ({ ...prev, ...next }));
        setMissionFitNonce((n) => n + 1);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [missionSelected, missionFolders, missionLoaded]);

  function toggleMissionFile(path: string) {
    const next = new Set(missionSelectedRef.current);
    if (next.has(path)) {
      next.delete(path);
    } else {
      next.add(path);
    }
    commitMissionSelection(next);
  }

  function toggleMissionFolder(folder: MissionCatalogFolder) {
    const paths = folder.files.map((file) => file.path);
    const allOn = paths.length > 0 && paths.every((path) => missionSelectedRef.current.has(path));
    const next = new Set(missionSelectedRef.current);
    for (const path of paths) {
      if (allOn) {
        next.delete(path);
      } else {
        next.add(path);
      }
    }
    commitMissionSelection(next);
    setMissionExpanded((prev) => new Set(prev).add(folder.name));
  }

  const missionPositions = useMemo(() => {
    const positions: Array<[number, number]> = [];
    for (const path of missionSelected) {
      const item = missionLoaded[path];
      if (!item) {
        continue;
      }
      if (item.kind === "trk") {
        for (const segment of item.segments) {
          positions.push(...segment);
        }
      } else {
        for (const wp of item.points) {
          positions.push([wp.lat, wp.lon]);
        }
      }
    }
    return positions;
  }, [missionSelected, missionLoaded]);

  const missionDraw = useMemo(() => {
    const tracks: Array<{
      path: string;
      name: string;
      segments: Array<Array<[number, number]>>;
      color: string;
    }> = [];
    const waypoints: Array<{ key: string; name: string; lat: number; lon: number }> = [];
    let colorIndex = 0;
    for (const group of missionFolders) {
      for (const file of group.files) {
        if (!missionSelected.has(file.path)) {
          continue;
        }
        const item = missionLoaded[file.path];
        if (!item) {
          continue;
        }
        if (item.kind === "trk") {
          tracks.push({
            path: file.path,
            name: displayMissionTrackLabel(file.name),
            segments: item.segments,
            color: TRACK_COLORS[colorIndex % TRACK_COLORS.length]!,
          });
          colorIndex += 1;
        } else {
          item.points.forEach((wp, index) => {
            waypoints.push({
              key: `${file.path}:${index}`,
              name: wp.name,
              lat: wp.lat,
              lon: wp.lon,
            });
          });
        }
      }
    }
    return { tracks, waypoints };
  }, [missionFolders, missionSelected, missionLoaded]);

  const trackNameIcons = useMemo(() => {
    const icons: Record<string, L.DivIcon> = {};
    for (const track of missionDraw.tracks) {
      icons[track.path] = trackNameIcon(track.name, track.color);
    }
    return icons;
  }, [missionDraw.tracks]);

  const addRulerPoint = useCallback((latlng: L.LatLng) => {
    setRulerPoints((prev) => [...prev, latlng]);
  }, []);

  const setCoord = useCallback((latlng: L.LatLng) => {
    setCoordPoint(latlng);
  }, []);

  const hoverCoord = useCallback((latlng: L.LatLng | null) => {
    setCoordHover(latlng);
  }, []);

  useEffect(() => {
    if (!coordOn || !coordPoint) {
      setQuotaM(null);
      setQuotaLoading(false);
      return;
    }
    const lat = coordPoint.lat;
    const lon = coordPoint.lng;
    let cancelled = false;
    setQuotaLoading(true);
    const timer = window.setTimeout(() => {
      void fetchTerrainElevationM(lat, lon).then((m) => {
        if (cancelled) {
          return;
        }
        setQuotaM(m);
        setQuotaLoading(false);
      });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [coordOn, coordPoint]);

  const rulerMeters = pathLengthMeters(rulerPoints);
  const shownCoord = coordPoint ?? (coordOn ? coordHover : null);

  function toggleRuler() {
    setRulerOn((on) => {
      if (on) {
        setRulerPoints([]);
        return false;
      }
      setCoordOn(false);
      setCoordPoint(null);
      return true;
    });
  }

  function toggleComune(id: string) {
    setVisibleConfini((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        return next;
      }
      next.add(id);
      setFitConfiniNonce((n) => n + 1);
      return next;
    });
  }

  function showAllConfini() {
    setVisibleConfini(new Set(comuni.filter((c) => geoById[c.id]).map((c) => c.id)));
    setFitConfiniNonce((n) => n + 1);
  }

  function hideAllConfini() {
    setVisibleConfini(new Set());
  }

  function toggleCoord() {
    setCoordOn((on) => {
      if (on) {
        setCoordPoint(null);
        setCoordHover(null);
        return false;
      }
      setRulerOn(false);
      return true;
    });
  }

  async function copyCoords() {
    if (!shownCoord) {
      return;
    }
    const text = shownCoord
      ? quotaM != null
        ? `${formatLatLon(shownCoord.lat, shownCoord.lng)}, quota ${quotaM} m`
        : formatLatLon(shownCoord.lat, shownCoord.lng)
      : "";
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  const coordIcon = useMemo(() => coordPinIcon(), []);

  return (
    <div className="sar-map-shell">
      <div className="sar-ruler-bar">
        <button
          type="button"
          className={rulerOn ? "sar-ruler-btn sar-ruler-btn-on" : "sar-ruler-btn"}
          onClick={toggleRuler}
        >
          Righello
        </button>
        <button
          type="button"
          className={coordOn ? "sar-ruler-btn sar-ruler-btn-on" : "sar-ruler-btn"}
          onClick={toggleCoord}
        >
          Coordinate
        </button>
        <div className="sar-confini-wrap">
          <button
            type="button"
            className={
              visibleConfini.size > 0 || confiniOpen
                ? "sar-ruler-btn sar-ruler-btn-on"
                : "sar-ruler-btn"
            }
            onClick={() => setConfiniOpen((open) => !open)}
            title="Confini comunali"
          >
            Confini{visibleConfini.size > 0 ? ` (${visibleConfini.size})` : ""}
          </button>
          {confiniOpen ? (
            <div className="sar-confini-menu">
              <div className="sar-confini-actions">
                <button type="button" className="sar-confini-mini" onClick={showAllConfini}>
                  Tutti
                </button>
                <button type="button" className="sar-confini-mini" onClick={hideAllConfini}>
                  Nessuno
                </button>
              </div>
              {comuni.length === 0 ? (
                <p className="sar-confini-empty">Nessun comune. Aggiungili in Anagrafica.</p>
              ) : (
                comuni.map((comune) => {
                  const ready = Boolean(geoById[comune.id]);
                  const on = visibleConfini.has(comune.id);
                  return (
                    <label key={comune.id} className="sar-confini-item">
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={!ready}
                        onChange={() => toggleComune(comune.id)}
                      />
                      {comune.name}
                    </label>
                  );
                })
              )}
            </div>
          ) : null}
        </div>
        <div className="sar-confini-wrap">
          <button
            type="button"
            className={
              missionSelected.size > 0 || missionOpen
                ? "sar-ruler-btn sar-ruler-btn-on"
                : "sar-ruler-btn"
            }
            onClick={() => setMissionOpen((open) => !open)}
            title="Waypoint e tracce di missione"
          >
            WP &amp; TRK{missionSelected.size > 0 ? ` (${missionSelected.size})` : ""}
          </button>
          {missionOpen ? (
            <div className="sar-confini-menu sar-mission-menu">
              {missionFolders.length === 0 ? (
                <p className="sar-confini-empty">Nessun file. Caricali in Anagrafica.</p>
              ) : (
                missionFolders.map((group) => {
                  const paths = group.files.map((file) => file.path);
                  const allOn = paths.length > 0 && paths.every((path) => missionSelected.has(path));
                  const expanded = missionExpanded.has(group.name);
                  return (
                    <div key={group.name}>
                      <div className="sar-confini-item">
                        <input
                          type="checkbox"
                          checked={allOn}
                          onChange={() => toggleMissionFolder(group)}
                        />
                        <button
                          type="button"
                          className="sar-mission-folder"
                          onClick={() =>
                            setMissionExpanded((prev) => {
                              const next = new Set(prev);
                              if (next.has(group.name)) {
                                next.delete(group.name);
                              } else {
                                next.add(group.name);
                              }
                              return next;
                            })
                          }
                        >
                          {expanded ? "▾" : "▸"} {group.name}
                        </button>
                      </div>
                      {expanded
                        ? group.files.map((file) => (
                            <label key={file.path} className="sar-confini-item sar-mission-file">
                              <input
                                type="checkbox"
                                checked={missionSelected.has(file.path)}
                                onChange={() => toggleMissionFile(file.path)}
                              />
                              {file.name}
                            </label>
                          ))
                        : null}
                    </div>
                  );
                })
              )}
            </div>
          ) : null}
        </div>
        {rulerOn ? (
          <>
            <span className="sar-ruler-distance">
              {rulerPoints.length < 2 ? "—" : formatDistanceMeters(rulerMeters)}
            </span>
            <button
              type="button"
              className="sar-ruler-btn"
              disabled={rulerPoints.length === 0}
              onClick={() => setRulerPoints((prev) => prev.slice(0, -1))}
            >
              Annulla punto
            </button>
            <button type="button" className="sar-ruler-btn" onClick={() => setRulerPoints([])}>
              Cancella
            </button>
            <span className="sar-ruler-hint">Clicca sulla mappa per misurare</span>
          </>
        ) : null}
        {coordOn ? (
          <>
            <span className="sar-ruler-distance">
              {shownCoord
                ? coordPoint
                  ? formatCoordWithQuota(shownCoord.lat, shownCoord.lng, quotaM, quotaLoading)
                  : formatLatLon(shownCoord.lat, shownCoord.lng)
                : "—"}
            </span>
            <button
              type="button"
              className="sar-ruler-btn"
              disabled={!shownCoord}
              onClick={() => void copyCoords()}
            >
              {copied ? "Copiato" : "Copia"}
            </button>
            <span className="sar-ruler-hint">
              {coordPoint ? "Trascina l’indicatore · quota terreno s.l.m." : "Tap sulla mappa, poi trascina"}
            </span>
          </>
        ) : null}
      </div>
      <MapContainer
        center={DEFAULT_CENTER}
        zoom={11}
        style={{ height: "100%", width: "100%" }}
        scrollWheelZoom
      >
        <TileLayer
          key={layerMode}
          attribution={tile.attribution}
          url={tile.url}
          maxZoom={tile.maxZoom}
          maxNativeZoom={tile.maxNativeZoom}
        />
        <InvalidateOnResize />
        <FitWhenNeeded squads={squads} />
        <Recenter squad={selected} nonce={recenterNonce} />
        <FocusLatLng point={focusPoint} nonce={focusNonce} />
        {comuni.filter((comune) => visibleConfini.has(comune.id) && geoById[comune.id]).map(
          (comune) => (
            <LeafletGeoJSON
              key={comune.id}
              data={geoById[comune.id]!}
              pathOptions={{
                color: "#ff1a1a",
                weight: 4,
                opacity: 1,
                fillColor: "#ff1a1a",
                fillOpacity: 0.08,
              }}
              onEachFeature={(_feature, layer) => {
                layer.bindPopup(`Comune di ${comune.name}`);
              }}
            />
          ),
        )}
        {visibleConfini.size > 0 ? (
          <FitGeoJson
            items={comuni.filter((c) => visibleConfini.has(c.id) && geoById[c.id]).map((c) => geoById[c.id]!)}
            nonce={fitConfiniNonce}
          />
        ) : null}
        {missionDraw.tracks.map((track) => {
          const labelAt = trackLabelAnchor(track.segments);
          return (
            <Fragment key={track.path}>
              {track.segments.map((segment, index) => (
                <Polyline
                  key={`${track.path}:${index}`}
                  positions={segment}
                  pathOptions={{ color: track.color, weight: 4, opacity: 0.9 }}
                />
              ))}
              {labelAt && trackNameIcons[track.path] ? (
                <Marker
                  position={labelAt}
                  icon={trackNameIcons[track.path]}
                  interactive={false}
                  keyboard={false}
                />
              ) : null}
            </Fragment>
          );
        })}
        {missionDraw.waypoints.map((wp) => (
          <CircleMarker
            key={wp.key}
            center={[wp.lat, wp.lon]}
            radius={7}
            pathOptions={{ color: "#E65100", fillColor: "#FF9021", fillOpacity: 1, weight: 2 }}
          >
            <Tooltip permanent direction="top" offset={[0, -6]}>
              {wp.name}
            </Tooltip>
          </CircleMarker>
        ))}
        {missionPositions.length > 0 ? (
          <FitLatLngs positions={missionPositions} nonce={missionFitNonce} />
        ) : null}
        <MapToolClicks
          rulerOn={rulerOn}
          coordOn={coordOn}
          onRulerAdd={addRulerPoint}
          onCoordSet={setCoord}
          onCoordHover={hoverCoord}
        />
        {rulerPoints.length >= 2 ? (
          <>
            <Polyline
              positions={rulerPoints}
              pathOptions={{ color: "#ffffff", weight: 5, opacity: 0.95, lineCap: "round", lineJoin: "round" }}
            />
            <Polyline
              positions={rulerPoints}
              pathOptions={{ color: "#ff1a1a", weight: 2, opacity: 1, lineCap: "round", lineJoin: "round" }}
            />
          </>
        ) : null}
        {rulerPoints.map((p, i) => (
          <CircleMarker
            key={`${p.lat.toFixed(6)}-${p.lng.toFixed(6)}-${i}`}
            center={p}
            radius={5}
            pathOptions={{ color: "#fff", weight: 2, fillColor: "#ff1a1a", fillOpacity: 1 }}
          >
            {i === rulerPoints.length - 1 && rulerPoints.length >= 2 ? (
              <Tooltip permanent direction="top">
                {formatDistanceMeters(rulerMeters)}
              </Tooltip>
            ) : null}
          </CircleMarker>
        ))}
        {coordOn && coordPoint ? (
          <Marker
            position={coordPoint}
            draggable
            icon={coordIcon}
            zIndexOffset={900}
            eventHandlers={{
              drag: (e) => setCoordPoint(e.target.getLatLng()),
              dragend: (e) => setCoordPoint(e.target.getLatLng()),
            }}
          >
            <Tooltip permanent direction="top">
              {formatCoordWithQuota(coordPoint.lat, coordPoint.lng, quotaM, quotaLoading)}
            </Tooltip>
          </Marker>
        ) : null}
        {focusPoint ? (
          <CircleMarker
            center={[focusPoint.lat, focusPoint.lng]}
            radius={9}
            pathOptions={{ color: "#fff", weight: 2, fillColor: "#e0be3a", fillOpacity: 0.95 }}
          >
            <Tooltip permanent direction="top">
              FOTO
            </Tooltip>
          </CircleMarker>
        ) : null}
        {liveTrails.flatMap((trail) =>
          splitTrailSegments(trail.points).map((segment, index) => (
            <Polyline
              key={`live-trail:${trail.sessionId}:${index}`}
              positions={segment}
              pathOptions={{ color: trail.mapColor, weight: 4, opacity: 0.9 }}
              interactive={false}
            />
          )),
        )}
        {squads.filter(hasCoordinates).flatMap((s) => {
          const alarming = alarmingSessionIds.has(s.sessionId);
          const stationary = Boolean(stationarySessionIds?.has(s.sessionId));
          const isSelected = s.sessionId === selectedSessionId;
          const markers = [];
          if (stationary) {
            markers.push(
              <Marker
                key={`${s.sessionId}-still`}
                position={[s.lastLatitude!, s.lastLongitude!]}
                icon={stillRingsIcon}
                interactive={false}
                zIndexOffset={isSelected ? 500 : 350}
              />,
            );
          }
          markers.push(
            <Marker
              key={s.sessionId}
              position={[s.lastLatitude!, s.lastLongitude!]}
              icon={markerIcon(s, isSelected, alarming || stationary)}
              zIndexOffset={isSelected ? 600 : alarming || stationary ? 400 : 0}
              eventHandlers={{
                click: (e) => {
                  L.DomEvent.stop(e);
                  if (coordOn) {
                    setCoord(L.latLng(s.lastLatitude!, s.lastLongitude!));
                  } else if (rulerOn) {
                    addRulerPoint(L.latLng(s.lastLatitude!, s.lastLongitude!));
                  }
                  onSelect(s);
                },
              }}
            >
              <Popup>
                <strong>{s.squadCode}</strong>
                {stationary ? " · FERMO" : null}
                <br />
                {s.squadName}
                {s.lastAccuracy != null ? (
                  <>
                    <br />± {Math.round(s.lastAccuracy)} m
                  </>
                ) : null}
              </Popup>
            </Marker>,
          );
          return markers;
        })}
      </MapContainer>
    </div>
  );
}
