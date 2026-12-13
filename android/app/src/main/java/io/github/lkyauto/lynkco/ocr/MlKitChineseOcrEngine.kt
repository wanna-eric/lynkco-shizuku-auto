package io.github.lkyauto.lynkco.ocr

import android.graphics.BitmapFactory
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import io.github.lkyauto.lynkco.rules.NodeBounds
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class MlKitChineseOcrEngine : OcrEngine {
    private val recognizer by lazy {
        TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
    }

    override suspend fun recognizePng(pngBytes: ByteArray): List<OcrLine> {
        if (pngBytes.isEmpty()) return emptyList()
        return withContext(Dispatchers.Default) {
            val bitmap = BitmapFactory.decodeByteArray(pngBytes, 0, pngBytes.size)
                ?: return@withContext emptyList()
            try {
                val inputImage = InputImage.fromBitmap(bitmap, 0)
                val result: Text = suspendCancellableCoroutine { cont ->
                    recognizer.process(inputImage)
                        .addOnSuccessListener { text ->
                            if (cont.isActive) cont.resume(text)
                        }
                        .addOnFailureListener { exc ->
                            if (cont.isActive) cont.resumeWithException(exc)
                        }
                }
                val lines = mutableListOf<OcrLine>()
                for (block in result.textBlocks) {
                    for (line in block.lines) {
                        val box = line.boundingBox ?: continue
                        val text = line.text.trim()
                        if (text.isNotEmpty()) {
                            lines += OcrLine(
                                text = text,
                                bounds = NodeBounds(box.left, box.top, box.right, box.bottom)
                            )
                        }
                    }
                }
                lines
            } finally {
                if (!bitmap.isRecycled) {
                    bitmap.recycle()
                }
            }
        }
    }
}
