import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

interface ManifestContentScript {
  matches: string[];
  js: string[];
  world?: 'MAIN' | 'ISOLATED';
  run_at?: string;
}

interface ManifestAction {
  default_popup?: string;
  default_title?: string;
  default_icon?: Record<string, string>;
}

interface ManifestV3 {
  manifest_version: number;
  name: string;
  version: string;
  permissions: string[];
  host_permissions: string[];
  action: ManifestAction;
  side_panel: { default_path: string };
  background: { service_worker: string; type?: string };
  content_scripts: ManifestContentScript[];
  icons?: Record<string, string>;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = readFileSync(filePath);
  expect(buf.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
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

  it('configures side panel without default_popup and references exact-size PNG icons', () => {
    expect(manifest.action).not.toHaveProperty('default_popup');
    expect(manifest.action.default_title).toBe('CrazyForSubs');
    expect(manifest.side_panel.default_path).toBe('sidepanel/index.html');

    const expectedSizes = ['16', '32', '48', '128'];
    expect(manifest.icons).toBeDefined();
    expect(Object.keys(manifest.icons ?? {}).sort()).toEqual([...expectedSizes].sort());
    expect(manifest.action.default_icon).toBeDefined();
    expect(Object.keys(manifest.action.default_icon ?? {}).sort()).toEqual(
      [...expectedSizes].sort(),
    );

    for (const size of expectedSizes) {
      const iconPath = manifest.icons?.[size];
      expect(iconPath).toBe(`icons/icon-${size}.png`);
      expect(manifest.action.default_icon?.[size]).toBe(iconPath);

      const dims = readPngDimensions(resolve(process.cwd(), iconPath!));
      expect(dims).toEqual({ width: Number(size), height: Number(size) });
    }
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
