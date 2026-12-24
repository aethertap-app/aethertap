package app.aethertap

import android.app.Activity
import android.content.Intent
import android.util.Base64
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import java.io.File

/** What the page hands to Android: a picture into Downloads or the share list, text to the share
 * list, and a link for the phone's browser. */
object Sharing {

  private val forbidden = Regex("[\\\\/:*?\"<>|\\p{Cntrl}]")

  /** What a name keeps as a file name: what a file name cannot hold is taken out. */
  fun plain(name: String): String = name.replace(forbidden, "").ifEmpty { "file" }

  /** The picture the page sent, into this app's share folder. */
  fun picture(activity: Activity, name: String, data: String): File {
    val bytes = Base64.decode(data, Base64.DEFAULT)
    val dir = File(activity.cacheDir, "share").apply { mkdirs() }
    val out = File(dir, "${plain(name).removeSuffix(".png")}.png")
    out.outputStream().use { it.write(bytes) }
    return out
  }

  /** A picture command: the picture the page sent, into Downloads/Aethertap. */
  suspend fun savePicture(activity: Activity, name: String, data: String) {
    val file = picture(activity, name, data)
    writeToDownloads(activity, file, file.name, "image/png")
  }

  /** The picture and its text into the share list. */
  fun sharePicture(activity: Activity, file: File, text: String?) {
    val intent = Intent(Intent.ACTION_SEND).apply {
      type = "image/png"
      putExtra(Intent.EXTRA_STREAM, FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file))
      text?.let { putExtra(Intent.EXTRA_TEXT, it) }
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    activity.startActivity(Intent.createChooser(intent, null))
  }

  /** Text into the share list. */
  fun sendText(activity: Activity, text: String) {
    activity.startActivity(
      Intent.createChooser(
        Intent(Intent.ACTION_SEND).apply {
          type = "text/plain"
          putExtra(Intent.EXTRA_TEXT, text)
        },
        null,
      ),
    )
  }

  /** A link for the phone's browser; only http and https go. */
  fun open(activity: Activity, url: String) {
    val uri = url.toUri()
    if (uri.scheme != "http" && uri.scheme != "https") {
      throw ApiError(0, "This link is not a web page")
    }
    activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
  }
}
