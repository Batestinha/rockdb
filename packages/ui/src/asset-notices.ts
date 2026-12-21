import { readFileSync } from "node:fs";
import { join } from "node:path";

// Emit these alongside the actual assets, including builds with publicDir disabled.
export function uiNotices(source: string) {
  return {
    name: "topomare-ui-notices",
    generateBundle(this: { emitFile: (file: { type: "asset"; fileName: string; source: string }) => string }) {
      const read = (file: string) => readFileSync(join(source, file), "utf8");
      const notices = [
        "Adwaita symbolic icons by the GNOME Project, https://www.gnome.org. Paths adapted for React and currentColor.",
        read("icons-LICENSE"), "Adwaita Sans", read("fonts/Sans-LICENSE"), "Adwaita Mono", read("fonts/Mono-LICENSE"),
      ];
      this.emitFile({ type: "asset", fileName: "licenses/adwaita.txt", source: notices.join("\n\n") });
    },
  };
}
