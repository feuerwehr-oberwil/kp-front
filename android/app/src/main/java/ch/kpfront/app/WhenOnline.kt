// What the phone does once when it has a network again, also with the app closed.
package ch.kpfront.app

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build

enum class WhenOnline(private val id: Int) {
    /** the second notice for work that is not sent (Unsent.kt) */
    UNSENT(1),
    /** the old station's hold on this phone (PushToken.kt) */
    PUSH_TOKEN(2),
    /** what a member of the crew said and the station has not heard (CrewSync.kt) */
    CREW(3);

    fun wait(context: Context) {
        val job = JobInfo.Builder(id, ComponentName(context, OnlineJob::class.java)).setPersisted(true)
        if (Build.VERSION.SDK_INT < 28) job.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        else job.setRequiredNetwork(NetworkRequest.Builder().apply { CARRIERS.forEach(::addTransportType) }
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build())
        // an answer the station does not take yet: again after 10 s, 20 s, 30 s …
        if (this == CREW) job.setBackoffCriteria(JobInfo.DEFAULT_INITIAL_BACKOFF_MILLIS / 3, JobInfo.BACKOFF_POLICY_LINEAR)
        context.getSystemService(JobScheduler::class.java).schedule(job.build())
    }
    fun cancel(context: Context) = context.getSystemService(JobScheduler::class.java).cancel(id)

    companion object {
        fun of(id: Int) = entries.firstOrNull { it.id == id }
        /** What carries a network that reaches the internet. A VPN in flight mode says «connected» and
         *  «validated» as before, but nothing carries it (Redmi Note 11 with Tailscale). */
        private val CARRIERS = intArrayOf(NetworkCapabilities.TRANSPORT_WIFI, NetworkCapabilities.TRANSPORT_CELLULAR,
            NetworkCapabilities.TRANSPORT_ETHERNET, NetworkCapabilities.TRANSPORT_BLUETOOTH)
        fun online(context: Context) = context.getSystemService(ConnectivityManager::class.java)
            .run { getNetworkCapabilities(activeNetwork) }
            ?.let { it.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) && CARRIERS.any(it::hasTransport) } == true
    }
}

/** Only the system starts it. */
class OnlineJob : JobService() {
    override fun onStartJob(job: JobParameters): Boolean = when (WhenOnline.of(job.jobId)) {
        WhenOnline.UNSENT -> { Unsent.show(this); false }
        // not done: Android tries again later, each time after a longer wait
        WhenOnline.PUSH_TOKEN -> { PushToken.settle(this) { done -> jobFinished(job, !done) }; true }
        WhenOnline.CREW -> { CrewSync.run(this) { done -> jobFinished(job, !done) }; true }
        null -> false
    }
    override fun onStopJob(job: JobParameters) = true
}
