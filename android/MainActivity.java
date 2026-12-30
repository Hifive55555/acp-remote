package cn.hi55555.acpremote;

import android.app.Activity;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.content.res.Configuration;
import android.graphics.Color;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.nio.file.Files;
import java.nio.charset.StandardCharsets;
import java.util.zip.*;

// One embedded controller per Android process, shared across Activity restarts.
public final class MainActivity extends Activity {
    private static native int runNode(String entry);
    private static volatile String error;
    private static boolean started;
    private FrameLayout root;
    private WebView view;
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private ValueCallback<Uri[]> filePathCallback;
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
            int code=runNode(new File(runtime,"gateway/mobile.mjs").getAbsolutePath());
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
