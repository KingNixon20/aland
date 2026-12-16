package com.aland.app;

import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

/**
 * Session auth against {@code /api/auth/*}. Keeps the {@code aland_session}
 * cookie in prefs so the control app stays signed in across launches.
 */
public final class AuthApi {
    public static final String PREFS = "aland_android";
    private static final String KEY_SESSION = "session_token";
    private static final String KEY_USER_JSON = "session_user";

    private AuthApi() {
    }

    // ---- session store -------------------------------------------------

    public static String sessionToken(SharedPreferences prefs) {
        return prefs.getString(KEY_SESSION, "");
    }

    public static JSONObject currentUser(SharedPreferences prefs) {
        String raw = prefs.getString(KEY_USER_JSON, "");
        if (raw.isEmpty()) {
            return null;
        }
        try {
            return new JSONObject(raw);
        } catch (Exception error) {
            return null;
        }
    }

    public static boolean isSignedIn(SharedPreferences prefs) {
        return !sessionToken(prefs).isEmpty();
    }

    private static void saveSession(SharedPreferences prefs, String token, JSONObject user) {
        prefs.edit()
                .putString(KEY_SESSION, token == null ? "" : token)
                .putString(KEY_USER_JSON, user == null ? "" : user.toString())
                .apply();
    }

    public static void clearSession(SharedPreferences prefs) {
        saveSession(prefs, "", null);
    }

    // ---- API -----------------------------------------------------------

    public static JSONObject login(SharedPreferences prefs, String host, int port,
                                   String identifier, String password, boolean remember) {
        try {
            JSONObject body = new JSONObject()
                    .put("identifier", identifier)
                    .put("password", password)
                    .put("remember", remember);
            JSONObject result = request(host, port, "/api/auth/login", "POST", body, sessionToken(prefs));
            if (result.optBoolean("okHttp", false)) {
                saveSession(prefs, extractToken(result), result.optJSONObject("user"));
            }
            return result;
        } catch (Exception error) {
            return failure(error);
        }
    }

    public static JSONObject signup(SharedPreferences prefs, String host, int port,
                                    String username, String displayName, String email,
                                    String password, boolean remember) {
        try {
            JSONObject body = new JSONObject()
                    .put("username", username)
                    .put("displayName", displayName)
                    .put("email", email)
                    .put("password", password)
                    .put("remember", remember);
            JSONObject result = request(host, port, "/api/auth/signup", "POST", body, sessionToken(prefs));
            if (result.optBoolean("okHttp", false)) {
                saveSession(prefs, extractToken(result), result.optJSONObject("user"));
            }
            return result;
        } catch (Exception error) {
            return failure(error);
        }
    }

    public static JSONObject logout(SharedPreferences prefs, String host, int port) {
        String token = sessionToken(prefs);
        JSONObject result = request(host, port, "/api/auth/logout", "POST", new JSONObject(), token);
        clearSession(prefs);
        return result;
    }

    public static JSONObject me(SharedPreferences prefs, String host, int port) {
        JSONObject result = request(host, port, "/api/auth/me", "GET", null, sessionToken(prefs));
        if (result.optBoolean("okHttp", false)) {
            JSONObject user = result.optJSONObject("user");
            saveSession(prefs, sessionToken(prefs), user);
        } else if (result.optInt("httpCode", 0) == 401) {
            clearSession(prefs);
        }
        return result;
    }

    // ---- HTTP ----------------------------------------------------------

    private static JSONObject request(String host, int port, String path, String method,
                                      JSONObject body, String token) {
        HttpURLConnection connection = null;
        try {
            URL url = new URL("http://" + host + ":" + port + path);
            connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(2000);
            connection.setReadTimeout(8000);
            connection.setRequestMethod(method);
            connection.setRequestProperty("Accept", "application/json");
            if (token != null && !token.isEmpty()) {
                connection.setRequestProperty("Cookie", "aland_session=" + token);
            }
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
            parsed.put("httpCode", code);
            parsed.put("okHttp", code >= 200 && code < 300);
            String cookieToken = firstSessionCookie(connection.getHeaderFields());
            if (cookieToken != null) {
                parsed.put("sessionToken", cookieToken);
            }
            return parsed;
        } catch (Exception error) {
            return failure(error);
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private static String extractToken(JSONObject result) {
        String fromCookie = result.optString("sessionToken", "");
        if (!fromCookie.isEmpty()) {
            return fromCookie;
        }
        return sessionTokenFromPrefsFallback(result);
    }

    private static String sessionTokenFromPrefsFallback(JSONObject result) {
        // Older builds may echo the token in the body; keep a soft fallback.
        return result.optString("token", "");
    }

    /** Parses {@code Set-Cookie: aland_session=…} from the response headers. */
    private static String firstSessionCookie(Map<String, List<String>> headers) {
        if (headers == null) {
            return null;
        }
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            if (entry.getKey() == null || !entry.getKey().equalsIgnoreCase("Set-Cookie")) {
                continue;
            }
            for (String value : entry.getValue()) {
                if (value == null) {
                    continue;
                }
                for (String part : value.split(";")) {
                    String trimmed = part.trim();
                    if (trimmed.startsWith("aland_session=")) {
                        String token = trimmed.substring("aland_session=".length());
                        return token.isEmpty() ? null : token;
                    }
                }
            }
        }
        return null;
    }

    private static JSONObject failure(Exception error) {
        try {
            return new JSONObject()
                    .put("okHttp", false)
                    .put("httpCode", 0)
                    .put("error", error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage());
        } catch (Exception ignored) {
            return new JSONObject();
        }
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
