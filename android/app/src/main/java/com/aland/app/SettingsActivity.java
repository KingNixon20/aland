package com.aland.app;

import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.Settings;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import com.google.android.material.appbar.MaterialToolbar;
import com.google.android.material.button.MaterialButton;
import com.google.android.material.textfield.TextInputEditText;
import com.google.android.material.textfield.TextInputLayout;

import java.io.File;

/**
 * Connection + optional server-code path. Python ships inside the APK; the
 * ALand tree is bundled too unless the user points at their own copy.
 *
 * The folder field uses the system document picker ({@code OpenDocumentTree})
 * and resolves the returned {@code content://} URI to a real filesystem path,
 * because {@link ServerProcessManager} needs a POSIX path containing
 * {@code server.py}.
 */
public class SettingsActivity extends AppCompatActivity {
    private static final String PREFS = "aland_android";

    private TextInputEditText hostInput;
    private TextInputEditText portInput;
    private TextInputEditText codePathInput;
    private TextInputEditText dataPathInput;
    private TextInputLayout portLayout;
    private TextInputLayout codePathLayout;
    private TextInputLayout dataPathLayout;

    private final ActivityResultLauncher<Uri> folderPicker =
            registerForActivityResult(new ActivityResultContracts.OpenDocumentTree(), uri -> {
                if (uri == null) {
                    return;
                }
                String path = resolveTreePath(uri);
                if (path == null || path.isEmpty()) {
                    codePathLayout.setError(getString(R.string.settings_code_path_unresolved));
                    return;
                }
                codePathLayout.setError(null);
                codePathInput.setText(path);
            });

    private final ActivityResultLauncher<Uri> dataFolderPicker =
            registerForActivityResult(new ActivityResultContracts.OpenDocumentTree(), uri -> {
                if (uri == null) {
                    return;
                }
                String path = resolveTreePath(uri);
                if (path == null || path.isEmpty()) {
                    dataPathLayout.setError(getString(R.string.settings_data_path_unresolved));
                    return;
                }
                dataPathLayout.setError(null);
                dataPathInput.setText(path);
            });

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
        codePathInput = findViewById(R.id.codePathInput);
        dataPathInput = findViewById(R.id.dataPathInput);
        portLayout = findViewById(R.id.portLayout);
        codePathLayout = findViewById(R.id.codePathLayout);
        dataPathLayout = findViewById(R.id.dataPathLayout);

        loadValues();

        codePathLayout.setEndIconOnClickListener(view -> {
            try {
                folderPicker.launch(null);
            } catch (Exception error) {
                Toast.makeText(this, error.getMessage(), Toast.LENGTH_LONG).show();
            }
        });
        dataPathLayout.setEndIconOnClickListener(view -> {
            try {
                dataFolderPicker.launch(null);
            } catch (Exception error) {
                Toast.makeText(this, error.getMessage(), Toast.LENGTH_LONG).show();
            }
        });

        MaterialButton saveButton = findViewById(R.id.saveButton);
        saveButton.setOnClickListener(view -> saveAndFinish());
        MaterialButton openWebButton = findViewById(R.id.openWebButton);
        openWebButton.setOnClickListener(view -> openWebApp());
    }

    /**
     * Maps a system document-tree URI to a real path the server can open.
     * External-storage trees ({@code primary:…} / {@code XXXX-XXXX:…}) resolve
     * under {@code /storage}; anything else needs a queryable {@code _data}
     * column. Returns empty when no filesystem path is available.
     */
    private String resolveTreePath(Uri uri) {
        try {
            if ("file".equalsIgnoreCase(uri.getScheme())) {
                return uri.getPath();
            }
            if (!DocumentsContract.isTreeUri(uri) && !DocumentsContract.isDocumentUri(this, uri)) {
                return queryDataPath(uri);
            }
            String docId;
            try {
                docId = DocumentsContract.getTreeDocumentId(uri);
            } catch (IllegalArgumentException error) {
                docId = DocumentsContract.getDocumentId(uri);
            }
            if (docId == null || docId.isEmpty()) {
                return queryDataPath(uri);
            }
            // "primary:Download/ALands-code" or "0123-ABCD:ALands-code"
            int colon = docId.indexOf(':');
            if (colon > 0) {
                String volume = docId.substring(0, colon);
                String rest = docId.substring(colon + 1);
                if ("primary".equalsIgnoreCase(volume)) {
                    return new File("/storage/emulated/0", rest).getAbsolutePath();
                }
                return new File("/storage/" + volume, rest).getAbsolutePath();
            }
            if ("primary".equalsIgnoreCase(docId)) {
                return "/storage/emulated/0";
            }
            return new File("/storage", docId).getAbsolutePath();
        } catch (Exception error) {
            return queryDataPath(uri);
        }
    }

    private String queryDataPath(Uri uri) {
        Cursor cursor = null;
        try {
            cursor = getContentResolver().query(uri, new String[]{"_data"}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex("_data");
                if (index >= 0) {
                    String path = cursor.getString(index);
                    if (path != null && !path.isEmpty()) {
                        return path;
                    }
                }
            }
        } catch (Exception ignored) {
            // provider may not expose _data
        } finally {
            if (cursor != null) {
                cursor.close();
            }
        }
        return "";
    }

    private void loadValues() {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        hostInput.setText(prefs.getString("host", "127.0.0.1"));
        portInput.setText(String.valueOf(prefs.getInt("port", 8080)));
        codePathInput.setText(prefs.getString("root", ""));
        dataPathInput.setText(prefs.getString("data", ""));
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

        String codePath = textOf(codePathInput);
        if (!codePath.isEmpty()) {
            File dir = new File(codePath);
            if (!dir.isDirectory() || !new File(dir, "server.py").isFile()) {
                codePathLayout.setError(getString(R.string.settings_code_path_invalid));
                return;
            }
            if (!canReadCodePath(dir) && !hasAllFilesAccess()) {
                codePathLayout.setError(getString(R.string.settings_code_path_permission));
                requestAllFilesAccess();
                return;
            }
        }
        codePathLayout.setError(null);

        String dataPath = textOf(dataPathInput);
        if (!dataPath.isEmpty()) {
            File dataDir = new File(dataPath);
            if (!dataDir.isDirectory()) {
                // Allow a folder that does not exist yet if its parent is writable.
                File parent = dataDir.getParentFile();
                if (parent == null || !parent.isDirectory() || !parent.canWrite()) {
                    dataPathLayout.setError(getString(R.string.settings_data_path_invalid));
                    return;
                }
            } else if (!dataDir.canWrite()) {
                dataPathLayout.setError(getString(R.string.settings_data_path_invalid));
                return;
            }
        }
        dataPathLayout.setError(null);

        getSharedPreferences(PREFS, MODE_PRIVATE)
                .edit()
                .putString("host", host)
                .putInt("port", port)
                .putString("root", codePath)
                .putString("data", dataPath)
                .remove("python")
                .remove("data")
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

    private static boolean canReadCodePath(File dir) {
        File serverPy = new File(dir, "server.py");
        return serverPy.canRead();
    }

    private boolean hasAllFilesAccess() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return true;
        }
        return Environment.isExternalStorageManager();
    }

    private void requestAllFilesAccess() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
            intent.setData(Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Exception error) {
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
            } catch (Exception ignored) {
                Toast.makeText(this, R.string.settings_code_path_permission, Toast.LENGTH_LONG).show();
            }
        }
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
