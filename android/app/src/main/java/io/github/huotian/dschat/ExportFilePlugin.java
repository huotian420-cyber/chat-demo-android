package io.github.huotian.dschat;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * 把导出文件保存到用户选定的位置。
 *
 * 走 SAF（ACTION_CREATE_DOCUMENT）：**不需要任何存储权限**，Android 4.4 起系统就提供了，
 * 而且用户自己挑目录，存完在「文件」里必然找得到。
 *
 * 为什么不用直接写 /sdcard 或 Environment.getExternalStoragePublicDirectory：
 * - Android 10+ 有分区存储（scoped storage），直接写公共目录需要 MediaStore；
 * - Android 11+ 对 /sdcard 根目录的写权限彻底关闭，WRITE_EXTERNAL_STORAGE 也救不回来。
 *
 * 大文件必须分段：WebView 到原生的字符串参数是整块传的，
 * 一次性把几 MB 的 base64 递过来会在低端机上 OOM。所以拆成 begin / appendChunk / end。
 */
@CapacitorPlugin(name = "ExportFile")
public class ExportFilePlugin extends Plugin {

    /** 正在写入的文件流，键为 JS 侧拿到的 id */
    private final Map<String, OutputStream> streams = new HashMap<>();

    @PluginMethod
    public void beginExport(PluginCall call) {
        String fileName = call.getString("fileName", "export.zip");
        String mimeType = call.getString("mimeType", "application/zip");

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType);
        intent.putExtra(Intent.EXTRA_TITLE, fileName);
        // 新文档，避免用户误选已存在的文件
        startActivityForResult(call, intent, "handleCreateDocument");
    }

    @ActivityCallback
    private void handleCreateDocument(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            // 用户取消选择：这不是错误，但要和「写失败」区分开
            call.reject("cancelled", "USER_CANCELLED");
            return;
        }

        Uri uri = data.getData();
        try {
            OutputStream out = getActivity().getContentResolver().openOutputStream(uri, "w");
            if (out == null) {
                call.reject("无法打开目标文件", "OPEN_FAILED");
                return;
            }
            String id = UUID.randomUUID().toString();
            streams.put(id, out);

            JSObject ret = new JSObject();
            ret.put("id", id);
            ret.put("uri", uri.toString());
            call.resolve(ret);
        } catch (Exception error) {
            call.reject("无法打开目标文件：" + error.getMessage(), "OPEN_FAILED");
        }
    }

    @PluginMethod
    public void appendChunk(PluginCall call) {
        String id = call.getString("id");
        String data = call.getString("data", "");
        OutputStream out = id == null ? null : streams.get(id);
        if (out == null) {
            call.reject("写入会话已失效", "NO_SUCH_EXPORT");
            return;
        }
        try {
            out.write(Base64.decode(data, Base64.DEFAULT));
            out.flush();
            call.resolve();
        } catch (Exception error) {
            call.reject("写入失败：" + error.getMessage(), "WRITE_FAILED");
        }
    }

    @PluginMethod
    public void endExport(PluginCall call) {
        String id = call.getString("id");
        OutputStream out = id == null ? null : streams.remove(id);
        if (out == null) {
            call.reject("写入会话已失效", "NO_SUCH_EXPORT");
            return;
        }
        try {
            out.close();
            call.resolve();
        } catch (Exception error) {
            call.reject("关闭文件失败：" + error.getMessage(), "CLOSE_FAILED");
        }
    }

    /** 页面销毁时兜底关闭未完成的流，避免句柄泄漏 */
    @Override
    protected void handleOnDestroy() {
        for (OutputStream out : streams.values()) {
            try {
                out.close();
            } catch (Exception ignored) {
                // 已经关掉了
            }
        }
        streams.clear();
        super.handleOnDestroy();
    }
}