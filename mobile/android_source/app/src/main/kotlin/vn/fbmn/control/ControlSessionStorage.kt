package vn.fbmn.control

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/** Per-install encrypted session, excluded from Android backups. */
internal class ControlSessionStorage(private val context: Context, private val channel: MethodChannel) {
    private val alias = "fbmn-control-session-v1"
    private val file = AtomicFile(File(context.noBackupFilesDir, alias))
    private val aad = ("${context.packageName}|session-v1").toByteArray(Charsets.UTF_8)
    private val fields = listOf("origin", "token", "subject", "email")
    private val tokenPattern = Regex("^[A-Za-z0-9._~%+=/\\-]{1,2048}$")
    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun key(create: Boolean): SecretKey {
        val existing = keyStore().getKey(alias, null)
        if (existing is SecretKey) return existing
        check(create && existing == null)
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true).build())
        return generator.generateKey()
    }
    private fun validate(record: Map<*, *>): Map<String, String> {
        require(record.keys.toSet() == fields.toSet())
        val data = fields.associateWith { record[it] as? String ?: error("invalid") }
        require(tokenPattern.matches(data.getValue("token")))
        require(data.getValue("origin").length <= 270 && Regex("^https://[a-z0-9.-]+$").matches(data.getValue("origin")))
        require(data.getValue("subject").length in 1..200 && data.getValue("email").length in 1..254)
        return data
    }
    private fun read(): Map<String, String>? {
        val bytes = try {
            file.openRead().use { input ->
                val data = input.readBytes()
                require(data.size in 29..8192)
                data
            }
        } catch (_: java.io.FileNotFoundException) { return null }
        require(bytes[0] == 1.toByte())
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes.copyOfRange(1, 13)))
        cipher.updateAAD(aad)
        val record = JSONObject(cipher.doFinal(bytes.copyOfRange(13, bytes.size)).toString(Charsets.UTF_8))
        require(record.length() == fields.size)
        return validate(fields.associateWith { record.getString(it) })
    }
    private fun write(raw: Map<*, *>) {
        val data = validate(raw)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        cipher.updateAAD(aad)
        require(cipher.iv.size == 12)
        val bytes = byteArrayOf(1) + cipher.iv + cipher.doFinal(JSONObject(data).toString().toByteArray(Charsets.UTF_8))
        require(bytes.size <= 8192)
        val stream = file.startWrite()
        try {
            stream.write(bytes)
            file.finishWrite(stream)
        } catch (error: Exception) {
            file.failWrite(stream)
            throw error
        }
    }
    private fun clear() {
        val store = keyStore()
        if (store.containsAlias(alias)) store.deleteEntry(alias)
        file.delete()
        check(!file.baseFile.exists())
    }
    fun bind() {
        channel.setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "read" -> result.success(read())
                    "write" -> { write(call.arguments as Map<*, *>); result.success(null) }
                    "clear" -> { clear(); result.success(null) }
                    else -> result.notImplemented()
                }
            } catch (_: Exception) {
                result.error("secure_storage", "Secure session storage unavailable", null)
            }
        }
    }
    fun unbind() = channel.setMethodCallHandler(null)
}
