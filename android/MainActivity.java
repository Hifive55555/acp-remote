package cn.hi55555.acpremote;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.content.res.Configuration;
import android.graphics.Color;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.*;
import java.nio.file.Files;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.zip.*;

// One embedded controller per Android process, shared across Activity restarts.
public final class MainActivity extends Activity {
    private static native int runNode(String entry, String sourceApk);
    private static volatile String error;
    private static boolean started;
    private FrameLayout root;
    private WebView view;
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int SPEECH_PERMISSION_REQUEST = 1002;
    private static final int NOTIFICATION_PERMISSION_REQUEST = 1003;
    private ValueCallback<Uri[]> filePathCallback;
    private SpeechRecognizer speechRecognizer;
    private int speechGeneration;
    private String speechLanguage = "";
    private volatile boolean speechActive;
    private boolean speechPermissionPending;
    private boolean speechUsingOnDevice;
    private boolean speechRetriedSystem;
    private String pendingNotificationTitle;
    private String pendingNotificationMessage;
    private int pendingNotificationCount;
    private void applyBarColor(int color) {
        if (isDestroyed()) return;
        root.setBackgroundColor(color);
        boolean light = Color.luminance(color) > 0.18f;
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController bars = window.getInsetsController();
            int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                     | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (bars != null) bars.setSystemBarsAppearance(light ? mask : 0, mask);
        } else {
            View decor = window.getDecorView();
            int mask = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            int flags = decor.getSystemUiVisibility();
            decor.setSystemUiVisibility(light ? flags | mask : flags & ~mask);
        }
    }

    private static final class Preferences {
        private final SharedPreferences storage;
        Preferences(Context context) {
            storage = context.getSharedPreferences("interface", MODE_PRIVATE);
        }
        private boolean allowed(String key) {
            return key != null && key.matches("acp-remote-(theme|color-theme|font-size|font-family|language|selected|gateway)");
        }
        @JavascriptInterface public String getPreference(String key) {
            return allowed(key) ? storage.getString(key, null) : null;
        }
        @JavascriptInterface public void setPreference(String key, String value) {
            if (allowed(key) && (value == null || value.length() <= 1024)) {
                storage.edit().putString(key, value).apply();
            }
        }
    }

    private final class WebActions {
        private static final String NOTIFICATION_CHANNEL = "session-status";

        @JavascriptInterface public String installUpdate() {
            return UpdateProvider.install(MainActivity.this);
        }

        @JavascriptInterface public void ready() {
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                loading.removeCallbacks(pageTimeout);
                loading.setVisibility(View.GONE);
            });
        }

        @JavascriptInterface public void openLink(String url) {
            if (url == null || url.length() > 8192) return;
            Uri uri = Uri.parse(url);
            if (!"https".equals(uri.getScheme()) && !"http".equals(uri.getScheme())) return;
            if (uri.getHost() == null || uri.getUserInfo() != null) return;
            runOnUiThread(() -> {
                if (isDestroyed() || isFinishing()) return;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
                } catch (RuntimeException e) {
                    Toast.makeText(MainActivity.this, "无法打开此链接", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface public void setColor(int rgb) {
            runOnUiThread(() -> applyBarColor(0xff000000 | rgb));
        }

        @JavascriptInterface public void notify(String title, String message, int count) {
            runOnUiThread(() -> {
                if (isDestroyed() || isFinishing()) return;
                String cleanTitle = title == null || title.isEmpty() ? "ACP Remote" : title;
                String cleanMessage = message == null ? "" : message;
                Toast.makeText(MainActivity.this, cleanMessage, Toast.LENGTH_LONG).show();
                if (Build.VERSION.SDK_INT >= 33
                        && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
                    pendingNotificationTitle = cleanTitle;
                    pendingNotificationMessage = cleanMessage;
                    pendingNotificationCount = count;
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_PERMISSION_REQUEST);
                    return;
                }
                postNotification(cleanTitle, cleanMessage, count);
            });
        }

        @JavascriptInterface public void clearNotifications() {
            runOnUiThread(() -> {
                NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                if (manager != null) manager.cancel(1001);
            });
        }
    }

    private void postNotification(String title, String message, int count) {
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (manager == null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                    WebActions.NOTIFICATION_CHANNEL, "会话状态", NotificationManager.IMPORTANCE_DEFAULT);
            manager.createNotificationChannel(channel);
        }
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(MainActivity.this, WebActions.NOTIFICATION_CHANNEL)
                : new Notification.Builder(MainActivity.this);
        builder.setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(message)
                .setAutoCancel(true)
                .setNumber(Math.max(0, count))
                .setShowWhen(true);
        manager.notify(1001, builder.build());
    }

    private final class SpeechBridge {
        @JavascriptInterface public boolean available() {
            try {
                return SpeechRecognizer.isRecognitionAvailable(MainActivity.this);
            } catch (Throwable error) {
                return false;
            }
        }

        @JavascriptInterface public void start(String language) {
            runOnUiThread(() -> startSpeechInput(language));
        }

        @JavascriptInterface public void stop() {
            runOnUiThread(MainActivity.this::stopSpeechInput);
        }

        @JavascriptInterface public void cancel() {
            runOnUiThread(() -> cancelSpeechInput(true));
        }
    }

    private static String normalizeSpeechLanguage(String language) {
        if (language == null) return "";
        String value = language.trim();
        if (value.length() > 32 || !value.matches("[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*")) return "";
        return value.replace('_', '-');
    }

    private static String firstSpeechText(Bundle results) {
        if (results == null) return "";
        ArrayList<String> texts = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (texts == null) return "";
        for (String text : texts) {
            if (text != null && !text.trim().isEmpty()) return text;
        }
        return "";
    }

    private static String speechErrorCode(int error) {
        switch (error) {
            case SpeechRecognizer.ERROR_AUDIO: return "audio";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: return "permission";
            case SpeechRecognizer.ERROR_NETWORK: return "network";
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: return "network_timeout";
            case SpeechRecognizer.ERROR_NO_MATCH: return "no_match";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY: return "busy";
            case SpeechRecognizer.ERROR_SERVER: return "server";
            case SpeechRecognizer.ERROR_SERVER_DISCONNECTED: return "network";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: return "speech_timeout";
            case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED: return "language_not_supported";
            case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE: return "language_unavailable";
            case SpeechRecognizer.ERROR_TOO_MANY_REQUESTS: return "too_many_requests";
            case SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT: return "unavailable";
            case SpeechRecognizer.ERROR_CLIENT: return "client";
            default: return "unknown";
        }
    }

    private static boolean shouldRetryWithSystemRecognizer(int error) {
        return error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED
                || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE
                || error == SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT;
    }

    private void emitSpeechEvent(JSONObject event) {
        final String payload = event.toString();
        runOnUiThread(() -> {
            if (stopped || view == null) return;
            try {
                view.evaluateJavascript(
                        "window.acpSpeechEvent && window.acpSpeechEvent(" + payload + ")", null);
            } catch (RuntimeException ignored) {
                /* the WebView went away mid-callback */
            }
        });
    }

    private void emitSpeechType(String type) {
        try {
            emitSpeechEvent(new JSONObject().put("type", type));
        } catch (JSONException ignored) {
            /* static strings cannot fail */
        }
    }

    private void emitSpeechError(String code) {
        try {
            emitSpeechEvent(new JSONObject().put("type", "error").put("code", code));
        } catch (JSONException ignored) {
            /* static strings cannot fail */
        }
    }

    private void destroySpeechRecognizer(boolean cancel) {
        SpeechRecognizer recognizer = speechRecognizer;
        speechRecognizer = null;
        if (recognizer == null) return;
        try {
            if (cancel) recognizer.cancel();
        } catch (RuntimeException ignored) {
            /* already stopped */
        }
        try {
            recognizer.destroy();
        } catch (RuntimeException ignored) {
            /* already destroyed */
        }
    }

    private void finishSpeechInput() {
        speechGeneration++;
        speechActive = false;
        destroySpeechRecognizer(false);
    }

    private void startSpeechInput(String language) {
        if (speechPermissionPending) return;
        String clean = normalizeSpeechLanguage(language);
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            speechLanguage = clean;
            speechPermissionPending = true;
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, SPEECH_PERMISSION_REQUEST);
            return;
        }
        speechLanguage = clean;
        speechRetriedSystem = false;
        beginSpeechRecognition();
    }

    private void beginSpeechRecognition() {
        if (speechRecognizer != null) {
            speechGeneration++;
            speechActive = false;
            destroySpeechRecognizer(true);
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            speechActive = false;
            emitSpeechError("unavailable");
            return;
        }
        boolean useOnDevice = Build.VERSION.SDK_INT >= 33
                && !speechRetriedSystem
                && SpeechRecognizer.isOnDeviceRecognitionAvailable(this);
        SpeechRecognizer recognizer = null;
        try {
            recognizer = useOnDevice
                    ? SpeechRecognizer.createOnDeviceSpeechRecognizer(this)
                    : SpeechRecognizer.createSpeechRecognizer(this);
        } catch (Throwable error) {
            if (useOnDevice) {
                useOnDevice = false;
                try {
                    recognizer = SpeechRecognizer.createSpeechRecognizer(this);
                } catch (Throwable ignored) {
                    recognizer = null;
                }
            }
        }
        if (recognizer == null) {
            speechActive = false;
            emitSpeechError("unavailable");
            return;
        }
        speechUsingOnDevice = useOnDevice;
        speechRecognizer = recognizer;
        final int generation = ++speechGeneration;
        speechActive = true;
        recognizer.setRecognitionListener(new RecognitionListener() {
            private boolean current() {
                return generation == speechGeneration && !stopped;
            }

            @Override public void onReadyForSpeech(Bundle params) {
                if (!current()) return;
                emitSpeechType("listening");
            }

            @Override public void onBeginningOfSpeech() {}

            @Override public void onRmsChanged(float rmsdB) {}

            @Override public void onBufferReceived(byte[] buffer) {}

            @Override public void onEndOfSpeech() {
                if (!current()) return;
                emitSpeechType("transcribing");
            }

            @Override public void onError(int error) {
                if (!current()) return;
                if (speechUsingOnDevice && !speechRetriedSystem && shouldRetryWithSystemRecognizer(error)) {
                    speechRetriedSystem = true;
                    finishSpeechInput();
                    beginSpeechRecognition();
                    return;
                }
                String code = speechErrorCode(error);
                finishSpeechInput();
                emitSpeechError(code);
            }

            @Override public void onResults(Bundle results) {
                if (!current()) return;
                String text = firstSpeechText(results);
                finishSpeechInput();
                if (text.isEmpty()) {
                    emitSpeechError("no_match");
                    return;
                }
                try {
                    emitSpeechEvent(new JSONObject().put("type", "result").put("text", text));
                } catch (JSONException ignored) {
                    emitSpeechError("unknown");
                }
            }

            @Override public void onPartialResults(Bundle partialResults) {
                if (!current()) return;
                String text = firstSpeechText(partialResults);
                if (text.isEmpty()) return;
                try {
                    emitSpeechEvent(new JSONObject().put("type", "partial").put("text", text));
                } catch (JSONException ignored) {
                    /* partial results are best-effort */
                }
            }

            @Override public void onEvent(int eventType, Bundle params) {}
        });
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
        if (!speechLanguage.isEmpty()) {
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, speechLanguage);
        }
        try {
            recognizer.startListening(intent);
        } catch (Throwable error) {
            if (generation == speechGeneration && !stopped) {
                finishSpeechInput();
                emitSpeechError("failed");
            }
        }
    }

    private void stopSpeechInput() {
        SpeechRecognizer recognizer = speechRecognizer;
        if (!speechActive || recognizer == null) return;
        try {
            recognizer.stopListening();
        } catch (RuntimeException ignored) {
            /* provider already finished */
        }
    }

    private void cancelSpeechInput(boolean notify) {
        boolean wasActive = speechActive || speechRecognizer != null || speechPermissionPending;
        speechPermissionPending = false;
        speechGeneration++;
        speechActive = false;
        destroySpeechRecognizer(true);
        if (notify && wasActive) emitSpeechType("cancel");
    }

    private void enableEdgeToEdge() {
        Window window = getWindow();
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 29) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
        } else {
            window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
        // Draw the current surface behind the bars, keeping controls in the safe area.
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bounds = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(bounds.left, bounds.top, bounds.right, bounds.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
    }
    private TextView loading;
    private File runtime;
    private volatile boolean stopped;
    private final Runnable pageTimeout = () -> pageError("界面未能加载，请检查 Android System WebView 是否已更新。");

    private void pageError(String message) {
        if (stopped) return;
        loading.removeCallbacks(pageTimeout);
        loading.setText("ACP Remote\n" + message + "\n\n点按重试");
        loading.setVisibility(View.VISIBLE);
        loading.setOnClickListener(v -> recreate());
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        runtime = new File(getFilesDir(), "runtime");
        root = new FrameLayout(this);
        enableEdgeToEdge();
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int background = night ? 0xff0a0a0a : Color.WHITE;
        view = new WebView(this);
        view.setBackgroundColor(background);
        view.addJavascriptInterface(new WebActions(), "acpBars");
        view.addJavascriptInterface(new Preferences(this), "acpPreferences");
        view.addJavascriptInterface(new SpeechBridge(), "acpSpeech");
        view.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                    filePathCallback = null;
                }
                filePathCallback = callback;
                Intent intent;
                try {
                    intent = params.createIntent();
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (Exception e) {
                    intent = new Intent(Intent.ACTION_GET_CONTENT)
                            .addCategory(Intent.CATEGORY_OPENABLE)
                            .setType("*/*")
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                try {
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    callback.onReceiveValue(null);
                    Toast.makeText(MainActivity.this, "无法选择文件", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }
        });
        WebSettings prefs = view.getSettings();
        prefs.setJavaScriptEnabled(true);
        prefs.setDomStorageEnabled(true);
        prefs.setAllowFileAccess(false);
        // The system file picker returns content:// URIs for attachment uploads.
        prefs.setAllowContentAccess(true);
        prefs.setSupportMultipleWindows(false);
        prefs.setUseWideViewPort(true);
        prefs.setLoadWithOverviewMode(false);
        prefs.setSupportZoom(false);
        prefs.setBuiltInZoomControls(false);
        prefs.setDisplayZoomControls(false);
        // The app owns all scrolling inside its panels; never let the WebView
        // itself scroll or stretch the page into blank space.
        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        view.setVerticalScrollBarEnabled(false);
        view.setHorizontalScrollBarEnabled(false);
        view.setNestedScrollingEnabled(false);
        view.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request){
                return true;
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError failure) {
                if (req.isForMainFrame()) pageError("本机会话服务连接失败。");
            }
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                root.removeView(v);
                v.destroy();
                view = null;
                pageError("页面已被系统关闭。");
                return true;
            }
        });
        root.addView(view);
        loading = new TextView(this);
        loading.setText("ACP Remote\n正在启动本机会话服务…");
        loading.setBackgroundColor(background);
        loading.setTextColor(night ? Color.WHITE : 0xff263754);
        loading.setTextSize(17);
        loading.setGravity(Gravity.CENTER);
        root.addView(loading);
        setContentView(root);
        applyBarColor(background);
        root.requestApplyInsets();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }
        if(!started){
            started=true;
            Context app = getApplicationContext();
            new Thread(null, () -> boot(app), "ACP-Node", 8*1024*1024).start();
        }
        new Thread(this::awaitReady).start();
    }

    private static volatile boolean installed;
    private static void boot(Context app){
        try {
            File runtime = new File(app.getFilesDir(), "runtime");
            runtime.mkdirs();
            Files.deleteIfExists(new File(runtime,"ready").toPath());
            // Keep profile/ separate. A partial install never gets a completion marker.
            File marker = new File(runtime, ".installed");
            String version = Long.toString(app.getPackageManager().getPackageInfo(app.getPackageName(), 0).lastUpdateTime);
            if (!marker.isFile() || !version.equals(new String(Files.readAllBytes(marker.toPath()), StandardCharsets.UTF_8))
                    || !new File(runtime, "gateway/mobile.mjs").isFile() || !new File(runtime, "dist/index.html").isFile()) {
                Files.deleteIfExists(marker.toPath());
                unpack(app, runtime);
                Files.write(marker.toPath(), version.getBytes(StandardCharsets.UTF_8));
            }
            System.loadLibrary("c++_shared");
            System.loadLibrary("node");
            System.loadLibrary("acp");
            installed=true;
            int code=runNode(new File(runtime,"gateway/mobile.mjs").getAbsolutePath(), app.getApplicationInfo().sourceDir);
            error="本机会话服务退出，状态码 "+code;
        }catch(Throwable e){error=e.toString();}
    }

    private static void unpack(Context app, File runtime) throws IOException {
        String prefix=runtime.getCanonicalPath()+"/";
        try(ZipInputStream zip=new ZipInputStream(app.getAssets().open("runtime.zip"))){
            byte[] buf=new byte[65536];
            ZipEntry entry;
            while((entry=zip.getNextEntry())!=null){
                if(entry.isDirectory())continue;
                File target=new File(runtime,entry.getName());
                if(!target.getCanonicalPath().startsWith(prefix))throw new IOException("资源路径无效");
                target.getParentFile().mkdirs();
                try(FileOutputStream out=new FileOutputStream(target)){
                    int n;while((n=zip.read(buf))!=-1)out.write(buf,0,n);
                }
            }
        }
    }

    private void awaitReady(){
        try{
            File f=new File(runtime,"ready");
            for(int i=0;i<600;i++){
                if(stopped)return;
                if(error!=null)throw new IOException(error);
                if(installed&&f.exists()){
                    String result=new String(Files.readAllBytes(f.toPath()),StandardCharsets.UTF_8);
                    if(!result.matches("http://127[.]0[.]0[.]1:[0-9]+/[a-f0-9]{48}/"))throw new IOException(result);
                    runOnUiThread(() -> {
                        if (stopped || view == null) return;
                        loading.postDelayed(pageTimeout, 20000);
                        view.loadUrl(result);
                    });
                    return;
                }
                Thread.sleep(100);
            }
            throw new IOException("启动超时，请关闭应用后重试。");
        }catch(Exception e){runOnUiThread(()->loading.setText("ACP Remote\n"+e.getMessage()));}
    }

    @Override public void onBackPressed() { handleBack(); }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == NOTIFICATION_PERMISSION_REQUEST) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED
                    && pendingNotificationMessage != null) {
                postNotification(pendingNotificationTitle, pendingNotificationMessage, pendingNotificationCount);
            }
            pendingNotificationTitle = null;
            pendingNotificationMessage = null;
            pendingNotificationCount = 0;
            return;
        }
        if (requestCode != SPEECH_PERMISSION_REQUEST) return;
        boolean pending = speechPermissionPending;
        speechPermissionPending = false;
        if (!pending) return;
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            speechRetriedSystem = false;
            beginSpeechRecognition();
        } else {
            speechActive = false;
            emitSpeechError("permission");
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_CHOOSER_REQUEST) return;
        ValueCallback<Uri[]> callback = filePathCallback;
        filePathCallback = null;
        if (callback == null) return;
        Uri[] results = null;
        if (resultCode == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                int count = Math.min(clip.getItemCount(), 32);
                results = new Uri[count];
                for (int i = 0; i < count; i++) results[i] = clip.getItemAt(i).getUri();
            } else if (data.getData() != null) {
                results = new Uri[]{data.getData()};
            }
        }
        callback.onReceiveValue(results);
    }

    private void handleBack() {
        if (speechActive || speechPermissionPending || speechRecognizer != null) {
            runOnUiThread(() -> cancelSpeechInput(true));
            return;
        }
        if (view == null || loading.getVisibility() == View.VISIBLE) {
            moveTaskToBack(true);
            return;
        }
        view.evaluateJavascript("window.acpBack?.()", value -> {
            if (!stopped && !"true".equals(value)) moveTaskToBack(true);
        });
    }

    @Override protected void onDestroy(){
        stopped = true;
        cancelSpeechInput(false);
        loading.removeCallbacks(pageTimeout);
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (view != null) {
            root.removeView(view);
            view.destroy();
        }
        super.onDestroy();
    }
}
