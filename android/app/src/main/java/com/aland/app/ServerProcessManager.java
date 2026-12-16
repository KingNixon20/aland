package com.aland.app;

import android.content.Context;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Spawns and supervises the Python ALand server process, capturing stdout/stderr
 * into a capped {@link LogBuffer} and applying restart back-off on crashes.
 */
public final class ServerProcessManager {
    public static final String TAG = "ALandServer";
    public static final String STATE_STOPPED = "Stopped";
    public static final String STATE_STARTING = "Starting";
    public static final String STATE_RUNNING = "Running";
    public static final String STATE_STOPPING = "Stopping";

    public interface Listener {
        void onStateChanged(String state, String detail);

        void onLogLine(String line);

        void onProcessExited(int exitCode, boolean expected);
    }

    private static final String[] PYTHON_CANDIDATES = {
            "/data/data/com.termux/files/usr/bin/python3",
            "/data/data/com.termux/files/usr/bin/python",
            "/usr/bin/python3",
            "/usr/bin/python",
            "python3",
            "python",
    };

    private static final String[] ROOT_CANDIDATES = {
            "/data/data/com.termux/files/home/ALands-code",
            "/data/data/com.termux/files/home/aland",
    };

    private final Object lock = new Object();
    private final LogBuffer logBuffer;
    private final AtomicReference<String> state = new AtomicReference<>(STATE_STOPPED);
    private final AtomicBoolean stopRequested = new AtomicBoolean(false);
    private final List<Listener> listeners = new ArrayList<>();

    private Process process;
    private Thread stdoutThread;
    private Thread stderrThread;
    private Thread supervisorThread;
    private Context appContext;
    private boolean bundledMode;
    private String pythonPath = "";
    private String rootPath = "";
    private int port = 8080;
    private String host = "127.0.0.1";
    private String dataPath = "";
    private int restartAttempts;
    private String lastDetail = "";

    public ServerProcessManager(LogBuffer logBuffer) {
        this.logBuffer = logBuffer;
    }

    public void attachContext(Context context) {
        this.appContext = context == null ? null : context.getApplicationContext();
    }

    public void addListener(Listener listener) {
        synchronized (listeners) {
            if (listener != null && !listeners.contains(listener)) {
                listeners.add(listener);
            }
        }
    }

    public void removeListener(Listener listener) {
        synchronized (listeners) {
            listeners.remove(listener);
        }
    }

    public String getState() {
        return state.get();
    }

    public String getLastDetail() {
        synchronized (lock) {
            return lastDetail;
        }
    }

    public int getPort() {
        return port;
    }

    public String getHost() {
        return host;
    }

    public int getPid() {
        Process current;
        synchronized (lock) {
            current = process;
        }
        return pidOf(current);
    }

    private static int pidOf(Process process) {
        if (process == null) {
            return 0;
        }
        try {
            Object value = Process.class.getMethod("pid").invoke(process);
            if (value instanceof Integer) {
                return (Integer) value;
            }
            if (value instanceof Long) {
                return (int) (long) value;
            }
        } catch (Exception ignored) {
        }
        return 0;
    }

    public void configure(String host, int port, String pythonPath, String rootPath, String dataPath) {
        synchronized (lock) {
            if (host != null && !host.isEmpty()) {
                this.host = host;
            }
            if (port > 0) {
                this.port = port;
            }
            if (pythonPath != null && !pythonPath.isEmpty()) {
                this.pythonPath = pythonPath;
            }
            if (rootPath != null && !rootPath.isEmpty()) {
                this.rootPath = rootPath;
            }
            if (dataPath != null) {
                this.dataPath = dataPath;
            }
        }
    }

    public boolean isAlive() {
        synchronized (lock) {
            if (bundledMode) {
                return BundledPython.isRunning();
            }
            return process != null && process.isAlive();
        }
    }

    public void start() {
        synchronized (lock) {
            if ((bundledMode && BundledPython.isRunning())
                    || (process != null && process.isAlive())) {
                setState(STATE_RUNNING, "already running");
                return;
            }
            bundledMode = false;
            stopRequested.set(false);
            restartAttempts = 0;
            setState(STATE_STARTING, "launching server");
            boolean ok = launchLocked();
            if (!ok) {
                setState(STATE_STOPPED, lastDetail);
            }
        }
    }

    public void stop() {
        stopRequested.set(true);
        boolean wasBundled;
        Process current;
        Thread supervisor;
        synchronized (lock) {
            wasBundled = bundledMode;
            current = process;
            supervisor = supervisorThread;
            if (wasBundled) {
                bundledMode = false;
                setState(STATE_STOPPING, "stopping in-process python");
            } else if (current == null || !current.isAlive()) {
                process = null;
                setState(STATE_STOPPED, "stopped");
                return;
            } else {
                setState(STATE_STOPPING, "terminating child processes");
                current.destroy();
            }
        }
        if (wasBundled) {
            BundledPython.stop();
            setState(STATE_STOPPED, "server stopped");
            return;
        }
        try {
            if (current != null && !current.waitFor(4, TimeUnit.SECONDS)) {
                current.destroyForcibly();
                current.waitFor(2, TimeUnit.SECONDS);
            }
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            if (current != null) {
                current.destroyForcibly();
            }
        }
        synchronized (lock) {
            process = null;
        }
        if (supervisor != null && supervisor != Thread.currentThread()) {
            try {
                supervisor.join(1500);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
            }
        }
        setState(STATE_STOPPED, "server stopped");
    }

    /** Prefer the APK-bundled CPython (Chaquopy). Falls back to an external interpreter. */
    private boolean launchBundledLocked() {
        if (appContext == null || !BundledPython.isAvailable()) {
            return false;
        }
        File custom = resolveCustomCodeRootLocked();
        File data = resolveDataDirLocked(custom);
        if (custom != null && startBundledAtLocked(custom, data)) {
            return true;
        }
        File bundled = BundledRuntime.ensure(appContext);
        if (custom != null && bundled.equals(custom)) {
            return false;
        }
        appendLog("[service] custom code path failed — trying bundled ALand code");
        return startBundledAtLocked(bundled, data);
    }

    private boolean startBundledAtLocked(File root, File data) {
        File serverPy = new File(root, "server.py");
        if (!serverPy.isFile() || !serverPy.canRead()) {
            appendLog("[service] server code missing or unreadable at " + root);
            return false;
        }
        appendLog("[service] starting bundled Python runtime (code: " + root + ")");
        boolean ok = BundledPython.start(appContext, root, host, port, data, new BundledPython.LogSink() {
            @Override
            public void log(String level, String line) {
                appendLog(line);
            }
        });
        if (!ok) {
            lastDetail = "bundled python failed to start";
            appendLog("[service] " + lastDetail);
            bundledMode = false;
            return false;
        }
        bundledMode = true;
        process = null;
        lastDetail = "bundled python → http://" + host + ":" + port;
        appendLog("[service] " + lastDetail);
        setState(STATE_STARTING, lastDetail);
        setState(STATE_RUNNING, lastDetail);
        restartAttempts = 0;
        return true;
    }

    /**
     * Data directory priority: explicit setting, then {@code <root>/data} when a
     * custom code path is set (survives app reinstall), then app-private
     * {@code filesDir/aland-data}.
     */
    private File resolveDataDirLocked(File customRoot) {
        if (dataPath != null && !dataPath.trim().isEmpty()) {
            return new File(dataPath.trim());
        }
        if (customRoot != null) {
            return new File(customRoot, "data");
        }
        return BundledRuntime.dataDir(appContext);
    }

    /** User-supplied server code path, or null when unset/unusable. */
    private File resolveCustomCodeRootLocked() {
        if (rootPath == null || rootPath.trim().isEmpty()) {
            return null;
        }
        File custom = new File(rootPath.trim());
        if (!hasServerPy(custom)) {
            // SAF / hand-edited prefs sometimes store "Alands/ ALands-code"
            // (stray space). Retry with collapsed path segments.
            File collapsed = collapsePathSpaces(custom);
            if (collapsed != null && hasServerPy(collapsed)) {
                appendLog("[service] code path had extra spaces — using " + collapsed);
                custom = collapsed;
            } else {
                appendLog("[service] ignoring invalid code path " + rootPath + " — using bundled code");
                return null;
            }
        }
        return custom;
    }

    private static boolean hasServerPy(File dir) {
        File serverPy = new File(dir, "server.py");
        return dir.isDirectory() && serverPy.isFile() && serverPy.canRead();
    }

    /** Trims accidental spaces around `/` (e.g. "Alands/ ALands-code"). Keeps spaces inside a name. */
    private static File collapsePathSpaces(File file) {
        String raw = file.getAbsolutePath();
        String[] parts = raw.split("/", -1);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < parts.length; i++) {
            if (i > 0) {
                sb.append('/');
            }
            sb.append(parts[i].trim());
        }
        File out = new File(sb.toString());
        return out.equals(file) ? null : out;
    }

    private boolean launchLocked() {
        if (launchBundledLocked()) {
            return true;
        }
        String python = resolvePythonLocked();
        String root = resolveRootLocked();
        File custom = resolveCustomCodeRootLocked();
        File serverPy = new File(root, "server.py");
        if (python.isEmpty()) {
            lastDetail = "bundled Python unavailable and no system python3 found";
            appendLog("[service] " + lastDetail);
            return false;
        }
        if (!serverPy.isFile()) {
            lastDetail = "server.py not found under " + root;
            appendLog("[service] " + lastDetail);
            return false;
        }
        List<String> command = new ArrayList<>();
        command.add(python);
        command.add(serverPy.getAbsolutePath());
        command.add("--host");
        command.add(host);
        command.add("--port");
        command.add(String.valueOf(port));
        command.add("--data");
        File data = resolveDataDirLocked(custom != null ? custom : new File(root));
        command.add(data.getAbsolutePath());

        try {
            ProcessBuilder builder = new ProcessBuilder(command);
            builder.directory(new File(root));
            builder.redirectErrorStream(false);
            Map<String, String> env = builder.environment();
            env.put("PYTHONUNBUFFERED", "1");
            env.put("PYTHONIOENCODING", "utf-8");
            if (!env.containsKey("HOME")) {
                env.put("HOME", root);
            }
            process = builder.start();
            lastDetail = "pid " + pidOf(process) + " → http://" + host + ":" + port;
            appendLog("[service] started " + String.join(" ", command));
            appendLog("[service] " + lastDetail);
            setState(STATE_STARTING, lastDetail);
            startPumpersLocked(process);
            startSupervisorLocked(process);
            setState(STATE_RUNNING, lastDetail);
            restartAttempts = 0;
            return true;
        } catch (Exception error) {
            lastDetail = "failed to start: " + error.getMessage();
            appendLog("[service] " + lastDetail);
            process = null;
            return false;
        }
    }

    private void startPumpersLocked(Process target) {
        stdoutThread = new Thread(() -> pump(target.getInputStream(), "out"), "aland-stdout");
        stderrThread = new Thread(() -> pump(target.getErrorStream(), "err"), "aland-stderr");
        stdoutThread.setDaemon(true);
        stderrThread.setDaemon(true);
        stdoutThread.start();
        stderrThread.start();
    }

    private void startSupervisorLocked(Process target) {
        supervisorThread = new Thread(() -> {
            int exitCode;
            try {
                exitCode = target.waitFor();
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                exitCode = -1;
            }
            boolean expected = stopRequested.get();
            appendLog("[service] process exited code=" + exitCode + (expected ? " (expected)" : " (unexpected)"));
            synchronized (lock) {
                if (process == target) {
                    process = null;
                }
            }
            notifyExit(exitCode, expected);
            if (expected) {
                setState(STATE_STOPPED, "stopped");
                return;
            }
            maybeRestart(exitCode);
        }, "aland-supervisor");
        supervisorThread.setDaemon(true);
        supervisorThread.start();
    }

    private void maybeRestart(int exitCode) {
        int attempt;
        synchronized (lock) {
            if (stopRequested.get()) {
                setState(STATE_STOPPED, "stopped after exit " + exitCode);
                return;
            }
            restartAttempts++;
            attempt = restartAttempts;
            if (attempt > 5) {
                lastDetail = "gave up after " + attempt + " crashes (last exit " + exitCode + ")";
                appendLog("[service] " + lastDetail);
                setState(STATE_STOPPED, lastDetail);
                return;
            }
        }
        long delayMs = Math.min(30_000L, 1000L * (1L << Math.min(attempt - 1, 5)));
        appendLog("[service] restarting in " + (delayMs / 1000.0) + "s (attempt " + attempt + ", exit " + exitCode + ")");
        setState(STATE_STARTING, "restart back-off " + (delayMs / 1000.0) + "s");
        try {
            Thread.sleep(delayMs);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            return;
        }
        synchronized (lock) {
            if (stopRequested.get()) {
                setState(STATE_STOPPED, "stopped");
                return;
            }
            if (launchLocked()) {
                return;
            }
            setState(STATE_STOPPED, lastDetail);
        }
    }

    private void pump(InputStream stream, String tag) {
        if (stream == null) {
            return;
        }
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                appendLog(line);
            }
        } catch (Exception error) {
            if (!stopRequested.get()) {
                Log.w(TAG, "log pump (" + tag + ") stopped: " + error);
            }
        }
    }

    private void appendLog(String line) {
        logBuffer.append(line);
        List<Listener> copy;
        synchronized (listeners) {
            copy = new ArrayList<>(listeners);
        }
        for (Listener listener : copy) {
            try {
                listener.onLogLine(line);
            } catch (Exception ignored) {
            }
        }
    }

    private void setState(String next, String detail) {
        state.set(next);
        synchronized (lock) {
            lastDetail = detail == null ? "" : detail;
        }
        List<Listener> copy;
        synchronized (listeners) {
            copy = new ArrayList<>(listeners);
        }
        for (Listener listener : copy) {
            try {
                listener.onStateChanged(next, detail);
            } catch (Exception ignored) {
            }
        }
    }

    private void notifyExit(int exitCode, boolean expected) {
        List<Listener> copy;
        synchronized (listeners) {
            copy = new ArrayList<>(listeners);
        }
        for (Listener listener : copy) {
            try {
                listener.onProcessExited(exitCode, expected);
            } catch (Exception ignored) {
            }
        }
    }

    private String resolvePythonLocked() {
        if (!pythonPath.isEmpty()) {
            return pythonPath;
        }
        String env = System.getenv("ALAND_PYTHON");
        if (env != null && !env.isEmpty() && new File(env).canExecute()) {
            pythonPath = env;
            return pythonPath;
        }
        for (String candidate : PYTHON_CANDIDATES) {
            File file = new File(candidate);
            if (file.canExecute()) {
                pythonPath = candidate;
                return pythonPath;
            }
        }
        return "";
    }

    private String resolveRootLocked() {
        if (!rootPath.isEmpty()) {
            return rootPath;
        }
        String env = System.getenv("ALAND_ROOT");
        if (env != null && !env.isEmpty() && new File(env, "server.py").isFile()) {
            rootPath = env;
            return rootPath;
        }
        for (String candidate : ROOT_CANDIDATES) {
            if (new File(candidate, "server.py").isFile()) {
                rootPath = candidate;
                return rootPath;
            }
        }
        rootPath = "/data/data/com.termux/files/home/ALands-code";
        return rootPath;
    }
}
