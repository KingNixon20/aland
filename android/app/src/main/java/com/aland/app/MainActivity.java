package com.aland.app;

import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.MenuItem;
import android.view.View;
import android.widget.Button;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.google.android.material.appbar.MaterialToolbar;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Control surface: Start/Stop, open web app, live logs, and agents.
 */
public class MainActivity extends AppCompatActivity {
    private static final String PREFS = "aland_android";
    private static final String KEY_HOST = "host";
    private static final String KEY_PORT = "port";
    private static final String KEY_ROOT = "root";

    private Button toggleButton;
    private Button batteryButton;
    private Button logPauseButton;
    private Button openWebButton;
    private TextView stateText;
    private TextView portText;
    private TextView batteryText;
    private TextView agentsEmpty;
    private View batteryBanner;
    private RecyclerView logList;
    private RecyclerView agentList;

    private final LogAdapter logAdapter = new LogAdapter();
    private final AgentAdapter agentAdapter = new AgentAdapter();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean logPaused;
    private boolean scrollToBottom = true;

    private final ServerService.StatusListener statusListener = (state, detail, status) -> handler.post(() -> {
        renderState(state, detail);
        renderStatus(status);
        if (!logPaused) {
            refreshLogs();
        }
    });

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        setContentView(R.layout.activity_main);
        applyWindowInsets(findViewById(R.id.root));

        MaterialToolbar toolbar = findViewById(R.id.toolbar);
        toolbar.setTitle(R.string.app_name);
        toolbar.setSubtitle(R.string.app_tagline);
        toolbar.setOnMenuItemClickListener(this::onToolbarMenu);

        toggleButton = findViewById(R.id.toggleButton);
        batteryButton = findViewById(R.id.batteryButton);
        logPauseButton = findViewById(R.id.logPauseButton);
        openWebButton = findViewById(R.id.openWebButton);
        stateText = findViewById(R.id.stateText);
        portText = findViewById(R.id.portText);
        batteryText = findViewById(R.id.batteryText);
        batteryBanner = findViewById(R.id.batteryBanner);
        agentsEmpty = findViewById(R.id.agentsEmpty);
        logList = findViewById(R.id.logList);
        agentList = findViewById(R.id.agentList);

        logList.setLayoutManager(new LinearLayoutManager(this));
        logList.setAdapter(logAdapter);
        // The agent roster grows to fit every resident — no inner scrolling.
        agentList.setLayoutManager(new LinearLayoutManager(this));
        agentList.setHasFixedSize(false);
        agentList.setNestedScrollingEnabled(false);
        agentList.setAdapter(agentAdapter);

        toggleButton.setOnClickListener(view -> toggleServer());
        openWebButton.setOnClickListener(view -> openWebApp());
        batteryButton.setOnClickListener(view -> openBatterySettings());
        logPauseButton.setOnClickListener(view -> {
            logPaused = !logPaused;
            logPauseButton.setText(logPaused ? R.string.log_resume : R.string.log_pause);
            scrollToBottom = !logPaused;
            if (!logPaused) {
                refreshLogs();
            }
        });
        logList.addOnScrollListener(new RecyclerView.OnScrollListener() {
            @Override
            public void onScrolled(RecyclerView recyclerView, int dx, int dy) {
                LinearLayoutManager lm = (LinearLayoutManager) recyclerView.getLayoutManager();
                if (lm == null) {
                    return;
                }
                int last = lm.findLastVisibleItemPosition();
                int total = lm.getItemCount();
                scrollToBottom = last >= total - 3;
            }
        });

        ServerService.addStatusListener(statusListener);
        renderState(ServerService.UI_STATE.get(), ServerService.UI_DETAIL.get());
        renderStatus(ServerService.UI_STATUS.get());
        refreshLogs();
        refreshBattery();
    }

    @Override
    protected void onResume() {
        super.onResume();
        renderState(ServerService.UI_STATE.get(), ServerService.UI_DETAIL.get());
        refreshBattery();
    }

    @Override
    protected void onDestroy() {
        ServerService.removeStatusListener(statusListener);
        super.onDestroy();
    }

    private boolean onToolbarMenu(MenuItem item) {
        if (item.getItemId() == R.id.action_settings) {
            startActivity(new Intent(this, SettingsActivity.class));
            return true;
        }
        if (item.getItemId() == R.id.action_users) {
            startActivity(new Intent(this, UsersActivity.class));
            return true;
        }
        return false;
    }

    private void applyWindowInsets(View root) {
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            androidx.core.graphics.Insets insets =
                    windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
    }

    private void openWebApp() {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String host = prefs.getString(KEY_HOST, "127.0.0.1");
        int port = prefs.getInt(KEY_PORT, 8080);
        String displayHost = "127.0.0.1".equals(host) ? "localhost" : host;
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("http://" + displayHost + ":" + port));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(intent);
        } catch (Exception error) {
            portText.setText(getString(R.string.status_error, error.getMessage()));
        }
    }

    private void toggleServer() {
        String state = ServerService.UI_STATE.get();
        if (ServerProcessManager.STATE_RUNNING.equals(state)
                || ServerProcessManager.STATE_STARTING.equals(state)) {
            ServerService.stopService(this);
            renderState(ServerProcessManager.STATE_STOPPING, "stopping");
        } else {
            SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            // Bundled Python + ALand tree unless the user set a server code path.
            ServerService.startService(
                    this,
                    prefs.getString(KEY_HOST, "127.0.0.1"),
                    prefs.getInt(KEY_PORT, 8080),
                    "",
                    prefs.getString(KEY_ROOT, ""),
                    ""
            );
            renderState(ServerProcessManager.STATE_STARTING, "starting");
        }
        handler.postDelayed(this::refreshBattery, 500);
    }

    private void renderState(String state, String detail) {
        String label = state == null ? ServerProcessManager.STATE_STOPPED : state;
        stateText.setText(getString(R.string.state_format, label));
        applyServerStateChrome(label);
        boolean active = ServerProcessManager.STATE_RUNNING.equals(label)
                || ServerProcessManager.STATE_STARTING.equals(label);
        toggleButton.setText(active ? R.string.action_stop : R.string.action_start);
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        int port = prefs.getInt(KEY_PORT, 8080);
        String host = prefs.getString(KEY_HOST, "127.0.0.1");
        String detailText = detail == null ? "" : detail;
        portText.setText(getString(R.string.port_format, host, port, detailText));
    }

    private void applyServerStateChrome(String label) {
        int bg;
        int fg;
        if (ServerProcessManager.STATE_RUNNING.equals(label)) {
            bg = R.drawable.bg_status_running;
            fg = ContextCompat.getColor(this, R.color.md_on_success_container);
        } else if (ServerProcessManager.STATE_STARTING.equals(label)
                || ServerProcessManager.STATE_STOPPING.equals(label)) {
            bg = R.drawable.bg_status_transition;
            fg = ContextCompat.getColor(this, R.color.md_on_warning_container);
        } else {
            bg = R.drawable.bg_status_stopped;
            fg = ContextCompat.getColor(this, R.color.md_on_surface);
        }
        stateText.setBackgroundResource(bg);
        stateText.setTextColor(fg);
    }

    private void renderStatus(LocalStatusClient.Status status) {
        List<AgentSnapshot> agents = status == null ? new ArrayList<>() : status.agents;
        agentAdapter.submit(agents);
        agentsEmpty.setVisibility(agents.isEmpty() ? View.VISIBLE : View.GONE);
        if (status != null && !status.ok && status.error != null && !status.error.isEmpty()) {
            if (ServerProcessManager.STATE_RUNNING.equals(ServerService.UI_STATE.get())) {
                portText.setText(getString(R.string.status_error, status.error));
            }
        }
    }

    private void refreshLogs() {
        logAdapter.submit(ServerService.LOG_BUFFER.snapshot());
        if (scrollToBottom && logAdapter.getItemCount() > 0) {
            logList.scrollToPosition(logAdapter.getItemCount() - 1);
        }
    }

    private void refreshBattery() {
        boolean ignored = isIgnoringBatteryOptimizations();
        batteryBanner.setVisibility(View.VISIBLE);
        batteryText.setText(ignored
                ? R.string.battery_exempt
                : R.string.battery_restricted);
        batteryButton.setVisibility(ignored ? View.GONE : View.VISIBLE);
        batteryBanner.setBackgroundResource(ignored
                ? R.drawable.bg_banner_ok
                : R.drawable.bg_banner_warning);
        int text = ContextCompat.getColor(this, ignored
                ? R.color.md_on_success_container
                : R.color.md_on_warning_container);
        batteryText.setTextColor(text);
        batteryButton.setTextColor(text);
    }

    private boolean isIgnoringBatteryOptimizations() {
        PowerManager powerManager = (PowerManager) getSystemService(POWER_SERVICE);
        if (powerManager == null) {
            return true;
        }
        return powerManager.isIgnoringBatteryOptimizations(getPackageName());
    }

    private void openBatterySettings() {
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Exception error) {
            Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            startActivity(intent);
        }
    }

    /** Simple adapters for logs + agents. */
    private static final class LogAdapter extends RecyclerView.Adapter<LogAdapter.Row> {
        private final List<String> items = new ArrayList<>();

        void submit(List<String> next) {
            items.clear();
            if (next != null) {
                items.addAll(next);
            }
            notifyDataSetChanged();
        }

        @Override
        public Row onCreateViewHolder(android.view.ViewGroup parent, int viewType) {
            View view = android.view.LayoutInflater.from(parent.getContext())
                    .inflate(R.layout.item_log_line, parent, false);
            return new Row(view);
        }

        @Override
        public void onBindViewHolder(Row holder, int position) {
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

    private static final class AgentAdapter extends RecyclerView.Adapter<AgentAdapter.Row> {
        private final List<AgentSnapshot> items = new ArrayList<>();

        void submit(List<AgentSnapshot> next) {
            items.clear();
            if (next != null) {
                items.addAll(next);
            }
            notifyDataSetChanged();
        }

        @Override
        public Row onCreateViewHolder(android.view.ViewGroup parent, int viewType) {
            View view = android.view.LayoutInflater.from(parent.getContext())
                    .inflate(R.layout.item_agent, parent, false);
            return new Row(view);
        }

        @Override
        public void onBindViewHolder(Row holder, int position) {
            AgentSnapshot agent = items.get(position);
            holder.name.setText(agent.name);
            holder.state.setText(agent.stateLabel);
            holder.meta.setText(String.format(Locale.US, "%s · %s", agent.role, agent.lastActiveAt));
            holder.action.setText(agent.lastAction);

            String state = agent.state == null ? "" : agent.state.toLowerCase(Locale.US);
            int bg = R.drawable.bg_status_stopped;
            int fg = R.color.md_on_surface_variant;
            if (state.contains("work") || state.contains("active") || state.contains("run")
                    || state.contains("think") || state.contains("move") || state.contains("chat")) {
                bg = R.drawable.bg_status_running;
                fg = R.color.md_on_success_container;
            } else if (state.contains("wait") || state.contains("sleep") || state.contains("idle")
                    || state.contains("start") || state.contains("transition")) {
                bg = R.drawable.bg_status_transition;
                fg = R.color.md_on_warning_container;
            } else if (state.contains("error") || state.contains("fail") || state.contains("stuck")) {
                bg = R.drawable.bg_status_error;
                fg = R.color.md_on_error_container;
            }
            holder.state.setBackgroundResource(bg);
            holder.state.setTextColor(ContextCompat.getColor(holder.state.getContext(), fg));
        }

        @Override
        public int getItemCount() {
            return items.size();
        }

        static final class Row extends RecyclerView.ViewHolder {
            final TextView name;
            final TextView state;
            final TextView meta;
            final TextView action;

            Row(View itemView) {
                super(itemView);
                name = itemView.findViewById(R.id.agentName);
                state = itemView.findViewById(R.id.agentState);
                meta = itemView.findViewById(R.id.agentMeta);
                action = itemView.findViewById(R.id.agentAction);
            }
        }
    }
}
