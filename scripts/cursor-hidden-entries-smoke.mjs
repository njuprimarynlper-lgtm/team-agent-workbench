import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { offlineProjectId, offlineSettings } from '../tests/fixtures/offline-workspace.mjs';

const out = path.resolve('.test-data', 'visible-agent-entries-' + Date.now());
const cwd = out.replaceAll('\\', '/');
await fs.mkdir(out, { recursive: true });
await build({
  entryPoints: ['src/renderer/main.tsx'],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  outfile: path.join(out, 'ui.js'),
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
  logLevel: 'silent',
});
await fs.writeFile(path.join(out, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="ui.css"><div id="root"></div><script src="ui.js"></script></html>');

const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, offline: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ settings, projectId, cwd }) => {
    const profile = settings.workspaceSnapshot.profile;
    const providers = ['codex', 'cursor', 'claude'].map(provider => ({ provider, available: true, path: provider + '-fixture', version: 'fixture' }));
    const auth = Object.fromEntries(providers.map(({ provider }) => [provider, { status: 'unknown' }]));
    const snapshot = {
      workspaceReady: true,
      selectedProjectId: projectId,
      settings: { ...settings, providerPaths: { codex: '', cursor: 'existing-cursor-path', claude: '' }, connections: [], lastWorkspace: '', localWorkspace: cwd },
      connection: { profile, connected: true, workspaces: settings.workspaceSnapshot.workspaces },
      providers,
      auth,
      sessions: [],
      inputs: {},
      transfers: [],
      drafts: [],
    };
    // Simulate an upgraded account where its now-hidden Cursor Beta switch was on.
    const accountKey = JSON.stringify([profile.host.toLowerCase(), profile.port, profile.username, profile.fingerprint]);
    snapshot.settings.betaFeatures = { [accountKey]: { cursorDesktopSync: true } };
    const listeners = new Set();
    window.fixtureCalls = [];
    window.workbench = {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      async call(action, payload) {
        window.fixtureCalls.push({ action, payload });
        if (action === 'snapshot') return snapshot;
        if (action === 'session.native.list') return { provider: payload.provider, groups: [], sessions: [] };
        if (action === 'workspace.research') return cwd;
        if (action === 'provider.permissions') return { provider: payload.provider, warnings: [] };
        if (action === 'provider.auth') return auth[payload.provider];
        if (action === 'team.cache.read') return { value: [], stale: false };
        return [];
      },
    };
    window.seedExistingSession = () => {
      snapshot.sessions = [{
        id: '00000000-0000-4000-8000-000000000001',
        provider: 'cursor',
        title: '此前保存的会话',
        cwd,
        status: 'idle',
        purpose: 'work',
        networkRoute: 'direct',
        binding: { project: profile.projects[0], username: profile.username, host: profile.host, port: profile.port, fingerprint: profile.fingerprint },
        sources: [],
        messages: [{ id: 'saved-message', role: 'assistant', text: '已有历史仍然可以读取', at: '2026-12-01T00:00:00Z' }],
        approvals: [],
      }];
      for (const callback of listeners) callback({ type: 'state' });
    };
  }, { settings: offlineSettings(), projectId: offlineProjectId, cwd });
  await page.goto(pathToFileURL(path.join(out, 'index.html')).href);

  const sessionHeader = page.locator('.session-heading');
  await expect(sessionHeader.getByRole('button', { name: '接入 Codex 会话', exact: true })).toBeEnabled();
  await expect(sessionHeader.getByRole('button', { name: /Cursor/i, includeHidden: true })).toHaveCount(0);
  const cards = page.locator('.welcome-cards');
  await expect(cards).toContainText('Codex');
  await expect(cards).toContainText('Claude Code');
  await expect(cards).not.toContainText(/Cursor/i);

  await sessionHeader.getByRole('button', { name: '接入 Codex 会话', exact: true }).click();
  const native = page.getByRole('dialog', { name: '接入 Codex 会话', exact: true });
  await expect(native).toBeVisible();
  await expect.poll(async () => await page.evaluate(() => window.fixtureCalls.find(({ action }) => action === 'session.native.list')?.payload.provider)).toBe('codex');
  await native.getByRole('button', { name: '关闭窗口' }).click();

  await sessionHeader.getByTitle('新建会话', { exact: true }).click();
  const create = page.getByRole('dialog', { name: '新建工作会话', exact: true });
  await expect(create.getByRole('button', { name: 'Codex · GPT', exact: true })).toBeVisible();
  await expect(create.getByRole('button', { name: 'Claude Code', exact: true })).toBeEnabled();
  await expect(create).not.toContainText(/Cursor/i);
  await create.getByRole('button', { name: 'Claude Code', exact: true }).click();
  await expect(create.getByRole('region', { name: 'Claude Code 登录状态', exact: true })).toBeVisible();
  await create.getByRole('button', { name: '关闭窗口' }).click();

  await page.getByRole('button', { name: 'agent管理', exact: true }).click();
  const manage = page.getByRole('dialog', { name: 'agent管理', exact: true });
  await expect(manage.getByLabel('Codex CLI 程序路径', { exact: true })).toBeVisible();
  await expect(manage.getByLabel('Claude Code CLI 程序路径', { exact: true })).toBeVisible();
  await expect(manage).not.toContainText(/Cursor/i);
  await manage.getByRole('button', { name: '关闭窗口' }).click();

  const betaButton = page.getByRole('button', { name: 'Beta 功能', exact: true });
  await expect(betaButton.locator('.beta-entry-dot')).toHaveCount(0);
  await betaButton.click();
  const beta = page.getByRole('dialog', { name: 'Beta 功能', exact: true });
  await expect(beta.getByRole('switch', { name: '开启跨会话引用', exact: true })).toBeVisible();
  await expect(beta).not.toContainText(/Cursor/i);
  await beta.getByRole('button', { name: '完成' }).click();

  await page.evaluate(() => window.seedExistingSession());
  const old = page.locator('.session-row').filter({ hasText: '此前保存的会话' });
  await expect(old).toBeVisible();
  await old.click();
  await expect(page.locator('.messages')).toContainText('已有历史仍然可以读取');
  assert.deepEqual(errors, []);
  console.log('PASS: Cursor hidden from session import/create, welcome, Agent management and Beta; Codex/Claude entries and existing history preserved.');
} finally { await browser.close(); }
