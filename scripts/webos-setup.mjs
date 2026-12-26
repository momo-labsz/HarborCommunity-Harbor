import { build } from "vite";

// The JS service cannot read the sibling TV application's files on webOS.
await build({
  mode: "webos-setup",
  publicDir: false,
  build: {
    outDir: "dist-webos/setup/phone",
    target: "chrome87",
    rollupOptions: { input: "webos/setup.html" },
  },
});
