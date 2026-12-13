package dev.pidesktop;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.util.JsonReader;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Daily scheduled prompts. The alarm starts PiService; it does not need the UI to be open. */
public class ScheduleReceiver extends BroadcastReceiver {
    static final String ACTION_RUN = "dev.pidesktop.RUN_SCHEDULED";
    static final String ACTION_ALARM = "dev.pidesktop.SCHEDULE_ALARM";

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String prompt = intent == null ? null : intent.getStringExtra("prompt");
        if (prompt == null || prompt.trim().length() == 0) return;
        // One-shot exact alarms: arm tomorrow's occurrence before starting this run.
        try { rescheduleAll(ctx); } catch (Throwable t) { Log.e("PiSchedule", "re-arm failed", t); }
        Intent svc = new Intent(ctx, PiService.class);
        svc.setAction(ACTION_RUN);
        svc.putExtra("prompt", prompt);
        try {
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(svc);
            else ctx.startService(svc);
        } catch (Throwable t) {
            Log.e("PiSchedule", "start service failed", t);
        }
    }

    /** Re-read the JSON written by the UI and replace all alarms. */
    static void rescheduleAll(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        SharedPreferences prefs = ctx.getSharedPreferences("pi_sched", Context.MODE_PRIVATE);
        Set<String> old = prefs.getStringSet("ids", new HashSet<String>());
        for (String id : old) {
            PendingIntent pi = pending(ctx, id, null);
            if (pi != null) am.cancel(pi);
        }
        List<Item> items = read(ctx);
        Set<String> ids = new HashSet<String>();
        for (Item it : items) {
            if (it.id == null || it.time == null || it.prompt == null) continue;
            long trigger = nextTrigger(it.time);
            if (trigger <= 0) continue;
            PendingIntent pi = pending(ctx, it.id, it.prompt);
            if (pi == null) continue;
            try {
                arm(am, trigger, pi);
            } catch (Throwable t) {
                Log.e("PiSchedule", "arm failed", t);
            }
            ids.add(it.id);
        }
        prefs.edit().putStringSet("ids", ids).apply();
    }

    private static void arm(AlarmManager am, long trigger, PendingIntent pi) {
        if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pi);
        } else if (Build.VERSION.SDK_INT >= 23) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pi);
        } else {
            am.setExact(AlarmManager.RTC_WAKEUP, trigger, pi);
        }
    }

    private static PendingIntent pending(Context ctx, String id, String prompt) {
        Intent i = new Intent(ctx, ScheduleReceiver.class);
        i.setAction(ACTION_ALARM);
        i.setData(Uri.parse("pi://sched/" + id));
        i.putExtra("id", id);
        if (prompt != null) i.putExtra("prompt", prompt);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        try {
            return PendingIntent.getBroadcast(ctx, id.hashCode(), i, flags);
        } catch (Throwable t) {
            return null;
        }
    }

    private static long nextTrigger(String time) {
        try {
            String[] p = time.split(":");
            int hh = Integer.parseInt(p[0]), mm = Integer.parseInt(p[1]);
            if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return 0;
            Calendar c = Calendar.getInstance();
            c.set(Calendar.HOUR_OF_DAY, hh);
            c.set(Calendar.MINUTE, mm);
            c.set(Calendar.SECOND, 0);
            c.set(Calendar.MILLISECOND, 0);
            if (c.getTimeInMillis() <= System.currentTimeMillis()) c.add(Calendar.DAY_OF_YEAR, 1);
            return c.getTimeInMillis();
        } catch (Throwable t) {
            return 0;
        }
    }

    private static List<Item> read(Context ctx) {
        List<Item> out = new ArrayList<Item>();
        File f = new File(ctx.getFilesDir(), "schedules.json");
        if (!f.isFile()) {
            // Pre-1.1.5 location; migrated on the next save.
            f = new File(ctx.getFilesDir(), "home/pi-schedules.json");
        }
        if (!f.isFile()) return out;
        JsonReader r = null;
        try {
            r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
            r.beginArray();
            while (r.hasNext()) {
                Item it = new Item();
                r.beginObject();
                while (r.hasNext()) {
                    String n = r.nextName();
                    if ("id".equals(n)) it.id = r.nextString();
                    else if ("time".equals(n)) it.time = r.nextString();
                    else if ("prompt".equals(n)) it.prompt = r.nextString();
                    else r.skipValue();
                }
                r.endObject();
                out.add(it);
            }
            r.endArray();
        } catch (Throwable t) {
            Log.e("PiSchedule", "read failed", t);
        } finally {
            try { if (r != null) r.close(); } catch (Throwable ignored) {}
        }
        return out;
    }

    static class Item {
        String id, time, prompt;
    }
}