import { fileURLToPath } from "node:url";
import { installWindowsMedia } from "./windows-media.mjs";

if (process.platform !== "win32" && !process.env.HARBOR_LIBMPV_FORCE) {
  console.log("[libmpv] not Windows, skipping (mac and linux link system libmpv)");
} else {
  await installWindowsMedia(
    "libmpv",
    fileURLToPath(new URL("../src-tauri/libmpv/libmpv-2.dll", import.meta.url)),
  );
}
