package com.aland.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Loopback admin bridge ({@code /api/admin/users}). Used by the users list and
 * account detail screens. Passwords are never returned in plaintext — only a
 * hash summary from the server.
 */
public final class AdminApi {
    private AdminApi() {
    }

    public static JSONObject request(String host, int port, String path, String method, JSONObject body) {
        HttpURLConnection connection = null;
        try {
            URL url = new URL("http://" + host + ":" + port + path);
            connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(2000);
            connection.setReadTimeout(8000);
            connection.setRequestMethod(method);
            connection.setRequestProperty("Accept", "application/json");
            if (body != null) {
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setDoOutput(true);
                byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(payload);
                }
            }
            int code = connection.getResponseCode();
            InputStream stream = code >= 400 ? connection.getErrorStream() : connection.getInputStream();
            String raw = readAll(stream);
            JSONObject parsed = raw == null || raw.isEmpty() ? new JSONObject() : new JSONObject(raw);
            return successEnvelope(parsed, code);
        } catch (Exception error) {
            return failureEnvelope(error);
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private static JSONObject successEnvelope(JSONObject parsed, int code) {
        try {
            parsed.put("httpCode", code);
            parsed.put("okHttp", code >= 200 && code < 300);
        } catch (Exception ignored) {
        }
        return parsed;
    }

    private static JSONObject failureEnvelope(Exception error) {
        try {
            return new JSONObject()
                    .put("okHttp", false)
                    .put("httpCode", 0)
                    .put("error", error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage());
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    public static JSONObject listUsers(String host, int port) {
        return request(host, port, "/api/admin/users", "GET", null);
    }

    public static JSONObject getUser(String host, int port, String userId) {
        return request(host, port, "/api/admin/users/" + encode(userId), "GET", null);
    }

    public static JSONObject getChat(String host, int port, String userId) {
        return request(host, port, "/api/admin/users/" + encode(userId) + "/chat?limit=200", "GET", null);
    }

    public static JSONObject getLogs(String host, int port, String userId, String agentId) {
        String agent = agentId == null || agentId.isEmpty() ? "companion" : agentId;
        return request(host, port, "/api/admin/users/" + encode(userId) + "/logs?agent=" + encode(agent) + "&limit=200",
                "GET", null);
    }

    public static JSONObject createUser(String host, int port, String username, String displayName,
                                        String email, String password) {
        try {
            JSONObject body = new JSONObject()
                    .put("username", username)
                    .put("displayName", displayName)
                    .put("email", email)
                    .put("password", password);
            return request(host, port, "/api/admin/users", "POST", body);
        } catch (Exception error) {
            return failureEnvelope(error);
        }
    }

    public static JSONObject deleteUser(String host, int port, String userId) {
        return request(host, port, "/api/admin/users/" + encode(userId), "DELETE", null);
    }

    public static JSONObject resetUser(String host, int port, String userId) {
        return request(host, port, "/api/admin/users/" + encode(userId) + "/reset", "POST", new JSONObject());
    }

    public static String optString(JSONObject obj, String key) {
        if (obj == null || obj.isNull(key)) {
            return "";
        }
        String value = obj.optString(key, "");
        return value == null ? "" : value;
    }

    public static JSONArray optArray(JSONObject obj, String key) {
        if (obj == null) {
            return new JSONArray();
        }
        JSONArray value = obj.optJSONArray(key);
        return value == null ? new JSONArray() : value;
    }

    private static String encode(String value) {
        return java.net.URLEncoder.encode(value == null ? "" : value, StandardCharsets.UTF_8);
    }

    private static String readAll(InputStream stream) throws Exception {
        if (stream == null) {
            return "";
        }
        BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        String line;
        while ((line = reader.readLine()) != null) {
            sb.append(line).append('\n');
        }
        return sb.toString().trim();
    }
}
