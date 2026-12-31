package com.meraj.mediaplayer

import android.app.PendingIntent
import android.content.Intent
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import android.media.audiofx.Equalizer
import android.media.audiofx.LoudnessEnhancer
import android.media.audiofx.Virtualizer

/** Owns playback independently of the WebView and supplies Android media notification/controls. */
class MerajPlaybackService : MediaSessionService() {
    private var player: ExoPlayer? = null
    private var mediaSession: MediaSession? = null

    override fun onCreate() {
        super.onCreate()
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val sessionActivity = launchIntent?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
        val audioAttributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()
        val exoPlayer = ExoPlayer.Builder(this).build().apply {
            setAudioAttributes(audioAttributes, true)
            setHandleAudioBecomingNoisy(true)
        }
        player = exoPlayer
        // Media3 exposes the active output session through ExoPlayer; attach the
        // platform Equalizer when playback has initialized the audio output.
        exoPlayer.addListener(object : Player.Listener {
            private fun attachCurrentAudioSession() {
                val sessionId = exoPlayer.audioSessionId
                if (sessionId > 0) MerajAudioEffects.attach(sessionId)
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState == Player.STATE_READY) attachCurrentAudioSession()
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying) attachCurrentAudioSession()
            }

            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                attachCurrentAudioSession()
            }
        })
        val builder = MediaSession.Builder(this, exoPlayer)
            .setCallback(object : MediaSession.Callback {
                override fun onPlayerCommandRequest(
                    session: MediaSession,
                    controller: MediaSession.ControllerInfo,
                    playerCommand: Int
                ): Int {
                    // Android's default Previous action restarts the current song when
                    // playback is past the seek threshold. NiceStream uses Previous
                    // strictly as a track-navigation action instead.
                    if (playerCommand == Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM) {
                        val previousIndex = exoPlayer.previousMediaItemIndex
                        if (previousIndex != C.INDEX_UNSET) {
                            exoPlayer.seekTo(previousIndex, 0L)
                        } else {
                            exoPlayer.seekTo(0L)
                        }
                        exoPlayer.play()
                        return androidx.media3.session.SessionResult.RESULT_SUCCESS
                    }
                    return androidx.media3.session.SessionResult.RESULT_SUCCESS
                }
            })
        if (sessionActivity != null) builder.setSessionActivity(sessionActivity)
        mediaSession = builder.build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = mediaSession

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Removing the app task must never leave a hidden video/audio session alive.
        // Explicit PiP is owned by the visible Activity; once the task is removed,
        // stop the shared player and release this foreground media service.
        runCatching {
            player?.pause()
            player?.clearMediaItems()
        }.onFailure {
            android.util.Log.w("MerajPlaybackService", "Could not stop playback after task removal", it)
        }
        stopSelf()
    }

    override fun onDestroy() {
        MerajAudioEffects.release()
        mediaSession?.run { player.release(); release() }
        mediaSession = null
        player = null
        super.onDestroy()
    }
}


/** Audio effects are attached to the actual ExoPlayer audio session, not the WebView or controller. */
internal object MerajAudioEffects {
    @Volatile private var sessionId: Int = 0
    @Volatile private var effect: Equalizer? = null
    @Volatile private var loudness: LoudnessEnhancer? = null
    @Volatile private var virtualizer: Virtualizer? = null
    @Volatile private var boostTarget = 160
    @Volatile private var stereoTarget = 320
    @Volatile private var activePreset: String? = null

    @Synchronized fun attach(id: Int) {
        if (id <= 0) return
        // Media3 can report READY, playing and transition callbacks for the same
        // session. Recreating effects on every callback can stack/leak audio effects.
        if (sessionId == id && effect != null) return
        try {
            try { effect?.release() } catch (_: Exception) {}
            try { loudness?.release() } catch (_: Exception) {}
            try { virtualizer?.release() } catch (_: Exception) {}
            effect = null
            loudness = null
            virtualizer = null
            sessionId = id

            // Do not turn on a platform EQ preset implicitly: some devices apply
            // a non-flat default curve which can make normal playback quieter.
            val newEffect = Equalizer(0, id)
            newEffect.enabled = false
            effect = newEffect
            loudness = LoudnessEnhancer(id).apply {
                setTargetGain(boostTarget)
                enabled = boostTarget > 0
            }
            // Moderate stereo widening; Android may not expose Virtualizer on every device.
            runCatching {
                virtualizer = Virtualizer(0, id).apply {
                    setStrength(stereoTarget.toShort())
                    enabled = stereoTarget > 0
                }
            }.onFailure { android.util.Log.w("MerajMediaPlayer", "Stereo widening unavailable", it) }
            if (activePreset != null) apply(activePreset!!) else applyVoiceClarity()
        } catch (e: Exception) {
            android.util.Log.e("MerajMediaPlayer", "Could not attach audio effects to session $id", e)
        }
    }

    @Synchronized fun setVolumeBoost(gainMillibels: Int) {
        boostTarget = gainMillibels.coerceIn(0, 600)
        try {
            loudness?.let { it.setTargetGain(boostTarget); it.enabled = boostTarget > 0 }
        } catch (e: Exception) {
            android.util.Log.e("MerajMediaPlayer", "Could not apply volume boost", e)
        }
    }

    private fun applyVoiceClarity() {
        val eq = effect ?: return
        try {
            val range = eq.bandLevelRange
            val minLevel = range[0].toInt()
            val maxLevel = range[1].toInt()
            for (band in 0 until eq.numberOfBands.toInt()) {
                val hz = eq.getCenterFreq(band.toShort()) / 1000
                val dbTimes100 = when {
                    hz < 120 -> 120
                    hz < 500 -> -40
                    hz < 1500 -> 35
                    hz < 5000 -> 110
                    else -> 45
                }
                eq.setBandLevel(band.toShort(), dbTimes100.coerceIn(minLevel, maxLevel).toShort())
            }
            eq.enabled = true
        } catch (e: Exception) {
            android.util.Log.w("MerajMediaPlayer", "Voice clarity EQ unavailable", e)
        }
    }

    @Synchronized fun setStereoWidth(strength: Int) {
        stereoTarget = strength.coerceIn(0, 1000)
        runCatching { virtualizer?.setStrength(stereoTarget.toShort()); virtualizer?.enabled = stereoTarget > 0 }
            .onFailure { android.util.Log.w("MerajMediaPlayer", "Could not update stereo width", it) }
    }

    @Synchronized fun presets(): List<Pair<String, String>> {
        val eq = effect ?: return emptyList()
        return try {
            (0 until eq.numberOfPresets).map { i ->
                val name = eq.getPresetName(i.toShort()).toString()
                val key = name.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-')
                key to name
            }
        } catch (e: Exception) {
            android.util.Log.e("MerajMediaPlayer", "Could not read Equalizer presets", e)
            emptyList()
        }
    }

    @Synchronized fun apply(key: String): Boolean {
        val eq = effect ?: return false
        return try {
            val idx = (0 until eq.numberOfPresets).firstOrNull { i ->
                eq.getPresetName(i.toShort()).toString().lowercase()
                    .replace(Regex("[^a-z0-9]+"), "-").trim('-') == key
            } ?: return false
            eq.usePreset(idx.toShort())
            eq.enabled = true
            activePreset = key
            true
        } catch (e: Exception) {
            android.util.Log.e("MerajMediaPlayer", "Could not apply Equalizer preset $key", e)
            false
        }
    }

    @Synchronized fun release() {
        try { effect?.release() } catch (_: Exception) {}
        try { loudness?.release() } catch (_: Exception) {}
        try { virtualizer?.release() } catch (_: Exception) {}
        effect = null
        loudness = null
        virtualizer = null
        boostTarget = 160
        stereoTarget = 320
        activePreset = null
        sessionId = 0
    }
}
