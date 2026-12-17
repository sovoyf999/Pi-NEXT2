package dev.pidesktop

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import java.io.File
import java.io.InputStreamReader
import java.util.Calendar
import java.util.HashSet

/**
 * 每日定时任务。可靠性语义与 assets/sched-core.js 一致：
 *  - enabled=false 的任务不布闹钟；
 *  - 同一 id 同一分钟只跑一次（闹钟重投 / 开机重放不双发）；
 *  - 到点时上一轮还在跑（PiService.isScheduledBusy）则跳过本次，不叠加；
 *  - 错过的时间点不补跑（nextTrigger 永远指向未来）。
 */
class ScheduleReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val prompt = intent.getStringExtra("prompt")
        if (prompt == null || prompt.trim().isEmpty()) return
        val id = intent.getStringExtra("id") ?: ""
        // 去重：同一 id 同一分钟只跑一次。
        if (id.isNotEmpty()) {
            val prefs = context.getSharedPreferences("pi_sched", Context.MODE_PRIVATE)
            val key = runKey(id, System.currentTimeMillis())
            if (prefs.getString("lastRun:$id", "") == key) return
            prefs.edit().putString("lastRun:$id", key).apply()
        }
        // 上一轮没跑完：跳过本次并留一条通知，不排队叠加。
        if (PiService.isScheduledBusy()) {
            Log.i(TAG, "skip: previous scheduled run still busy")
            notifySkipped(context)
            try { rescheduleAll(context) } catch (t: Throwable) { Log.e(TAG, "re-arm failed", t) }
            return
        }
        try {
            rescheduleAll(context)
        } catch (t: Throwable) {
            Log.e(TAG, "re-arm failed", t)
        }
        val service = Intent(context, PiService::class.java).setAction(ACTION_RUN)
        service.putExtra("prompt", prompt)
        try {
            if (android.os.Build.VERSION.SDK_INT >= 26) context.startForegroundService(service)
            else context.startService(service)
        } catch (t: Throwable) {
            Log.e(TAG, "start service failed", t)
        }
    }

    private fun notifySkipped(context: Context) {
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE)
                as? android.app.NotificationManager ?: return
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                nm.createNotificationChannel(android.app.NotificationChannel(
                    "pi_sched", "定时任务", android.app.NotificationManager.IMPORTANCE_LOW))
            }
            val b = if (android.os.Build.VERSION.SDK_INT >= 26)
                android.app.Notification.Builder(context, "pi_sched")
            else android.app.Notification.Builder(context)
            b.setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle("定时任务已跳过")
                .setContentText("上一轮还在执行，本次到点不叠加")
                .setAutoCancel(true)
            nm.notify(9100, b.build())
        } catch (_: Throwable) {
        }
    }

    companion object {
        const val ACTION_RUN = "dev.pidesktop.RUN_SCHEDULED"
        private const val ACTION_ALARM = "dev.pidesktop.SCHEDULE_ALARM"
        private const val TAG = "PiSchedule"

        /** 去重键：id@yyyy-M-d HH:mm（与 sched-core.js runKey 一致）。 */
        private fun runKey(id: String, nowMs: Long): String {
            val c = Calendar.getInstance().apply { timeInMillis = nowMs }
            return id + "@" + c.get(Calendar.YEAR) + "-" + (c.get(Calendar.MONTH) + 1) + "-" +
                c.get(Calendar.DAY_OF_MONTH) + " " +
                String.format(java.util.Locale.US, "%02d:%02d",
                    c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE))
        }

        /** Re-read the JSON written by the UI and replace all alarms. */
        @JvmStatic
        fun rescheduleAll(context: Context) {
            val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val prefs = context.getSharedPreferences("pi_sched", Context.MODE_PRIVATE)
            val old = prefs.getStringSet("ids", HashSet()) ?: HashSet()
            for (id in old) pending(context, id, null)?.let { am.cancel(it) }

            val ids = HashSet<String>()
            for (item in read(context)) {
                val id = item.id ?: continue
                val time = item.time ?: continue
                val prompt = item.prompt ?: continue
                if (!item.enabled) continue
                val trigger = nextTrigger(time)
                if (trigger <= 0) continue
                val pi = pending(context, id, prompt) ?: continue
                try {
                    arm(am, trigger, pi)
                } catch (t: Throwable) {
                    Log.e(TAG, "arm failed", t)
                }
                ids.add(id)
            }
            prefs.edit().putStringSet("ids", ids).apply()
        }

        private fun arm(am: AlarmManager, trigger: Long, pi: PendingIntent) {
            when {
                android.os.Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms() ->
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pi)
                android.os.Build.VERSION.SDK_INT >= 23 ->
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pi)
                else -> am.setExact(AlarmManager.RTC_WAKEUP, trigger, pi)
            }
        }

        private fun pending(context: Context, id: String, prompt: String?): PendingIntent? {
            val intent = Intent(context, ScheduleReceiver::class.java).setAction(ACTION_ALARM)
            intent.data = android.net.Uri.parse("pi://sched/$id")
            intent.putExtra("id", id)
            if (prompt != null) intent.putExtra("prompt", prompt)
            var flags = PendingIntent.FLAG_UPDATE_CURRENT
            if (android.os.Build.VERSION.SDK_INT >= 23) flags = flags or PendingIntent.FLAG_IMMUTABLE
            return try {
                PendingIntent.getBroadcast(context, id.hashCode(), intent, flags)
            } catch (t: Throwable) {
                null
            }
        }

        private fun nextTrigger(time: String): Long = try {
            val parts = time.split(":")
            val hh = parts[0].toInt()
            val mm = parts[1].toInt()
            if (hh !in 0..23 || mm !in 0..59) 0L
            else {
                val c = Calendar.getInstance().apply {
                    set(Calendar.HOUR_OF_DAY, hh)
                    set(Calendar.MINUTE, mm)
                    set(Calendar.SECOND, 0)
                    set(Calendar.MILLISECOND, 0)
                }
                if (c.timeInMillis <= System.currentTimeMillis()) c.add(Calendar.DAY_OF_YEAR, 1)
                c.timeInMillis
            }
        } catch (t: Throwable) {
            0L
        }

        private fun read(context: Context): List<Item> {
            var file = File(context.filesDir, "schedules.json")
            if (!file.isFile) file = File(context.filesDir, "home/pi-schedules.json")
            if (!file.isFile) return emptyList()
            val out = ArrayList<Item>()
            var reader: android.util.JsonReader? = null
            try {
                reader = android.util.JsonReader(InputStreamReader(file.inputStream(), "UTF-8"))
                reader.beginArray()
                while (reader.hasNext()) {
                    val item = Item()
                    reader.beginObject()
                    while (reader.hasNext()) {
                        when (reader.nextName()) {
                            "id" -> item.id = reader.nextString()
                            "time" -> item.time = reader.nextString()
                            "prompt" -> item.prompt = reader.nextString()
                            "enabled" -> item.enabled = reader.nextBoolean()
                            else -> reader.skipValue()
                        }
                    }
                    reader.endObject()
                    out.add(item)
                }
                reader.endArray()
            } catch (t: Throwable) {
                Log.e(TAG, "read failed", t)
            } finally {
                try { reader?.close() } catch (_: Throwable) {}
            }
            return out
        }
    }

    private class Item {
        var id: String? = null
        var time: String? = null
        var prompt: String? = null
        var enabled: Boolean = true
    }
}