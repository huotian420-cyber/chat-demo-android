package io.github.huotian.dschat;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.provider.DocumentsContract;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * 长期记忆的 Markdown 文件（memories.md）读写。
 *
 * 安卓没有「固定的应用目录用户能用编辑器打开」的地方，所以让用户自己挑一个 .md 文件：
 * 走 SAF OpenDocument + takePersistableUriPermission，之后每次启动自动读、每次记忆变动自动写回。
 * 用户想改记忆，用任意文本编辑器改那个文件就行——删一行就删一条记忆。
 */
@CapacitorPlugin(name = "MemoryFile")
public class MemoryFilePlugin extends Plugin {

    private static final String PREFS = "dschat-memory-file";
    private static final String KEY_URI = "uri";
    private static final String KEY_NAME = "name";

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private String savedUri() {
        return prefs().getString(KEY_URI, null);
    }

    private String readUri(Uri uri) throws Exception {
        InputStream in = getContext().getContentResolver().openInputStream(uri);
        if (in == null) {
            return null;
        }
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            in.close();
        }
    }

    /** 读取之前选好的记忆文件；没有选过返回 null */
    @PluginMethod
    public void read(PluginCall call) {
        String uriText = savedUri();
        if (uriText == null) {
            call.resolve(new JSObject());
            return;
        }
        try {
            Uri uri = Uri.parse(uriText);
            String text = readUri(uri);
            JSObject ret = new JSObject();
            ret.put("text", text == null ? "" : text);
            ret.put("name", prefs().getString(KEY_NAME, "memories.md"));
            call.resolve(ret);
        } catch (Exception error) {
            // 文件被删除或授权失效：清掉记录，让界面退回本地存储
            prefs().edit().remove(KEY_URI).remove(KEY_NAME).apply();
            call.reject("无法读取记忆文件：" + error.getMessage(), "MEMORY_READ_FAILED");
        }
    }

    /** 打开系统文件选择器挑一个 .md 文件（之后会记住这个文件） */
    @PluginMethod
    public void pick(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "text/markdown", "text/plain" });
        startActivityForResult(call, intent, "handlePick");
    }

    /** 让用户选个位置新建 memories.md，并把当前记忆内容写进去（之后自动读写这个文件） */
    @PluginMethod
    public void create(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("text/markdown");
        intent.putExtra(Intent.EXTRA_TITLE, "memories.md");
        startActivityForResult(call, intent, "handleCreate");
    }

    @ActivityCallback
    private void handleCreate(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        Intent data = result.getData();
        if (result.getResultCode() != android.app.Activity.RESULT_OK || data == null || data.getData() == null) {
            call.reject("cancelled", "USER_CANCELLED");
            return;
        }
        Uri uri = data.getData();
        String text = call.getString("text", "# DeepSeek Chat 长期记忆\n\n");
        try {
            bindUri(uri);
            writeUri(uri, text);
            String name = prefs().getString(KEY_NAME, "memories.md");
            JSObject ret = new JSObject();
            ret.put("text", text);
            ret.put("name", name == null ? "memories.md" : name);
            ret.put("created", true);
            call.resolve(ret);
        } catch (Exception error) {
            call.reject("无法创建记忆文件：" + error.getMessage(), "MEMORY_CREATE_FAILED");
        }
    }

    /** 记住选中的文件并保留持久授权 */
    private void bindUri(Uri uri) {
        try {
            getContext()
                    .getContentResolver()
                    .takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (SecurityException ignored) {
            // 个别文件提供方不支持持久授权，仍可本次会话读写
        }
        String name = uri.getLastPathSegment();
        try {
            if (DocumentsContract.isDocumentUri(getContext(), uri)) {
                String[] display = displayName(uri);
                if (display != null && display.length > 0) {
                    name = display[0];
                }
            }
        } catch (Exception ignored) {
            // 用最后一段路径也行
        }
        prefs().edit().putString(KEY_URI, uri.toString()).putString(KEY_NAME, name == null ? "memories.md" : name).apply();
    }

    private void writeUri(Uri uri, String text) throws Exception {
        OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt");
        if (out == null) {
            throw new IllegalStateException("无法打开记忆文件");
        }
        try {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            out.flush();
        } finally {
            out.close();
        }
    }

    @ActivityCallback
    private void handlePick(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        Intent data = result.getData();
        if (result.getResultCode() != android.app.Activity.RESULT_OK || data == null || data.getData() == null) {
            call.reject("cancelled", "USER_CANCELLED");
            return;
        }
        Uri uri = data.getData();
        try {
            // 持久授权：应用重启后仍能读写这个文件
            bindUri(uri);
            String name = prefs().getString(KEY_NAME, "memories.md");
            String text = readUri(uri);
            JSObject ret = new JSObject();
            ret.put("text", text == null ? "" : text);
            ret.put("name", name == null ? "memories.md" : name);
            call.resolve(ret);
        } catch (Exception error) {
            call.reject("无法读取记忆文件：" + error.getMessage(), "MEMORY_READ_FAILED");
        }
    }

    private String[] displayName(Uri uri) {
        try (android.database.Cursor cursor = getContext().getContentResolver()
                .query(uri, new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                return new String[] { cursor.getString(0) };
            }
        } catch (Exception ignored) {
            // 查不到就退回路径名
        }
        return new String[] { uri.getLastPathSegment() };
    }

    /** 把记忆写回之前选好的文件（整份替换）；没选过文件就什么也不做 */
    @PluginMethod
    public void write(PluginCall call) {
        String uriText = savedUri();
        if (uriText == null) {
            call.resolve();
            return;
        }
        String text = call.getString("text", "");
        try {
            Uri uri = Uri.parse(uriText);
            OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt");
            if (out == null) {
                call.reject("无法打开记忆文件", "MEMORY_WRITE_FAILED");
                return;
            }
            try {
                out.write(text.getBytes(StandardCharsets.UTF_8));
                out.flush();
            } finally {
                out.close();
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("写入记忆文件失败：" + error.getMessage(), "MEMORY_WRITE_FAILED");
        }
    }

    /** 取消绑定记忆文件（之后记忆只在本地存储） */
    @PluginMethod
    public void clear(PluginCall call) {
        String uriText = savedUri();
        if (uriText != null) {
            try {
                getContext()
                        .getContentResolver()
                        .releasePersistableUriPermission(Uri.parse(uriText), Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            } catch (Exception ignored) {
                // 授权可能已被系统回收
            }
        }
        prefs().edit().remove(KEY_URI).remove(KEY_NAME).apply();
        call.resolve();
    }
}
