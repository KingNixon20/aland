package com.aland.app;

import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import com.google.android.material.appbar.MaterialToolbar;
import com.google.android.material.button.MaterialButton;
import com.google.android.material.textfield.TextInputEditText;
import com.google.android.material.textfield.TextInputLayout;

/**
 * Runtime connection + path settings. Values are stored in the same prefs
 * {@link MainActivity} uses when starting the foreground service.
 */
public class SettingsActivity extends AppCompatActivity {
    private static final String PREFS = "aland_android";

    private TextInputEditText hostInput;
    private TextInputEditText portInput;
    private TextInputEditText pythonInput;
    private TextInputEditText rootInput;
    private TextInputEditText dataInput;
    private TextInputLayout portLayout;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        setContentView(R.layout.activity_settings);
        applyWindowInsets(findViewById(R.id.root));

        MaterialToolbar toolbar = findViewById(R.id.toolbar);
        toolbar.setNavigationOnClickListener(view -> finish());
        OnBackPressedCallback callback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                finish();
            }
        };
        getOnBackPressedDispatcher().addCallback(this, callback);

        hostInput = findViewById(R.id.hostInput);
        portInput = findViewById(R.id.portInput);
        pythonInput = findViewById(R.id.pythonInput);
        rootInput = findViewById(R.id.rootInput);
        dataInput = findViewById(R.id.dataInput);
        portLayout = findViewById(R.id.portLayout);

        loadValues();

        MaterialButton saveButton = findViewById(R.id.saveButton);
        saveButton.setOnClickListener(view -> saveAndFinish());
        MaterialButton openWebButton = findViewById(R.id.openWebButton);
        openWebButton.setOnClickListener(view -> openWebApp());
    }

    private void loadValues() {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        hostInput.setText(prefs.getString("host", "127.0.0.1"));
        portInput.setText(String.valueOf(prefs.getInt("port", 8080)));
        pythonInput.setText(prefs.getString("python", ""));
        rootInput.setText(prefs.getString("root", ""));
        dataInput.setText(prefs.getString("data", ""));
    }

    private void saveAndFinish() {
        String host = textOf(hostInput).isEmpty() ? "127.0.0.1" : textOf(hostInput);
        String portText = textOf(portInput);
        int port = 8080;
        if (!portText.isEmpty()) {
            try {
                port = Integer.parseInt(portText);
            } catch (NumberFormatException error) {
                port = -1;
            }
        }
        if (port < 1 || port > 65535) {
            portLayout.setError(getString(R.string.settings_port_invalid));
            return;
        }
        portLayout.setError(null);

        getSharedPreferences(PREFS, MODE_PRIVATE)
                .edit()
                .putString("host", host)
                .putInt("port", port)
                .putString("python", textOf(pythonInput))
                .putString("root", textOf(rootInput))
                .putString("data", textOf(dataInput))
                .apply();
        Toast.makeText(this, R.string.settings_saved, Toast.LENGTH_SHORT).show();
        finish();
    }

    private void openWebApp() {
        String host = textOf(hostInput).isEmpty() ? "127.0.0.1" : textOf(hostInput);
        String portText = textOf(portInput);
        int port = 8080;
        try {
            if (!portText.isEmpty()) {
                port = Integer.parseInt(portText);
            }
        } catch (NumberFormatException ignored) {
            // keep default
        }
        String displayHost = "127.0.0.1".equals(host) ? "localhost" : host;
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("http://" + displayHost + ":" + port));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(intent);
        } catch (Exception error) {
            Toast.makeText(this, error.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private static String textOf(TextInputEditText input) {
        return input.getText() == null ? "" : input.getText().toString().trim();
    }

    private void applyWindowInsets(android.view.View root) {
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            androidx.core.graphics.Insets insets =
                    windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
    }
}
