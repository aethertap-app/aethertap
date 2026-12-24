package app.aethertap

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Writes [source] into Downloads/Aethertap under [name] with media type [type], and answers
 * its Uri. The file is kept pending until it is fully written. */
suspend fun writeToDownloads(context: Context, source: File, name: String, type: String): Uri =
    withContext(Dispatchers.IO) {
        val files = context.contentResolver
        val about = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.MIME_TYPE, type)
            put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Aethertap")
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri = files.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, about) ?: throw IOException("no room in Downloads")
        try {
            (files.openOutputStream(uri) ?: throw IOException("Downloads is closed")).use { out -> source.inputStream().use { it.copyTo(out) } }
        } catch (error: IOException) {
            files.delete(uri, null, null)
            throw error
        }
        files.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
        uri
    }