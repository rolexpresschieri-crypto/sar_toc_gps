package it.ansmi.tocsar.geo

import it.ansmi.tocsar.backend.TocSarFacade
import it.ansmi.tocsar.epochMs

/**
 * Pubblica il buffer TRK live verso Supabase (best-effort).
 * Usato da Android FG service e iOS runtime.
 */
object LiveTrailSync {
    private const val MIN_INTERVAL_MS = 6_000L

    @Volatile
    private var lastPublishAtMs: Long = 0L

    suspend fun publishNow(
        api: TocSarFacade,
        sessionId: String,
        organizationId: String,
        points: List<TrackPoint>,
        force: Boolean = false,
    ) {
        val sid = sessionId.trim()
        val orgId = organizationId.trim()
        if (sid.isEmpty() || orgId.isEmpty()) return
        val now = epochMs()
        if (!force && now - lastPublishAtMs < MIN_INTERVAL_MS) return
        runCatching {
            api.upsertLiveTrail(
                sessionId = sid,
                organizationId = orgId,
                points = points,
                isRecording = true,
            )
            lastPublishAtMs = now
        }
    }

    suspend fun clear(api: TocSarFacade, sessionId: String) {
        val sid = sessionId.trim()
        if (sid.isEmpty()) return
        runCatching { api.clearLiveTrail(sid) }
        lastPublishAtMs = 0L
    }
}
