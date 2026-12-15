package com.aland.app;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.util.ArrayDeque;
import java.util.Deque;

/**
 * Extracts the ALand tree (server.py + web UI) from APK assets into
 * {@code filesDir/aland-app} so {@code ROOT} resolves to a real directory
 * and the bundled Chaquopy interpreter can import it.
 */
public final class BundledRuntime {
    private static final String TAG = "ALandBundle";
    private static final String DIR_NAME = "aland-app";
    private static final String VERSION_FILE = "bundle.version";
    /** APK asset roots that belong to the runtime, not the ALand tree. */
    private static final java.util.Set<String> SKIP_ASSET_ROOTS =
            java.util.Collections.singleton("chaquopy");

    private BundledRuntime() {
    }

    public static synchronized File ensure(Context context) {
        File root = new File(context.getFilesDir(), DIR_NAME);
        String want = readAssetTrim(context, VERSION_FILE);
        if (want.isEmpty()) {
            want = String.valueOf(BuildConfig.VERSION_CODE);
        }
        File marker = new File(root, VERSION_FILE);
        if (root.isDirectory() && marker.isFile() && want.equals(readTrim(marker))) {
            return root;
        }
        // Version changed (or first install): start from a clean tree so files
        // removed in the new APK cannot linger from a previous extract.
        deleteRecursively(root);
        if (!root.mkdirs()) {
            Log.w(TAG, "unable to create " + root);
            return root;
        }
        try {
            extractTree(context, "", root);
            writeTrim(marker, want);
            Log.i(TAG, "extracted ALand runtime to " + root);
        } catch (IOException error) {
            Log.e(TAG, "extract failed", error);
        }
        return root;
    }

    private static void deleteRecursively(File file) {
        if (file == null || !file.exists()) {
            return;
        }
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) {
                deleteRecursively(child);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }

    public static File dataDir(Context context) {
        return new File(context.getFilesDir(), "aland-data");
    }

    private static void extractTree(Context context, String assetPath, File outDir) throws IOException {
        AssetManager assets = context.getAssets();
        String[] children;
        if (assetPath.isEmpty()) {
            children = assets.list("");
        } else {
            children = assets.list(assetPath);
        }
        if (children == null) {
            return;
        }
        if (children.length == 0) {
            copyAsset(context, assetPath, outDir);
            return;
        }
        for (String child : children) {
            if (assetPath.isEmpty() && SKIP_ASSET_ROOTS.contains(child)) {
                continue;
            }
            String childAsset = assetPath.isEmpty() ? child : assetPath + "/" + child;
            String[] grand = assets.list(childAsset);
            File next = new File(outDir, child);
            if (grand != null && grand.length > 0) {
                //noinspection ResultOfMethodCallIgnored
                next.mkdirs();
                extractTree(context, childAsset, next);
            } else {
                copyAsset(context, childAsset, outDir);
            }
        }
    }

    private static void copyAsset(Context context, String assetPath, File outDir) throws IOException {
        String name = assetPath.substring(assetPath.lastIndexOf('/') + 1);
        if (name.isEmpty()) {
            return;
        }
        File dest = new File(outDir, name);
        File parent = dest.getParentFile();
        if (parent != null && !parent.exists()) {
            //noinspection ResultOfMethodCallIgnored
            parent.mkdirs();
        }
        try (InputStream in = context.getAssets().open(assetPath);
             OutputStream out = new FileOutputStream(dest)) {
            byte[] buffer = new byte[16 * 1024];
            int read;
            while ((read = in.read(buffer)) > 0) {
                out.write(buffer, 0, read);
            }
        }
    }

    private static String readAssetTrim(Context context, String name) {
        try (InputStream in = context.getAssets().open(name)) {
            return readAll(in).trim();
        } catch (IOException error) {
            return "";
        }
    }

    private static String readTrim(File file) {
        try (InputStream in = new java.io.FileInputStream(file)) {
            return readAll(in).trim();
        } catch (IOException error) {
            return "";
        }
    }

    private static void writeTrim(File file, String value) throws IOException {
        File parent = file.getParentFile();
        if (parent != null && !parent.exists()) {
            //noinspection ResultOfMethodCallIgnored
            parent.mkdirs();
        }
        try (OutputStream out = new FileOutputStream(file)) {
            out.write((value + "\n").getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
    }

    private static String readAll(InputStream in) throws IOException {
        BufferedReader reader = new BufferedReader(new InputStreamReader(in, java.nio.charset.StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        String line;
        while ((line = reader.readLine()) != null) {
            if (sb.length() > 0) {
                sb.append('\n');
            }
            sb.append(line);
        }
        return sb.toString();
    }
}
