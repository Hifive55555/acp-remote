package cn.hi55555.acpremote;

import android.app.Activity;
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

    private final class BarTheme {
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

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        runtime = new File(getFilesDir(), "runtime");
        root = new FrameLayout(this);
        enableEdgeToEdge();
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int background = night ? 0xff0a0a0a : Color.WHITE;
        view = new WebView(this);
        view.setBackgroundColor(background);
        view.addJavascriptInterface(new BarTheme(), "acpBars");
        WebSettings prefs = view.getSettings();
        prefs.setJavaScriptEnabled(true);
        prefs.setDomStorageEnabled(true);
        prefs.setAllowFileAccess(false);
        prefs.setAllowContentAccess(false);
        prefs.setSupportMultipleWindows(false);
        prefs.setUseWideViewPort(true);
        prefs.setLoadWithOverviewMode(true);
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
            @Override public void onPageFinished(WebView v,String url){
                loading.setVisibility(View.GONE);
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
        if(!started){
            started=true;
            new Thread(null, this::boot, "ACP-Node", 8*1024*1024).start();
        }
        new Thread(this::awaitReady).start();
    }

    private static volatile boolean installed;
    private void boot(){
        try {
            runtime.mkdirs();
            Files.deleteIfExists(new File(runtime,"ready").toPath());
            String prefix=runtime.getCanonicalPath()+"/";
            try(ZipInputStream zip=new ZipInputStream(getAssets().open("runtime.zip"))){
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
            System.loadLibrary("c++_shared");
            System.loadLibrary("node");
            System.loadLibrary("acp");
            installed=true;
            int code=runNode(new File(runtime,"gateway/mobile.mjs").getAbsolutePath());
            error="本机会话服务退出，状态码 "+code;
        }catch(Throwable e){error=e.toString();}
    }

    private void awaitReady(){
        try{
            File f=new File(runtime,"ready");
            for(int i=0;i<600;i++){
                if(error!=null)throw new IOException(error);
                if(installed&&f.exists()){
                    String result=new String(Files.readAllBytes(f.toPath()),StandardCharsets.UTF_8);
                    if(!result.matches("http://127[.]0[.]0[.]1:[0-9]+/[a-f0-9]{48}/"))throw new IOException(result);
                    runOnUiThread(()->{if(!isDestroyed())view.loadUrl(result);});
                    return;
                }
                Thread.sleep(100);
            }
            throw new IOException("启动超时，请关闭应用后重试。");
        }catch(Exception e){runOnUiThread(()->loading.setText("ACP Remote\n"+e.getMessage()));}
    }

    @Override public void onBackPressed(){
        view.evaluateJavascript("(function(){const el=document.querySelector('[role=dialog] button[aria-label*=关闭],.modal-close,.app-shell.show-left .sidebar-collapse-btn,.app-shell.show-right .preview-collapse-btn'); if(el){el.click();return true}return false})()",
          value->{if(!"true".equals(value))moveTaskToBack(true);});
    }
    @Override protected void onDestroy(){view.destroy();super.onDestroy();}
}
