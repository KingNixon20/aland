package com.aland.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Polls the server's loopback-only {@code /api/local/status} bridge for live
 * agent roster + optional server log tail.
 */
public final class LocalStatusClient {
    public static final class Status {
        public final boolean ok;
        public final String error;
        public final String startedAt;
        public final long uptimeMs;
        public final int pid;
        public final String dataDir;
        public final List<AgentSnapshot> agents;
        public final List<String> logLines;

        Status(
                boolean ok,
                String error,
                String startedAt,
                long uptimeMs,
                int pid,
                String dataDir,
                List<AgentSnapshot> agents,
                List<String> logLines) {
            this.ok = ok;
            this.error = error == null ? "" : error;
            this.startedAt = startedAt == null ? "" : startedAt;
            this.uptimeMs = uptimeMs;
            this.pid = pid;
            this.dataDir = dataDir == null ? "" : dataDir;
            this.agents = agents == null ? new ArrayList<>() : agents;
            this.logLines = logLines == null ? new ArrayList<>() : logLines;
        }

        static Status failure(String message) {
            return new Status(false, message, "", 0, 0, "", null, null);
        }
    }

    private LocalStatusClient() {
    }

    public static Status fetch(String host, int port, int logLines) {
        HttpURLConnection connection = null;
        try {
            URL url = new URL("http://" + host + ":" + port + "/api/local/status?logLines=" + logLines);
            connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(1500);
            connection.setReadTimeout(4000);
            connection.setRequestMethod("GET");
            connection.setRequestProperty("Accept", "application/json");
            int code = connection.getResponseCode();
            InputStream stream = code >= 400 ? connection.getErrorStream() : connection.getInputStream();
            String body = readAll(stream);
            if (code != 200) {
                return Status.failure("HTTP " + code);
            }
            return parse(body);
        } catch (Exception error) {
            return Status.failure(error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage());
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    static Status parse(String body) {
        try {
            JSONObject root = new JSONObject(body);
            JSONArray agentsRaw = root.optJSONArray("agents");
            List<AgentSnapshot> agents = new ArrayList<>();
            if (agentsRaw != null) {
                for (int i = 0; i < agentsRaw.length(); i++) {
                    JSONObject item = agentsRaw.optJSONObject(i);
                    if (item == null) {
                        continue;
                    }
                    JSONArray actions = item.optJSONArray("actions");
                    String lastAction = "";
                    if (actions != null && actions.length() > 0) {
                        JSONObject action = actions.optJSONObject(0);
                        if (action != null) {
                            lastAction = action.optString("text", "");
                        }
                    }
                    agents.add(new AgentSnapshot(
                            item.optString("id", ""),
                            item.optString("name", ""),
                            item.optString("roleLabel", item.optString("role", "")),
                            item.optString("state", ""),
                            item.optString("stateLabel", ""),
                            item.optString("lastActiveAt", item.optString("lastBeatAt", "")),
                            item.optString("nextBeatAt", ""),
                            lastAction,
                            item.optString("location", item.optString("role", "")),
                            item.optBoolean("isResident", false)
                    ));
                }
            }
            JSONArray logsRaw = root.optJSONArray("logLines");
            List<String> logs = new ArrayList<>();
            if (logsRaw != null) {
                for (int i = 0; i < logsRaw.length(); i++) {
                    logs.add(logsRaw.optString(i, ""));
                }
            }
            return new Status(
                    root.optBoolean("ok", true),
                    root.optString("agentsError", ""),
                    root.optString("startedAt", ""),
                    root.optLong("uptimeMs", 0L),
                    root.optInt("pid", 0),
                    root.optString("dataDir", ""),
                    agents,
                    logs
            );
        } catch (Exception error) {
            return Status.failure("bad status payload: " + error.getMessage());
        }
    }

    private static String readAll(InputStream stream) throws Exception {
        if (stream == null) {
            return "";
        }
        StringBuilder builder = new StringBuilder();
        BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8));
        try {
            String line;
            while ((line = reader.readLine()) != null) {
                builder.append(line).append('\n');
            }
        } finally {
            reader.close();
        }
        return builder.toString();
    }
}
