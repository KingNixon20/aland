package com.aland.app;

import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.LinearLayout;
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
 * Admin list of every registered account. Tap a row for chat, logs, and
 * account controls. "New account" opens a create dialog.
 */
public class UsersActivity extends AppCompatActivity {
    public static final String EXTRA_USER_ID = "userId";
    private static final String PREFS = "aland_android";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final UserAdapter adapter = new UserAdapter();
    private TextView emptyView;
    private MaterialButton newButton;
    private String host = "127.0.0.1";
    private int port = 8080;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        setContentView(R.layout.activity_users);
        applyWindowInsets(findViewById(R.id.root));

        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        host = prefs.getString("host", "127.0.0.1");
        port = prefs.getInt("port", 8080);

        MaterialToolbar toolbar = findViewById(R.id.toolbar);
        toolbar.setNavigationOnClickListener(view -> finish());

        emptyView = findViewById(R.id.usersEmpty);
        newButton = findViewById(R.id.newUserButton);
        RecyclerView list = findViewById(R.id.userList);
        list.setLayoutManager(new LinearLayoutManager(this));
        list.setAdapter(adapter);

        newButton.setOnClickListener(view -> showCreateDialog());
    }

    @Override
    protected void onResume() {
        super.onResume();
        refresh();
    }

    @Override
    protected void onDestroy() {
        io.shutdownNow();
        super.onDestroy();
    }

    private void refresh() {
        newButton.setEnabled(false);
        io.execute(() -> {
            JSONObject result = AdminApi.listUsers(host, port);
            handler.post(() -> {
                newButton.setEnabled(true);
                if (!result.optBoolean("okHttp", false)) {
                    emptyView.setVisibility(View.VISIBLE);
                    emptyView.setText(getString(R.string.users_error, AdminApi.optString(result, "error")));
                    adapter.submit(new ArrayList<>());
                    return;
                }
                JSONArray users = AdminApi.optArray(result, "users");
                List<Row> rows = new ArrayList<>();
                for (int i = 0; i < users.length(); i++) {
                    JSONObject user = users.optJSONObject(i);
                    if (user != null) {
                        rows.add(new Row(user));
                    }
                }
                adapter.submit(rows);
                emptyView.setVisibility(rows.isEmpty() ? View.VISIBLE : View.GONE);
                if (rows.isEmpty()) {
                    emptyView.setText(R.string.users_empty);
                }
            });
        });
    }

    private void showCreateDialog() {
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (20 * getResources().getDisplayMetrics().density);
        form.setPadding(pad, pad / 2, pad, 0);

        EditText username = field(form, getString(R.string.admin_username), InputType.TYPE_CLASS_TEXT);
        EditText displayName = field(form, getString(R.string.admin_display_name), InputType.TYPE_CLASS_TEXT);
        EditText email = field(form, getString(R.string.admin_email), InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        EditText password = field(form, getString(R.string.admin_password), InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);

        new AlertDialog.Builder(this)
                .setTitle(R.string.admin_create_user)
                .setView(form)
                .setPositiveButton(R.string.admin_create, (dialog, which) -> {
                    String u = username.getText() == null ? "" : username.getText().toString().trim();
                    String d = displayName.getText() == null ? "" : displayName.getText().toString().trim();
                    String e = email.getText() == null ? "" : email.getText().toString().trim();
                    String p = password.getText() == null ? "" : password.getText().toString();
                    createUser(u, d, e, p);
                })
                .setNegativeButton(android.R.string.cancel, null)
                .show();
    }

    private EditText field(LinearLayout parent, String hint, int inputType) {
        EditText edit = new EditText(this);
        edit.setHint(hint);
        edit.setInputType(inputType);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = (int) (8 * getResources().getDisplayMetrics().density);
        parent.addView(edit, lp);
        return edit;
    }

    private void createUser(String username, String displayName, String email, String password) {
        if (username.isEmpty() || password.length() < 8) {
            Toast.makeText(this, R.string.admin_create_invalid, Toast.LENGTH_LONG).show();
            return;
        }
        io.execute(() -> {
            JSONObject result = AdminApi.createUser(host, port, username, displayName, email, password);
            handler.post(() -> {
                if (!result.optBoolean("okHttp", false)) {
                    Toast.makeText(this, AdminApi.optString(result, "error"), Toast.LENGTH_LONG).show();
                    return;
                }
                Toast.makeText(this, R.string.admin_created, Toast.LENGTH_SHORT).show();
                refresh();
            });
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

    private void openDetail(String userId) {
        Intent intent = new Intent(this, UserDetailActivity.class);
        intent.putExtra(EXTRA_USER_ID, userId);
        startActivity(intent);
    }

    private static final class Row {
        final String userId;
        final String username;
        final String displayName;
        final String email;
        final String agentName;
        final String agentStatus;
        final int residentCount;

        Row(JSONObject user) {
            userId = AdminApi.optString(user, "userId");
            username = AdminApi.optString(user, "username");
            displayName = AdminApi.optString(user, "displayName");
            email = AdminApi.optString(user, "email");
            agentName = AdminApi.optString(user, "agentName");
            agentStatus = AdminApi.optString(user, "agentStatus");
            residentCount = user.optInt("residentCount", 0);
        }
    }

    private final class UserAdapter extends RecyclerView.Adapter<UserAdapter.RowView> {
        private final List<Row> items = new ArrayList<>();

        void submit(List<Row> next) {
            items.clear();
            items.addAll(next);
            notifyDataSetChanged();
        }

        @NonNull
        @Override
        public RowView onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
            View view = LayoutInflater.from(parent.getContext()).inflate(R.layout.item_user, parent, false);
            return new RowView(view);
        }

        @Override
        public void onBindViewHolder(@NonNull RowView holder, int position) {
            Row row = items.get(position);
            holder.name.setText(row.displayName.isEmpty() ? row.username : row.displayName);
            holder.meta.setText(String.format(Locale.US, "%s · %s", row.username, row.email));
            holder.agent.setText(String.format(Locale.US, "%s · %s · %d residents",
                    row.agentName, row.agentStatus, row.residentCount));
            holder.itemView.setOnClickListener(view -> openDetail(row.userId));
        }

        @Override
        public int getItemCount() {
            return items.size();
        }

        final class RowView extends RecyclerView.ViewHolder {
            final TextView name;
            final TextView meta;
            final TextView agent;

            RowView(View itemView) {
                super(itemView);
                name = itemView.findViewById(R.id.userName);
                meta = itemView.findViewById(R.id.userMeta);
                agent = itemView.findViewById(R.id.userAgent);
            }
        }
    }
}
