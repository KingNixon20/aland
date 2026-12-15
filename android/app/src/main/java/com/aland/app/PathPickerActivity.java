package com.aland.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.google.android.material.appbar.MaterialToolbar;
import com.google.android.material.button.MaterialButton;

import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * Simple filesystem browser used by Settings to pick a file or directory.
 * Returns a real absolute path so {@link ServerProcessManager} can exec it.
 */
public class PathPickerActivity extends AppCompatActivity {
    public static final String EXTRA_MODE = "mode";
    public static final String EXTRA_START_PATH = "startPath";
    public static final String EXTRA_SELECTED_PATH = "selectedPath";
    public static final String MODE_FILE = "file";
    public static final String MODE_DIR = "dir";

    private String mode = MODE_DIR;
    private File currentDir;
    private TextView pathText;
    private MaterialButton selectButton;
    private final EntryAdapter adapter = new EntryAdapter();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        setContentView(R.layout.activity_path_picker);
        applyWindowInsets(findViewById(R.id.root));

        mode = MODE_FILE.equals(getIntent().getStringExtra(EXTRA_MODE)) ? MODE_FILE : MODE_DIR;

        MaterialToolbar toolbar = findViewById(R.id.toolbar);
        toolbar.setNavigationOnClickListener(view -> finish());
        toolbar.setSubtitle(mode.equals(MODE_FILE) ? getString(R.string.picker_subtitle_file) : getString(R.string.picker_subtitle));
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (currentDir != null && currentDir.getParentFile() != null) {
                    navigateTo(currentDir.getParentFile());
                } else {
                    finish();
                }
            }
        });

        pathText = findViewById(R.id.pathText);
        selectButton = findViewById(R.id.selectButton);
        RecyclerView list = findViewById(R.id.pathList);
        list.setLayoutManager(new LinearLayoutManager(this));
        list.setAdapter(adapter);

        ImageButton upButton = findViewById(R.id.upButton);
        upButton.setOnClickListener(view -> {
            File parent = currentDir == null ? null : currentDir.getParentFile();
            if (parent != null) {
                navigateTo(parent);
            }
        });

        if (mode.equals(MODE_DIR)) {
            selectButton.setText(R.string.picker_select_dir);
            selectButton.setOnClickListener(view -> finishWith(currentDir.getAbsolutePath()));
        } else {
            selectButton.setVisibility(View.GONE);
        }

        navigateTo(resolveStartDirectory());
    }

    private File resolveStartDirectory() {
        String start = getIntent().getStringExtra(EXTRA_START_PATH);
        if (start != null && !start.trim().isEmpty()) {
            File candidate = new File(start.trim());
            if (candidate.isFile() && candidate.getParentFile() != null) {
                return candidate.getParentFile();
            }
            if (candidate.isDirectory()) {
                return candidate;
            }
        }
        File[] fallbacks = new File[] {
                new File("/data/data/com.termux/files/home"),
                new File("/data/data/com.termux/files/usr/bin"),
                getExternalFilesDir(null),
                getFilesDir(),
                new File("/sdcard"),
                new File("/"),
        };
        for (File dir : fallbacks) {
            if (dir != null && dir.isDirectory() && dir.canRead()) {
                return dir;
            }
        }
        return new File("/");
    }

    private void navigateTo(File dir) {
        if (dir == null) {
            return;
        }
        if (!dir.isDirectory()) {
            dir = dir.getParentFile() != null ? dir.getParentFile() : new File("/");
        }
        currentDir = dir;
        pathText.setText(dir.getAbsolutePath());
        selectButton.setEnabled(dir.canRead());

        File[] children = dir.listFiles();
        List<Entry> entries = new ArrayList<>();
        if (children != null) {
            Arrays.sort(children, (a, b) -> {
                if (a.isDirectory() != b.isDirectory()) {
                    return a.isDirectory() ? -1 : 1;
                }
                return a.getName().toLowerCase(Locale.US).compareTo(b.getName().toLowerCase(Locale.US));
            });
            for (File child : children) {
                if (child.isHidden() && !child.getName().startsWith(".")) {
                    continue;
                }
                if (!child.canRead()) {
                    continue;
                }
                if (mode.equals(MODE_FILE) && child.isDirectory() || mode.equals(MODE_DIR) || child.isFile()) {
                    entries.add(new Entry(child));
                }
            }
        }
        if (entries.isEmpty() && !dir.canRead()) {
            entries.add(new Entry(null));
        }
        adapter.submit(entries);
    }

    private void finishWith(String path) {
        Intent data = new Intent();
        data.putExtra(EXTRA_SELECTED_PATH, path);
        setResult(Activity.RESULT_OK, data);
        finish();
    }

    private void applyWindowInsets(View root) {
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            androidx.core.graphics.Insets insets =
                    windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
    }

    private static final class Entry {
        final File file;
        final boolean placeholder;

        Entry(File file) {
            this.file = file;
            this.placeholder = file == null;
        }
    }

    private final class EntryAdapter extends RecyclerView.Adapter<EntryAdapter.Row> {
        private final List<Entry> items = new ArrayList<>();

        void submit(List<Entry> next) {
            items.clear();
            items.addAll(next == null ? Collections.emptyList() : next);
            notifyDataSetChanged();
        }

        @NonNull
        @Override
        public Row onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
            View view = LayoutInflater.from(parent.getContext())
                    .inflate(R.layout.item_path_entry, parent, false);
            return new Row(view);
        }

        @Override
        public void onBindViewHolder(@NonNull Row holder, int position) {
            Entry entry = items.get(position);
            if (entry.placeholder) {
                holder.icon.setImageResource(R.drawable.ic_file);
                holder.name.setText(R.string.picker_empty);
                holder.meta.setText(R.string.picker_empty_meta);
                holder.itemView.setOnClickListener(null);
                holder.itemView.setEnabled(false);
                return;
            }
            File file = entry.file;
            holder.name.setText(file.getName());
            holder.meta.setText(file.isDirectory()
                    ? getString(R.string.picker_folder)
                    : formatSize(file.length()));
            holder.icon.setImageResource(file.isDirectory() ? R.drawable.ic_folder : R.drawable.ic_file);
            holder.itemView.setEnabled(true);
            holder.itemView.setOnClickListener(view -> {
                if (file.isDirectory()) {
                    navigateTo(file);
                } else {
                    finishWith(file.getAbsolutePath());
                }
            });
        }

        @Override
        public int getItemCount() {
            return items.size();
        }

        class Row extends RecyclerView.ViewHolder {
            final ImageView icon;
            final TextView name;
            final TextView meta;

            Row(View itemView) {
                super(itemView);
                icon = itemView.findViewById(R.id.entryIcon);
                name = itemView.findViewById(R.id.entryName);
                meta = itemView.findViewById(R.id.entryMeta);
            }
        }
    }

    private static String formatSize(long bytes) {
        if (bytes < 1024) {
            return bytes + " B";
        }
        double kb = bytes / 1024.0;
        if (kb < 1024) {
            return String.format(Locale.US, "%.1f KB", kb);
        }
        double mb = kb / 1024.0;
        if (mb < 1024) {
            return String.format(Locale.US, "%.1f MB", mb);
        }
        return String.format(Locale.US, "%.1f GB", mb / 1024.0);
    }
}
