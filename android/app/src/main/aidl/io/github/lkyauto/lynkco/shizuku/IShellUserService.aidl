package io.github.lkyauto.lynkco.shizuku;

import android.os.ParcelFileDescriptor;

interface IShellUserService {
    void destroy() = 16777114;

    String[] exec(String cmd, long timeoutMs) = 1;

    boolean captureScreenToPipe(in ParcelFileDescriptor writeEnd) = 2;

    int[] getScreenSize() = 3;
}
