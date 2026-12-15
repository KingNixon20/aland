package com.aland.app;

import android.content.Context;
import android.util.Log;

import com.chaquo.python.PyObject;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import java.io.File;

/**
 * Starts ALand inside the app process via Chaquopy (bundled CPython).
 * No Termux / system {@code python3} binary is required.
 */
public final class BundledPython {
    private static final String TAG = "ALandPython";
    private static boolean started;

    public interface LogSink {
        void log(String level, String line);
    }

    private BundledPython() {
    }

    public static synchronized boolean isAvailable() {
        try {
            Class.forName("com.chaquo.python.Python");
            return true;
        } catch (Throwable error) {
            Log.w(TAG, "Chaquopy not packaged", error);
            return false;
        }
    }

    public static synchronized boolean start(Context context, File root, String host, int port, File data, LogSink sink) {
        if (!isAvailable()) {
            return false;
        }
        try {
            if (!Python.isStarted()) {
                Python.start(new AndroidPlatform(context));
            }
            Python python = Python.getInstance();
            PyObject entry = python.getModule("android_entry");
            if (sink != null) {
                entry.callAttr("bind_log", sink);
            }
            PyObject ok = entry.callAttr(
                    "start",
                    root.getAbsolutePath(),
                    host,
                    port,
                    data == null ? "" : data.getAbsolutePath()
            );
            started = ok.toBoolean();
            return started;
        } catch (Throwable error) {
            Log.e(TAG, "bundled python failed", error);
            if (sink != null) {
                sink.log("err", "bundled python failed: " + error.getMessage());
            }
            started = false;
            return false;
        }
    }

    public static synchronized void stop() {
        if (!started || !isAvailable()) {
            started = false;
            return;
        }
        try {
            Python python = Python.getInstance();
            python.getModule("android_entry").callAttr("stop");
        } catch (Throwable error) {
            Log.e(TAG, "stop failed", error);
        } finally {
            started = false;
        }
    }

    public static synchronized boolean isRunning() {
        if (!started || !isAvailable()) {
            return false;
        }
        try {
            return Python.getInstance().getModule("android_entry").callAttr("is_running").toBoolean();
        } catch (Throwable error) {
            return false;
        }
    }
}
