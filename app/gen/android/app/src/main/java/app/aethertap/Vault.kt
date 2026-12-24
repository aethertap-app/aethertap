package app.aethertap

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Where the app connects and its session cookie. The cookie is encrypted with a key that never leaves
 * the device's own key store. */
class Vault(val context: Context) {
    private val kept = context.getSharedPreferences("vault", Context.MODE_PRIVATE)

    var server: String?
        get() = kept.getString("server", null)
        set(value) = kept.edit { putString("server", value) }

    @Volatile
    private var plain: String? = null

    var cookie: String?
        get() = plain ?: kept.getString("cookie", null)?.let(::unlock)?.also { plain = it }
        set(value) {
            plain = value
            kept.edit { putString("cookie", value?.let(::lock)) }
        }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance(STORE).apply { load(null) }
        (store.getKey(NAME, null) as? SecretKey)?.let { return it }
        val made = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE)
        made.init(
            KeyGenParameterSpec.Builder(NAME, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        return made.generateKey()
    }

    private fun lock(text: String): String {
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, key()) }
        return Base64.encodeToString(cipher.iv + cipher.doFinal(text.toByteArray()), Base64.NO_WRAP)
    }

    /** Null when the key is gone, such as after the phone was restored: the app asks to sign in again. */
    private fun unlock(text: String): String? = try {
        val bytes = Base64.decode(text, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(CIPHER)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, IV))
        String(cipher.doFinal(bytes, IV, bytes.size - IV))
    } catch (_: GeneralSecurityException) {
        null
    }

    private companion object {
        const val STORE = "AndroidKeyStore"
        const val NAME = "aethertap-session"
        const val CIPHER = "AES/GCM/NoPadding"
        const val IV = 12
    }
}