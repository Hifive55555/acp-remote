package cn.hi55555.acpremote;

import android.content.*;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.app.Activity;
import java.io.*;
import java.util.Arrays;

// Only the system installer receives a read grant to this fixed private file.
public final class UpdateProvider extends ContentProvider {
    private static final Uri URI = Uri.parse("content://cn.hi55555.acpremote.update/update.apk");
    private static final String MIME = "application/vnd.android.package-archive";

    private static File apk(Context context) {
        return new File(context.getFilesDir(), "profile/update.apk");
    }

    static String install(Activity activity) {
        PackageManager manager = activity.getPackageManager();
        try {
            PackageInfo current = manager.getPackageInfo(activity.getPackageName(), PackageManager.GET_SIGNATURES);
            PackageInfo next = manager.getPackageArchiveInfo(apk(activity).getPath(), PackageManager.GET_SIGNATURES);
            if (next == null || !current.packageName.equals(next.packageName)
                    || next.versionCode <= current.versionCode) return "安装包无效或版本过低，请重新检查更新";
            if (next.signatures == null || next.signatures.length == 0
                    || !Arrays.equals(current.signatures, next.signatures)) return "安装包签名不一致，无法覆盖安装";
            if (!manager.canRequestPackageInstalls()) {
                activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName())));
                return "允许此应用安装更新后，请返回并再次点按安装";
            }
            activity.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(URI, MIME)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
            return "";
        } catch (Exception e) {
            return "无法打开系统安装程序，请使用下载页手动更新";
        }
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return URI.equals(uri) ? MIME : null; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!URI.equals(uri) || !"r".equals(mode)) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(apk(getContext()), ParcelFileDescriptor.MODE_READ_ONLY);
    }
    @Override public Cursor query(Uri uri, String[] projection, String where, String[] args, String order) {
        if (!URI.equals(uri)) return null;
        String[] columns = projection == null ?
                new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE} : projection;
        MatrixCursor cursor = new MatrixCursor(columns);
        MatrixCursor.RowBuilder row = cursor.newRow();
        File file = apk(getContext());
        for (String name : columns) {
            if (OpenableColumns.DISPLAY_NAME.equals(name)) row.add(file.getName());
            else if (OpenableColumns.SIZE.equals(name)) row.add(file.length());
            else row.add(null);
        }
        return cursor;
    }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
}
