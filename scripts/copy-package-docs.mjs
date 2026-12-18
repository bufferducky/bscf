import { copyFileSync } from "node:fs";

for (const name of ["README.md", "LICENSE", "COPYRIGHT"]) {
  copyFileSync(new URL(`../${name}`, import.meta.url), name);
}
