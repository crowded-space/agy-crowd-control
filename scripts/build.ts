import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const rootDir = path.resolve(import.meta.dir, "..");
const distDir = path.join(rootDir, "dist");
mkdirSync(distDir, { recursive: true });

async function buildUi(): Promise<void> {
  const result = await Bun.build({
    entrypoints: [path.join(rootDir, "src/ui/monitor.ts")],
    target: "browser",
    format: "esm",
    minify: true,
    sourcemap: "none",
  });

  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error("Failed to bundle Murder Monitor UI");
  }

  const jsCode = await result.outputs[0].text();
  const cssCode = readFileSync(path.join(rootDir, "src/ui/styles.css"), "utf8");
  const template = readFileSync(path.join(rootDir, "src/ui/template.html"), "utf8");

  // Escape </script> inside bundled JS to keep single-file HTML valid
  const safeJs = jsCode.replace(/<\/script>/gi, "<\\/script>");
  const html = template
    .replace("/* __CROWD_CONTROL_CSS__ */", () => cssCode)
    .replace("/* __CROWD_CONTROL_JS__ */", () => safeJs);

  const outHtml = path.join(distDir, "monitor.html");
  writeFileSync(outHtml, html, "utf8");
  console.log(`Built ${path.relative(rootDir, outHtml)} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`);
}

async function buildNodeBundles(): Promise<void> {
  const targets = [
    { entry: "src/mcp/server.ts", out: "mcp-server.mjs" },
    { entry: "src/cli/orchestrate.ts", out: "orchestrate.mjs" },
  ];

  for (const t of targets) {
    const result = await Bun.build({
      entrypoints: [path.join(rootDir, t.entry)],
      outdir: distDir,
      naming: t.out,
      target: "node",
      format: "esm",
      minify: false,
      sourcemap: "none",
    });

    if (!result.success) {
      for (const log of result.logs) console.error(log);
      throw new Error(`Failed to bundle ${t.entry}`);
    }
    const sizeKb = (result.outputs[0].size / 1024).toFixed(1);
    console.log(`Built dist/${t.out} (${sizeKb} KB)`);
  }
}

await buildUi();
await buildNodeBundles();
console.log("Crowd-Control build complete.");
