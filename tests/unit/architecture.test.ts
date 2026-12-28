import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function walk(dir: string): string[] {
  const entries = readdirSync(dir);
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      files.push(...walk(fullPath));
    } else if (/\.(ts|tsx|js|mjs)$/.test(entry)) {
      files.push(fullPath);
    }
  }
  return files;
}

describe("AC-1.1 repo, docs, and rules", () => {
  it("AC-1.1 keeps PRD, SPEC, and Cursor rules in the repository", () => {
    const required = [
      "docs/PRD.md",
      "docs/SPEC.md",
      ".cursor/rules/00-architecture-and-repo.mdc",
      ".cursor/rules/10-double-entry-ledger.mdc",
      ".cursor/rules/20-canadian-rails-and-webhooks.mdc",
      ".cursor/rules/30-testing-and-qa-evidence.mdc",
    ];
    for (const relative of required) {
      expect(statSync(path.join(ROOT, relative)).isFile()).toBe(true);
    }
  });
});

describe("AC-1.5 framework-agnostic domain and clean room", () => {
  it("AC-1.5 finds no Next.js imports in src/domain or src/services", () => {
    const files = [...walk(path.join(ROOT, "src/domain")), ...walk(path.join(ROOT, "src/services"))];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/from\s+["']next(?:\/[^"']*)?["']/);
      expect(source, file).not.toMatch(/require\(\s*["']next(?:\/[^"']*)?["']\s*\)/);
    }
  });

  it("AC-1.5 keeps domain free of React, database, and HTTP imports", () => {
    const files = walk(path.join(ROOT, "src/domain"));
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/from\s+["']react(?:\/[^"']*)?["']/);
      expect(source, file).not.toMatch(/from\s+["']pg["']/);
      expect(source, file).not.toMatch(/from\s+["']drizzle-orm/);
      expect(source, file).not.toMatch(/from\s+["']next(?:\/[^"']*)?["']/);
    }
  });

  it("AC-1.5 documents environment variables with empty placeholder values", () => {
    const example = readFileSync(path.join(ROOT, ".env.example"), "utf8");
    expect(example).toContain("DATABASE_URL=");
    expect(example).toContain("RAIL_WEBHOOK_SECRET=");
    for (const line of example.split("\n")) {
      if (!line || line.startsWith("#")) {
        continue;
      }
      const [, value] = line.split("=");
      expect(value ?? "").toBe("");
    }
  });
});
