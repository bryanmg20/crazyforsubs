import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

interface ManifestContentScript {
  matches: string[];
  js: string[];
  world?: 'MAIN' | 'ISOLATED';
  run_at?: string;
}

interface ManifestV3 {
  manifest_version: number;
  name: string;
  version: string;
  permissions: string[];
  host_permissions: string[];
  action: Record<string, unknown>;
  side_panel: { default_path: string };
  background: { service_worker: string; type?: string };
  content_scripts: ManifestContentScript[];
  icons?: Record<string, string>;
}

const manifestPath = resolve(process.cwd(), 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ManifestV3;

describe('manifest.json (MV3 invariants)', () => {
  it('uses Manifest V3 with required core metadata', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe('CrazyForSubs');
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('requests minimal permissions and scoped host permissions', () => {
    expect([...manifest.permissions].sort()).toEqual(['sidePanel', 'storage', 'tabs']);
    expect([...manifest.host_permissions].sort()).toEqual([
      'https://www.livesinabox.com/*',
      'https://www.netflix.com/*',
    ]);
  });

  it('configures side panel without default_popup and omits missing icons', () => {
    expect(manifest.action).toEqual({});
    expect(manifest.action).not.toHaveProperty('default_popup');
    expect(manifest.side_panel.default_path).toBe('sidepanel/index.html');
    expect(manifest.icons).toBeUndefined();
  });

  it('registers MAIN-world page-bridge and isolated content script statically', () => {
    const mainWorld = manifest.content_scripts.find((cs) => cs.world === 'MAIN');
    const isolated = manifest.content_scripts.find((cs) => cs.world !== 'MAIN');

    expect(mainWorld).toBeDefined();
    expect(mainWorld?.js).toEqual(['page-bridge.js']);
    expect(mainWorld?.matches).toEqual(['https://www.netflix.com/*']);

    expect(isolated).toBeDefined();
    expect(isolated?.js).toEqual(['content.js']);
    expect(isolated?.matches).toEqual(['https://www.netflix.com/*']);
  });
});
