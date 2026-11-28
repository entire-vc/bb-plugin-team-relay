import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { experimental_scanPublicSdkOnly } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import { TR_ICONS } from "../src/ui/icons";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_ID = "team-relay";

interface PackageJson {
  name: string;
  engines?: Record<string, string>;
  bb?: {
    name?: string;
    description?: string;
    branding?: { icon?: string; experimental_icons?: Record<string, string> };
    server?: string;
    app?: string;
  };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readPackageJson(): PackageJson {
  return JSON.parse(readFileSync(resolve(PACKAGE_ROOT, "package.json"), "utf8")) as PackageJson;
}

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return listSourceFiles(full);
    return [".ts", ".tsx"].includes(extname(full)) ? [full] : [];
  });
}

/**
 * Mirrors the reject-only validator BB 0.50.1 applies to
 * `bb.branding.experimental_icons` (quickstart.md), plus our monochrome rule.
 */
function experimentalIconViolations(svg: string): string[] {
  const violations: string[] = [];
  if (/<!DOCTYPE|<\?/iu.test(svg)) violations.push("doctype or processing instruction");
  const banned = /<\s*(script|handler|listener|iframe|foreignObject|image|video|audio|a|style)\b/iu.exec(svg);
  if (banned) violations.push(`banned element <${banned[1]}>`);
  for (const tag of svg.matchAll(/<\s*([a-zA-Z][\w:.-]*)/gu)) {
    if (tag[1]!.includes(":")) violations.push(`element outside the SVG namespace <${tag[1]}>`);
  }
  if (/\son[a-z]+\s*=/iu.test(svg)) violations.push("on* attribute");
  for (const href of svg.matchAll(/\s(?:xlink:)?href\s*=\s*"([^"]*)"/giu)) {
    if (!href[1]!.startsWith("#")) violations.push(`external href ${href[1]}`);
  }
  if (svg.includes("\\")) violations.push("backslash");
  for (const fn of svg.matchAll(/\b(url|src|image|image-set)\(\s*['"]?([^)'"]*)/giu)) {
    if (!fn[2]!.startsWith("#")) violations.push(`${fn[1]}() not targeting #`);
  }
  if (/\battributeName\s*=\s*"(on[a-z]+|(xlink:)?href)"/iu.test(svg)) violations.push("SMIL handler/href");
  if (/\bxml:base\b/iu.test(svg)) violations.push("xml:base");
  for (const paint of svg.matchAll(/\s(fill|stroke|color)\s*=\s*"([^"]*)"/giu)) {
    if (!["currentColor", "none"].includes(paint[2]!)) {
      violations.push(`non-monochrome ${paint[1]}="${paint[2]}"`);
    }
  }
  return violations;
}

describe("BB plugin SDK, manifest, and marketplace compliance", () => {
  it("passes experimental_scanPublicSdkOnly with zero violations and zero private dependencies", () => {
    const scan = experimental_scanPublicSdkOnly(PACKAGE_ROOT, {
      allow: [/^react$/u, /^@testing-library\/react$/u],
    });
    expect(scan.files.length).toBeGreaterThan(0);
    expect(scan.violations).toEqual([]);
    expect(scan.privateDependencies).toEqual([]);
  });

  it("keeps BB-shimmed packages strictly in devDependencies and runtime deps in dependencies", () => {
    const pkg = readPackageJson();

    const deps = pkg.dependencies ?? {};
    const devDeps = pkg.devDependencies ?? {};

    expect(pkg.name).toBe("bb-plugin-team-relay");
    expect(deps.zod).toBeDefined();
    expect(pkg.bb?.branding?.icon).toBe("./assets/icon.svg");
    expect(pkg.bb?.description?.length ?? 0).toBeGreaterThan(10);
    expect(pkg.bb?.description?.length ?? 999).toBeLessThanOrEqual(140);

    for (const shimmed of ["react", "react-dom", "lucide-react", "@get-bb/plugin-sdk"]) {
      expect(deps[shimmed], `${shimmed} must not be in dependencies`).toBeUndefined();
      expect(devDeps[shimmed], `${shimmed} must be in devDependencies`).toBeDefined();
    }
  });

  it("ships a compact monochrome SVG icon at assets/icon.svg without active content", () => {
    const svg = readFileSync(resolve(PACKAGE_ROOT, "assets/icon.svg"), "utf8");
    expect(svg.length).toBeLessThan(8 * 1024);
    expect(svg.trimStart().startsWith("<svg")).toBe(true);
    expect(svg).toContain("currentColor");
    expect(svg).not.toMatch(/<!DOCTYPE|<\?xml|<script|<foreignObject|<iframe|\bon[a-z]+\s*=|javascript:/iu);
  });

  it("declares the Team Relay brand mark in bb.branding.experimental_icons and passes BB's icon validator", () => {
    const pkg = readPackageJson();
    // The icon API is experimental: keep the SDK pin exact and the host floor at 0.50.1.
    expect(pkg.devDependencies?.["@get-bb/plugin-sdk"]).toBe("0.6.157");
    expect(pkg.engines?.bb).toBe(">=0.50.1");

    const icons = pkg.bb?.branding?.experimental_icons ?? {};
    const entries = Object.entries(icons);
    // One glyph: the brand mark itself, the same file as bb.branding.icon (no redraw).
    expect(entries).toEqual([["logo", "./assets/icon.svg"]]);
    expect(icons.logo).toBe(pkg.bb?.branding?.icon);

    for (const [name, path] of entries) {
      expect(name, name).toMatch(/^[a-z0-9][a-z0-9-]{0,47}$/u);
      expect(path, name).toMatch(/^\.\/.+\.svg$/u);
      const file = resolve(PACKAGE_ROOT, path);
      expect(relative(PACKAGE_ROOT, file).startsWith(".."), `${name} escapes the plugin`).toBe(false);
      const svg = readFileSync(file, "utf8");
      expect(Buffer.byteLength(svg), name).toBeLessThanOrEqual(32 * 1024);
      expect(svg.trimStart().startsWith("<svg"), name).toBe(true);
      expect(svg, name).toMatch(/\sviewBox="[-\d. ]+"/u);
      expect(svg, name).toContain('fill="currentColor"');
      expect(experimentalIconViolations(svg), name).toEqual([]);
    }
  });

  it("flags SVGs that BB's icon validator would refuse (positive control)", () => {
    expect(experimentalIconViolations('<svg><style>p{}</style></svg>')).toContain("banned element <style>");
    expect(experimentalIconViolations('<svg><use href="https://x/y.svg#a"/></svg>')).toContain(
      "external href https://x/y.svg#a",
    );
    expect(experimentalIconViolations('<svg><path fill="#f00"/></svg>')).toContain(
      'non-monochrome fill="#f00"',
    );
    expect(experimentalIconViolations('<svg><path onclick="x()"/></svg>')).toContain("on* attribute");
  });

  it("references only declared team-relay glyphs and no stock FolderSync stand-in", () => {
    const declared = new Set(Object.keys(readPackageJson().bb?.branding?.experimental_icons ?? {}));
    for (const glyph of Object.values(TR_ICONS)) {
      const [pluginId, name] = glyph.split("/");
      expect(pluginId).toBe(PLUGIN_ID);
      expect(declared.has(name!), glyph).toBe(true);
    }
    for (const file of listSourceFiles(resolve(PACKAGE_ROOT, "src"))) {
      const source = readFileSync(file, "utf8");
      const where = relative(PACKAGE_ROOT, file);
      expect(source, where).not.toMatch(/["']FolderSync["']/u);
      for (const ref of source.matchAll(/["']team-relay\/([a-z0-9-]+)["']/gu)) {
        expect(declared.has(ref[1]!), `${where}: team-relay/${ref[1]}`).toBe(true);
      }
    }
  });

  it("uses only stock icon names that BB resolves instead of the generic Zap fallback", () => {
    // Names present in the BB 0.50.1 web bundle's icon map. Unknown names
    // (e.g. FileWarning, RefreshCw) silently render as the generic Zap glyph.
    const stock = new Set([
      "AlertTriangle",
      "ArrowLeft",
      "ArrowReloadHorizontal",
      "ChevronDown",
      "ChevronRight",
      "Copy",
      "ExternalLink",
      "FileText",
      "Folder",
      "MessageSquare",
      "Plus",
      "Settings",
      "Trash2",
    ]);
    const used: string[] = [];
    for (const file of listSourceFiles(resolve(PACKAGE_ROOT, "src"))) {
      const source = readFileSync(file, "utf8");
      const where = relative(PACKAGE_ROOT, file);
      for (const use of source.matchAll(/<BbIcon\b[^>]*?\bname=(\{[^}]*\}|"[^"]*")/gu)) {
        for (const literal of use[1]!.matchAll(/["']([A-Z][A-Za-z0-9]*)["']/gu)) {
          used.push(literal[1]!);
          expect(stock.has(literal[1]!), `${where}: ${literal[1]}`).toBe(true);
        }
      }
    }
    expect(used.length).toBeGreaterThanOrEqual(10);
    expect(used).toContain("Trash2");
    expect(used).toContain("ArrowReloadHorizontal");
  });

  it("ships marketplace-compliant PLUGIN_OVERVIEW.md", () => {
    const overview = readFileSync(resolve(PACKAGE_ROOT, "PLUGIN_OVERVIEW.md"), "utf8");
    expect(overview.length).toBeGreaterThan(400);
    expect(overview.length).toBeLessThanOrEqual(4000);
    expect(overview.trimStart().startsWith("# ")).toBe(false);
    expect(overview).toContain("## What you get");
    expect(overview).toContain("## Requirements");
    expect(overview).not.toMatch(/<[a-z][^>]*>/iu);
    expect(overview).not.toMatch(/!\[.*?\]\(/u);
    expect(overview).not.toMatch(/\b(powerful|seamless|easy|simple|fast|best|modern|beautiful|robust|intuitive)\b/iu);
    expect(overview).not.toMatch(/mesh\.entire\.host|git\.entire\.host/iu);
    for (const tool of [
      "tr_list_shares",
      "tr_list_files",
      "tr_search",
      "tr_read_file",
      "tr_upsert_file",
      "tr_delete_file",
      "bb relay",
    ]) {
      expect(overview).toContain(`\`${tool}\``);
    }
  });

  it("ships skills/team-relay/SKILL.md with matching frontmatter name", () => {
    const skill = readFileSync(resolve(PACKAGE_ROOT, "skills/team-relay/SKILL.md"), "utf8");
    expect(skill).toMatch(/^---\n[\s\S]*?name:\s*team-relay\b[\s\S]*?\n---/u);
  });
});
