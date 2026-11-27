package it.ansmi.tocsar.backend

import it.ansmi.tocsar.geo.TrackStats

class TocSarFacade(
    config: TocSarConfig,
) {
    private val repository = OperatorRepository(config)

    suspend fun loadActiveEvent(organizationId: String): EventInfo? =
        repository.loadActiveEvent(organizationId)

    suspend fun loginOperator(
        organizationCode: String,
        operatorCode: String,
        password: String,
    ): OperatorBackendSession {
        val orgCode = normalizeOrgCode(organizationCode)
        if (orgCode.isEmpty()) {
            throw TocSarException("Inserisci il codice TOC.")
        }
        val org =
            repository.findOrganization(orgCode)
                ?: throw TocSarException("TOC non trovato.")
        if (!org.isEnabled) {
            throw TocSarException("TOC non attivo.")
        }
        val event =
            repository.loadActiveEvent(org.id)
                ?: throw TocSarException("Nessuna operazione attiva per questo TOC.")
        return repository.loginOperator(
            eventId = event.id,
            organizationId = org.id,
            organizationCode = normalizeOrgCode(org.orgCode),
            operatorCode = operatorCode,
            password = password,
        )
    }

    suspend fun logoutOperator(session: OperatorBackendSession) =
        repository.logoutOperator(session)

    suspend fun logoutSessionById(sessionId: String) =
        repository.logoutSessionById(sessionId)

    suspend fun restoreOnlineSession(sessionId: String): OperatorBackendSession? =
        repository.restoreOnlineSession(sessionId)

    suspend fun sessionIsOnline(sessionId: String): Boolean =
        repository.sessionIsOnline(sessionId)

    suspend fun updatePosition(
        sessionId: String,
        position: GpsPosition,
    ) = repository.updatePosition(sessionId, position)

    suspend fun upsertLiveTrail(
        sessionId: String,
        organizationId: String,
        points: List<it.ansmi.tocsar.geo.TrackPoint>,
        isRecording: Boolean = true,
    ) = repository.upsertLiveTrail(sessionId, organizationId, points, isRecording)

    suspend fun clearLiveTrail(sessionId: String) =
        repository.clearLiveTrail(sessionId)

    suspend fun loadPeerLiveTrails(
        viewerOperatorCode: String,
        organizationId: String,
        selfSessionId: String?,
    ): List<PeerLiveTrail> =
        repository.loadPeerLiveTrails(viewerOperatorCode, organizationId, selfSessionId)

    suspend fun sendOperatorAlarm(
        session: OperatorBackendSession,
        message: String,
    ) = repository.sendOperatorAlarm(session, message)

    suspend fun sendFieldPhoto(
        session: OperatorBackendSession,
        jpegBytes: ByteArray,
        latitude: Double,
        longitude: Double,
        accuracyM: Double?,
        note: String?,
    ) = repository.sendFieldPhoto(session, jpegBytes, latitude, longitude, accuracyM, note)

    suspend fun loadLiveOperators(
        viewerOperatorCode: String,
        organizationId: String,
    ): List<LiveOperatorPin> =
        repository.loadLiveOperators(viewerOperatorCode, organizationId)

    suspend fun loadOnlineOperatorSessions(organizationId: String): List<OnlineOperatorSession> =
        repository.loadOnlineOperatorSessions(organizationId)

    suspend fun forceLogoutOperatorSession(
        target: OnlineOperatorSession,
        actorCode: String,
    ) = repository.forceLogoutOperatorSession(target, actorCode)

    suspend fun setPeerVisible(
        sessionId: String,
        visible: Boolean,
        actorCode: String,
    ) = repository.setPeerVisible(sessionId, visible, actorCode)

    suspend fun loadMissionGps(
        organizationId: String,
        eventId: String?,
    ) = repository.loadMissionGps(organizationId, eventId)

    suspend fun loadComuneBoundaries(organizationId: String) =
        repository.loadComuneBoundaries(organizationId)

    suspend fun sendTrackLog(
        session: OperatorBackendSession,
        trackName: String,
        stats: TrackStats,
    ) = repository.sendTrackLog(session, trackName, stats)

    suspend fun loadPendingTocPush(
        operatorId: String,
        sessionId: String? = null,
    ): TocPushMessage? = repository.loadPendingTocPush(operatorId, sessionId)

    suspend fun dismissPendingTocPushes(session: OperatorBackendSession) =
        repository.dismissPendingTocPushes(session)
}
