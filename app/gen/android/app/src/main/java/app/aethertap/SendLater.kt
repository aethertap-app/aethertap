package app.aethertap

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/** Sends the waiting changes once there is a network, with the app closed too. */
class SendLater(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val keeper = (applicationContext as AethertapApp).keeper
        return if (keeper.sendAll()) Result.success() else Result.retry()
    }

    companion object {
        fun ask(context: Context) {
            val work = OneTimeWorkRequestBuilder<SendLater>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setInitialDelay(30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("send-later", ExistingWorkPolicy.KEEP, work)
        }
    }
}