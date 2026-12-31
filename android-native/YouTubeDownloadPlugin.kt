package __PACKAGE__

import android.Manifest
import android.content.ContentValues
import android.app.Activity
import android.database.Cursor
import android.provider.OpenableColumns
import android.net.Uri
import android.content.Intent
import android.provider.Settings
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.media.MediaExtractor
import android.media.MediaMuxer
import android.media.MediaFormat
import android.media.MediaCodec
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import androidx.activity.result.ActivityResult
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.PluginMethod
import com.getcapacitor.PermissionState
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.util.zip.GZIPInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import kotlin.concurrent.thread

@CapacitorPlugin(
    name = "YtDlp",
    permissions = [
        Permission(alias = "storage", strings = [Manifest.permission.WRITE_EXTERNAL_STORAGE]),
        Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])
    ]
)
class YouTubeDownloadPlugin : Plugin() {
    companion object {
        @Volatile private var activeDownloadConnection: HttpURLConnection? = null
        @Volatile private var cancelActiveDownload = false
        fun cancelFromNotification() {
            cancelActiveDownload = true
            activeDownloadConnection?.disconnect()
        }
    }

    private fun isGoogleVideoHost(host: String): Boolean =
        host == "googlevideo.com" || host.endsWith(".googlevideo.com")

    private fun isSafeDirectMediaUri(uri: Uri): Boolean {
        if (uri.scheme != "https") return false
        val host = uri.host?.lowercase(Locale.ROOT)?.trimEnd('.') ?: return false
        if (host.isBlank() || host == "localhost" || host.endsWith(".localhost") ||
            host.endsWith(".local") || host.endsWith(".internal")) return false
        if (host.matches(Regex("[0-9.]+")) || host.contains(":")) return false
        if (host == "0.0.0.0") return false
        return true
    }

    private fun configureDirectMediaConnection(connection: HttpURLConnection) {
        connection.connectTimeout = 15000
        connection.readTimeout = 60000
        connection.instanceFollowRedirects = true
        connection.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")
        connection.setRequestProperty("Accept", "video/*,application/octet-stream;q=0.9,*/*;q=0.8")
        connection.setRequestProperty("Accept-Encoding", "identity")
        connection.setRequestProperty("Connection", "keep-alive")
    }

    private fun configureMediaConnection(connection: HttpURLConnection) {
        connection.connectTimeout = 15000
        connection.readTimeout = 60000
        connection.instanceFollowRedirects = true
        connection.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")
        connection.setRequestProperty("Referer", "https://www.youtube.com/")
        connection.setRequestProperty("Origin", "https://www.youtube.com")
        connection.setRequestProperty("Accept", "*/*")
        connection.setRequestProperty("Accept-Encoding", "identity")
        connection.setRequestProperty("Connection", "keep-alive")
    }

    private fun playlistServiceIntent(action: String, message: String? = null): Intent =
        Intent(getContext(), YouTubeDownloadService::class.java).apply {
            this.action = action
            if (message != null) putExtra("message", message)
        }

    private fun launchPlaylistForegroundService(call: PluginCall) {
        cancelActiveDownload = false
        val intent = playlistServiceIntent(YouTubeDownloadService.ACTION_START, call.getString("message") ?: "Preparing playlist…")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) getContext().startForegroundService(intent) else getContext().startService(intent)
        call.resolve()
    }

    @PluginMethod
    fun startBackgroundPlaylist(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationPermissionCallback")
            return
        }
        launchPlaylistForegroundService(call)
    }

    @PermissionCallback
    private fun notificationPermissionCallback(call: PluginCall) {
        // The foreground service still runs if notifications are denied; its cancel
        // control remains available in the app's Downloads screen.
        launchPlaylistForegroundService(call)
    }

    @PluginMethod
    fun updateBackgroundPlaylist(call: PluginCall) {
        getContext().startService(playlistServiceIntent(YouTubeDownloadService.ACTION_UPDATE, call.getString("message") ?: "Downloading playlist…"))
        call.resolve()
    }

    @PluginMethod
    fun stopBackgroundPlaylist(call: PluginCall) {
        getContext().startService(playlistServiceIntent(YouTubeDownloadService.ACTION_STOP))
        call.resolve()
    }

    @PluginMethod
    fun getPlaylistCancelState(call: PluginCall) {
        call.resolve(JSObject().apply { put("cancelled", cancelActiveDownload) })
    }

    @PluginMethod
    fun cancelDownload(call: PluginCall) {
        cancelFromNotification()
        call.resolve(JSObject().apply { put("cancelling", true) })
    }

    /** Lists videos saved by Nice Downloader from the public Downloads/NiceDownloader folder. */
    @PluginMethod
    fun listDownloadedVideos(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.resolve(JSObject().put("items", JSArray()).put("count", 0))
            return
        }
        val items = JSArray()
        val projection = arrayOf(
            MediaStore.MediaColumns._ID,
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.SIZE,
            MediaStore.MediaColumns.MIME_TYPE,
            MediaStore.MediaColumns.DATE_ADDED,
            MediaStore.MediaColumns.RELATIVE_PATH
        )
        try {
            // Match the base folder (single downloads) and playlist subfolders.
            val basePath = Environment.DIRECTORY_DOWNLOADS + "/NiceDownloader"
            val selection = "(${MediaStore.MediaColumns.RELATIVE_PATH} = ? OR ${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ?) AND ${MediaStore.MediaColumns.MIME_TYPE} LIKE ?"
            val args = arrayOf(basePath, "$basePath/%", "video/%")
            getContext().contentResolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI, projection, selection, args,
                "${MediaStore.MediaColumns.DATE_ADDED} DESC"
            )?.use { cursor ->
                val idCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                val nameCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)
                val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE)
                val mimeCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.MIME_TYPE)
                val dateCol = cursor.getColumnIndex(MediaStore.MediaColumns.DATE_ADDED)
                while (cursor.moveToNext()) {
                    val id = cursor.getLong(idCol)
                    val uri = android.content.ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id)
                    val item = JSObject()
                    item.put("id", "nice-downloader-$id")
                    item.put("uri", uri.toString())
                    val storedName = cursor.getString(nameCol) ?: "Downloaded video"
                    // Keep the exact original filename; playlist order is metadata only.
                    item.put("name", storedName)
                    item.put("size", cursor.getLong(sizeCol))
                    item.put("mimeType", cursor.getString(mimeCol) ?: "video/mp4")
                    item.put("type", cursor.getString(mimeCol) ?: "video/mp4")
                    item.put("duration", 0)
                    val relativePath = cursor.getString(cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.RELATIVE_PATH)) ?: ""
                    item.put("relativePath", relativePath)
                    val folderName = relativePath.removeSuffix("/").substringAfterLast("/")
                    item.put("playlistName", folderName.takeIf { it.isNotBlank() && it != "NiceDownloader" })
                    item.put("playlistIndex", -1)
                    item.put("dateAdded", if (dateCol >= 0) cursor.getLong(dateCol) else 0L)
                    items.put(item)
                }
            }
            call.resolve(JSObject().put("items", items).put("count", items.length()))
        } catch (e: Exception) {
            call.reject("Could not list Nice Downloader videos: ${e.message}", e)
        }
    }

    @PluginMethod
    fun getStorageStatus(call: PluginCall) {
        val legacy = Build.VERSION.SDK_INT <= Build.VERSION_CODES.P
        val granted = !legacy || getPermissionState("storage") == PermissionState.GRANTED
        call.resolve(JSObject().apply {
            put("apiLevel", Build.VERSION.SDK_INT)
            put("legacyPermissionRequired", legacy)
            put("permissionGranted", granted)
            put("storageReady", granted)
            put("saveLocation", "Download/NiceDownloader")
            put("method", if (legacy) "Legacy storage permission" else "Android MediaStore (no broad storage permission)")
        })
    }

    @PluginMethod
    fun requestStoragePermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.P) {
            call.resolve(JSObject().apply {
                put("storageReady", true)
                put("permissionGranted", true)
                put("message", "Android manages Downloads access through MediaStore. No storage permission is needed.")
            })
            return
        }
        if (getPermissionState("storage") == PermissionState.GRANTED) {
            call.resolve(JSObject().apply { put("storageReady", true); put("permissionGranted", true) })
        } else {
            requestPermissionForAlias("storage", call, "settingsStoragePermissionCallback")
        }
    }

    @PermissionCallback
    private fun settingsStoragePermissionCallback(call: PluginCall) {
        val granted = getPermissionState("storage") == PermissionState.GRANTED
        call.resolve(JSObject().apply {
            put("storageReady", granted)
            put("permissionGranted", granted)
            put("message", if (granted) "Storage permission granted." else "Storage permission was not granted.")
        })
    }

    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        try {
            val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().packageName))
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            getContext().startActivity(intent)
            call.resolve()
        } catch (error: Exception) {
            call.reject("Could not open app settings: " + (error.message ?: "unknown error"))
        }
    }

    @PluginMethod
    fun httpRequest(call: PluginCall) {
        val rawUrl = call.getString("url")?.trim().orEmpty()
        val method = call.getString("method")?.uppercase(Locale.ROOT) ?: "GET"
        val uri = runCatching { Uri.parse(rawUrl) }.getOrNull()
        val host = uri?.host?.lowercase(Locale.ROOT).orEmpty()
        val allowedHost = host == "youtube.com" || host.endsWith(".youtube.com") ||
            host == "youtubei.googleapis.com" || host == "googlevideo.com" ||
            host.endsWith(".googlevideo.com") || host == "ytimg.com" || host.endsWith(".ytimg.com")
        if (uri == null || uri.scheme != "https" || !allowedHost || method !in setOf("GET", "POST", "HEAD")) {
            call.reject("Blocked YouTube network request.")
            return
        }
        thread(name = "NiceDownloader-youtube-http") {
            var connection: HttpURLConnection? = null
            var responseCompleted = false
            try {
                connection = URL(rawUrl).openConnection() as HttpURLConnection
                connection.requestMethod = method
                connection.connectTimeout = 8000
                connection.readTimeout = 15000
                connection.instanceFollowRedirects = true
                connection.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36")
                connection.setRequestProperty("Accept", "application/json,text/plain,*/*")
                connection.setRequestProperty("Accept-Encoding", "gzip")
                val headers = call.getObject("headers")
                headers?.keys()?.forEach { key ->
                    val value = headers.optString(key)
                    if (key.lowercase(Locale.ROOT) !in setOf("host", "connection", "content-length", "content-encoding", "accept-encoding", "origin", "referer")) {
                        connection?.setRequestProperty(key, value)
                    }
                }
                if (method == "POST") {
                    connection.doOutput = true
                    if (connection.getRequestProperty("Content-Type") == null) connection.setRequestProperty("Content-Type", "application/json")
                    val payload = call.getString("body")?.toByteArray(Charsets.UTF_8) ?: ByteArray(0)
                    connection.outputStream.use { it.write(payload) }
                }
                val status = connection.responseCode
                val stream = if (status >= 400) connection.errorStream else connection.inputStream
                val encoding = connection.getHeaderField("Content-Encoding").orEmpty()
                val decodedStream = if (stream != null && encoding.equals("gzip", ignoreCase = true)) GZIPInputStream(BufferedInputStream(stream)) else stream
                val responseBody = decodedStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                val responseHeaders = JSObject()
                connection.headerFields.forEach { (key, values) ->
                    if (key != null && !values.isNullOrEmpty() && !(key.equals("Content-Encoding", true) && encoding.equals("gzip", true)) && !(key.equals("Content-Length", true) && encoding.equals("gzip", true))) responseHeaders.put(key, values.joinToString(", "))
                }
                call.resolve(JSObject().apply {
                    put("status", status)
                    put("body", responseBody)
                    put("headers", responseHeaders)
                })
                responseCompleted = true
            } catch (error: Exception) {
                call.reject("YouTube HTTPS connection failed for " + host + ": " + (error.javaClass.simpleName + ": " + (error.message ?: "network error")))
            } finally {
                // Preserve fully consumed sockets for HttpURLConnection keep-alive reuse.
                if (!responseCompleted) connection?.disconnect()
            }
        }
    }

    /**
     * Imports a video file the user has already saved or has permission to use.
     * Android's document picker grants access to the selected file; the app copies
     * it into the public Download/NiceDownloader folder.
     */
    @PluginMethod
    fun importVideoFile(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "video/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }
        startActivityForResult(call, intent, "handleVideoImportResult")
    }

    @ActivityCallback
    private fun handleVideoImportResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        if (result.resultCode != Activity.RESULT_OK) {
            call.reject("Video import cancelled.")
            return
        }
        val source = result.data?.data
        if (source == null) {
            call.reject("No video file was selected.")
            return
        }
        thread(name = "NiceDownloader-import") {
            var destination: Uri? = null
            try {
                val resolver = getContext().contentResolver
                val mime = resolver.getType(source)?.takeIf { it.startsWith("video/") }
                    ?: throw IllegalArgumentException("The selected file is not a supported video.")
                var displayName = "Imported video.mp4"
                resolver.query(source, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (index >= 0) displayName = cursor.getString(index) ?: displayName
                    }
                }
                val safeName = displayName.replace(Regex("[\\\\/:*?\"<>|\\r\\n]"), "_").trim()
                    .take(140).ifBlank { "Imported video" }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                        put(MediaStore.MediaColumns.MIME_TYPE, mime)
                        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/NiceDownloader")
                        put(MediaStore.MediaColumns.IS_PENDING, 1)
                    }
                    destination = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: throw IllegalStateException("Could not create Downloads entry.")
                    resolver.openInputStream(source)?.use { input ->
                        resolver.openOutputStream(destination!!, "w")?.use { output ->
                            input.copyTo(output, 256 * 1024)
                        } ?: throw IllegalStateException("Could not open destination file.")
                    } ?: throw IllegalStateException("Could not read the selected video.")
                    resolver.update(destination!!, ContentValues().apply {
                        put(MediaStore.MediaColumns.IS_PENDING, 0)
                    }, null, null)
                } else {
                    val folder = java.io.File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "NiceDownloader")
                    if (!folder.exists() && !folder.mkdirs()) throw IllegalStateException("Could not create Downloads folder.")
                    val target = java.io.File(folder, safeName)
                    resolver.openInputStream(source)?.use { input ->
                        java.io.FileOutputStream(target).use { output -> input.copyTo(output, 256 * 1024) }
                    } ?: throw IllegalStateException("Could not read the selected video.")
                }
                call.resolve(JSObject().put("success", true).put("fileName", safeName)
                    .put("folder", "Download/NiceDownloader").put("mimeType", mime))
            } catch (error: Exception) {
                destination?.let { runCatching { getContext().contentResolver.delete(it, null, null) } }
                call.reject("Could not import video: " + (error.message ?: "file copy failed"))
            }
        }
    }

    @PluginMethod
    fun openYouTubeVideo(call: PluginCall) {
        val raw = call.getString("url")?.trim().orEmpty()
        val uri = runCatching { Uri.parse(raw) }.getOrNull()
        val host = uri?.host?.lowercase(Locale.ROOT)?.removePrefix("www.").orEmpty()
        val allowed = host == "youtube.com" || host.endsWith(".youtube.com") || host == "youtu.be"
        if (uri == null || uri.scheme !in setOf("https", "http") || !allowed) {
            call.reject("Invalid YouTube video URL.")
            return
        }
        try {
            val intent = Intent(Intent.ACTION_VIEW, uri).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            getContext().startActivity(intent)
            call.resolve(JSObject().put("opened", true))
        } catch (error: Exception) {
            call.reject("Could not open YouTube video: " + (error.message ?: "unknown error"))
        }
    }

    @PluginMethod
    fun downloadStream(call: PluginCall) {
        // Android 10+ uses MediaStore/scoped storage; request no broad storage permission there.
        // Android 9 and older need the legacy WRITE_EXTERNAL_STORAGE runtime permission.
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storagePermissionCallback")
            return
        }
        startDownload(call)
    }

    @PermissionCallback
    private fun storagePermissionCallback(call: PluginCall) {
        if (getPermissionState("storage") == PermissionState.GRANTED) {
            startDownload(call)
        } else {
            call.reject("Storage permission was denied. Allow storage access to save downloads.")
        }
    }


    @PluginMethod
    fun downloadAdaptive(call: PluginCall) {
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "adaptiveStoragePermissionCallback")
            return
        }
        startAdaptiveDownload(call)
    }

    @PermissionCallback
    private fun adaptiveStoragePermissionCallback(call: PluginCall) {
        if (getPermissionState("storage") == PermissionState.GRANTED) startAdaptiveDownload(call)
        else call.reject("Storage permission was denied. Allow storage access to save downloads.")
    }

    private fun startAdaptiveDownload(call: PluginCall) {
        val videoRaw = call.getString("videoUrl")?.trim().orEmpty()
        val audioRaw = call.getString("audioUrl")?.trim().orEmpty()
        val title = call.getString("title")?.trim().orEmpty().ifBlank { "YouTube video" }
        fun validMedia(raw: String): Boolean {
            val uri = runCatching { Uri.parse(raw) }.getOrNull() ?: return false
            val host = uri.host?.lowercase(Locale.ROOT).orEmpty()
            return uri.scheme == "https" && (host == "googlevideo.com" || host.endsWith(".googlevideo.com"))
        }
        if (!validMedia(videoRaw) || !validMedia(audioRaw)) {
            call.reject("Invalid adaptive YouTube media stream URL.")
            return
        }
        thread(name = "NiceDownloader-adaptive") {
            var destination: Uri? = null
            var legacyDestination: java.io.File? = null
            val tempDir = java.io.File(getContext().cacheDir, "NiceDownloaderAdaptive")
            val videoFile = java.io.File(tempDir, "video.part")
            val audioFile = java.io.File(tempDir, "audio.part")
            val mergedFile = java.io.File(tempDir, "merged.mp4")
            try {
                cancelActiveDownload = false
                if (!tempDir.exists() && !tempDir.mkdirs()) throw IllegalStateException("Could not create temporary folder")
                fun fetchStream(raw: String, target: java.io.File, label: String) {
                    val connection = URL(raw).openConnection() as HttpURLConnection
                    activeDownloadConnection = connection
                    try {
                        configureMediaConnection(connection)
                        // Google Video Server can reject a plain full-body GET for some
                        // player clients. Start with an explicit byte-range GET instead.
                        connection.setRequestProperty("Range", "bytes=0-")
                        val code = connection.responseCode
                        if (code !in 200..299) {
                            val detail = runCatching {
                                connection.errorStream?.bufferedReader()?.use { it.readText().take(240) }
                            }.getOrNull().orEmpty()
                            throw IllegalStateException("$label stream returned HTTP $code ${connection.responseMessage.orEmpty()} $detail".trim())
                        }
                        BufferedInputStream(connection.inputStream).use { input ->
                            java.io.FileOutputStream(target).use { output ->
                                val buffer = ByteArray(256 * 1024)
                                var total = 0L
                                while (true) {
                                    if (cancelActiveDownload) throw InterruptedException("Download cancelled by user")
                                    val count = input.read(buffer)
                                    if (count < 0) break
                                    output.write(buffer, 0, count)
                                    total += count
                                }
                                output.fd.sync()
                                if (total <= 0L) throw IllegalStateException("$label stream was empty")
                            }
                        }
                    } finally {
                        connection.disconnect()
                        if (activeDownloadConnection === connection) activeDownloadConnection = null
                    }
                }
                fetchStream(videoRaw, videoFile, "Video")
                notifyListeners("downloadProgress", JSObject().put("progress", 45).put("etaSeconds", 0).put("message", "Video stream downloaded; fetching audio…"))
                fetchStream(audioRaw, audioFile, "Audio")
                notifyListeners("downloadProgress", JSObject().put("progress", 85).put("etaSeconds", 0).put("message", "Merging video and audio…"))

                val videoExtractor = MediaExtractor()
                val audioExtractor = MediaExtractor()
                var muxer: MediaMuxer? = null
                try {
                    videoExtractor.setDataSource(videoFile.absolutePath)
                    audioExtractor.setDataSource(audioFile.absolutePath)
                    val videoTrack = (0 until videoExtractor.trackCount).firstOrNull {
                        videoExtractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true
                    } ?: throw IllegalStateException("Downloaded video stream has no supported video track")
                    val audioTrack = (0 until audioExtractor.trackCount).firstOrNull {
                        audioExtractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
                    } ?: throw IllegalStateException("Downloaded audio stream has no supported audio track")
                    muxer = MediaMuxer(mergedFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
                    val outVideo = muxer.addTrack(videoExtractor.getTrackFormat(videoTrack))
                    val outAudio = muxer.addTrack(audioExtractor.getTrackFormat(audioTrack))
                    muxer.start()
                    fun copyTrack(extractor: MediaExtractor, sourceTrack: Int, targetTrack: Int) {
                        extractor.selectTrack(sourceTrack)
                        val buffer = java.nio.ByteBuffer.allocate(2 * 1024 * 1024)
                        val info = MediaCodec.BufferInfo()
                        while (true) {
                            if (cancelActiveDownload) throw InterruptedException("Download cancelled by user")
                            buffer.clear()
                            val size = extractor.readSampleData(buffer, 0)
                            if (size < 0) break
                            info.offset = 0
                            info.size = size
                            info.presentationTimeUs = extractor.sampleTime
                            info.flags = extractor.sampleFlags
                            muxer?.writeSampleData(targetTrack, buffer, info)
                            extractor.advance()
                        }
                        extractor.unselectTrack(sourceTrack)
                    }
                    copyTrack(videoExtractor, videoTrack, outVideo)
                    copyTrack(audioExtractor, audioTrack, outAudio)
                    muxer.stop()
                } finally {
                    runCatching { muxer?.release() }
                    videoExtractor.release()
                    audioExtractor.release()
                }
                if (!mergedFile.isFile || mergedFile.length() <= 0L) throw IllegalStateException("Merged MP4 is empty")
                val safeName = title.replace(Regex("[\\\\/:*?\"<>|\\r\\n]"), "_").trim().take(100).ifBlank { "YouTube video" } + ".mp4"
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                    put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4")
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/NiceDownloader")
                        put(MediaStore.MediaColumns.IS_PENDING, 1)
                    }
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    destination = getContext().contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: throw IllegalStateException("Could not create public Downloads entry")
                    getContext().contentResolver.openOutputStream(destination!!, "w")?.use { output ->
                        java.io.FileInputStream(mergedFile).use { input -> input.copyTo(output, 256 * 1024) }
                    } ?: throw IllegalStateException("Could not write merged MP4")
                    getContext().contentResolver.update(destination!!, ContentValues().apply {
                        put(MediaStore.MediaColumns.IS_PENDING, 0)
                    }, null, null)
                } else {
                    val folder = java.io.File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "NiceDownloader")
                    if (!folder.exists() && !folder.mkdirs()) throw IllegalStateException("Could not create Downloads folder")
                    legacyDestination = java.io.File(folder, safeName)
                    mergedFile.copyTo(legacyDestination!!, overwrite = true)
                }
                notifyListeners("downloadProgress", JSObject().put("progress", 100).put("etaSeconds", 0).put("message", "Download completed"))
                call.resolve(JSObject().put("success", true).put("publicDownload", true).put("fileName", safeName).put("folder", "Download/NiceDownloader").put("filePath", "Download/NiceDownloader/$safeName"))
            } catch (error: Exception) {
                destination?.let { runCatching { getContext().contentResolver.delete(it, null, null) } }
                legacyDestination?.let { runCatching { it.delete() } }
                call.reject("Adaptive download failed: " + (error.message ?: "network or muxing error"))
            } finally {
                activeDownloadConnection = null
                videoFile.delete()
                audioFile.delete()
                mergedFile.delete()
            }
        }
    }

    private fun startDownload(call: PluginCall) {
        val raw = call.getString("streamUrl")?.trim().orEmpty()
        val title = call.getString("title")?.trim().orEmpty().ifBlank { "YouTube video" }
        val extension = call.getString("extension")?.lowercase(Locale.ROOT)?.takeIf { it.matches(Regex("[a-z0-9]{2,5}")) } ?: "mp4"
        val requestedMime = call.getString("mimeType")?.substringBefore(";")?.trim()?.lowercase(Locale.ROOT)
        val mimeType = requestedMime?.takeIf { it.startsWith("video/") && it.length <= 80 }
            ?: if (extension == "webm") "video/webm" else "video/mp4"
        val uri = runCatching { Uri.parse(raw) }.getOrNull()
        if (uri == null || !isSafeDirectMediaUri(uri)) {
            call.reject("Invalid direct media URL. Use a public HTTPS video file URL.")
            return
        }
        thread(name = "NiceDownloader-stream") {
            var connection: HttpURLConnection? = null
            var destination: Uri? = null
            var legacyDestination: java.io.File? = null
            try {
                // A previous cancellation must never poison a new single-video download.
                cancelActiveDownload = false
                // Internal private staging keeps incomplete data out of the public Downloads folder.
                val tempDirectory = java.io.File(getContext().filesDir, "NiceDownloaderTemp")
                if (!tempDirectory.exists() && !tempDirectory.mkdirs()) throw IllegalStateException("Could not create internal temporary folder")
                val digest = java.security.MessageDigest.getInstance("SHA-256")
                    .digest(raw.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
                val tempFile = java.io.File(tempDirectory, "$digest.$extension.part")
                var offset = if (tempFile.isFile) tempFile.length() else 0L

                connection = URL(raw).openConnection() as HttpURLConnection
                activeDownloadConnection = connection
                configureDirectMediaConnection(connection)
                connection.readTimeout = 60000
                // Always use a range GET, including the first request. Some
                // googlevideo endpoints reject an un-ranged GET with HTTP 403.
                connection.setRequestProperty("Range", "bytes=$offset-")
                connection.connect()

                var code = connection.responseCode
                if (offset > 0L && (code == HttpURLConnection.HTTP_OK || code == 416)) {
                    // If Range is ignored or stale, restart cleanly rather than append duplicate bytes.
                    connection.disconnect()
                    connection = URL(raw).openConnection() as HttpURLConnection
                    activeDownloadConnection = connection
                    configureDirectMediaConnection(connection)
                    connection.readTimeout = 60000
                    connection.setRequestProperty("Range", "bytes=0-")
                    connection.connect()
                    code = connection.responseCode
                    offset = 0L
                    tempFile.delete()
                }
                if (code !in 200..299) {
                    val detail = runCatching {
                        connection.errorStream?.bufferedReader()?.use { it.readText().take(240) }
                    }.getOrNull().orEmpty()
                    if (code == HttpURLConnection.HTTP_FORBIDDEN) tempFile.delete()
                    throw IllegalStateException("Media server returned HTTP $code ${connection.responseMessage.orEmpty()} $detail".trim())
                }

                val contentRange = connection.getHeaderField("Content-Range")
                val rangeTotal = Regex("/(\\d+)$").find(contentRange.orEmpty())?.groupValues?.get(1)?.toLongOrNull()
                val responseLength = connection.contentLengthLong
                val expectedTotal = rangeTotal ?: if (responseLength >= 0L) offset + responseLength else -1L
                val append = offset > 0L && code == HttpURLConnection.HTTP_PARTIAL
                if (!append) offset = 0L

                BufferedInputStream(connection.inputStream).use { input ->
                    java.io.FileOutputStream(tempFile, append).use { fileOutput ->
                        BufferedOutputStream(fileOutput, 256 * 1024).use { out ->
                            val buffer = ByteArray(256 * 1024)
                            var done = offset
                            var lastProgress = -1
                            while (true) {
                                if (cancelActiveDownload) throw InterruptedException("Download cancelled by user")
                                val count = input.read(buffer)
                                if (count < 0) break
                                out.write(buffer, 0, count)
                                done += count
                                val progress = if (expectedTotal > 0L) (done * 100.0 / expectedTotal).toInt().coerceIn(0, 99) else 0
                                if (progress != lastProgress) {
                                    lastProgress = progress
                                    notifyListeners("downloadProgress", JSObject().apply {
                                        put("progress", progress)
                                        put("etaSeconds", 0)
                                        put("message", "Downloading to temporary storage…")
                                    })
                                }
                            }
                            out.flush()
                            fileOutput.fd.sync()
                        }
                    }
                }

                if (expectedTotal > 0L && tempFile.length() != expectedTotal) {
                    throw IllegalStateException("Download incomplete (\${tempFile.length()} of $expectedTotal bytes). Retry to continue.")
                }
                if (!tempFile.isFile || tempFile.length() <= 0L) throw IllegalStateException("The server returned an empty video file.")

                val safeName = title.replace(Regex("[\\\\/:*?\"<>|\\r\\n]"), "_").trim().take(100).ifBlank { "YouTube video" } + "." + extension
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                    put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        val playlistName = call.getString("playlistName")?.takeIf { it.isNotBlank() }
                        val safePlaylistFolder = playlistName?.replace(Regex("[\\\\/:*?\"<>|\\r\\n]"), "_")?.trim()?.take(80)
                        // Keep the original filename; playlist ordering stays in the UI.
                        put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                        put(MediaStore.MediaColumns.RELATIVE_PATH, if (safePlaylistFolder != null)
                            Environment.DIRECTORY_DOWNLOADS + "/NiceDownloader/" + safePlaylistFolder + "/"
                        else Environment.DIRECTORY_DOWNLOADS + "/NiceDownloader")
                        put(MediaStore.MediaColumns.IS_PENDING, 1)
                    }
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    destination = getContext().contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: throw IllegalStateException("Could not create public Downloads entry")
                    getContext().contentResolver.openOutputStream(destination!!, "w")?.use { output ->
                        java.io.FileInputStream(tempFile).use { input ->
                            val buffer = ByteArray(256 * 1024)
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                output.write(buffer, 0, count)
                            }
                            output.flush()
                        }
                    } ?: throw IllegalStateException("Could not open public Downloads file")
                    getContext().contentResolver.update(destination!!, ContentValues().apply {
                        put(MediaStore.MediaColumns.IS_PENDING, 0)
                    }, null, null)
                } else {
                    val folder = java.io.File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "NiceDownloader")
                    if (!folder.exists() && !folder.mkdirs()) throw IllegalStateException("Could not create public Downloads folder")
                    legacyDestination = java.io.File(folder, safeName)
                    java.io.FileInputStream(tempFile).use { input ->
                        java.io.FileOutputStream(legacyDestination!!).use { output ->
                            val buffer = ByteArray(256 * 1024)
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                output.write(buffer, 0, count)
                            }
                            output.fd.sync()
                        }
                    }
                }
                if (!tempFile.delete()) tempFile.deleteOnExit()
                call.resolve(JSObject().apply {
                    put("success", true)
                    put("publicDownload", true)
                    put("fileName", safeName)
                    put("filePath", "Download/NiceDownloader/$safeName")
                    put("folder", "Download/NiceDownloader")
                    put("resumed", append)
                })
            } catch (error: Exception) {
                destination?.let { runCatching { getContext().contentResolver.delete(it, null, null) } }
                legacyDestination?.let { runCatching { it.delete() } }
                call.reject(if (cancelActiveDownload) "Download cancelled by user. Partial data is kept privately for retry." else "Download failed: ${error.message ?: "network error"}. Incomplete data is kept privately for retry.")
            } finally {
                connection?.disconnect()
                if (activeDownloadConnection === connection) activeDownloadConnection = null
            }
        }
    }
}
