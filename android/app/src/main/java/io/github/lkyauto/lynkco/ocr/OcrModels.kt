package io.github.lkyauto.lynkco.ocr

import io.github.lkyauto.lynkco.rules.NodeBounds

data class OcrLine(
    val text: String,
    val bounds: NodeBounds
)
