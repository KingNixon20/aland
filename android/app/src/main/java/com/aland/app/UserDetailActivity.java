package com.aland.app;

import android.content.SharedPreferences;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.google.android.material.appbar.MaterialToolbar;
import com.google.android.material.button.MaterialButton;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * One registered account: identity, password hash summary, companion agent,
 * residents, home chat, agent logs, and admin controls (reset / delete).
 */
public class UserDetailActivity extends AppCompatActivity {
    private static final String PREFS = "aland_android";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final LineAdapter chatAdapter = new LineAdapter();
    private final LineAdapter logAdapter = new LineAdapter();
    private final ResidentAdapter residentAdapter = new ResidentAdapter();

    private String userId = "";
    private String host = "127.0.0.1";
    private int port = 8080;

    private TextView accountView;
    private TextView passwordView;
    private TextView agentView;
    private TextView residentsEmpty;
    private TextView chatEmpty;
    private TextView logEmpty;
    private MaterialButton chatButton;
    private MaterialButton logsButton;
    private MaterialButton refreshButton;
    private MaterialButton resetButton;
    private MaterialButton deleteButton;
    private String selectedAgentId = "companion";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        setContentView(R.layout.activity_user_detail);
        applyWindowInsets(findViewById(R.id.root));

        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        host = prefs.getString("host", "127.0.0.1");
        port = prefs.getInt("port", 8080);
        userId = getIntent() == null ? "" : getIntent().getStringExtra(UsersActivity.EXTRA_USER_ID);
        if (userId == null || userId.isEmpty()) {
            finish();
            return;
        }

        MaterialToolbar toolbar = findViewById(R.id.toolbar);
        toolbar.setNavigationOnClickListener(view -> finish());

        accountView = findViewById(R.id.accountView);
        passwordView = findViewById(R.id.passwordView);
        agentView = findViewById(R.id.agentView);
        residentsEmpty = findViewById(R.id.residentsEmpty);
        chatEmpty = findViewById(R.id.chatEmpty);
        logEmpty = findViewById(R.id.logEmpty);
        chatButton = findViewById(R.id.chatButton);
        logsButton = findViewById(R.id.logsButton);
        refreshButton = findViewById(R.id.refreshButton);
        resetButton = findViewById(R.id.resetButton);
        deleteButton = findViewById(R.id.deleteButton);

        RecyclerView residents = findViewById(R.id.residentList);
        residents.setLayoutManager(new LinearLayoutManager(this));
        residents.setNestedScrollingEnabled(false);
        residents.setAdapter(residentAdapter);

        RecyclerView chat = findViewById(R.id.chatList);
        chat.setLayoutManager(new LinearLayoutManager(this));
        chat.setNestedScrollingEnabled(false);
        chat.setAdapter(chatAdapter);

        RecyclerView logs = findViewById(R.id.logList);
        logs.setLayoutManager(new LinearLayoutManager(this));
        logs.setNestedScrollingEnabled(false);
        logs.setAdapter(logAdapter);

        refreshButton.setOnClickListener(view -> refreshAll());
        chatButton.setOnClickListener(view -> loadChat());
        logsButton.setOnClickListener(view -> loadLogs(selectedAgentId));
        resetButton.setOnClickListener(view -> confirmReset());
        deleteButton.setOnClickListener(view -> confirmDelete());

        refreshAll();
    }

    @Override
    protected void onDestroy() {
        io.shutdownNow();
        super.onDestroy();
    }

    private void refreshAll() {
        setBusy(true);
        io.execute(() -> {
            JSONObject detail = AdminApi.getUser(host, port, userId);
            JSONObject chat = AdminApi.getChat(host, port, userId);
            JSONObject logs = AdminApi.getLogs(host, port, userId, selectedAgentId);
            handler.post(() -> {
                setBusy(false);
                renderDetail(detail);
                renderChat(chat);
                renderLogs(logs);
            });
        });
    }

    private void loadChat() {
        setBusy(true);
        io.execute(() -> {
            JSONObject chat = AdminApi.getChat(host, port, userId);
            handler.post(() -> {
                setBusy(false);
                renderChat(chat);
            });
        });
    }

    private void loadLogs(String agentId) {
        selectedAgentId = agentId == null || agentId.isEmpty() ? "companion" : agentId;
        setBusy(true);
        io.execute(() -> {
            JSONObject logs = AdminApi.getLogs(host, port, userId, selectedAgentId);
            handler.post(() -> {
                setBusy(false);
                renderLogs(logs);
            });
        });
    }

    private void setBusy(boolean busy) {
        refreshButton.setEnabled(!busy);
        chatButton.setEnabled(!busy);
        logsButton.setEnabled(!busy);
        resetButton.setEnabled(!busy);
        deleteButton.setEnabled(!busy);
    }

    private void renderDetail(JSONObject detail) {
        if (detail == null || !detail.optBoolean("okHttp", false)) {
            accountView.setText(getString(R.string.users_error, AdminApi.optString(detail, "error")));
            return;
        }
        JSONObject user = detail.optJSONObject("user");
        if (user == null) {
            user = new JSONObject();
        }
        String username = AdminApi.optString(user, "username");
        String displayName = AdminApi.optString(user, "displayName");
        String email = AdminApi.optString(user, "email");
        String created = AdminApi.optString(user, "createdAt");
        String lastLogin = AdminApi.optString(user, "lastLoginAt");
        setTitle(username.isEmpty() ? getString(R.string.admin_user) : username);

        accountView.setText(getString(
                R.string.admin_account_block,
                displayName.isEmpty() ? "—" : displayName,
                username.isEmpty() ? "—" : username,
                email.isEmpty() ? "—" : email,
                created.isEmpty() ? "—" : created,
                lastLogin.isEmpty() ? "—" : lastLogin
        ));

        JSONObject password = user.optJSONObject("password");
        if (password == null) {
            password = new JSONObject();
        }
        boolean set = password.optBoolean("set", false);
        passwordView.setText(set
                ? getString(R.string.admin_password_hash,
                AdminApi.optString(password, "algorithm"),
                AdminApi.optString(password, "preview"))
                : getString(R.string.admin_password_unset));

        JSONObject agent = detail.optJSONObject("agent");
        if (agent == null) {
            agent = new JSONObject();
        }
        agentView.setText(getString(
                R.string.admin_agent_block,
                AdminApi.optString(agent, "name"),
                AdminApi.optString(agent, "statusLabel"),
                agent.optInt("level", 0),
                agent.optInt("xp", 0),
                AdminApi.optString(agent, "lastActiveAt"),
                AdminApi.optString(agent, "heartbeatState")
        ));

        JSONArray residents = AdminApi.optArray(detail, "residents");
        List<String> names = new ArrayList<>();
        final List<String> ids = new ArrayList<>();
        for (int i = 0; i < residents.length(); i++) {
            JSONObject resident = residents.optJSONObject(i);
            if (resident == null) {
                continue;
            }
            ids.add(AdminApi.optString(resident, "agentId"));
            names.add(String.format(Locale.US, "%s · %s",
                    AdminApi.optString(resident, "name"),
                    AdminApi.optString(resident, "statusLabel")));
        }
        residentAdapter.submit(ids, names, agentId -> loadLogs(agentId));
        residentsEmpty.setVisibility(names.isEmpty() ? View.VISIBLE : View.GONE);
    }

    private void renderChat(JSONObject chat) {
        List<String> lines = new ArrayList<>();
        JSONArray messages = AdminApi.optArray(chat, "messages");
        for (int i = 0; i < messages.length(); i++) {
            JSONObject message = messages.optJSONObject(i);
            if (message == null) {
                continue;
            }
            String role = AdminApi.optString(message, "role");
            String text = AdminApi.optString(message, "text");
            if (text.isEmpty()) {
                continue;
            }
            String at = AdminApi.optString(message, "createdAt");
            lines.add(String.format(Locale.US, "%s  %s: %s",
                    at.isEmpty() ? "" : at,
                    role.isEmpty() ? "?" : role,
                    text));
        }
        chatAdapter.submit(lines);
        chatEmpty.setVisibility(lines.isEmpty() ? View.VISIBLE : View.GONE);
        if (!chat.optBoolean("okHttp", false)) {
            chatEmpty.setText(getString(R.string.users_error, AdminApi.optString(chat, "error")));
            chatEmpty.setVisibility(View.VISIBLE);
        }
    }

    private void renderLogs(JSONObject logs) {
        List<String> lines = new ArrayList<>();
        JSONArray entries = AdminApi.optArray(logs, "entries");
        for (int i = 0; i < entries.length(); i++) {
            JSONObject entry = entries.optJSONObject(i);
            if (entry == null) {
                continue;
            }
            String kind = AdminApi.optString(entry, "kind");
            String text = AdminApi.optString(entry, "text");
            if (text.isEmpty()) {
                continue;
            }
            String at = AdminApi.optString(entry, "at");
            lines.add(String.format(Locale.US, "%s  [%s] %s",
                    at.isEmpty() ? "" : at,
                    kind.isEmpty() ? "log" : kind,
                    text));
        }
        logAdapter.submit(lines);
        logEmpty.setVisibility(lines.isEmpty() ? View.VISIBLE : View.GONE);
        if (!logs.optBoolean("okHttp", false)) {
            logEmpty.setText(getString(R.string.users_error, AdminApi.optString(logs, "error")));
            logEmpty.setVisibility(View.VISIBLE);
        }
    }

    private void confirmReset() {
        new AlertDialog.Builder(this)
                .setTitle(R.string.admin_reset_user)
                .setMessage(R.string.admin_reset_confirm)
                .setPositiveButton(R.string.admin_reset, (dialog, which) -> runAdmin(
                        AdminApi.resetUser(host, port, userId), R.string.admin_reset_done))
                .setNegativeButton(android.R.string.cancel, null)
                .show();
    }

    private void confirmDelete() {
        new AlertDialog.Builder(this)
                .setTitle(R.string.admin_delete_user)
                .setMessage(R.string.admin_delete_confirm)
                .setPositiveButton(R.string.admin_delete, (dialog, which) -> runAdmin(
                        AdminApi.deleteUser(host, port, userId), R.string.admin_deleted))
                .setNegativeButton(android.R.string.cancel, null)
                .show();
    }

    private void runAdmin(JSONObject result, int successMessage) {
        handler.post(() -> {
            if (result != null && result.optBoolean("okHttp", false)) {
                Toast.makeText(this, successMessage, Toast.LENGTH_SHORT).show();
                if (successMessage == R.string.admin_deleted) {
                    finish();
                    return;
                }
                refreshAll();
            } else {
                Toast.makeText(this, AdminApi.optString(result, "error"), Toast.LENGTH_LONG).show();
            }
        });
    }

    private void applyWindowInsets(View root) {
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            androidx.core.graphics.Insets insets =
                    windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
    }

    private interface AgentTap {
        void onAgent(String agentId);
    }

    private static final class LineAdapter extends RecyclerView.Adapter<LineAdapter.Row> {
        private final List<String> items = new ArrayList<>();

        void submit(List<String> next) {
            items.clear();
            items.addAll(next);
            notifyDataSetChanged();
        }

        @NonNull
        @Override
        public Row onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
            View view = LayoutInflater.from(parent.getContext()).inflate(R.layout.item_log_line, parent, false);
            return new Row(view);
        }

        @Override
        public void onBindViewHolder(@NonNull Row holder, int position) {
            holder.text.setText(items.get(position));
        }

        @Override
        public int getItemCount() {
            return items.size();
        }

        static final class Row extends RecyclerView.ViewHolder {
            final TextView text;

            Row(View itemView) {
                super(itemView);
                text = itemView.findViewById(R.id.logLine);
            }
        }
    }

    private static final class ResidentAdapter extends RecyclerView.Adapter<ResidentAdapter.Row> {
        private final List<String> ids = new ArrayList<>();
        private final List<String> names = new ArrayList<>();
        private AgentTap tap;

        void submit(List<String> nextIds, List<String> nextNames, AgentTap onTap) {
            ids.clear();
            names.clear();
            ids.addAll(nextIds);
            names.addAll(nextNames);
            tap = onTap;
            notifyDataSetChanged();
        }

        @NonNull
        @Override
        public Row onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
            View view = LayoutInflater.from(parent.getContext()).inflate(R.layout.item_user, parent, false);
            return new Row(view);
        }

        @Override
        public void onBindViewHolder(@NonNull Row holder, int position) {
            holder.name.setText(names.get(position));
            holder.meta.setText(ids.get(position));
            holder.agent.setText(R.string.admin_view_logs);
            holder.itemView.setOnClickListener(view -> {
                if (tap != null) {
                    tap.onAgent(ids.get(holder.getBindingAdapterPosition()));
                }
            });
        }

        @Override
        public int getItemCount() {
            return ids.size();
        }

        static final class Row extends RecyclerView.ViewHolder {
            final TextView name;
            final TextView meta;
            final TextView agent;

            Row(View itemView) {
                super(itemView);
                name = itemView.findViewById(R.id.userName);
                meta = itemView.findViewById(R.id.userMeta);
                agent = itemView.findViewById(R.id.userAgent);
            }
        }
    }
}
