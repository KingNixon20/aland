package com.alands.web;

import android.annotation.SuppressLint;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.WindowCompat;

import java.util.Locale;

/**
 * Alands — thin WebView shell that opens the hosted ALand webapp.
 *
 * The server lives at a tunnel URL (localto.net). This app does not run the
 * Python runtime; it only renders the remote UI with cookies, DOM storage,
 * and file chooser support so the phone experience stays intact.
 */
public class MainActivity extends AppCompatActivity {
    /** Hosted ALand webapp (tunnel). Keep in sync with android-web-apk.yml docs. */
    static final String HOME_URL = "https://h2swnslr9m.localto.net";

    private WebView webView;
    private View errorPanel;
    private TextView errorText;
    private ProgressBar progress;
    private Button retryButton;
    private boolean lastLoadFailed;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        setContentView(R.layout.activity_main);

        webView = findViewById(R.id.webview);
        errorPanel = findViewById(R.id.error_panel);
        errorText = findViewById(R.id.error_text);
        progress = findViewById(R.id.progress);
        retryButton = findViewById(R.id.retry_button);
        retryButton.setOnClickListener(v -> reloadHome());

        setupWebView();
        setupBackNavigation();

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(HOME_URL);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWebView() {
        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, true);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setUserAgentString(settings.getUserAgentString()
            + " AlandsWebView/" + BuildConfig.VERSION_NAME);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
                String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.US);
                if (("https".equals(scheme) || "http".equals(scheme)) && host.length() > 0) {
                    // Keep the hosted ALand app (and its auth/session) inside this shell.
                    Uri home = Uri.parse(HOME_URL);
                    String homeHost = home.getHost() == null ? "" : home.getHost().toLowerCase(Locale.US);
                    if (host.equals(homeHost) || host.endsWith(".localto.net")
                        || host.equals("localhost") || host.equals("127.0.0.1")) {
                        return false;
                    }
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                lastLoadFailed = false;
                errorPanel.setVisibility(View.GONE);
                progress.setVisibility(View.VISIBLE);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                progress.setVisibility(View.GONE);
                if (!lastLoadFailed) {
                    errorPanel.setVisibility(View.GONE);
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request,
                                        android.webkit.WebResourceError error) {
                if (request != null && !request.isForMainFrame()) {
                    return;
                }
                lastLoadFailed = true;
                progress.setVisibility(View.GONE);
                CharSequence description = error != null ? error.getDescription() : null;
                String message = description != null
                    ? description.toString()
                    : getString(R.string.error_generic);
                errorText.setText(getString(R.string.error_format, message));
                errorPanel.setVisibility(View.VISIBLE);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progress.setVisibility(newProgress < 100 ? View.VISIBLE : View.GONE);
            }

            @Override
            public void onReceivedTitle(WebView view, String title) {
                if (title != null && title.trim().length() > 0 && getSupportActionBar() == null) {
                    setTitle(title.trim());
                }
            }
        });
    }

    private void setupBackNavigation() {
        OnBackPressedCallback callback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (errorPanel.getVisibility() == View.VISIBLE && !webView.canGoBack()) {
                    reloadHome();
                    return;
                }
                if (webView.canGoBack()) {
                    webView.goBack();
                } else {
                    finish();
                }
            }
        };
        getOnBackPressedDispatcher().addCallback(this, callback);
    }

    private void reloadHome() {
        lastLoadFailed = false;
        errorPanel.setVisibility(View.GONE);
        progress.setVisibility(View.VISIBLE);
        webView.loadUrl(HOME_URL);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
    }

    @Override
    protected void onResume() {
        super.onResume();
        webView.onResume();
    }

    @Override
    protected void onPause() {
        webView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        webView.destroy();
        super.onDestroy();
    }
}
