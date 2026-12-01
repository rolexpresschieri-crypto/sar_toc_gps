package it.ansmi.tocsar

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import it.ansmi.tocsar.backend.OperatorBackendSession
import it.ansmi.tocsar.backend.OperatorSessionStore
import it.ansmi.tocsar.backend.TocSarException
import it.ansmi.tocsar.backend.TocSarFacade
import it.ansmi.tocsar.backend.isTocAdminOperator
import it.ansmi.tocsar.backend.loadTocSarConfig
import it.ansmi.tocsar.geo.createGpsLocalStore
import it.ansmi.tocsar.geo.importGpsFileContent
import it.ansmi.tocsar.geo.OperatorGpsTracking
import it.ansmi.tocsar.geo.createLocationGateway
import it.ansmi.tocsar.appVersionCode
import it.ansmi.tocsar.epochMs
import it.ansmi.tocsar.stationary.LupoStationaryController
import it.ansmi.tocsar.stationary.StationarySample
import it.ansmi.tocsar.ui.GpsFieldSession
import it.ansmi.tocsar.ui.SendNotifyScreen
import it.ansmi.tocsar.ui.SendPhotoScreen
import it.ansmi.tocsar.ui.CompassScreen
import it.ansmi.tocsar.ui.ForceUpdateOverlay
import it.ansmi.tocsar.ui.GpsMenuAction
import it.ansmi.tocsar.ui.GpsScreen
import it.ansmi.tocsar.ui.HomeScreen
import it.ansmi.tocsar.ui.LoginScreen
import it.ansmi.tocsar.ui.OnlineOperatorsScreen
import it.ansmi.tocsar.ui.OperatorSession
import it.ansmi.tocsar.ui.VegetatoBackground
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.isActive
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private enum class AppRoute {
    Home,
    Login,
    Gps,
    Compass,
    OnlineOperators,
    SendNotify,
    SendPhoto,
}

@Composable
fun App() {
    var route by remember { mutableStateOf(AppRoute.Login) }
    var gpsMenuAction by remember { mutableStateOf(GpsMenuAction.CalcolaRotta) }
    var session by remember { mutableStateOf<OperatorSession?>(null) }
    var tocMessage by remember { mutableStateOf<String?>(null) }
    var lastTocPushId by remember { mutableStateOf<String?>(null) }
    var ignoredTocPushId by remember { mutableStateOf<String?>(null) }
    var gpsStatusLabel by remember { mutableStateOf<String?>(null) }
    var loginBusy by remember { mutableStateOf(false) }
    var loginError by remember { mutableStateOf<String?>(null) }
    var logoutBusy by remember { mutableStateOf(false) }
    var notifyBusy by remember { mutableStateOf(false) }
    var notifyError by remember { mutableStateOf<String?>(null) }
    var photoBusy by remember { mutableStateOf(false) }
    var photoError by remember { mutableStateOf<String?>(null) }
    var rememberedOrgCode by remember {
        mutableStateOf(OperatorSessionStore.loadOrganizationCode())
    }
    var requiredUpdate by remember { mutableStateOf<AndroidLatestManifest?>(null) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val facade = remember {
        loadTocSarConfig()?.let { TocSarFacade(it) }
    }

    LaunchedEffect(Unit) {
        // Controllo all'avvio e ogni 60s (se tornano in app senza chiuderla).
        while (isActive) {
            val needed = withContext(Dispatchers.Default) { fetchRequiredAndroidUpdate() }
            requiredUpdate = needed
            delay(60_000L)
        }
    }

    fun toast(msg: String) {
        scope.launch { snackbar.showSnackbar(msg) }
    }

    fun clearSessionLocal() {
        OperatorGpsTracking.stop()
        GpsFieldSession.clearAll()
        LupoStationaryController.clear()
        session = null
        gpsStatusLabel = null
        tocMessage = null
        lastTocPushId = null
        ignoredTocPushId = null
        clearTocPushNotification()
        OperatorSessionStore.saveSessionId(null)
    }

    fun applyBackendSession(backend: OperatorBackendSession) {
        session = backend.toUiSession()
        OperatorSessionStore.saveSessionId(backend.sessionId)
        OperatorSessionStore.saveOrganizationCode(backend.organizationCode)
        rememberedOrgCode = backend.organizationCode
        val started = OperatorGpsTracking.start(backend.sessionId, backend.organizationId)
        gpsStatusLabel =
            if (started) {
                OperatorGpsTracking.statusLabel()
                    ?: "GPS attivo verso TOC (anche in tasca)"
            } else {
                "Login ok · concedi permesso GPS per tracking TOC"
            }
    }

    // Dopo aggiornamento APK: logout remoto + login fresco (evita «già online su altro dispositivo»).
    LaunchedEffect(facade) {
        val api = facade
        val currentCode = appVersionCode()
        val lastCode = OperatorSessionStore.loadLastAppVersionCode()
        if (currentCode > 0 && lastCode != currentCode) {
            val savedId = OperatorSessionStore.loadSessionId()
            if (!savedId.isNullOrBlank() && api != null) {
                runCatching { api.logoutSessionById(savedId) }
            }
            clearSessionLocal()
            OperatorSessionStore.saveLastAppVersionCode(currentCode)
            route = AppRoute.Login
            if (lastCode > 0) {
                toast("Aggiornamento installato: effettua di nuovo il log-in")
            }
            return@LaunchedEffect
        }
        if (currentCode > 0 && lastCode == 0) {
            OperatorSessionStore.saveLastAppVersionCode(currentCode)
        }

        if (api == null) return@LaunchedEffect
        val savedId = OperatorSessionStore.loadSessionId() ?: return@LaunchedEffect
        runCatching { api.restoreOnlineSession(savedId) }
            .onSuccess { restored ->
                if (restored != null) {
                    applyBackendSession(restored)
                    if (route == AppRoute.Login) {
                        route = AppRoute.Home
                    }
                } else {
                    OperatorSessionStore.saveSessionId(null)
                }
            }
            .onFailure {
                OperatorSessionStore.saveSessionId(null)
            }
    }

    LaunchedEffect(session?.sessionId, facade) {
        val sid = session?.sessionId ?: return@LaunchedEffect
        val api = facade
        while (isActive) {
            OperatorGpsTracking.statusLabel()?.let { gpsStatusLabel = it }
            if (api != null) {
                val stillOnline = runCatching { api.sessionIsOnline(sid) }.getOrNull()
                if (stillOnline == false) {
                    clearSessionLocal()
                    loginError = null
                    route = AppRoute.Login
                    toast("Disconnesso dal TOC")
                    return@LaunchedEffect
                }
                val current = session
                if (current != null) {
                    val pending =
                        runCatching {
                            api.loadPendingTocPush(current.operatorId, current.sessionId)
                        }.getOrNull()
                    if (pending != null && pending.id != ignoredTocPushId) {
                        val text =
                            listOf(pending.title, pending.body)
                                .filter { it.isNotBlank() }
                                .joinToString("\n")
                        tocMessage = text
                        if (pending.id != lastTocPushId) {
                            lastTocPushId = pending.id
                            showTocPushNotification(
                                pending.title.ifBlank { "TOC SAR" },
                                pending.body.ifBlank { pending.title },
                            )
                        }
                    } else if (pending == null) {
                        // Chiusa sul TOC / assente: togli banner locale (non ripescare evase).
                        if (tocMessage != null) {
                            tocMessage = null
                            clearTocPushNotification()
                        }
                        lastTocPushId = null
                    }
                }
            }
            delay(3_000L)
        }
    }

    // Allarme fermo: solo LUPO, stessa logica TOC (poll posizioni online).
    LaunchedEffect(session?.sessionId, facade) {
        val current = session
        val api = facade
        if (current == null || api == null || !isTocAdminOperator(current.operatorCode)) {
            LupoStationaryController.clear()
            return@LaunchedEffect
        }
        val selfId = current.sessionId
        val orgId = current.organizationId
        while (isActive) {
            runCatching { api.loadOnlineOperatorSessions(orgId) }
                .onSuccess { ops ->
                    val liveIds = ops.map { it.sessionId }.toSet()
                    val samples =
                        ops.mapNotNull { op ->
                            if (op.sessionId == selfId) return@mapNotNull null
                            val lat = op.lastLatitude ?: return@mapNotNull null
                            val lon = op.lastLongitude ?: return@mapNotNull null
                            StationarySample(op.sessionId, lat, lon)
                        }
                    LupoStationaryController.ingest(samples, liveIds - selfId)
                }
            delay(2_000L)
        }
    }

    // File aperti/condivisi verso TOC SAR (WhatsApp, Drive, file manager, …)
    LaunchedEffect(Unit) {
        val store = createGpsLocalStore()
        while (isActive) {
            val payload = PendingGpsImport.take()
            if (payload != null) {
                val msg = withContext(Dispatchers.Default) {
                    importGpsFileContent(store, payload.fileName, payload.body)
                }
                toast(msg)
            }
            delay(700L)
        }
    }

    val odoLocation = remember { createLocationGateway() }
    LaunchedEffect(GpsFieldSession.manualArmed) {
        if (!GpsFieldSession.manualArmed) return@LaunchedEffect
        val stop = odoLocation.watchFixes(2f) { fix ->
            GpsFieldSession.onTravelFix(fix.latitude, fix.longitude, fix.accuracyM, fix.speedMps)
        }
        try {
            awaitCancellation()
        } finally {
            stop()
        }
    }

    LaunchedEffect(Unit) {
        while (isActive) {
            GpsFieldSession.trkActive = OperatorGpsTracking.isTrkRecording()
            if (GpsFieldSession.tripRunning && GpsFieldSession.tripStartMs > 0L) {
                GpsFieldSession.tripElapsedMs =
                    (epochMs() - GpsFieldSession.tripStartMs).coerceAtLeast(0L)
            }
            delay(200L)
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        when (route) {
            AppRoute.Home -> {
                VegetatoBackground {
                    HomeScreen(
                        session = session,
                        tocMessage = tocMessage,
                        gpsStatusLabel = gpsStatusLabel,
                        rememberedOrgCode = rememberedOrgCode,
                        onResetNotification = {
                            val current = session
                            val api = facade
                            ignoredTocPushId = lastTocPushId
                            tocMessage = null
                            lastTocPushId = null
                            clearTocPushNotification()
                            if (current != null && api != null) {
                                scope.launch {
                                    runCatching { api.dismissPendingTocPushes(current.toBackend()) }
                                    toast("Notifica resettata sul telefono")
                                }
                            } else {
                                toast("Notifica resettata sul telefono")
                            }
                        },
                        onLogout = {
                            if (logoutBusy) return@HomeScreen
                            val current = session
                            val api = facade
                            if (current == null) return@HomeScreen
                            if (api == null) {
                                clearSessionLocal()
                                loginError = null
                                route = AppRoute.Login
                                toast("Log-out locale")
                                return@HomeScreen
                            }
                            scope.launch {
                                logoutBusy = true
                                try {
                                    api.logoutOperator(current.toBackend())
                                    clearSessionLocal()
                                    loginError = null
                                    route = AppRoute.Login
                                    toast("Log-out effettuato")
                                } catch (e: Exception) {
                                    toast(e.message ?: "Errore log-out")
                                } finally {
                                    logoutBusy = false
                                }
                            }
                        },
                        onSendNotify = {
                            notifyError = null
                            route = AppRoute.SendNotify
                        },
                        onSendPhoto = {
                            photoError = null
                            route = AppRoute.SendPhoto
                        },
                        onOpenGps = { action ->
                            if (action == GpsMenuAction.Bussola) {
                                route = AppRoute.Compass
                            } else {
                                gpsMenuAction = action
                                route = AppRoute.Gps
                            }
                        },
                        onOpenOnlineOperators =
                            if (session != null && isTocAdminOperator(session!!.operatorCode)) {
                                { route = AppRoute.OnlineOperators }
                            } else {
                                null
                            },
                    )
                }
            }
            AppRoute.OnlineOperators -> {
                val current = session
                val api = facade
                if (current == null || api == null || !isTocAdminOperator(current.operatorCode)) {
                    route = AppRoute.Home
                } else {
                    OnlineOperatorsScreen(
                        facade = api,
                        actorCode = current.operatorCode,
                        organizationId = current.organizationId,
                        selfSessionId = current.sessionId,
                        onBack = { route = AppRoute.Home },
                        onForcedSelfLogout = {
                            clearSessionLocal()
                            loginError = null
                            route = AppRoute.Login
                            toast("Sei stato disconnesso")
                        },
                        toast = ::toast,
                    )
                }
            }
            AppRoute.SendNotify -> {
                val current = session
                val api = facade
                if (current == null) {
                    route = AppRoute.Home
                } else {
                    VegetatoBackground {
                        SendNotifyScreen(
                            operatorCode = current.operatorCode,
                            isSending = notifyBusy,
                            errorMessage = notifyError,
                            onBack = {
                                if (!notifyBusy) {
                                    notifyError = null
                                    route = AppRoute.Home
                                }
                            },
                            onSend = { message ->
                                if (notifyBusy) return@SendNotifyScreen
                                if (api == null) {
                                    notifyError =
                                        "Config Supabase mancante. Controlla supabase-config.local.json."
                                    return@SendNotifyScreen
                                }
                                scope.launch {
                                    notifyBusy = true
                                    notifyError = null
                                    try {
                                        api.sendOperatorAlarm(
                                            current.toBackend(),
                                            message,
                                        )
                                        toast("Notifica inviata al TOC")
                                        route = AppRoute.Home
                                    } catch (e: TocSarException) {
                                        notifyError = e.message
                                    } catch (e: Exception) {
                                        notifyError = e.message ?: "Invio non riuscito"
                                    } finally {
                                        notifyBusy = false
                                    }
                                }
                            },
                        )
                    }
                }
            }
            AppRoute.SendPhoto -> {
                val current = session
                val api = facade
                if (current == null) {
                    route = AppRoute.Home
                } else {
                    VegetatoBackground {
                        SendPhotoScreen(
                            operatorCode = current.operatorCode,
                            isSending = photoBusy,
                            errorMessage = photoError,
                            onBack = {
                                if (!photoBusy) {
                                    photoError = null
                                    route = AppRoute.Home
                                }
                            },
                            onSend = { jpeg, fix, note ->
                                if (photoBusy) return@SendPhotoScreen
                                if (api == null) {
                                    photoError =
                                        "Config Supabase mancante. Controlla supabase-config.local.json."
                                    return@SendPhotoScreen
                                }
                                scope.launch {
                                    photoBusy = true
                                    photoError = null
                                    try {
                                        api.sendFieldPhoto(
                                            current.toBackend(),
                                            jpegBytes = jpeg,
                                            latitude = fix.latitude,
                                            longitude = fix.longitude,
                                            accuracyM = fix.accuracyM.toDouble(),
                                            note = note,
                                        )
                                        toast("Foto inviata al TOC")
                                        route = AppRoute.Home
                                    } catch (e: TocSarException) {
                                        photoError = e.message
                                    } catch (e: Exception) {
                                        photoError = e.message ?: "Invio foto non riuscito"
                                    } finally {
                                        photoBusy = false
                                    }
                                }
                            },
                        )
                    }
                }
            }
            AppRoute.Login -> {
                VegetatoBackground {
                    LoginScreen(
                        rememberedOrgCode = rememberedOrgCode,
                        isLoading = loginBusy,
                        errorMessage = loginError,
                        showBack = session != null,
                        onBack = {
                            if (!loginBusy) {
                                loginError = null
                                route = AppRoute.Home
                            }
                        },
                        onChangeOrganization = {
                            if (loginBusy) return@LoginScreen
                            OperatorSessionStore.saveOrganizationCode(null)
                            rememberedOrgCode = null
                            loginError = null
                        },
                        onLogin = { orgCode, code, password ->
                            val api = facade
                            if (api == null) {
                                loginError =
                                    "Config Supabase mancante. Controlla supabase-config.local.json e rebuild."
                                return@LoginScreen
                            }
                            scope.launch {
                                loginBusy = true
                                loginError = null
                                try {
                                    val backend = api.loginOperator(orgCode, code, password)
                                    applyBackendSession(backend)
                                    route = AppRoute.Home
                                    toast("Login: ${backend.organizationCode} · ${backend.operatorCode}")
                                } catch (e: TocSarException) {
                                    loginError = e.message
                                } catch (e: Exception) {
                                    loginError = e.message ?: "Errore di rete"
                                } finally {
                                    loginBusy = false
                                }
                            }
                        },
                    )
                }
            }
            AppRoute.Gps -> {
                if (session == null) {
                    route = AppRoute.Home
                } else {
                    GpsScreen(
                        onBack = { route = AppRoute.Home },
                        initialAction = gpsMenuAction,
                        navigatorLabel = session?.operatorCode,
                        organizationId = session?.organizationId,
                        eventId = session?.eventId,
                        sessionId = session?.sessionId,
                        operatorId = session?.operatorId,
                        operatorName = session?.displayName,
                    )
                }
            }
            AppRoute.Compass -> {
                if (session == null) {
                    route = AppRoute.Home
                } else {
                    CompassScreen(onBack = { route = AppRoute.Home })
                }
            }
        }

        SnackbarHost(
            hostState = snackbar,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(16.dp),
        )

        requiredUpdate?.let { ForceUpdateOverlay(it) }
    }
}

private fun OperatorBackendSession.toUiSession(): OperatorSession =
    OperatorSession(
        sessionId = sessionId,
        eventId = eventId,
        operatorId = operatorId,
        operatorCode = operatorCode,
        displayName = operatorName,
        loginLabel = currentTimeHm(),
        organizationId = organizationId,
        organizationCode = organizationCode,
    )

private fun OperatorSession.toBackend(): OperatorBackendSession =
    OperatorBackendSession(
        sessionId = sessionId,
        eventId = eventId,
        operatorId = operatorId,
        operatorCode = operatorCode,
        operatorName = displayName,
        loginAtIso = "",
        organizationId = organizationId,
        organizationCode = organizationCode,
    )
