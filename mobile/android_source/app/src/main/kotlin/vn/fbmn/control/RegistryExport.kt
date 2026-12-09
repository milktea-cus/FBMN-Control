package vn.fbmn.control

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.core.content.FileProvider
import io.flutter.plugin.common.MethodChannel
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Explicit user-initiated JSON sharing. No storage permission or public path. */
class RegistryExport(private val activity:Activity,private val channel:MethodChannel) {
    private val worker=Executors.newSingleThreadExecutor()
    private val main=Handler(Looper.getMainLooper())
    private val busy=AtomicBoolean(false)
    @Volatile private var closed=false
    fun bind() {
        channel.setMethodCallHandler { call,result ->
            if(call.method!="share") { result.notImplemented();return@setMethodCallHandler }
            if(closed||!busy.compareAndSet(false,true)) { result.error("unavailable","Thao tác chưa sẵn sàng.",null);return@setMethodCallHandler }
            val kind=call.argument<String>("kind")
            val raw=call.argument<String>("json")
            if(kind !in setOf("registry","instance","runtime")||raw==null||raw.toByteArray(Charsets.UTF_8).size>4*1024*1024) {
                busy.set(false);result.error("invalid_request","File không hợp lệ.",null);return@setMethodCallHandler
            }
            worker.execute {
                var pendingFile:File?=null
                try {
                    val data=JSONObject(raw)
                    when(kind) {
                        "registry" -> {
                            val snapshot=data.getJSONObject("snapshot")
                            require(snapshot.getString("kind")=="fbmn-registry-metadata"&&snapshot.getInt("schemaVersion")==1)
                            require(Regex("[a-f0-9]{64}").matches(data.getString("sha256")))
                        }
                        "instance" -> require(data.getInt("schemaVersion")==1&&!data.getBoolean("productionEnabled")&&!data.getJSONObject("connector").getBoolean("enabled"))
                        "runtime" -> require(data.getInt("schemaVersion")==1&&data.has("inventory")&&data.has("controlOrigin"))
                    }
                    val dir=File(activity.cacheDir,"fbmn_qr").apply { check(isDirectory||mkdirs()) }
                    val exports=dir.listFiles()?.filter { it.name.startsWith("fbmn-export-")&&it.name.endsWith(".json") }?:emptyList()
                    exports.filter { System.currentTimeMillis()-it.lastModified()>86400000L }.forEach { it.delete() }
                    require((dir.listFiles()?.count { it.name.startsWith("fbmn-export-")&&it.name.endsWith(".json") }?:0)<20)
                    val file=File(dir,"fbmn-export-$kind-${UUID.randomUUID()}.json").apply { writeText(raw,Charsets.UTF_8) }
                    pendingFile=file
                    val uri=FileProvider.getUriForFile(activity,activity.packageName+".qr",file)
                    main.post {
                        if(closed) { file.delete();busy.set(false);return@post }
                        try {
                            val intent=Intent(Intent.ACTION_SEND).apply {
                                type="application/json"
                                putExtra(Intent.EXTRA_STREAM,uri)
                                clipData=ClipData.newRawUri("FBMN registry configuration",uri)
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            }
                            activity.startActivity(Intent.createChooser(intent,"Lưu hoặc chia sẻ JSON FBMN"))
                            result.success(null)
                        }catch(_:Exception) { file.delete();result.error("unavailable","Không mở được nơi lưu file.",null) }
                        finally { busy.set(false) }
                    }
                }catch(_:Exception) {
                    pendingFile?.delete()
                    main.post { busy.set(false);if(!closed)result.error("unavailable","Không tạo được file JSON.",null) }
                }
            }
        }
    }
    fun unbind() { closed=true;channel.setMethodCallHandler(null);worker.shutdown() }
}
