package com.aland.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import androidx.core.app.NotificationCompat;

import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Foreground service that owns the ALand server process, wake/wifi locks, and
 * the ongoing notification with Start/Stop actions.
 */
public class ServerService extends Service {
    public static final String ACTION_START = "com.aland.app.action.START";
    public static final String ACTION_STOP = "com.aland.app.action.STOP";
    public static final String EXTRA_HOST = "host";
    public static final String EXTRA_PORT = "port";
    public static final String EXTRA_PYTHON = "python";
    public static final String EXTRA_ROOT = "root";
    public static final String EXTRA_DATA = "data";

    private static final String CHANNEL_ID = "aland_server";
    private static final int NOTIFICATION_ID = 4041;
    private static final long STATUS_POLL_MS = 2500L;

    public interface StatusListener {
        void onStatus(String state, String detail, LocalStatusClient.Status status);
    }

    public static final AtomicReference<String> UI_STATE = new AtomicReference<>(ServerProcessManager.STATE_STOPPED);
    public static final AtomicReference<String> UI_DETAIL = new AtomicReference<>("");
    public static final AtomicReference<LocalStatusClient.Status> UI_STATUS = new AtomicReference<>(null);
    public static final LogBuffer LOG_BUFFER = new LogBuffer(2000);
    private static final List<StatusListener> STATUS_LISTENERS = new CopyOnWriteArrayList<>();
    private static volatile ServerProcessManager manager;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private boolean running;
    private final Runnable statusPoll = new Runnable() {
        @Override
        public void run() {
            if (!running) {
                return;
            }
            pollStatus();
            handler.postDelayed(this, STATUS_POLL_MS);
        }
    };

    public static void addStatusListener(StatusListener listener) {
        if (listener != null) {
            STATUS_LISTENERS.add(listener);
        }
    }

    public static void removeStatusListener(StatusListener listener) {
        STATUS_LISTENERS.remove(listener);
    }

    public static ServerProcessManager managerOrNull() {
        return manager;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                getString(R.string.notification_channel),
                NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription(getString(R.string.notification_channel_desc));
        channel.setShowBadge(false);
        NotificationManager notificationManager = getSystemService(NotificationManager.class);
        if (notificationManager != null) {
            notificationManager.createNotificationChannel(channel);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            handleStop();
            return START_NOT_STICKY;
        }
        String host = intent != null ? intent.getStringExtra(EXTRA_HOST) : null;
        int port = intent != null ? intent.getIntExtra(EXTRA_PORT, 8080) : 8080;
        String python = intent != null ? intent.getStringExtra(EXTRA_PYTHON) : null;
        String root = intent != null ? intent.getStringExtra(EXTRA_ROOT) : null;
        String data = intent != null ? intent.getStringExtra(EXTRA_DATA) : null;
        handleStart(host, port, python, root, data);
        return START_STICKY;
    }

    private void handleStart(String host, int port, String python, String root, String data) {
        acquireLocks();
        startAsForeground(getString(R.string.notification_starting), null);
        ServerProcessManager processManager = ensureManager();
        processManager.configure(host, port, python, root, data);
        if (!processManager.isAlive()) {
            processManager.start();
        }
        running = true;
        handler.removeCallbacks(statusPoll);
        handler.post(statusPoll);
        publishUi();
    }

    private void handleStop() {
        running = false;
        handler.removeCallbacks(statusPoll);
        ServerProcessManager processManager = manager;
        if (processManager != null) {
            processManager.stop();
        }
        releaseLocks();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
        publishUi();
    }

    private ServerProcessManager ensureManager() {
        ServerProcessManager processManager = manager;
        if (processManager == null) {
            processManager = new ServerProcessManager(LOG_BUFFER);
            processManager.attachContext(this);
            processManager.addListener(new ServerProcessManager.Listener() {
                @Override
                public void onStateChanged(String state, String detail) {
                    UI_STATE.set(state);
                    UI_DETAIL.set(detail == null ? "" : detail);
                    startAsForeground(state, detail);
                    publishUi();
                }

                @Override
                public void onLogLine(String line) {
                    publishUi();
                }

                @Override
                public void onProcessExited(int exitCode, boolean expected) {
                    publishUi();
                }
            });
            manager = processManager;
        }
        return processManager;
    }

    private void pollStatus() {
        ServerProcessManager processManager = manager;
        if (processManager == null) {
            return;
        }
        final String host = processManager.getHost();
        final int port = processManager.getPort();
        new Thread(() -> {
            LocalStatusClient.Status status = LocalStatusClient.fetch(host, port, 40);
            UI_STATUS.set(status);
            publishUi();
            startAsForeground(UI_STATE.get(), UI_DETAIL.get());
        }, "aland-status-poll").start();
    }

    private void publishUi() {
        String state = UI_STATE.get();
        String detail = UI_DETAIL.get();
        LocalStatusClient.Status status = UI_STATUS.get();
        for (StatusListener listener : STATUS_LISTENERS) {
            try {
                listener.onStatus(state, detail, status);
            } catch (Exception ignored) {
            }
        }
    }

    private void acquireLocks() {
        if (wakeLock == null) {
            PowerManager powerManager = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (powerManager != null) {
                wakeLock = powerManager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aland:server");
                wakeLock.setReferenceCounted(false);
            }
        }
        if (wakeLock != null && !wakeLock.isHeld()) {
            wakeLock.acquire();
        }
        if (wifiLock == null) {
            WifiManager wifiManager = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wifiManager != null) {
                int mode = Build.VERSION.SDK_INT >= 29
                        ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                        : WifiManager.WIFI_MODE_FULL;
                wifiLock = wifiManager.createWifiLock(mode, "aland:wifi");
                wifiLock.setReferenceCounted(false);
            }
        }
        if (wifiLock != null && !wifiLock.isHeld()) {
            wifiLock.acquire();
        }
    }

    private void releaseLocks() {
        if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }
        if (wifiLock != null && wifiLock.isHeld()) {
            wifiLock.release();
        }
    }

    private void startAsForeground(String state, String detail) {
        String title = getString(R.string.notification_title);
        String text = state + (detail == null || detail.isEmpty() ? "" : " · " + detail);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_aland)
                .setContentTitle(title)
                .setContentText(text)
                .setOnlyAlertOnce(true)
                .setOngoing(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setContentIntent(pendingActivity())
                .addAction(0, getString(R.string.action_stop), pendingService(ACTION_STOP))
                .addAction(0, getString(R.string.action_start), pendingService(ACTION_START));
        Notification notification = builder.build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MANIFEST);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private PendingIntent pendingActivity() {
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(this, 0, intent, flags);
    }

    private PendingIntent pendingService(String action) {
        Intent intent = new Intent(this, ServerService.class);
        intent.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, action.hashCode(), intent, flags);
    }

    @Override
    public void onDestroy() {
        running = false;
        handler.removeCallbacks(statusPoll);
        ServerProcessManager processManager = manager;
        if (processManager != null && processManager.isAlive()) {
            processManager.stop();
        }
        releaseLocks();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    public static void startService(Context context, String host, int port, String python, String root, String data) {
        Intent intent = new Intent(context, ServerService.class);
        intent.setAction(ACTION_START);
        intent.putExtra(EXTRA_HOST, host);
        intent.putExtra(EXTRA_PORT, port);
        intent.putExtra(EXTRA_PYTHON, python);
        intent.putExtra(EXTRA_ROOT, root);
        intent.putExtra(EXTRA_DATA, data);
        if (Build.VERSION.SDK_INT >= 26) {
            context.startForegroundService(intent);
        } else {
            context.startService(intent);
        }
    }

    public static void stopService(Context context) {
        Intent intent = new Intent(context, ServerService.class);
        intent.setAction(ACTION_STOP);
        context.startService(intent);
    }
}
