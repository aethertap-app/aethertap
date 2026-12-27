package app.aethertap

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.content.getSystemService
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/** Tells of prints sent to the user and games waiting an answer, every fifteen minutes with a
 * network, the app closed too, while at least one kind is on. */
class NoticesWork(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    private val tells = checkNotNull(context.getSystemService<NotificationManager>())

    override suspend fun doWork(): Result {
        val app = applicationContext as AethertapApp
        val keeper = app.keeper
        // The app in sight shows the things itself and leaves them untold, for a later check to say.
        if (keeper.inSight) return Result.success()
        // Android blocks the telling: the things stay untold, for a check once it is allowed.
        if (Notices.blocked(app)) return Result.success()
        // Nothing to ask without a server and a session; the check stops quietly.
        if (!keeper.api.hasSession) return Result.success()
        for (kind in Notices.on(app)) {
            val check = keeper.checkNotices(kind)
            if (check.words != null) {
                tell(kind, check.words)
            } else if (check.empty) {
                // The game or print was answered elsewhere: a notice already shown for it goes.
                cancel(kind)
            }
        }
        return Result.success()
    }

    /** One kind's notice goes: nothing waits for it any more. */
    private fun cancel(kind: String) {
        tells.cancel(FIRST_ID + Notices.KINDS.indexOf(kind))
    }

    /** One kind's notice: on its own channel, and a tap opens the page the kind belongs to. */
    private fun tell(kind: String, words: NoticeWords) {
        tells.createNotificationChannel(
            NotificationChannel(Notices.CHANNEL, "Waiting for you", NotificationManager.IMPORTANCE_DEFAULT),
        )
        val open = PendingIntent.getActivity(
            applicationContext,
            FIRST_TAP + Notices.KINDS.indexOf(kind),
            Intent(applicationContext, MainActivity::class.java).putExtra(OPEN_EXTRA, openPath(kind)),
            PendingIntent.FLAG_IMMUTABLE,
        )
        tells.notify(
            FIRST_ID + Notices.KINDS.indexOf(kind),
            NotificationCompat.Builder(applicationContext, Notices.CHANNEL)
                .setSmallIcon(R.drawable.mark_mono)
                .setContentTitle(words.title)
                .setContentText(words.text)
                .setContentIntent(open)
                .setAutoCancel(true)
                .build(),
        )
    }

    companion object {
        private const val FIRST_ID = 1
        private const val FIRST_TAP = 10

        /** The check goes on every fifteen minutes, kept and not restarted. */
        fun ensure(context: Context) {
            val work = PeriodicWorkRequestBuilder<NoticesWork>(15, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork("notices", ExistingPeriodicWorkPolicy.KEEP, work)
        }

        /** The check stops while every kind is off. */
        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork("notices")
        }
    }
}