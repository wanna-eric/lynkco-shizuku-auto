package io.github.lkyauto.lynkco.ocr

interface OcrEngine {
    suspend fun recognizePng(pngBytes: ByteArray): List<OcrLine>
}
