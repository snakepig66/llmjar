package com.llmjar.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

public class MainActivity extends Activity {
    private static final String START_URL = "https://llmjar.com/";
    /** The only origin that renders inside the branded shell. */
    private static final String APP_HOST = "llmjar.com";
    /** Third-party hosts that must stay in-app for GitHub OAuth and Cloudflare Turnstile. */
    private static final String[] OAUTH_TURNSTILE_HOSTS = {"github.com", "challenges.cloudflare.com"};
    /** Schemes that are refused outright, on top of the default-deny for everything but http(s). */
    private static final String[] BLOCKED_SCHEMES = {
        "file", "content", "intent", "javascript", "data", "about"
    };
    private static final int MAX_DOWNLOAD_NAME_LENGTH = 100;
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int DOWNLOAD_PERMISSION_REQUEST = 1002;

    private WebView webView;
    private WebView popupWebView;
    private ProgressBar progressBar;
    private View errorView;
    private ValueCallback<Uri[]> filePathCallback;
    private DownloadManager.Request pendingDownload;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
        window.setStatusBarColor(getColor(R.color.status_bar));
        window.setNavigationBarColor(getColor(R.color.nav_bar));
        int systemUi = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            systemUi |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        window.getDecorView().setSystemUiVisibility(systemUi);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.splash_background));
        setContentView(root);

        webView = new WebView(this);
        applyHardenedSettings(webView);

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        // Third-party cookies stay off; they are switched on only while an OAuth/Turnstile
        // host is loading and are restored to false by the next navigation elsewhere.
        cookieManager.setAcceptThirdPartyCookies(webView, false);

        root.addView(webView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setProgressTintList(ColorStateList.valueOf(getColor(R.color.brand)));
        progressBar.setProgressBackgroundTintList(ColorStateList.valueOf(getColor(android.R.color.transparent)));
        progressBar.setVisibility(View.GONE);
        FrameLayout.LayoutParams progressParams = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(3), Gravity.TOP);
        root.addView(progressBar, progressParams);

        errorView = buildErrorView();
        errorView.setVisibility(View.GONE);
        root.addView(errorView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        configureWebView();
        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) {
            webView.loadUrl(START_URL);
        }
    }

    /**
     * Settings shared by the main WebView and any popup WebView. allowFileAccess is set
     * explicitly because it defaults to true up to API 29.
     */
    @SuppressLint("SetJavaScriptEnabled")
    private void applyHardenedSettings(WebView view) {
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setSupportMultipleWindows(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(true);
        }
        view.setBackgroundColor(getColor(R.color.splash_background));
    }

    private void configureWebView() {
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUri(request.getUrl(), request.isForMainFrame());
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                errorView.setVisibility(View.GONE);
                progressBar.setVisibility(View.VISIBLE);
                applyThirdPartyCookies(view, url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                progressBar.setVisibility(View.GONE);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    showError();
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request,
                                             WebResourceResponse errorResponse) {
                if (request.isForMainFrame()) {
                    showError();
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        recreate();
                    }
                });
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progressBar.setProgress(newProgress);
                if (newProgress >= 100) {
                    progressBar.setVisibility(View.GONE);
                } else {
                    progressBar.setVisibility(View.VISIBLE);
                }
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture,
                                          Message resultMsg) {
                if (resultMsg == null || !(resultMsg.obj instanceof WebView.WebViewTransport)) {
                    return false;
                }
                WebView created = null;
                try {
                    created = new WebView(MainActivity.this);
                    final WebView popup = created;
                    applyHardenedSettings(popup);
                    popup.setWebViewClient(new WebViewClient() {
                        @Override
                        public boolean shouldOverrideUrlLoading(WebView popupView, WebResourceRequest request) {
                            return handlePopupUri(request.getUrl());
                        }

                        @Override
                        public void onPageStarted(WebView popupView, String url, Bitmap favicon) {
                            applyThirdPartyCookies(popupView, url);
                            // The framework delivers a new window's first URL straight to the
                            // popup, so the policy is re-applied here as well.
                            if (!isInAppUrl(Uri.parse(url)) && !"about:blank".equals(url)) {
                                popupView.stopLoading();
                                handleUri(Uri.parse(url), true);
                                destroyPopupAfterCallback(popupView);
                            }
                        }

                        @Override
                        public boolean onRenderProcessGone(WebView popupView, RenderProcessGoneDetail detail) {
                            destroyPopupAfterCallback(popupView);
                            return true;
                        }
                    });
                    popup.setWebChromeClient(new WebChromeClient() {
                        @Override
                        public void onCloseWindow(WebView popupView) {
                            destroyPopup(popupView);
                        }
                    });
                    destroyPopup(popupWebView);
                    popupWebView = popup;
                    WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                    transport.setWebView(popup);
                    resultMsg.sendToTarget();
                    return true;
                } catch (RuntimeException e) {
                    // Never hand back a half-configured popup, and never leak the one we built.
                    destroyPopup(created);
                    return false;
                }
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams fileChooserParams) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                try {
                    startActivityForResult(fileChooserParams.createIntent(), FILE_CHOOSER_REQUEST);
                } catch (ActivityNotFoundException e) {
                    filePathCallback = null;
                    return false;
                }
                return true;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok, new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            result.confirm();
                        }
                    })
                    .setOnCancelListener(new DialogInterface.OnCancelListener() {
                        @Override
                        public void onCancel(DialogInterface dialog) {
                            result.cancel();
                        }
                    })
                    .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok, new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            result.confirm();
                        }
                    })
                    .setNegativeButton(android.R.string.cancel, new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            result.cancel();
                        }
                    })
                    .setOnCancelListener(new DialogInterface.OnCancelListener() {
                        @Override
                        public void onCancel(DialogInterface dialog) {
                            result.cancel();
                        }
                    })
                    .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue,
                                      final JsPromptResult result) {
                final EditText input = new EditText(MainActivity.this);
                input.setText(defaultValue);
                FrameLayout container = new FrameLayout(MainActivity.this);
                int horizontal = dp(20);
                container.setPadding(horizontal, dp(8), horizontal, 0);
                container.addView(input);
                new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setView(container)
                    .setPositiveButton(android.R.string.ok, new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            result.confirm(input.getText().toString());
                        }
                    })
                    .setNegativeButton(android.R.string.cancel, new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            result.cancel();
                        }
                    })
                    .setOnCancelListener(new DialogInterface.OnCancelListener() {
                        @Override
                        public void onCancel(DialogInterface dialog) {
                            result.cancel();
                        }
                    })
                    .show();
                return true;
            }
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimeType, long contentLength) {
                enqueueDownload(url, userAgent, contentDisposition, mimeType);
            }
        });
    }

    /**
     * Only allowlisted https origins render as the top-level page of the branded shell.
     * Off-origin http(s) top-level links are handed to the system browser. Every other
     * scheme — file, content, intent, javascript, data, about, tel, sms, mailto and custom
     * app schemes — is dropped without launching anything, so a page cannot start activities
     * or reach local files on our behalf. Sub-frame http(s) loads (embeds, widgets) are not
     * top-level navigation and keep loading.
     */
    private boolean handleUri(Uri uri, boolean isForMainFrame) {
        if (isInAppUrl(uri)) {
            return false;
        }
        String scheme = uri == null ? null : uri.getScheme();
        if (isBlockedScheme(scheme)) {
            return true;
        }
        if (!isForMainFrame) {
            return false;
        }
        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
            openExternally(uri);
        }
        return true;
    }

    private static boolean isBlockedScheme(String scheme) {
        for (String blocked : BLOCKED_SCHEMES) {
            if (blocked.equalsIgnoreCase(scheme)) {
                return true;
            }
        }
        return false;
    }

    /** The popup is not attached to the view hierarchy, so in-app URLs are mirrored in the main WebView. */
    private boolean handlePopupUri(Uri uri) {
        if (isInAppUrl(uri)) {
            if (webView != null) {
                webView.loadUrl(uri.toString());
            }
            return true;
        }
        return handleUri(uri, true);
    }

    private void openExternally(Uri uri) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(intent);
        } catch (RuntimeException e) {
            // ActivityNotFoundException, SecurityException or a FileUriExposedException-style
            // failure: keep the WebView on the current page.
        }
    }

    /** True for https URLs on the app origin or on an OAuth/Turnstile host, matched on the exact host. */
    private static boolean isInAppUrl(Uri uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())) {
            return false;
        }
        String host = uri.getHost();
        if (host == null) {
            return false;
        }
        if (APP_HOST.equalsIgnoreCase(host)) {
            return true;
        }
        return isOAuthTurnstileHost(host);
    }

    private static boolean isOAuthTurnstileHost(String host) {
        for (String authHost : OAUTH_TURNSTILE_HOSTS) {
            if (authHost.equalsIgnoreCase(host)) {
                return true;
            }
        }
        return false;
    }

    private void applyThirdPartyCookies(WebView view, String url) {
        boolean authHost = false;
        if (url != null) {
            Uri uri = Uri.parse(url);
            authHost = "https".equalsIgnoreCase(uri.getScheme()) && isOAuthTurnstileHost(uri.getHost());
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, authHost);
    }

    private void destroyPopup(WebView popup) {
        if (popup == null) {
            return;
        }
        if (popup == popupWebView) {
            popupWebView = null;
        }
        try {
            popup.stopLoading();
            popup.setWebChromeClient(null);
            popup.setWebViewClient(null);
            popup.setDownloadListener(null);
            ViewGroup parent = (ViewGroup) popup.getParent();
            if (parent != null) {
                parent.removeView(popup);
            }
            popup.destroy();
        } catch (RuntimeException e) {
            // Already torn down by the framework; nothing left to release.
        }
    }

    /** destroy() must not run while the WebView is still dispatching one of its own callbacks. */
    private void destroyPopupAfterCallback(final WebView popup) {
        getWindow().getDecorView().post(new Runnable() {
            @Override
            public void run() {
                destroyPopup(popup);
            }
        });
    }

    private void enqueueDownload(String url, String userAgent, String contentDisposition,
                                 String mimeType) {
        try {
            if (!isInAppUrl(Uri.parse(url))) {
                Toast.makeText(this, R.string.download_blocked, Toast.LENGTH_SHORT).show();
                return;
            }
            String fileName = sanitizeDownloadName(URLUtil.guessFileName(url, contentDisposition, mimeType));
            if (fileName == null) {
                Toast.makeText(this, R.string.download_failed, Toast.LENGTH_SHORT).show();
                return;
            }
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            request.setMimeType(mimeType);
            request.addRequestHeader("User-Agent", userAgent);
            String cookie = CookieManager.getInstance().getCookie(url);
            if (cookie != null) {
                request.addRequestHeader("Cookie", cookie);
            }
            request.setTitle(fileName);
            request.setDescription(getString(R.string.app_name));
            request.setNotificationVisibility(
                DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);

            if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED) {
                pendingDownload = request;
                requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},
                    DOWNLOAD_PERMISSION_REQUEST);
                return;
            }
            startDownload(request);
        } catch (RuntimeException e) {
            Toast.makeText(this, R.string.download_failed, Toast.LENGTH_SHORT).show();
        }
    }

    /**
     * Content-Disposition is attacker controlled: keep only the last path segment, reject
     * empty and dot-only names, and cap the length. Returns null when nothing usable is left.
     */
    private static String sanitizeDownloadName(String candidate) {
        if (candidate == null) {
            return null;
        }
        String name = candidate.trim();
        int separator = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
        if (separator >= 0) {
            name = name.substring(separator + 1);
        }
        name = name.trim();
        if (name.replace(".", "").isEmpty()) {
            return null;
        }
        return name.length() > MAX_DOWNLOAD_NAME_LENGTH
            ? name.substring(0, MAX_DOWNLOAD_NAME_LENGTH)
            : name;
    }

    private void startDownload(DownloadManager.Request request) {
        try {
            DownloadManager manager = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            if (manager != null) {
                manager.enqueue(request);
            }
        } catch (RuntimeException e) {
            Toast.makeText(this, R.string.download_failed, Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == DOWNLOAD_PERMISSION_REQUEST) {
            DownloadManager.Request request = pendingDownload;
            pendingDownload = null;
            if (request != null && grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                startDownload(request);
            } else {
                Toast.makeText(this, R.string.storage_denied, Toast.LENGTH_SHORT).show();
            }
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback == null) {
                return;
            }
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = data.getClipData().getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
        }
    }

    @Override
    protected void onDestroy() {
        destroyPopup(popupWebView);
        if (webView != null) {
            webView.stopLoading();
            webView.setWebChromeClient(null);
            webView.setWebViewClient(null);
            webView.setDownloadListener(null);
            ViewGroup parent = (ViewGroup) webView.getParent();
            if (parent != null) {
                parent.removeView(webView);
            }
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private void showError() {
        progressBar.setVisibility(View.GONE);
        errorView.setVisibility(View.VISIBLE);
    }

    private View buildErrorView() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER);
        layout.setPadding(dp(32), dp(32), dp(32), dp(32));
        layout.setBackgroundColor(getColor(R.color.splash_background));

        TextView title = new TextView(this);
        title.setText(R.string.error_title);
        title.setTextSize(20);
        title.setTextColor(getColor(R.color.text_primary));
        title.setGravity(Gravity.CENTER);
        layout.addView(title);

        TextView hint = new TextView(this);
        hint.setText(R.string.error_hint);
        hint.setTextSize(14);
        hint.setTextColor(getColor(R.color.text_secondary));
        hint.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams hintParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        hintParams.topMargin = dp(8);
        layout.addView(hint, hintParams);

        Button retry = new Button(this);
        retry.setText(R.string.retry);
        retry.setAllCaps(false);
        retry.setTextColor(getColor(R.color.on_brand));
        retry.setBackgroundTintList(ColorStateList.valueOf(getColor(R.color.brand)));
        LinearLayout.LayoutParams retryParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        retryParams.topMargin = dp(24);
        retryParams.gravity = Gravity.CENTER_HORIZONTAL;
        retry.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                errorView.setVisibility(View.GONE);
                webView.reload();
            }
        });
        layout.addView(retry, retryParams);

        return layout;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
