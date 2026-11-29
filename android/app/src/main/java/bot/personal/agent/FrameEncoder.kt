package bot.personal.agent

import android.graphics.Bitmap
import android.util.Base64
import java.io.ByteArrayOutputStream

object FrameEncoder {
    fun toDataUrl(source: Bitmap): String? {
        var width = 320
        var current = scale(source, width)
        try {
            while (width >= 200) {
                val encoded = compress(current)
                if (encoded != null) return encoded
                val nextWidth = width - 40
                val next = scale(source, nextWidth)
                if (current !== source) current.recycle()
                current = next
                width = nextWidth
            }
            return null
        } finally {
            if (current !== source) current.recycle()
        }
    }

    private fun scale(source: Bitmap, width: Int): Bitmap {
        if (source.width == width) return source
        val height = (source.height.toLong() * width / source.width.coerceAtLeast(1)).toInt().coerceAtLeast(1)
        return Bitmap.createScaledBitmap(source, width, height, true)
    }

    private fun compress(bitmap: Bitmap): String? {
        var quality = 60
        var bytes = ByteArray(0)
        while (quality >= 30) {
            val stream = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality, stream)
            bytes = stream.toByteArray()
            if (encodedLength(bytes) <= 100_000) break
            quality -= 10
        }
        if (encodedLength(bytes) > 110_000) return null
        val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        return "data:image/jpeg;base64,$b64"
    }

    private fun encodedLength(bytes: ByteArray): Int {
        return ((bytes.size + 2) / 3) * 4 + 23
    }
}
