package dev.pidesktop

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Restores scheduled prompts after boot. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED
            && action != "android.intent.action.QUICKBOOT_POWERON"
            && action != "android.intent.action.MY_PACKAGE_REPLACED"
            && action != Intent.ACTION_TIMEZONE_CHANGED
            && action != Intent.ACTION_TIME_CHANGED) return
        ScheduleReceiver.rescheduleAll(context)
    }
}
