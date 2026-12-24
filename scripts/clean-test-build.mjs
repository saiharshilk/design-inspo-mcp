import { rmSync } from "node:fs";
rmSync(new URL("../build-test", import.meta.url), { recursive: true, force: true });
